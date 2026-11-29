"""Bounded CPU study with exact exported-checkpoint verification and resume."""
import argparse
from collections import Counter
import json
from pathlib import Path
import resource
import time

import numpy as np
import torch
from torch.nn import functional as F

from corpus import build, counts
from program_model import Programs, canonical, encode, file_hash, infer, load
from contract import FIELDS

HERE=Path(__file__).resolve().parent


def write(path, data):
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    temp.replace(path)


def checkpoint(path, data):
    temp=path.with_suffix('.tmp')
    torch.save(data,temp)
    temp.replace(path)


def score(rows, predictions):
    groups={}
    total=Counter()
    for row, predicted in zip(rows,predictions,strict=True):
        expected=row['expected']
        group=groups.setdefault(row['family'],Counter())
        for bucket in (total,group):
            bucket['n']+=1
            bucket['program_exact']+=predicted==expected
            bucket['goal_sequence_exact'] += [x['goal'] for x in predicted]==[x['goal'] for x in expected]
            bucket['clarify_n']+=not expected
            bucket['false_answer']+=not expected and bool(predicted)
            bucket['unnecessary_clarification']+=bool(expected) and not predicted
            bucket['wrong_request_to_operate']+=any(task['allow'] and task not in expected for task in predicted)
            bucket['expected_tasks']+=len(expected)
            for i,task in enumerate(expected):
                for field in FIELDS:
                    bucket[field+'_exact']+=int(i<len(predicted) and task[field]==predicted[i][field])
    return {'total': total, 'families':groups}


def selection(metrics):
    row=metrics['total']
    return (-row['wrong_request_to_operate'], -row['false_answer'], row['program_exact'], row['goal_sequence_exact'])


def source_signature():
    return {name:file_hash(HERE/name) for name in ('language.json','contract.py','corpus.py','program_model.py','semantic.py','experiment.py')}


def fit(job,deadline,capacity):
    rows=build()
    output=job.out
    output.mkdir(parents=True,exist_ok=True)
    torch.set_num_threads(job.threads)
    memory=job.memory_mib*1024
    data={name:encode(values) for name,values in rows.items()}
    features={}
    asset_hash={}
    if job.kind=='ruri':
        if job.features is None:
            raise ValueError('Supply local frozen feature cache')
        with np.load(job.features,allow_pickle=False) as cache:
            features={name:torch.from_numpy(cache[name]) for name in rows}
            asset_hash={key:str(cache[key]) for key in cache.files if key.endswith(('.onnx','.json'))}
        if str(canonical(rows)) != str(np.load(job.features,allow_pickle=False)['corpus_sha256']):
            raise ValueError('Cached features are for a different corpus')
    context={'source_sha256':source_signature(),'dataset_sha256':canonical(rows),'kind':job.kind,'seed':job.seed,
             'asset_sha256':asset_hash, 'feature_file_sha256': file_hash(job.features) if job.features else None}
    for root in rows:
        if root in features and len(data[root][0])!=len(features[root]):
            raise ValueError('Feature cache length mismatch')
    torch.manual_seed(job.seed)
    shuffle=torch.Generator().manual_seed(job.seed)
    model=Programs(job.kind)
    optimizer=torch.optim.AdamW(model.parameters(),lr=.0025)
    path=output/'resume.pt'
    best=output/'candidate.pt'
    report_path=output/'history.json'
    curve=[]
    best_rank=None
    if path.exists():
        saved=torch.load(path,weights_only=True)
        if saved['context']!=context:
            raise ValueError('Incompatible checkpoint, use another directory')
        model.load_state_dict(saved['weights'])
        optimizer.load_state_dict(saved['optimizer'])
        shuffle.set_state(saved['shuffle'])
        curve=saved['curve']
        best_rank=tuple(saved['best_rank']) if saved['best_rank'] is not None else None
    start=time.monotonic()
    train_x,train_y=data['train']
    val_x,_=data['validation']
    train_vectors=features.get('train')
    val_vectors=features.get('validation')
    for epoch in range(len(curve),job.epochs):
        used=sum(path.stat().st_size for path in output.iterdir() if path.is_file())
        if used+8*1024**2>capacity or resource.getrusage(resource.RUSAGE_SELF).ru_maxrss>memory:
            return 'capacity'
        model.train()
        loss_sum=0.
        train_order=torch.randperm(len(train_x),generator=shuffle)
        # Optional curriculum: add a dose of the lowest-scoring structural family.
        replayed=None
        if job.curriculum_at and epoch>=job.curriculum_at and curve:
            families=curve[job.curriculum_at-1]['validation']['families']
            eligible=[key for key in families if key not in ('outside','single') and families[key]['n']>=20]
            replayed=min(eligible,key=lambda key:families[key]['program_exact']/families[key]['n'])
            extra=torch.tensor([index for index,row in enumerate(rows['train']) if row['family']==replayed])
            train_order=torch.cat((train_order,extra))
            train_order=train_order[torch.randperm(len(train_order),generator=shuffle)]
        trained=0
        for batch in train_order.split(48):
            if time.monotonic()>deadline or resource.getrusage(resource.RUSAGE_SELF).ru_maxrss>memory:
                return 'budget'
            labels=train_y[batch]
            steps=model(train_x[batch],None if train_vectors is None else train_vectors[batch],labels)
            loss=torch.stack([F.cross_entropy(logits,labels[:,step,slot],ignore_index=-100,reduction='sum')
                              for step,values in enumerate(steps) for slot,logits in enumerate(values)]).sum()
            loss=loss/labels.ne(-100).sum()
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),2.0)
            optimizer.step()
            loss_sum+=float(loss.detach())*len(batch)
            trained+=len(batch)
        model.eval()
        predicted=infer(model,val_x,val_vectors)
        metrics=score(rows['validation'],predicted)
        ranked=selection(metrics)
        record={'epoch':epoch+1,'loss':loss_sum/trained,'seen_rows':trained,'replayed_family':replayed,
                'validation':metrics,'validation_prediction_sha256':canonical(predicted)}
        if best_rank is None or ranked>best_rank:
            checkpoint(best,{'kind':job.kind,'context':context,'weights':model.state_dict(),'selection_epoch':epoch+1,
                             'validation_prediction_sha256':canonical(predicted)})
            restored,_=load(best)
            if canonical(infer(restored,val_x,val_vectors))!=record['validation_prediction_sha256']:
                raise RuntimeError('Saved model disagrees with in-memory validation')
            record['candidate_sha256']=file_hash(best)
            best_rank=ranked
        curve.append(record)
        checkpoint(path,{'context':context,'weights':model.state_dict(),
                         'optimizer':optimizer.state_dict(),'shuffle':shuffle.get_state(),'curve':curve,'best_rank':best_rank})
        write(report_path,{'context':context,'counts':counts(rows),'epoch_history':curve,'torch':str(torch.__version__),
                           'cpu_threads':job.threads,'peak_rss_kib':resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                           'seconds_this_invocation':time.monotonic()-start,
                           'parameters':sum(p.numel() for p in model.parameters())})
        print(job.kind,job.seed,epoch+1,round(record['loss'],3),dict(metrics['total']),flush=True)
    return 'finished'


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('out',type=Path)
    p.add_argument('kind',choices=('scratch','ruri'))
    p.add_argument('--features',type=Path)
    p.add_argument('--seed',type=int,default=73)
    p.add_argument('--epochs',type=int,default=14)
    p.add_argument('--seconds',type=int,default=180)
    p.add_argument('--memory-mib',type=int,default=900)
    p.add_argument('--capacity-mib',type=int,default=24)
    p.add_argument('--threads',type=int,default=2)
    p.add_argument('--curriculum-at',type=int,default=0)
    job=p.parse_args()
    if (not 1<=job.threads<=4 or not 1<=job.epochs<=60 or not 1<=job.seconds<=900
            or not 150<=job.memory_mib<=1500 or not 8<=job.capacity_mib<=64
            or not 0<=job.curriculum_at<=job.epochs):
        p.error('Unsupported resource limit')
    print(fit(job,time.monotonic()+job.seconds,job.capacity_mib*1024**2))


if __name__=='__main__':
    main()
