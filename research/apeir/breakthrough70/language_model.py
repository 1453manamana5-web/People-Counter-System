"""Compare frozen, contrastive, and last-layer adapted Japanese encoders on CPU."""
import argparse
from collections import Counter
import math
from pathlib import Path
import resource
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from tokenizers import Tokenizer

from data import LABELS, atomic, dump, hash_data, hash_file, statistics

MODES = ('frozen','contrast','lora','partial')
MODEL_FILES = ('config.json','tokenizer.json','model.safetensors')


def save_tensor(path,value):
    temp=path.with_suffix('.tmp')
    torch.save(value,temp)
    temp.replace(path)


class LowRank(nn.Module):
    def __init__(self, original):
        super().__init__()
        self.base = original
        self.down = nn.Linear(original.in_features,8,bias=False)
        self.up = nn.Linear(8,original.out_features,bias=False)
        nn.init.zeros_(self.up.weight)

    def forward(self, inputs):
        return self.base(inputs)+2*self.up(self.down(inputs))


class Meaning(nn.Module):
    def __init__(self, directory, mode):
        super().__init__()
        from transformers import AutoModel

        self.mode=mode
        self.tokenizer=Tokenizer.from_file(str(directory/'tokenizer.json'))
        self.tokenizer.enable_padding(pad_id=3,pad_token='[PAD]')
        self.tokenizer.enable_truncation(max_length=96)
        self.base=AutoModel.from_pretrained(directory,local_files_only=True,attn_implementation='eager')
        self.base.requires_grad_(False).eval()
        if mode=='lora':
            last=self.base.layers[-1].attn
            last.Wqkv=LowRank(last.Wqkv)
            last.Wo=LowRank(last.Wo)
        if mode=='partial':
            self.base.layers[-1].requires_grad_(True)
        self.head = nn.Linear(256,len(LABELS)) if mode=='frozen' else nn.Sequential(
            nn.Linear(256,128),nn.LayerNorm(128),nn.GELU(),nn.Linear(128,len(LABELS)))
        self.project = nn.Linear(256,96,bias=False) if mode=='contrast' else None

    def features(self,texts):
        items=self.tokenizer.encode_batch(['トピック: '+value for value in texts])
        ids=torch.as_tensor([item.ids for item in items],dtype=torch.long)
        mask=torch.as_tensor([item.attention_mask for item in items],dtype=torch.long)
        hidden=self.base(input_ids=ids,attention_mask=mask).last_hidden_state
        pooled=(hidden*mask.unsqueeze(-1)).sum(1)/mask.sum(1,keepdim=True).clamp_min(1)
        return F.normalize(pooled,dim=1)

    def forward(self,features):
        return self.head(features*12)

    def exported(self):
        return {name:p.detach().clone() for name,p in self.named_parameters() if p.requires_grad}

    def restore(self,weights):
        params={name:p for name,p in self.named_parameters() if p.requires_grad}
        if params.keys()!=weights.keys():
            raise ValueError('Checkpoint does not match model parameters')
        with torch.no_grad():
            for name,param in params.items():
                param.copy_(weights[name])

    @torch.inference_mode()
    def probabilities(self,texts):
        if not texts:
            return np.empty((0,len(LABELS)),dtype=np.float32)
        self.eval()
        return torch.cat([self(self.features(texts[i:i+48])).softmax(-1) for i in range(0,len(texts),48)]).numpy()


def contrastive(project,features,labels):
    vec=F.normalize(project(features),dim=1)
    distance=vec@vec.T/.14
    diagonal=torch.eye(len(vec),dtype=torch.bool)
    same=(labels[:,None]==labels[None,:]) & ~diagonal
    available=same.any(1)
    if not available.any():
        return distance.sum()*0
    log_partition=distance.masked_fill(diagonal,-1e4).logsumexp(1)
    mean_positive=(distance*same).sum(1)/same.sum(1).clamp_min(1)
    return (log_partition-mean_positive)[available].mean()


def score(rows,probs):
    got=probs.argmax(1).tolist()
    by=Counter()
    total=Counter()
    for row,idx in zip(rows,got,strict=True):
        name=row['label']
        hit=int(LABELS[idx]==name)
        group='knowledge' if name.startswith('explain:') else ('scope_free' if name in ('outside','operate') else 'operation')
        by[group+'_n']+=1
        by[group+'_exact']+=hit
        total['exact']+=hit
        total['wrong_operation_requests']+=int(LABELS[idx]=='operate' and name not in ('operate','recover'))
    return {'n':len(rows),**total,**by},[LABELS[i] for i in got]


def train(args):
    torch.set_num_threads(1)
    torch.manual_seed(args.seed)
    rng=torch.Generator().manual_seed(args.seed)
    rows,upstream=atomic(args.source)
    args.out.mkdir(parents=True,exist_ok=True)
    weights_hash={name:hash_file(args.assets/name) for name in MODEL_FILES}
    context={'kind':args.mode,'seed':args.seed,'asset_sha256':weights_hash,
             'corpus_sha256':hash_data(rows),'upstream_sha256':upstream,
             'source_sha256':{name:hash_file(Path(__file__).with_name(name)) for name in ('language_model.py','data.py','examples.json')}}
    model=Meaning(args.assets,args.mode)
    learning_rate={'frozen':.024,'contrast':.004,'lora':.004,'partial':.0018}[args.mode]
    named=[(name,p) for name,p in model.named_parameters() if p.requires_grad]
    head=[p for name,p in named if not name.startswith('base.')]
    changed=[p for name,p in named if name.startswith('base.')]
    opt=torch.optim.AdamW([{'params':head,'lr':learning_rate},{'params':changed,'lr': .0015 if args.mode=='lora' else .00015}])
    progress=args.out/'resume.pt'
    winner=args.out/'candidate.pt'
    curve=[]
    best=(-1,-1)
    if progress.exists():
        saved=torch.load(progress,weights_only=True)
        if saved['context']!=context:
            raise ValueError('Training inputs changed; use a new directory')
        model.restore(saved['weights'])
        opt.load_state_dict(saved['optimizer'])
        rng.set_state(saved['rng'])
        curve=saved['curve']
        best=tuple(saved['best'])
    started=time.monotonic()
    text=[row['text'] for row in rows['train']]
    dev=[row['text'] for row in rows['validation']]
    labels=torch.tensor([LABELS.index(row['label']) for row in rows['train']])
    frequency=labels.bincount(minlength=len(LABELS)).clamp(min=1).float()
    sample=frequency.rsqrt()[labels]
    static=args.mode in ('frozen','contrast')
    features=None
    if static:
        with torch.no_grad():
            features=torch.cat([model.features(text[start:start+48]) for start in range(0,len(text),48)])
            dev_features=torch.cat([model.features(dev[start:start+48]) for start in range(0,len(dev),48)])
    for epoch in range(len(curve),args.epochs):
        losses=[]
        model.base.eval()
        model.head.train()
        permutation=torch.multinomial(sample,len(sample),replacement=True,generator=rng)
        for batch in permutation.split(40):
            if time.monotonic()-started>=args.seconds or resource.getrusage(resource.RUSAGE_SELF).ru_maxrss>args.memory_mib*1024:
                print('Stopped on resource limit',flush=True)
                return
            embed=features[batch] if static else model.features([text[i] for i in batch.tolist()])
            logits=model(embed)
            loss=F.cross_entropy(logits,labels[batch])
            if model.project is not None:
                loss=loss+.25*contrastive(model.project,embed,labels[batch])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_([p for _,p in named],3)
            opt.step()
            losses.append(float(loss.detach()))
        model.eval()
        with torch.inference_mode():
            probs=model(dev_features).softmax(-1).numpy() if static else model.probabilities(dev)
        metrics,predictions=score(rows['validation'],probs)
        ranked=(metrics['exact'],-metrics.get('wrong_operation_requests',0))
        record={'epoch':epoch+1,'loss':sum(losses)/len(losses),'metrics':metrics,
                'validation_prediction_sha256':hash_data(predictions)}
        if ranked>best:
            best=ranked
            save_tensor(winner,{'kind':args.mode,'context':context,'weights':model.exported(),
                                'epoch':epoch+1,'metrics':metrics,'validation_prediction_sha256':hash_data(predictions)})
            # Re-read actual persisted weights before recording the winner.
            saved=torch.load(winner,weights_only=True)
            model.restore(saved['weights'])
            with torch.inference_mode():
                restored=model(dev_features).softmax(-1).numpy() if static else model.probabilities(dev)
            if hash_data(score(rows['validation'],restored)[1])!=saved['validation_prediction_sha256']:
                raise RuntimeError('Saved weights no longer reproduce the measured evaluation')
            record['checkpoint_sha256']=hash_file(winner)
        curve.append(record)
        save_tensor(progress,{'context':context,'weights':model.exported(),'optimizer':opt.state_dict(),
                             'rng':rng.get_state(),'curve':curve,'best':best})
        dump(args.out/'history.json',{'context':context,'corpus':statistics(rows),'curve':curve,
             'parameter_count':sum(p.numel() for _,p in named),'adapted_parameters':sum(p.numel() for p in changed),
             'elapsed_seconds':time.monotonic()-started,'peak_rss_kib':resource.getrusage(resource.RUSAGE_SELF).ru_maxrss})
        print(args.mode,args.seed,record,flush=True)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('mode',choices=MODES)
    p.add_argument('out',type=Path)
    p.add_argument('assets',type=Path)
    p.add_argument('source',type=Path)
    p.add_argument('--epochs',type=int,default=12)
    p.add_argument('--seed',type=int,default=71)
    p.add_argument('--seconds',type=int,default=180)
    p.add_argument('--memory-mib',type=int,default=1800)
    args=p.parse_args()
    if not (1<=args.epochs<=60 and 1<=args.seconds<=900 and 500<=args.memory_mib<=3500):
        p.error('Invalid resource limit')
    train(args)


if __name__=='__main__':
    main()
