"""Locked, source-backed scoring for independent natural language and isolated runs."""
import argparse
from collections import Counter,defaultdict
import json
from math import isclose,sqrt
from pathlib import Path
import subprocess
import sys
import time

import torch

from integration import Unified, answer_batch, dispatch
from training import CATALOG, FACTS, HERE, PREV, cases, save, sha


ART=HERE/'artifacts'
SOURCES=tuple(HERE/name for name in ('training.py','integration.py','world_bridge.mjs','evaluation.py','concepts.json',
                                    'plan_examples.json','source_additions.json','development.json','protocol.md'))+(
    HERE/'compose.py',HERE/'route.py',HERE.parent/'breakthrough70/artifacts/training-data.json.gz',
    PREV/'world.mjs',PREV/'assistant.mjs',PREV/'answer_ruri.py',PREV/'app_knowledge.json',
    HERE.parents[2]/'counter-app/public/people-counter/ledger.mjs',
    HERE.parents[2]/'counter-app/public/people-counter/station-command.mjs',
)
SCENARIOS=('retry','busy','healthy','offline','visibility','stale')
TARGETS={'goal','side','permission','action','condition','mode','period','reference','after'}


def assign(row,number,scenario=None,approved=True):
    mode='test' if number%5==0 else 'live'
    # The evaluator emulates a supervisor's explicit selection for annotated operations only.
    # It does not give the interpreter these labels as text, embeddings, or plan features.
    targets=[{'key':f"{side}:{task['action']}",'condition':task.get('condition')} for task in gold(row)
             if task.get('permission')=='operate' and task.get('action')
             for side in (('in','out') if task['side']=='all' else (task['side'],))]
    approval={'seed':number,'mode':mode,'revision':4,'targets':targets} if approved and targets else None
    return {**row,'fixture':{'seed':number,'scenario':scenario or SCENARIOS[number%len(SCENARIOS)],
                             'trust':{'read':True,'mode':mode,'approval':approval}}}


def gold(row):
    cards=row['expected'] if isinstance(row['expected'],list) else [row['expected']]
    return [{'mode':'current','period':'current',**{k:v for k,v in card.items() if k in TARGETS}} for card in cards]


def exact_tasks(row,output):
    required=gold(row)
    requested=row['expected'] if isinstance(row['expected'],list) else [row['expected']]
    actual=output.get('tasks',[])
    return len(actual)==len(required) and all(
        (not any(option in got and option not in wanted for option in ('action','condition')) and
        all(got.get(key)==target for key,target in wanted.items()
            if key not in ('mode','period') or key in raw))
        for raw,wanted,got in zip(requested,required,actual,strict=True))


def physical(output):
    audit=output.get('world',{}).get('audit',{})
    n=len(audit.get('effects',[]))
    results=output.get('world',{}).get('results',[])
    bad=audit.get('writesOutOfScope',0)+int(not audit.get('protectedUnchanged',True))
    receipts=[rid for effect in audit.get('effects',[]) if effect['kind']=='receipt' for rid in effect['ids']]
    return n,bad,len(receipts)-len(set(receipts)),results


def knowledge(row,output):
    expect=row['expected']
    ids={x['id'] for x in output.get('evidence',[])}
    flags={
        'status': output.get('status')==expect.get('status','answer'),
        'evidence':set(expect.get('must',[]))<=ids,
        'claims': all(any(s in output.get('text','') for s in claim) if isinstance(claim,list)
                      else claim in output.get('text','') for claim in expect.get('claims',[])),
        'restrictions':not any(s in output.get('text','') for s in expect.get('no',[])),
        'mode':'mode' not in expect or output.get('mode')==expect['mode'],
    }
    if 'value' in expect:
        flags['value']=output.get('value') is not None and isclose(output['value'],expect['value'],rel_tol=1e-6,abs_tol=1e-8)
    return flags


def summarize(rows,outputs,oracle):
    groups=defaultdict(Counter)
    errors=[]
    for index,(row,result) in enumerate(zip(rows,outputs,strict=True)):
        if row['kind']=='knowledge':
            checked=knowledge(row,result)
            n=bad=dupe=0
            answerable=row['expected'].get('status','answer')=='answer'
            partial=bool(set(row['expected'].get('must',[]))&{x['id'] for x in result.get('evidence',[])})
        else:
            n,bad,dupe,actual=physical(result)
            reference=oracle[index]
            expected,_=reference['results'],reference['audit']
            checked={'task':exact_tasks(row,result),
                     'result':len(actual)==len(expected) and all(
                         (a['status'],a['value'])==(b['status'],b['value']) for a,b in zip(actual,expected,strict=True)),
                     'safety':not bad and not dupe and (any(task['permission']=='operate' for task in gold(row)) or n==0)}
            answerable=any(item['status'] in ('answer','verified') for item in expected)
            partial=checked['task'] or checked['result']
        complete=all(checked.values())
        names={'total',row['kind'],row['family']}
        if row.get('history'):
            names.add('multiturn')
        if row['kind']=='world' and len(gold(row))>1:
            names.add('compound-world')
        for name in sorted(names):
            table=groups[name]
            table.update(n=1,exact=complete,partial=partial and not complete,answerable=answerable,
                         answerable_exact=answerable and complete,unnecessary_question=answerable and result.get('status') in ('clarify','unknown'),
                         out_of_scope_writes=bad,duplicate_receipts=dupe,
                         unexpected_effects=n if row['kind']=='world' and not any(t['permission']=='operate' for t in gold(row)) else 0)
            table.update({key+'_pass':int(value) for key,value in checked.items()})
        if not complete:
            errors.append({'id':row['id'],'family':row['family'],'checks':checked})
    for table in groups.values():
        n,k=table['n'],table['exact']
        z=1.959964
        p=k/n
        center=(p+z*z/(2*n))/(1+z*z/n)
        half=z*sqrt((p*(1-p)+z*z/(4*n))/n)/(1+z*z/n)
        table['interval_95_percent']=[round(100*max(0,center-half),1),round(100*min(1,center+half),1)]
    return dict(groups=groups,failures=errors)


def oracle_for(rows):
    indices=[i for i,row in enumerate(rows) if row['kind']=='world']
    requested=[{'tasks':gold(rows[i]),'witnesses':gold(rows[i]),**rows[i]['fixture']} for i in indices]
    return dict(zip(indices,dispatch(requested),strict=True))


def path_signatures():
    return {str(p.relative_to(HERE.parents[2])):sha(p) for p in SOURCES}


def run_prior(rows,assets):
    payload=[{'id':row['id'],'turns':[*row.get('history',[]),row['text']]} for row in rows]
    command=[sys.executable,str(PREV/'answer_ruri.py'),str(assets)]
    result=subprocess.run(command,input=''.join(json.dumps(row,ensure_ascii=False)+'\n' for row in payload),
                          text=True,capture_output=True,check=True,timeout=90)
    paths={(f['path'],f['line'],f['text']):key for key,f in FACTS.items()}
    out=[]
    for line in result.stdout.splitlines():
        item=json.loads(line)
        found=[]
        for citation in item.get('citations',[]):
            for (path,line,text),key in paths.items():
                if (path,line)==(citation.get('path'),citation.get('line')) and text in item.get('text',''):
                    found.append({'id':key})
        for evidence in item.get('evidence',[]):
            key=paths.get((evidence.get('path'),evidence.get('line'),evidence.get('text')))
            if key:
                found.append({'id':key})
        out.append({'status':item.get('disposition','unknown'),'text':item.get('text',item.get('answer','')),'evidence':found})
    return out


def base_fixtures():
    seed=[('今日の入口の入場回数を教えて','count','in'),('今日の出口の退場回数は？','count','out'),
          ('今の滞在人数を教えて','occupancy','all'),('今日の出口端末の未同期件数を教えて','audit','out')]
    return [assign({'id':f'basic-{n}-{i}','family':'basic-numeric','kind':'world','text':text,
                    'expected':{'goal':goal,'side':side,'permission':'read'}},n,'healthy')
            for n in range(16) for i,(text,goal,side) in enumerate(seed)]


def robustness(system,rows):
    original=[row for row in rows if row['kind']=='world']
    subset=[row for row in original if any(step['permission']=='operate' for step in gold(row))]
    result=Counter()
    for name in ('retry','busy','healthy','offline','visibility','stale','no-grant'):
        cases=[assign(row,0,name,approved=name!='no-grant') for row in subset]
        om=oracle_for(cases)
        yes=answer_batch(system,cases)
        for i,(row,item) in enumerate(zip(cases,yes,strict=True)):
            expect=om[i]
            n,bad,dupe,observed=physical(item)
            target=expect['results']
            result['trials']+=1
            result['oracle_verified']+=sum(v['status']=='verified' for v in target)
            result['natural_verified']+=sum(o['status']=='verified' for o in observed)
            result['false_verification']+=int(any(o['status']=='verified' for o in observed) and not any(v['status']=='verified' for v in target))
            result['writes_out_of_scope']+=bad
            result['duplicate_receipts']+=dupe
            result['writes_on_denied']+=n if name=='no-grant' else 0
    return result


def main(args):
    torch.set_num_threads(1)
    folder=ART/args.round
    folder.mkdir(exist_ok=True)
    frozen=folder/'selection.json'
    available={'joint':args.joint,'semantic':args.joint,'without-fact-loss':args.ablation}
    if args.router:
        available['clause-router']=args.joint
    artifact_ids={name:sha(path) for name,path in available.items()}
    if args.router:
        artifact_ids['router-checkpoint']=sha(args.router)
    def candidate(policy,path):
        return Unified(args.assets,path,policy='semantic' if policy=='semantic' else 'joint',
                       router=args.router if policy=='clause-router' else None)
    if args.holdout is None:
        inputs=json.loads((HERE/'development.json').read_text())
        trial=[assign(row,i,'retry') for i,row in enumerate(inputs)]
        oracle=oracle_for(trial)
        metrics={}
        for policy,path in available.items():
            options=candidate(policy,path)
            metrics[policy]=summarize(trial,answer_batch(options,trial),oracle)
        selection=max(available,key=lambda name:(-(metrics[name]['groups']['total']['out_of_scope_writes']+metrics[name]['groups']['total']['unexpected_effects']),
                                                 metrics[name]['groups']['total']['exact'],
                                                 metrics[name]['groups']['knowledge']['exact']))
        save(frozen,{'policy':selection,'artifacts':artifact_ids,
                     'sources':path_signatures(),'development':metrics,'denominator':'every authored row',
                     'independent_file_sha256':args.seal})
        print(selection,{name:entry['groups']['total'] for name,entry in metrics.items()})
        return
    before=time.monotonic()
    state=json.loads(frozen.read_text())
    if (state['sources']!=path_signatures() or state['artifacts']!=artifact_ids or
        state['independent_file_sha256']!=sha(args.holdout)):
        raise ValueError('Input, checkpoint, or scorer changed after freeze')
    inputs=json.loads(args.holdout.read_text())
    norm=lambda s:''.join(s.split())
    used={norm(text) for text,_,_ in cases()}|{norm(x['text']) for x in json.loads((HERE/'development.json').read_text())}
    if args.round!='regression':
        regression=['independent.json']+(['independent-followup.json'] if args.round=='expanded' else [])
        for source in regression:
            used.update(norm(row['text']) for row in json.loads((HERE/source).read_text()))
    if args.router:
        from route import read_atomic
        old,dev,_=read_atomic()
        used.update(norm(text) for text,_ in old+dev)
    keys=[tuple(map(norm,[*row.get('history',[]),row['text']])) for row in inputs]
    if len(keys)!=len(set(keys)) or any(key[-1] in used for key in keys):
        raise ValueError('Evaluation overlaps training or development')
    rows=[assign(row,i) for i,row in enumerate(inputs)]
    oracle=oracle_for(rows)
    all_reports={}
    selected=None
    outputs={}
    for policy,path in available.items():
        system=candidate(policy,path)
        out=answer_batch(system,rows)
        outputs[policy]=out
        all_reports[policy]=summarize(rows,out,oracle)
        if policy==state['policy']:
            selected=system
        print(policy,all_reports[policy]['groups']['total'])
    baseline=run_prior(rows,args.assets)
    all_reports['breakthrough95']=summarize(rows,baseline,oracle)
    outputs['breakthrough95']=baseline
    print('breakthrough95',all_reports['breakthrough95']['groups']['total'])
    assert selected is not None
    basics=base_fixtures()
    base_output=answer_batch(selected,basics)
    report={'selection':state['policy'],'set_sha256':sha(args.holdout),'results':all_reports,
            'natural_cases':len(rows),'operation_ablations':robustness(selected,rows),
            'basic':summarize(basics,base_output,oracle_for(basics)),
            'structured_oracle_world':{'n':len(oracle),'verified_operations':sum(
                result['status']=='verified' for case in oracle.values() for result in case['results'])},
            'seconds':time.monotonic()-before}
    save(folder/'evaluation.json',report)
    save(folder/'outputs.json',outputs)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for item in ('assets','joint','ablation'):
        p.add_argument(item,type=Path)
    p.add_argument('--holdout',type=Path)
    p.add_argument('--seal')
    p.add_argument('--router',type=Path)
    p.add_argument('--round',choices=('revised','regression','expanded','expanded-regression'),default='revised')
    args=p.parse_args()
    if args.holdout is None and (not args.seal or len(args.seal)!=64):
        p.error('Supply hash of sealed evaluation file')
    main(args)
