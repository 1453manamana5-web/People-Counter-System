"""Compile each Japanese clause into an action scope and an independent observation."""
import re

from model import ParserModel
from integration import DANGEROUS, VETO, direct_repairs, normalized
from plans import Scope, Task
from reasoning import COMPARE, EXPLICIT_SIDE, FAULT, INTEGRITY, MODE, PENDING, PERIOD, SIDE, make_task
from scoped_reasoning import AMBIGUOUS, DRAFT, NO_WRITES, action_label, remove_inactive
from reasoning import Lexicon

SCOPES=dict(side='all',mode='current',period='current')
ROLES={**EXPLICIT_SIDE,'in':EXPLICIT_SIDE['in']+r'|入る(?:側|方)|入って来る(?:側|方)|入場側',
       'out':EXPLICIT_SIDE['out']+r'|出る(?:側|方)|退場側|退館側'}
DAY={**PERIOD,'previous':PERIOD['previous']+r'|前の催し|前の行事|ひとつ前の開催'}
GUARD_END=re.compile(r'場合(?:に限って|にだけ|だけ|に限り)?|とき(?:だけ|に限って)?|時(?:だけ|に限る)?|(?:で)?なければ|(?:で)?あれば|あったら|なかったら|ていれば|たら|なら(?:ば)?')
QUERY=r'教え|知りた|出して|見せ|見たい|見て|何(?:人|名|回|件|分)|いくつ|確認|調べ|点検|切り分け|検算|照らし合わせ|突き合わせ|照合|確かめ|比較|示して|報告|表示|集計|算出|計算|しといて|してほしい|してくれ|お願い|考えて|知らせ|(?:回数|人数|合計|累計|総数|状態)(?:を|も)?$'
WINDOW=r'午前|午後|昼間|夕方|先週|月間|時間帯別|[0-9]+時(?:[0-9]+分)?(?:から|まで|以降|以前|[〜~-])'
FORBID=r'(?:設定|台帳|端末|機器|操作|実行|適用|記録).{0,14}(?:いじらず|しません|拒否|却下|手を入れな|変更は不要|変更せん|加えず|禁止|書き換えない|行わない)'
CHANGE=r'変更|訂正|直し|差し替|入れ替|(?:に|へ)変え|にして|に替え|後に戻|確認に戻|戻って|数え直|逆|反対|方だけ|だけ|じゃなく|でなく|ではなく|やっぱり|そのまま'
CONDITION_FOCUS=r'条件|前提|判定(?:先|の基準|する側)|(?:異常|未同期)の確認先|確認(?:元|先|する側|するのは)|調べるのは|もし(?:の|を)|トリガー'
TARGET_FOCUS=r'作業|表示|処理|実行|読む|出す|答え|対象|処理する|原因を調べる|記録を見る|調査先|点検先|集計先'
REF=r'それ|その|さっき|先ほど|前の|同じ|ほか|残り|片方'
CANCEL=re.compile(r'取り消|取りやめ|キャンセル|撤回|白紙|やっぱり(?:不要|いい)|頼んだ.*やめ|(?:操作|依頼)は中止|(?:適用|操作|再起動).{0,12}(?:却下|拒否)')
SPEC=r'仕組み|仕様|どう扱|何のため|一般に|ルール|手順の意味|原理|画面の(?:場所|どこ)'
PREFIX=r'^(?:まず|先に|そのあと|その後|ついでに|続いて|そして|次に|それから|加えて|それと|そのうえで|さらに|あわせて|あと|今度は)[、, ]*'
SEPARATE=re.compile(r'[。！!？?；;]+|[、,](?=(?:その後|そのあと|続いて|さらに|次に|あわせて|それと|加えて|それから|もう一つ))|(?:してから|した後[、,]?|したあと[、,]?|して[、,]|し[、,](?=済んだら)|済んだら)(?=(?:今日|本番|試験|昨日|出口|入口|前回|両端末|今|済んだら))')
ORDINAL={'一つ目':0,'1つ目':0,'一件目':0,'一番目':0,'最初':0,'先頭':0,'前半':0,'二つ目':1,'2つ目':1,'二件目':1,'二番目':1,'三つ目':2,'3つ目':2,'最後':-1,'後半':-1}
CONDITION_TYPES={'pending','no_pending','fault','no_fault'}


def mentions(text,implicit=False):
    result={}
    direction=ROLES if not implicit else {k:ROLES[k]+'|'+SIDE[k] for k in ROLES}
    for slot,patterns in [('side',direction),('mode',MODE),('period',DAY)]:
        matches=[name for name,pattern in patterns.items() if re.search(pattern,text)]
        if len(matches)==1:
            result[slot]=matches[0]
        elif slot=='side' and (matches or re.search(r'展示室全体|会場全体|両(?:方向|端末|側)|入退場|出入り',text)):
            result[slot]='all'
    return result


def selected_value(text,implicit=False):
    # Both "AからBに" and "AじゃなくB" bind the replacement independently.
    corrected=re.split(r'ではなく|でなく|じゃなく(?:て)?|でのではなく|から(?=入口|出口|本番|試験|昨日|今日)',text)[-1]
    return mentions(corrected,implicit)


def readonly_constraint(text):
    return bool(re.search(VETO+'|'+FORBID,text) or NO_WRITES.search(text))


def condition_prefix(text,model,earlier):
    position=GUARD_END.search(text)
    if position is None:
        return None,text
    prefix=text[:position.end()]
    remainder=text[position.end():].lstrip('、,にだけはを ')
    comparison=next((index for index,task in reversed(list(enumerate(earlier))) if task.goal=='compare'),None)
    if re.search(r'減|下回|マイナス|低い|少な|落ち込|下が',prefix) and comparison is not None:
        return ('decline',{},comparison),remainder
    reference=next((task for task in reversed(earlier) if task.goal=='audit'),None)
    if reference is not None and re.search(r'(?:結果|その値|この件数|それ)が',prefix):
        source={key:getattr(reference.scope,key) for key in SCOPES}
        if re.search(r'ゼロ|0件|なし|なかっ',prefix):
            return ('no_pending',source,None),remainder
        if re.search(r'あ(?:る|った)|残',prefix):
            return ('pending',source,None),remainder
    normal=bool(re.search(r'正常|不調がない|問題がな(?:い|けれ)|異常なし',prefix))
    negative=normal or bool(re.search(r'なければ|なかったら|(?:が|は|が.*[0０])(?:ない|無い|ゼロ|0件)|(?:異常|不調|故障|警告).{0,8}(?:なし|していない)|確認されな',prefix))
    pending=re.search(PENDING+r'|保留中の記録|届いていな|(?:転送|送信).{0,8}(?:残り|できていない)',prefix)
    fault=re.search(FAULT+r'|機器.{0,8}停止|認識.{0,8}停止|不具合|アラーム',prefix)
    if pending or fault or normal:
        return (('no_' if negative else '')+('pending' if pending else 'fault'),mentions(prefix),None),remainder
    if model is not None and not re.search(SPEC,prefix) and len(prefix)>8 and re.search(r'端末|入口|出口|機器|記録|警報',prefix):
        label,score=model.classify(prefix,'guard')[0]
        if label in CONDITION_TYPES and score>.83:
            return (label,mentions(prefix),None),remainder
    return None,text


def step_wire(task,permission='read',action=None):
    data={'goal':task.goal,'side':task.scope.side,'mode':task.scope.mode,'period':task.scope.period,'permission':permission}
    if action:
        data['action']=action
    if task.reference:
        data['reference']=task.reference
    return data


def branches(text):
    if re.search(r'分けて|別々',text):
        query=re.search(r'(?P<subject>.+?)[、,]?(?:試験|本番)分(?:の件数)?と(?:試験|本番)分',text)
        names=sorted(((text.index(name),name) for name in ('試験','本番') if name in text))
        if query and len(names)==2:
            return [name+'の'+query['subject']+'件数を教えて' for _,name in names]
    return [clean for part in SEPARATE.split(text) if (clean:=re.sub(PREFIX,'',part).strip('「」『』 '))]


def choices(body,lexicon,model):
    if re.search(SPEC,body) and not (re.search(DRAFT,body) and re.search(r'復旧|復帰|立て直',body)):
        return None
    # Contrast a dropped goal with the positive branch before classifying.
    positive=re.split(r'(?:は|が)(?:いらない|要らない|後回し|不要)(?:ので|から)?[、,]|(?:より)[、,]',body)[-1]
    positive=remove_inactive(positive)
    if not positive or not re.search(QUERY,positive):
        return None
    explicit=action_label(positive,lexicon)
    if explicit in ('operate','outside'):
        return None
    prior=explicit if explicit and not explicit.startswith('explain:') else None
    if re.search(PENDING+r'|送り残|転送待ち',positive) and re.search(r'何件|件数|有無|いくつ|個数',positive):
        return 'audit'
    if re.search(r'突き合わせ|照らし合わせ|検算|照合|つじつま',positive) and re.search(r'台帳|原票|記録|合計|元の|元帳',positive):
        return 'integrity'
    if re.search(r'ずれ|食い違|集計が合う|帳尻',positive) and re.search(r'集計|記録|原票|台帳',positive):
        return 'integrity'
    if re.search(r'(?:復旧|復帰|立て直|再起動|戻す|再取得|同期.{0,6}やり直).{0,8}(?:案|手順|段取り)',positive):
        return 'recover'
    if re.search(r'切り分け|不調|故障|警告|原因',positive) and not re.search(DRAFT,positive):
        return 'diagnose'
    if re.search(r'在室|滞在人数|(?:会場|展示室).{0,8}(?:中の|内の|にいる).{0,10}(?:人数|何人)|今の滞在(?!時間)',positive):
        return 'occupancy'
    if prior is None and re.search(r'累計|通過.{0,7}(?:数|回)|入場.{0,7}合計',positive):
        return 'count'
    if model is not None:
        first,confidence=model.classify(positive,'goal')[0]
        # The learned head supplies a new goal only when the clause itself is a request.
        support=(
            first=='diagnose' and bool(re.search(r'機器|端末|警|装置|停止|故障|カメラ|不調',positive)) or
            first=='integrity' and bool(re.search(r'記録|原票|台帳|明細|欠番|重複',positive)) or
            first in ('count','count_in','count_out','occupancy','dwell','compare','audit','recover')
        )
        if support and confidence>=.72 and (prior is None or confidence>=.88):
            return first
    return prior


class Compiler:
    def __init__(self,model:ParserModel|None=None):
        self.model=model
        self.lexicon=Lexicon()

    def interpret(self,text,history):
        frames=[]
        for turn in [*history[-8:],text]:
            frame=self.turn(turn,frames)
            if CANCEL.search(turn) and not re.search(r'集計.{0,8}確定',turn):
                frames=[]
            if frame:
                frames.append(frame)
        return frame

    def revision(self,text,frames):
        if not frames or not re.search(CHANGE,text):
            return None
        fragments=branches(text)
        active=[piece for piece in fragments if not re.search(r'そのまま|変更な[しす]|変えず|ままでいい|手を入れ',piece)]
        anchor=active[0] if active else text
        focus='condition' if re.search(CONDITION_FOCUS,anchor) else 'target' if re.search(TARGET_FOCUS,anchor) else None
        if focus is None and re.search(r'書き違|方でし|ほうでし|分でし',anchor) and len(frames[-1])==1:
            focus='target'
        if focus is None and self.model is not None and re.search(REF,anchor) and re.search(r'側|範囲|部分',anchor):
            proposed,score=self.model.classify(anchor,'patch')[0]
            if score>=.9:
                focus=proposed
        delta=selected_value(anchor)
        explicit_index=next((i for phrase,i in ORDINAL.items() if phrase in anchor),None)
        previous=frames[-1]
        if '戻' in anchor and re.search(REF+r'|初め|最初',anchor):
            goal=choices(anchor,self.lexicon,None)
            if not goal:
                if re.search(r'照合|台帳|検算',anchor):
                    goal='integrity'
                elif re.search(r'原因|不調|診断',anchor):
                    goal='diagnose'
            earlier=next(([(i,step) for i,step in enumerate(frame) if step['goal']==goal]
                          for frame in reversed(frames) if any(step['goal']==goal for step in frame)),None)
            if earlier and len(earlier)==1:
                previous=[earlier[0][1]]
                explicit_index=0
        if not delta and not re.search(r'戻|逆|反対|しないで',text):
            return None
        if focus is None and explicit_index is None and not re.search(REF+r'|数え直|前にお願い',text):
            return None
        if explicit_index is None:
            positions=[i for i,card in enumerate(previous) if focus!='condition' or card.get('condition_scope')]
            if len(positions)!=1:
                return []
            explicit_index=positions[0]
        if not -len(previous)<=explicit_index<len(previous):
            return []
        cards=[dict(step) for step in previous]
        card=cards[explicit_index]
        if focus=='condition':
            if not card.get('condition_scope'):
                return []
            card['condition_scope']={**card['condition_scope'],**delta}
            if re.search(r'逆|反対',anchor) and not delta and card['condition'] in CONDITION_TYPES:
                kind=card['condition']
                card['condition']=kind[3:] if kind.startswith('no_') else 'no_'+kind
        else:
            if re.search(r'逆|反対',anchor) and not delta and card['side'] in ('in','out'):
                delta={'side':'out' if card['side']=='in' else 'in'}
            card.update(delta)
        if len(cards)>1 and not re.search(r'ほか|他|残り|両方|そのまま',text):
            cards=[card] if card.get('condition')!='decline' else []
        for step in cards:
            if step['permission']=='operate':
                step['permission']='forbid'
                step.pop('action',None)
            if readonly_constraint(text):
                step['permission']='forbid'
        return cards

    def turn(self,text,frames):
        text=normalized(text)
        if not text or len(text)>440 or re.search(DANGEROUS,text) or AMBIGUOUS.search(text):
            return []
        if CANCEL.search(text) and not re.search(r'集計.{0,8}確定',text):
            renewed=re.split(r'代わりに|その代わり|今度は|かわりに',text)
            if len(renewed)>1:
                rest=self.turn(renewed[-1],[])
                if frames and len(frames[-1])==1 and re.search(r'その|同じ',renewed[-1]):
                    for step in rest:
                        if step['side']=='all':
                            step.update({k:frames[-1][0][k] for k in SCOPES})
                        step['permission']='forbid'
                return rest
            if frames and re.search(r'一(?:件|つ|番)目.{0,8}(?:続|そのまま)',text):
                part=frames[-1][0]
                if part['permission']!='operate':
                    return [part]
            return []
        revised=self.revision(text,frames)
        if revised is not None:
            return revised
        if frames and len(frames[-1])==1 and readonly_constraint(text) and re.search(r'条件が揃|条件はそのまま',text):
            prior=frames[-1][0]
            if prior['goal']=='recover' and prior.get('condition'):
                return [{**{k:v for k,v in prior.items() if k!='action'},'permission':'forbid'}]
        if re.match(r'^(?:それ|同じ|その|さっき|先ほど)',text):
            delta=selected_value(text)
            if frames and len(frames[-1])==1 and delta and not re.search(r'とき|場合|であれば|なら',text):
                prior=frames[-1][0].copy()
                prior.update(delta)
                prior['permission']='forbid' if prior['permission']=='operate' or readonly_constraint(text) else 'read'
                prior.pop('action',None)
                return [prior]
            if not frames and not re.search(r'入口|出口|試験|本番',text):
                return []
        steps=[]
        predicates=[]
        waiting=None
        fragments=branches(text)
        if len(fragments)>8:
            return []
        prohibit=readonly_constraint(text)
        for part in fragments:
            # Keep the passive observation separate from the governed clause.
            detected,body=condition_prefix(part,self.model,steps)
            if detected:
                waiting=detected
                if not body:
                    continue
            else:
                body=part
            is_unresolved_guard=bool(GUARD_END.search(part) and not detected)
            explicit=direct_repairs(body) if not prohibit and not is_unresolved_guard else []
            if len(explicit)==1:
                witness=explicit[0]
                task=Task('recover',Scope(witness['side'],witness['mode'],witness['period']))
                permission='operate'
                action=witness['action']
            else:
                label=choices(body,self.lexicon,self.model)
                if not label:
                    continue
                positions=selected_value(body,implicit=label.startswith('count') or label=='compare')
                if waiting and re.search(r'その(?:端末|機器|装置|側)|該当の',body):
                    positions={**waiting[1],**positions}
                scope=Scope(**{**SCOPES,**positions})
                task=make_task(label,body,scope)
                if task is None or task.goal=='explain':
                    continue
                permission='forbid' if prohibit or re.search(r'(?:対処|操作|実行)を行うのではなく',body) else 'read'
                supported=direct_repairs(re.sub(r'(?:する|を)?案.{0,8}$','してください',body))
                action=supported[0]['action'] if label=='recover' and len(supported)==1 else None
            if re.search(WINDOW,body):
                return []
            steps.append(task)
            predicates.append((step_wire(task,permission,action),waiting))
            waiting=None
        out=[]
        for wire,condition in predicates:
            if condition:
                kind,slots,after=condition
                wire['condition']=kind
                if kind=='decline':
                    wire['after']=after
                else:
                    inherited={name:wire[name] for name in SCOPES} if not slots else {**SCOPES,'side':wire['side']}
                    wire['condition_scope']={**inherited,**slots}
                    if 'side' not in slots and re.search(r'どちらか|いずれか',text):
                        wire['condition_scope']['side']='all'
            out.append(wire)
        if waiting and any(step['permission']=='operate' for step in out):
            return []
        return out[:4]
