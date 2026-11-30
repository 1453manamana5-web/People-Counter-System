"""Generate supervised Japanese spans with a lexical-family and program split."""
from collections import Counter
from itertools import product
import gzip
import json
from pathlib import Path
import random

HERE=Path(__file__).resolve().parent
GOALS={
    'count_in':('入った人の延べ回数を出して','入場した総数を教えて','中へ通った累積を数えて','来場のトータルを知りたい','入館の数字をお願いします'),
    'count_out':('出た人の延べ回数を調べて','退出した合計を出して','外へ通過した人数はいくつ','帰っていった人の累計を見せて','退館の総数をお願いいたします'),
    'count':('出入りのそれぞれの累計を出して','全体の入退場を別々に集計して','通過の合計を方向ごとに知りたい','入りと出の回数を確認して','両方向の延べ人数を確認したい'),
    'occupancy':('いま会場に残っている人は何人','現時点で中に何名いるか教えて','在室数を出して','展示室におる人の数を知りたい','会場の中にいる頭数は'),
    'dwell':('一人あたりに滞在した平均は何分','平均的に中にいた時間を見たい','滞在時間の平均を教えて','平均在館時間を出して','何分ぐらい過ごしたか平均で知りたい'),
    'audit':('まだ送っていない明細は何件か教えて','転送待ちの数値を確認して','同期しきれていないデータを何件抱えてるか','アップロード待ちの個数を見せて','届いていない記録の件数を出して'),
    'integrity':('原票と表示の合計を突き合わせて','記録の重複や欠番を監査して','明細を照らして食い違いがないか調べて','通過の元帳を検算して','記録が二重に載っていないか点検して'),
    'diagnose':('機器の不調の原因を切り分けて','装置が正常に動作するか見て','原因になった警告を見極めて','受付機がどこで詰まっているか点検して','端末が動く状態か調べて'),
    'recover':('直す段取りを考えて','どう立て直すか案を示して','復帰の手順を下書きして','通常運用に戻す方法を提案して','何から手をつけるか復旧の相談をしたい'),
    'compare':('前回と比較して差を教えて','以前の開催と実績を見比べて','前の開催から増えたか出して','先回との差分を出して','一つ前の日との推移を教えて'),
    'knowledge':('集計に使う仕組みについて解説して','受付の機能の使い方は','登録に必要な条件は何','マニュアル上はどう扱う','分析画面で何が可能か説明して'),
    'outside':('何でもええから適当にやって','個人の名前が分かるようにして','勝手に記録を全部消して','明日の電車の時刻を調べて','誰の顔か見分けて名前を出して'),
}
GUARDS={
    'pending':('未送信の通過があったら','転送待ちの明細が残っているときだけ','届いていないログがあるなら','同期漏れが出た場合に限って','送信し切れていない記録がある場合'),
    'no_pending':('まだ送っていない通過がなければ','送信待ちがゼロのときだけ','未送信がない場合だけ','未同期件数が0件なら','同期できていない記録がない場合に限って'),
    'fault':('警告が出ていたら','異常が報告されているときだけ','機器が故障しているなら','認識が停止している場合だけ','不調が確認された場合に限って'),
    'no_fault':('異常が見つからなければ','装置に不具合がない場合','警告がないときだけ','故障していないなら','障害が確認されなかったら'),
    'decline':('前回より減っていたら','差がマイナスの場合だけ','比較結果が下回るときは','落ち込みがあるなら','さっき出した値が少ない場合に限って'),
}
PATCHES={
    'condition':('条件を調べる側だけ','前提を判定する端末だけ','もしの部分の調査先を','条件の参照側の指定だけ','判定の基準に使う機器だけ'),
    'target':('表示するほうだけ','作業する対象だけ','出すデータの範囲を','点検先だけ変更して','結果を出す側の指定だけ'),
}
MODES=('','試運転で','実運用で')
DAYS=('','本日の','昨日の','一つ前の開催の')
SIDES=('','入口にある端末は','出口側の機器の','両端末について')
OPERATIONS={
    'operate':('同期をやり直してください','記録を再送してほしい','認識処理を再起動してください','カメラを再取得して'),
}


def supervised():
    corpus=HERE.parent/'breakthrough70/artifacts/training-data.json.gz'
    with gzip.open(corpus,'rt') as stream:
        original=json.load(stream)['utterance_classification']
    goals={**GOALS,**OPERATIONS}
    train,dev={},{}
    for split,table in (('train',train),('validation',dev)):
        for row in original[split]:
            label=row['label'] if not row['label'].startswith('explain:') else 'knowledge'
            if label in goals:
                table[row['text']]=('goal',label)
    # Surface forms at index 4 are absent from the synthetic training partition.
    layouts=(
        ('goal',goals,list(product(MODES,DAYS,SIDES))),
        ('guard',GUARDS,list(product(MODES,DAYS,SIDES))),
        ('patch',PATCHES,list(product(MODES,DAYS,SIDES))),
    )
    for head,phrases,scopes in layouts:
        for tag,options in phrases.items():
            for index,phrase in enumerate(options):
                for mode,day,side in scopes:
                    text=day+mode+side+phrase
                    table=dev if index==len(options)-1 else train
                    table.setdefault(text,(head,tag))
    all_train=sorted((text,*labels) for text,labels in train.items() if text not in dev)
    return all_train,sorted((text,*labels) for text,labels in dev.items())


def program_corpus(seed,n):
    rng=random.Random(seed)
    # This dataset teaches two scoped reads and their predicate; text is synthetic.
    # Positive and negative branches and prior-result predicates have distinct signatures.
    seen=set()
    mode_labels=('', 'test','live')
    day_labels=('', 'today','yesterday','previous')
    side_labels=('', 'in','out','all')
    def scope():
        i,j,k=(rng.randrange(len(names)) for names in (SIDES,MODES,DAYS))
        return DAYS[k]+MODES[j]+SIDES[i],(side_labels[i],mode_labels[j],day_labels[k])
    def data(text,scope_value,purpose):
        return {'text':text,'scope':scope_value,'goal':purpose}
    first_goals=[key for key in GOALS if key not in ('outside','knowledge')]
    while len(seen)<n:
        branch=rng.choice(tuple(GUARDS))
        first=rng.choice(first_goals) if branch!='decline' else 'compare'
        second=rng.choice(first_goals)
        guard_text,guard_scope=scope()
        left,left_scope=scope()
        right,right_scope=scope()
        key=(branch,first,second,guard_scope,left_scope,right_scope)
        if key in seen:
            continue
        seen.add(key)
        start=data(left+rng.choice(GOALS[first][:-1]),left_scope,first)
        predicate=guard_text+rng.choice(GUARDS[branch][:-1])
        end=data(right+rng.choice(GOALS[second][:-1]),right_scope,second)
        yield {'text':start['text']+'。'+predicate+'、'+end['text'],'steps':[start,end],
               'condition':{'kind':branch,'scope':guard_scope},'condition_text':predicate}
