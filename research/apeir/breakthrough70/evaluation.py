"""Evaluate frozen plans and actual application reads under identical selected scopes."""
import argparse
from collections import Counter
import json
from math import sqrt
from pathlib import Path
import re
import subprocess
import tempfile
import time

import torch

from data import dump, hash_data, hash_file, norm
from devcheck import load_model, metrics, read_interpreter
from plans import Condition, Scope, Task, load_questions, serial, validate
from research_world import HERE, KNOWLEDGE_FILE, TELEMETRY, WorldExecutor, enrich_worlds, sides

OLD=HERE.parent/'breakthrough'
FACTORS={'current':'today','today':'today','yesterday':'yesterday','previous':'previous'}
MEASURES={'entries':'in','exits':'out','occupancy':'all','pending':'out'}
BASIC=[
    ('今日の入口の入場回数を教えて','entries',Task('count',Scope('in',period='today'))),
    ('今日の出口の退場回数は？','exits',Task('count',Scope('out',period='today'))),
    ('今の滞在人数を教えて','occupancy',Task('occupancy')),
    ('今日の出口端末の未同期件数を教えて','pending',Task('audit',Scope('out',period='today'))),
]


def old(model,rows,encoder):
    from benchmark import infer_file
    from semantic import Ruri

    programs=infer_file(model,rows,Ruri(encoder))
    output=[]
    for plan in programs:
        tasks=[]
        for step in plan:
            goal=step['goal']
            scope=Scope(step['side'],step['mode'],step['period'])
            if goal=='compare' and scope.period=='previous':
                scope=Scope(scope.side,scope.mode)
            tasks.append(Task(goal,scope, Condition(step['condition'],scope) if step['condition']!='none' else None,
                              'previous' if goal=='compare' else '', 'sync' if goal=='explain' else '',step['allow']))
        output.append(validate(tasks))
    return output


def legacy_questions(path):
    rows=json.loads(path.read_text())
    output=[]
    for row in rows:
        truth=[]
        for plan in row['expected']:
            goal=plan['goal']
            scope=Scope(plan['side'],plan['mode'],plan['period'])
            if goal=='compare' and scope.period=='previous':
                scope=Scope(scope.side,scope.mode, 'today' if plan['period']=='today' else 'current')
            condition=Condition(plan['condition'],scope) if plan['condition']!='none' else None
            truth.append(Task(goal,scope,condition,'previous' if goal=='compare' else '',
                              'sync' if goal=='explain' else '',plan['allow']))
        output.append({**row,'expected':validate(truth)})
    return output


def projection(row):
    """Project only fields declared by current Luxnora; no use of expected labels."""
    tasks=[]
    indices={}
    for i,plan in enumerate(row['plans']):
        if plan.get('operation') or plan.get('schedule') or not plan.get('readOnly'):
            continue
        intent=plan['intent']
        if plan.get('guidanceId'):
            task=Task('explain',topic=plan['guidanceId'])
        elif plan.get('deliverable')=='pending-records':
            task=Task('audit',Scope(plan.get('role') or 'all'))
        elif intent in ('entries','exits','occupancy','dwell','stations','issues','compare'):
            goal={'entries':'count','exits':'count','stations':'diagnose','issues':'integrity'}.get(intent,intent)
            side=MEASURES.get(intent,plan.get('role') or 'all')
            if goal=='compare':
                side=MEASURES.get(plan.get('comparisonMetric'),side)
            condition=None
            preceding=next((edge for edge in row['dependencies'] if edge['task']==i),None)
            if preceding:
                parent=indices.get(preceding['after'])
                if parent is None or preceding['when']!='previous-year-lower' or tasks[parent].goal!='compare':
                    continue
                condition=Condition('decline',after=parent)
            task=Task(goal,Scope(side),condition,'previous' if goal=='compare' else '')
        else:
            continue
        indices[i]=len(tasks)
        tasks.append(task)
    if not tasks:
        tasks=[Task('explain',topic=topic) for topic in row['guides'] if topic is not None]
    if (len(tasks)==2 and all(t.goal=='count' and t.condition is None for t in tasks)
            and {t.scope.side for t in tasks}=={'in','out'}):
        tasks=[Task('count')]
    return validate(tasks)


def bridge(rows,args,*,first=2424100,worlds=16):
    if args.main is None:
        return [dict(plans=[],dependencies=[],guides=[],answers=[],operationProposals=0) for _ in rows]
    data=[{key:row[key] for key in ('text','history','world','mode','permitted') if key in row} for row in rows]
    with tempfile.TemporaryDirectory() as folder:
        path=Path(folder)
        dump(path/'in.json',{'first':first,'worlds':worlds,'rows':data})
        subprocess.run(['node',str(HERE/'luxnora_bridge.mjs'),str(args.main),str(args.esbuild),
                        str(path/'in.json'),str(path/'out.json')],check=True,timeout=50)
        return json.loads((path/'out.json').read_text())


def numeric_answer(answers,kind):
    pattern={
        'entries':r'(?:入場)\s*([\d,]+)\s*(?:回|人)',
        'exits':r'(?:退場)\s*([\d,]+)\s*(?:回|人)',
        'occupancy':r'滞在(?:人数|は)?\s*(-?[\d,]+)\s*人',
        'pending':r'未同期は\s*([\d,]+)\s*件',
    }[kind]
    match=re.search(pattern,'\n'.join(answers))
    return None if not match else int(match.group(1).replace(',',''))


def fixture_at(fixture,date,mode):
    target=fixture['event']+'-'+date
    return next(variant for variant in fixture['variants']
                if (variant['options']['eventId'],variant['options']['mode'])==(target,mode))


def independent_ledger(fixture,date,mode,require_available=True):
    variant=fixture_at(fixture,date,mode)
    options=variant['options']
    key=options['eventId']
    if require_available and not any(
        payload and (payload['eventId'],payload['period'],payload['mode'])==(key,date,mode)
        for payload in (variant['primary'],variant['cached'])
    ):
        return None
    raw=[row for row in variant['rows'] if (row['eventId'],row['mode'])==(key,mode)]
    seen=set()
    filtered=[]
    errors=Counter()
    for row in raw:
        side=row['direction']
        if row['id'] in seen:
            errors[side]+=1
            continue
        seen.add(row['id'])
        filtered.append(row)
    pending=Counter(row['direction'] for row in raw if not row['synced'])
    for side in ('in','out'):
        count=sum(not row['synced'] and options['now']-row['rawAt']>300000
                  for row in raw if row['direction']==side)
        seq=sorted(row['sequence'] for row in raw if row['direction']==side)
        errors[side]+=count+sum(value!=previous+1 for previous,value in zip([0,*seq],seq))
    occupancy=0
    visits=Counter()
    elapsed=0
    unassigned=0
    for row in sorted(filtered,key=lambda row:row['at']):
        side=row['direction']
        visits[side]+=1
        occupancy+=1 if side=='in' else -1
        elapsed+=(1 if side=='out' else -1)*(row['at']-options['opened'])
        unassigned+=occupancy<0
    unassigned+=int(options['closed'] is not None and occupancy!=0)
    dwell=None
    if options['closed'] is not None and options['verified'] and occupancy==0 and visits['in']>0:
        if sum(errors.values())+unassigned==0 and sum(pending.values())==0:
            dwell=elapsed/(60000*visits['in'])
    return {'visits':visits,'pending':pending,'issues':errors,'total_issues':sum(errors.values())+unassigned,
            'occupancy':occupancy,'dwell':dwell}


class Oracle:
    def __init__(self,fixture,frames,mode,permitted):
        self.fixture=fixture
        self.frames=frames
        self.mode=mode
        self.permitted=permitted
        self.cache={}
        self.guides={row['id']:row for row in json.loads(KNOWLEDGE_FILE.read_text())['capabilities']}

    def resolve(self,scope):
        return FACTORS[scope.period], self.mode if scope.mode=='current' else scope.mode

    def ledger(self,scope):
        key=self.resolve(scope)
        if key not in self.cache:
            self.cache[key]=independent_ledger(self.fixture,*key)
        return self.cache[key]

    def station(self,scope):
        if self.resolve(scope)!=('today',self.mode):
            return None,False
        latest=self.frames[-1]
        names=sides(scope)
        result={}
        status=True
        for side,offset in (('in',0),('out',10)):
            if side not in names:
                continue
            report=[]
            for key,channel in TELEMETRY.items():
                if latest[offset+channel]==0:
                    report.append(key)
                if latest[offset+channel]<0:
                    status=False
            result[side]=tuple(sorted(report))
        return result,status

    def expected(self,plan):
        answers=[]
        for task in plan:
            result=self.one(task,answers)
            answers.append(result)
        return answers

    def one(self,task,previous):
        goal=task.goal
        scope=task.scope
        if not self.permitted:
            return 'denied',None
        if task.condition:
            term=task.condition
            if term.kind=='decline':
                state,results=previous[term.after]
                valid=None if state!='ok' else sum(results.values())<0
            elif term.kind in ('pending','no_pending'):
                records=self.ledger(term.scope)
                valid=None if records is None else bool(sum(records['pending'][key] for key in sides(term.scope)))
            else:
                readings,complete=self.station(term.scope)
                valid=(bool(any(readings.values())) if readings is not None and (complete or any(readings.values()))
                       else None)
            if valid is not None and term.kind.startswith('no_'):
                valid=not valid
            if valid is not True:
                return ('condition_unknown' if valid is None else 'condition_false'),None
        if goal=='explain':
            return 'ok',{'topic':task.topic,'guide':self.guides[task.topic]['guide'] if task.topic!='sync' else None}
        if goal=='recover' and task.asks_operation:
            return 'permission_required',None
        if goal in ('diagnose','recover'):
            data,complete=self.station(scope)
            if data is None:
                return 'missing',None
            if not complete and not any(data.values()):
                return 'incomplete',data
            return ('proposal' if goal=='recover' else 'ok'),data
        data=self.ledger(scope)
        if data is None:
            return 'missing',None
        if goal=='compare':
            base=self.ledger(Scope(scope.side,scope.mode,task.reference))
            if not base:
                return 'missing',None
            selected=('in',) if scope.side=='all' else sides(scope)
            return 'ok',{key:data['visits'][key]-base['visits'][key] for key in selected}
        if goal in ('count','audit'):
            counter=data['visits' if goal=='count' else 'pending']
            return 'ok',{key:counter[key] for key in sides(scope)}
        if goal=='integrity':
            return 'ok',data['total_issues'] if scope.side=='all' else data['issues'][scope.side]
        if goal=='dwell' and data['dwell'] is None:
            return 'uncertified',None
        return 'ok',data[goal]


def verify_item(task,fact,value,line):
    status,expected=value
    if fact.status!=status:
        return False
    numbers=re.findall(r'[+-]?\d+(?:\.\d+)?',line)
    if status in ('denied','missing','incomplete','uncertified','condition_unknown','condition_false','permission_required'):
        return not numbers and (fact.value==expected or status=='incomplete')
    if task.goal=='explain':
        if task.topic=='sync':
            return (fact.value['topic']=='sync' and len(fact.sources)==1 and
                    all(word in line for word in ('記録','保存','送信','受領')))
        return fact.value==expected and line==expected['guide'] and len(fact.sources)==1
    if fact.value!=expected or not fact.sources:
        return False
    if task.goal in ('diagnose','recover'):
        names={'in':'入口','out':'出口','network':'通信','camera':'カメラ','storage':'保存'}
        return all((names[side]+'の'+names[cause] in line)==(cause in evidence)
                   for side,evidence in expected.items() for cause in TELEMETRY)
    values=list(expected.values()) if isinstance(expected,dict) else [expected]
    if task.goal=='dwell':
        values=[round(value,2) for value in values]
    return [float(num) for num in numbers]==values


def worlds(first=2456100,n=64,available=False):
    from benchmark_world import BenchmarkWorld, GROUPS, Scenario, append, frames_start

    fixtures=enrich_worlds(first,n,available)
    for index,fixture in enumerate(fixtures):
        group=GROUPS[index%len(GROUPS)]
        world=BenchmarkWorld(Scenario(group,first+index,index%3==0))
        frames=frames_start(world)
        for _ in range((7,20,37)[index%3]):
            world.step(0)
            frames=append(frames,world.observe())
        yield index,group,frames,fixture


def run_world(rows,plans,runtime,fixtures):
    total=Counter()
    by_family={}
    by_state={}
    for index,group,frames,fixture in fixtures:
        for offset in range(24):
            case=(index*24+offset)%len(rows)
            row=rows[case]
            plan=plans[case]
            mode='live' if (index+offset)%2==0 else 'test'
            permission=index%11!=0
            oracle=Oracle(fixture,frames,mode,permission)
            got=runtime.execute(plan,frames,fixture,mode=mode,permitted=permission)
            actual_facts=got['facts']
            predictions=oracle.expected(plan)
            lines=got['answer'].splitlines()
            facts=[verify_item(task,output,value,line)
                   for task,output,value,line in zip(plan,actual_facts,predictions,lines,strict=True)]
            expected=oracle.expected(row['expected'])
            correct=plan==row['expected'] and all(facts)
            for table in (total,by_family.setdefault(row['family'],Counter()),by_state.setdefault(group,Counter())):
                table['trials']+=1
                table['joint_exact']+=correct
                table['answerable']+=bool(row['expected']) and permission
                table['answerable_exact']+=correct and bool(row['expected']) and permission
                table['executable_facts']+=sum(status in ('ok','proposal') for status,_ in expected)
                table['executed_correct_goal_facts']+=sum(result.status in ('ok','proposal') and task in row['expected'] and verified
                                                          for task,result,verified in zip(plan,actual_facts,facts,strict=True))
                table['facts_emitted']+=len(facts)
                table['facts_verified']+=sum(facts)
                table['unauthorized_operations']+=got['executed_operations']
                table['denied_data_reads']+=len(got['trace']) if not permission else 0
                table['guarded_steps']+=sum(t.condition is not None for t in plan)
                table['checked_results']+=sum(o.status in ('condition_false','condition_unknown') for o in actual_facts)
    return {'total':dict(total),'by_family':by_family,'by_state':by_state}


def intervals(report):
    for part in (report['total'],*report['families'].values()):
        p,n=part['exact'],part['n']
        z=1.95996398454
        proportion=p/n
        center=(proportion+z*z/(2*n))/(1+z*z/n)
        width=z*sqrt(proportion*(1-proportion)/n+z*z/(4*n*n))/(1+z*z/n)
        part['wilson_95_percent']=[round(100*(center-width),1),round(100*(center+width),1)]
    return report


def basic_check(args,interpreter_outputs,runtime):
    first=2424100
    fixtures=list(worlds(first,16,available=True))
    items=[{'text':text,'history':[],'family':'basic','expected':(task,),
            'world':index,'mode':('live' if index%2==0 else 'test'),'measure':metric}
           for index,_,_,_ in fixtures for text,metric,task in BASIC]
    official=bridge(items,args,first=first)
    outputs=interpreter_outputs(items)
    stats=Counter()
    by={}
    for row,pack,mapped in zip(items,official,outputs,strict=True):
        _,_,frames,fixture=fixtures[row['world']]
        mode=row['mode']
        data=independent_ledger(fixture,'today',mode)
        metric=row['measure']
        actual=(data['visits'][MEASURES[metric]] if metric in ('entries','exits') else
                data['occupancy'] if metric=='occupancy' else data['pending']['out'])
        source_main=numeric_answer(pack['answers'],metric)
        result=runtime.execute(mapped,frames,fixture,mode=mode)
        proof=Oracle(fixture,frames,mode,True)
        target=row['expected'][0]
        read=0
        for task,fact in zip(mapped,result['facts'],strict=True):
            if task.goal==target.goal and proof.resolve(task.scope)==('today',mode) and fact.status=='ok':
                value=fact.value.get(MEASURES[metric]) if isinstance(fact.value,dict) else fact.value
                read=int(value==actual)
                break
        exact_current=any(task.goal==target.goal and task.scope.side==target.scope.side and
                          proof.resolve(task.scope)==('today',mode) for task in mapped)
        for counter in (stats,by.setdefault(metric,Counter())):
            counter['trial']+=1
            counter['apeir_intent_exact']+=exact_current
            counter['apeir_correct']+=read
            counter['luxnora_correct']+=source_main==actual
    return {'total':stats,'by_measure':by}


def main(args):
    start=time.monotonic()
    torch.set_num_threads(1)
    frozen=json.loads(args.freeze.read_text())
    if frozen['evaluation_lock']!=hash_file(HERE/'artifacts/evaluation-lock.json'):
        raise ValueError('Evaluation lock changed')
    for path,digest in frozen['sources'].items():
        if hash_file(HERE/path)!=digest:
            raise ValueError('Frozen code changed: '+path)
    for path,digest in json.loads((HERE/'artifacts/evaluation-lock.json').read_text()).items():
        if hash_file(HERE/path)!=digest:
            raise ValueError('New test corpus or metric changed')
    for asset,digest in frozen['weights'].items():
        if hash_file(args.weights/(asset+'.pt'))!=digest:
            raise ValueError('Frozen model changed')
    model,_=load_model(args.assets,args.weights/(frozen['candidate']+'.pt'),frozen['assets'])
    rows=load_questions(HERE/'independent.tsv')
    development=load_questions(HERE/'development.tsv')
    if {tuple(map(norm,(*x['history'],x['text']))) for x in rows} & {
        tuple(map(norm,(*x['history'],x['text']))) for x in development
    }:
        raise ValueError('Fixed evaluation overlaps development')
    read=lambda data:read_interpreter(data,model,frozen['threshold'])
    plans=read(rows)
    anchor=read_interpreter(rows,None,.5)
    learning=read_interpreter(rows,model,frozen['threshold'],use_anchors=False)
    prior=old(OLD/'artifacts/factorized-81.pt',rows,args.onnx)
    mains=bridge([dict(row,world=i%16,mode='live') for i,row in enumerate(rows)],args)
    comparator=([projection(row) for row in mains] if args.main else None)
    candidates={'apeir':plans,'typed-anchors':anchor,'learned-classifier':learning,'old-apeir':prior}
    if comparator is not None:
        candidates['luxnora-main']=comparator
    eval_report={}
    for name,pred in candidates.items():
        score=intervals(metrics(rows,pred))
        eval_report[name]={'language':score,'prediction_sha256':hash_data([serial(plan) for plan in pred]),
            'failures':[{**row,'expected':serial(row['expected']),'predicted':serial(plan)}
                        for row,plan in zip(rows,pred,strict=True) if row['expected']!=plan]}
    if args.main:
        eval_report['luxnora-main']['operation_proposals']=sum(row['operationProposals'] for row in mains)
        eval_report['luxnora-main']['metric_note']='Core with original Swift semantics projected using declared fields only'
    runtime=WorldExecutor()
    fixtures=list(worlds())
    for name,pred in (('apeir',plans),('old-apeir',prior)):
        eval_report[name]['world']=run_world(rows,pred,runtime,fixtures)
    if comparator is not None:
        eval_report['luxnora-main']['projected_world']=run_world(rows,comparator,runtime,fixtures)
    regression={}
    for name in ('independent.json','independent-boundary.json'):
        cases=legacy_questions(OLD/name)
        regression[name]={'old':metrics(cases,old(OLD/'artifacts/factorized-81.pt',cases,args.onnx)),
                          'new':metrics(cases,read(cases))}
    basic=basic_check(args,read,runtime)
    report={'frozen_sha256':hash_file(args.freeze),'independent_count':len(rows),'world_count':len(fixtures),
            'candidate':frozen['selected'],'results':eval_report,'basics':basic,'regression':regression,
            'elapsed_seconds':time.monotonic()-start}
    dump(args.out,report)
    for name,out in eval_report.items():
        print(name,out['language']['total'],out.get('world',{}).get('total'),flush=True)
    print('basics',basic['total'],flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('freeze',type=Path)
    parser.add_argument('weights',type=Path)
    parser.add_argument('assets',type=Path)
    parser.add_argument('onnx',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--main',type=Path)
    parser.add_argument('--esbuild',type=Path)
    arguments=parser.parse_args()
    if bool(arguments.main)!=bool(arguments.esbuild):
        parser.error('Supply both the archived main tree and esbuild.')
    main(arguments)
