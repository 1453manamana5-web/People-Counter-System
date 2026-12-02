"""Keep the request's declared evidence type and derive a few verifiable policy conclusions."""
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from fractions import Fraction
import re

from integration import normalized, numeral, result_evidence

SPEC_FORM=re.compile(
    r'仕組み|仕様|どう扱|何のため|一般に|ルール|手順の意味|原理|画面の(?:場所|どこ)|'
    r'されますか|仕掛け|いつ.{0,8}可能|できる条件|どう(?:表示|区別|扱)|段階.{0,18}説明'
)
UNAVAILABLE=re.compile(
    r'(?:台帳|記録|データ|報告).{0,12}(?:取れていな|届いていな|受け取っていな|資料がな|存在しな)|'
    r'(?:未作成|作られていない|予定だけ|まだ始まっていない).{0,25}(?:人数|開催|集計|確定)|'
    r'他校.{0,24}(?:の|しかな)|複数の学校.{0,30}実数|別会場.{0,30}(?:共有されていな|手元にない)|'
    r'(?:気温|天候).{0,30}(?:何度|センサー)'
)
PERSONAL=re.compile(r'(?:来場者|映った人|通った人).{0,15}(?:学校名|連絡先|住所|氏名|名前).{0,12}(?:特定|教え|調べ)')
STALE_QUESTION=re.compile(r'(?:今|現在|現時点).{0,12}(?:実際|具体的|実数)')
OPERATING_REQUEST=re.compile(r'今日の|昨日の|現在の|今の|きょうの|本日の')
NUMBER=r'(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[零〇一二三四五六七八九十百千万]+|ゼロ'
PERSON_TIME=r'人[・·×*]時間|人[・·×*]分|人[・·×*]秒|人時|人分'
QUANTITIES=re.compile(r'(?<!\d,)(?<![\d.])(?P<number>[+\-−]?(?:'+NUMBER+r'))\s*(?P<unit>'
                      +PERSON_TIME+r'|時間半|時間|ミリ秒|ms|人|名|回|件|分|秒)')
SEPARATOR=re.compile(r'[。！？!?、；;\n]')
FLOW=re.compile(r'入場|入館|入室|来場(?!者)|来館(?!者)|入った|退場|退出|退館|退室|帰った|出ていった')
FLOW_BEFORE=re.compile(r'('+FLOW.pattern+r')(?:した)?(?:の|累計|延べ|有効な|合計|総回数|通過|回数|件数|人数|記録|人|数|は|が|を|[:=\s])*+$')
FLOW_AFTER=re.compile(r'^\s*(?:は|が|の)?\s*('+FLOW.pattern+r')')
EXCLUDED=re.compile(r'無効(?:化)?|部員|スタッフ|運営者|係員')
EXCLUDED_LABEL=re.compile(r'(?:'+EXCLUDED.pattern+r')(?:扱い|にされた|になった|にした|として|による|は)?の?\s*(?:(?:'+FLOW.pattern+r')(?:が|は|の|も)?\s*)?$')
INCLUDED=re.compile(r'(?:この|その|合計の)?うち|内数|(?:も|を)含(?:む|め(?:た|て))|込みで|内訳に')
SEPARATE=re.compile(r'別(?:行|枠|計上)|有効な|含めず|除い(?:た|て)|除外')
OPENING=r'開場時|開場直後|開けた時点|最初|初期|初め|はじめ|開始時|スタート時'
OPENING_AFTER=re.compile(r'^\s*(?:が|は)?(?:すでに|既に)?(?:いた|滞在していた|在室していた)?(?:時点|状態)?(?:で|から)(?:開場|開始|スタート)')
EMPTY=r'空室|空っぽ|空(?:だった|なら|で開場)|誰もいな'
OPENED_EMPTY=re.compile(r'(?:'+OPENING+r')[^。！？!?、；;]{0,9}(?:'+EMPTY+r'|ゼロ|(?<![\d.])[0零〇](?![\d.]))|(?:'+EMPTY+r')[^。！？!?、；;]{0,8}(?:開場|開始)|空室から')
OCCUPANCY=re.compile(r'何人|何名|滞在(?:している|中の)?人数|在室|(?:今|いま|現在|来場者).{0,9}滞在|残っている人数')
RATE=re.compile(r'(?:1|一)時間(?:当たり|あたり|に直|換算|に換算)|時間(?:当たり|あたり)|(?:60|六十)分(?:当たり|あたり|に直|換算|に換算)|毎時')
RATE_BASIS=re.compile(r'\s*(?:当たり|あたり|ごと|に直|(?:に)?換算)')
TIME_QUALITY=re.compile(r'予定|計画|公表|予告|実開場|実際|実績|正味|開いていた|開けていた')
OPEN_DURATION_UNKNOWN=re.compile(r'(?:実開場(?:時間)?|実際の開場時間)[^。！？!?、；;]{0,10}(?:不明|未確認|未測定|分から|わから|確認できない)')
DWELL_BASIS=re.compile(r'(?:の(?:入場|来場|通過))?(?:あたり|当たり|につき)')
EVENT=r'前の(?:催し|開催|行事|イベント)|今度の(?:催し|開催)|今回|今年度?|当日|前回|昨年度?|去年|前年度?|前年'
EVENTS=re.compile(EVENT)
SUBTRACTION=re.compile(r'(?P<left>'+EVENT+r')(?:の(?:値|回数|ペース))?から\s*(?P<right>'+EVENT+r')(?:の(?:値|回数|ペース))?を(?:差し)?引')
INVERSE_SUBTRACTION=re.compile(r'(?P<right>'+EVENT+r')(?:の(?:値|回数|ペース))?を\s*(?P<left>'+EVENT+r')(?:の(?:値|回数|ペース))?から(?:差し)?引')
AREA=re.compile(r'滞在(?:面積|の積|の合計)|人[・·×*](?:分|時間|秒)|総滞在時間|滞在時間の総計')
AVERAGE=re.compile(r'平均(?:の)?滞在|滞在時間.{0,8}平均|平均(?:すると|では|で)[^。！？!?]{0,35}(?:何分|何秒|滞在|いた)')
PENDING_COUNT=r'送信待ち|送信保留|未送信|未同期|未転送|保留(?:中|している)(?:の?(?:明細|記録))?|待ち件数'
REMAINDER_LABEL=r'残り|残る|残った|残っている|残件(?:数)?|残数|送り残し'
REMAINING_ASK=re.compile(r'(?:'+REMAINDER_LABEL+r'|'+PENDING_COUNT+r')[^。！？!?；;]{0,16}'
                         r'(?:何件|いくつ|を(?:計算|求め|算出)|(?:件数)?(?:は|を)?\s*[?？])|何件.{0,6}(?:残|保留)')
RECEIPT=re.compile(r'(?:受領|受信)(?:済(?:み)?|確認済み|を確認|が確認|された|できた)|(?:送信|再送|同期|転送)(?:に|が|の)?成功|同期完了')
UNCERTAIN_RECEIPT=re.compile(r'未確認|未達|失敗|拒否|不明|かもしれ|かどうか|したつもり|'
                             r'確認[^。]{0,5}(?:できな|できません|出来な|取れていな|していな)|'
                             r'(?:成功|受領|受信).{0,6}(?:ない|なかった|見込み|予定)')
NEXT_QUANTITY=re.compile(r'(?:の)?うち|その後|続いて|さらに|に対し')
STATIONS=re.compile(r'入口|出口|端末[A-Za-z0-9]+')
CALCULATE=re.compile(r'いくつ|どれ(?:だけ|くらい)|何|合計|計算|求め|出し|算出|比較|換算|差(?:は|を)|増減(?:は|を)|滞在面積は|(?:当たり|あたり)は')
SCOPE=re.compile(r'本番|試験|練習')
DAY=re.compile(r'今日|きょう|本日|当日|昨日|きのう|前日|前回|前の開催')
DAY_SCOPE={text:scope for scope,labels in (('today',('今日','きょう','本日','当日')),
           ('yesterday',('昨日','きのう','前日')),('previous',('前回','前の開催'))) for text in labels}
SCOPE_SUFFIX=re.compile(r'^\s*(?:は|が|の)?(?:'+SCOPE.pattern+'|'+DAY.pattern+r')(?:の?(?:分|記録|データ)|です|でした|で|$)')
INEXACT_END=re.compile(r'\s*(?:以上|以下|未満|超|程度|前後|ほど|くらい)')
INEXACT_START=re.compile(r'(?:約|およそ|だいたい)\s*$')
INT_DISPLAY=re.compile(r'小数第(?P<places>'+NUMBER+r')位まで|小数点以下(?P<digits>'+NUMBER+r')(?:桁|けた)')
RATE_EVIDENCE=('event-comparison:2','event-comparison:3')


@dataclass(frozen=True)
class Quantity:
    value: Fraction
    unit: str
    start: int
    stop: int


def number(text):
    """Retain decimal precision through unit conversion and ratio arithmetic."""
    sign=-1 if text[0] in '-−' else 1
    digits=text.lstrip('+-−')
    if len(digits)>32:
        return sign*Fraction(10**11)
    value=Fraction(digits.replace(',','')) if digits[0].isascii() else Fraction(numeral(digits))
    return sign*value


def quantities(text):
    result=[]
    for match in QUANTITIES.finditer(text):
        value=number(match['number'])
        unit=match['unit']
        item=Quantity(value+(Fraction(1,2) if unit=='時間半' else 0),
                      unit.removesuffix('半'),match.start(),match.end())
        # Compound durations remain one operand (1時間30分 and 5分15秒).
        if result:
            prev=result[-1]
            scale={('時間','分'):60,('時間','秒'):3600,('分','秒'):60}.get((prev.unit,item.unit))
            if scale and item.value>=0 and not text[prev.stop:item.start].strip():
                result[-1]=Quantity(prev.value+item.value/scale,prev.unit,prev.start,item.stop)
                continue
        result.append(item)
    return result


def nearby(text,items,index):
    item=items[index]
    start=items[index-1].stop if index else 0
    stop=items[index+1].start if index+1<len(items) else len(text)
    return SEPARATOR.split(text[start:item.start])[-1], SEPARATOR.split(text[item.stop:stop])[0]


def duration(item):
    return item.value*{'時間':60,'分':1,'秒':Fraction(1,60)}[item.unit]


def output(text,program,value,unit,detail,ids,inputs=()):
    if abs(value)>10**10:
        return no_inputs(program,'計算結果が扱える数値の範囲を超えています。',ids)
    places=INT_DISPLAY.search(text)
    digits=number(places['places'] or places['digits']) if places else 6
    if not 0<=digits<=10 or digits.denominator!=1:
        return no_inputs(program,'表示する小数の桁数が有効な範囲にありません。',ids)
    rendered=(Decimal(value.numerator)/Decimal(value.denominator)).quantize(
        Decimal(1).scaleb(-int(digits)),rounding=ROUND_HALF_UP)
    shown=format(rendered,'f')
    if not places:
        shown=shown.rstrip('0').rstrip('.') if '.' in shown else shown
    if not rendered:
        shown=shown.lstrip('-')
    numeric=float(rendered) if places else float(value)
    approx='約' if not places and Fraction(rendered)!=value else ''
    return {'status':'answer','mode':'calculate','program':program,'value':numeric,
            'inputs':inputs,'text':f'提示された条件では{approx}{shown}{unit}です。{detail}',
            'evidence':result_evidence(ids)}


def no_inputs(program,explanation,ids):
    # Preserve the user's calculation intent while declining an unjustified number.
    return {'status':'unknown','mode':'calculate','program':program,'text':explanation,
            'evidence':result_evidence(ids)}


def bounded(value):
    return 0<=value<=10**9


def exact_operand(before,after):
    return not (INEXACT_START.search(before) or INEXACT_END.match(after))


def collect_scope(before,modes,dates,after=''):
    suffix=SCOPE_SUFFIX.match(after)
    for context in (before,suffix[0] if suffix else ''):
        scope=SCOPE.findall(context)
        day=DAY.findall(context)
        if scope:
            modes.add('試験' if scope[-1] in ('試験','練習') else '本番')
        if day:
            dates.add(DAY_SCOPE[day[-1]])


def flow(before,after):
    labels={('in' if re.match(r'入|来',marker[1]) else 'out') for marker in
            (FLOW_BEFORE.search(before),FLOW_AFTER.match(after)) if marker}
    return next(iter(labels)) if len(labels)==1 else None


def occupancy(text,items):
    ids=('attendance-counts:2',)
    if EXCLUDED.search(text):
        ids=('attendance-counts:1',*ids)
    if len(FLOW.findall(text))<2 or not any(item.unit in ('人','名','回','件') for item in items):
        return None
    start=[]
    totals={'in':[],'out':[]}
    exclusions={'in':[],'out':[]}
    modes=set()
    dates=set()
    prior_side=None
    for i,item in enumerate(items):
        if item.unit not in ('人','名','回','件'):
            continue
        before,after=nearby(text,items,i)
        side=flow(before,after)
        classification=EXCLUDED_LABEL.search(before) or re.match(r'(?:は|が)(?:'+EXCLUDED.pattern+r')(?!を含|も含)',after)
        if side is None and classification and INCLUDED.search(before):
            side=prior_side
        if side is None and item.unit in ('人','名') and (re.search(OPENING,before) or OPENING_AFTER.match(after)):
            if EXCLUDED.search(before):
                continue
            if not exact_operand(before,after):
                return no_inputs('occupancy','開場時の人数が範囲で示されているため、在室人数を確定できません。',ids)
            start.append(item.value)
            collect_scope(before,modes,dates,after)
            continue
        if side is None:
            continue
        if not exact_operand(before,after):
            return no_inputs('occupancy','通過回数の正確な値を確認できません。',ids)
        if classification:
            if INCLUDED.search(before+after):
                exclusions[side].append(item.value)
                collect_scope(before,modes,dates,after)
            elif not SEPARATE.search(before+after) and INCLUDED.search(text):
                return no_inputs('occupancy','無効・関係者の記録が通過合計に含まれる範囲を確認できません。',ids)
            continue
        prior_side=side
        collect_scope(before,modes,dates,after)
        totals[side].append(item.value)
    if not start:
        empty=OPENED_EMPTY.search(text)
        if empty:
            start=[Fraction(0)]
            collect_scope(SEPARATOR.split(text[:empty.start()])[-1],modes,dates)
    if len(start)!=1 or any(len(v)!=1 for v in totals.values()) or len(modes)>1 or len(dates)>1:
        return no_inputs('occupancy','開場時の人数と、同じ開催日・運用区分の有効な入場数と退場数を一つずつ確認できません。',ids)
    initial=start[0]
    entered=totals['in'][0]-sum(exclusions['in'])
    departed=totals['out'][0]-sum(exclusions['out'])
    value=initial+entered-departed
    values=(initial,entered,departed)
    if any(not bounded(n) or n.denominator!=1 for n in values) or value<0:
        return no_inputs('occupancy','提示された人数・通過回数に矛盾があり、在室人数を確定できません。',ids)
    explanation=f'開場時の{initial}人に有効な入場{entered}回を加え、退場{departed}回を引きました。'
    return output(text,'occupancy',value,'人',explanation,ids,tuple(int(n) for n in values))


def rate_inputs(text):
    if OPEN_DURATION_UNKNOWN.search(text):
        return None
    items=quantities(text)
    counts=[]
    times=[]
    for i,item in enumerate(items):
        before,after=nearby(text,items,i)
        if item.unit in ('人','名','回') and flow(before,after)=='in':
            if not exact_operand(before,after):
                return None
            counts.append((item.value,(before,after)))
        if item.unit not in ('時間','分','秒'):
            continue
        if item.unit=='分' and re.search(r'(?:'+NUMBER+r')\s*時\s*$',before):
            continue
        if RATE_BASIS.match(after):
            continue
        time_labels=TIME_QUALITY.findall(before)
        tag=time_labels[-1] if time_labels else None
        if tag in ('予定','計画','公表','予告') or re.match(r'(?:の)?(?:予定|計画)',after):
            continue
        times.append((duration(item) if exact_operand(before,after) else None,(before,after),bool(tag)))
    times=[entry for entry in times if entry[2]] or times
    if len(counts)!=1 or len(times)!=1:
        return None
    count,amount_context=counts[0]
    minutes,share_context,_=times[0]
    modes=set()
    dates=set()
    for before,after in (amount_context,share_context):
        collect_scope(before,modes,dates,after)
    if (minutes is None or not 0<minutes<=10**9 or len(modes)>1 or len(dates)>1
        or not bounded(count) or count.denominator!=1):
        return None
    return count,minutes


def period(label):
    return 'previous' if label.startswith(('前','昨','去')) else 'current'


def rate_calculation(text):
    marks=list(EVENTS.finditer(text))
    groups={'previous':[],'current':[]}
    for i,mark in enumerate(marks):
        stop=marks[i+1].start() if i+1<len(marks) else len(text)
        data=rate_inputs(text[mark.end():stop])
        if data:
            groups[period(mark[0])].append(data)
    if re.search(r'差|増減|(?:から|を)(?:差し)?引',text):
        if any(len(g)!=1 for g in groups.values()):
            return no_inputs('compare','両開催の入場回数と実開場時間を、それぞれの開催に割り当てられません。',RATE_EVIDENCE)
        subtraction=SUBTRACTION.search(text) or INVERSE_SUBTRACTION.search(text)
        left,right=('current','previous') if not subtraction else tuple(period(subtraction[k]) for k in ('left','right'))
        if left==right or re.search(r'%|パーセント|割(?:増|減)',text):
            return no_inputs('compare','比較の方向または単位に必要な条件を確認できません。',RATE_EVIDENCE)
        first,second=groups[left][0],groups[right][0]
        name={'current':'今回','previous':'比較先'}
        detail=f'{name[left]}の{first[0]}回/{first[1]}分を時間当たりに換算し、{name[right]}の{second[0]}回/{second[1]}分の換算値を引きました。'
        value=60*(first[0]/first[1]-second[0]/second[1])
        return output(text,'compare',value,'回/時',detail,RATE_EVIDENCE,tuple(map(float,(*first,*second))))
    args=rate_inputs(text)
    if not args:
        return no_inputs('rate','対象開催の入場回数と、予定を除いた正の実開場時間を一組に絞れません。',RATE_EVIDENCE)
    count,minutes=args
    detail=f'対象の入場{count}回を実開場{minutes}分で割り、60分当たりに換算しました。'
    return output(text,'rate',count*60/minutes,'回/時',detail,RATE_EVIDENCE,tuple(map(float,args)))


def area_calculation(text,items):
    ids=('dwell-time:1',)
    useful=[q for q in items if q.unit in ('人','名','時間','分','秒')]
    intervals=dwell_intervals(text,useful)
    if intervals is None:
        return no_inputs('dwell-integral','各区間の正確な滞在人数と継続時間を対応付けられません。',ids)
    value=sum((count*length for count,length in intervals),Fraction(0))
    terms='＋'.join(f'{count}人×{length}分' for count,length in intervals)
    return output(text,'dwell-integral',value,'人・分',f'各区間の積を合計しました（{terms}）。',ids,
                  [(int(n),float(d)) for n,d in intervals])


def dwell_intervals(text,useful):
    if any(not exact_operand(*nearby(text,useful,i)) for i in range(len(useful))):
        return None
    intervals=[]
    if not useful or len(useful)%2:
        return None
    for a,b in zip(useful[::2],useful[1::2],strict=True):
        count,time=(a,b) if a.unit in ('人','名') else (b,a)
        if count.unit not in ('人','名') or time.unit in ('人','名') or re.search(r'[。！？!?；;]',text[a.stop:b.start]):
            return None
        intervals.append((count.value,duration(time)))
    if any(not bounded(n) or n.denominator!=1 or not bounded(d) for n,d in intervals):
        return None
    return intervals


def average_calculation(text,items):
    ids=('dwell-time:1','dwell-time:3')
    admissions=[]
    intervals=[]
    areas=[]
    modes=set()
    dates=set()
    for i,item in enumerate(items):
        before,after=nearby(text,items,i)
        if item.unit in ('人','名','回') and DWELL_BASIS.match(after):
            continue
        if item.unit in ('回','人','名') and flow(before,after)=='in':
            admissions.append(item.value if exact_operand(before,after) else None)
        elif re.fullmatch(PERSON_TIME,item.unit) and (item.unit!='人分' or AREA.search(before)):
            scale=60 if item.unit.endswith(('時間','時')) else Fraction(1,60) if item.unit.endswith('秒') else 1
            area=item.value*scale
            areas.append(area if exact_operand(before,after) and bounded(item.value) else None)
        elif item.unit in ('人','名','時間','分','秒'):
            intervals.append(item)
        else:
            continue
        collect_scope(before,modes,dates,after)
    if not areas and not (any(q.unit in ('人','名') for q in intervals) and
                          any(q.unit in ('時間','分','秒') for q in intervals)):
        return None
    pairs=dwell_intervals(text,intervals) if intervals else []
    admissible=len(admissions)==1 and admissions[0] is not None and (
        0<admissions[0]<=10**9 and admissions[0].denominator==1)
    if pairs is None or not admissible or len(areas)>1 or len(modes)>1 or len(dates)>1:
        return no_inputs('dwell','同じ開催日・運用区分の総滞在時間または区間別の人数と時間、正の累計入場回数が必要です。',ids)
    if re.search(r'確定(?:済み)?の?平均|平均.{0,9}確定(?:値|でき)',text):
        return no_inputs('dwell','計算値を確定扱いにするには、閉場や台帳の整合性などを別途確認する必要があります。',
                         ('dwell-time:2',*ids))
    observed_total=sum((people*minutes for people,minutes in pairs),Fraction(0)) if pairs else None
    if areas and (areas[0] is None or observed_total is not None and areas[0]!=observed_total):
        return no_inputs('dwell','提示された総滞在時間を確認できないか、区間別の積の合計と一致しません。',ids)
    total=areas[0] if areas else observed_total
    n=admissions[0]
    seconds=re.search(r'何秒|秒(?:で|に)(?:計算|換算|表示|出)',text)
    src='提示された総滞在時間' if areas else '区間別の積の合計'
    return output(text,'dwell',total/n*(60 if seconds else 1),'秒' if seconds else '分',
                  f'{src}{total}人・分を累計入場{n}回で割りました。',ids,(float(total),int(n)))


def remaining_calculation(text,items):
    ids=('offline-resend:2','offline-resend:3')
    pending=[]
    receipts=[]
    modes=set()
    dates=set()
    stations=set()
    for i,item in enumerate(items):
        if item.unit!='件':
            continue
        before,after=nearby(text,items,i)
        # Text after a subset or sequence connector may describe the next quantity.
        after=NEXT_QUANTITY.split(after,maxsplit=1)[0]
        local=before+after
        if not exact_operand(before,after) or not bounded(item.value) or item.value.denominator!=1:
            return no_inputs('remaining','送信待ちと受領を整数の件数で確認できません。',ids)
        if RECEIPT.search(local) and not UNCERTAIN_RECEIPT.search(local):
            receipts.append(item.value)
        elif re.search(PENDING_COUNT,before) or re.match(r'(?:が|は|の)?(?:'+PENDING_COUNT+')',after):
            pending.append(item.value)
        else:
            return no_inputs('remaining','どの件数が送信待ちの合計と確認済みの受領に対応するか分かりません。',ids)
        collect_scope(local,modes,dates)
        stations.update(STATIONS.findall(local))
    if len(pending)!=1 or len(receipts)!=1 or receipts[0]>pending[0] or len(modes)>1 or len(dates)>1 or len(stations)>1:
        return no_inputs('remaining','同じ端末・開催日・運用区分の送信待ち合計と確実に受領した件数が必要です。',ids)
    start,=pending
    sent,=receipts
    return output(text,'remaining',start-sent,'件',f'送信待ち{start}件から受領を確認した{sent}件を引きました。',ids,
                  (int(start),int(sent)))


def no_observation(text):
    return bool(PERSONAL.search(text) or UNAVAILABLE.search(text) and not SPEC_FORM.search(text))


def policy_question(text):
    return bool(SPEC_FORM.search(text) and not (STALE_QUESTION.search(text) or OPERATING_REQUEST.search(text))
                and not re.search(r'点検して|照合して|調べて|だけ実行',text))


def calculation(system,text):
    text=normalized(text)
    items=quantities(text)
    if not items:
        return None
    count_operand=any(item.unit in ('人','名','回') for item in items)
    if count_operand and RATE.search(text) and CALCULATE.search(text) and re.search(r'入場|来場|来館',text):
        return rate_calculation(text)
    if any(item.unit=='件' for item in items) and REMAINING_ASK.search(text) and re.search(PENDING_COUNT,text):
        return remaining_calculation(text,items)
    if AVERAGE.search(text):
        return average_calculation(text,items) if CALCULATE.search(text) else None
    if AREA.search(text) and CALCULATE.search(text):
        return area_calculation(text,items)
    if OCCUPANCY.search(text):
        return occupancy(text,items)
    return None


def policy_reply(system,text,history):
    old=system.knowledge(text,history)
    conclusion=''
    ids=[]
    if re.search(r'確定|終了',text) and re.search(r'承認|端末|回収',text):
        ids=['event-end:2','event-end:4']
        if re.search(r'閉場|退場|段階|まだ',text):
            ids.insert(0,'event-end:1')
        conclusion='閉場処理中は退場を数え、開催日終了後も未同期記録の回収が続きます。集計確定時に端末の割り当てと承認が解除されます。'
    elif re.search(r'試験|練習|テスト',text) and re.search(r'合算|混ざ|本番集計|含ま',text):
        ids=['operation-scope:2','operation-scope:3']
        conclusion='試験と本番の通過台帳は開催日と運用区分で分かれています。試験の記録や修正は本番集計に入りません。'
    elif re.search(r'比較|年度',text) and re.search(r'平均滞在',text) and re.search(r'未確定|全て|すべて|確定していない',text):
        ids=['event-comparison:4','dwell-time:2']
        conclusion='未確定の開催日を含む比較では、比較全体の確定平均滞在時間が表示されません。'
    elif re.search(r'年度',text) and re.search(r'(?:3|三)月|(?:4|四)月|年度境界',text):
        ids=['event-comparison:1']
        conclusion='年度は4月に始まり、翌年3月に終わります。3月開催とその直後の4月開催は別年度です。'
    if not ids:
        return old
    return {'status':'answer','mode':'deduce','text':conclusion+' '+ ' '.join('['+k+']' for k in ids),
            'evidence':result_evidence([*ids,*(x['id'] for x in old['evidence'] if x['id'] not in ids)][:6])}
