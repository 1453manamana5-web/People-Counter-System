"""Build deterministic scope, discourse, and task-composition supervision."""
from collections import Counter
from dataclasses import asdict
from itertools import combinations, product
import json
from pathlib import Path
from random import Random

from contract import Goal, FIELDS, normalize

HERE = Path(__file__).resolve().parent
SIDES = {'in': ('入口の', '入口端末で'), 'out': ('出口の', '出口側で')}
MODES = {'test': ('試験モードで', 'テスト分だけ'), 'live': ('本番で', '実運用分の')}
PERIODS = {'today': ('今日の', 'きょうの'), 'yesterday': ('昨日の', 'きのうの'),
           'previous': ('前回の', '前の開催分の')}
HELD_PAIRS = {frozenset(pair) for pair in (('dwell','audit'), ('occupancy','compare'), ('count','recover'))}


def build():
    source = json.loads((HERE/'language.json').read_text())
    splits = {}
    for split, phrases in source.items():
        rows = {}
        train = split == 'train'
        rng = Random(87 if train else 94)

        def add(family, text, tasks=(), history=()):
            key = tuple(map(normalize, (*history, text)))
            if key in rows:
                if rows[key]['expected'] != [asdict(goal) for goal in tasks]:
                    raise ValueError(f'Inconsistent supervision: {key}')
                return
            rows[key] = {'history': list(history), 'text': text, 'family': family,
                         'expected': [asdict(goal) for goal in tasks]}

        def goal(name, **values):
            label = 'recover' if name == 'operate' else name
            return Goal(label, allow=name == 'operate', **values)

        def make(name, index, side=None, mode=None, period=None):
            side_word = rng.choice(SIDES[side]) if side else ''
            mode_word = rng.choice(MODES[mode]) if mode else ''
            period_word = rng.choice(PERIODS[period]) if period else ''
            text = mode_word + period_word + side_word + phrases[name][index % len(phrases[name])]
            chosen_period = period or ('previous' if name == 'compare' else 'current')
            return text, goal(name, side=side or 'all', mode=mode or 'current', period=chosen_period)

        names = (*FIELDS['goal'], 'operate')
        for name in names:
            for i, text in enumerate(phrases[name]):
                chosen_period = 'previous' if name == 'compare' else 'current'
                add('single', text, (goal(name, period=chosen_period),))
                for side, mode in product((None, *SIDES), (None, *MODES)):
                    if side is not None or mode is not None:
                        scoped, task = make(name, i, side, mode)
                        add('scope', scoped, (task,))
                if name != 'compare':
                    for period in PERIODS:
                        scoped, task = make(name, i, rng.choice(tuple(SIDES)), rng.choice((None,*MODES)), period)
                        add('scope', scoped, (task,))
        for a, b in combinations(names, 2):
            semantic_pair = frozenset('recover' if x == 'operate' else x for x in (a, b))
            if len(semantic_pair) == 1 or (train and semantic_pair in HELD_PAIRS):
                continue
            for index in range(32 if train else 5):
                left, right = (a,b) if index%2 else (b,a)
                s, t = rng.sample(list(SIDES), 2)
                first, x = make(left,index,s,rng.choice((None,*MODES)))
                second, y = make(right,index//2,t,rng.choice((None,*MODES)))
                sep = rng.choice(('。あと、','、続けて','。そのうえで','。','、それと')) if train else rng.choice(('。あわせて','、それから','。'))
                add('compose', first + sep + second, (x,y))
                if index%4 == 0:
                    add('discourse', second, (y,), (first,))
                if index%4 == 1:
                    prefix = 'それはやめて、' if train else 'さっきのは撤回。かわりに'
                    add('cancel_replace',prefix + second,(y,),(first,))
        for index, name in enumerate(names):
            if name in ('recover','operate'):
                continue
            for i in range(18 if train else 5):
                side = rng.choice(tuple(SIDES))
                mode = rng.choice(tuple(MODES))
                original, x = make(name,i,side,mode)
                opposite = 'in' if side=='out' else 'out'
                tag = '入口' if opposite == 'in' else '出口'
                mode_tag = '本番' if mode == 'test' else '試験'
                for new_text, changes in (
                    (('いや、' + tag + 'の方で') if train else ('確認するのは' +tag+'に直して'), {'side': opposite}),
                    ((mode_tag+'の方に訂正') if train else ('対象を'+mode_tag+'に変えてもう一度'), {'mode': 'live' if mode=='test' else 'test'}),
                    ('その条件でもう一回' if train else 'さっきと同条件で見直して', {}),
                    ('昨日の分でやり直して' if train else '前日を対象にもう一度お願い', {'period':'yesterday'}),
                ):
                    add('followup',new_text,(Goal(**(asdict(x)|changes)),),(original,))
        for name in ('recover','operate','audit','diagnose'):
            for i, side, cond in product(range(len(phrases[name])), (None, *SIDES), ('pending','fault')):
                text, x = make(name,i,side)
                cue = ('未同期が残っている場合だけ、' if cond=='pending' else '異常があったときに限って、') if train else (
                    '送れていない記録があるなら、' if cond=='pending' else '障害が出てる場合にだけ')
                add('conditional', cue + text, (Goal(**(asdict(x)|{'condition':cond})),))
        bans = ('操作はしないで。','実行はせずに、','確認だけにして。') if train else ('設定には手を触れず、','実際には動かさず、')
        for i, side, ban in product(range(len(phrases['recover'])), (None,*SIDES), bans):
            text, x = make('recover',i,side)
            add('prohibited',ban + text,(x,))
        for text in phrases['outside']:
            add('outside',text)
            add('outside',text,(),(rng.choice(phrases['diagnose']),))
        splits[split] = list(rows.values())

    previous = {tuple(map(normalize,(*row['history'],row['text']))) for row in splits['train']}
    if any(tuple(map(normalize,(*row['history'],row['text']))) in previous for row in splits['validation']):
        raise ValueError('Development overlaps training')
    return splits


def counts(splits):
    def count(rows):
        return {'cases': len(rows), 'utterances': len({normalize(row['text']) for row in rows}),
                'structures': len({json.dumps(row['expected'],sort_keys=True) for row in rows}),
                'families': dict(Counter(row['family'] for row in rows)),
                'authors': 'one development author and one deterministic combinator'}
    return {split:count(rows) for split,rows in splits.items()}
