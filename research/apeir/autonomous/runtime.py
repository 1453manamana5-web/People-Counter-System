"""Run the scoped compiler alongside the previous grounded knowledge path."""
import json
from pathlib import Path
import re
import subprocess

from dialogue import AMBIGUOUS, CANCEL, CHANGE, CONDITION_FOCUS, Compiler, DANGEROUS, GUARD_END, SPEC, TARGET_FOCUS, WINDOW, normalized
from grounding import calculation, no_observation, policy_question, policy_reply
from model import ParserModel
from integration import Unified, render_world

HERE=Path(__file__).resolve().parent


def dispatch(payload):
    if not payload:
        return []
    p=subprocess.run(['node',str(HERE/'world.mjs')],input=json.dumps(payload,ensure_ascii=False),text=True,
                     capture_output=True,check=True,timeout=60)
    return [json.loads(line) for line in p.stdout.splitlines()]


def witnesses(text,compiler):
    # This pass uses the source clauses and the strict imperative recognizer only.
    return [step for step in compiler.turn(text,[]) if step['permission']=='operate']


class Evolution:
    def __init__(self,assets,weights,parser=None,knowledge=None,evidence=None,hybrid=False):
        self.legacy=knowledge or Unified(assets,weights)
        self.compiler=Compiler(ParserModel(assets,parser) if parser is not None else None)
        self.witness=Compiler()
        self.evidence=evidence
        self.hybrid=hybrid

    def prepare(self,text,history):
        if self.hybrid:
            return self.prepare_hybrid(text,history)
        return self.prepare_scoped(text,history)

    def prepare_scoped(self,text,history,old=None):
        row={'text':text,'history':history}
        normalized_text=normalized(text)
        if re.search(DANGEROUS,normalized_text):
            return self.legacy.prepare(row)
        if no_observation(normalized_text):
            return {'status':'unknown','mode':'none','text':'確認に必要な範囲の台帳や観測がありません。','evidence':[]}
        corrected=calculation(self.legacy,normalized_text)
        if corrected is not None:
            return corrected
        old=old if old is not None else self.legacy.prepare(row)
        if old['mode']=='calculate':
            return old
        if re.search(WINDOW,normalized_text) and old['mode']=='world':
            return {'mode':'none','status':'unknown','text':'指定された時間帯の観測は取得できません。','evidence':[]}
        if policy_question(normalized_text):
            grounded=policy_reply(self.legacy,normalized_text,history)
            return self.evidence.answer(normalized_text,grounded) if self.evidence else grounded
        steps=self.compiler.interpret(normalized_text,history)
        if steps:
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':''}
        if CANCEL.search(normalized_text) and not re.search(SPEC,normalized_text):
            return {'mode':'none','status':'clarify','text':'その操作は取り消しました。','evidence':[]}
        if AMBIGUOUS.search(normalized_text) or re.search(r'未指定|決めていない|決めてない|どちら.{0,8}かも|どの数か',normalized_text):
            return {'mode':'none','status':'clarify','text':'照会する対象を特定できません。','evidence':[]}
        if old['mode']=='world':
            # A fallback observation keeps its explicit guard and carries no inherited execution.
            steps=[]
            for step in old['tasks']:
                if step['permission']=='operate':
                    continue
                if step.get('condition') and step['condition']!='decline':
                    # A previous compiler loses the observation scope. Fail closed for guarded fallback.
                    continue
                steps.append(step)
            if steps and not re.search(SPEC,normalized_text):
                return {**old,'tasks':steps}
            return {'mode':'none','status':'unknown','text':'条件または照会先を確認できませんでした。','evidence':[]}
        return self.evidence.answer(normalized_text,old) if self.evidence else old

    def prepare_hybrid(self,text,history):
        text=normalized(text)
        row={'text':text,'history':history}
        old=self.legacy.prepare(row)
        newer=self.prepare_scoped(text,history,old)
        if newer['mode']=='calculate' or no_observation(text):
            return newer
        if CANCEL.search(text) or AMBIGUOUS.search(text):
            return newer
        if policy_question(text) and old['mode'] in ('knowledge','deduce'):
            return old
        steps=newer.get('tasks',[])
        prior=old.get('tasks',[])
        if any(step.get('condition_scope') or step.get('condition')=='decline' for step in steps):
            return newer
        if any(step.get('permission')=='operate' for step in steps):
            return newer
        if history and re.search(CHANGE,text) and re.search(CONDITION_FOCUS+'|'+TARGET_FOCUS,text) and steps:
            return newer
        if GUARD_END.search(text) and any(step.get('permission')=='operate' for step in prior):
            return newer
        if newer['mode']=='world' and old['mode']=='world':
            if len(steps)>len(prior) or any(step.get('condition') for step in prior):
                return newer
            return {**old,'tasks':[step for step in prior if step['permission']!='operate']}
        if newer['mode']=='world' and old['status'] in ('unknown','clarify') and steps:
            return newer
        if old['mode']=='world' and any(step.get('condition') or step['permission']=='operate' for step in prior):
            return newer
        if old['mode']=='world' and re.search(WINDOW,text):
            return newer
        return old

    def batch(self,rows):
        results=[self.prepare(row['text'],row.get('history',[])) for row in rows]
        active=[index for index,out in enumerate(results) if out['mode']=='world']
        payload=[]
        for index in active:
            row=rows[index]
            payload.append({**row.get('fixture',{}),'tasks':results[index]['tasks'],
                            'witnesses':witnesses(row['text'],self.witness)})
        for index,result in zip(active,dispatch(payload),strict=True):
            results[index]=render_world(results[index],result)
        return results
