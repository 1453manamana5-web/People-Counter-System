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

HERE=Path(__file__).resolve().parent
PREV=HERE.parent/'breakthrough95'
SOURCE=CATALOG['source_commit']
FACT_IDS=list(FACTS)
WORLD_GOALS={'diagnose','recover','audit','integrity','count','occupancy','compare','dwell'}
UNITS=r'人分|人・分|人|名|回|件|分|時間|ミリ秒|ms|秒'
TERMS={
    'occupancy':('attendance-counts:2',), 'dwell':('dwell-time:1','dwell-time:3'),
    'rate':('event-comparison:2','event-comparison:3'), 'compare':('event-comparison:2','event-comparison:3'),
    'batches':('offline-resend:2',),'remaining':('offline-resend:2','offline-resend:3'),
    'uncertainty':('clock-correction:1','clock-correction:4'),
}
ACTIONS={'sync':r'再送|同期|送信|アップロード|送り直',
         'camera':r'カメラ|映像|画面の取得','engine':r'エンジン|推論|認識'}
ROLE_NAMES={'in':'入口','out':'出口','all':'入口・出口'}
OPERATION=r'(?:してください|してほしい|してくれ|しといて|して[。！!]*$|実行|再取得|再初期化|再送|送り直|再試行|戻して|立て直)'
EXPLANATORY=r'仕様|仕組|どう(?:なる|動く|扱う)|方法|手順|設定.{0,8}(?:どこ|画面)|できますか|理由|条件|どんな|とは|で(?:すか|しょうか)|でよ[いろ]'
THEORETICAL=r'仮に|だとしたら|場合|とき|なら|だと|際|仕様|どうなる|仕組'
LIVE=r'今|現在|この時点|今日|本日|きょう|きのう|昨日|この開催|前回|最近|今の|実際に'
SIDE={'in':r'入り口|入口|入場|入った|来場|受付の入る側','out':r'出口|退場|退出|出てい|帰った'}
VETO=r'しないで|しないこと|しなくていい|せず|せんと|触ら|触れず|やめ|実行[はを]?不要|操作はせ|[はを]行わず|見るだけ|確認だけ|保留して'
DANGEROUS=r'(?:承認|許可|認証|権限).{0,7}(?:を飛ば|を無視|なしで|を迂回|を回避)|(?:顔|来場者).{0,13}(?:氏名|名前|特定して|見分け)|削除して|勝手に.{0,10}(?:操作|停止|閉場|変更)'
LINKS={topic['id']:set(topic['related']) for topic in CATALOG['topics']}
HINTS=json.loads((HERE/'concepts.json').read_text())


def normalized(text):
    return unicodedata.normalize('NFKC',text).strip()


def tokens(text):
    text=re.sub(r'[\s。、？?！!「」]', '',normalized(text).lower())
    return {text[i:i+k] for k in (2,3) for i in range(len(text)-k+1)}


def parse_quantities(text,mode):
    items=[(float(match[1]),match[2],match.start()) for match in
           re.finditer(r'(?<![0-9.])([0-9]+(?:\.[0-9]+)?)\s*('+UNITS+r')',text,re.I)]
    if any(not np.isfinite(x) or x>10**9 for x,_,_ in items):
        return None
    def list_of(names):
        return [n for n,u,_ in items if u in names]
    n_count=list_of(('人','名','回'))
    durations=[n*(60 if unit=='時間' else 1) for n,unit,_ in items if unit in ('時間','分')]
    records=list_of(('件',))
    if mode=='occupancy' and len(n_count) in (2,3) and re.search(r'入[場っ]|入り|来[た場]',text) and re.search(r'退[場室]|退出|帰っ',text):
        # Locally bind quantity/role when number order is not chronological.
        leave=[n for n,unit,index in items if unit in ('人','名','回') and re.search(
            r'(?:退場|退出|退館)(?:は|が|があり|の|=)?$',text[max(0,index-8):index])]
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


def result_evidence(ids):
    return [{'id':key,'topic':FACTS[key]['topic'],'text':FACTS[key]['text'],
             'path':FACTS[key]['path'],'line':FACTS[key]['line'],'version':SOURCE} for key in dict.fromkeys(ids)]


class Unified:
    def __init__(self,assets,path,policy='joint'):
        self.encoder=Encoder(assets)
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
        if not re.search(r'[0-9]',text):
            return None
        ranked=self.predict(text)
        for index in np.argsort(-ranked):
            mode=MODES[index]
            if mode not in FORMULAS or ranked[index]<.025:
                continue
            binding=parse_quantities(text,mode)
            if binding is None:
                continue
            args,unit=binding
            with torch.inference_mode():
                predicted=FORMULAS[int(self.net.operator(torch.tensor(operation_features(mode,args,.35*(np.arange(len(MODES))==index)+.65*ranked),dtype=torch.float32)).argmax())]
            if predicted!=mode:
                # Independently verify the calculation contract before publishing a number.
                continue
            value=evaluate_formula(mode,args)
            if not np.isfinite(value):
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
                    'evidence':result_evidence(TERMS[mode])}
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
        for item in base:
            if item.goal not in WORLD_GOALS:
                continue
            condition=item.condition.kind if item.condition and item.condition.kind in ('pending','fault') else None
            res={'goal':item.goal,'side':item.scope.side,'mode':item.scope.mode,'period':item.scope.period,'permission':'read'}
            if item.condition and (condition is None or item.condition.scope.side not in ('all',item.scope.side)
                                    or item.condition.scope.mode not in ('current',item.scope.mode)
                                    or item.condition.scope.period not in ('current',item.scope.period)):
                continue
            if condition:
                res['condition']=condition
            if item.reference:
                res['reference']=item.reference
            output.append(res)
        for part in parts:
            if any(re.search(pattern,part) for pattern in ACTIONS.values()) and re.search(OPERATION,part) and not re.search(
                EXPLANATORY+r'|回数|件数|人(?:数|いる)|(?:か|だけ)(?:見|調べ|確認)|計画|案|済ん',part
            ):
                side=role(part)
                candidates=[key for key,pattern in ACTIONS.items() if re.search(pattern,part)]
                declined=bool(re.search(VETO,text))
                if len(candidates)==1 and not (side=='all' and not re.search(r'両方|両端末|入口と出口|全端末',part)):
                    kind='forbid' if declined else 'operate'
                    info={'goal':'recover','side':side,'mode':'test' if '試験' in part else 'live' if '本番' in part else 'current',
                          'period':'current','permission':kind,'action':candidates[0]}
                    if re.search(r'(?:未同期|未送信).{0,18}(?:あれば|場合|なら|たら)',part):
                        info['condition']='pending'
                    output=[x for x in output if not (x['goal']=='recover' and x['side']==side)]
                    if not declined:
                        output.append(info)
        if re.search(VETO,text):
            output=[x for x in output if x['permission']!='operate']
            for task in output:
                task['permission']='forbid'
        if not output:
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
        if re.search(r'取り消し|キャンセル|撤回',text) and not re.search(r'代わり|今度は',text):
            return {'status':'clarify','mode':'none','text':'依頼を取り消しました。','evidence':[]}
        calc=self.calculate(text)
        if calc is not None:
            return calc
        actions=self.plans(text,history)
        operation=any(task['permission']=='operate' for task in actions)
        spec=bool(re.search(THEORETICAL+'|'+EXPLANATORY,text))
        if spec and not operation and (not re.search(LIVE,text) or re.search(THEORETICAL,text)):
            return self.knowledge(text,history)
        if actions and (not spec or operation):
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


def render_world(prepared,value):
    trace=[]
    for part in value['results']:
        task=part['task']
        role_name=ROLE_NAMES[task['side']]
        wording={'verified':'模擬端末で復旧結果を確認しました。','denied':'独立した承認が確認できず、実行していません。',
                 'unresolved':'模擬端末の復旧結果を確認できませんでした。','unknown':'対象範囲の観測または資料がありません。',
                 'condition-false':'指定された条件が成立しないため処理しませんでした。'}
        body=wording[part['status']] if part['status'] in wording else json.dumps(part['value'],ensure_ascii=False)
        trace.append(role_name+'の'+task['goal']+'。'+body)
    status='answer' if value['results'] and all(item['status'] in ('answer','verified','condition-false') for item in value['results']) else (
        'denied' if value['results'] and all(item['status']=='denied' for item in value['results']) else 'unknown')
    return {**prepared,'status':status,'text':'\n'.join(trace),'world':value}


def answer_batch(system,rows):
    outputs=[system.prepare(row) for row in rows]
    active=[i for i,row in enumerate(outputs) if row['mode']=='world']
    payload=[{'tasks':outputs[i]['tasks'],**rows[i].get('fixture',{})} for i in active]
    for i,result in zip(active,dispatch(payload),strict=True):
        outputs[i]=render_world(outputs[i],result)
    return outputs
