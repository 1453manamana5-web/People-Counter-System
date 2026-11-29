"""Train and calibrate a closed-set pointer to a previously parsed goal."""
import argparse
from itertools import combinations
import json
from pathlib import Path
import random

import torch
from torch import nn
from torch.nn import functional as F

from data import dump, hash_data, hash_file
from language_model import save_tensor

HERE=Path(__file__).resolve().parent
KINDS=('count','occupancy','dwell','audit','integrity','diagnose','recover','compare','explain','clarify')
UNKNOWN=KINDS.index('clarify')


def examples():
    source=json.loads((HERE/'reference_examples.json').read_text())
    rows={}
    for split,phrases in source.items():
        values=[]
        rng=random.Random(118 if split=='train' else 137)
        for kind,texts in phrases.items():
            for text in texts:
                others=[item for item in KINDS[:-1] if item!=kind]
                for pair in rng.sample(list(combinations(others,2)),7 if split=='train' else 4):
                    options=list(pair)
                    if kind!='clarify':
                        options.append(kind)
                    rng.shuffle(options)
                    values.append((text,options,kind))
        rows[split]=values
    return rows


class Pointer(nn.Module):
    def __init__(self):
        super().__init__()
        self.head=nn.Sequential(nn.Linear(256,64),nn.GELU(),nn.Linear(64,len(KINDS)))

    def forward(self,features):
        return self.head(features*10)


def encode(rows,base):
    texts=sorted({record[0] for record in rows})
    x=torch.from_numpy(base.embed(texts))
    vectors=dict(zip(texts,x,strict=True))
    features=torch.stack([vectors[text] for text,_,_ in rows])
    mask=torch.tensor([[key in options or key=='clarify' for key in KINDS] for _,options,_ in rows])
    true=torch.tensor([KINDS.index(label) for _,_,label in rows])
    return features,mask,true


def decide(values,mask,cutoff):
    probabilities=values.masked_fill(~mask,-torch.inf).softmax(-1)
    first,indices=probabilities.topk(2)
    return torch.where((first[:,0]>=cutoff)&((first[:,0]-first[:,1])>=.18),indices[:,0],UNKNOWN)


@torch.inference_mode()
def measure(output,mask,labels,threshold):
    got=decide(output,mask,threshold)
    return {'n':len(labels),'exact':int(got.eq(labels).sum()),'answerable_n':int(labels.ne(UNKNOWN).sum()),
            'answerable_exact':int((got.eq(labels)&labels.ne(UNKNOWN)).sum()),
            'unnecessary_clarification':int((got.eq(UNKNOWN)&labels.ne(UNKNOWN)).sum()),
            'false_reference':int((got.ne(UNKNOWN)&labels.eq(UNKNOWN)).sum())}


class ReferencePicker:
    def __init__(self,path,base):
        saved=torch.load(path,weights_only=True,map_location='cpu')
        if base.signature!=saved['assets']:
            raise ValueError('Reference embedding assets changed')
        self.base=base
        self.threshold=saved['threshold']
        self.model=Pointer()
        self.model.load_state_dict(saved['weights'])
        self.model.eval()
        self.cache={}

    @torch.inference_mode()
    def pick(self,text,choices):
        if text not in self.cache:
            self.cache[text]=self.model(torch.from_numpy(self.base.embed([text])))
        visible=torch.tensor([[key in choices or key=='clarify' for key in KINDS]])
        idx=int(decide(self.cache[text],visible,self.threshold).item())
        return KINDS[idx] if idx!=UNKNOWN else None


def train(args):
    import time
    from semantic import Ruri

    started=time.monotonic()
    torch.manual_seed(args.seed)
    torch.set_num_threads(1)
    rng=torch.Generator().manual_seed(args.seed)
    rows=examples()
    base=Ruri(args.assets)
    x,m,y=encode(rows['train'],base)
    vx,vm,vy=encode(rows['validation'],base)
    pointer=Pointer()
    opt=torch.optim.AdamW(pointer.parameters(),lr=.006)
    out=args.out
    out.mkdir(exist_ok=True,parents=True)
    losses=[]
    for _ in range(22):
        if time.monotonic()-started>40:
            raise TimeoutError('Reference training deadline')
        errors=[]
        for batch in torch.randperm(len(x),generator=rng).split(40):
            loss=F.cross_entropy(pointer(x[batch]).masked_fill(~m[batch],-1e4),y[batch])
            opt.zero_grad()
            loss.backward()
            opt.step()
            errors.append(float(loss.detach()))
        losses.append(sum(errors)/len(errors))
    reports={threshold:measure(pointer(vx),vm,vy,threshold) for threshold in (.54,.68,.78,.86)}
    selected=max(reports,key=lambda t:(-reports[t]['false_reference'],reports[t]['exact']))
    state={'assets':base.signature,'weights':pointer.state_dict(),'threshold':selected,
           'development_sha256':hash_data(rows['validation']),'train_sha256':hash_data(rows['train']),
           'source_sha256':hash_file(Path(__file__))}
    save_tensor(out/'reference.pt',state)
    save_tensor(out/'reference-resume.pt',{**state,'optimizer':opt.state_dict(),'rng':rng.get_state(),'loss':losses})
    restored=torch.load(out/'reference.pt',weights_only=True)
    pointer.load_state_dict(restored['weights'])
    if measure(pointer(vx),vm,vy,selected)!=reports[selected]:
        raise RuntimeError('Saved pointer changed development predictions')
    dump(out/'reference-study.json',{'rows':{key:len(value) for key,value in rows.items()},
          'distinct_text':{key:len({row[0] for row in value}) for key,value in rows.items()},
          'threshold':selected,'loss':losses,'development':reports,'candidate_sha256':hash_file(out/'reference.pt'),
          'seconds':time.monotonic()-started,'checkpoint':state['source_sha256']})
    print(selected,reports,flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('out',type=Path)
    p.add_argument('assets',type=Path)
    p.add_argument('--seed',type=int,default=94)
    train(p.parse_args())
