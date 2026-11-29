"""Typed task graph and the test-vector format shared by all candidates."""
from dataclasses import asdict, dataclass, field
from pathlib import Path

from data import GUIDES, norm


@dataclass(frozen=True)
class Scope:
    side: str = 'all'
    mode: str = 'current'
    period: str = 'current'

    def __post_init__(self):
        if self.side not in ('all','in','out') or self.mode not in ('current','test','live'):
            raise ValueError('Unknown side or operating mode')
        if self.period not in ('current','today','yesterday','previous'):
            raise ValueError('Unknown period')


@dataclass(frozen=True)
class Condition:
    kind: str
    scope: Scope = field(default_factory=Scope)
    after: int | None = None

    def __post_init__(self):
        if self.kind not in ('pending','fault','no_pending','no_fault','decline'):
            raise ValueError('Unknown condition')
        if self.kind == 'decline':
            if type(self.after) is not int or self.after < 0 or self.scope != Scope():
                raise ValueError('A decline needs an earlier comparison')
        elif self.after is not None:
            raise ValueError('Only a comparison may supply a preceding result')


@dataclass(frozen=True)
class Task:
    goal: str
    scope: Scope = field(default_factory=Scope)
    condition: Condition | None = None
    reference: str = ''
    topic: str = ''
    asks_operation: bool = False

    def __post_init__(self):
        if self.goal not in ('count','occupancy','dwell','audit','integrity','diagnose','recover','compare','explain'):
            raise ValueError('Unknown task')
        if not isinstance(self.scope,Scope) or type(self.asks_operation) is not bool:
            raise ValueError('Invalid task fields')
        if self.asks_operation and self.goal!='recover':
            raise ValueError('Only recovery can request operations')
        if (self.goal=='compare') != (self.reference in ('previous','yesterday','today')):
            raise ValueError('Invalid comparison reference')
        if (self.goal=='explain') != (self.topic in GUIDES):
            raise ValueError('Invalid topic')
        if self.condition is not None and not isinstance(self.condition,Condition):
            raise ValueError('Invalid condition')


def validate(tasks):
    if len(tasks)>5:
        raise ValueError('Task limit exceeded')
    for index,task in enumerate(tasks):
        condition=task.condition
        if condition and condition.after is not None:
            if condition.after>=index or tasks[condition.after].goal!='compare':
                raise ValueError('Invalid dependency')
    return tuple(tasks)


def row_task(text):
    goal,side,mode,period,condition,reference,topic = (text.split(':')+['']*7)[:7]
    suffix = goal.endswith('!')
    goal=goal.removesuffix('!')
    cond=None
    if condition:
        parts=condition.split(',')
        if parts[0]=='decline':
            cond=Condition('decline',after=int(parts[1]))
        else:
            kind,cm,cp,cs=(parts+['']*4)[:4]
            cond=Condition(kind,Scope(cs or 'all',cm or 'current',cp or 'current'))
    return Task(goal,Scope(side or 'all',mode or 'current',period or 'current'),cond,reference,topic,suffix)


def load_questions(path: Path):
    rows=[]
    index=set()
    for number,line in enumerate(path.read_text().splitlines(),1):
        if not line or line.startswith('#'):
            continue
        try:
            family,text,target=line.split('\t')
            *history,last=(item.strip() for item in text.split('||'))
            truth=() if target=='-' else validate([row_task(x.strip()) for x in target.split(';')])
        except (ValueError, IndexError) as error:
            raise ValueError(f'{path.name}:{number}: {error}') from error
        key=tuple(map(norm,(*history,last)))
        if key in index:
            raise ValueError(f'Duplicate on line {number}')
        index.add(key)
        rows.append({'family':family,'history':history,'text':last,'expected':truth})
    return rows


def serial(tasks):
    return [asdict(task) for task in tasks]
