"""Read-only goal planner over isolated observations and event-scoped ledgers."""
from functools import lru_cache
from pathlib import Path

import numpy as np

from contract import Goal, MAX_TASKS

ROOT = Path(__file__).resolve().parents[1]
LABEL_SIDE = {'in':'入口', 'out':'出口', 'all':'全体'}
LABEL_MODE = {'test':'試験', 'live':'本番'}
LABEL_PERIOD = {'today':'当日', 'yesterday':'前日', 'previous':'前回'}
FAULTS = {'network':'通信', 'camera':'カメラ', 'storage':'保存'}
LEDGER_GOALS = {'audit','count','occupancy','dwell','compare'}


class Executor:
    def __init__(self):
        from engine import Task
        from knowledge import Knowledge
        from pipeline import JapaneseApeir

        self.task = Task
        self.base = JapaneseApeir(ROOT/'japanese/artifacts')
        self.base.engine.knowledge = Knowledge(ROOT/'composition/artifacts/app-knowledge-main.json')

    def solve(self, program, frames, fixture, *, current_mode='live'):
        if current_mode not in LABEL_MODE:
            raise ValueError('Invalid trusted mode')
        if len(program)>MAX_TASKS:
            raise ValueError('Program too long')
        tasks=[Goal(**spec) for spec in program]
        actions=[]
        results=[]

        @lru_cache(maxsize=6)
        def ledger(period,mode):
            key=fixture['event']+'-'+period
            for variant in fixture['variants']:
                if (variant['options']['eventId'],variant['options']['mode']) != (key,mode):
                    continue
                for origin in ('primary','cached'):
                    actions.append(f'{origin}:{period}:{mode}')
                    data=variant[origin]
                    if data is not None and (data['eventId'],data['period'],data['mode'])==(key,period,mode):
                        return data,origin
                return None,None
            return None,None

        @lru_cache(maxsize=3)
        def observe(side):
            actions.append('observe:'+side)
            item=self.base.engine.solve(self.task('audit', None if side=='all' else side,
                                                  permit_operations=False,requested_depth=2),frames)
            if item['action']>=3 or any(step>=3 for step in item['sequence']):
                raise RuntimeError('A proposed control action escaped the read-only boundary')
            return item

        for task, spec in zip(tasks,program,strict=True):
            mode=current_mode if task.mode=='current' else task.mode
            period='today' if task.period=='current' else task.period
            sides=('in','out') if task.side=='all' else (task.side,)
            result={'task':spec,'mode':mode,'period':period,'status':'ok','value':None,'sources':[]}
            results.append(result)

            def require_day(day):
                data,source=ledger(day,mode)
                if source is not None:
                    result['sources'].append(f'ledger:{source}:{day}:{mode}')
                return data

            def require_observation():
                if period!='today' or mode!=current_mode:
                    return None
                result['sources'].append('station:observation')
                return observe(task.side)

            # Preserve user conditions independently of model-derived priorities.
            if task.condition=='pending':
                data=require_day(period)
                condition=None if data is None else any(data['pending'][side]>0 for side in sides)
            elif task.condition=='fault':
                health=require_observation()
                condition=None if health is None else any(
                    any(cause in FAULTS for cause in health['facts'][side]) for side in sides)
                observed=np.asarray(frames)[-1]
                positions=[offset+signal for side,offset in (('in',0),('out',10)) if side in sides for signal in (0,1,3)]
                if condition is False and any(observed[index]<0 for index in positions):
                    condition=None
            else:
                condition=True
            if condition is not True:
                result['status']='condition_unknown' if condition is None else 'condition_not_met'
                continue

            if task.goal in LEDGER_GOALS:
                if task.goal in ('occupancy','dwell') and task.side!='all':
                    result['status']='not_applicable'
                    continue
                day='today' if period=='previous' and task.goal=='compare' else period
                data=require_day(day)
                if data is None:
                    result['status']='missing'
                    continue
                if task.goal=='audit':
                    result['value']={side:data['pending'][side] for side in sides}
                elif task.goal=='count':
                    result['value']={side:data['counts'][side] for side in sides}
                elif task.goal=='occupancy':
                    result['value']=data['occupancy']
                elif task.goal=='dwell':
                    result['value']=data['dwell']
                    if data['dwell'] is None:
                        result['status']='uncertified'
                elif task.goal=='compare':
                    reference=require_day('previous')
                    if reference is None:
                        result['status']='missing'
                    else:
                        comparison_sides=('in',) if task.side=='all' else sides
                        result['value']={side:data['counts'][side]-reference['counts'][side] for side in comparison_sides}
            elif task.goal=='diagnose':
                health=require_observation()
                if health is None:
                    result['status']='missing'
                else:
                    result['value']={side:sorted(cause for cause in health['facts'][side] if cause in FAULTS) for side in sides}
            elif task.goal=='recover':
                health=require_observation() if not task.allow else None
                result['status']='permission_required' if task.allow else 'proposal'
                if health is not None:
                    result['value']={side:sorted(cause for cause in health['facts'][side] if cause in FAULTS) for side in sides}
            else:
                info=self.base.engine.knowledge.answer('dependencies','sync.order')
                result['value']=info['steps']
                result['sources'].append(info['source'])
        return {'results':results,'trace':actions,'control_operations':0,'answer':render(results)}


def render(results):
    if not results:
        return '目的または対象を特定できませんでした。何を確認したいか教えてください。'
    lines=[]
    for item in results:
        task=item['task']
        prefix=f"{LABEL_PERIOD[item['period']]}・{LABEL_MODE[item['mode']]}・{LABEL_SIDE[task['side']]}では、"
        value=item['value']
        status=item['status']
        messages={
            'missing':'指定された範囲のデータが取得できませんでした。',
            'uncertified':'確定した平均滞在時間はありません。',
            'not_applicable':'この指標は会場全体で集計するため、端末別の値は取得できません。',
            'condition_unknown':'条件を確認できないため保留しました。',
            'condition_not_met':'指定の条件を満たさないため保留しました。',
            'permission_required':'復旧操作には権限と承認が必要です。操作は未実行です。',
            'proposal':'現在の端末状態と未同期記録を確認し、承認できる管理画面で対応を検討してください。',
        }
        if status in messages:
            sentence=messages[status]
        elif task['goal']=='explain':
            sentence='同期は記録、保存、送信待ち、アップロード、受領確認の順です。'
        elif task['goal']=='occupancy':
            sentence=f'台帳上の滞在人数は{value}人です。'
        elif task['goal']=='dwell':
            sentence=f'確定した平均滞在時間は{value:.2f}分です。'
        elif task['goal']=='diagnose':
            details=[LABEL_SIDE[side]+'の'+FAULTS[cause] for side,causes in value.items() for cause in causes]
            sentence=f"{'、'.join(details)}に異常報告があります。" if details else '直近の観測に該当する異常報告はありません。'
        else:
            label={'audit':'未同期','count':'通過','compare':'前回との差'}[task['goal']]
            sentence=label+'が'+ '、'.join(f'{LABEL_SIDE[side]}{number:+d}' if task['goal']=='compare' else
                                        f'{LABEL_SIDE[side]}{number}' for side,number in value.items())+'件です。'
        lines.append(prefix+sentence)
    return '\n'.join(lines)
