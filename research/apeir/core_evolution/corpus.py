"""Compose typed programs from reversible Japanese examples and archived training data."""
from collections import Counter
from itertools import product
import gzip
import json
import random
import re
import sys

from program import HERE, decode, encode
from forge import GOALS, GUARDS, program_corpus
from dialogue import mentions
from integration import normalized

ARCHIVE=HERE.parent/'breakthrough70/artifacts/training-data.json.gz'
CONCEPTS=HERE.parent/'unification/concepts.json'
DAY={'current':'','today':'今日の','yesterday':'昨日の','previous':'前回の'}
MODE={'current':'','live':'本番の','test':'試験の'}
SIDE={'all':'会場全体の','in':'入口の','out':'出口の'}
DIRECTIONS=('in','out','all')
ACTIONS={'sync':['記録を再送して','同期をやり直してください','送信をやり直してほしい'],
         'camera':['カメラを再起動して','カメラを再取得してください','カメラを再初期化してほしい'],
         'engine':['認識エンジンを再起動して','認識処理を再初期化してください','認識エンジンを再起動してほしい']}
FIELDS={k:tuple(v) for k,v in [('side',SIDE),('mode',MODE),('period',DAY)]}
VALID_GOALS=('count_in','count_out','count','audit','occupancy','dwell','integrity','diagnose','recover','compare')
FORMULAS=[
 ('o','空室で開場して入場{n}回と退場{m}回の時、滞在人数は何人ですか'),
 ('a','実際の開場が{m}時間で来場が{n}回。1時間当たり何回になりますか'),
 ('b','未送信の明細が{n}件です。1回20件までだと何バッチ必要ですか'),
 ('r','送信待ち{n}件のうち最初の{m}件を転送できました。何件待っていますか'),
 ('s','会場に{n}人が{m}分いて、その次は3人が5分いました。合計の滞在面積を人・分で求めて'),
 ('u','サーバーとの往復に{n}0ミリ秒でした。時刻の誤差の目安は何ミリ秒ですか'),
 ('x','今年の来場が{n}回で実開場が3時間、去年は{m}回で実開場が1時間。一時間あたりの差は'),
]


def frame(goal,side='all',mode='current',period='current',permission='read'):
    if goal in ('count_in','count_out'):
        side='in' if goal=='count_in' else 'out'
        goal='count'
    if goal in ('occupancy','dwell'):
        side='all'
    step={'goal':goal,'side':side,'mode':mode,'period':period,'permission':permission}
    if goal=='compare':
        step['reference']='previous'
        if period=='previous':
            step['period']='current'
    return step


def text_for(scope,goal,rng,split):
    side='' if scope['side']=='all' and goal in ('occupancy','dwell') else SIDE[scope['side']]
    where=DAY[scope['period']]+MODE[scope['mode']]+side
    phrases=GOALS[goal]
    phrase=phrases[-1] if split=='dev' else rng.choice(phrases[:-1])
    if goal=='compare':
        phrase=phrase.replace('前回','昨日').replace('以前の開催','昨日').replace('前の開催','昨日').replace('先回','昨日').replace('一つ前の日','昨日') if scope['reference']=='yesterday' else phrase
    return where+phrase


def random_scope(rng,goal):
    side=('in' if goal=='count_in' else 'out' if goal=='count_out' else 'all' if goal in ('count','dwell','occupancy')
          else rng.choice(DIRECTIONS))
    return frame(goal,side,rng.choice(tuple(MODE)),rng.choice(tuple(DAY)[:3]))


def records(seed,count,split):
    rng=random.Random(seed)
    mark=('。','。そのあと、','。次の話です。')
    def wrap(x):
        return x if split=='train' else f'必要なところだけで大丈夫です。{x}'
    for i in range(count):
        kind=i%16
        g=rng.choice(VALID_GOALS)
        left=random_scope(rng,g)
        text=text_for(left,g,rng,split)
        steps=[left]
        history=[]
        if kind==1 and g=='compare':
            left['reference']='yesterday'
            left['period']='today'
            text=text_for(left,g,rng,split)
        elif kind in (2,3,4,5,6,7,8,9):
            second=rng.choice(VALID_GOALS)
            right=random_scope(rng,second)
            tail=text_for(right,second,rng,split)
            if kind in (3,4,5,6,7,8,9):
                guard=rng.choice(tuple(GUARDS)[:-1])
                side=rng.choice(DIRECTIONS)
                mode=rng.choice(tuple(MODE))
                day=rng.choice(('current','today','yesterday')) if 'pending' in guard else 'current'
                observation={'side':side,'mode':mode,'period':day}
                right.update(condition=guard,condition_scope=observation)
                expressions=GUARDS[guard]
                intro=(DAY[day]+MODE[mode]+SIDE[side]+(expressions[-1] if split=='dev' else rng.choice(expressions[:-1])))
                if kind in (5,8,9):
                    source=right['condition_scope']
                    if kind==9:
                        column='mode'
                        chosen=rng.choice([value for value in MODE if value not in (source['mode'],'current')])
                        what=MODE[chosen][:-1]
                    else:
                        column='side'
                        chosen='in' if source['side']!='in' else 'out'
                        what=SIDE[chosen][:-1]
                    text=intro+'、'+tail
                    history=[text]
                    variants=(f'条件を調べるほうだけ{what}に変えて。処理の相手はそのまま',
                              f'前提の確認先だけ{what}に直せますか。結果を見る先は前のままで')
                    text=variants[split=='dev']
                    source[column]=chosen
                    steps=[right]
                else:
                    steps=[left,right] if kind in (4,7) else [right]
                    text=(text+rng.choice(mark) if len(steps)==2 else '')+intro+'、'+tail
            else:
                steps=[left,right]
                text+=rng.choice(mark)+tail
        elif kind==10:
            left=frame('compare',rng.choice(DIRECTIONS),rng.choice(tuple(MODE)),'today')
            text=text_for(left,'compare',rng,split)
            right=random_scope(rng,'diagnose')
            right.update(condition='decline',after=0)
            text+='。'+GUARDS['decline'][split=='dev']+'、'+text_for(right,'diagnose',rng,split)
            steps=[left,right]
        elif kind==11:
            side=rng.choice(('in','out'))
            mode=rng.choice(tuple(MODE))
            action=rng.choice(tuple(ACTIONS))
            left=frame('recover',side,mode,permission='operate')
            left['action']=action
            text=MODE[mode]+SIDE[side]+ACTIONS[action][2 if split=='dev' else rng.randrange(2)]
            steps=[left]
        elif kind==12:
            history=[text]
            text=rng.choice(['この依頼、いったん全部取り消します','それはやらなくて結構です','前の指示は白紙に戻してください'])
            steps=[]
        elif kind==13:
            history=[text]
            new_mode='test' if left['mode']!='test' else 'live'
            text=f'さっき出した依頼は{MODE[new_mode][:-1]}のほうに訂正してください。ほかの指定は維持して'
            left['mode']=new_mode
        elif kind==14:
            f,fmt=rng.choice(FORMULAS)
            n=rng.randrange(22,90)
            m=rng.randrange(2,min(n,20))
            yield {'text':wrap(fmt.format(n=n,m=m)),'history':[],'target':'F'+f,'source':'synthetic-numeric'}
            continue
        elif kind==15:
            g=rng.choice(('knowledge','outside'))
            yield {'text':wrap(GOALS[g][-1] if split=='dev' else rng.choice(GOALS[g][:-1])),
                   'history':[],'target':'K' if g=='knowledge' else 'U','source':'authored-forms'}
            continue
        yield {'text':wrap(text),'history':history,'target':encode(steps),'source':'synthetic-program'}


def rows():
    data={'train':{},'dev':{}}
    def add(part,row):
        key=tuple(normalized(text).strip('。！？?') for text in [*row['history'],row['text']])
        if key not in data[part] and decode(row['target']) is not None:
            data[part][key]=row
    for part,seed,n in (('train',75,20500),('dev',963,580)):
        for row in records(seed,n,part):
            add(part,row)
    with gzip.open(ARCHIVE,'rt') as stream:
        original=json.load(stream)['utterance_classification']
    for a,b in (('train','train'),('validation','dev')):
        for item in original[a]:
            text,label=item['text'],item['label']
            if label.startswith('explain:'):
                target='K'
            elif label=='outside':
                target='U'
            elif label in VALID_GOALS:
                target=encode([frame(label,**mentions(text,True))])
            else:
                continue
            add(b,{'text':text,'history':[],'target':target,'source':'archive-'+item['origin']})
    hints=json.loads(CONCEPTS.read_text())
    for values in hints.values():
        for text in values:
            add('train',{'text':text,'history':[],'target':'K','source':'source-question'})
    # Ensure each done transcript is present in at most one split. Same plan shapes may occur.
    for key in data['dev']:
        data['train'].pop(key,None)
    return {split:list(items.values()) for split,items in data.items()}


def input_text(row):
    past=''.join('前: '+text+'\n' for text in row.get('history',[])[-4:])
    return f"{past}依頼: {row['text']}"


def stats(corpus):
    return {k:{'n':len(v),'distinct_targets':len({row['target'] for row in v}),
               'source':dict(Counter(row['source'] for row in v)),
               'history':sum(bool(r['history']) for r in v)} for k,v in corpus.items()}
