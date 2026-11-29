"""Learn clause boundaries from span supervision, independent of semantic decoding."""
import argparse
import json
from pathlib import Path
import random
import time

import torch
from torch import nn
from torch.nn import functional as F

from corpus import build
from contract import normalize
from experiment import checkpoint, score, selection, write
from factorized import program_for, pieces
from program_model import canonical, file_hash
from semantic import Ruri

WIDTH=180
VOCAB=2048
VS=('。','、次に','。続いて','、さらに','。引き続き','。また、','、合わせて','、そのうえで','、併せて','。その後')
DV=('。もう一つ、','、ついでに','。続けて','、あわせて','、別件で','。')
PARENTHETICAL=('前の値は使わず、','分かる範囲で、','比較の条件はそのままで、','記録があれば、','日程は変えず、')


def boundary_corpus(source, validation):
    rng=random.Random(154 if validation else 152)
    scopes=[r for r in source if r['family']=='scope']
    negative=[(normalize(r['text']),[]) for r in source if len(r['expected'])<=1]
    words=DV if validation else VS
    corpus=dict(negative)
    for i in range(650 if validation else 2500):
        count=3 if i%6==0 else 2
        tasks=rng.sample(scopes,count)
        if len({task['expected'][0]['goal'] for task in tasks})==1 and i%3:
            continue
        parts=[normalize(task['text']) for task in tasks]
        if i%2==0:
            parts[i%len(parts)]=rng.choice(PARENTHETICAL)+parts[i%len(parts)]
        positions=[]
        text=parts[0]
        for part in parts[1:]:
            text+=rng.choice(words)
            positions.append(len(text))
            text+=part
        if len(text)<WIDTH:
            corpus[text]=positions
    for term in PARENTHETICAL:
        for r in rng.sample(scopes,min(50,len(scopes))):
            corpus[term+normalize(r['text'])]=[]
    return list(corpus.items())


def tensors(rows):
    x=torch.zeros(len(rows),WIDTH,dtype=torch.long)
    y=torch.zeros(len(rows),WIDTH)
    for i,(text,positions) in enumerate(rows):
        codes=[1+ord(ch)%(VOCAB-1) for ch in text[:WIDTH]]
        if codes:
            x[i,:len(codes)]=torch.tensor(codes)
        y[i,positions]=1
    return x,y


class Splitter(nn.Module):
    def __init__(self):
        super().__init__()
        self.tokens=nn.Embedding(VOCAB,24,padding_idx=0)
        self.network=nn.Sequential(nn.Conv1d(24,48,9,padding=4),nn.GELU(),
                                   nn.Conv1d(48,32,9,padding=4),nn.GELU(),nn.Conv1d(32,1,1))

    def forward(self,x):
        return self.network(self.tokens(x).transpose(1,2)).squeeze(1)


def delimit(text,values,threshold):
    probability=values.sigmoid()
    offsets=[i for i in range(2,min(WIDTH,len(text))-3) if probability[i]>=threshold and
             i==int(probability[max(0,i-3):i+4].argmax())+max(0,i-3)]
    if len(offsets)>2:
        offsets=sorted(sorted(offsets,key=lambda i:-float(probability[i]))[:2])
    return [text[a:b] for a,b in zip([0,*offsets],[*offsets,len(text)],strict=True)]


@torch.inference_mode()
def plan(model,state,rows,ruri,threshold,mode='learned'):
    decoder=nn.Linear(256,10)
    decoder.load_state_dict(state['weights'])
    decoder.eval()
    if ruri.signature!=state['assets']:
        raise ValueError('Changed semantic assets')
    reported=[normalize(row['text']) for row in rows]
    chars,_=tensors([(text,[]) for text in reported])
    out=torch.cat([model(chunk) for chunk in chars.split(64)])
    learned=[delimit(text,values,threshold) for text,values in zip(reported,out,strict=True)]
    rules=[pieces(row) for row in rows]
    groups=learned if mode=='learned' else rules
    unique=sorted({normalize(part) for row,clauses in zip(rows,groups,strict=True)
                   for part in (*row['history'][-2:],*clauses)})
    cache={}
    for i in range(0,len(unique),32):
        subset=unique[i:i+32]
        cache.update(zip(subset,ruri.embed(subset),strict=True))
    return [program_for(decoder,row,clauses,cache,*state['thresholds'])
            for row,clauses in zip(rows,groups,strict=True)]


def fit(args):
    torch.set_num_threads(1)
    torch.manual_seed(261)
    rng=torch.Generator().manual_seed(261)
    data=build()
    train=boundary_corpus(data['train'],False)
    held=boundary_corpus(data['validation'],True)
    char, target=tensors(train)
    check, check_targets=tensors(held)
    models=Splitter()
    opt=torch.optim.AdamW(models.parameters(),lr=.003)
    semantic_state=torch.load(args.factor,weights_only=True)
    ruri=Ruri(args.assets)
    tag='boundary-program-v1'
    args.out.mkdir(exist_ok=True,parents=True)
    history=[]
    start=time.monotonic()
    for epoch in range(8):
        totals=[]
        models.train()
        for idx in torch.randperm(len(char),generator=rng).split(96):
            if time.monotonic()-start>120:
                raise TimeoutError('Boundary budget exhausted')
            pred=models(char[idx])
            keep=char[idx].ne(0)
            error=F.binary_cross_entropy_with_logits(pred[keep],target[idx][keep],pos_weight=torch.tensor(18.))
            opt.zero_grad()
            error.backward()
            opt.step()
            totals.append(float(error.detach()))
        history.append(sum(totals)/len(totals))
    models.eval()
    with torch.inference_mode():
        logits=torch.cat([models(chunk) for chunk in check.split(64)])
    def boundary_score(t):
        full=0
        for row,logit in zip(held,logits,strict=True):
            parts=delimit(row[0],logit,t)
            full+=[sum(map(len,parts[:i])) for i in range(1,len(parts))]==row[1]
        return full
    # Text segmentation selection excludes all independent language items.
    threshold=max((.50,.65,.8,.9),key=boundary_score)
    dev=data['validation']
    learned=plan(models,semantic_state,dev,ruri,threshold)
    rules=plan(models,semantic_state,dev,ruri,threshold,mode='rules')
    old_stats=score(dev,rules)
    new_stats=score(dev,learned)
    path=args.out/'boundary.pt'
    state={'schema':tag,'weights':models.state_dict(),'threshold':threshold,'data_sha256':canonical(data),
           'source_sha256':file_hash(Path(__file__)), 'factor_sha256':file_hash(args.factor),
           'development_prediction_sha256':canonical(learned)}
    checkpoint(path,state)
    checkpoint(args.out/'boundary-resume.pt',{**state,'optimizer':opt.state_dict(),'rng':rng.get_state(),'loss':history})
    persisted=torch.load(path,weights_only=True)
    models.load_state_dict(persisted['weights'])
    if canonical(plan(models,semantic_state,dev,ruri,persisted['threshold']))!=state['development_prediction_sha256']:
        raise RuntimeError('Saved boundary model did not reproduce development predictions')
    write(args.out/'boundary-study.json',{'train':len(train),'validation_spans':len(held),
          'boundary_exact':boundary_score(threshold),'threshold':threshold,'loss':history,
          'parameters':sum(p.numel() for p in models.parameters()),'seconds':time.monotonic()-start,
          'weights_sha256':file_hash(path),'factor_sha256':file_hash(args.factor),
          'development':{'learned':new_stats,'rules':old_stats},'selected':selection(new_stats)>selection(old_stats)})
    print('boundaries',boundary_score(threshold),len(held),'plans',new_stats['total'],old_stats['total'],flush=True)


def final(args):
    from benchmark import world_score, worlds
    from executor import Executor

    torch.set_num_threads(1)
    data=build()
    original=json.loads(args.first.read_text())
    held=json.loads(args.holdout.read_text())
    forbidden={tuple(map(normalize,(*row['history'],row['text'])))
               for row in [*data['train'],*data['validation'],*original]}
    keys=[tuple(map(normalize,(*row['history'],row['text']))) for row in held]
    if len(keys)!=len(set(keys)) or any(key in forbidden for key in keys):
        raise ValueError('Repeated holdout')
    ruri=Ruri(args.assets)
    semantic_state=torch.load(args.factor,weights_only=True)
    model=Splitter()
    saved=torch.load(args.out/'boundary.pt',weights_only=True)
    recorded=json.loads((args.out/'boundary-study.json').read_text())
    if (saved['data_sha256']!=canonical(data) or saved['source_sha256']!=file_hash(Path(__file__))
            or saved['factor_sha256']!=file_hash(args.factor)
            or recorded['weights_sha256']!=file_hash(args.out/'boundary.pt')):
        raise ValueError('Boundary signature drift')
    model.load_state_dict(saved['weights'])
    model.eval()
    situations=list(worlds())
    executor=Executor()
    output={}
    for mode in ('rules','learned'):
        programs=plan(model,semantic_state,held,ruri,saved['threshold'],mode)
        output[mode]={'language':score(held,programs),'world':world_score(held,programs,situations,executor),
         'prediction_sha256':canonical(programs),'failures':[{**r,'prediction':p}
             for r,p in zip(held,programs,strict=True) if p!=r['expected']]}
    write(args.out/'boundary-independent.json',{'holdout_sha256':file_hash(args.holdout),'checkpoint_sha256':recorded['weights_sha256'],
          'n':len(held),'results':output,'protocol_sha256':file_hash(args.out/'boundary-study.json')})
    print({name:result['language']['total'] for name,result in output.items()},flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('out',type=Path)
    p.add_argument('assets',type=Path)
    p.add_argument('factor',type=Path)
    p.add_argument('--holdout',type=Path)
    p.add_argument('--first',type=Path)
    args=p.parse_args()
    if args.holdout:
        if not args.first:
            p.error('Also provide the first holdout to check overlap')
        final(args)
    else:
        fit(args)
