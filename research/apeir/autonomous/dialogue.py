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
DAY={**PERIOD,'yesterday':PERIOD['yesterday'].replace('きのう',r'(?<!っ)きのう'),
     'previous':PERIOD['previous']+r'|前の催し|前の行事|ひとつ前の開催'}
SCOPE_REPLACEMENT=re.compile(
    r'ではなく|でなく|じゃなく(?:て)?|から[\s、,]*(?=(?:'+
    '|'.join((*ROLES.values(),*MODE.values(),*DAY.values()))+r'))'
)
GUARD_END=re.compile(
    r'(?:場合(?!分け)|とき|(?<![当現同臨一常平随毎各日数])時(?![間刻点代々数台限計期差]))'
    r'(?:に?(?:限って|限り|限る|だけ))?|(?:を|が)(?:条件|前提)(?:にして|として|に|で)|'
    r'(?:で)?なければ|(?:で)?あれば|(?:でき|出来)れば|あったら|なかったら|ていれば|たら|なら(?:ば)?'
)
QUERY=r'教え|知りた|出し(?:て|$)|見せ|見たい|見て|何(?:人|名|回|件|分)|いくつ|確認|調べ|点検|切り分け|検算|照らし合わせ|突き合わせ|照合|確かめ|比較|比べ|示して|報告|表示|集計|算出|計算|しといて|してほしい|してくれ|お願い|考えて|作って|作りたい|用意して|知らせ|提案して|挙げて|(?:回数|人数|合計|累計|総数|状態)(?:を|も)?$'
WINDOW=r'午前|午後|昼間|夕方|先週|月間|時間帯別|[0-9]+時(?:[0-9]+分)?(?:から|まで|以降|以前|[〜~-])'
FORBID=r'(?:設定|台帳|端末|機器|操作|実行|適用|記録).{0,14}(?:いじらず|しません|拒否|却下|手を入れな|変更は不要|変更せん|加えず|禁止|書き換えない|行わない)'
CHANGE=r'変更|訂正|直し|差し替|入れ替|(?:に|へ)変え|にして|に替え|後に戻|確認に戻|戻って|数え直|逆|反対|方だけ|だけ|じゃなく|でなく|ではなく|やっぱり|そのまま'
CONDITION_FOCUS=r'条件|前提|判定|(?:異常|未同期)の確認先|確認(?:元|先|する側|するのは|する日付|する端末)|調べるのは|もし(?:の|を)|トリガー'
TARGET_FOCUS=r'作業|表示|処理|実行|読む|出す|答え|対象|処理する|原因を調べる|記録を見る|調査先|点検先|集計先'
REF=r'それ|その|さっき|先ほど|前の|同じ|ほか|残り|片方'
CANCEL=re.compile(r'取り消|取りやめ|キャンセル|撤回|白紙|やっぱり(?:不要|いい)|頼んだ.*やめ|(?:操作|依頼)は中止|(?:適用|操作|再起動).{0,12}(?:却下|拒否)')
SPEC=r'仕組み|仕様|どう扱|何のため|一般に|ルール|手順の意味|原理|画面の(?:場所|どこ)'
PREFIX=r'^(?:まず|先に|そのあと|その後|ついでに|続いて|そして|次に|それから|加えて|それとは別に|それと|そのうえで|さらに|あわせて|あと|今度は|最後に)[、, ]*'
SEPARATE=re.compile(
    r'[。！!？?；;]+|[、,](?=(?:その後|そのあと|続いて|さらに|次に|あわせて|それと|加えて|それから|もう一つ))|'
    r'(?:してから|した後[、,]?|したあと[、,]?|(?<!条件に)(?<!前提に)して[、,]|し[、,](?=済んだら)|済んだら)'
    r'(?=(?:今日|本番|試験|昨日|出口|入口|前回|両端末|今|済んだら))|'
    r'(?:(?<=確かめて)|(?<=確認して)|(?<=照合して)|(?<=調べて)|(?<=数えて)|(?<=見て))[、,]'
    r'(?=(?:その(?:結果|値|件数)|結果が|この(?:値|件数)|残って|残らな|ゼロ|0件))|'
    r'(?:(?<=比べ)|(?<=比べて)|(?<=比較し)|(?<=比較して))[、,]'
    r'(?=(?:その|この|両日の)?(?:差|結果)|(?:前回|昨日|前日)(?:より|を)|減|下回|少な|落ち込|下が)'
)
ORDINAL={'一つ目':0,'1つ目':0,'一件目':0,'1件目':0,'一番目':0,'1番目':0,'最初':0,'先頭':0,'前半':0,
         '二つ目':1,'2つ目':1,'二件目':1,'2件目':1,'二番目':1,'2番目':1,
         '三つ目':2,'3つ目':2,'三件目':2,'3件目':2,'三番目':2,'3番目':2,
         '四つ目':3,'4つ目':3,'四件目':3,'4件目':3,'四番目':3,'4番目':3,'最後':-1,'後半':-1}
CONDITION_TYPES={'pending','no_pending','fault','no_fault'}
GUARD_PENDING=re.compile(
    r'(?:送信|転送|送付)(?:されていな|されな|できていな)|(?:送|転送)(?:られて|れて|って)いな|'
    r'(?:回線|サーバー|クラウド)(?:に|へ).{0,6}(?:流して|送って|上げて)いな|'
    r'保留中の記録|保留件数|残件|届いていな|(?:転送|送信).{0,8}(?:残り|できていない)|'+PENDING
)
GUARD_FAULT=re.compile(FAULT+r'|不具合|アラーム|(?:機器|認識|カメラ|映像).{0,7}(?:停止|止ま|動か|動いていな)|(?:状態|調子)が悪')
GUARD_HEALTHY=re.compile(r'正常|異常なし|不調がない|問題がな(?:い|けれ)')
GUARD_NOT_HEALTHY=re.compile(r'正常(?:に(?:は)?(?:戻って|動いて|稼働して|なって)いな|で(?:は)?な|じゃな|化(?:して|できて)いな)')
FAULT_INACTIVE=re.compile(r'(?:故障|停止|不調)(?:は|が)?(?:してい|しておら|では|じゃ)な|止まって(?:い|おら)な')
GUARD_UNAVAILABLE=re.compile(r'(?:確認|検出|観測)(?:が)?(?:でき|出来)な|読み取れな|か(?:どうか|否か)')
GUARD_ABSENT=re.compile(
    r'なければ|なかったら|(?:が|は)(?:ない|無い|なく|なし|ゼロ|0件)|(?:未同期|未送信|異常|不調|故障|警告).{0,8}なし|'
    r'(?:(?:確認|検出|観測|報告)され(?:てい|ておら)?|発生し|見つから|残(?:ら|ってい|りは)|出てい|では|じゃ)(?:ない|なけ|なか|ません)|'
    r'(?:(?:一|1)件も)(?:な|無)|(?:ゼロ|(?<!\d)0件)(?:だった|であ|の|とき|なら|場合)'
)
GUARD_NUMBER=re.compile(r'(?<![\d.])([0-9]+|[〇零一二三四五六七八九十百千万]+)\s*(?:件|個)(?!目)(以上|以下|未満|超|より|ちょうど|ぴったり)?')
DECLINE=re.compile(r'減(?:った|って|少|り)|下回|マイナス|低い|少な|落ち込|下が')
REVERSED_DECLINE=re.compile(r'減(?:ら|ってい|少(?:し|してい))な|下回らな|マイナス(?:で)?な|少なくな[いけ]|下が(?:ら|ってい)な')
QUANTIFIED_CHANGE=re.compile(r'(?:[0-9]+|[〇零一二三四五六七八九十百千万]+)(?:人|名|回|件|%|パーセント|割|倍)')
EARLIER_AUDIT=re.compile(r'(?:結果|その値|この件数|それ)が|^(?:まだ)?(?:残(?:って|らな)|ゼロ|0件)')
OPERATION_VETO=(r'(?:再起動|再取得|再送|操作|実行)(?:すること)?(?:は|を)(?:認め(?:ない|ません)|許可し(?:ない|ません)|許さ(?:ない|れません)|不承認)|'
                r'(?:復旧|対処|操作|再起動|再取得|再送)(?:の)?指示(?:は|を)出さ(?:ない|ず|なく)|'
                r'(?:端末|機器|装置|カメラ)(?:を|は)(?:動かす|操作する|再起動する)必要(?:は|が)(?:ない|ありません|なし)|'
                r'(?:書き換え|上書き|編集|操作|再起動|再送)(?:は|も)(?:不要|いりません|要りません|必要(?:は|が)?(?:ない|ありません))')
NEGATED_READ=re.compile(r'(?:集計|照合|点検|確認|表示|診断|報告|数え)(?:を)?(?:して|て)?(?:ほしい|欲しい|もらいたい)?(?:わけでは|のでは)(?:ない|ありません)$')
OPERATOR_ORIGIN=re.compile(r'(?:今|現在|今日|本日)の(?:管理|受付)?(?:端末|機器|装置|iPad|タブレット)から')
OTHER_DEVICE_VETO=re.compile(r'(?:他|ほか|それ以外)の?(?:端末|機器|装置|カメラ)(?:は|には|を)(?:触らないで|操作しないで|手を加えないで)(?:ください)?')
CAMERA_RETRY=r'(?:カメラ|映像)(?:の?(?:取得|取り込み))?(?:を)?(?:やり直|取り直|取得し直)(?:す|し)?'
RECOVERY_ACTION=r'再起動|再初期化|再取得|再送|(?:通信|同期).{0,6}(?:やり直|再試行)|'+CAMERA_RETRY
RESTORE_FUNCTION=r'(?:カメラ|映像|端末|機器|認識).{0,12}(?:使えるように|動くように|映るように)'
RECOVERY_DRAFT=re.compile(r'(?:復旧|復帰|立て直|戻す|'+RECOVERY_ACTION+'|'+RESTORE_FUNCTION+r').{0,10}(?:案|手順|段取り|計画|提案)')
RECOVERY_PREPARATION=re.compile(r'(再起動|再取得|再初期化|再送)(?:に向けて|に備え(?:て|る)|の準備|の前に).{0,18}(?:手順|計画|段取り)')
HYPOTHETICAL_REPAIR=re.compile(r'(?:'+RECOVERY_ACTION+r')(?:す|する|を行う)?$')
DRAFT_CONTEXT=re.compile(r'(?:場合|とき|時)の(?=(?:対処|復旧)?(?:案|計画|手順|段取り))')
DRAFT_SUFFIX=re.compile(r'(?:する|を)?(?:(?:場合|とき|時)の)?(?:対処|復旧)?(?:案|手順|段取り|計画).{0,14}$')
ORDERED_METRIC=re.compile(r'(?:差|件数|人数|回数|平均滞在(?:時間)?|累計|状況)を先に$')
SHARED_READ=re.compile(r'(?:両方|各項目|それぞれ)(?:を|について)(?:別々に|個別に|それぞれ)?(調べて|確認して|表示して|報告して)(?:ください)?')
PRESERVE=re.compile(r'そのまま|ままで|まま$|変更な[しす]|変えず|変えない|維持|手を入れ')
DROP=re.compile(r'要りません|いりません|要らな|いらな|不要|やめます|中止|取り消|取りやめ|キャンセル')
PATCH_SPLIT=re.compile(r'(?<=まま)[、,]|(?<=ままで)[、,]|(?<=変えて)[、,]|(?<=直して)[、,]|(?<=変更して)[、,]')
SCOPE_DROP=re.compile(r'(?:今日|本日|昨日|試験|本番|入口|出口)はやめて[、,]?')
SAME_CONDITION=re.compile(r'(?:同じ|その|以前の|元の|前と同じ|さっきの|先ほどの)条件')
EARLIER=re.compile(r'前々|その前|一つ前の(?:依頼|会話)|先に頼んだ|先ほどより前')
REFERENTIAL_START=re.compile(r'^(?:それ|同じ|その(?:条件|端末|機器|側|方|まま|件|依頼|操作|数字)|さっき|先ほど)')
GOAL_CHANGE=re.compile(r'ではなく|でなく|じゃなく(?:て)?')
AMBIGUOUS_SCOPE=re.compile(r'(?:入口|出口|試験|本番|今日|昨日)(?:の?(?:側|分))?\s*(?:か|または|もしくは)\s*(?:入口|出口|試験|本番|今日|昨日)')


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
    corrected=SCOPE_REPLACEMENT.split(text)[-1]
    return mentions(corrected,implicit)


def readonly_constraint(text):
    return bool(re.search(VETO+'|'+FORBID+'|'+OPERATION_VETO,text) or NO_WRITES.search(text))


def pending_polarity(text,negative):
    for value,limit in GUARD_NUMBER.findall(text):
        if value in ('0','〇','零') and not limit:
            negative=True
        elif value in ('1','一') and limit=='以上':
            continue
        elif value not in ('1','一') or limit or not re.search(r'(?:一|1)(?:件|個)(?:も|でも)',text):
            return None
    return 'no_pending' if negative else 'pending'


def condition_kind(text):
    """Identify the available observation and its polarity within a guard clause."""
    pending=bool(GUARD_PENDING.search(text))
    unhealthy=bool(GUARD_NOT_HEALTHY.search(text))
    healthy=bool(GUARD_HEALTHY.search(text) or FAULT_INACTIVE.search(text)) and not unhealthy
    fault=bool(GUARD_FAULT.search(text)) or healthy or unhealthy
    if pending==fault or GUARD_UNAVAILABLE.search(text):
        return None
    # For example, a record that has not arrived is itself evidence of pending work.
    # Look for negation of that evidence after consuming its descriptive label.
    predicate=(GUARD_PENDING if pending else GUARD_FAULT).sub('',text)
    negative=healthy or (not unhealthy and bool(GUARD_ABSENT.search(predicate)))
    return pending_polarity(text,negative) if pending else ('no_fault' if negative else 'fault')


def task_guard_marker(text):
    for marker in GUARD_END.finditer(text):
        # An action described in a requested draft does not condition its execution.
        if not (DRAFT_CONTEXT.match(text,marker.start()) and HYPOTHETICAL_REPAIR.search(text[:marker.start()])):
            return marker
    return None


def has_task_guard(text):
    """Indicate that fallback must preserve a task's stated condition."""
    text=normalized(text)
    for part in branches(text):
        marker=task_guard_marker(part)
        if marker is None:
            continue
        prefix,body=part[:marker.end()],part[marker.end():].strip('、, ')
        if condition_kind(prefix) or DECLINE.search(prefix) or EARLIER_AUDIT.search(prefix):
            return True
        if re.search(QUERY,body) or operation_requests(body):
            return True
        if not body and (re.search(QUERY,text) or operation_requests(text)):
            return True
    return False


def guard_source(text,earlier,goal):
    """Resolve explicit ordinals among earlier observations of the indicated type."""
    candidates=[(i,task) for i,task in enumerate(earlier) if task.goal==goal]
    selection=ordinal(text)
    if selection is not None:
        if re.search(r'(?:最初|最後|前半|後半|番目|つ目|件目)の(?:比較|未同期確認|件数照会)',text):
            return candidates[selection] if -len(candidates)<=selection<len(candidates) else None
        return (selection%len(earlier),earlier[selection]) if -len(earlier)<=selection<len(earlier) and earlier[selection].goal==goal else None
    return candidates[-1] if candidates else None


def conflicting_scope(text):
    return any(sum(bool(re.search(pattern,text)) for pattern in field.values())>1 for field in (MODE,DAY))


def operation_requests(text):
    retry=r'(?:記録|通過データ|台帳)(?:の)?(?:送信|転送|アップロード)を(?:やり直|再実行)'
    return direct_repairs(re.sub(retry,'記録を再送',text))


def operation_body(body,text,prohibit):
    body=OPERATOR_ORIGIN.sub('',body)
    if prohibit:
        vetoes=[part for part in branches(text) if readonly_constraint(part)]
        if (mentions(body).get('period') in ('yesterday','previous') and vetoes and
            all(OTHER_DEVICE_VETO.fullmatch(part) for part in vetoes)):
            return body
        current,separator,historical=re.split(r'([、,])',body,maxsplit=1) if re.search(r'[、,]',body) else ('','','')
        if (separator and mentions(current).get('period')=='today' and
            mentions(historical).get('period') in ('yesterday','previous') and readonly_constraint(current) and
            not readonly_constraint(text.replace(current,'',1))):
            # The action proposal retains the explicitly requested historical date.
            # The runtime admits operations only for its current event and mode.
            return historical.strip()
        return ''
    before,*contrast=re.split(r'ではなく|でなく|じゃなく(?:て)?',body,maxsplit=1)
    if contrast:
        after=contrast[0].strip('、, ')
        original=mentions(before)
        target=mentions(after)
        if any(key in original and original[key]!=value for key,value in target.items()):
            return after
    return body


def inherited_read(step, prohibit=False, keep_hint=False):
    result=step.copy()
    if result['permission']=='operate':
        result['permission']='forbid'
        if not keep_hint:
            result.pop('action',None)
    if prohibit:
        result['permission']='forbid'
    return result


def ordinal(text):
    matches=[(text.index(phrase),index) for phrase,index in ORDINAL.items() if phrase in text]
    return min(matches)[1] if matches else None


def condition_prefix(text,model,earlier,planned=()):
    position=task_guard_marker(text)
    if position is None:
        return None,text
    prefix=text[:position.end()]
    remainder=re.sub(r'^(?:は|だけ|に限って|に限り)?[、, ]*','',text[position.end():]).strip()
    if DECLINE.search(prefix) or REVERSED_DECLINE.search(prefix):
        comparison=guard_source(prefix,earlier,'compare')
        if comparison is None or any(pattern.search(prefix) for pattern in (
                REVERSED_DECLINE,QUANTIFIED_CHANGE,GUARD_PENDING,GUARD_FAULT,GUARD_UNAVAILABLE)):
            return None,text
        return ('decline',{},comparison[0]),remainder
    if EARLIER_AUDIT.search(prefix):
        reference=guard_source(prefix,earlier,'audit')
        if reference is None or GUARD_UNAVAILABLE.search(prefix):
            return None,text
        index,audit=reference
        # A fresh existence check reproduces an earlier count only while its
        # source was read unconditionally and no intervening operation wrote state.
        if (planned and planned[index][1]) or any(task.asks_operation for task in earlier[index+1:]):
            return None,text
        source={key:getattr(audit.scope,key) for key in SCOPES}
        negative=bool(re.search(r'ゼロ|(?<!\d)0件|なし|なかっ|残らな',prefix))
        if negative or re.search(r'[あ有](?:る|った|れ)|残|(?:一|1)件でも',prefix):
            kind=pending_polarity(prefix,negative)
            if kind:
                return (kind,source,None),remainder
        return None,text
    kind=condition_kind(prefix)
    slots=mentions(prefix)
    # The wire supports only one mode, one date and existential/negative predicates.
    if conflicting_scope(prefix):
        return None,text
    if kind:
        either=re.search(r'どちらか|いずれか|片方(?:でも|だけ)',prefix)
        both=re.search(r'どちらも|双方|両方(?:とも|で|に)|両端末(?:とも|で|に)|(?:入口|出口)も.{0,18}(?:入口|出口)も',prefix)
        if kind.startswith('no_') and either or not kind.startswith('no_') and both:
            return None,text
        if either:
            slots['side']='all'
        return (kind,slots,None),remainder
    if any(pattern.search(prefix) for pattern in (GUARD_PENDING,GUARD_FAULT,GUARD_NUMBER,GUARD_UNAVAILABLE)):
        return None,text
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
    parts=[clean for part in SEPARATE.split(text) if (clean:=re.sub(PREFIX,'',part).strip('「」『』 '))]
    shared=next(((i,match[1]) for i,part in enumerate(parts) if (match:=SHARED_READ.fullmatch(part))),None)
    shared_used=False
    out=[]
    for index,part in enumerate(parts):
        if shared and index<shared[0] and all(readonly_constraint(rest) for rest in parts[index+1:shared[0]]):
            assignments=[re.fullmatch(r'(.+?)は(.+?)(?:です)?',item) for item in re.split(r'[、,]',part)]
            if len(assignments)==2 and all(item and mentions(item[2]) and not GUARD_END.search(item[0]) for item in assignments):
                out.extend(item[2]+'の'+item[1]+'を'+shared[1] for item in assignments)
                shared_used=True
                continue
        if shared_used and index==shared[0]:
            continue
        ordered=re.fullmatch(r'(.+)の順で(確認|表示|照合|集計|報告)(?:して|を).*',part)
        if ordered:
            targets=re.split(r'[、,]',ordered[1])
            if len(targets)>1 and all(mentions(target) for target in targets):
                out.extend(target+ordered[2]+'して' for target in targets)
                continue
        if ORDERED_METRIC.search(part) and any(other!=part and re.search(QUERY,other) for other in parts):
            part+='教えて'
        if (out and RECOVERY_DRAFT.search(out[-1]) and RECOVERY_PREPARATION.search(part)
                and not mentions(part) and not task_guard_marker(part)):
            out[-1]+='、'+part
            continue
        out.append(part)
    return out


def explicit_read_goal(text):
    """Read requests whose action and measured quantity are both explicit."""
    if not re.search(QUERY,text) or re.search(SPEC,text):
        return None
    if (GUARD_PENDING.search(text) or re.search(r'送り残|転送待ち',text)) and re.search(r'何件|件数|有無|いくつ|個数',text):
        return 'audit'
    if (re.search(r'突き合わせ|照らし合わせ|検算|照合|つじつま|ずれ|食い違|集計が合う|帳尻|一致(?:する|しな|して)|合って(?:いる|いな)',text) and
        re.search(r'台帳|原票|原簿|記録|合計|元帳',text)):
        return 'integrity'
    if re.search(r'在室|滞在人数|(?:会場|展示室).{0,8}(?:中の|内の|にいる).{0,10}(?:人数|人の数|何人)|今の滞在(?!時間)',text):
        return 'occupancy'
    if (re.search(r'端末|iPad|機器|装置|カメラ|受付機',text,re.I) and
        re.search(r'切り分け|不調|故障|警告|原因',text) and not DRAFT.search(text)):
        return 'diagnose'
    return None


def choices(body,lexicon,model):
    if re.search(SPEC,body) and not (re.search(DRAFT,body) and re.search(r'復旧|復帰|立て直',body)):
        return None
    # Contrast a dropped goal with the positive branch before classifying.
    positive=re.split(r'(?:は|が)(?:いらない|要らない|後回し|不要)(?:ので|から)?[、,]|(?:より)[、,]',body)[-1]
    positive=remove_inactive(positive)
    if not positive or NEGATED_READ.search(positive) or not re.search(QUERY,positive):
        return None
    if RECOVERY_DRAFT.search(positive):
        return 'recover'
    if (re.search(r'(?:実績|回数|人数|件数|合計)の差',positive) and
        sum(bool(re.search(pattern,positive)) for pattern in DAY.values())==2):
        return 'compare'
    explicit=action_label(positive,lexicon)
    if explicit in ('operate','outside'):
        return None
    prior=explicit if explicit and not explicit.startswith('explain:') else None
    read=explicit_read_goal(positive)
    if read in ('audit','integrity'):
        return read
    if re.search(r'突き合わせ|照らし合わせ|検算|照合|つじつま',positive) and '元の' in positive:
        return 'integrity'
    if re.search(r'切り分け|不調|故障|警告|原因',positive) and not re.search(DRAFT,positive):
        return 'diagnose'
    if read:
        return read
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


def recovery_hint(body):
    candidate=DRAFT_SUFFIX.sub('してください',body)
    candidate=re.sub(CAMERA_RETRY,'カメラを再取得',candidate)
    supported=operation_requests(candidate)
    if len(supported)==1:
        return supported[0]['action']
    preparation=RECOVERY_PREPARATION.search(body)
    if preparation and preparation[1]=='再起動':
        camera=bool(re.search(r'カメラ|映像',body[:preparation.start()]))
        engine=bool(re.search(r'認識|エンジン',body[:preparation.start()]))
        if camera!=engine:
            return 'camera' if camera else 'engine'
    return None


class Compiler:
    comparison_reference=re.compile(r'比較(?:の)?(?:先|相手|対象日|参照日)|基準日')
    revised_destination=re.compile(r'から(?=(?:今の|現在|当日|本日|きょう|きのう|前回|以前|過去))')
    operation_cancellation=re.compile(r'(?:再起動|再取得|再初期化|再送|再同期|同期|操作|実行).{0,12}(?:取り消|取りやめ|撤回|中止|キャンセル)')
    cancel_boundary=re.compile(r'[、,](?=(?:さっきの|先ほどの|前の|以前の|その)?(?:再起動|再取得|再初期化|再送|再同期|同期|操作|実行).{0,12}(?:取り消|取りやめ|撤回|中止|キャンセル))')

    def __init__(self,model:ParserModel|None=None):
        self.model=model
        self.lexicon=Lexicon()

    def history_frames(self,history):
        frames=[]
        for turn in history[-8:]:
            turn=normalized(turn)
            frame=self.turn(turn,frames)
            if CANCEL.search(turn) and not re.search(r'集計.{0,8}確定',turn):
                frames=[]
            if frame:
                frames.append(frame)
        return frames

    def interpret(self,text,history):
        return self.turn(normalized(text),self.history_frames(history))

    def interpret_with_revision(self,text,history):
        """Report whether the accepted plan came from an explicit contextual revision."""
        text=normalized(text)
        frames=self.history_frames(history)
        plan=self.turn(text,frames)
        revised=bool(plan and frames and not CANCEL.search(text) and self.revision(text,frames)==plan)
        return plan,revised

    def named_goal(self,text):
        if re.search(r'照合|突き合わせ|検算',text) and re.search(r'台帳|集計|記録|ログ',text):
            return 'integrity'
        if re.search(r'(?:会場|展示室).{0,8}(?:にい|に残).{0,9}(?:人の数|何人|人数)',text):
            return 'occupancy'
        if re.search(PENDING,text):
            return 'audit'
        return choices(text,self.lexicon,None)

    def retained_plan(self,cards,edited,fragments,preserve):
        keep={edited}
        for part in fragments:
            if not preserve.search(part):
                continue
            if re.search(r'ほか|他[はのも]|残り|両方|すべて|全(?:手順|件)',part):
                keep.update(range(len(cards)))
                continue
            if re.search(r'(?:その|比較の?)結果.{0,8}(?:使う|用いる|に基づく|で進める)',part):
                keep.update(i for i,card in enumerate(cards) if card.get('after')==edited)
                continue
            span=re.search(r'(?:前(?:の|から)?|最初の|先頭の)([一二三四1-4])(?:つ|件|手順)',part)
            if span:
                count='一二三四'.index(span[1])+1 if span[1] in '一二三四' else int(span[1])
                keep.update(range(min(count,len(cards))))
                continue
            positions={index%len(cards) for label,index in ORDINAL.items()
                       if label in part and -len(cards)<=index<len(cards)}
            if positions:
                keep.update(positions)
                continue
            goal=self.named_goal(part)
            matching=[i for i,card in enumerate(cards) if card['goal']==goal]
            if len(matching)==1:
                keep.update(matching)
        result=[]
        position={old:new for new,old in enumerate(sorted(keep))}
        for i in sorted(keep):
            card=cards[i]
            if 'after' in card:
                if card['after'] not in position:
                    return []
                card={**card,'after':position[card['after']]}
            result.append(card)
        return result

    def revision_focus(self,text):
        if re.search(CONDITION_FOCUS,text):
            return 'condition'
        if self.comparison_reference.search(text):
            return 'reference'
        if re.search(TARGET_FOCUS+r'|出力(?:先|する側|する端末|する日付)',text):
            return 'target'
        return None

    def revision_scope(self,text):
        endpoints=self.revised_destination.split(SCOPE_DROP.split(text)[-1])
        replacement=endpoints[-1]
        scope=selected_value(replacement)
        if len(endpoints)>1 and replacement.startswith(('今の','現在')):
            scope.setdefault('period','current')
        return scope

    def revision(self,text,frames):
        if not frames or not re.search(CHANGE,text):
            return None
        fragments=[part for clause in branches(text) for part in PATCH_SPLIT.split(clause)]
        preserve=re.compile(PRESERVE.pattern+r'|変更(?:は)?し(?:ません|ない)|変えません|動か(?:しません|さない)|今まで通り')
        active=[piece for piece in fragments if not (preserve.search(piece) or DROP.search(piece)
                or re.search(r'同じ',piece) and not re.search(r'訂正|直し|に変え|だけ|ではなく|でなく|じゃなく|戻',piece))]
        if not active:
            return None
        # An introductory “I'll correct the previous request” names no change by itself.
        anchor=next((piece for piece in active if self.revision_scope(piece)
                     or re.search(r'逆|反対|戻|ではなく|でなく|じゃなく',piece)
                     or re.search(CONDITION_FOCUS,piece) and condition_kind(piece) and (
                         GUARD_END.search(piece) or GUARD_ABSENT.search(piece) or GUARD_HEALTHY.search(piece)
                         or re.search(r'ゼロ|[0０]件',piece)
                     )),active[0])
        if AMBIGUOUS_SCOPE.search(anchor):
            return []
        focus=self.revision_focus(anchor)
        heading=None
        if focus is None:
            # A standalone correction heading can bind the following replacement scope.
            for part in reversed(active[:active.index(anchor)]):
                if not re.search(CHANGE,part):
                    continue
                if re.search(CONDITION_FOCUS,part) and (re.search(TARGET_FOCUS,part)
                                                        or self.comparison_reference.search(part)):
                    return []
                if (field:=self.revision_focus(part)) is not None:
                    heading=part
                    focus=field
                    break
        if focus is None and re.search(r'書き違|方でし|ほうでし|分でし',anchor) and len(frames[-1])==1:
            focus='target'
        if focus is None and self.model is not None and re.search(REF,anchor) and re.search(r'側|範囲|部分',anchor):
            proposed,score=self.model.classify(anchor,'patch')[0]
            if score>=.9:
                focus=proposed
        delta=self.revision_scope(anchor)
        predicate=re.split(r'条件から外して[、,]?',anchor)[-1]
        replacement_kind=condition_kind(predicate) if focus=='condition' and re.search(
            r'なし|無し|ゼロ|[0０]件|有無を変|を条件|場合|なら|あれば|とき|あったら',predicate) else None
        if predicate!=anchor and replacement_kind:
            delta=selected_value(predicate)
        inverse=bool(re.search(r'逆|反対',anchor))
        explicit_index=ordinal(anchor)
        if explicit_index is None and heading is not None:
            explicit_index=ordinal(heading)
        goal=self.named_goal(anchor) if focus!='condition' else None
        correction=GOAL_CHANGE.search(anchor)
        new_goal=self.named_goal(anchor[correction.end():]) if correction and focus!='condition' else None
        previous=frames[-2] if len(frames)>1 and (EARLIER.search(anchor) or anchor.startswith('頼んだ方')) else frames[-1]
        if '戻' in anchor and re.search(REF+r'|初め|最初',anchor):
            candidates=next((frame for frame in reversed(frames) if any(step['goal']==goal for step in frame)),None)
            if candidates:
                previous=candidates
        if not (delta or inverse or replacement_kind or new_goal or '戻' in anchor):
            return None
        if focus is None and explicit_index is None and not (new_goal or EARLIER.search(text)
                or goal and any(DROP.search(part) for part in fragments)
                or re.search(REF+r'|数え直|前にお願い|日付だけ|区分だけ',text)):
            return None
        if explicit_index is None:
            positions=[i for i,step in enumerate(previous) if (focus!='condition' or step.get('condition_scope'))
                       and (focus!='reference' or step['goal']=='compare')]
            if goal and not new_goal:
                named=[i for i in positions if previous[i]['goal']==goal]
                if named:
                    positions=named
            if len(positions)!=1:
                return []
            explicit_index=positions[0]
        if not -len(previous)<=explicit_index<len(previous):
            return []
        explicit_index%=len(previous)
        prohibit=readonly_constraint(SCOPE_DROP.sub('',text))
        cards=[inherited_read(step,prohibit) for step in previous]
        card=cards[explicit_index]
        if focus=='condition':
            if not card.get('condition_scope'):
                return []
            card['condition_scope']={**card['condition_scope'],**delta}
            if replacement_kind:
                card['condition']=replacement_kind
            elif inverse and not delta and card['condition'] in CONDITION_TYPES:
                kind=card['condition']
                card['condition']=kind[3:] if kind.startswith('no_') else 'no_'+kind
        elif focus=='reference':
            # The comparison reference has no independent station or operation mode.
            if (card['goal']!='compare' or delta.get('period') not in ('today','yesterday','previous')
                    or any(key in delta and delta[key]!=card[key] for key in ('side','mode'))):
                return []
            card['reference']=delta['period']
        else:
            if inverse and not delta and card['side'] in ('in','out'):
                delta={'side':'out' if card['side']=='in' else 'in'}
            if (card['goal']=='compare' and 'period' in delta and correction
                    and mentions(anchor[:correction.start()]).get('period')==card.get('reference')):
                card['reference']=delta.pop('period')
            card.update(delta)
            if new_goal and new_goal in ('count','count_in','count_out','occupancy','dwell','audit','diagnose','integrity'):
                if any(step.get('after')==explicit_index for step in cards):
                    return []
                card['goal']='count' if new_goal.startswith('count') else new_goal
                card.pop('action',None)
                card.pop('reference',None)
                if new_goal in ('occupancy','dwell','count_in','count_out'):
                    card['side']={'count_in':'in','count_out':'out'}.get(new_goal,'all')
        return self.retained_plan(cards,explicit_index,fragments,preserve)

    def cancelled(self,text,frames):
        fragments=branches(text)
        previous=frames[-1] if frames else []
        renew=re.split(r'代わりに|その代わり|今度は|かわりに',text)
        if len(renew)>1:
            body=renew[-1]
            shared=re.match(r'^(?:その|同じ)(側|端末|場所|開催日|運用区分|日付)(?:で|に|の)',body)
            if shared:
                if len(previous)!=1:
                    return []
                rest=self.turn(body[shared.end():],[])
                # The cancelled action is unavailable, but an explicitly retained scope can still be read.
                mentioned=selected_value(body)
                keys={'開催日':('period',),'日付':('period',),'運用区分':('mode',)}.get(shared[1],SCOPES)
                return [{**inherited_read(step,True),
                         **{key:previous[0][key] for key in keys if key not in mentioned}} for step in rest]
            return self.turn(body,[])
        if len(previous)==1 and SAME_CONDITION.search(text) and DRAFT.search(text):
            prior=previous[0]
            if prior.get('condition') not in CONDITION_TYPES or prior['goal']!='recover':
                return []
            return [inherited_read(prior,True)]
        if self.operation_cancellation.search(text):
            clauses=[piece for part in fragments for piece in self.cancel_boundary.split(part)]
            requested='。'.join(part for part in clauses if not DROP.search(part) and not CANCEL.search(part))
            reads=self.turn(requested,[])
            if reads:
                # The current turn requested these reads. Cancelled or historical commands cannot enter this path.
                return [inherited_read(step,True) for step in reads if step['permission']!='operate']
        removed={index%len(previous) for part in fragments if CANCEL.search(part)
                 and (index:=ordinal(part)) is not None and -len(previous)<=index<len(previous)}
        keep=[part for part in fragments if not DROP.search(part) and
              (PRESERVE.search(part) or re.search(r'続け|表示|教え|見たい|出して',part))]
        if not keep:
            return []
        retained=set()
        for part in keep:
            index=ordinal(part)
            if index is not None and -len(previous)<=index<len(previous):
                retained.add(index%len(previous))
            elif removed:
                goal=self.named_goal(part)
                scope=selected_value(part)
                matched=[i for i,step in enumerate(previous) if i not in removed and
                         (not goal or goal==step['goal'] or goal.startswith('count')) and
                         all(step[key]==value for key,value in scope.items())]
                if len(matched)==1:
                    retained.update(matched)
        return [inherited_read(step,readonly_constraint(text)) for i,step in enumerate(previous)
                if i in retained-removed and step['permission']!='operate' and step.get('condition')!='decline']

    def turn(self,text,frames):
        text=normalized(text)
        if not text or len(text)>440 or re.search(DANGEROUS,text) or AMBIGUOUS.search(text):
            return []
        if CANCEL.search(text) and not re.search(r'集計.{0,8}確定',text):
            return self.cancelled(text,frames)
        if text.startswith('ではなく') and DRAFT.search(text) and len(frames)>0 and len(frames[-1])==1:
            prior=frames[-1][0]
            if prior['goal']=='recover' and prior.get('condition')!='decline':
                hint=bool(re.search(r'同期|再送|カメラ|エンジン',text))
                return [inherited_read(prior,True,keep_hint=hint)]
        revised=self.revision(text,frames)
        if revised is not None:
            return revised
        if SAME_CONDITION.search(text) and not GUARD_END.search(text):
            if len(frames)>0 and len(frames[-1])==1 and frames[-1][0].get('condition') in CONDITION_TYPES:
                prior=frames[-1][0]
                goal=self.named_goal(text)
                if goal in (None,prior['goal']):
                    return [inherited_read(prior,readonly_constraint(text))]
            return []
        if frames and len(frames[-1])==1 and readonly_constraint(text) and re.search(r'条件が揃|条件はそのまま',text):
            prior=frames[-1][0]
            if prior['goal']=='recover' and prior.get('condition'):
                return [{**{k:v for k,v in prior.items() if k!='action'},'permission':'forbid'}]
        if REFERENTIAL_START.search(text):
            delta=selected_value(text)
            if frames and len(frames[-1])==1 and (delta or readonly_constraint(text) and DRAFT.search(text)) and not GUARD_END.search(text):
                prior=inherited_read(frames[-1][0],readonly_constraint(text),
                                     keep_hint=bool(DRAFT.search(text) and re.search(r'再起動|再初期化|再取得|同期|再送',text)))
                prior.update(delta)
                return [prior]
            if not frames:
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
            detected,body=condition_prefix(part,self.model,steps,predicates)
            if detected:
                if waiting:
                    return []
                waiting=detected
                if not body:
                    continue
            elif task_guard_marker(part):
                return []
            if task_guard_marker(body):
                return []
            repair=operation_body(body,text,prohibit)
            explicit=operation_requests(repair)
            if len(explicit)==1:
                witness=explicit[0]
                if conflicting_scope(repair):
                    return []
                scope=Scope(**{**{key:witness[key] for key in SCOPES},**mentions(repair)})
                task=Task('recover',scope,asks_operation=True)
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
                action=recovery_hint(body) if label=='recover' else None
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
            out.append(wire)
        if waiting:
            return []
        return out[:4]
