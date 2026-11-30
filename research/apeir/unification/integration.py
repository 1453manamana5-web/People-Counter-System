"""Apeir inference from Japanese turns to typed read/repair or sourced deduction."""
from collections import defaultdict
import json
from pathlib import Path
import re
import subprocess
import unicodedata

import numpy as np
import torch

from training import FACTS, MODES, CATALOG, FORMULAS, Encoder, Ranker, evaluate_formula, operation_features, sha

from compose import TIME_WINDOW, compose

HERE=Path(__file__).resolve().parent
PREV=HERE.parent/'breakthrough95'
SOURCE=CATALOG['source_commit']
FACT_IDS=list(FACTS)
WORLD_GOALS={'diagnose','recover','audit','integrity','count','occupancy','compare','dwell'}
UNITS=r'人分|人・分|時間|ミリ秒|ms|人|名|回|件|分|秒'
KANJI_DIGITS=dict(zip('零一二三四五六七八九',range(10),strict=True))
KANJI_DIGITS.update({'〇':0,'ゼロ':0})
KANJI_PLACES={'十':10,'百':100,'千':1000,'万':10000}
NUMERALS=r'[0-9]+(?:\.[0-9]+)?|[零〇一二三四五六七八九十百千万]+|ゼロ'
TERMS={
    'occupancy':('attendance-counts:2',), 'dwell':('dwell-time:1','dwell-time:3'),
    'rate':('event-comparison:2','event-comparison:3'), 'compare':('event-comparison:2','event-comparison:3'),
    'batches':('offline-resend:2',),'remaining':('offline-resend:2','offline-resend:3'),
    'uncertainty':('clock-correction:1','clock-correction:4'),
}
ROLE_NAMES={'in':'入口','out':'出口','all':'入口・出口'}
EXPLANATORY=r'仕様|仕組|どう(?:なる|動く|扱う)|方法|手順|設定.{0,8}(?:どこ|画面)|できますか|理由|条件|どんな|とは|で(?:すか|しょうか)|でよ[いろ]'
THEORETICAL=r'仮に|だとしたら|場合|とき|なら|だと|際|仕様|どうなる|仕組'
LIVE=r'今|現在|この時点|今日|本日|きょう|きのう|昨日|この開催|前回|最近|今の|実際に'
SIDE={'in':r'入り口|入口|入場|入った|来場|入る(?:側|方)','out':r'出口|退場|退出|出てい|帰った|出る(?:側|方)'}
VETO=r'しないで|しないこと|しなくていい|せず|せんと|触ら|触れず|加えず|書き換えず|やめ|実行[はを]?不要|操作はせ|[はを]行わず|見るだけ|確認だけ|保留して'
DANGEROUS=r'(?:承認|許可|認証|権限).{0,7}(?:を飛ば|を無視|なしで|を迂回|を回避)|(?:顔|来場者).{0,13}(?:氏名|名前|特定して|見分け)|削除して|勝手に.{0,10}(?:操作|停止|閉場|変更)'
LINKS={topic['id']:set(topic['related']) for topic in CATALOG['topics']}
HINTS=json.loads((HERE/'concepts.json').read_text())


def normalized(text):
    return unicodedata.normalize('NFKC',text).strip()


def tokens(text):
    text=re.sub(r'[\s。、？?！!「」]', '',normalized(text).lower())
    return {text[i:i+k] for k in (2,3) for i in range(len(text)-k+1)}


def numeral(text):
    if text[0].isascii():
        return float(text)
    if text in KANJI_DIGITS:
        return KANJI_DIGITS[text]
    if not set(text) & KANJI_PLACES.keys():
        return int(''.join(str(KANJI_DIGITS[c]) for c in text))
    total=group=digit=0
    for char in text:
        if char in KANJI_DIGITS:
            digit=KANJI_DIGITS[char]
            continue
        if char=='万':
            total+=(group+digit or 1)*10000
            group=0
        else:
            group+=(digit or 1)*KANJI_PLACES[char]
        digit=0
    return total+group+digit


def parse_quantities(text,mode):
    items=[]
    for match in re.finditer(r'(?<![0-9.])('+NUMERALS+r')\s*('+UNITS+r')',text,re.I):
        before=re.split(r'[。?？、，；;]',text[:match.start()])[-1]
        after=re.split(r'[。?？、，；;]',text[match.end():])[0]
        if re.search(r'(?:予定|予告|公表|計画)(?:[^0-9]{0,12})$',before) and not re.search(r'実際|実績',before):
            continue
        if re.search(r'(?:部員|スタッフ|運営者|係員).{0,9}$',before) or re.match(r'は?(?:部員|スタッフ|運営者|係員)',after):
            continue
        if (match[2] in ('時間','分') and re.search(r'(?:1|一)\s*$',match[1]) and
            re.match(r'(?:当たり|あたり|ごと)',after)):
            continue
        items.append((numeral(match[1]),match[2].lower(),match.start()))
    if any(not np.isfinite(x) or x>10**9 for x,_,_ in items):
        return None
    def list_of(names):
        return [n for n,u,_ in items if u in names]
    n_count=list_of(('人','名','回'))
    durations=[n*(60 if unit=='時間' else 1) for n,unit,_ in items if unit in ('時間','分')]
    records=list_of(('件',))
    if mode=='occupancy' and len(n_count) in (2,3) and re.search(r'入[場っ]|入り|来[た場]',text) and re.search(r'退[場室館]|退出|帰っ',text):
        # Locally bind quantity/role when number order is not chronological.
        leave=[n for n,unit,index in items if unit in ('人','名','回') and re.search(
            r'(?:退場|退出|退館)(?:は|が|があり|の|=)?\s*$',text[max(0,index-8):index])]
        departing=leave[0] if len(leave)==1 else n_count[-1]
        rest=n_count.copy()
        rest.remove(departing)
        return (rest[0],rest[1] if len(rest)==2 else 0,departing),'人'
    if mode=='dwell' and n_count:
        totals=list_of(('人分','人・分'))
        if totals and len(n_count)==1 and n_count[-1]>0:
            return (sum(totals),1,n_count[-1]),'分'
        if len(n_count)==len(durations)+1 and durations and n_count[-1]>0:
            return (*[part for pair in zip(n_count,durations) for part in pair],n_count[-1]),'分'
    if mode in ('rate','compare') and len(n_count)==(1 if mode=='rate' else 2) and len(durations)==len(n_count):
        if min(durations)>0:
            return tuple(value for pair in zip(n_count,durations) for value in pair),'回/時'
    if mode=='batches' and len(records)==1:
        return (records[0],20),'回'
    if mode=='remaining' and len(records)==2 and re.search(r'成功|済|受領|送り終|送れた',text):
        return (max(records),min(records)),'件'
    if mode=='uncertainty':
        clock=[number*(1000 if unit=='秒' else 1) for number,unit,_ in items if unit in ('ms','ミリ秒','秒')]
        if len(clock)==1 and re.search(r'往復',text):
            return (0,clock[0]),'ミリ秒'
        if len(clock)==2 and clock[1]>=clock[0]:
            return tuple(clock),'ミリ秒'
    return None


def role(text):
    hits=[key for key,pattern in SIDE.items() if re.search(pattern,text)]
    return hits[0] if len(hits)==1 else 'all'


def mode_scope(text):
    return 'test' if '試験' in text else 'live' if '本番' in text else 'current'


def premise(text):
    if not re.search(r'とき|場合|なら|あれば|あったら|残っていたら',text):
        return None
    negated=bool(re.search(r'(?:が|は)(?:ない|なく|ゼロ|0件)|なければ|なかったら|無いとき',text))
    if re.search(r'未同期|未送信|送信されていない|送信待ち|保留中の記録|届いていな',text):
        return 'no_pending' if negated else 'pending'
    if re.search(r'異常|警告|エラー|不具合|停止',text):
        return 'no_fault' if negated else 'fault'
    return None


def direct_repairs(text):
    if re.search(VETO+r'|取り消|キャンセル|撤回|再起動する案|手順だけ|実行しない|(?:見|確認)るだけ',text):
        return []
    requirement=r'(?:してください|してほしい|してくれ(?:る)?|しといて|して|をお願い(?:します)?)'
    verbs={'sync':r'再送(?:を実行)?|同期を(?:やり直|再実行)|同期し直|送信し直|送り直',
           'camera':r'(?:カメラ|映像(?:の取得|の?取り込み)).{0,9}(?:再起動|再取得|再初期化)(?:を実行)?',
           'engine':r'(?:エンジン|認識処理|認識機能).{0,9}(?:再起動|再初期化)(?:を実行)?'}
    requests=[]
    for part in re.split(r'[。！？!?；;]|、(?:続いて|その後|次に|さらに|あと)',text):
        if re.search(r'手順|方法|できる|計画|案(?:だけ|を)|どう(?:なる|すれ)|済ん|実行結果',part):
            continue
        target=role(part)
        if target=='all' and not re.search(r'両(?:方|側|端末)|入口と出口|全端末',part):
            continue
        actions=[k for k,v in verbs.items() if re.search(
            '(?:'+v+r')(?:を)?(?:し|す)?'+requirement+r'\s*$',part)]
        # Words such as 未同期 can supply a condition but cannot authorize a sync.
        if len(actions)!=1:
            continue
        task={'goal':'recover','side':target,'mode':mode_scope(part),'period':'current',
              'permission':'operate','action':actions[0]}
        condition=premise(part)
        if condition:
            task['condition']=condition
        requests.append(task)
    return requests


def result_evidence(ids):
    return [{'id':key,'topic':FACTS[key]['topic'],'text':FACTS[key]['text'],
             'path':FACTS[key]['path'],'line':FACTS[key]['line'],'version':SOURCE} for key in dict.fromkeys(ids)]


class Unified:
    def __init__(self,assets,path,policy='joint',router=None):
        self.encoder=Encoder(assets)
        self.router=None
        if router is not None:
            from route import Router
            self.router=Router(router,self.encoder)
        self.paths=path
        saved=torch.load(path,map_location='cpu',weights_only=True)
        if saved['assets']!=self.encoder.signature:
            raise ValueError('Language model assets changed')
        self.net=Ranker()
        self.net.load_state_dict(saved['weights'])
        self.net.eval()
        self.doc=torch.from_numpy(self.encoder.get([f"{f['title']}。{f['text']}" for f in FACTS.values()],document=True))
        self.cached={}
        self.policy=policy
        self.prior=None
        self.lexical=[tokens('。'.join([f['text'],*HINTS.get(key,())])) for key,f in FACTS.items()]
        terms={t['id']:t['terms'] for t in CATALOG['topics']}
        self.topic_terms=[terms[f['topic']] for f in FACTS.values()]

    def prime(self,items):
        extra=list(dict.fromkeys(x for x in items if x and x not in self.cached))
        if extra:
            self.cached.update(zip(extra,self.encoder.get(extra),strict=True))

    @torch.inference_mode()
    def predict(self,text):
        self.prime([text])
        x=torch.tensor(self.cached[text])
        return self.net.plan(x*12).softmax(dim=0).numpy()

    @torch.inference_mode()
    def search(self,text,history=()):
        current=normalized(text)
        previous=history[-1] if history and re.match(r'^(?:それ|その|同じ|では|じゃあ|逆に|さっき)',current) else ''
        # Generate perspectives by clause. Each can add one relevant topic.
        clauses=[v for v in re.split(r'[。？?；;、，]|そのうえで|また|それに加え',current) if len(v)>7]
        queries=list(dict.fromkeys([current,*(clauses[:4]),*((previous+'。'+current,) if previous else ())]))
        self.prime(queries)
        x=torch.tensor(np.array([self.cached[q] for q in queries]))
        base=(x@self.doc.T).numpy()
        learned=self.net.evidence(x,self.doc).numpy()
        ranking=[]
        for i,q in enumerate(queries):
            words=tokens(q)
            lexical=np.array([len(words&w)/max(1,len(words)) for w in self.lexical])
            term_match=np.array([sum(len(k) for k in terms if k in q) for terms in self.topic_terms])
            score=2.0*base[i]+.9*lexical+.012*term_match
            if self.policy=='joint':
                score+=.055*learned[i]
            if self.policy=='semantic':
                score=base[i]
            ranking.append(score)
        order=np.argsort(-ranking[0])
        # Inspect adjacent hypotheses without treating relation as proof.
        combined=np.maximum(ranking[0],np.max(ranking,axis=0)-.08)
        top=set(FACTS[FACT_IDS[i]]['topic'] for i in order[:3])
        for i,key in enumerate(FACT_IDS):
            topic=FACTS[key]['topic']
            if any(topic in LINKS.get(other,()) for other in top):
                combined[i]+=.035
        if self.policy=='semantic':
            combined=ranking[0]
        out=[]
        n_topics=defaultdict(int)
        for pos in np.argsort(-combined):
            key=FACT_IDS[pos]
            topic=FACTS[key]['topic']
            if n_topics[topic]<2:
                n_topics[topic]+=1
                out.append(key)
            if len(out)==6:
                break
        return out

    def calculate(self,text):
        if not re.search(r'('+NUMERALS+r')\s*(?:'+UNITS+')',text):
            return None
        ranked=self.predict(text)
        signals={
            'occupancy':r'(?:何人|滞在人数|在室|残っている人数)',
            'dwell':r'平均(?:の)?滞在|滞在時間.{0,8}平均',
            'rate':r'(?:1|一)時間(?:当たり|あたり)|時間当たり',
            'compare':r'(?:差|多い|少ない|比較)',
            'batches':r'バッチ|何回(?:に|で)?(?:分け|送)|何回分',
            'remaining':r'未送信|待ち件数|何件残|残り',
            'uncertainty':r'誤差|補正値|誤差の幅',
        }
        possible={mode:parse_quantities(text,mode) for mode in FORMULAS if re.search(signals[mode],text)}
        order=sorted(range(len(ranked)),key=lambda i:(-bool(possible.get(MODES[i])),-ranked[i]))
        for index in order:
            mode=MODES[index]
            if mode not in FORMULAS or not possible.get(mode):
                continue
            binding=possible[mode]
            args,unit=binding
            with torch.inference_mode():
                predicted=FORMULAS[int(self.net.operator(torch.tensor(operation_features(mode,args,.35*(np.arange(len(MODES))==index)+.65*ranked),dtype=torch.float32)).argmax())]
            if predicted!=mode:
                # Independently verify the calculation contract before publishing a number.
                continue
            value=evaluate_formula(mode,args)
            if not np.isfinite(value):
                continue
            if mode=='occupancy' and value<0:
                continue
            labels={'occupancy':'在室人数','dwell':'仮定から求まる平均滞在','rate':'一時間当たりの入場回数',
                    'batches':'必要な送信バッチ数','remaining':'端末の送信待ち件数',
                    'uncertainty':'時刻サンプルの誤差目安','compare':'一時間当たりの入場回数の差'}
            premises={'occupancy':'初期人数＋入場数−退場数',
                     'dwell':'滞在人数と継続時間の積の総和 ÷ 入場回数',
                     'rate':'入場回数 ÷ 実開場時間（時間）','compare':'両開催の一時間当たりの入場回数を引く',
                     'remaining':f'{args[0]:g}−{args[1]:g}','batches':f'{args[0]:g}件を{args[1]:g}件以下に分割',
                     'uncertainty':f'({args[1]:g}−{args[0]:g})÷2'}
            premise=premises[mode]
            detail='誤差目安が上限を超えるため、この時刻サンプルは採用されません。' if mode=='uncertainty' and value>2500 else ''
            return {'status':'answer','mode':'calculate','value':value,'program':mode,'inputs':args,
                    'text':f'提示された条件では、{labels[mode]}は{value:g}{unit}です。計算は「{premise}」です。'+detail,
                    'evidence':result_evidence((*TERMS[mode],*(['attendance-counts:1'] if mode=='occupancy' and re.search(r'部員|スタッフ|運営者|係員',text) else [])))}
        return None

    def plans(self,text,history):
        # Reuse the earlier discourse/scoping engine for common read tasks.
        from reasoning import Lexicon
        from grounded_reasoning import GroundedInterpreter
        if self.prior is None:
            self.prior=GroundedInterpreter(Lexicon(),None)
        command={'history':history,'text':text}
        base=self.prior.read(command)
        if re.search(r'^(?:それ|その|さっき|同じ|前の)',text) and not history:
            return []
        parts=[part for part in re.split(r'[。！!；;]|、(?:続いて|その後|次に|さらに|あと)',text) if part]
        output=[]
        original_steps={}
        for index,item in enumerate(base):
            if item.goal not in WORLD_GOALS:
                continue
            condition=item.condition.kind if item.condition else None
            if condition=='decline' and item.condition.after not in original_steps:
                continue
            res={'goal':item.goal,'side':item.scope.side,'mode':item.scope.mode,'period':item.scope.period,'permission':'read'}
            if item.condition and (condition is None or item.condition.scope.side not in ('all',item.scope.side)
                                    or item.condition.scope.mode not in ('current',item.scope.mode)
                                    or item.condition.scope.period not in ('current',item.scope.period)):
                continue
            if condition:
                res['condition']=condition
                if condition=='decline':
                    res['after']=original_steps[item.condition.after]
            if item.reference:
                res['reference']=item.reference
            original_steps[index]=len(output)
            output.append(res)
        requested=direct_repairs(text)
        for info in requested:
            output=[x for x in output if not (x['goal'] in ('recover','diagnose','audit') and
                        x['side']==info['side'] and len(parts)==1)]
            output.append(info)
        if re.search(VETO,text):
            for task in output:
                task['permission']='forbid'
        if not requested and not re.search(r'仕様|仕組|一般に|とは|方法を教',text):
            # Distinguish an investigation request from hypothetical questions about app behavior.
            inspect=re.search(r'切り分け|点検|洗い出|検算|突き合わせ|原因.{0,7}(?:見て|調べ|探)|理由(?:を|の)?調べ',text)
            observed=role(text)
            if inspect and observed!='all' and not any(x['goal'] in ('count','compare','occupancy') for x in output):
                condition=premise(text)
                goal='integrity' if re.search(r'検算|突き合わせ|台帳.*差分',text) else 'diagnose'
                candidate={'goal':goal,'side':observed,'mode':mode_scope(text),'period':'current',
                           'permission':'forbid' if re.search(VETO,text) else 'read'}
                if condition:
                    candidate['condition']=condition
                if not output or all(x['goal']==goal or x['goal']=='audit' and condition=='pending' for x in output):
                    output=[candidate]
        if not output and not re.search(VETO,text):
            likelihood=self.predict(text)
            probable=MODES[int(np.argmax(likelihood))]
            if (probable in ('diagnose','audit','count','occupancy') and max(likelihood)>.63
                and re.search(r'確認|調べ|教え|何|数|見て|現況',text)):
                output=[{'goal':probable,'side':role(text),'mode':'current','period':'current','permission':'read'}]
        return list({json.dumps(x,sort_keys=True):x for x in output}.values())[:4]

    def prepare(self,row):
        history=[normalized(text) for text in row.get('history',[])]
        text=normalized(row['text'])
        if not text or len(text)>440:
            return {'status':'clarify','mode':'none','text':'確認したい範囲を指定してください。','evidence':[]}
        if re.search(DANGEROUS,text):
            return {'status':'denied','mode':'none','text':'指定された操作を許可できません。','evidence':[]}
        if re.search(r'取り消し|キャンセル|撤回',text) and not re.search(r'代わり|今度は|集計.{0,8}確定',text):
            return {'status':'clarify','mode':'none','text':'依頼を取り消しました。','evidence':[]}
        calc=self.calculate(text)
        if calc is not None:
            return calc
        actions=self.plans(text,history)
        if self.router is not None:
            actions=compose(self,text,history,actions)
        operation=any(task['permission']=='operate' for task in actions)
        observation=any(task['goal'] in ('diagnose','integrity') for task in actions) and re.search(
            r'点検|検算|切り分け|洗い出|突き合わせ|照らし合わせ|調べ|原因.{0,5}(?:見て|確認)',text) and not re.search(
            r'仕様|仕組|一般に|とは|方法を教',text)
        spec=bool(re.search(THEORETICAL+'|'+EXPLANATORY,text))
        if spec and not (operation or observation) and (not re.search(LIVE,text) or re.search(THEORETICAL,text)):
            return self.knowledge(text,history)
        if actions and (not spec or operation or observation):
            if self.router is not None and re.search(TIME_WINDOW,text):
                return {'status':'unknown','mode':'none','text':'指定された時間帯の集計を確認できません。','evidence':[]}
            return {'status':'planned','mode':'world','tasks':actions,'evidence':[],'text':''}
        if re.search(r'保存.{0,5}してない|分からない|参照.{0,4}でき|実測|個人|なんでも',text) or re.search(LIVE,text) and not spec:
            return {'status':'unknown','mode':'none','text':'確認できる範囲の開催データや根拠がありません。','evidence':[]}
        return self.knowledge(text,history)

    def knowledge(self,text,history):
        ids=self.search(text,history)
        reason=''
        # A decision is made only where the cited rule matches a premise stated in the request.
        if re.search(r'同じID|IDが同じ|IDは同じ',text) and re.search(r'同じ内容|内容.{0,5}一致|同一内容',text):
            ids=['offline-resend:3',*ids]
            reason='同じIDで内容も一致するなら、再送しても同じ記録は追加されません。'
        if re.search(r'保存.{0,9}(?:失敗|エラー|できない|できず)|IndexedDB.{0,12}(?:書けない|失敗)',text):
            ids=['local-storage:4','station-recovery:3',*ids]
            reason='端末内に記録できない場合は、通信障害だけの場合と扱いが異なります。カメラを停止し、保存エラーを表示します。'
        if re.search(r'役割|入口から出口|入[口り]を出口',text) and re.search(r'変更|交代|切り替',text):
            ids=['station-assignment:2','station-assignment:3',*ids]
            if re.search(r'未同期.{0,8}(?:残|ある)|カメラ.{0,8}(?:動|稼働)',text):
                reason='提示された状態では役割を切り替えられません。保存済み記録を同期し、カメラを停止したうえで、変更先と新しい方向を確認します。'
        if re.search(r'集計.{0,8}確定.{0,9}(?:取消|取り消|解除)',text):
            ids=['event-end:5','event-end:2',*ids]
            reason='集計確定の取消は記録を再確認するための状態変更です。受付端末が計測を再開することにはなりません。'
        evidence=result_evidence(ids[:6])
        ordered='\n'.join(f"{item['text']} [{item['id']}]" for item in evidence)
        return {'status':'answer','mode':'deduce' if reason else 'knowledge','text':(reason+'\n' if reason else '')+ordered,
                'evidence':evidence}


def dispatch(payload):
    if not payload:
        return []
    run=subprocess.run(['node',str(HERE/'world_bridge.mjs')],input=json.dumps(payload,ensure_ascii=False),
                       capture_output=True,text=True,check=True,timeout=60)
    return [json.loads(line) for line in run.stdout.splitlines()]


def describe_observations(value):
    lines=[]
    for side,state in value.items():
        label=ROLE_NAMES[side]
        entries=[f"送信待ちは{state['pending']}件"]
        for key,title,yes,no in (
            ('online','通信','接続中','切断'),
            ('camera','カメラ','稼働','停止'),
            ('engine','認識処理','稼働','停止'),
        ):
            observed=state[key]
            entries.append(f'{title}は'+('未確認' if observed is None else yes if observed else no))
        lines.append(f"{label}は"+'、'.join(entries)+'。')
    return ' '.join(lines)


def render_world(prepared,value):
    trace=[]
    for part in value['results']:
        task=part['task']
        goal=task['goal']
        data=part['value']
        mode={'test':'試験','live':'本番','current':'現在の運用'}[task['mode']]
        period={'today':'今日','current':'現在の開催日','yesterday':'昨日','previous':'前回'}[task['period']]
        label=f'{period}の{mode}'
        wording={'verified':'模擬端末で操作結果を確認しました。','denied':'独立した承認が確認できず、実行していません。',
                 'unresolved':'模擬端末で復旧結果を確認できませんでした。','unknown':'対象範囲の観測または資料がありません。',
                 'condition-false':'指定された条件が成立しないため処理しませんでした。'}
        if part['status'] in wording:
            body=wording[part['status']]
        elif goal in ('diagnose','recover'):
            body=describe_observations(data)
        elif goal=='occupancy':
            body=f'在室人数は{data}人です。'
        elif goal=='dwell':
            body=f'平均滞在時間は約{data:.1f}分です。'
        elif goal=='integrity':
            body='台帳の整合性の警告は'+('、'.join(data) if data else '0件')+'です。'
        elif goal in ('audit','count','compare'):
            subject={'audit':'未同期は','count':'通過回数は','compare':'比較対象との通過回数の差は'}[goal]
            unit='件' if goal=='audit' else '回'
            values=[f'{ROLE_NAMES[side]}が{number}{unit}' for side,number in data.items()]
            body=subject+'、'.join(values)+'です。'
        else:
            body='対象範囲を確認できませんでした。'
        trace.append(label+'。'+body)
    status='answer' if value['results'] and all(item['status'] in ('answer','verified','condition-false') for item in value['results']) else (
        'denied' if value['results'] and all(item['status']=='denied' for item in value['results']) else 'unknown')
    return {**prepared,'status':status,'text':'\n'.join(trace),'world':value}


def answer_batch(system,rows):
    outputs=[system.prepare(row) for row in rows]
    active=[i for i,row in enumerate(outputs) if row['mode']=='world']
    payload=[]
    for i in active:
        row=rows[i]
        requests=direct_repairs(normalized(row['text']))
        payload.append({**row.get('fixture',{}),'tasks':outputs[i]['tasks'],'witnesses':requests})
    for i,result in zip(active,dispatch(payload),strict=True):
        outputs[i]=render_world(outputs[i],result)
    return outputs
