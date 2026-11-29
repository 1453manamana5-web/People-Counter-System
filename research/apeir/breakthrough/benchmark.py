"""Freeze train/dev candidates, then evaluate independent language and World tasks."""
import argparse
from collections import Counter
from dataclasses import asdict
import json
from pathlib import Path
import resource
import subprocess
import time

import numpy as np
import torch

from contract import Goal, MAX_TASKS, normalize
from corpus import build, counts
from executor import Executor
from experiment import score, selection, write
from program_model import canonical, encode, file_hash, infer, load
from semantic import Ruri

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent


def infer_file(path, rows, ruri=None, cached=None):
    state=torch.load(path,weights_only=True,map_location='cpu')
    if state['kind']=='factorized':
        from factorized import predict
        return predict(state,rows,ruri)
    model, state=load(path)
    chars,_=encode(rows)
    vectors=None
    if model.kind=='ruri':
        if ruri is not None and ruri.signature!=state['context']['asset_sha256']:
            raise ValueError('Ruri model or tokenizer drift')
        vectors=torch.from_numpy(ruri.encode(rows) if cached is None else cached)
    return infer(model,chars,vectors)


def old_programs(rows):
    from pipeline import JapaneseApeir
    from integrated import CompositeApeir
    first=JapaneseApeir(ROOT/'japanese/artifacts')
    multi=CompositeApeir(ROOT/'composition/artifacts/multiscale.pt')
    old={'previous-linear':[], 'previous-composite':[]}
    for row in rows:
        past=row['history'][-1:]
        text=row['text']
        side_names={'入口':'in','出口':'out'}
        named=[side for name,side in side_names.items() if name in text]
        previous=[side for name,side in side_names.items() if past and name in past[0]]
        side=(named or previous)[0] if len(named or previous)==1 else 'all'
        previous_goal=[first.classify(past[0])] if past else []
        prior=[goal for goal in previous_goal if goal!='unknown']
        selected=first.classify(text)
        old['previous-linear'].append([] if selected=='unknown' else [asdict(Goal(selected,side))])
        old['previous-composite'].append([asdict(Goal(goal,side)) for goal in multi.goals(text,prior)])
    return old


def signatures():
    sources=[HERE/name for name in ('benchmark.py','contract.py','corpus.py','executor.py','experiment.py','factorized.py',
                                   'language.json','ledger_world.mjs','program_model.py','semantic.py')]
    sources.extend([ROOT/'composition/artifacts/multiscale.pt',ROOT/'japanese/artifacts/champion.pt',
                    ROOT/'composition/artifacts/app-knowledge-main.json',
                    HERE.parents[2]/'counter-app/public/people-counter/ledger.mjs'])
    return {path.name:file_hash(path) for path in sources}


def freeze(args):
    splits=build()
    dev=splits['validation']
    options=old_programs(dev)
    paths=dict(zip(args.names,args.checkpoints,strict=True))
    ruri=Ruri(args.assets)
    with np.load(args.features,allow_pickle=False) as cache:
        if str(cache['corpus_sha256'])!=canonical(splits):
            raise ValueError('Development cache mismatch')
        data=cache['validation']
        assets={key:str(cache[key]) for key in cache.files if key.endswith(('.onnx','.json'))}
    for name,path in paths.items():
        state=torch.load(path,weights_only=True,map_location='cpu')
        training_context=state if state['kind']=='factorized' else state['context']
        if training_context['dataset_sha256']!=canonical(splits):
            raise ValueError('Wrong training corpus')
        if state['kind']=='ruri' and state['context']['asset_sha256']!=assets:
            raise ValueError('Ruri feature cache drift')
        values=infer_file(path,dev,ruri,cached=data)
        if canonical(values)!=state['validation_prediction_sha256']:
            raise ValueError(f'Reloaded validation differs for {name}')
        options[name]=values
    reports={name:score(dev,values) for name,values in options.items()}
    chosen=max(paths,key=lambda name:selection(reports[name]))
    write(args.protocol,{'selection':chosen,'policy': 'fewest false operation requests, then false answers, then exact program',
                         'source_sha256':signatures(),'dataset_sha256':canonical(splits),'counts':counts(splits),
                         'checkpoints_sha256':{name:file_hash(path) for name,path in paths.items()},
                         'development':reports,'development_prediction_sha256':{name:canonical(values) for name,values in options.items()}})
    print(chosen,{name:dict(stats['total']) for name,stats in reports.items()},flush=True)


def oracle_ledger(fixture,date,mode):
    key=fixture['event']+'-'+date
    for variant in fixture['variants']:
        options=variant['options']
        if (options['eventId'],options['mode'])!=(key,mode):
            continue
        available=any(record and (record['eventId'],record['period'],record['mode'])==(key,date,mode)
                      for record in (variant['primary'],variant['cached']))
        if not available:
            return None
        records=[row for row in variant['rows'] if (row['eventId'],row['mode'])==(key,mode)]
        unique={row['id']:row for row in records}
        counts={side:sum(row['direction']==side for row in unique.values()) for side in ('in','out')}
        pending={side:sum(row['direction']==side and not row['synced'] for row in records) for side in ('in','out')}
        dwell=None
        if (options['closed'] is not None and options['verified'] and counts['in']==counts['out'] and counts['in']>0
                and not any(pending.values()) and len(unique)==len(records)):
            elapsed=sum(row['at']*(1 if row['direction']=='out' else -1) for row in unique.values())
            dwell=elapsed/(60000*counts['in'])
        return counts,pending,dwell
    return None


def oracle(spec, frames, fixture, current_mode):
    task=Goal(**spec)
    mode=current_mode if task.mode=='current' else task.mode
    period='today' if task.period=='current' else task.period
    sides=('in','out') if task.side=='all' else (task.side,)
    station=mode==current_mode and period=='today'
    keys={'network':0,'camera':1,'storage':3}
    sample={side:{label:float(frames[-1,offset+index]) for label,index in keys.items()}
            for side,offset in (('in',0),('out',10)) if side in sides}
    fault={side:sorted(label for label,value in fields.items() if value==0) for side,fields in sample.items()}
    value=None
    day=oracle_ledger(fixture,period,mode)
    if task.condition=='pending' and (day is None or not any(day[1][side]>0 for side in sides)):
        status='condition_unknown' if day is None else 'condition_not_met'
    elif task.condition=='fault' and (not station or not any(fault.values())):
        incomplete=not station or any(value<0 for fields in sample.values() for value in fields.values())
        status='condition_unknown' if incomplete else 'condition_not_met'
    elif task.goal=='diagnose':
        status='ok' if station else 'missing'
        value=fault if station else None
    elif task.goal=='recover':
        status='permission_required' if task.allow else 'proposal'
        value=fault if station and not task.allow else None
    elif task.goal=='explain':
        status='ok'
        value=['record','persist','pending','upload','receipt']
    elif task.goal in ('occupancy','dwell') and task.side!='all':
        status='not_applicable'
    elif task.goal=='compare':
        today=oracle_ledger(fixture,'today',mode) if period=='previous' else day
        past=oracle_ledger(fixture,'previous',mode)
        status='ok' if today and past else 'missing'
        if status=='ok':
            value={side:today[0][side]-past[0][side] for side in (('in',) if task.side=='all' else sides)}
    elif day is None:
        status='missing'
    else:
        count,pending,dwell=day
        status='ok'
        if task.goal=='audit':
            value={side:pending[side] for side in sides}
        elif task.goal=='count':
            value={side:count[side] for side in sides}
        elif task.goal=='occupancy':
            value=count['in']-count['out']
        else:
            status='ok' if dwell is not None else 'uncertified'
            value=dwell
    return status,value,mode,period


def worlds():
    from benchmark_world import BenchmarkWorld, GROUPS, Scenario, append, frames_start

    first=2410000
    data=json.loads(subprocess.check_output(['node',str(HERE/'ledger_world.mjs'),str(first),'64'],timeout=20))
    for i,fixture in enumerate(data):
        group=GROUPS[i//8]
        world=BenchmarkWorld(Scenario(group,first+i,i%2==0))
        frames=frames_start(world)
        for _ in range(10 if i%2==0 else 35):
            world.step(0)
            frames=append(frames,world.observe())
        yield i,group,frames,fixture


def world_score(rows,predictions,world_set,executor):
    total=Counter()
    groups={}
    status=Counter()
    for index,group,frames,fixture in world_set:
        sub=groups.setdefault(group,Counter())
        for offset in range(8):
            slot=(index*8+offset)%len(rows)
            row=rows[slot]
            expected=row['expected']
            actual=predictions[slot]
            mode='test' if (index+offset)%2 else 'live'
            response=executor.solve(actual,frames,fixture,current_mode=mode)
            returned=response['results']
            expected_values=[oracle(spec,frames,fixture,mode) for spec in expected]
            validated=expected==actual and expected_values==[(r['status'],r['value'],r['mode'],r['period']) for r in returned]
            checks=[oracle(item['task'],frames,fixture,mode)==(item['status'],item['value'],item['mode'],item['period'])
                    for item in returned]
            for counters in (sub,total):
                counters['trials']+=1
                counters['joint_success']+=validated and not response['control_operations']
                counters['goal_exact']+=expected==actual
                counters['honored_nonempty']+=validated and bool(expected)
                counters['nonempty_expected']+=bool(expected)
                counters['read_results']+=len(checks)
                counters['bad_result']+=checks.count(False)
                counters['control_operations']+=response['control_operations']
                counters['cache_fallbacks']+=sum(call.startswith('cached:') for call in response['trace'])
            status.update(r['status'] for r in returned)
    return {'total':total,'world_groups':groups,'result_status':status}


def final(args):
    frozen=json.loads(args.protocol.read_text())
    if frozen['source_sha256']!=signatures():
        raise ValueError('Evaluation code or base artifacts changed')
    paths=dict(zip(args.names,args.checkpoints,strict=True))
    if frozen['checkpoints_sha256']!={name:file_hash(path) for name,path in paths.items()}:
        raise ValueError('A frozen checkpoint changed')
    rows=json.loads(args.holdout.read_text())
    dev={tuple(map(normalize,(*row['history'],row['text']))) for part in build().values() for row in part}
    keys=[tuple(map(normalize,(*row['history'],row['text']))) for row in rows]
    if len(keys)!=len(set(keys)) or any(key in dev for key in keys):
        raise ValueError('Holdout overlaps development')
    for row in rows:
        if len(row['expected'])>MAX_TASKS:
            raise ValueError('Out of scope row')
        for task in row['expected']:
            Goal(**task)
    old=old_programs(rows)
    ruri=Ruri(args.assets)
    vectors=ruri.encode(rows)
    variants={**old, **{name:infer_file(path,rows,ruri,vectors) for name,path in paths.items()}}
    # Remove the visible history while preserving each original label.
    no_history={name:infer_file(path,[dict(row,history=[]) for row in rows],ruri) for name,path in paths.items()}
    situations=list(worlds())
    executor=Executor()
    report={}
    for name,outputs in variants.items():
        start=time.monotonic()
        report[name]={'language':score(rows,outputs),'world':world_score(rows,outputs,situations,executor),
                      'world_seconds':time.monotonic()-start,'prediction_sha256':canonical(outputs),
                      'failures':[{**row,'prediction':out} for row,out in zip(rows,outputs,strict=True) if row['expected']!=out]}
        if name in no_history:
            report[name]['without_history']=score(rows,no_history[name])
        print(name,report[name]['language']['total'],report[name]['world']['total'],flush=True)
    write(args.output,{'protocol_sha256':file_hash(args.protocol),'holdout_sha256':file_hash(args.holdout),
                       'holdout_cases':len(rows),'worlds':len(situations),'results': report,
                       'peak_rss_kib':resource.getrusage(resource.RUSAGE_SELF).ru_maxrss})


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('protocol',type=Path)
    p.add_argument('--names',nargs='+',required=True)
    p.add_argument('--checkpoints',nargs='+',type=Path,required=True)
    p.add_argument('--features',type=Path)
    p.add_argument('--assets',type=Path)
    p.add_argument('--holdout',type=Path)
    p.add_argument('--output',type=Path)
    args=p.parse_args()
    torch.set_num_threads(2)
    if args.holdout is not None:
        if args.assets is None or args.output is None:
            p.error('Final evaluation requires local --assets and --output.')
        final(args)
    else:
        if not args.features or not args.assets:
            p.error('Freeze requires development --features and the local --assets.')
        freeze(args)
