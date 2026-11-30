"""Compile read plans by binding learned clause goals to explicit scope and dependencies."""
import re

from plans import Scope
from reasoning import COMPARE, FAULT, INTEGRITY, PENDING, RECOVER, SIDE, merge_scope
from scoped_reasoning import AMBIGUOUS, DRAFT, clauses, polarity_guard


READ_COMPLETION=r'教えて|示して|知りた|見せて|確認|調べ|点検|切り分け|検算|照らし合わせ|突き合わせ|頼みた|求め|集計|出して|いくつ|何(?:人|名|回|件|分)|いますか|どう変わ|どうだった'
GUIDANCE=r'仕組み|仕様|方法は|原理|として扱|を区別|なぜ(?:役割|仕様)|どう(?:なる|動く)|どの(?:画面|設定|一覧)'
DISCARD=r'(?:は|のことは)(?:要らない|不要|いらない|後でいい)(?:ので|から)?[、,]|(?:は|の説明は)いらん[、,]|(?:より(?:も)?)[、,]'
NO_CHANGES=r'(?:設定|台帳|端末|機器|操作|実行|適用|記録).{0,15}(?:はいじらず|いじらず|しません|変更は不要|変更せん|見てるだけ)'
TIME_WINDOW=r'午前|午後|昼間|夕方|時間帯別|先週|月間|[0-9]+時(?:[0-9]+分)?(?:から|まで|以降|以前|[〜~-])'


def scope_for(text,goal):
    bound=merge_scope(Scope(),text)
    role_synonyms={'in':r'入る(?:側|方)|入ってくる(?:方|側|端末)',
                   'out':r'出る(?:側|方)|出ていく(?:方|側|端末)'}
    matched=[k for k,v in role_synonyms.items() if re.search(v,text)]
    side=matched[0] if len(matched)==1 else bound.side
    return 'all' if goal in ('occupancy','dwell') else side,bound.mode,bound.period


def goal_for(text,ranking):
    requested=re.search(READ_COMPLETION,text) is not None
    if not requested:
        return None
    if re.search(COMPARE+r'|どう変わ',text):
        return 'compare'
    if re.search(INTEGRITY+r'|突き合わせ|照らし合わせ',text) and re.search(r'記録|台帳|原票|合計|通過|ログ|明細',text):
        return 'integrity'
    if re.search(PENDING,text) and re.search(r'数|何件|いくつ|合計',text):
        return 'audit'
    if re.search(r'診断|切り分け|原因|理由|警告|不調',text) and not re.search(RECOVER,text):
        return 'diagnose'
    target=max(ranking,key=ranking.get)
    if target!='operate' and ranking[target]>=.52 and not re.search(GUIDANCE,text):
        return target
    return None


def compose(system,text,history,existing):
    if system.router is None or re.search(AMBIGUOUS,text) or any(t['permission']=='operate' or 'after' in t for t in existing):
        return existing
    # Use the prior discourse resolver for implicit revisions and preserve previously bound scopes.
    if history and (existing or not re.search(r'入口|出口|今|本番|試験|今日|昨日',text)):
        return existing
    spans=clauses(text)
    if not spans or len(spans)>4:
        return existing
    work=[]
    for span in spans:
        focused=re.split(DISCARD,span)[-1]
        guard,body=polarity_guard(focused,[])
        if not body or guard is not None and not hasattr(guard,'kind'):
            continue
        work.append((body,guard))
    if not work:
        return existing
    scores=system.router.rank(system,[body for body,_ in work])
    result=[]
    for (body,guard),ranking in zip(work,scores,strict=True):
        goal=goal_for(body,ranking)
        if goal in ('knowledge','outside') or not goal:
            continue
        side,mode,period=scope_for(body,goal)
        if goal in ('count_in','count_out'):
            if side=='all' and not re.search(SIDE['in'],body) and not re.search(SIDE['out'],body):
                side='in' if goal=='count_in' else 'out'
            goal='count'
        condition=guard.kind if guard else None
        if condition and (guard.scope.side not in ('all',side) or guard.scope.mode not in ('current',mode)
                          or guard.scope.period not in ('current',period)):
            continue
        task={'goal':goal,'side':side,'mode':mode,'period':period,'permission':'read'}
        if condition:
            task['condition']=condition
        if goal=='compare':
            task['reference']='yesterday' if period=='yesterday' else 'previous'
            task['period']='today' if re.search(r'今日|本日|きょう|当日',body) else 'current'
        if re.search(NO_CHANGES,text) or any(t['permission']=='forbid' for t in existing):
            task['permission']='forbid'
        result.append(task)
    # Each requested clause should survive. Prefer the prior compiler for cross-clause dependencies.
    if result and len(result)>=len(existing):
        return result
    if result and len(result)==1 and len(spans)==1 and re.search(DISCARD,spans[0]):
        return result
    return existing
