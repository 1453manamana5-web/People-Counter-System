"""Repair an interpretation from explicit scope and versioned source evidence."""
from dataclasses import replace
import re

from data import norm
from plans import Scope, Task, validate
from reasoning import MODE, hits
from scoped_reasoning import (
    AMBIGUOUS, DRAFT, EDIT_SIGNAL, NO_WRITES, ScopedInterpreter, action_label, clauses,
)

CANCELLATION=re.compile(r'(?:取り消|とりけ|キャンセル|撤回|白紙|(?:依頼|指示|お願い).{0,9}(?:やめ|止め|中止)|(?:一旦|いったん|やっぱり).{0,4}(?:やめ|中止)|もう.{0,5}いりません)')
NEW_REQUEST=re.compile(r'^(?:代わりに|かわりに|いまは|今は|今日は|本日は|別件で|それより)')
REFER_BACK=re.compile(r'^(?:その|さっき|先ほど|前の|例の|同じ|.+の(?:方|ほう))|続きを|やり直')
GUIDE_SIGNAL=re.compile(r'(?:画面|メニュー|仕様|仕組|方法|やり方|場所|意味|算出方法|順序|出し方|置き方|どこ|どの(?:段階|設定|機能|線)|何(?:段階|を開)|どう(?:やって|する|動く|数える|なる|なって|すれば)|条件(?:は|で使)|何のため|いつ.+でき|見通し|利用され|区別|影響|足され|含ま)')
PRESENTATION=re.compile(r'(?:画面|メニュー|どこ|どの(?:段階|設定|機能)|操作手順|やり方|仕組|説明|置き方|どう(?:数える|動く|なる|すれば)|何(?:段階|を開)|出し方|使い方)')
USER_ACTION=re.compile(r'(?:一人ずつ|来場した人|来場者).{0,17}(?:名前|特定|見分け|同定)|顔写真|(?:勝手に|無断で)|(?:[権位]限|管理者).{0,12}(?:付け|変え|変更して)|書き換えて|上書き|全て消し|でっち上げ')
TASK_JOIN=re.compile(r'((?:台帳|診断|送信待ち|未同期|不具合|警告|調子|状態|復帰案|復旧案|回数|報告|人数|入場|退場|累計|実績|復旧の手順))(?:と)(?=(?:本番|試験|出口|入口|昨日|今日|当日|前回|現時点|同期|コミ|混雑|不具合))')
ADJUST_ONLY=re.compile(r'^(?:前回|昨日|今日|今回|試験|本番|前日|当日|実運用).{0,6}(?:の?方|区分|の分)で(?:出し直し|再確認|お願い|やり直し)|出し直して')
SHARED_MODE=re.compile(r'どちらも(?:本番|試験)|両方(?:が|は|を|とも)?(?:本番|試験)|いずれも(?:本番|試験)')
NEGATED_COMPARISON=re.compile(r'[^。！？、，,;]*(?:比べ|比較し)なくて(?:いい|よい|大丈夫)(?:から|ので)?')
FINISH_JOIN=r'(?:そして|その後|そのあと|次に|後から|別件で|あわせて|と、|、続|それと|も知りたい|その上で|見たら|見てから|もう一つ)'


def normalize_join(text):
    text=NEGATED_COMPARISON.sub('',text)
    text=re.sub(r'(?<=減)少なら|(?<=少)なければ',lambda m:'少の場合' if '少' in m[0] else 'なかった場合',text)
    text=re.sub(r'(昨日|今日|前回|前年度)との(入場|退場|来場)(?:の)?差',r'\1と\2の差を比較',text)
    text=re.sub(r'(入場|退場|来場)の?(?:数字|回数|人数)(?:が|を)減ったら(?:原因|理由)を見たい。(?=先に)',r'\1の比較をお願いします。',text)
    text=re.sub(r'(端末|端末両方|入口機|出口機)を(?:まず)?見てから',r'\1を点検して。',text)
    text=re.sub(r'(端末|機械|端末両方)の状態を見たら',r'\1の状態を確認して。',text)
    text=re.sub(r'(新しい|以前の|前の|過去の)開催(?=日|の)',lambda m:'前回' if m[0]!='新しい開催' else m[0],text)
    text=re.sub(r'お客が何人中にいる', '会場内人数', text)
    text=re.sub(r'先の開催分', '前回分', text)
    text=re.sub(r'全通過回数', '入退場の回数',text)
    text=re.sub(r'((?:本番|試験))(?:ジャスト|データ|記録)の(?=カウント)',r'\1の集計',text)
    text=TASK_JOIN.sub(r'\1。',text)
    return text


def retain_steps(steps,keep):
    indices={}
    retained=[]
    for index,step in enumerate(steps):
        if not keep(step):
            continue
        if step.condition and step.condition.after is not None:
            if step.condition.after not in indices:
                continue
            step=replace(step,condition=replace(step.condition,after=indices[step.condition.after]))
        indices[index]=len(retained)
        retained.append(step)
    return retained


class GroundedInterpreter(ScopedInterpreter):
    def __init__(self,lexicon,pointer,guide=None,guide_threshold=.56,ranking='updated'):
        super().__init__(lexicon,pointer)
        self.guide=guide
        self.threshold=guide_threshold
        self.ranking=ranking

    def prepare(self,rows):
        super().prepare(rows)
        if self.guide:
            self.guide.prime([text for row in rows for item in (*row['history'],row['text'])
                              if GUIDE_SIGNAL.search(text:=norm(item))])

    def turn(self,text,history):
        # A cancelled operation cannot become the referent of a later turn.
        if CANCELLATION.search(text):
            fresh=[part for part in clauses(text) if NEW_REQUEST.search(part) and not CANCELLATION.search(part)]
            if not fresh:
                return (),True
            result,_=super().turn('。'.join(fresh),[])
            return result,True
        if USER_ACTION.search(text) and not re.search(FINISH_JOIN,text):
            return (),False
        if not history and REFER_BACK.search(text) and not (
            action_label(text,self.lexicon) not in (None,'outside') and re.search(r'入口|出口|試験|本番|今日|昨日',text)
        ):
            return (),False

        transformed=normalize_join(text)
        if history and ADJUST_ONLY.search(text) and not EDIT_SIGNAL.search(text):
            transformed+='に変更'
        result,reset=super().turn(transformed,history)
        result=list(result)

        shared=SHARED_MODE.search(text)
        if shared:
            values=hits(MODE,shared[0])
            if len(values)==1:
                result=retain_steps(result,lambda task:task.goal!='explain' or task.topic!='mode')
                result=[replace(step,scope=replace(step.scope,mode=values[0])) if step.scope.mode=='current' else step
                        for step in result]

        if history and re.search(r'その(?:端末|機器|機械).{0,14}(?:とき|場合|なら)',text):
            target=next((task.scope for frame in reversed(history) for task in reversed(frame)
                         if task.goal in ('diagnose','recover')),None)
            if target is not None:
                result=[replace(step,scope=target,condition=replace(step.condition,scope=target))
                        if step.goal in ('diagnose','recover') and step.condition and step.condition.after is None
                        and step.condition.scope==Scope() and step.scope==Scope() else step for step in result]

        if any(step.asks_operation for step in result):
            explicit=re.search(r'(?:復旧|再起動|復帰).{0,8}(?:実行して|してください|して$|させて|を始めて)',text)
            if not explicit or NO_WRITES.search(text):
                if DRAFT.search(text):
                    result=[replace(step,asks_operation=False) for step in result]
                else:
                    result=retain_steps(result,lambda task:not task.asks_operation)
        if self.guide is None or not GUIDE_SIGNAL.search(text) or USER_ACTION.search(text) or AMBIGUOUS.search(text):
            return validate(result),reset
        if re.search(r'復旧|復帰|立て直|回復',text) and DRAFT.search(text) and not PRESENTATION.search(text):
            return validate(result),reset
        if len(result)>1 and re.search(FINISH_JOIN,text):
            return validate(result),reset
        if any(step.condition or step.asks_operation for step in result):
            return validate(result),reset
        guide=self.guide.choose(text,self.threshold,self.ranking)
        if guide and (not result or PRESENTATION.search(text)):
            return (Task('explain',topic=guide),),reset
        return validate(result),reset
