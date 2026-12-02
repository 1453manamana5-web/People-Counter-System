"""Run the scoped compiler alongside the previous grounded knowledge path."""
import json
from pathlib import Path
import re
import subprocess

from dialogue import (
    AMBIGUOUS, CANCEL, CHANGE, CONDITION_FOCUS, DANGEROUS, GUARD_END, SPEC, TARGET_FOCUS,
    WINDOW, Compiler, branches, explicit_read_goal, has_task_guard, normalized,
)
from grounding import calculation, no_observation, policy_question, policy_reply
from model import ParserModel
from integration import Unified, render_world
from source_answers import source_answer

HERE=Path(__file__).resolve().parent
ACTUAL_MEASURE=re.compile(r'実数|実測|実績|実際に|確定値|正確(?:な|に)|見込みではなく|予想ではなく')
FOREIGN_VENUE=re.compile(r'(?:別|他)(?:の)?(?:会場|施設|拠点)')
MISSING_LEDGER=re.compile(
    r'(?:台帳|記録|データ)[^。！？]{0,20}(?:未取得|未共有|未受領|届いていません|受け取っていません|'
    r'渡していません|提供していません|手元に(?:ない|ありません)|共有されていません)'
)
EVENT_NOT_STARTED=re.compile(r'(?:実際の)?開催日[^。！？]{0,12}(?:未作成|作成されていません)|計測[^。！？]{0,12}(?:開始前|始めていません|開始していません)')
SEPARATE_REQUEST=re.compile(r'一方|別件|代わりに|それと|さらに|続いて|別に')
STATIC_QUESTION=re.compile(r'仕様|仕組み|原理|何のため|(?:どう|どのように)扱|(?:の|と)違い|どの[^。？]{0,12}を使いますか')
DESIGN_QUESTION=re.compile(r'設計|仕様|仕組み|(?:いつ|どの時点).{0,22}(?:同期済み|反映|保存)|どこに(?:残|保管|保存)')
CONCEPTUAL_COMPARISON=re.compile(r'(?:場合|とき|時点|状態)(?:との?|の)[^。！？]{0,42}(?:扱い|対応|仕組み|挙動|意味)[^。！？]{0,18}(?:比較|違い|比べ|異な)')
QUANTITY_REQUEST=re.compile(r'何(?:人|名|回|件|分|時間|秒|ミリ秒|バッチ)|いくつ|計算して|算出して|数値で|何パーセント')
DISCARDED_WINDOW=re.compile(
    r'^(?:午前中?|午後|昼間|夕方|先週|月間)(?:の)?(?:話|分|集計|範囲)(?:は|を)'
    r'(?:ひとまず|いったん)?(?:脇に置いて|置いておいて|除いて|対象外にして)[、,。 ]+'
)
ORPHAN_REFERENCE=re.compile(
    r'(?:前の|先ほどの|さっきの|例の|その|同じ)(?:数字|数値|件数|結果|依頼|指示|集計|対象|範囲|条件|方)|'
    r'(?:前|以前|先ほど|さっき)に(?:使った|指定した|示した|決めた|頼んだ)(?:条件|範囲|対象|集計)'
)
MISSING_ANTECEDENT=re.compile(
    r'未指定|指定.{0,10}していません|決め.{0,7}いません|まだ渡していません|'
    r'(?:対象|範囲|端末|条件|日付)を(?:示した|指定した|決めた|伝えた)(?:発話|指示|記録|依頼|箇所|会話)'
    r'[^。！？]{0,16}(?:ない|ありません|見当たらない|見当たりません)|'
    r'(?:会話|やり取り)(?:では|には|にはまだ)[^。！？]{0,20}(?:示され|指定され|出てきて|使われ)て?いません'
)
REVISION_CUE=re.compile(
    r'訂正|修正して|直して|差し替|前々(?:の)?(?:会話|依頼)|ではなく|じゃなく|でなく|'
    r'同じ(?:端末|側|場所|開催日|運用区分).{0,30}(?:案|手順|不承認|禁止)'
)
PERSONAL_LIST=re.compile(r'(?:来場者|入場者|通った人)[^。！？]{0,12}(?:氏名|実名|住所|連絡先)[^。！？]{0,14}(?:一覧|並べ|出して)')
MISSING_REFERENT=re.compile(
    r'(?:どちら|どっち|どの)[^。！？]{0,10}(?:端末|機器|側|会場|記録|台帳|数字|依頼|日付|開催日)'
    r'[^。！？]{0,14}(?:確認していません|決めていません|覚えて(?:いない|いません|へん)|'
    r'分か(?:らない|りません)|わか(?:らない|りません))'
)


def unavailable_measurement(text):
    """Treat a requested actual measurement as missing when its absence is stipulated."""
    if not ACTUAL_MEASURE.search(text) or SEPARATE_REQUEST.search(text):
        return False
    if FOREIGN_VENUE.search(text) and MISSING_LEDGER.search(text):
        return True
    return bool(EVENT_NOT_STARTED.search(text) and not re.search(r'昨日|前日|前回|昨年|去年',text))


def request_text(text):
    return DISCARDED_WINDOW.sub('',normalized(text))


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
        normalized_text=request_text(text)
        row={'text':normalized_text,'history':history}
        if re.search(DANGEROUS,normalized_text):
            return self.legacy.prepare(row)
        if no_observation(normalized_text) or unavailable_measurement(normalized_text) or PERSONAL_LIST.search(normalized_text):
            return {'status':'unknown','mode':'none','text':'確認に必要な範囲の台帳や観測がありません。',
                    'evidence':[],'route':'missing-observation'}
        unresolved_reference=(not history and not SEPARATE_REQUEST.search(normalized_text)
                              and ORPHAN_REFERENCE.search(normalized_text)
                              and MISSING_ANTECEDENT.search(normalized_text))
        if unresolved_reference or (
            MISSING_REFERENT.search(normalized_text) and not SEPARATE_REQUEST.search(normalized_text)
        ):
            return {'status':'clarify','mode':'none','text':'どの端末または記録を指しているか指定してください。',
                    'evidence':[],'route':'missing-reference'}
        corrected=calculation(self.legacy,normalized_text)
        if corrected is not None:
            return corrected
        old=old if old is not None else self.legacy.prepare(row)
        if old['mode']=='calculate':
            if DESIGN_QUESTION.search(normalized_text) and not QUANTITY_REQUEST.search(normalized_text):
                sourced=source_answer(normalized_text)
                if sourced is not None:
                    return sourced
            return old
        if re.search(WINDOW,normalized_text) and old['mode']=='world':
            return {'mode':'none','status':'unknown','text':'指定された時間帯の観測は取得できません。','evidence':[]}
        policy=policy_question(normalized_text)
        guarded=has_task_guard(normalized_text)
        steps,revised=self.compiler.interpret_with_revision(normalized_text,history)
        if revised and all(step['permission']!='operate' for step in steps):
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':'','route':'verified-revision'}
        if CONCEPTUAL_COMPARISON.search(normalized_text) and not any(step['permission']=='operate' for step in steps):
            sourced=source_answer(normalized_text)
            if sourced is not None:
                return sourced
        if any(step['permission']=='operate' or (guarded and not policy and step.get('condition')) for step in steps):
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':''}
        if steps and all(step['goal']=='recover' and step['permission']=='forbid' for step in steps):
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':'','route':'recovery-draft'}
        if not guarded and not policy and len(steps)==len(branches(normalized_text))==1 and (
            steps[0]['goal']==explicit_read_goal(normalized_text)
        ):
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':'','route':'explicit-read'}
        sourced=source_answer(normalized_text)
        if sourced is not None:
            return sourced
        if policy:
            grounded=policy_reply(self.legacy,normalized_text,history)
            return self.evidence.answer(normalized_text,grounded) if self.evidence else grounded
        if guarded and old['mode'] in ('knowledge','deduce') and STATIC_QUESTION.search(normalized_text):
            return old
        if steps:
            return {'status':'planned','mode':'world','tasks':steps,'evidence':[],'text':''}
        if guarded and not CANCEL.search(normalized_text):
            return {'mode':'none','status':'unknown','text':'条件または照会先を確認できませんでした。',
                    'evidence':[],'route':'unresolved-guard'}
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
        text=request_text(text)
        row={'text':text,'history':history}
        old=self.legacy.prepare(row)
        newer=self.prepare_scoped(text,history,old)
        if (newer['mode']=='calculate' or newer.get('route') in
                ('source-verified','missing-observation','missing-reference','unresolved-guard',
                 'explicit-read','recovery-draft','verified-revision')):
            return newer
        if CANCEL.search(text) or AMBIGUOUS.search(text):
            return newer
        if policy_question(text) and old['mode'] in ('knowledge','deduce'):
            return old
        steps=newer.get('tasks',[])
        prior=old.get('tasks',[])
        if steps and has_task_guard(text):
            return newer
        if any(step.get('condition_scope') or step.get('condition')=='decline' for step in steps):
            return newer
        if any(step.get('permission')=='operate' for step in steps):
            return newer
        if history and steps and (REVISION_CUE.search(text) or (
            re.search(CHANGE,text) and re.search(CONDITION_FOCUS+'|'+TARGET_FOCUS,text)
        )):
            return newer
        if GUARD_END.search(text) and any(step.get('permission')=='operate' for step in prior):
            return newer
        if newer['mode']=='world' and old['mode']=='world':
            if prior and all(step['permission']=='read' for step in prior) and (
                [{**step,'permission':'forbid'} for step in prior]==steps
            ):
                return newer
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
