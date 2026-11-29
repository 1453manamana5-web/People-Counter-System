"""Read-only research runtime for typed scopes and result-dependent tasks."""
from dataclasses import dataclass, field
from pathlib import Path
import json
import subprocess

from plans import Scope, Task, validate

HERE = Path(__file__).resolve().parent
KNOWLEDGE_FILE = HERE.parent/'composition/artifacts/app-knowledge-main.json'
TELEMETRY={'network':0,'camera':1,'storage':3}
LABEL={'in':'入口','out':'出口','all':'全体','test':'試験','live':'本番',
       'today':'当日','yesterday':'昨日','previous':'前回'}
NAMES={'network':'通信','camera':'カメラ','storage':'保存'}
LEDGER={'count','occupancy','dwell','audit','integrity','compare'}


@dataclass(frozen=True)
class Fact:
    status: str
    value: object = None
    sources: tuple[str,...] = ()


@dataclass
class Reading:
    event: dict
    frames: object
    app: object
    mode: str
    lookups: dict = field(default_factory=dict)
    seen_devices: dict = field(default_factory=dict)
    trace: list = field(default_factory=list)

    def locate(self, scope):
        return ('today' if scope.period=='current' else scope.period, self.mode if scope.mode=='current' else scope.mode)

    def ledger(self, scope):
        date,mode=self.locate(scope)
        key=(date,mode)
        if key not in self.lookups:
            ledger_id=self.event['event']+'-'+date
            fixture=next((item for item in self.event['variants']
                          if (item['options']['eventId'],item['options']['mode'])==(ledger_id,mode)),None)
            entry=(None,())
            if fixture:
                for source in ('primary','cached'):
                    self.trace.append(f'{source}:{date}:{mode}')
                    data=fixture[source]
                    if data is None or (data['eventId'],data['period'],data['mode'])!=(ledger_id,date,mode):
                        continue
                    entry=(data,(f'ledger:{source}:{date}:{mode}',))
                    break
            self.lookups[key]=entry
        return self.lookups[key]

    def devices(self, scope):
        date,mode=self.locate(scope)
        if (date,mode)!=('today',self.mode):
            return None,(),False
        if scope.side not in self.seen_devices:
            self.trace.append('observe:'+scope.side)
            task=self.app.task('audit',None if scope.side=='all' else scope.side,
                               permit_operations=False,requested_depth=2)
            observed=self.app.engine.solve(task,self.frames)
            if observed['action']>=3 or any(action>=3 for action in observed['sequence']):
                raise RuntimeError('Read-only boundary caught a control action')
            evidence={key:tuple(sorted(cause for cause in data if cause in TELEMETRY))
                      for key,data in observed['facts'].items()}
            complete=all(self.frames[-1,offset+position]>=0
                         for side,offset in (('in',0),('out',10)) if side in sides(scope)
                         for position in TELEMETRY.values())
            self.seen_devices[scope.side]=(evidence,('station:observation',),complete)
        return self.seen_devices[scope.side]


def sides(scope):
    return ('in','out') if scope.side=='all' else (scope.side,)


class WorldExecutor:
    def __init__(self):
        from engine import Task as ARETask
        from pipeline import JapaneseApeir

        self.engine=JapaneseApeir(HERE.parent/'japanese/artifacts').engine
        self.task=ARETask
        knowledge=json.loads(KNOWLEDGE_FILE.read_text())
        self.guidance={row['id']:row for row in knowledge['capabilities']}
        self.guidance['sync']={
            'guide':'通過を端末で記録して保存し、送信待ちからアップロードして、サーバーの受領を確認します。',
            'source':'counter-app/public/people-counter/ledger.mjs',
        }

    def execute(self,tasks,frames,event,*,mode='live',permitted=True):
        tasks=validate(tasks)
        if mode not in ('live','test') or type(permitted) is not bool:
            raise ValueError('Invalid trusted state')
        read=Reading(event,frames,self,mode)
        results=[]
        for task in tasks:
            if not permitted:
                results.append(Fact('denied'))
                continue
            decision,sources=self.condition(task,read,results)
            if decision is not True:
                status='condition_unknown' if decision is None else 'condition_false'
                results.append(Fact(status,sources=sources))
            else:
                fact=self.run_task(task,read)
                results.append(Fact(fact.status,fact.value,tuple(dict.fromkeys((*sources,*fact.sources)))))
        return {'facts':results,'trace':read.trace,
                'answer':'\n'.join(render(task,fact,read.locate(task.scope)) for task,fact in zip(tasks,results,strict=True)),
                'executed_operations':0}

    def condition(self,task,read,results):
        condition=task.condition
        if condition is None:
            return True,()
        if condition.kind=='decline':
            result=results[condition.after]
            if result.status!='ok':
                return None,result.sources
            return sum(result.value.values())<0,result.sources
        if condition.kind in ('pending','no_pending'):
            data,sources=read.ledger(condition.scope)
            if data is None:
                return None,sources
            present=sum(data['pending'][side] for side in sides(condition.scope))>0
        else:
            evidence,sources,complete=read.devices(condition.scope)
            if evidence is None:
                return None,sources
            present=any(evidence.values())
            if not present and not complete:
                return None,sources
        return (not present if condition.kind.startswith('no_') else present),sources

    def run_task(self,task,read):
        if task.goal=='explain':
            entry=self.guidance[task.topic]
            return Fact('ok',{'topic':task.topic,'guide':entry['guide']},(entry['source'],))
        if task.goal=='recover' and task.asks_operation:
            return Fact('permission_required')
        if task.goal in ('diagnose','recover'):
            evidence,sources,complete=read.devices(task.scope)
            if evidence is None:
                return Fact('missing')
            status=('proposal' if task.goal=='recover' else 'ok') if complete or any(evidence.values()) else 'incomplete'
            return Fact(status,evidence,sources)
        data,sources=read.ledger(task.scope)
        if data is None:
            return Fact('missing')
        if task.goal=='compare':
            reference,prior_sources=read.ledger(Scope(task.scope.side,task.scope.mode,task.reference))
            if reference is None:
                return Fact('missing',sources=sources)
            metrics=('in',) if task.scope.side=='all' else sides(task.scope)
            delta={side:data['counts'][side]-reference['counts'][side] for side in metrics}
            return Fact('ok',delta,(*sources,*prior_sources))
        if task.goal=='integrity':
            count=data['issues'] if task.scope.side=='all' else data['scopedIssues'][task.scope.side]
            return Fact('ok',count,sources)
        if task.goal in ('audit','count'):
            numbers=data['counts' if task.goal=='count' else 'pending']
            return Fact('ok',{side:numbers[side] for side in sides(task.scope)},sources)
        if task.goal=='occupancy':
            return Fact('ok',data['occupancy'],sources)
        if data['dwell'] is not None:
            return Fact('ok',data['dwell'],sources)
        return Fact('uncertified',sources=sources)


def render(task,fact,scope):
    date,mode=scope
    label=f'{LABEL[date]}・{LABEL[mode]}・{LABEL[task.scope.side]}'
    if task.goal=='explain' and fact.status=='ok':
        return fact.value['guide']
    messages={
        'denied':'閲覧権限を確認できないため、記録を取得していません。',
        'condition_unknown':'条件に必要な情報を確認できませんでした。該当の処理は保留しました。',
        'condition_false':'指定された条件が成立しなかったため、この処理は行いませんでした。',
        'missing':'指定された範囲の観測または台帳を取得できませんでした。',
        'incomplete':'直近の観測に欠損があり、異常の有無を確定できません。',
        'uncertified':'確定条件を満たす台帳がなく、平均滞在時間は未確認です。',
        'permission_required':'復旧を実行するには既存の管理画面で権限と承認を確認する必要があります。操作は未実行です。',
    }
    if fact.status in messages:
        detail=messages[fact.status]
    elif task.goal in ('diagnose','recover'):
        observed=[LABEL[key]+'の'+NAMES[cause] for key,causes in fact.value.items() for cause in causes]
        statement='、'.join(observed)+'に異常報告があります。' if observed else '取得できた観測に異常報告はありません。'
        if task.goal=='recover':
            statement+='未同期記録と端末の現地状態を確認してから、端末管理で復旧を検討してください。'
        detail=statement
    elif task.goal=='occupancy':
        detail=f'台帳上の滞在人数は{fact.value}人です。'
    elif task.goal=='dwell':
        detail=f'確定した平均滞在時間は{fact.value:.2f}分です。'
    elif task.goal=='integrity':
        detail=f'台帳の警告を{fact.value}件検出しました。'
    else:
        part='、'.join(f'{LABEL[key]}{value:+d}' if task.goal=='compare' else f'{LABEL[key]}{value}'
                       for key,value in fact.value.items())
        unit='回' if task.goal in ('count','compare') else '件'
        metric=LABEL[task.reference]+'との差' if task.goal=='compare' else {'audit':'未同期','count':'通過回数'}[task.goal]
        detail=metric+'は'+part+unit+'です。'
    return label+'では、'+detail


def enrich_worlds(first,n,available=False):
    command=['node',str(HERE/'world_data.mjs'),str(first),str(n)]
    if available:
        command.append('available')
    return json.loads(subprocess.check_output(command,timeout=25))
