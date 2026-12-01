"""Generate complete Apeir programs with a multilingual encoder and a trained decoder."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import time

import numpy as np
import torch
from torch import nn

from corpus import rows, stats
from model import CacheEncoder
from program import decode
from transformer import TextToProgram, START, END, PAD, WIDTH, MAX_OUTPUT, alphabet, canonical, generate_model, padded


SPAN_MAX=10
HASH_DIM=112
SENTENCE=re.compile(r'[。！？!?；;、]|続けて|その後|次に|そして|ところで')


def segments(row):
    text=row['text'].strip()
    current=[text,*[part.strip() for part in SENTENCE.split(text) if part.strip()!=text and len(part.strip())>=5][:4]]
    history=[]
    for item in reversed(row.get('history',[])[-3:]):
        history.append('前の依頼: '+item)
        history.extend('前の依頼: '+part.strip() for part in SENTENCE.split(item) if part.strip()!=item and len(part.strip())>=6)
    return list(dict.fromkeys([*current,*history]))[:SPAN_MAX]


def hashed(text):
    value=np.zeros(HASH_DIM,dtype=np.float32)
    text=''.join(text.split())
    for n in (2,3):
        for i in range(len(text)-n+1):
            key=int.from_bytes(hashlib.blake2s(text[i:i+n].encode(),digest_size=4).digest(),'little')
            value[key%HASH_DIM]+=1 if key&1 else -1
    return value/(np.linalg.norm(value) or 1)


class SemanticNet(TextToProgram):
    def __init__(self,size):
        nn.Module.__init__(self)
        self.pos_in=nn.Embedding(SPAN_MAX,WIDTH)
        self.project=nn.Linear(256+HASH_DIM,WIDTH)
        self.memory=nn.TransformerEncoder(nn.TransformerEncoderLayer(WIDTH,4,WIDTH*2,.12,
            batch_first=True,norm_first=True),1,norm=nn.LayerNorm(WIDTH),enable_nested_tensor=False)
        self.word=nn.Embedding(size,WIDTH,padding_idx=PAD)
        self.pos_out=nn.Embedding(MAX_OUTPUT,WIDTH)
        self.decoder=nn.TransformerDecoder(nn.TransformerDecoderLayer(WIDTH,4,WIDTH*3,.1,
            batch_first=True,norm_first=True),2,norm=nn.LayerNorm(WIDTH))
        self.out=nn.Linear(WIDTH,size,bias=False)

    def embed_input(self,source):
        mask=source.eq(PAD)
        x=self.project(self.table[source]*5)+self.pos_in(torch.arange(source.shape[1],device=source.device))
        return self.memory(x,src_key_padding_mask=mask),mask


def fixtures(encoder,*groups):
    spans=list(dict.fromkeys(phrase for group in groups for row in group for phrase in segments(row)))
    table=torch.tensor(np.concatenate((encoder.get(spans),np.array([hashed(s) for s in spans])),axis=1))
    memory=torch.cat((torch.zeros(4,table.shape[1]),table),dim=0)
    lookup={text:i+4 for i,text in enumerate(spans)}
    vectorized=[[[lookup[text] for text in segments(row)] for row in group] for group in groups]
    return memory,vectorized,len(spans)


class Proposal:
    def __init__(self,assets,path,device='cpu'):
        self.encoder=CacheEncoder(assets)
        self.device=torch.device(device)
        state=torch.load(path,map_location=self.device,weights_only=True)
        if state['signature']['assets']!=self.encoder.signature:
            raise ValueError('Unexpected encoder weights')
        self.alphabet=state['alphabet']
        self.vocab={c:i for i,c in enumerate(self.alphabet)}
        self.net=SemanticNet(len(self.alphabet)).to(self.device)
        self.net.load_state_dict(state['weights'])
        self.net.eval()

    def generate(self,problems):
        memory,vectors,_=fixtures(self.encoder,problems)
        self.net.table=memory.to(self.device)
        data=vectors[0]
        return [value for i in range(0,len(data),24) for value in generate_model(
            self.net,self.vocab,self.alphabet,data[i:i+24],self.device)]


def fit(args):
    started=time.monotonic()
    torch.set_num_threads(args.threads)
    torch.manual_seed(args.seed)
    device=torch.device(args.device)
    encoder=CacheEncoder(args.assets)
    data=rows()
    train,dev=data['train'],data['dev']
    alphabet_list=alphabet(train)
    vocabulary={c:i for i,c in enumerate(alphabet_list)}
    signature={'seed':args.seed,'assets':encoder.signature,'data':hashlib.sha256(canonical(data)).hexdigest(),
               'code':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'batch':args.batch}
    folder=args.directory
    folder.mkdir(parents=True,exist_ok=True)
    cache=folder/'encoder-cache.pt'
    if cache.exists():
        entry=torch.load(cache,map_location='cpu',weights_only=True)
        if entry['signature']!=signature:
            raise ValueError('Encoder cache no longer matches inputs')
        memory,enc,n=entry['memory'],entry['enc'],entry['n']
    else:
        memory,enc,n=fixtures(encoder,train,dev)
        torch.save({'signature':signature,'memory':memory,'enc':enc,'n':n},cache)
    print('encoder-spans',n,'seconds',round(time.monotonic()-started,2),flush=True)
    x,dev_x=enc
    y=[[START,*[vocabulary[c] for c in row['target']],END] for row in train]
    net=SemanticNet(len(alphabet_list)).to(device)
    net.table=memory.to(device)
    optimizer=torch.optim.AdamW(net.parameters(),lr=.0015)
    order=torch.Generator().manual_seed(args.seed)
    curve=[]
    checkpoint=folder/'resume.pt'
    if checkpoint.exists():
        stored=torch.load(checkpoint,map_location='cpu',weights_only=True)
        if stored['signature']!=signature:
            raise ValueError('Training inputs changed')
        net.load_state_dict(stored['weights'])
        optimizer.load_state_dict(stored['optimizer'])
        order.set_state(stored['shuffle'])
        torch.set_rng_state(stored['torch_rng'])
        if device.type=='cuda':
            torch.cuda.set_rng_state(stored['cuda_rng'])
        curve=stored['curve']
    real=[i for i,row in enumerate(train) if not row['source'].startswith('synthetic')]
    mix=torch.tensor([1.]*len(train),dtype=torch.float32)
    mix[real]=6
    best=max((row['generated_exact'] for row in curve),default=-1)
    indices=torch.randperm(len(dev),generator=torch.Generator().manual_seed(610))[:144].tolist()
    reduced=[dev_x[i] for i in indices]
    want=[dev[i]['target'] for i in indices]
    loss_fn=nn.CrossEntropyLoss(ignore_index=PAD)
    for epoch in range(len(curve),args.epochs):
        net.train()
        track=[]
        samples=torch.multinomial(mix,9600,replacement=True,generator=order)
        for selection in samples.split(args.batch):
            source=padded([x[i] for i in selection.tolist()],device)
            target=padded([y[i] for i in selection.tolist()],device)
            optimizer.zero_grad(set_to_none=True)
            logits=net(source,target[:,:-1])
            error=loss_fn(logits.flatten(0,1),target[:,1:].flatten())
            error.backward()
            nn.utils.clip_grad_norm_(net.parameters(),1.)
            optimizer.step()
            track.append(float(error.detach()))
        net.eval()
        result=[z for i in range(0,len(reduced),24) for z in generate_model(
            net,vocabulary,alphabet_list,reduced[i:i+24],device)]
        outcome={'epoch':epoch+1,'loss':sum(track)/len(track),'generated_exact':sum(a==b for a,b in zip(result,want)),
                 'typed':sum(decode(z) is not None for z in result),'dev_n':len(want),
                 'distinct_epoch_requests':len(set(samples.tolist())),'seconds':time.monotonic()-started}
        curve.append(outcome)
        local={'weights':net.state_dict(),'alphabet':alphabet_list,'signature':signature}
        if outcome['generated_exact']>best:
            best=outcome['generated_exact']
            torch.save(local,folder/'weights.pt')
        torch.save({**local,'optimizer':optimizer.state_dict(),'shuffle':order.get_state(),'torch_rng':torch.get_rng_state(),
                    'cuda_rng':torch.cuda.get_rng_state() if device.type=='cuda' else None,'curve':curve},checkpoint.with_suffix('.tmp'))
        checkpoint.with_suffix('.tmp').replace(checkpoint)
        (folder/'study.json').write_text(json.dumps({'curve':curve,'data':stats(data),
                'trainable_parameters':sum(p.numel() for p in net.parameters()),'encoder_spans':n,
                'signature':signature,'device':args.device,'threads':args.threads},ensure_ascii=False,indent=2)+'\n')
        print(outcome,flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('directory',type=Path)
    p.add_argument('--epochs',type=int,default=6)
    p.add_argument('--batch',type=int,default=64)
    p.add_argument('--threads',type=int,default=1)
    p.add_argument('--seed',type=int,default=872)
    p.add_argument('--device',default='cpu')
    fit(p.parse_args())
