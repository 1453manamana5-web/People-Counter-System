"""Train and evaluate fact retrieval with per-facet lexical and learned evidence."""
import argparse
from collections import Counter
import json
from math import log
from pathlib import Path
import random
import re
import sys
import time

import numpy as np
import torch
from torch import nn

from model import CacheEncoder
from training import CATALOG, FACTS, save, sha
from integration import normalized, result_evidence

HERE=Path(__file__).resolve().parent
HINTS=HERE.parent/'unification/concepts.json'
DOC_KEYS=list(FACTS)
RELATED={x['id']:set(x['related']) for x in CATALOG['topics']}
TOPICS={x['id']:x['terms'] for x in CATALOG['topics']}


def pieces(text):
    return tuple(v.strip() for v in re.split(
        r'[。；;？！!?、]|と、|と(?=(?:それ|同時|実際|未同期|承認|表示|結果|開始|前提|後段|回収|設定))|'
        r'ならびに|そのうえで|および|併せて|あわせて|それぞれ|それに加えて',text) if len(v.strip())>=6)


def grams(text):
    text=re.sub(r'[\s、。・!?？！:「」（）()]','',normalized(text))
    return Counter(text[i:i+n] for n in (2,3) for i in range(len(text)-n+1))


def documents():
    return [f"{v['title']}。{v['text']}" for v in FACTS.values()]


def source_data():
    hints=json.loads(HINTS.read_text())
    train={}
    dev=[]
    for j,(key,fact) in enumerate(FACTS.items()):
        train[fact['text']]=j
        examples=hints.get(key,[])
        for phrase in examples:
            train[phrase]=j
        parts=pieces(fact['text'])
        if len(parts)>1 and len(parts[-1])>=9 and j%3==0:
            # Hold out a source fragment. The associated fact remains available as a document.
            dev.append((parts[-1],j))
            for stem in parts[:-1]:
                train.setdefault(stem,j)
        elif len(parts)>1:
            for stem in parts:
                train.setdefault(stem,j)
        if examples:
            first=examples[0]
            train.setdefault(f"{fact['title']}で確認する {first}",j)
    withheld={utterance for utterance,_ in dev}
    return [(t,i) for t,i in train.items() if t not in withheld],dev


class FactRank(nn.Module):
    def __init__(self):
        super().__init__()
        self.query=nn.Linear(256,80,bias=False)
        self.document=nn.Linear(256,80,bias=False)

    def forward(self,q,d):
        learned=nn.functional.normalize(self.query(q),dim=-1)@nn.functional.normalize(self.document(d),dim=-1).T
        return 12*learned+5*(q@d.T)


def train(assets,out,seed,epochs):
    started=time.monotonic()
    torch.manual_seed(seed)
    torch.set_num_threads(1)
    new=CacheEncoder(assets)
    d=torch.from_numpy(new.get(documents(),document=True))
    train_rows,dev_rows=source_data()
    all_rows=train_rows+dev_rows
    v=torch.from_numpy(new.get([text for text,_ in all_rows]))
    y=torch.tensor([label for _,label in all_rows])
    boundary=len(train_rows)
    shape=[(i,j) for i in range(len(all_rows)-len(dev_rows)) for j in range(i+1,boundary) if y[i]!=y[j]]
    keep=random.Random(seed).sample(shape,min(3840,len(shape)))
    # A shared question embedding is given either one evidence label or two soft targets.
    # The pooled pair is only a training approximation. Inference sees real Japanese spans.
    net=FactRank()
    opt=torch.optim.AdamW(net.parameters(),lr=.004)
    order=torch.Generator().manual_seed(seed)
    out.mkdir(parents=True,exist_ok=True)
    track=[]
    checkpoint=out/'resume.pt'
    signature={'assets':new.signature,'hints':sha(HINTS),'source':sha(Path(__file__)),'seed':seed}
    if checkpoint.exists():
        state=torch.load(checkpoint,map_location='cpu',weights_only=True)
        if state['signature']!=signature:
            raise ValueError('Source inputs changed')
        net.load_state_dict(state['weights'])
        opt.load_state_dict(state['optimizer'])
        order.set_state(state['rng'])
        track=state['curve']
    best=max((x['recall_at_3'] for x in track),default=-1)
    for epoch in range(len(track),epochs):
        losses=[]
        for batch in torch.randperm(boundary,generator=order).split(48):
            selected=torch.randint(len(keep),(len(batch),),generator=order)
            a,b=map(torch.tensor,zip(*(keep[index] for index in selected.tolist())))
            q=nn.functional.normalize(v[a]+v[b],dim=-1)
            pair=net(q,d)
            loss=nn.functional.cross_entropy(net(v[batch],d),y[batch])+.35*(
                nn.functional.cross_entropy(pair,y[a])+nn.functional.cross_entropy(pair,y[b]))
            opt.zero_grad()
            loss.backward()
            opt.step()
            losses.append(float(loss.detach()))
        with torch.inference_mode():
            ranked=net(v[boundary:],d).topk(3,dim=-1).indices
            hit=int((ranked==y[boundary:,None]).any(dim=1).sum())
        track.append({'epoch':epoch+1,'loss':sum(losses)/len(losses),'recall_at_3':hit})
        state={'weights':net.state_dict(),'optimizer':opt.state_dict(),'curve':track,
               'rng':order.get_state(),'signature':signature}
        torch.save(state,checkpoint.with_suffix('.tmp'))
        checkpoint.with_suffix('.tmp').replace(checkpoint)
        if hit>best:
            best=hit
            torch.save({'weights':net.state_dict(),'signature':signature},out/'weights.pt')
    status={'parameters':sum(p.numel() for p in net.parameters()),'train_source_spans':len(train_rows),
            'synthetic_pooled_pairs':len(keep),'dev_source_fragments':len(dev_rows),'best_dev_recall_at_3':best,
            'seconds':time.monotonic()-started,'curve':track,'signature':signature,
            'sha256':sha(out/'weights.pt')}
    save(out/'study.json',status)
    print(len(train_rows),len(dev_rows),best,flush=True)


class Evidence:
    def __init__(self,assets,checkpoint=None):
        self.encoder=CacheEncoder(assets)
        self.d=torch.from_numpy(self.encoder.get(documents(),document=True))
        self.keywords=[]
        hints=json.loads(HINTS.read_text())
        for key in DOC_KEYS:
            fact=FACTS[key]
            self.keywords.append(grams(' '.join([fact['title'],fact['text'],*hints.get(key,[])])))
        frequency=Counter(term for terms in self.keywords for term in terms)
        n=len(self.keywords)
        self.idf={term:log(1+(n+1)/(1+degree)) for term,degree in frequency.items()}
        self.net=None
        self.cache={}
        if checkpoint is not None:
            saved=torch.load(checkpoint,map_location='cpu',weights_only=True)
            if saved['signature']['assets']!=self.encoder.signature:
                raise ValueError('Ruri assets changed')
            self.net=FactRank()
            self.net.load_state_dict(saved['weights'])
            self.net.eval()

    @torch.inference_mode()
    def retrieve(self,text,old):
        queries=list(dict.fromkeys([text,*pieces(text)[:4]]))
        missing=[value for value in queries if value not in self.cache]
        if missing:
            self.cache.update(zip(missing,self.encoder.get(missing),strict=True))
        x=torch.from_numpy(np.array([self.cache[q] for q in queries]))
        sem=(x@self.d.T).numpy()
        prob=np.zeros_like(sem)
        if self.net is not None:
            prob=self.net(x,self.d).softmax(-1).numpy()
        previous={item['id']:index for index,item in enumerate(old)}
        values=[]
        for index,part in enumerate(queries):
            tokens=grams(part)
            weight=sum(self.idf.get(term,0) for term in tokens)
            lexical=np.array([sum(self.idf[term] for term in tokens.keys()&doc.keys())/(weight or 1)
                              for doc in self.keywords])
            legacy=np.array([.06/(1+previous[k]) if k in previous else 0. for k in DOC_KEYS])
            values.append(sem[index]+.9*lexical+legacy+.13*np.sqrt(prob[index]))
        # Preserve slots for the most relevant facts of each facet, including a second fact within a topic.
        chosen=[]
        average=np.maximum(values[0],np.max(values,axis=0)-.12)
        candidates=[np.argsort(-score)[:3] for score in values]
        anchor_topics={FACTS[DOC_KEYS[i]]['topic'] for i in candidates[0]}
        for i,k in enumerate(DOC_KEYS):
            if any(FACTS[k]['topic'] in RELATED.get(anchor,()) for anchor in anchor_topics):
                average[i]+=.03
        for indices in [candidates[0][:2],*(item[:1] for item in candidates[1:])]:
            for i in indices:
                if i not in chosen:
                    chosen.append(i)
        chosen.extend(i for i in np.argsort(-average) if i not in chosen)
        return result_evidence([DOC_KEYS[i] for i in chosen[:6]])

    def answer(self,text,base):
        if base.get('mode')!='knowledge':
            return base
        evidence=self.retrieve(text,base['evidence'])
        return {**base,'evidence':evidence,'text':'\n'.join(
            item['text']+' ['+item['id']+']' for item in evidence)}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--seed',type=int,default=241)
    p.add_argument('--epochs',type=int,default=15)
    args=p.parse_args()
    if not 1<=args.epochs<=30:
        p.error('Epoch limit')
    train(args.assets,args.output,args.seed,args.epochs)
