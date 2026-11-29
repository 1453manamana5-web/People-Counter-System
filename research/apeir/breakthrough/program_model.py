"""Japanese encoder and autoregressive decoder of bounded typed programs."""
from dataclasses import asdict
from pathlib import Path
import hashlib
import json

import torch
from torch import nn

from contract import FIELDS, Goal, MAX_TASKS, input_text

CHAR_BUCKETS = 4096
LENGTH = 144
FIELDS_OUT = {**FIELDS, 'goal': (*FIELDS['goal'], 'stop')}
STOP = FIELDS_OUT['goal'].index('stop')


def canonical(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False).encode()).hexdigest()


def file_hash(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def encode(rows):
    chars=torch.zeros(len(rows),LENGTH,dtype=torch.long)
    labels=torch.full((len(rows),MAX_TASKS,len(FIELDS)),-100,dtype=torch.long)
    for i,row in enumerate(rows):
        text=input_text(row)
        if len(text)>LENGTH:
            text=text[:48]+text[-(LENGTH-48):]
        chars[i,0]=1
        codes=[2+ord(ch)%(CHAR_BUCKETS-2) for ch in text[:LENGTH-1]]
        chars[i,1:1+len(codes)]=torch.tensor(codes,dtype=torch.long)
        tasks=[asdict(Goal(**x)) for x in row.get('expected',[])]
        if len(tasks)>MAX_TASKS:
            raise ValueError('Too many goals')
        for j,task in enumerate(tasks):
            labels[i,j]=torch.tensor([domain.index(task[field]) for field,domain in FIELDS.items()])
        if len(tasks)<MAX_TASKS:
            labels[i,len(tasks),0]=STOP
    return chars,labels


class Programs(nn.Module):
    def __init__(self, kind):
        super().__init__()
        if kind not in ('scratch','ruri'):
            raise ValueError('Unknown encoder')
        self.kind=kind
        width=48
        self.character=nn.Embedding(CHAR_BUCKETS,width,padding_idx=0)
        self.position=nn.Parameter(torch.randn(LENGTH,width)*.1)
        self.encoder=nn.TransformerEncoder(nn.TransformerEncoderLayer(width,4,96,batch_first=True,
                                           dropout=0.0,norm_first=True),2,enable_nested_tensor=False)
        self.semantic=nn.Linear(256,width) if kind=='ruri' else None
        self.semantic_pos=nn.Parameter(torch.randn(6,width)*.1) if kind=='ruri' else None
        self.previous=nn.Embedding(len(FIELDS_OUT['goal']),width)
        self.query=nn.Linear(width,width,bias=False)
        self.step=nn.GRUCell(width*2,width)
        self.slots=nn.ModuleList(nn.Linear(width,len(domain)) for domain in FIELDS_OUT.values())
        self.scale=width**-.5

    def forward(self, chars, vectors=None, teacher=None):
        mask=chars.ne(0)
        # Crop padding to the longest row in each batch.
        length=int(mask.sum(1).max())
        mask=mask[:,:length]
        encoded=self.encoder(self.character(chars[:,:length])+self.position[:length],
                             src_key_padding_mask=~mask)
        h=encoded[:,0]
        if self.semantic is not None:
            if vectors is None:
                raise ValueError('Ruri features required')
            encoded=torch.cat((encoded,self.semantic(vectors)+self.semantic_pos),dim=1)
            mask=torch.cat((mask,vectors.ne(0).any(-1)),dim=1)
        last=torch.full((len(chars),),STOP,dtype=torch.long,device=chars.device)
        outputs=[]
        for index in range(MAX_TASKS):
            score=(encoded * self.query(h)[:,None,:]).sum(-1)*self.scale
            attention=score.masked_fill(~mask,-torch.inf).softmax(-1)
            evidence=(encoded*attention.unsqueeze(-1)).sum(1)
            h=self.step(torch.cat((evidence,self.previous(last)),dim=1),h)
            logits=[head(h) for head in self.slots]
            outputs.append(logits)
            last=logits[0].argmax(-1) if teacher is None else teacher[:,index,0].clamp_min(0)
        return outputs


@torch.inference_mode()
def infer(model, chars, vectors=None, batch=64):
    rows=[]
    for start in range(0,len(chars),batch):
        values=model(chars[start:start+batch],None if vectors is None else vectors[start:start+batch])
        for index in range(len(values[0][0])):
            program=[]
            for step in values:
                tokens=[int(slot[index].argmax()) for slot in step]
                if tokens[0]==STOP:
                    break
                task={field:domain[token] for (field,domain),token in zip(FIELDS.items(),tokens,strict=True)}
                if task['goal']!='recover':
                    task['allow']=False
                program.append(asdict(Goal(**task)))
            rows.append(program)
    return rows


def load(path: Path):
    state=torch.load(path,weights_only=True,map_location='cpu')
    model=Programs(state['kind'])
    model.load_state_dict(state['weights'])
    return model.eval(),state
