"""Bind ordered requests to independent scopes before looking up their evidence."""
from dataclasses import replace
import re

from data import GUIDES, LABELS, norm
from plans import Condition, Scope, Task, validate

SIDE = {
    'in': r'入り口|入口|入館|入場(?!と退場)|入った|入ってき|入って来|来場|来た人数|来た人|来た数|入り(?!と出)|入った回数',
    'out': r'出口|退出|退館|退場|出てい[くっ]|外に出|帰った|帰ってい|出る側|出る方',
}
EXPLICIT_SIDE = {'in':r'入り口|入口|入る側', 'out':r'出口|出る側|外に出る側'}
MODE={'test':r'試験|テスト|リハーサル|練習(?!で数)|試し運転|試運転|試しの方|試しの枠',
      'live':r'本番|実運用|正式な運用'}
PERIOD={'today':r'今日|本日|きょう|当日|今回',
        'yesterday':r'きのう|昨日|前日|一日前',
        'previous':r'前回|先回|昨年|去年|前年度|前年|前の開催|一つ前の開催|以前の開催|直前の開催'}
KNOWLEDGE={
    'station.pair':r'ペアリング|QR|(?:端末|受付).{0,12}(?:申請|登録|割り当)|(?:申請|承認).{0,9}(?:端末|受付)',
    'station.vision':r'匿名|個人.{0,8}(?:見分|識別)|顔.{0,4}(?:識別|保存)|人物認識|(?:ライン|カメラ).{0,8}原理',
    'station.offline':r'オフライン|ネット.{0,12}(?:切れ|戻るまで|つながら|途切)|回線断|通信.{0,12}(?:切れ|切断|途切)|電波のない|圏外',
    'event.lifecycle':r'閉場|開場|開催(?:を)?確定|確定の手続|終了処理|開館前|閉館',
    'mode':r'(?:試験|本番|練習|テスト).{0,21}(?:区分|混ざ|足され|違い|含|分かれ)|試験モードの用途|記録の区分',
    'data.export':r'CSV|PDF|PNG|画像で|印刷|書き出|出力形式|持ち出',
    'data.restore':r'バックアップ.{0,9}(?:戻|復元|取込)|(?:JSON|差分).{0,16}(?:戻|復元|入れ直|取込)|入れ直',
    'station.setup':r'置き方|どこに置|カメラの向き|設置|画角|立てる位置',
    'analysis.range':r'期間を指定|時間を指定|時間幅|任意の期間|期間別|グラフの時刻',
    'analysis.forecast':r'予測|推定する|先の混み|推計|先の混雑|見通し',
    'analysis.compare':r'年度で比べ|年度比較|年度別に比較|前年度の実績|開催日比較',
    'analysis.summary':r'推移|来場者分析|混み具合|どの時間帯が混',
    'station.health':r'最終通信|最終受信|未同期(?:件数|数).{0,8}(?:どこ|載)|端末の状態.{0,7}(?:画面|どこ)',
    'event.create':r'(?:新規|新しい|別の).{0,10}(?:行事|催し|開催|イベント)|(?:イベント|開催日|文化祭).{0,8}(?:新規|作成|登録)',
    'event.schedule':r'予定時刻|開始予定|終了予定|予定の日付|スケジュール',
    'records.edit':r'修正理由|変更履歴|手動追加|(?:追加|修正)(?:した|する).{0,9}(?:記録|理由)',
    'records':r'(?:通過|記録).{0,5}一覧|絞り込|一覧.{0,9}(?:入場|退場|入った)',
    'access':r'管理者|副管理者|自分の権限|承認状況|閲覧権限|操作権限',
    'sync':r'同期.{0,9}(?:仕組|意味|順|定義|流れ)|(?:送る|送信).{0,9}(?:順序|仕組)',
}
PENDING=r'未同期|未送信|送信(?:待ち|残り)|同期未完|(?:送|転送)(?:れて|れず|って)へん|(?:送|転送)れていな|送っていな|同期されてな|同期が残|(?:データ|記録|ログ).{0,8}届いてな'
FAULT=r'故障|障害|不調|異常|警告|(?:トラブル)|カメラ不良'
INTEGRITY=r'整合性|重複|二重|重なって|欠損|欠け|計測漏れ|抜け|矛盾|帳尻|不整合|検算|照合|台帳.{0,8}(?:点検|監査)'
RECOVER=r'復旧|復帰|復活|立て直|立ち直|回復させ|戻し方|立ち上げ直|再起動|再始動|動かす方法|直し方'
DENIAL=r'要らな|いらな|不要|やらなくて|しなくて|やらん|せん|しないで|せず|触らず|手をつけず|触らん|止めず|止めなく|動かさず'
CANCEL=r'取消|取り消|とりけし|キャンセル|撤回|白紙|もう(?:いい|ええ)|やめて|やめと|何もいら|要望は何も'
WRITE=r'(?:上書き|全削除|消しと|増やして|付けて|変更して|変えと|切り替えて|始めなく|操作して|配って|送信して|閉場して|開場して)'
UNSUPPORTED=r'個人名|(?:名前付き|同定|特定).{0,15}(?:来場|顔|一人)|(?:来場|映像|写真).{0,18}(?:一人ずつ同定|名前付き|個人を特定)|上書き|全部(?:消|削)|Excel.{0,8}編集|先週|月間|午前|午後|時間別'
GUIDE=r'使い方|分かる仕組|仕組み|とは|(?:どこ|どの(?:画面|ページ|メニュー))|(?:どう(?:する|すれば|やって|なる|なって))|方法|(?:できる|出来る).{0,3}(?:条件|のか|？|\?)|できない[？?]|様子はどうなる|意味|案内|区別|説明|(?:知りたい|教えて).{0,4}仕様|必要[？?]|必要なの|触れ?たら|か知りたい'
COMPARE=r'比較|比べ|見比べ|(?:との差|との差分)|(?:前回|前年度|前年|昨年)比|だとどれ|どの程度多|どのくらい多|何人違|増減|昨年度から'
DWELL=r'平均.{0,11}(?:時間|何分|分|どれだけ|どのくらい|滞在)|(?:時間|何分|かかった|中にいた|使う長さ|長くいた|どれくらい中にいた).{0,12}平均|平均滞在|滞在の平均|平均でどれだけいた'
OCC=r'在室|在館者数|滞在人数|会場内人数|(?:いま|今|まだ|現時点|室内|場内|中に).{0,15}(?:人数|何人|何名)|残(?:って|っと|った).{0,12}(?:人数|何人|何名)|(?:人数|何名|何人).{0,10}(?:残って|残っと)'
COUNT=r'回数|件数|人数|人の数|何回|何人|何名|(?:通過|通行|出入り).{0,7}(?:数|合計|実績|累計|延べ|集計)|累計|延べ|のべ|(?:入場|退場|来場|退出)の?(?:数|合計|実績)|(?:通過|通った|入場|退場|退出|入退場).{0,9}(?:教えて|数えて|計算|確認|それぞれ|別々)|(?:数え|集計して)'
STATION=r'端末|機械|受付機|機器|カメラ|装置|計測器|タブレット|本体|窓口'
CONFIRM=r'調べ|点検|確認|診断|診て|動作|動き|正常|稼働|調子|故障|通信|計測が|オンライン|応答|稼働状態|使える'
QUESTION=r'いくつ|どれほど|何件|何個|何本|何回|何人|何名|件数|回数|人数|数(?:を|は|も|で)|合計|数えて|数字|累計|延べ'
FRAGMENT=re.compile(r'[。！？!?、，,；;]|(?:た|て|し)(?=(?:あとで|後で|うえで|上で|その後|から))|(?:(?<=回数)|(?<=人数)|(?<=合計)|(?<=件数)|(?<=点検)|(?<=診断)|(?<=累計)|(?<=復帰案)|(?<=復旧案)|(?<=平均))と(?=(?:[、，,]|試験|本番|入口|出口|今|今日|昨日|戻し方|滞在|復旧))')
DISCOURSE=r'^(?:(?:それでも|それから|そのうえで|そのあと|その後|ついでに|続いて|続けて|加えて|あわせて|合わせて|あとで|後で|あと|また|次いで|今度は|次に|最後に|まずは|まず|その次に|それと|さらに|から|うえで|上で)[のはを、も：:]*)'
BRANCH=re.compile(r'(?:場合(?:に限り|に限って|だけ)?|とき(?:だけ|に限り|に限って)|時(?:だけ|に限り|に限って)|なければ|でなければ|であれば|があれば|あれば|なら(?:ば|、)?|たら|限り|ていれば)')
DEPENDENT=r'下回|落ち込|(?:少な|減(?:って|少)|マイナス).{0,14}(?:たら|なら|場合|とき|いれば)|差がマイナス'
REVISION=r'訂正|やり直|替えて|変えて|変更|直して|にして|に絞|絞って|の方(?:で|に|だけ)|(?:側|機械|端末|対象|区分|日付)(?:だけ|は|を)|同条件|同じ|その条件|(?:さっき|前の|例の|その(?:数字|件数|端末|機器|機械|もの|方)|それ(?:も|を|は))|もう(?:一度|一回)|再(?:確認|計算|表示)|^(?:いや[、,]?).*'
ORDINAL=r'(?:([1-5])(?:番目|つ目|件目)|(最後|最初))(?:の|だけ|を|は)'
TOPIC_REFERENCE={
    'compare':r'比較の方|前回比(?:の方|を)|年度比較(?:の方|を)',
    'count':r'(?:回数|累計|来場実績)の方|退場のほうに|入場のほうに',
    'diagnose':r'(?:機械|端末|装置)の調査|診断の方|(?:機械|端末)の状態の方',
    'audit':r'未同期の方|同期件数の方|送信(?:待ち|残り)の方',
    'integrity':r'台帳の方|整合性の方',
    'dwell':r'平均の方|滞在時間の方',
    'occupancy':r'滞在人数の方|在室の方',
}


def hits(patterns, text):
    return [name for name,pattern in patterns.items() if re.search(pattern,text)]


def scope_values(text, *, implicit=False):
    side_hits=hits(EXPLICIT_SIDE,text)
    if not side_hits and implicit:
        side_hits=hits(SIDE,text)
    if re.search(r'入退場|出入り(?:の|を|は|両方)|(?:入場|入口|入り)と(?:退場|出口|出)|(?:両端末|両方向|両側|全体)',text):
        side_hits=['in','out']
    modes=hits(MODE,text)
    days=hits(PERIOD,text)
    return dict(side=side_hits[0] if len(side_hits)==1 else 'all',
                mode=modes[0] if len(modes)==1 else 'current',
                period=days[0] if len(days)==1 else 'current')


def merge_scope(base, text, *, implicit=False, positive=None):
    values=scope_values(text,implicit=implicit)
    if positive is not None:
        focused=scope_values(positive,implicit=implicit)
        values={key:(focused[key] if focused[key] not in ('all','current') else val) for key,val in values.items()}
    changes={}
    if hits(EXPLICIT_SIDE,text) or (implicit and hits(SIDE,text)) or re.search(r'両(?:方|方の|端末)|両方向|全体',text):
        changes['side']=values['side']
    if values['mode']!='current':
        changes['mode']=values['mode']
    if values['period']!='current':
        changes['period']=values['period']
    return replace(base,**changes)


def strip_discourse(text):
    return re.sub(DISCOURSE,'',text)


def split(text):
    text=norm(text)
    return [strip_discourse(part) for part in FRAGMENT.split(text) if strip_discourse(part)]


def marked_action(text):
    if re.search(r'おまかせ|はそっちで選|どれでも',text):
        return 'outside'
    if re.search(UNSUPPORTED,text) and not (
        re.search(r'午前|午後|時間別',text) and hits(KNOWLEDGE,text) and re.search(GUIDE,text)
    ):
        return 'outside'
    # A change request for an unsupported application operation is not a question about how to do it.
    if re.search(WRITE,text) and not (
        re.search(RECOVER,text) or re.search(GUIDE,text) or re.search(r'予定時刻|いつ|どの|何を',text)
    ):
        return 'outside'
    guide=hits(KNOWLEDGE,text)
    if guide and (re.search(GUIDE,text) or re.search(r'か(?:教えて|知りたい)|(?:(?:機能|画角|ライン)(?:の)?案内)|どうなる|どうや|足され|待つの',text)):
        if 'data.restore' in guide:
            return 'explain:data.restore'
        if 'mode' in guide and not re.search(r'目的|設置|どこに置',text):
            return 'explain:mode'
        if 'station.setup' in guide:
            return 'explain:station.setup'
        if 'station.vision' in guide and re.search(r'どうやって|原理|個人|記録する',text):
            return 'explain:station.vision'
        if 'station.health' in guide:
            return 'explain:station.health'
        if 'records.edit' in guide:
            return 'explain:records.edit'
        if len(guide)==1:
            return 'explain:'+guide[0]
    days=hits(PERIOD,text)
    if re.search(COMPARE,text) or (days and re.search(r'少な|多い|多かっ|増え|減っ|の差',text)):
        return 'compare'
    if re.search(DWELL,text):
        return 'dwell'
    if re.search(RECOVER,text):
        draft=re.search(r'(?:手順|案|段取|段取り|方法|方策|提案|流れ|計画|考え|どう|できる)|'+DENIAL,text)
        if draft:
            return 'recover'
        if re.search(r'して|してくれ|実行|させて|直して|戻して|立て直して|再起動|処理して',text):
            return 'operate'
    if re.search(PENDING,text) and not (guide and re.search(GUIDE,text) and not re.search(QUESTION,text)):
        return 'audit'
    if re.search(INTEGRITY,text):
        return 'integrity'
    if (re.search(FAULT,text) or ((re.search(STATION,text) or hits(EXPLICIT_SIDE,text)) and re.search(CONFIRM,text))) and not re.search(DENIAL,text):
        return 'diagnose'
    if re.search(OCC,text) and (not re.search(SIDE['in']+'|'+SIDE['out'],text) or not re.search(r'入退|延べ|累計',text)):
        return 'occupancy'
    if re.search(COUNT,text) or (hits(SIDE,text) and re.search(QUESTION,text)):
        values=scope_values(text,implicit=True)
        return {'in':'count_in','out':'count_out','all':'count'}[values['side']]
    return None


def evidence_atomic(text):
    return re.sub(r'^(?:お願い|すみません|確認ですが|できれば|もし)+[、，:：]*','',text)


class Lexicon:
    def __init__(self, meanings=None, threshold=.49, use_anchors=True):
        self.meanings=meanings
        self.threshold=threshold
        self.use_anchors=use_anchors
        self.scores={}

    def prime(self, texts):
        if self.meanings is None:
            return
        names=sorted({evidence_atomic(text) for text in texts if text and evidence_atomic(text) not in self.scores})
        self.scores.update(zip(names,self.meanings.probabilities(names),strict=True))

    def label(self,text):
        if not text:
            return None
        anchor=marked_action(text) if self.use_anchors else None
        if anchor is not None:
            return anchor
        if self.meanings is None:
            return None
        candidate=evidence_atomic(text)
        self.prime([candidate])
        values=self.scores[candidate]
        best=int(values.argmax())
        if values[best]<self.threshold:
            return None
        label=LABELS[best]
        if label=='operate' and not re.search(RECOVER,text):
            return None
        if label in ('compare','diagnose') and not (
            hits(PERIOD,text) or re.search(STATION+'|'+FAULT+'|原因|不良|確認|比|差',text)
        ):
            return None
        return label


def condition_prefix(text,tasks,scope):
    # Only the condition phrase supplies the predicate's scope.
    position=BRANCH.search(text)
    if position is None:
        return None,text
    prefix=text[:position.start()]
    remainder=text[position.end():].lstrip('、はをに')
    if re.search(DEPENDENT,text[:position.end()]) and tasks and any(step.goal=='compare' for step in tasks):
        after=max(i for i,step in enumerate(tasks) if step.goal=='compare')
        return Condition('decline',after=after),remainder
    negative=('なければ' in position.group() and not re.search(r'ゼロ|0件?|送れて|同期',prefix[-8:])) or bool(
        re.search(r'ゼロ$|0件?$',prefix) and 'でなければ' not in position.group())
    values=merge_scope(scope,prefix)
    if re.search(PENDING+'|送れ|アップロード|転送|サーバー',prefix):
        return Condition('no_pending' if negative else 'pending',values),remainder
    if re.search(FAULT,prefix):
        return Condition('no_fault' if negative else 'fault',values),remainder
    return None,text


def make_task(label,text,scope,condition=None):
    if label in (None,'outside'):
        return None
    if label.startswith('explain:'):
        return Task('explain',topic=label.split(':',1)[1],condition=condition)
    if label.startswith('count'):
        goal='count'
        if scope.side=='all' and not hits(EXPLICIT_SIDE,text) and not re.search(r'両|全体|入退場|出入り',text):
            inferred={'count_in':'in','count_out':'out','count':'all'}[label]
            scope=replace(scope,side=inferred)
    else:
        goal='recover' if label=='operate' else label
    if goal in ('occupancy','dwell'):
        scope=replace(scope,side='all')
    reference=''
    if goal=='compare':
        actual=hits(PERIOD,text)
        scope=merge_scope(scope,text,implicit=True)
        reference='previous'
        if 'yesterday' in actual and 'previous' not in actual:
            reference='yesterday'
            scope=replace(scope,period='today')
        elif 'previous' in actual:
            scope=replace(scope,period='today' if 'today' in actual else
                          'yesterday' if 'yesterday' in actual else 'current')
        elif scope.period=='previous':
            scope=replace(scope,period='current')
    return Task(goal,scope,condition,reference,asks_operation=label=='operate' and not re.search(DENIAL,text))


def only_scope(text):
    cleaned=text
    for pattern in (*EXPLICIT_SIDE.values(),*MODE.values(),*PERIOD.values()):
        cleaned=re.sub(pattern,'',cleaned)
    cleaned=re.sub(r'端末|機器|モード|運用|区分|日付|数字|側|ほう|方|の|だけ|分|で|は|を|と|、|・|$', '',cleaned)
    return not cleaned


def remove_rejected(text):
    match=re.search(r'ではなく|じゃなく(?:て)?|やなく(?:て)?|ではなしに|じゃなしに',text)
    if match is None:
        return text
    return text[match.end():]


class Interpreter:
    def __init__(self, lexicon):
        self.lexicon=lexicon

    def prepare(self,rows):
        fragments=[]
        for row in rows:
            for utterance in (*row['history'],row['text']):
                for text in split(utterance):
                    fragments.extend((text,remove_rejected(text)))
                    edge=BRANCH.search(text)
                    if edge:
                        fragments.append(text[edge.end():].lstrip('はをに'))
        self.lexicon.prime(fragments)

    def read(self,row):
        history=[]
        for phrase in (*row['history'][-4:],row['text']):
            if len(norm(phrase))>320:
                history=[]
                continue
            result,reset=self.turn(norm(phrase),history)
            if reset:
                history=[]
            if result:
                # Provenance is chronological. Earlier scopes cannot grant an operation.
                history.append(result)
        return result if 'result' in locals() and len(norm(row['text']))<=320 else ()

    def revise(self,text,history):
        if not history or not re.search(REVISION+'|ほうに直|ほうで|同じ機器',text):
            return None
        if re.search(r'適当|どっちか|なんでも|おまかせ',text):
            return ()
        newest=history[-1]
        index=re.search(ORDINAL,text)
        related=[key for key,cue in TOPIC_REFERENCE.items() if re.search(cue,text)]
        target = None
        if index:
            ordered=int(index.group(1))-1 if index.group(1) else (-1 if index.group(2)=='最後' else 0)
            if -len(newest)<=ordered<len(newest):
                target=newest[ordered]
            else:
                return ()
        elif len(related)==1:
            target=next((task for turn in reversed(history) for task in reversed(turn) if task.goal==related[0]),None)
            if target is None:
                return ()
        elif len(newest)==1:
            target=newest[0]
        if target is None:
            explicit=hits(EXPLICIT_SIDE,text)
            chosen=[task for task in newest if len(explicit)==1 and task.scope.side==explicit[0]]
            if len(chosen)==1:
                target=chosen[0]
            else:
                # Explicit new requests do not depend on an ambiguous antecedent.
                if marked_action(text) not in (None,'outside') and not re.search(r'前の|さっき|もう一度|同じ|同条件',text):
                    return None
                return ()
        explicit_label=marked_action(remove_rejected(text))
        if explicit_label and explicit_label!='outside':
            # An independently meaningful new request carries no old scope.
            inherits=bool(related or index or re.search(r'同じ|同条件|やり直|に変更|に訂正|直して|替えて|(?:その|さっきの|前の|例の)(?:数字|件数|台帳|端末|条件)|それも',text))
            if not inherits:
                return None
            label=explicit_label
        else:
            if target.goal=='explain':
                return (target,)
            label=target.goal
        positive=remove_rejected(text)
        scope=merge_scope(target.scope,positive,implicit=label.startswith('count') or label=='compare')
        if re.search(r'帰った|退場|退出',positive) and target.goal=='count':
            scope=replace(scope,side='out')
        if re.search(r'入場|来場|来た',positive) and target.goal=='count':
            scope=replace(scope,side='in')
        condition=target.condition if not (target.condition and target.condition.after is not None) else None
        step=make_task(label,positive,scope,condition)
        if step is None:
            return ()
        if step.goal==target.goal=='compare' and not hits(PERIOD,positive):
            step=replace(step,reference=target.reference,scope=replace(step.scope,period=target.scope.period))
        return (step,)

    def turn(self,text,history):
        if not text:
            return (),False
        reset=bool(re.search(CANCEL,text) or re.search(r'(?:それ|前の(?:指示|依頼)?).{0,5}(?:要らない|いらない|不要)',text))
        if not reset and history:
            edited=self.revise(text,history)
            if edited is not None:
                return edited,False
        fragments=split(text)
        if len(fragments)>18:
            return (),reset
        result=[]
        pending=None
        carried=Scope()
        previous_was_guard=False
        global_no_write=False
        for raw in fragments:
            first_priority=raw.startswith('先に')
            if first_priority:
                raw=raw.removeprefix('先に')
            if (re.search(CANCEL,raw) or re.search(DENIAL,raw)) and (
                not re.search(r'案|手順|段取|方法|どう|説明|知りたい',raw) or re.search(r'は不要|は要らな|はしなくて',raw)
            ):
                if re.search(r'操作|実行|触|更新|止め|動か|設定|再起動',raw):
                    global_no_write=True
                if not re.search(r'ないか(?:を|確認|調べ|見)|故障|不良|重複|欠損',raw):
                    continue
            if re.search(r'^(?:かわりに|代わりに|じゃあ|それなら)',raw):
                raw=re.sub(r'^(?:かわりに|代わりに|じゃあ|それなら)[はにを]*','',raw)
            condition,work=condition_prefix(raw,result,Scope())
            if condition:
                pending=condition
                previous_was_guard=True
                if not work:
                    continue
            elif BRANCH.search(raw) and not re.search(GUIDE,raw) and not re.search(QUESTION,raw):
                # Do not convert an unbound condition into an unconditional request.
                pending=None
                previous_was_guard=True
                continue
            positive=remove_rejected(work)
            if only_scope(positive):
                carried=merge_scope(carried,positive)
                continue
            label=self.lexicon.label(positive)
            if label in (None,'outside'):
                if hits(EXPLICIT_SIDE,positive) or hits(MODE,positive) or hits(PERIOD,positive):
                    # In a clause without an action retain only its explicit scope.
                    carried=merge_scope(carried,positive)
                continue
            scope=merge_scope(carried,positive,implicit=label.startswith('count') or label=='compare')
            if previous_was_guard and pending is None:
                previous_was_guard=False
                continue
            if pending and pending.after is None:
                if re.search(r'その端末|同じ端末|同じ機器',positive):
                    scope=replace(scope,side=pending.scope.side,mode=pending.scope.mode,period=pending.scope.period)
            if global_no_write and label=='operate':
                continue
            step=make_task(label,positive,scope,pending)
            if step is None:
                continue
            modes=hits(MODE,positive)
            periods=hits(PERIOD,positive)
            if len(modes)==2 and re.search(r'それぞれ|別々',positive) and step.goal not in ('compare','explain'):
                modes.sort(key=lambda mode:re.search(MODE[mode],positive).start())
                result.extend(replace(step,scope=replace(step.scope,mode=mode)) for mode in modes)
            elif len(periods)==2 and re.search(r'それぞれ|別々',positive) and step.goal not in ('compare','explain'):
                periods.sort(key=lambda period:re.search(PERIOD[period],positive).start())
                result.extend(replace(step,scope=replace(step.scope,period=period)) for period in periods)
            elif first_priority and result and pending is None and not any(task.condition for task in result):
                result.insert(0,step)
            else:
                result.append(step)
            previous_was_guard=False
            pending=None
            carried=Scope()
        if len(result)>5:
            return (),reset
        return validate(list(dict.fromkeys(result))) if not any(task.condition and task.condition.after is not None for task in result) else validate(result),reset
