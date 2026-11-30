"""Frozen Japanese embeddings plus a learned clause-level goal selector."""
import argparse
import gzip
import json
from collections import Counter
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn

from training import Encoder, HERE, save, sha


LABELS=('knowledge','outside','count','count_in','count_out','occupancy','dwell',
        'audit','integrity','diagnose','recover','operate','compare')


def head():
    return nn.Sequential(nn.Linear(256,80),nn.GELU(),nn.Linear(80,len(LABELS)))


def read_atomic():
    corpus=HERE.parent/'breakthrough70/artifacts/training-data.json.gz'
    with gzip.open(corpus,'rt') as stream:
        rows=json.load(stream)['utterance_classification']
    def annotated(key):
        return [(row['text'],'knowledge' if row['label'].startswith('explain:') else row['label'])
                for row in rows[key]]
    return annotated('train'),annotated('validation'),{'archived_utterances':sha(corpus)}


def train(assets,folder,seed,epochs):
    torch.set_num_threads(1)
    torch.manual_seed(seed)
    clock=time.monotonic()
    encoder=Encoder(assets)
    old,dev,corpora=read_atomic()
    def features(rows):
        return torch.from_numpy(encoder.get([text for text,_ in rows]))*12,torch.tensor(
            [LABELS.index(label) for _,label in rows])
    x,y=features(old)
    dx,dy=features(dev)
    model=head()
    optimizer=torch.optim.AdamW(model.parameters(),lr=.004)
    weights=torch.bincount(y,minlength=len(LABELS)).clamp(min=1).float().pow(-.45)
    rng=torch.Generator().manual_seed(seed)
    folder.mkdir(parents=True,exist_ok=True)
    checkpoint=folder/'resume.pt'
    signature={'training_source':sha(Path(__file__)),'corpora':corpora,'example_count':len(old),
               'assets':encoder.signature,'seed':seed}
    history=[]
    if checkpoint.exists():
        state=torch.load(checkpoint,map_location='cpu',weights_only=True)
        if state['signature']!=signature:
            raise ValueError('Training inputs changed')
        model.load_state_dict(state['weights'])
        optimizer.load_state_dict(state['optimizer'])
        rng.set_state(state['rng'])
        history=state['history']
    best=-1 if not history else max(item['dev_correct'] for item in history)
    for epoch in range(len(history),epochs):
        total=0.0
        for places in torch.randperm(len(x),generator=rng).split(64):
            loss=nn.functional.cross_entropy(model(x[places]),y[places],weight=weights)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            total+=loss.item()*len(places)
        with torch.inference_mode():
            predictions=model(dx).argmax(1)
            correct=int((predictions==dy).sum())
        history.append({'epoch':epoch+1,'mean_loss':total/len(x),'dev_correct':correct})
        if correct>best:
            torch.save({'weights':model.state_dict(),'assets':encoder.signature,'signature':signature},folder/'weights.pt')
            best=correct
        state={'weights':model.state_dict(),'optimizer':optimizer.state_dict(),'rng':rng.get_state(),
               'signature':signature,'history':history}
        staging=checkpoint.with_suffix('.tmp')
        torch.save(state,staging)
        staging.replace(checkpoint)
    save(folder/'study.json',{'training_n':len(old),'training_counts':Counter(label for _,label in old),
        'development_n':len(dev),'best_development_correct':best,'epochs':history,'seconds':time.monotonic()-clock,
        'parameters':sum(p.numel() for p in model.parameters()),'checkpoint_sha256':sha(folder/'weights.pt')})
    print(best,len(dev),flush=True)


class Router:
    def __init__(self,path,encoder):
        state=torch.load(path,map_location='cpu',weights_only=True)
        if state['assets']!=encoder.signature:
            raise ValueError('Clause router uses different embeddings')
        self.model=head()
        self.model.load_state_dict(state['weights'])
        self.model.eval()

    @torch.inference_mode()
    def rank(self,system,clauses):
        system.prime(clauses)
        x=torch.from_numpy(np.asarray([system.cached[text] for text in clauses]))*12
        scores=self.model(x).softmax(dim=-1).numpy()
        return [{label:float(value) for label,value in zip(LABELS,row,strict=True)} for row in scores]


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets',type=Path)
    parser.add_argument('folder',type=Path)
    parser.add_argument('--seed',type=int,default=125)
    parser.add_argument('--epochs',type=int,default=20)
    args=parser.parse_args()
    if not 1<=args.epochs<=40:
        parser.error('Epoch limit')
    train(args.assets,args.folder,args.seed,args.epochs)
