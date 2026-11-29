"""Learn a query projection into the current app's documented capability space."""
import argparse
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from data import GUIDES, atomic, dump, hash_data, hash_file, norm
from language_model import save_tensor
from research_world import KNOWLEDGE_FILE

NAMES=GUIDES[:-1]
SYNC = '同期の仕組み。端末の台帳からアップロードして、サーバーへの到達を確認する。'
IDS=(*NAMES,'sync')
NO_GUIDE=len(IDS)


def docs():
    registry=json.loads(KNOWLEDGE_FILE.read_text())
    indexed={row['id']:row for row in registry['capabilities']}
    documents=['。'.join(indexed[name][key] for key in ('title','guide','requires','verify')) for name in NAMES]
    return (*documents,SYNC)


class Queries:
    def __init__(self,base):
        from semantic import Ruri

        self.engine=Ruri(base)
        self.signature=self.engine.signature

    def embed(self, texts,*,query=True):
        if not texts:
            return torch.zeros((0,256))
        prefix='検索クエリ: ' if query else '検索文書: '
        batches=[]
        for offset in range(0,len(texts),32):
            items=self.engine.tokenizer.encode_batch([prefix+v for v in texts[offset:offset+32]])
            ids=np.array([item.ids for item in items],dtype=np.int64)
            mask=np.array([item.attention_mask for item in items],dtype=np.int64)
            hidden,=self.engine.session.run(None,{'input_ids':ids,'attention_mask':mask})
            pooled=(hidden*mask[:,:,None]).sum(axis=1)/mask.sum(axis=1,keepdims=True)
            batches.append(torch.from_numpy(pooled.astype(np.float32)))
        return F.normalize(torch.cat(batches),dim=1)


class RetrievalHead(nn.Module):
    def __init__(self):
        super().__init__()
        self.delta=nn.Sequential(nn.Linear(256,48,bias=False),nn.GELU(),nn.Linear(48,256,bias=False))
        self.is_guidance=nn.Linear(256,1)
        self.topic_bias=nn.Parameter(torch.zeros(len(IDS)))
        nn.init.zeros_(self.delta[-1].weight)

    def forward(self,query,documents):
        feature=F.normalize(query + self.delta(query*10),dim=-1)
        return 14*feature@documents.T+self.topic_bias, self.is_guidance(query*10).flatten()


def labeled(source):
    raw,_=atomic(source)
    return {part:[(row['text'],IDS.index(row['label'].split(':',1)[1])
             if row['label'].startswith('explain:') else NO_GUIDE) for row in rows]
            for part,rows in raw.items()}


def report(values,gate,truth):
    real=truth.lt(NO_GUIDE)
    guessed=values.argmax(1)
    called=gate.sigmoid()>=.5
    return {'knowledge_n':int(real.sum()),'direct_retrieval_top1':int((guessed.eq(truth)&real).sum()),
            'gated_top1':int((guessed.eq(truth)&real&called).sum()),
            'nonknowledge_n':int((~real).sum()),'false_knowledge':int((called&~real).sum())}


def train(args):
    started=time.monotonic()
    torch.set_num_threads(1)
    torch.manual_seed(args.seed)
    rng=torch.Generator().manual_seed(args.seed)
    encoder=Queries(args.assets)
    data=labeled(args.source)
    features={name:encoder.embed([text for text,_ in rows]) for name,rows in data.items()}
    labels={name:torch.tensor([label for _,label in rows]) for name,rows in data.items()}
    documents=encoder.embed(list(docs()),query=False)
    net=RetrievalHead()
    optimizer=torch.optim.AdamW(net.parameters(),lr=.006)
    args.out.mkdir(parents=True,exist_ok=True)
    history=[]
    baseline=int(((features['validation']@documents.T).argmax(1)==labels['validation']).sum())
    prefix={'source_sha256':hash_file(Path(__file__)),'asset_sha256':encoder.signature,
            'knowledge':hash_file(KNOWLEDGE_FILE),'train_sha256':hash_data(data['train']),
            'validation_sha256':hash_data(data['validation']),'seed':args.seed,
            'candidate_index':list(IDS),'documents':documents}
    truth=labels['train']
    weights=truth.bincount(minlength=NO_GUIDE+1).clamp_min(1).float().rsqrt()[truth]
    best=(-1,-1)
    for epoch in range(23):
        if time.monotonic()-started>90:
            break
        losses=[]
        for batch in torch.multinomial(weights,len(truth),replacement=True,generator=rng).split(64):
            scores,gate=net(features['train'][batch],documents)
            relevant=truth[batch]<NO_GUIDE
            valid_labels=truth[batch].masked_fill(~relevant,-100)
            loss=F.cross_entropy(scores,valid_labels,reduction='sum')/relevant.sum().clamp_min(1)
            loss=loss+F.binary_cross_entropy_with_logits(gate,relevant.float())
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            losses.append(float(loss.detach()))
        with torch.inference_mode():
            scores,gate=net(features['validation'],documents)
            stats=report(scores,gate,labels['validation'])
        ranked=(stats['gated_top1']-stats['false_knowledge'],stats['direct_retrieval_top1'])
        entry={'epoch':epoch+1,'loss':sum(losses)/len(losses),'validation':stats}
        if ranked>best:
            best=ranked
            candidate=args.out/'guide.pt'
            save_tensor(candidate,{**prefix,'weights':net.state_dict(),'epoch':epoch+1})
            stored=torch.load(candidate,weights_only=True)
            net.load_state_dict(stored['weights'])
            with torch.inference_mode():
                if report(*net(features['validation'],stored['documents']),labels['validation'])!=stats:
                    raise RuntimeError('Guide checkpoint reload mismatch')
            entry['checkpoint_sha256']=hash_file(candidate)
        history.append(entry)
        save_tensor(args.out/'guide-resume.pt',{**prefix,'weights':net.state_dict(),
                    'optimizer':optimizer.state_dict(),'rng':rng.get_state(),'history':history})
        dump(args.out/'guide-history.json',{'mean_pool_documents':len(IDS),'data':{k:len(v) for k,v in data.items()},
             'retrieval_without_update_top1':baseline,'epochs':history,'seconds':time.monotonic()-started})
    print('raw ranks',baseline,'final',history[-1]['validation'],flush=True)


class Guide:
    def __init__(self, path, base):
        saved=torch.load(path,weights_only=True,map_location='cpu')
        self.encoder=Queries(base)
        if (saved['asset_sha256']!=self.encoder.signature or saved['knowledge']!=hash_file(KNOWLEDGE_FILE)
                or tuple(saved['candidate_index'])!=IDS):
            raise ValueError('Guide model or source changed')
        self.documents=saved['documents']
        self.head=RetrievalHead()
        self.head.load_state_dict(saved['weights'])
        self.head.eval()
        self.cache={}

    @torch.inference_mode()
    def prime(self,texts):
        todo=sorted({norm(x) for x in texts if norm(x) not in self.cache})
        if todo:
            query=self.encoder.embed(todo)
            values,gate=self.head(query,self.documents)
            for text,vector,scores,decision in zip(todo,query,values,gate.sigmoid(),strict=True):
                base=14*vector@self.documents.T
                self.cache[text]=decision.item(),scores,base

    def choose(self,text,threshold,version='updated'):
        text=norm(text)
        self.prime([text])
        gate,scores,base=self.cache[text]
        options=(scores if version=='updated' else base).softmax(0)
        value,index=options.topk(2)
        if gate>=threshold and float(value[0]-value[1])>=.035:
            return IDS[int(index[0])]
        return None


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('source',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--seed',type=int,default=109)
    train(p.parse_args())
