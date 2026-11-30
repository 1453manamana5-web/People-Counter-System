"""Run the scoped compiler alongside the previous grounded knowledge path."""
import json
from pathlib import Path
import re
import subprocess

from dialogue import Compiler, DANGEROUS, SPEC, WINDOW, normalized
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
    def __init__(self,assets,weights,parser=None,knowledge=None):
        self.legacy=knowledge or Unified(assets,weights)
        self.compiler=Compiler(ParserModel(assets,parser) if parser is not None else None)
        self.witness=Compiler()

    def prepare(self,text,history):
        row={'text':text,'history':history}
        normalized_text=normalized(text)
        if re.search(DANGEROUS,normalized_text):
            return self.legacy.prepare(row)
        old=self.legacy.prepare(row)
        if old['mode']=='calculate':
            return old
        if re.search(WINDOW,normalized_text) and old['mode']=='world':
            return {'mode':'none','status':'unknown','text':'指定された時間帯の観測は取得できません。','evidence':[]}
        steps=self.compiler.interpret(normalized_text,history)
        if steps:
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':''}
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
