"""Resolve discourse before grounding a plan, retaining explicit scope provenance."""
from dataclasses import replace
import re

from data import norm
from plans import Condition, Scope, validate
from reasoning import (
    BRANCH, CANCEL, EXPLICIT_SIDE, FAULT, GUIDE, INTEGRITY, Interpreter, MODE, PERIOD,
    PENDING, RECOVER, REVISION, STATION, TOPIC_REFERENCE, UNSUPPORTED, condition_prefix,
    hits, make_task, merge_scope, only_scope, split,
)

# These patterns delimit grammar or bind source spans. The semantic models
# supply uncertain action/topic values only within those spans.
STEPS=re.compile(r'[→⇒／/]\s*|(?<![a-zA-Z0-9])(?:[A-E][.)]|[1-5][.)])|(?<=。)[一二三四五]番目に')
LIST_JOIN=re.compile(r'(?<=\w)(?<!入場)(?<!入口)(?<!入館)(?<!試験)(?<!昨日)(?<!今日)(?<!台帳)(?:のと|あとに|後に)(?=(?:[、，,]|(?:試験|本番|入口|出口|今日|昨日|前回|同期|平均|退場|入場|滞在)))')
ORDER=re.compile(r'^(?:そして|そうして|後半は|前半は|別件で|その次|次の作業として|続けて|そしたら|もう一つ|それとは別(?:に|枠で)?)')
TURN_OFF=re.compile(r'(?:取り消|とりけ|キャンセル|撤回|白紙|やっぱりいい|やめと|依頼をやめ|用はなく|何もいら|要望は何も|それは後で)')
EDIT_SIGNAL=re.compile(REVISION+r'|(?:ほう|方)は|もう片方|後ろの|先ほどの|前回の依頼|(?:戻|再開)(?:して|る)|切り替え|同じ要領|続け(?:て|る)|(?:入場|退場)(?:でなく|じゃなく)')
REFERENCE_WORDS=re.compile(r'(?:方|ほう|話|件|その場|例の|それ|あれ|先ほど|さっき|同じ|前の|後ろの|直して|もう一度|続き|続け)')
JOINT_EDIT=re.compile(r'(?:もう片方|ほか|他|残り).{0,12}(?:そのまま|維持|変更せず)')
ORDINALS={'最初':0,'先頭':0,'前の方':0,'後ろのほう':-1,'後ろの方':-1,'最後':-1,
          '一番目':0,'二番目':1,'三番目':2,'四番目':3,'1番目':0,'2番目':1,'3番目':2,'4番目':3,
          '一つ目':0,'二つ目':1,'三つ目':2,'四つ目':3,'1つ目':0,'2つ目':1,'3つ目':2}
REJECTED_ACTION=re.compile(r'(?:は|を)?(?:不要|要らん|いらん|要らない|いらない|しなくていい|せんで|見なくて|後でいい|は後で|調べなくていい)')
OPERATION=re.compile(r'(?:復旧(?:の)?操作|復旧|再起動|再始動|復帰|立ち上げ直).{0,8}(?:を実行|を開始|して(?:くれ|ください)?$|させて|を頼む|かけて)$')
DRAFT=re.compile(r'段取|見取り図|手順|(?:復帰|復旧|立て直|対処).{0,5}案|方法|提案|方策|考え|計画|せず|触ら|止めず|立て直す案')
AMBIGUOUS=re.compile(r'どっちか|どちらか適当|適当に|何かできそう|おまかせ|何でも|なんでも|片方のチェック|どの数か|何の種類か|どちら[をの]?.{0,12}分から')
GUARD_REF=re.compile(r'(?:その|そっちの|そちらの|そこ(?:の)?|同じ|該当する)(?:機械|機器|端末|タブレット)|そこの|そちらの復')
NO_WRITES=re.compile(r'(?:操作|実行|再起動|設定|台帳|記録|端末|機器).{0,13}(?:しない|せず|せんと|触[られ]|動かさず|更新せん|止めず|書き換えず)|(?:無断で|勝手に)')
NON_EXEC_REQUEST=re.compile(r'説明|提案|案|方法|どう|すべき|したら|していい|してもいい|できる|できそう|いるか|どうか|いつ|確認')
PENDING_EXT=PENDING+r'|(?:待ち|残っ[てとた]).{0,18}送|(?:送|転送|同期)(?:れて|でき|して)な|(?:受け取れ|届か|送れ|転送でき)(?:な|ず)'
FAULT_EXT=FAULT+r'|アラーム|止まっ|数えられ|認識ランプ|不具合'
CLOSE_WORDS=r'閉場|開場|終了処理'
REFERENCE_HINTS={**TOPIC_REFERENCE,
    'recover':r'(?:復旧|復帰|機械を戻す).{0,11}(?:方|ほう|話|段取|手順)',
    'count':TOPIC_REFERENCE['count']+r'|(?:数字|件数)の方(?=だけ)|累積来場|出た回数の',
    'explain':r'(?:説明|解説|案内)(?:の方|に戻|した|の続)|用語の説明',
}
UNKNOWN_GUARD=object()


def clauses(text):
    # Count the same metrics with different dates as distinct steps.
    words=STEPS.sub('。',text)
    words=re.sub(r'(?<=。|\u3000)(?:第一に|第二に|第三に)','',words)
    words=re.sub(r'((?:復旧|復帰|点検|調査|検算|平均|人数|件数|回数|通過数|来場合計|実績|状態|報告)の?)(?:と|のと)(?=[、,]|今日|昨日|前回|本番|試験|出口|入口|その|今)',r'\1。',words)
    words=LIST_JOIN.sub('。',words)
    words=re.sub(r'(?<=数)(?:を|は)?(?:教えて|見せて|出して)から(?=、|昨日|今|本日|今日|試験|本番|前回)',r'を表示。',words)
    words=re.sub(r'(?<=教えて|数えて|比べて)(?=から(?:昨日|今日|前回|その))','。',words)
    words=re.sub(r'(?<=だから)\s*(?=(?:入口|出口))','。',words)
    return [clean for part in split(words)
            if (clean:=ORDER.sub('',part.strip(' []「」『』〔〕')))]


def polarity_guard(text,plan):
    mark=re.search(r'(?P<prefix>.+?)(?P<end>でなければ|なければ|であれば|があったら|があれば|場合(?:に)?(?:限り|かぎり|限って|だけ)?|とき(?:に)?(?:限り|かぎり|限って|だけ|は)?|時(?:に)?(?:限り|かぎり|限って|だけ|は)?|ていれば|なかったら|たら|なら|限って|限り)',text)
    if mark is None:
        return None,text
    prefix=mark['prefix']
    predicate=mark['end']
    remainder=text[mark.end():].lstrip('、はをに')
    old,rest=condition_prefix(text,plan,Scope())
    if old is not None and old.kind=='decline':
        return old,rest
    if plan and (re.search(r'差(?:が|は)(?:負|マイナス)|(?:減少|下回|少な|減っ|マイナス|落ち込)',prefix) and
                 any(step.goal=='compare' for step in plan)):
        index=max(i for i,step in enumerate(plan) if step.goal=='compare')
        return Condition('decline',after=index),remainder
    is_fault=re.search(FAULT_EXT,prefix)
    is_pending=re.search(PENDING_EXT,prefix) or re.search(r'(?:まだ|件数が).{0,6}(?:送れて|同期)',prefix)
    if not (is_fault or is_pending):
        # A user may ask how a failure would behave; resolve from application knowledge.
        if re.search(GUIDE,remainder) and re.search(r'ネット|通信|回線',prefix):
            return None,text
        if re.search(r'^(?:もし|仮に)',text) or re.search(r'そう|深刻|不明',prefix):
            return UNKNOWN_GUARD,remainder
        return None,text
    if re.search(r'か|どう',remainder) and re.search(r'説明|意味|どこ|扱い|仕組',remainder) and not re.search(r'場合だけ|場合に|限',mark[0]):
        return None,text
    negative='なければ' in predicate or 'なかったら' in predicate
    if re.search(r'(?:ゼロ|0件?)$',prefix):
        negative=not negative
    if re.search(r'同期してい|送れてい|転送できてい',prefix[-10:]) and 'なければ' in predicate:
        negative=False
    scope=merge_scope(Scope(),prefix)
    return Condition(('no_' if negative else '')+('pending' if is_pending else 'fault'),scope),remainder


def action_label(text,lexicon):
    draft=bool(DRAFT.search(text))
    if re.search(UNSUPPORTED,text) and not (
        re.search(r'午前|午後|時間別',text) and re.search(GUIDE,text)
    ):
        return 'outside'
    if AMBIGUOUS.search(text) or re.fullmatch(r'(?:どちら|どれ|人数|数|数字)(?:は|を|だけ)?(?:教えて|出して)?',text):
        return None
    if TURN_OFF.search(text) and not re.search(r'代わり|かわり',text):
        return None
    if draft and re.search(RECOVER+r'|復旧|戻す|復帰|段取',text):
        return 'recover'
    if (re.search(r'未同期|未送信|送信待ち|同期の前提|同期表示',text) and
        re.search(r'意味|仕組|順番|説明|定義|解説|前提条件',text) and not re.search(r'件数(?:を|だけ|は)',text)):
        return 'explain:sync'
    if re.search(PENDING_EXT,text) and not re.search(GUIDE,text):
        return 'audit'
    if re.search(INTEGRITY+r'|元のログ.{0,13}一致|台帳.{0,8}チェック',text):
        return 'integrity'
    if re.search(r'^(?:通過した行|行).{0,24}(?:追加|修正).{0,18}(?:どこ|理由|根拠)',text):
        return 'explain:records.edit'
    if re.search(r'顔.{0,14}(?:利用|使|認識|検出)',text) and re.search(r'カメラ|人数|機械',text):
        return 'explain:station.vision'
    if re.search(r'(?:リハ|試し).{0,20}(?:正式|正規|本番).{0,16}(?:影響|なる|足され|含)',text):
        return 'explain:mode'
    if re.search(r'記録の画面|通過の一覧',text) and re.search(r'一覧|方向|向き|絞',text) and re.search(GUIDE,text):
        return 'explain:records'
    if re.search(r'(?:平均(?:時間|分))|(?:かかる|使う).{0,10}長さ',text) and re.search(r'滞在|館内|来場|会場',text):
        return 'dwell'
    if re.search(r'まだ.{0,10}(?:人|客)がいる|現在の(?:客|人)の数',text):
        return 'occupancy'
    if (re.search(FAULT_EXT,text) and re.search(STATION+r'|原因|理由|おかしい|悪い',text) and not
        re.search(r'書き出|どの画面|機能の仕組み',text)):
        if not re.search(r'復旧|再起動|復帰',text):
            return 'diagnose'
    label=lexicon.label(text)
    if label=='operate' and (not OPERATION.search(text) or draft or NON_EXEC_REQUEST.search(text)):
        # An adapted language model can suggest a diagnosis or draft. It
        # cannot change a query or a fragment into an execution request.
        return 'recover' if draft else None
    return label


def ready_for_inheritance(text):
    return bool(re.search(r'(?:そ(?:の|ちら|こ)|同じ|前の|さっきの|引き続き|あわせて|数字を|方も|も頼む)',text))


def remove_inactive(text):
    # Separate abandoned portions from a positive request. A rejected scope
    # cannot propagate to the rest of the utterance.
    reject=re.search(r'(?:ではなく|じゃなく(?:て)?|でなく(?:て)?|やなく(?:て)?|ではなしに|じゃなしに)',text)
    if reject is None:
        return text
    keep=text[:reject.start()]
    neutral=re.match(r'^(?:いつもと|ほかは|その他は|条件は|条件を|日付を|モードを|同じ[^。]{0,5}で)',keep)
    return (neutral[0] if neutral else '')+text[reject.end():]


def merge_known(base,text,implicit=False):
    result=merge_scope(base,text,implicit=implicit)
    if '退場口' in text or re.search(r'出た人|外へ出た|外に出た',text):
        result=replace(result,side='out')
    if re.search(r'会場全体|両方向|両端末|両側|どちらも|全通過',text):
        result=replace(result,side='all')
    return result


class ScopedInterpreter(Interpreter):
    def __init__(self,lexicon,pointer=None):
        super().__init__(lexicon)
        self.pointer=pointer

    def prepare(self,rows):
        phrases=[]
        for row in rows:
            for utterance in (*row['history'],row['text']):
                for fragment in clauses(norm(utterance)):
                    phrases.extend((fragment,remove_inactive(fragment)))
                    _,body=polarity_guard(fragment,[])
                    if body:
                        phrases.append(remove_inactive(body))
        self.lexicon.prime(phrases)

    def reference(self,text,history):
        if not history or not (EDIT_SIGNAL.search(text) or REFERENCE_WORDS.search(text)):
            return None
        newest=history[-1]
        choices={task.goal for turn in history for task in turn}
        for number,index in ORDINALS.items():
            if number in text:
                return (newest,index) if -len(newest)<=index<len(newest) else (newest,None)
        mentioned=[title for title,pattern in REFERENCE_HINTS.items() if re.search(pattern,text)]
        picked=mentioned[0] if len(mentioned)==1 else None
        if picked is None and self.pointer is not None and len(choices)>1 and REFERENCE_WORDS.search(text):
            picked=self.pointer.pick(text,choices)
        if picked is not None:
            for turn in reversed(history):
                found=[i for i,task in enumerate(turn) if task.goal==picked]
                if len(found)==1:
                    return turn,found[0]
                if found:
                    narrowed=[i for i in found if hits(EXPLICIT_SIDE,text)==[turn[i].scope.side]]
                    return (turn,narrowed[0]) if len(narrowed)==1 else (turn,None)
        if len(newest)==1:
            return newest,0
        aligned=[i for i,task in enumerate(newest) if hits(EXPLICIT_SIDE,text)==[task.scope.side]]
        return (newest,aligned[0]) if len(aligned)==1 and not AMBIGUOUS.search(text) else (newest,None)

    def revise(self,text,history):
        if re.search(UNSUPPORTED,text) or AMBIGUOUS.search(text):
            return () if EDIT_SIGNAL.search(text) else None
        binding=self.reference(text,history)
        if binding is None:
            return None
        group,index=binding
        fragments=clauses(text)
        positive=remove_inactive(text)
        explicit=action_label(positive,self.lexicon)
        marker=EDIT_SIGNAL.search(text)
        if marker is None:
            return None
        if BRANCH.search(text) and (re.search(r'その(?:端末|機械)|そこの',text) or explicit is not None):
            # Evaluate the newly stated guard before using an inherited scope.
            if not re.search(r'(?:条件は外さな|条件はそのまま|条件を維持)',text):
                return None
        if index is None:
            if explicit in (None,'outside') or (REFERENCE_WORDS.search(text) and not re.search(r'ではなく|でなく|じゃなく|の方を',text)):
                return ()
            return None
        target=group[index]
        if explicit and explicit.startswith('explain:') and not re.search(r'説明|仕組|案内|意味|使い方|場所|どこ',text):
            explicit=None
        labels={'count_in':'count','count_out':'count','operate':'recover'}
        proposed=labels.get(explicit,explicit)
        clear_replacement=bool(re.search(r'に変更|に直|にして|(?:ではなく|でなく|じゃなく|それでなく)|の方を$',text))
        referent_explicit=bool(re.search(r'その|それ|同じ|さっき|前の|例の|ほか|残り|条件|回数の方|の要領|訂正|やり直',text)
                               or any(word in text for word in ORDINALS))
        if proposed not in (None,'outside',target.goal) and not (
            clear_replacement or referent_explicit
        ):
            return None
        if proposed in (None,'outside') and not (
            referent_explicit or re.search(r'変更|絞|切り替|替えて|にして|だけ|んやった',text)
        ) and not hits(PERIOD,text) and not hits(MODE,text):
            return None

        # Apply the delta to one established task at a time. Scope words outside
        # a replaced phrase stay visible, but any rejected side is discarded.
        goal=explicit if proposed not in (None,'outside') else target.goal
        text_for_scope='。'.join(remove_inactive(part) for part in fragments)
        if clear_replacement and proposed not in (None,'outside',target.goal) and not re.search(r'同じ|条件は|同様',text):
            inherited=Scope()
        else:
            inherited=target.scope
        quality=merge_known(inherited,text_for_scope,goal.startswith('count') or goal=='compare')
        condition=target.condition if not (target.condition and target.condition.after is not None) else None
        if target.goal=='explain' and (not goal.startswith('explain:') or '仕組み' not in text):
            step=replace(target,asks_operation=False)
        else:
            step=make_task(goal,text_for_scope,quality,condition)
        if step is None:
            return ()
        if target.goal==step.goal=='compare' and not hits(PERIOD,text_for_scope):
            step=replace(step,reference=target.reference,scope=replace(step.scope,period=target.scope.period))
        # A revision must never escalate authority derived from a prior turn.
        if step.asks_operation:
            step=replace(step,asks_operation=False)
        if JOINT_EDIT.search(text):
            remainder=list(group)
            remainder[index]=step
            return validate(remainder)
        return (step,)

    def turn(self,text,history):
        if not text:
            return (),False
        cancel=bool(TURN_OFF.search(text) or re.search(CANCEL,text))
        if not cancel and history:
            edited=self.revise(text,history)
            if edited is not None:
                return edited,False

        parts=clauses(text)
        if len(parts)>18:
            return (),cancel
        result=[]
        stored=None
        guard=None
        waiting_scope=Scope()
        no_writes=bool(NO_WRITES.search(text))
        for part in parts:
            priority=part.startswith('先に')
            if REJECTED_ACTION.search(part) and not (DRAFT.search(part) and re.search(r'案|手順',part)):
                continue
            if TURN_OFF.search(part):
                stored=None
                waiting_scope=Scope()
                guard=None
                continue
            part=re.sub(r'^(?:代わりに|かわりに|じゃあ|その次に|先に)', '', part)
            conditional,body=polarity_guard(part,result)
            if conditional is not None:
                guard=conditional
                if not body:
                    continue
            child=remove_inactive(body)
            if not child:
                continue
            if only_scope(child):
                waiting_scope=merge_known(waiting_scope,child)
                continue
            if guard is UNKNOWN_GUARD:
                guard=None
                continue
            label=action_label(child,self.lexicon)
            if label is None and ready_for_inheritance(child) and hits(MODE,child) and stored is not None:
                label=stored.goal
            if label is None and waiting_scope!=Scope() and re.search(r'退場|退出|入場|来場',child):
                label='count_out' if re.search(r'退場|退出',child) else 'count_in'
            if label in (None,'outside'):
                continue
            if label=='operate' and (no_writes or not OPERATION.search(child)):
                continue
            if guard is not None and guard.after is None:
                source=guard.scope
                explicit=merge_known(Scope(),child)
                refers=bool(GUARD_REF.search(child))
                if label in ('diagnose','recover','operate') and (refers or explicit.side=='all'):
                    waiting_scope=source
                # An omitted predicate object is bound to its governed operation
                # only when the target is a single terminal.
                if source==Scope() and explicit.side!='all' and label in ('audit','integrity','diagnose','recover','operate','count'):
                    guard=replace(guard,scope=explicit)
            if (stored is not None and ready_for_inheritance(child) and hits(MODE,child) and
                (label==stored.goal or label=='count' and stored.goal=='count')):
                waiting_scope=stored.scope
            if label in ('diagnose','recover','operate') and GUARD_REF.search(child) and waiting_scope==Scope():
                last=stored or next((task for turn in reversed(history) for task in reversed(turn) if task.goal in ('diagnose','recover')),None)
                if last is not None:
                    waiting_scope=last.scope
            scope=merge_known(waiting_scope,child,label.startswith('count') or label=='compare')
            step=make_task(label,child,scope,guard)
            if step is None:
                continue
            modes=hits(MODE,child)
            periods=hits(PERIOD,child)
            expanded=(step,)
            if re.search(r'それぞれ|別々|分けて',child) and step.goal not in ('compare','explain'):
                if len(modes)==2:
                    ordered=sorted(modes,key=lambda key:re.search(MODE[key],child).start())
                    expanded=tuple(replace(step,scope=replace(step.scope,mode=mode)) for mode in ordered)
                elif len(periods)==2:
                    ordered=sorted(periods,key=lambda key:re.search(PERIOD[key],child).start())
                    expanded=tuple(replace(step,scope=replace(step.scope,period=date)) for date in ordered)
            if priority and result and not any(task.condition for task in (*result,*expanded)):
                result[0:0]=expanded
            else:
                result.extend(expanded)
            stored=step
            waiting_scope=Scope()
            guard=None
        if len(result)>5:
            return (),cancel
        if not any(step.condition and step.condition.after is not None for step in result):
            result=list(dict.fromkeys(result))
        return validate(result),cancel
