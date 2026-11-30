"""Train a shared compact encoder head for language goals, guards and revision focus."""
import argparse
from collections import Counter
from pathlib import Path
import random
import sys
import time

import numpy as np
import torch
from torch import nn

from forge import GOALS, GUARDS, PATCHES, OPERATIONS, program_corpus, supervised

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'unification'))
from training import Encoder, save, sha

LABELS={'goal':tuple((*GOALS,*OPERATIONS)),'guard':tuple(GUARDS),'patch':tuple(PATCHES)}


class SlotHeads(nn.Module):
    def __init__(self):
        super().__init__()
        self.project=nn.Sequential(nn.Linear(256,112),nn.GELU(),nn.LayerNorm(112))
        self.heads=nn.ModuleDict({kind:nn.Linear(112,len(keys)) for kind,keys in LABELS.items()})

    def forward(self,x,kind):
        return self.heads[kind](self.project(x*10))


class CacheEncoder(Encoder):
    def get(self,items,document=False):
        prefix='検索文書: ' if document else '検索クエリ: '
        vectors=[]
        for start in range(0,len(items),24):
            vectors.extend(self.model.embed([prefix+x for x in items[start:start+24]]))
        return np.asarray(vectors,dtype=np.float32)


class ParserModel:
    def __init__(self,assets,weights):
        self.encoder=CacheEncoder(assets)
        state=torch.load(weights,map_location='cpu',weights_only=True)
        if state['signature']['assets']!=self.encoder.signature:
            raise ValueError('Different Japanese encoder assets')
        self.model=SlotHeads()
        self.model.load_state_dict(state['weights'])
        self.model.eval()
        self.cached={}

    def prime(self,texts):
        missing=list(dict.fromkeys(text for text in texts if text and text not in self.cached))
        if missing:
            self.cached.update(zip(missing,self.encoder.get(missing),strict=True))

    @torch.inference_mode()
    def classify(self,text,kind):
        self.prime([text])
        x=torch.from_numpy(self.cached[text])
        scores=self.model(x,kind).softmax(-1)
        return sorted(zip(LABELS[kind],scores.tolist(),strict=True),key=lambda row:-row[1])


def fit(args):
    torch.set_num_threads(1)
    torch.manual_seed(args.seed)
    rng=random.Random(args.seed)
    started=time.monotonic()
    out=args.output
    out.mkdir(exist_ok=True,parents=True)
    encoder=CacheEncoder(args.assets)
    train,dev=supervised()
    structured=list(program_corpus(906,12500))
    # Each program contributes two governed action spans and a conditional observation.
    # Unique strings are embedded once. Program sampling retains whole episode boundaries.
    programs=[[(step['text'],'goal',step['goal']) for step in item['steps']]+
              [(item['condition_text'],'guard',item['condition']['kind'])] for item in structured]
    all_text=list(dict.fromkeys(text for text,_,_ in [*train,*dev,*(s for p in programs for s in p)]))
    used={row[0] for row in train}
    locked={row[0] for row in dev}
    programs=[[x for x in program if x[0] not in locked] for program in programs]
    index={text:i for i,text in enumerate(all_text)}
    vec=torch.from_numpy(encoder.get(all_text))
    net=SlotHeads()
    opt=torch.optim.AdamW(net.parameters(),lr=.0023)
    signature={'assets':encoder.signature,'seed':args.seed,'training':sha(Path(__file__)),
               'forge':sha(Path(__file__).with_name('forge.py')),'program_sampling':not args.atomic_only}
    resume=out/'resume.pt'
    curve=[]
    if resume.exists():
        state=torch.load(resume,map_location='cpu',weights_only=True)
        if state['signature']!=signature:
            raise ValueError('Training inputs modified')
        net.load_state_dict(state['weights'])
        opt.load_state_dict(state['optimizer'])
        rng.setstate(state['rng'])
        curve=state['curve']
    def batch(rows):
        for kind,keys in LABELS.items():
            part=[(index[t],keys.index(y)) for t,k,y in rows if k==kind]
            if part:
                x,y=map(torch.tensor,zip(*part))
                yield kind,vec[x],y
    best=max((row['score'] for row in curve),default=-1)
    valid=list(batch(dev))
    for epoch in range(len(curve),args.epochs):
        order=train.copy()
        rng.shuffle(order)
        sampled=rng.sample(programs,1800) if not args.atomic_only else []
        losses=[]
        for offset in range(0,len(order),112):
            segment=order[offset:offset+112]
            if sampled:
                begin=(offset//112)*40
                segment+= [row for group in sampled[begin:begin+40] for row in group]
            opt.zero_grad()
            loss=sum(nn.functional.cross_entropy(net(x,k),y) for k,x,y in batch(segment))
            loss.backward()
            opt.step()
            losses.append(float(loss.detach()))
        with torch.inference_mode():
            checks={k:[int((net(x,k).argmax(1)==y).sum()),len(y)] for k,x,y in valid}
        score=sum(p/n for p,n in checks.values())/len(checks)
        curve.append({'epoch':epoch+1,'loss':sum(losses)/len(losses),'dev':checks,'score':score})
        state={'weights':net.state_dict(),'optimizer':opt.state_dict(),'signature':signature,
               'rng':rng.getstate(),'curve':curve}
        torch.save(state,resume.with_suffix('.tmp'))
        resume.with_suffix('.tmp').replace(resume)
        if score>best:
            best=score
            torch.save({'weights':net.state_dict(),'signature':signature},out/'weights.pt')
    frequencies=Counter(head for _,head,_ in train)
    programs_text={x[0] for program in programs for x in program}
    save(out/'study.json',{'training_spans':dict(frequencies),'distinct_supervised_strings':len(used),
          'distinct_program_spans':len(programs_text),'synthetic_program_candidates':len(programs),
          'validation_spans':len(dev),'curve':curve,'parameters':sum(p.numel() for p in net.parameters()),
          'best_macro_slot_accuracy':best,'seconds':time.monotonic()-started,
          'sha256':sha(out/'weights.pt'),'signature':signature})
    print(len(train),len(programs),len(dev),round(best,4),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--seed',type=int,default=17)
    p.add_argument('--epochs',type=int,default=16)
    p.add_argument('--atomic-only',action='store_true')
    args=p.parse_args()
    if not 1<=args.epochs<=32:
        p.error('Epoch limit')
    fit(args)
