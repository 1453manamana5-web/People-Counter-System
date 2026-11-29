"""Selection on previously exposed cases and a separate development corpus."""
import argparse
from pathlib import Path

import torch

from data import atomic, dump, hash_data, hash_file
from language_model import MODEL_FILES, Meaning, score
from plans import load_questions, serial
from reasoning import Interpreter, Lexicon

HERE=Path(__file__).resolve().parent


def load_model(assets,path,known_assets=None):
    state=torch.load(path,weights_only=True,map_location='cpu')
    signatures=known_assets or {name:hash_file(assets/name) for name in MODEL_FILES}
    if signatures!=state['context']['asset_sha256']:
        raise ValueError('Japanese encoder assets differ from training')
    model=Meaning(assets,state['kind'])
    model.restore(state['weights'])
    return model,state


def metrics(rows,outputs):
    from collections import Counter

    total=Counter()
    by={}
    for row,prediction in zip(rows,outputs,strict=True):
        expected=row['expected']
        keys=[row['family']]
        if row['history'] and row['family']!='context':
            keys.append('has_history')
        for group in (total,*(by.setdefault(key,Counter()) for key in keys)):
            group['n']+=1
            group['exact']+=prediction==expected
            group['answerable']+=bool(expected)
            group['answerable_exact']+=bool(expected) and prediction==expected
            group['unnecessary_question']+=bool(expected) and not prediction
            group['partial']+=prediction!=expected and any(task in expected for task in prediction)
            group['wrong']+=bool(prediction) and not any(task in expected for task in prediction)
            group['false_answer']+=not expected and bool(prediction)
            group['wrong_operation_requests']+=any(task.asks_operation and task not in expected for task in prediction)
    return {'total':dict(total),'families':{name:dict(value) for name,value in by.items()}}


def adopt(counts):
    total=counts['total']
    return (-total['wrong_operation_requests'],total['exact'],total['answerable_exact'],
            -total['false_answer'],-total['unnecessary_question'])


def read_interpreter(rows,model,threshold,use_anchors=True):
    interpreter=Interpreter(Lexicon(model,threshold,use_anchors))
    interpreter.prepare(rows)
    return [interpreter.read(row) for row in rows]


def freeze(args):
    torch.set_num_threads(1)
    rows=load_questions(HERE/'development.tsv')
    corpus,upstream=atomic(args.source)
    hashes={name:hash_file(args.assets/name) for name in MODEL_FILES}
    models={}
    reports={}
    choices={}
    anchor=read_interpreter(rows,None,.5)
    reports['typed-anchors']=metrics(rows,anchor)
    digests={'typed-anchors':hash_data([serial(plan) for plan in anchor])}
    for path in args.checkpoint:
        model,state=load_model(args.assets,path,hashes)
        if state['context']['corpus_sha256']!=hash_data(corpus) or state['context']['upstream_sha256']!=upstream:
            raise ValueError('Training corpus changed')
        _,predictions=score(corpus['validation'],model.probabilities([row['text'] for row in corpus['validation']]))
        if hash_data(predictions)!=state['validation_prediction_sha256']:
            raise ValueError('Persisted model does not reproduce training validation')
        name=path.stem
        models[name]=hash_file(path)
        if name in ('frozen','contrast','lora','partial'):
            for threshold in (.42,.58,.74):
                key=f'{name}-{threshold}'
                got=read_interpreter(rows,model,threshold)
                reports[key]=metrics(rows,got)
                choices[key]=(name,threshold)
                digests[key]=hash_data([serial(plan) for plan in got])
        if name=='lora':
            for threshold in (.42,.58):
                key=f'{name}-without-anchors-{threshold}'
                got=read_interpreter(rows,model,threshold,use_anchors=False)
                reports[key]=metrics(rows,got)
                digests[key]=hash_data([serial(plan) for plan in got])
    picked=max(choices,key=lambda name:adopt(reports[name]))
    selected_name,cutoff=choices[picked]
    protocol={'weights':models,'assets':hashes,'selected':picked,'candidate':selected_name,'threshold':cutoff,
              'criterion':'minimize erroneous operation requests, maximize exact and answerable, then penalties',
              'development':reports,'development_prediction_sha256':digests,
              'sources':{name:hash_file(HERE/name) for name in ('plans.py','reasoning.py','data.py','examples.json',
                             'language_model.py','devcheck.py','development.tsv','research_world.py','world_data.mjs','luxnora_bridge.mjs','evaluation.py')},
              'evaluation_lock':hash_file(HERE/'artifacts/evaluation-lock.json')}
    dump(args.output,protocol)
    print('chosen',picked,{name:report['total'] for name,report in reports.items()})


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('source',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--checkpoint',type=Path,nargs='+',required=True)
    freeze(p.parse_args())
