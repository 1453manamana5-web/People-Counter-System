"""Distill the chosen topical classifier into a local quantized-encoder path."""
import argparse
import json
from pathlib import Path
import resource
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from data import LABELS, atomic, dump, hash_data, hash_file
from devcheck import load_model, metrics, read_interpreter
from language_model import save_tensor, score
from plans import load_questions

HERE=Path(__file__).resolve().parent


def head():
    return nn.Sequential(nn.Linear(256,128),nn.LayerNorm(128),nn.GELU(),nn.Linear(128,len(LABELS)))


def embeddings(base,text):
    if not text:
        return torch.empty((0,256))
    return torch.from_numpy(np.concatenate([base.embed(text[start:start+32]) for start in range(0,len(text),32)]))


class PortableMeaning:
    def __init__(self,base,weights):
        self.base=base
        self.head=head()
        self.head.load_state_dict(weights)
        self.head.eval()

    @torch.inference_mode()
    def probabilities(self,text):
        return self.head(embeddings(self.base,text)*12).softmax(1).numpy()


def run(args):
    from semantic import Ruri

    clock=time.monotonic()
    torch.set_num_threads(1)
    corpus,origins=atomic(args.source)
    base=Ruri(args.onnx)
    teacher,contract=load_model(args.assets,args.teacher)
    if contract['context']['corpus_sha256']!=hash_data(corpus):
        raise ValueError('Corpus differs from teacher')
    train=corpus['train']
    dev=corpus['validation']
    queries=[row['text'] for row in train]
    validation=[row['text'] for row in dev]
    probability=torch.from_numpy(teacher.probabilities(queries))
    train_x=embeddings(base,queries)*12
    dev_x=embeddings(base,validation)*12
    train_y=torch.tensor([LABELS.index(row['label']) for row in train])
    weights=(train_y.bincount(minlength=len(LABELS)).clamp_min(1).float().rsqrt())[train_y]
    contracts={'teacher':hash_file(args.teacher),'pytorch_assets':contract['context']['asset_sha256'],
               'onnx_assets':base.signature,'training_sha256':hash_data(corpus),'upstream':origins,
               'code_sha256':hash_file(Path(__file__)),'threads':1}
    output={}
    args.out.mkdir(parents=True,exist_ok=True)
    development=load_questions(HERE/'development.tsv')
    vanilla=PortableMeaning(base,teacher.head.state_dict())
    original_atom=score(dev,teacher.probabilities(validation))[0]
    orig=read_interpreter(development,teacher,.74)
    output['float-backbone']={'atomic':original_atom,'typed':metrics(development,orig)['total']}
    reused=read_interpreter(development,vanilla,.74)
    output['quantized-reused-head']={'atomic':score(dev,vanilla.probabilities(validation))[0],
                                    'typed':metrics(development,reused)['total']}
    for mode in ('hard','distilled'):
        torch.manual_seed(74)
        rng=torch.Generator().manual_seed(74)
        student=head()
        student.load_state_dict(teacher.head.state_dict())
        opt=torch.optim.AdamW(student.parameters(),lr=.002)
        logs=[]
        for _ in range(12):
            batch_loss=[]
            order=torch.multinomial(weights,len(weights),replacement=True,generator=rng)
            for batch in order.split(48):
                logits=student(train_x[batch])
                loss=F.cross_entropy(logits,train_y[batch])
                if mode=='distilled':
                    target=(probability[batch].clamp_min(1e-8).log()/2).softmax(1)
                    distill=4*F.kl_div((logits/2).log_softmax(1),target,reduction='batchmean')
                    loss=.55*loss+.45*distill
                opt.zero_grad()
                loss.backward()
                opt.step()
                batch_loss.append(float(loss.detach()))
            with torch.inference_mode():
                atom=score(dev,student(dev_x).softmax(1).numpy())[0]
            logs.append({'loss':sum(batch_loss)/len(batch_loss),'atomic':atom})
        weight_path=args.out/(mode+'.pt')
        save_tensor(weight_path,{'schema':1,'weights':student.state_dict(),'experiment':contracts,
                                'mode':mode,'labels':list(LABELS),'curve':logs})
        saved=torch.load(weight_path,weights_only=True)
        port=PortableMeaning(base,saved['weights'])
        reload=score(dev,port.probabilities(validation))[0]
        if reload!=logs[-1]['atomic']:
            raise RuntimeError('Reloaded quantized head differs')
        compare=read_interpreter(development,port,.74)
        output[mode]={'atomic':reload,'typed':metrics(development,compare)['total'],
                      'checkpoint_sha256':hash_file(weight_path),'curve':logs}
    data={'results':output,'experiment':contracts,'seconds':time.monotonic()-clock,
          'peak_rss_kib':resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}
    dump(args.out/'portability.json',data)
    print({key:{k:v for k,v in scores.items() if k!='curve'} for key,scores in output.items()})


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for label in ('assets','onnx','source','teacher','out'):
        p.add_argument(label,type=Path)
    run(p.parse_args())
