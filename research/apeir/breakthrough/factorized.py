"""Factorized decoder: learned Ruri retrieval and a typed, clause-local scope binder."""
from dataclasses import asdict, replace
import re
import unicodedata

import torch
from torch import nn
from torch.nn import functional as F

from contract import Goal, MAX_TASKS, normalize
from corpus import build
from program_model import canonical, file_hash
from semantic import CUT

LABELS=('diagnose','audit','explain','recover','count','occupancy','dwell','compare','operate','outside')
CUE={
    'side':{'in':r'入口|入り口','out':r'出口'},
    'mode':{'test':r'試験|テスト|リハーサル|練習','live':r'本番|実運用'},
    'period':{'yesterday':r'昨日|きのう|前日','today':r'今日|きょう|当日|本日',
              'previous':r'前回|前年度|前年|昨年|去年|前の開催|以前の回'},
    'condition':{'pending':r'(?:未同期|未送信|送れていない|送信待ち).{0,22}(?:なら|たら|場合|限り)',
                 'fault':r'(?:異常|障害|故障|不調).{0,16}(?:なら|たら|場合|とき)'},
}
CANCEL=re.compile(r'取り消|キャンセル|撤回|いったんなし|全部なし|やめと')
REFERENCE=re.compile(r'もう一度|もう一回|やり直|訂正|さっきと|同条件|同じ条件|の方で|の方に|に変えて|に直して')
BAN=re.compile(r'しないで|せず|手を触れず|動かさず|触らない|触らず|案だけ|方法だけ')


def bindings(text):
    scopes={}
    for field,values in CUE.items():
        hits=[label for label,pattern in values.items() if re.search(pattern,text)]
        if len(hits)==1:
            scopes[field]=hits[0]
        elif len(hits)>1 and field=='side':
            scopes[field]='all'
    return scopes


def pieces(row):
    text=unicodedata.normalize('NFKC',row['text'])
    return [part for part in CUT.split(text) if part.strip()]


def feature_sets(rows,ruri):
    grouped=[pieces(row) for row in rows]
    unique=sorted({normalize(text) for row,clauses in zip(rows,grouped,strict=True)
                   for text in (*row['history'][-2:],*clauses)})
    vectors={}
    for start in range(0,len(unique),32):
        block=unique[start:start+32]
        vectors.update(zip(block,ruri.embed(block),strict=True))
    return grouped,vectors


def program_for(model,row,clauses,vectors,threshold,operate_threshold):
    def get(text):
        values=model(torch.as_tensor(vectors[normalize(text)]))
        conf, index=F.softmax(values,dim=-1).max(0)
        name=LABELS[int(index)]
        if name=='operate' and float(conf)<operate_threshold:
            return None
        return name if float(conf)>=threshold and name!='outside' else None

    active=normalize(row['text'])
    history=row['history']
    prior={}
    inherited=None
    if history and REFERENCE.search(active) and not CANCEL.search(active):
        past=history[-1]
        inherited=get(past)
        prior=bindings(past)
    result=[]
    disallow=bool(re.search(r'(?:操作|実行|再起動|設定).{0,7}(?:しないで|せず|触れず|触らず|なし)',active))
    for clause in clauses:
        clause=normalize(clause)
        # Bare condition, correction and cancellation clauses do not request a new goal.
        if CANCEL.search(clause) and not re.search(r'代わり|かわり',clause):
            continue
        name=inherited if inherited is not None else get(clause)
        if name is None:
            continue
        values=prior | bindings(clause)
        # An initial condition governs the task when it is in the same utterance.
        if 'condition' not in values and len(clauses)<=2 and not result:
            candidate=bindings(active).get('condition')
            if candidate is not None:
                values['condition']=candidate
        if name=='compare':
            values.setdefault('period','previous')
        if name not in ('recover','operate') and BAN.search(clause) and inherited is None:
            continue
        task=Goal('recover' if name=='operate' else name,**values,
                  allow=name=='operate' and not (disallow or BAN.search(clause)))
        if task not in result:
            result.append(task)
        if len(result)==MAX_TASKS or inherited is not None:
            break
    return [asdict(task) for task in result]


@torch.inference_mode()
def predict(state, rows, ruri, prepared=None):
    if state['assets']!=ruri.signature:
        raise ValueError('Factorized Ruri asset drift')
    model=nn.Linear(256,len(LABELS))
    model.load_state_dict(state['weights'])
    model.eval()
    groups,vectors=prepared or feature_sets(rows,ruri)
    return [program_for(model,row,group,vectors,*state['thresholds']) for group,row in zip(groups,rows,strict=True)]


def run(args):
    from experiment import checkpoint, score, selection, write

    torch.set_num_threads(1)
    torch.manual_seed(args.seed)
    from semantic import Ruri
    ruri=Ruri(args.assets)
    datasets=build()
    train=[x for x in datasets['train'] if not x['history'] and x['family'] in ('single','scope','outside')]
    dev=datasets['validation']
    vectors=ruri.encode(train)[:,0,:]
    labels=[]
    for row in train:
        task=row['expected']
        label=('operate' if task[0]['allow'] else task[0]['goal']) if task else 'outside'
        labels.append(LABELS.index(label))
    x=torch.from_numpy(vectors)
    y=torch.tensor(labels)
    model=nn.Linear(256,len(LABELS))
    opt=torch.optim.AdamW(model.parameters(),lr=.025)
    weight=torch.bincount(y,minlength=len(LABELS)).float().clamp_min(1)
    weight=(weight/weight.max()).rsqrt()
    curve=[]
    for _ in range(120):
        objective=F.cross_entropy(model(x),y,weight=weight)
        opt.zero_grad()
        objective.backward()
        opt.step()
        curve.append(float(objective.detach()))
    state={'kind':'factorized','weights':model.state_dict(),'assets':ruri.signature,'seed':args.seed,
           'dataset_sha256':canonical(datasets)}
    prepared=feature_sets(dev,ruri)
    options=[]
    for confidence in (.3,.45,.6,.75):
        for control in (.75,.9,.99):
            state['thresholds']=(confidence,control)
            output=predict(state,dev,ruri,prepared)
            options.append((selection(score(dev,output)),(confidence,control),output))
    _,state['thresholds'],output=max(options,key=lambda item:item[0])
    state['validation_prediction_sha256']=canonical(output)
    args.out.mkdir(parents=True,exist_ok=True)
    checkpoint(args.out/'candidate.pt',state)
    checkpoint(args.out/'resume.pt', {**state,'optimizer':opt.state_dict(),'loss':curve})
    loaded=torch.load(args.out/'candidate.pt',weights_only=True)
    if canonical(predict(loaded,dev,ruri,prepared))!=state['validation_prediction_sha256']:
        raise RuntimeError('Factorized checkpoint changed validation predictions')
    metrics=score(dev,output)
    write(args.out/'history.json',{'architecture':'frozen Ruri cosine-space linear classifier; clause-local scope binding',
          'train_rows':len(train),'parameters':sum(p.numel() for p in model.parameters()),
          'loss':curve,'validation':metrics,'thresholds':state['thresholds'],
          'weights_sha256':file_hash(args.out/'candidate.pt')})
    print(metrics['total'])


if __name__=='__main__':
    from argparse import ArgumentParser
    from pathlib import Path

    p=ArgumentParser(description=__doc__)
    p.add_argument('out',type=Path)
    p.add_argument('assets',type=Path)
    p.add_argument('--seed',type=int,default=81)
    run(p.parse_args())
