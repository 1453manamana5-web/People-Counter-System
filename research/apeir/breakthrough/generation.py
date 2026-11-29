"""Train a small Japanese character decoder on typed evidence, with opaque values."""
import argparse
from collections import Counter
from itertools import product
import json
from pathlib import Path
import resource
import time

import torch
from torch import nn
from torch.nn import functional as F

from experiment import checkpoint, write
from program_model import canonical, file_hash

SIDES={'in':'入口','out':'出口','all':'全体'}
TASKS=('pending','count','occupancy','dwell','missing','denied')
MODES={'test':'試験','live':'本番'}
STYLES=('brief','normal')
VALUE='◇'
SOURCES={
    'pending': ('{target}の未同期は◇件です。','未同期の記録は{target}で◇件あります。','{target}では◇件が未同期です。',
                '{target}で送信待ちなのは◇件です。','未同期◇件（{target}）。','{target}の未同期件数は◇件。'),
    'count': ('{target}の通過は◇件です。','通過記録は{target}で◇件あります。','{target}の通過件数は◇件。',
              '{target}での通過は合計◇件でした。','通過◇件（{target}）。','{target}の通過記録は累計◇件です。'),
    'occupancy': ('{target}の滞在人数は◇人です。','台帳では{target}に◇人います。','{target}には◇人が滞在しています。',
                  '現在の滞在は{target}で◇人です。','滞在◇人（{target}）。','{target}で確認できた滞在は◇人。'),
    'dwell': ('{target}の平均滞在時間は◇分です。','平均して{target}で◇分滞在しました。','{target}の滞在は一人平均◇分です。',
              '{target}では平均◇分の滞在でした。','平均滞在◇分（{target}）。','{target}における平均の滞在は◇分。'),
    'missing': ('{target}の台帳は取得できませんでした。','{target}の台帳が見つかりません。','{target}の記録を確認できませんでした。',
                '{target}の台帳は未取得です。','台帳なし（{target}）。','{target}の記録は取得不能です。'),
    'denied': ('{target}の操作には承認が必要です。','{target}の操作は実行していません。','承認がなく{target}は操作していません。',
               '{target}の操作には実行権限が必要です。','操作未実行（{target}）。','権限がないため{target}の操作は保留です。')
}
KEYS={'pending':('未同期','送信待ち'),'count':('通過',),'occupancy':('滞在',),'dwell':('平均','滞在'),
      'missing':('取得','見つか','確認できません','なし'),'denied':('承認','未実行','していません','権限')}
UNITS={'pending':'件','count':'件','occupancy':'人','dwell':'分'}


def fmt(key):
    task,side,mode,style=key
    return '条件｜'+task+'｜'+side+'｜'+mode+'｜'+style+'｜'


def data():
    holdout={('out','test','brief'),('in','live','normal'),('all','test','normal')}
    train=[]
    dev=[]
    for task,side,mode,style in product(TASKS,SIDES,MODES,STYLES):
        # Average dwell and current occupancy are venue-wide facts.
        if (task in ('occupancy','dwell')) and side!='all':
            continue
        key=(task,side,mode,style)
        templates=SOURCES[task][:4] if style=='normal' else SOURCES[task][4:]
        destination=dev if (side,mode,style) in holdout else train
        target=MODES[mode]+'の'+SIDES[side]
        destination.extend((key,p.format(target=target)) for p in templates)
    return train,dev


class Writer(nn.Module):
    def __init__(self,size):
        super().__init__()
        self.embed=nn.Embedding(size,48,padding_idx=0)
        self.rnn=nn.GRU(48,96,batch_first=True)
        self.head=nn.Linear(96,size)

    def forward(self,x,state=None):
        hidden,state=self.rnn(self.embed(x),state)
        return self.head(hidden),state


def safe_shape(key,text):
    task,side,mode,_=key
    scope = MODES[mode]+'の'+SIDES[side]
    if scope not in text or not text.endswith('。') or not any(word in text for word in KEYS[task]):
        return False
    if any(label in text for s,label in SIDES.items() if s!=side) or any(
            label in text for m,label in MODES.items() if m!=mode):
        return False
    if any(char.isdigit() for char in text):
        return False
    return (text.count(VALUE)==1 and VALUE+UNITS[task] in text) if task in UNITS else VALUE not in text


@torch.inference_mode()
def generate(model,key,vocab,alphabet):
    token=torch.tensor([[vocab[char] for char in '^'+fmt(key)]])
    logits,state=model(token)
    output=[]
    for _ in range(48):
        choice=int(logits[0,-1].argmax())
        char=alphabet[choice] if choice else ''
        if char in ('','$'):
            break
        output.append(char)
        logits,state=model(torch.tensor([[choice]]),state)
    return ''.join(output)


def run(args):
    torch.set_num_threads(1)
    torch.manual_seed(args.seed)
    random=torch.Generator().manual_seed(args.seed)
    train,dev=data()
    chars=['']+sorted(set('^$'+''.join(fmt(k)+value for k,value in train)))
    vocab={char:i for i,char in enumerate(chars)}
    model=Writer(len(chars))
    optimizer=torch.optim.AdamW(model.parameters(),lr=.007)
    context={'schema':1,'source_sha256':file_hash(Path(__file__)),'train_sha256':canonical(train),
             'development_sha256':canonical(dev),'seed':args.seed}
    width=max(len(fmt(key)+text)+2 for key,text in train)
    inp=torch.zeros((len(train),width),dtype=torch.long)
    out=torch.full_like(inp,-100)
    for i,(key,text) in enumerate(train):
        prefix='^'+fmt(key)
        tokens=[vocab[char] for char in prefix+text+'$']
        inp[i,:len(tokens)-1]=torch.tensor(tokens[:-1])
        out[i,len(prefix)-1:len(tokens)-1]=torch.tensor(tokens[len(prefix):])
    args.out.mkdir(parents=True,exist_ok=True)
    progress=args.out/'writer-resume.pt'
    record=[]
    if progress.exists():
        state=torch.load(progress,weights_only=True)
        if context!=state['context']:
            raise ValueError('Writer checkpoint drift')
        model.load_state_dict(state['weights'])
        optimizer.load_state_dict(state['optimizer'])
        random.set_state(state['rng'])
        record=state['curve']
    started=time.monotonic()
    for epoch in range(len(record),args.epochs):
        losses=[]
        model.train()
        for batch in torch.randperm(len(train),generator=random).split(32):
            if time.monotonic()-started>=args.seconds:
                return
            prediction,_=model(inp[batch])
            loss=F.cross_entropy(prediction.flatten(0,1),out[batch].flatten(),ignore_index=-100)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            losses.append(float(loss.detach()))
        model.eval()
        keys=sorted({key for key,_ in dev})
        answers=[{'key':key,'answer':generate(model,key,vocab,chars)} for key in keys]
        for row in answers:
            row['shape_valid']=safe_shape(row['key'],row['answer'])
        record.append({'epoch':epoch+1,'loss':sum(losses)/len(losses),
                       'valid':sum(row['shape_valid'] for row in answers),'scored':len(answers)})
        state={'context':context,'weights':model.state_dict(),'alphabet':chars,'curve':record}
        checkpoint(progress,{**state,'optimizer':optimizer.state_dict(),'rng':random.get_state()})
        checkpoint(args.out/'writer.pt',state)
        reloaded=torch.load(args.out/'writer.pt',weights_only=True)
        model.load_state_dict(reloaded['weights'])
        if any(generate(model,r['key'],vocab,chars)!=r['answer'] for r in answers):
            raise RuntimeError('Writer checkpoint cannot reproduce recorded outputs')
        write(args.out/'writer.json',{'experiment':context,'train_rows':len(train),'development_rows':len(dev),
             'parameters':sum(p.numel() for p in model.parameters()),'seconds':time.monotonic()-started,
             'peak_rss_kib':resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
             'weights_sha256':file_hash(args.out/'writer.pt'),'curve':record,'outputs':answers})
    print(record[-1],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('out',type=Path)
    p.add_argument('--seed',type=int,default=213)
    p.add_argument('--epochs',type=int,default=28)
    p.add_argument('--seconds',type=int,default=45)
    args=p.parse_args()
    if not (1<=args.epochs<=80 and 1<=args.seconds<=180):
        p.error('Writer training outside bounded compute budget')
    run(args)
