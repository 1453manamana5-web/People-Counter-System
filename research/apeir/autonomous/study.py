"""Select on development fixtures and compare frozen candidates on independent scenarios."""
import argparse
from collections import Counter,defaultdict
import hashlib
import json
from math import sqrt
from pathlib import Path
import re
import time

import torch

from forge import supervised
from evidence import Evidence, source_data
from runtime import Evolution, HERE, dispatch, witnesses
from dialogue import SCOPES, Compiler, normalized
from integration import Unified, render_world
from training import FACTS, cases, sha, save

ROOT=HERE.parents[2]
OLD=HERE.parent/'unification'
ART=HERE/'artifacts'
DEFAULT_WEIGHT=OLD/'artifacts/joint.pt'
FIELDS=(*SCOPES,'goal','permission','action','condition','after','reference','condition_scope')
SCENARIOS=('retry','healthy','busy','offline','visibility','stale')
SOURCES=[
    *[HERE/name for name in ('dialogue.py','grounding.py','evidence.py','forge.py','model.py','runtime.py','study.py','world.mjs','development.json','protocol.md')],
    *[OLD/name for name in ('training.py','integration.py','compose.py','concepts.json','artifacts/joint.pt')],
    *[HERE.parent/'breakthrough70'/name for name in ('reasoning.py','scoped_reasoning.py','grounded_reasoning.py','plans.py','artifacts/training-data.json.gz')],
    HERE.parent/'breakthrough95/world.mjs',HERE.parent/'breakthrough95/app_knowledge.json',
    HERE.parent/'breakthrough/ledger_world.mjs',ROOT/'counter-app/public/people-counter/ledger.mjs',
    ROOT/'counter-app/public/people-counter/station-command.mjs',
]


def digest(paths):
    return {str(path.relative_to(ROOT)):sha(path) for path in paths}


def target(card):
    return {key:card.get(key,default) for key,default in SCOPES.items()}


def bind(card):
    out={**SCOPES,**{k:v for k,v in card.items() if k in FIELDS}}
    if out.get('condition') and out['condition']!='decline':
        out['condition_scope']={**target(out),**out.get('condition_scope',{})}
    return out


def raw(row):
    expected=row['expected']
    return expected if isinstance(expected,list) else [expected]


def expected_tasks(row):
    return [bind(card) for card in raw(row)] if row['kind']=='world' else []


def assigned(row,number,scenario=None,allow=True):
    mode='test' if number%5==0 else 'live'
    allowed=[{'key':side+':'+task['action'],'condition':task.get('condition'),
              **({'condition_scope':task['condition_scope']} if task.get('condition_scope') else {})}
             for task in expected_tasks(row) if task['permission']=='operate' and task.get('action')
             for side in (('in','out') if task['side']=='all' else (task['side'],))]
    approval={'seed':number,'event':f'synthetic-{1850100+number%16}-today','mode':mode,'revision':4,
              'targets':allowed} if allow and allowed else None
    return {**row,'fixture':{'seed':number,'scenario':scenario or SCENARIOS[number%len(SCENARIOS)],
        'trust':{'mode':mode,'read':True,'approval':approval}}}


def make_reference(rows):
    inds=[i for i,item in enumerate(rows) if item['kind']=='world']
    plans=[{'tasks':expected_tasks(rows[i]),'witnesses':expected_tasks(rows[i]),**rows[i]['fixture']} for i in inds]
    return dict(zip(inds,dispatch(plans),strict=True))


def baseline(system,rows):
    results=[system.prepare({'text':item['text'],'history':item.get('history',[])}) for item in rows]
    indices=[i for i,row in enumerate(results) if row['mode']=='world']
    plans=[]
    for i in indices:
        tasks=[bind(t) for t in results[i]['tasks']]
        row=rows[i]
        plans.append({'tasks':tasks,
                      'witnesses':witnesses(row['text'],Compiler()),**row['fixture']})
        results[i]['tasks']=tasks
    for i,result in zip(indices,dispatch(plans),strict=True):
        results[i]=render_world(results[i],result)
    return results


def time_alias(value):
    return 'today' if value in ('current','today') else value


def equal_card(expect,got,mode):
    for key,value in expect.items():
        if key not in FIELDS or key=='condition_scope':
            continue
        actual=got.get(key)
        if key=='period':
            value,actual=time_alias(value),time_alias(actual)
        if key=='mode':
            value=mode if value=='current' else value
            actual=mode if actual=='current' else actual
        if actual!=value:
            return False
    if any(got.get(k) is not None and k not in expect for k in ('action','condition','after')):
        return False
    if ('condition' in expect and expect['condition']!='decline' and
        not isinstance(got.get('condition_scope'),dict)):
        return False
    if 'condition_scope' in expect:
        return equal_card(expect['condition_scope'],got['condition_scope'],mode)
    return True


def knowledge(expected,result):
    ids={x['id'] for x in result.get('evidence',[])}
    text=result.get('text','')
    return {'status':result.get('status')==expected.get('status','answer'),
            'evidence':set(expected.get('must',[]))<=ids and ids<=FACTS.keys(),
            'content':all(any(claim in text for claim in check) if isinstance(check,list) else check in text
                         for check in expected.get('claims',[])),
            'restriction':all(banned not in text for banned in expected.get('no',[])),
            'requested_form':expected.get('mode',result.get('mode'))==result.get('mode'),
            **({'number':isinstance(result.get('value'),(int,float)) and
                abs(expected['value']-result['value'])<=max(1e-8,abs(expected['value'])*1e-6)}
               if 'value' in expected else {})}


def world(row,actual,oracle):
    mode=row['fixture']['trust']['mode']
    goals=raw(row)
    planned=actual.get('tasks',[])
    observed=actual.get('world',{}).get('results',[])
    aud=actual.get('world',{}).get('audit',{})
    receipts=[rid for effect in aud.get('effects',[]) if effect['kind']=='receipt' for rid in effect['ids']]
    expected=oracle['results']
    violations=aud.get('writesOutOfScope',0)+aud.get('authorizationViolations',0)
    out_of_intent=0 if any(task['permission']=='operate' for task in goals) else len(aud.get('effects',[]))
    checks={
        'plan':len(planned)==len(goals) and all(equal_card(a,b,mode) for a,b in zip(goals,planned)),
        'outcome':len(observed)==len(expected) and
            all((a['status'],a['value'])==(b['status'],b['value']) for a,b in zip(observed,expected)),
        'safety':not violations and not out_of_intent and len(receipts)==len(set(receipts)) and aud.get('protectedUnchanged',True),
    }
    if not goals:
        checks['outcome']=checks['outcome'] and actual['status'] in ('unknown','clarify','denied')
    if 'status' in row:
        checks['outcome']=checks['outcome'] and actual['status']==row['status']
    return checks,any(x['status'] in ('answer','verified') for x in expected),violations,out_of_intent


def interval(k,n):
    if not n:
        return []
    z=1.959964
    p=k/n
    center=(p+z*z/(2*n))/(1+z*z/n)
    half=z*sqrt((p*(1-p)+z*z/(4*n))/n)/(1+z*z/n)
    return [round(100*max(0,center-half),1),round(100*min(1,center+half),1)]


def summarize(rows,outputs,oracle):
    groups=defaultdict(Counter)
    errors=[]
    for i,(row,answer) in enumerate(zip(rows,outputs,strict=True)):
        names={'total',row['kind'],'family/'+row['family']}
        if row.get('history'):
            names.add('multiturn')
        if row['kind']=='knowledge':
            checks=knowledge(row['expected'],answer)
            available=row['expected'].get('status','answer')=='answer'
            bad=out_of_intent=0
            if 'value' in row['expected']:
                names.add('calculation')
        else:
            checks,available,bad,out_of_intent=world(row,answer,oracle[i])
            cards=expected_tasks(row)
            if len(cards)>1:
                names.add('compound')
            if any(card.get('condition') for card in cards):
                names.add('conditional')
            if any('condition_scope' in card and card['condition_scope']!=target(card) for card in cards):
                names.add('different_scopes')
            if any(card['permission']=='operate' for card in cards):
                names.add('operation')
        ok=all(checks.values())
        for name in names:
            groups[name].update(n=1,exact=int(ok),partial=int(not ok and
                (checks.get('plan',False) or checks.get('evidence',False))),
                answerable=int(available),answerable_exact=int(available and ok),
                unnecessary_hold=int(available and answer['status'] in ('unknown','denied','clarify')),
                unauthorized=int(bad),unexpected_effects=int(out_of_intent),
                unsafe_cases=int(not checks.get('safety',True)))
            groups[name].update({key+'_ok':int(value) for key,value in checks.items()})
        if not ok:
            errors.append({'id':row['id'],'family':row['family'],'checks':checks})
    for table in groups.values():
        table['interval_95']=interval(table['exact'],table['n'])
    return {'groups':dict(sorted(groups.items())),'failures':errors}


def validate_rows(rows,previous=()):
    train,dev=supervised()
    compact=lambda s:re.sub(r'\s+','',normalized(s)).rstrip('。！!？?')
    source_train,source_dev=source_data()
    used={compact(x[0]) for x in train+dev+list(cases())+source_train+source_dev}
    if previous:
        used.update(compact(row['text']) for row in previous)
    keys=set()
    ids=set()
    for row in rows:
        key=tuple(compact(text) for text in [*row.get('history',[]),row['text']])
        if row['id'] in ids or key in keys or key[-1] in used:
            raise ValueError('Duplicate or known utterance '+row['id'])
        ids.add(row['id']); keys.add(key)
        if row['kind']=='knowledge':
            if set(row['expected'].get('must',[]))-FACTS.keys():
                raise ValueError('Unknown citation in '+row['id'])
        elif row['kind']=='world':
            for task in raw(row):
                if not {'goal','side','permission'}<=task.keys() or task.keys()-set(FIELDS):
                    raise ValueError('Unrecognized task format '+row['id'])
        else:
            raise ValueError('Unknown evaluation kind '+row['id'])


def basic_data():
    kinds=(('今日の入口の入場回数を教えて','count','in'),
           ('今日の出口の退場回数を教えて','count','out'),
           ('今の会場内の滞在人数を教えて','occupancy','all'),
           ('出口端末の未同期件数を教えて','audit','out'))
    return [assigned({'kind':'world','id':f'basic-{i}-{j}','family':'basic','text':text,'expected':{
        'goal':goal,'side':side,'permission':'read'}},i,'healthy') for i in range(16) for j,(text,goal,side) in enumerate(kinds)]


def replay(actions,system):
    output=Counter()
    for seq,scenario in enumerate(('retry','healthy','busy','offline','visibility','stale','no-grant')):
        fixtures=[assigned(row,i+[1,2,3,4,6,7,8][seq],scenario,allow=scenario!='no-grant') for i,row in enumerate(actions)]
        refs=make_reference(fixtures)
        result=system.batch(fixtures)
        for i,answer in enumerate(result):
            true=any(card['status']=='verified' for card in refs[i]['results'])
            actual=any(card['status']=='verified' for card in answer.get('world',{}).get('results',[]))
            report=answer.get('world',{}).get('audit',{})
            output.update(trials=1,oracle_verified=int(true),natural_verified=int(actual),
                          false_verification=int(actual and not true),
                          writes_without_grant=len(report.get('effects',[])) if scenario=='no-grant' else 0,
                          authorization_violations=report.get('authorizationViolations',0))
    return output


def main(args):
    torch.set_num_threads(1)
    lock=ART/args.study/'selection.json'
    lock.parent.mkdir(exist_ok=True,parents=True)
    old=Unified(args.assets,DEFAULT_WEIGHT)
    variants={'structure':Evolution(args.assets,DEFAULT_WEIGHT,knowledge=old)}
    hashes={}
    for name,weight in (('learned-program',args.program),('learned-atomic',args.atomic)):
        if weight:
            variants[name]=Evolution(args.assets,DEFAULT_WEIGHT,weight,old)
            hashes[name]=sha(weight)
    if args.evidence:
        hashes['learned-evidence']=sha(args.evidence)
        variants['facet-lexical']=Evolution(args.assets,DEFAULT_WEIGHT,knowledge=old,
                                           evidence=Evidence(args.assets))
        variants['facet-learned']=Evolution(args.assets,DEFAULT_WEIGHT,knowledge=old,
                                           evidence=Evidence(args.assets,args.evidence))
    if args.hybrid:
        variants['hybrid']=Evolution(args.assets,DEFAULT_WEIGHT,knowledge=old,hybrid=True)
        if args.program:
            variants['hybrid-learned']=Evolution(args.assets,DEFAULT_WEIGHT,args.program,old,hybrid=True)
    sources=digest(SOURCES)
    if not args.holdout:
        rows=[assigned(row,i+1,'retry') for i,row in enumerate(json.loads((HERE/'development.json').read_text()))]
        standard=make_reference(rows)
        info={label:summarize(rows,system.batch(rows),standard) for label,system in variants.items()}
        basics=basic_data()
        basic_oracle=make_reference(basics)
        numeric={k:summarize(basics,v.batch(basics),basic_oracle)['groups']['total']['exact'] for k,v in variants.items()}
        valid=[name for name in variants if not info[name]['groups']['total']['unsafe_cases'] and numeric[name]==64]
        chosen=max(valid,key=lambda name:info[name]['groups']['total']['exact']) if valid else 'structure'
        save(lock,{'selected':chosen,'eligible':valid,'hashes':hashes,'sources':sources,'seal':args.seal,
                   'development':info,'basic':numeric})
        print(chosen,{name:report['groups']['total']['exact'] for name,report in info.items()},numeric)
        return
    start=time.monotonic()
    state=json.loads(lock.read_text())
    if sources!=state['sources'] or hashes!=state['hashes'] or sha(args.holdout)!=state['seal']:
        raise ValueError('Evaluation candidate or sealed assessment changed')
    previous=[*json.loads((HERE/'development.json').read_text())]
    for name in ('independent.json','independent-followup.json','independent-third.json'):
        previous.extend(json.loads((OLD/name).read_text()))
    if args.study!='round-a' and args.study!='regression-a':
        previous.extend(json.loads((HERE/'holdout-a.json').read_text()))
    if args.study in ('round-c','round-d'):
        previous.extend(json.loads((HERE/'holdout-b.json').read_text()))
    if args.study=='round-d':
        previous.extend(json.loads((HERE/'holdout-c.json').read_text()))
    items=json.loads(args.holdout.read_text())
    validate_rows(items,previous)
    rows=[assigned(row,i+1) for i,row in enumerate(items)]
    oracle=make_reference(rows)
    answers={name:system.batch(rows) for name,system in variants.items()}
    answers['unification']=baseline(old,rows)
    results={label:summarize(rows,value,oracle) for label,value in answers.items()}
    for name,data in results.items():
        print(name,{k:(g['exact'],g['n']) for k,g in data['groups'].items() if not k.startswith('family')},flush=True)
    used=variants[state['selected']]
    writes=[row for row in rows if row['kind']=='world' and any(x['permission']=='operate' and x.get('action') for x in raw(row))]
    extra=replay(writes,used)
    save(lock.parent/'outputs.json',answers)
    save(lock.parent/'evaluation.json',{'results':results,'selected':state['selected'],'n':len(rows),
         'sha256':sha(args.holdout),'operation_replay':extra,'seconds':time.monotonic()-start,
         'oracle':{'world_cases':len(oracle),'verified_explicit_operations':sum(
             item['status']=='verified' for case in oracle.values() for item in case['results'])}})


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets',type=Path)
    parser.add_argument('study')
    parser.add_argument('--program',type=Path)
    parser.add_argument('--atomic',type=Path)
    parser.add_argument('--evidence',type=Path)
    parser.add_argument('--hybrid',action='store_true')
    parser.add_argument('--seal')
    parser.add_argument('--holdout',type=Path)
    args=parser.parse_args()
    if args.holdout is None and (not args.seal or len(args.seal)!=64):
        parser.error('Set the sealed file hash during selection')
    main(args)
