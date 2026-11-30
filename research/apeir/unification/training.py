"""Learn executable plan types and fact-level query alignment from synthetic supervision."""
import argparse
import hashlib
import json
from pathlib import Path
import random
import sys
import time

import numpy as np
import torch
from torch import nn

HERE=Path(__file__).resolve().parent
PREV=HERE.parent/'breakthrough95'
sys.path.insert(0,str(HERE.parent/'breakthrough70'))
sys.path.insert(1,str(HERE.parent/'breakthrough'))
CATALOG=json.loads((PREV/'app_knowledge.json').read_text())
EXTRA=json.loads((HERE/'source_additions.json').read_text())
FACTS={f"{t['id']}:{i}":{**f,'topic':t['id'],'title':t['title']}
       for t in CATALOG['topics'] for i,f in enumerate(t['facts'],1)}
FACTS.update(EXTRA['facts'])
MODES=('knowledge','occupancy','dwell','rate','batches','remaining','uncertainty','compare',
       'diagnose','recover','audit','count','unknown')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path,data):
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')


class Encoder:
    def __init__(self,assets):
        from semantic import Ruri
        model=Ruri(assets)
        self.model=model
        self.signature=model.signature

    def get(self,items,document=False):
        prefix='検索文書: ' if document else '検索クエリ: '
        return np.asarray([self.model.embed([prefix+t])[0] for t in items],dtype=np.float32)


def cases():
    rows=json.loads((HERE/'plan_examples.json').read_text())
    hints=json.loads((HERE/'concepts.json').read_text())
    for mode,utterances in rows['train'].items():
        for text in utterances:
            yield text,mode,''
    for key,fact in FACTS.items():
        yield fact['text'],'knowledge',key
        for text in hints.get(key,[]):
            yield text,'knowledge',key
    for line in (PREV/'train-paraphrases.tsv').read_text().splitlines():
        parts=line.split('\t')
        if len(parts)==5 and parts[0]=='train':
            *_,topic,text=parts
            if topic in {row['id'] for row in CATALOG['topics']}:
                yield text,'knowledge',''


FORMULAS=('occupancy','dwell','rate','batches','remaining','uncertainty','compare')

def trajectories(seed,n):
    rng=random.Random(seed)
    seen=set()
    while len(seen)<n:
        command=rng.choice(FORMULAS)
        a,b,c,d=(rng.randrange(1,12000) for _ in range(4))
        if command=='occupancy':
            args=(a,b,min(a+b,c))
            result=sum(args[:2])-args[2]
        elif command=='dwell':
            args=(a,b,c,d,1+(a+b+c)%200)
            result=(a*b+c*d)/args[-1]
        elif command=='rate':
            args=(a,b)
            result=a*60/b
        elif command=='batches':
            args=(a,20)
            result=(a+19)//20
        elif command=='remaining':
            args=(a,min(a,b)*20)
            result=max(0,a-args[1])
        elif command=='uncertainty':
            args=(a,a+b)
            result=b/2
        else:
            args=(a,b,c,d)
            result=a*60/b-c*60/d
        key=(command,args)
        if key not in seen:
            seen.add(key)
            yield [command,args,result]


class Ranker(nn.Module):
    def __init__(self):
        super().__init__()
        self.plan=nn.Sequential(nn.Linear(256,96),nn.GELU(),nn.Linear(96,len(MODES)))
        self.query=nn.Linear(256,64,bias=False)
        self.document=nn.Linear(256,64,bias=False)
        self.operator=nn.Sequential(nn.Linear(len(MODES)+11,64),nn.GELU(),nn.Linear(64,7))

    def evidence(self,x,docs):
        return 8*nn.functional.normalize(self.query(x),dim=-1)@nn.functional.normalize(self.document(docs),dim=-1).T+5*x@docs.T


def evaluate_formula(family,args):
    if family=='occupancy':
        return args[0]+args[1]-args[2]
    if family=='dwell':
        return sum(args[i]*args[i+1] for i in range(0,len(args)-1,2))/args[-1]
    if family=='rate':
        return 60*args[0]/args[1]
    if family=='batches':
        return (args[0]+args[1]-1)//args[1]
    if family=='remaining':
        return max(0,args[0]-args[1])
    if family=='uncertainty':
        return (args[1]-args[0])/2
    if family=='compare':
        return 60*(args[0]/args[1]-args[2]/args[3])
    raise ValueError('Unknown calculation')


def operation_features(family,args,signal=None):
    vector=(list(signal) if signal is not None else [float(k==family) for k in MODES])+[len(args)/7]+[min(1,abs(a)/16000) for a in args[:5]]+[0.]*(5-len(args[:5]))
    vector += [float(any(a<0 for a in args)),float(args[0]%20==0),float(args[-1]==0),
               float(args[0]>args[-1]),float(len(args)%2==0)]
    return vector


def features(row):
    family,args,verified=row
    if abs(evaluate_formula(family,args)-verified)>1e-8:
        raise ValueError('Simulator and candidate computation disagree')
    return operation_features(family,args),FORMULAS.index(family)


def fit(args):
    torch.set_num_threads(1)
    tick=time.monotonic()
    torch.manual_seed(args.seed)
    rows=list(dict.fromkeys(cases()))
    labels=torch.tensor([MODES.index(y) for _,y,_ in rows])
    ix=[i for i,(_,_,fact) in enumerate(rows) if fact]
    truth=torch.tensor([list(FACTS).index(rows[i][2]) for i in ix])
    encoder=Encoder(args.assets)
    corpus=encoder.get([x for x,_,_ in rows])
    docs=encoder.get([f"{f['title']}。{f['text']}" for f in FACTS.values()],document=True)
    q,d=torch.tensor(corpus),torch.tensor(docs)
    dev=json.loads((HERE/'plan_examples.json').read_text())['dev']
    dev_rows=[(text,MODES.index(name)) for name,examples in dev.items() for text in examples]
    qval=torch.tensor(encoder.get([text for text,_ in dev_rows]))
    yval=torch.tensor([y for _,y in dev_rows])
    generated=list(trajectories(1002,10500))
    occupied={str(v[:2]) for v in generated}
    eval_gen=[v for v in trajectories(1039,2000) if str(v[:2]) not in occupied][:1200]
    xx,yy=zip(*(features(row) for row in generated))
    gx,gy=map(torch.tensor,(xx,yy))
    dx,dy=map(torch.tensor,zip(*(features(row) for row in eval_gen)))
    model=Ranker()
    opt=torch.optim.AdamW(model.parameters(),lr=.005)
    order=torch.Generator().manual_seed(args.seed)
    args.out.mkdir(parents=True,exist_ok=True)
    signature={name:sha(HERE/name) for name in ('plan_examples.json','concepts.json','source_additions.json','training.py')}
    curve=[]
    resume=args.out/'resume.pt'
    if resume.exists():
        saved=torch.load(resume,map_location='cpu',weights_only=True)
        if saved['signature']!=signature or saved['assets']!=encoder.signature or saved['seed']!=args.seed:
            raise ValueError('Changed training inputs')
        model.load_state_dict(saved['weights'])
        opt.load_state_dict(saved['optimizer'])
        order.set_state(saved['rng'])
        curve=saved['curve']
    program_train={name:torch.tensor([j for j,(_,y,_) in enumerate(rows) if y==name]) for name in FORMULAS}
    for epoch in range(len(curve),args.epochs):
        losses=[]
        objectives=torch.randperm(len(q),generator=order).split(72)
        execution=torch.randperm(len(gx),generator=order).split(512)
        for i,idx in enumerate(execution):
            active=objectives[i%len(objectives)]
            ranking=torch.randperm(len(ix),generator=order)[:96]
            loss=nn.functional.cross_entropy(model.plan(q[active]*12),labels[active])
            if args.evidence:
                loss=loss+nn.functional.cross_entropy(model.evidence(q[torch.tensor(ix)[ranking]],d),truth[ranking])
            op_inputs=gx[idx].clone()
            if epoch>=3:
                with torch.no_grad():
                    selected=torch.stack([pool[torch.randperm(len(pool),generator=order)[0]]
                                          for pool in (program_train[FORMULAS[t]] for t in gy[idx].tolist())])
                    op_inputs[:,:len(MODES)]=.65*model.plan(q[selected]*12).softmax(1)+.35*op_inputs[:,:len(MODES)]
            loss=loss+nn.functional.cross_entropy(model.operator(op_inputs),gy[idx])
            opt.zero_grad()
            loss.backward()
            opt.step()
            losses.append(loss.item())
        with torch.no_grad():
            metrics={'epoch':epoch+1,'loss':sum(losses)/len(losses),
                     'plan_matches':int((model.plan(qval*12).argmax(1)==yval).sum()),
                     'program_choices':int((model.operator(dx).argmax(1)==dy).sum())}
        curve.append(metrics)
        state={'weights':model.state_dict(),'optimizer':opt.state_dict(),'rng':order.get_state(),
               'signature':signature,'assets':encoder.signature,'seed':args.seed,'curve':curve}
        temp=resume.with_suffix('.tmp')
        torch.save(state,temp)
        temp.replace(resume)
        print(metrics,flush=True)
    torch.save({'weights':model.state_dict(),'theory_sha256':signature,'assets':encoder.signature,
                'evidence':args.evidence},args.out/'weights.pt')
    save(args.out/'study.json',{'train_language':len(rows),'plan_dev':len(dev_rows),'synthetic_trajectories':len(generated),
        'synthetic_dev':len(eval_gen),'curve':curve,'seconds':time.monotonic()-tick,
        'weights_sha256':sha(args.out/'weights.pt'),'asset_sha256':encoder.signature,
        'synthetic_families':7,'train_provenance':{'authored_task_examples':sum(map(len,json.loads((HERE/'plan_examples.json').read_text())['train'].values())),'app_facts':len(FACTS),'authored_fact_questions':sum(map(len,json.loads((HERE/'concepts.json').read_text()).values()))},'unique_utterances':len({text for text,_,_ in rows}),'seed':args.seed,'evidence_loss':args.evidence})


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--epochs',type=int,default=14)
    p.add_argument('--seed',type=int,default=34)
    p.add_argument('--evidence',action=argparse.BooleanOptionalAction,default=True)
    args=p.parse_args()
    if not 1<=args.epochs<=35:
        p.error('Epoch limit')
    fit(args)
