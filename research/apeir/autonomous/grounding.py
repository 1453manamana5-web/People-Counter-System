"""Keep the request's declared evidence type and derive a few verifiable policy conclusions."""
import re

from integration import result_evidence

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
EXCLUDED_PASSAGE=re.compile(r'(?:無効(?:化)?(?:にした|の|にされた)|部員(?:の|としての)|スタッフ(?:の|としての))[^。、]{0,18}(?:[零〇一二三四五六七八九十百千万0-9]+)(?:回|件|人|名)[^。、]{0,8}')


def no_observation(text):
    return bool(PERSONAL.search(text) or UNAVAILABLE.search(text) and not SPEC_FORM.search(text))


def policy_question(text):
    return bool(SPEC_FORM.search(text) and not (STALE_QUESTION.search(text) or OPERATING_REQUEST.search(text))
                and not re.search(r'点検して|照合して|調べて|だけ実行',text))


def calculation(system,text):
    if re.search(r'滞在(?:面積|の積)|人(?:分|・分).{0,4}(?:合計|分)|人・分',text) and re.search(r'いくつ|何|合計',text):
        from integration import NUMERALS, numeral
        pairs=re.findall(r'('+NUMERALS+r')\s*(?:人|名)[^。、]{0,16}?('+NUMERALS+r')\s*(分|時間)',text)
        if len(pairs)>=2:
            intervals=[(numeral(count),numeral(length)*(60 if unit=='時間' else 1)) for count,length,unit in pairs]
            value=sum(a*b for a,b in intervals)
            if value<=10**10:
                operands='＋'.join(f'{count:g}人×{length:g}分' for count,length in intervals)
                return {'status':'answer','mode':'calculate','program':'dwell-integral','value':value,'inputs':intervals,
                        'text':f'滞在時間の総計は{value:g}人・分です（{operands}）。','evidence':result_evidence(['dwell-time:1'])}
    exclusions=list(EXCLUDED_PASSAGE.finditer(text))
    if not exclusions or not re.search(r'何人|在室|滞在人数|現在の(?:人数|滞在)',text):
        return None
    shortened=EXCLUDED_PASSAGE.sub('',text)
    result=system.calculate(shortened)
    if not result or result.get('program')!='occupancy':
        return None
    result['text']+='無効記録と部員の通過を除いて計算しました。'
    result['evidence']=result_evidence(['attendance-counts:1','attendance-counts:2'])
    return result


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
