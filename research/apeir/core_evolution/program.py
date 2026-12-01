"""Serialize a restricted, typed Apeir program. All outputs remain proposals."""
from pathlib import Path
import re
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'autonomous'))
from dialogue import Compiler, DANGEROUS, GUARD_END, SCOPES
from runtime import dispatch, witnesses
from integration import normalized, result_evidence, render_world
from training import FACTS

GOAL=dict(zip('codaihrx',('count','occupancy','dwell','audit','integrity','diagnose','recover','compare'),strict=True))
SIDE={'i':'in','o':'out','b':'all'}
MODE={'c':'current','t':'test','l':'live'}
DAY={'c':'current','t':'today','y':'yesterday','p':'previous'}
PERMIT={'r':'read','f':'forbid','w':'operate'}
REF={'_':None,'t':'today','y':'yesterday','p':'previous'}
OP={'_':None,'s':'sync','v':'camera','e':'engine'}
GUARD={'_':None,'p':'pending','n':'no_pending','f':'fault','g':'no_fault','d':'decline'}
CONDITION_SIDE={**SIDE,'_':None}
CONDITION_MODE={**MODE,'_':None}
CONDITION_DAY={**DAY,'_':None}
AFTER={str(i):i for i in range(4)}|{'_':None}
FIELDS=('goal','side','mode','period','permission','reference','action','condition')
TABLES=(GOAL,SIDE,MODE,DAY,PERMIT,REF,OP,GUARD,CONDITION_SIDE,CONDITION_MODE,CONDITION_DAY,AFTER)
LOOKUP=tuple({value:key for key,value in table.items()} for table in TABLES)
FORMULA={'o':'occupancy','a':'rate','b':'batches','r':'remaining','u':'uncertainty','s':'dwell-integral','x':'compare'}


def encode(steps):
    if not steps:
        return 'U'
    chunks=[]
    for step in steps:
        row={**SCOPES,**step}
        values=[row.get(key) for key in FIELDS]
        if row.get('condition') and row['condition']!='decline':
            condition={**SCOPES,**row.get('condition_scope',{})}
            closing=[condition[key] for key in SCOPES]
        else:
            closing=[None,None,None]
        values.extend([*closing,row.get('after')])
        chunks.append(''.join(reverse[v] for reverse,v in zip(LOOKUP,values,strict=True)))
    return 'W'+';'.join(chunks)


def decode(generated):
    expr=generated.strip().splitlines()[0].strip() if generated.strip() else ''
    if expr=='U':
        return ('unknown',None)
    if expr=='K':
        return ('knowledge',None)
    if re.fullmatch(r'F[oabrusx]',expr):
        return ('calculate',FORMULA.get(expr[-1])) if expr[-1] in FORMULA else None
    if re.fullmatch(r'E[0-9](?:[0-9]){0,5}',expr) and len(set(expr[1:]))==len(expr)-1:
        return ('evidence',[int(i) for i in expr[1:]])
    if not expr.startswith('W'):
        return None
    clauses=expr[1:].split(';')
    if len(clauses)>4:
        return None
    plans=[]
    for i,chunk in enumerate(clauses):
        if len(chunk)!=12 or any(c not in letters for c,letters in zip(chunk,TABLES,strict=True)):
            return None
        values=[table[c] for c,table in zip(chunk,TABLES,strict=True)]
        row={k:v for k,v in zip(FIELDS,values) if v is not None}
        if (row['goal']=='compare')!=('reference' in row):
            return None
        if ('action' in row and row['goal']!='recover') or (row['permission']=='operate' and 'action' not in row):
            return None
        scope=values[8:11]
        after=values[11]
        if row.get('condition')=='decline':
            if any(v is not None for v in scope) or after is None or after>=i or plans[after]['goal']!='compare':
                return None
            row['after']=after
        elif row.get('condition'):
            if not all(v is not None for v in scope) or after is not None:
                return None
            row['condition_scope']=dict(zip(SCOPES,scope,strict=True))
        elif any(v is not None for v in scope) or after is not None:
            return None
        plans.append(row)
    return 'world',plans


def next_chars(prefix):
    """Decode display tokens with local grammar. Validators still check inter-slot dependencies."""
    if not prefix:
        return 'WKUEF'
    kind=prefix[0]
    if kind in 'KU':
        return '\0'
    if kind=='F':
        return ''.join(FORMULA) if len(prefix)==1 else '\0'
    if kind=='E':
        if len(prefix)>=7:
            return '\0'
        return ('' if len(prefix)==1 else '\0')+''.join(digit for digit in '0123456789' if digit not in prefix)
    pieces=prefix[1:].split(';')
    current=pieces[-1]
    n=len(current)
    if n==12:
        return '\0' if len(pieces)>=4 else '\0;'
    if n==5:
        return 'typ' if current[0]=='x' else '_'
    if n==6:
        if current[0]!='r':
            return '_'
        return 'sve' if current[4]=='w' else '_sve'
    if n==4 and current[0]!='r':
        return 'rf'
    if n==7 and not any(piece[0]=='x' for piece in pieces[:-1]):
        return '_pnfg'
    if 8<=n<=10:
        return '_' if current[7] in '_d' else ''.join(x for x in TABLES[n] if x!='_')
    if n==11:
        return ''.join(str(i) for i,step in enumerate(pieces[:-1]) if step[0]=='x') if current[7]=='d' else '_'
    return ''.join(TABLES[n])


def admissible_extension(steps,prior,text,history):
    if not steps or any(step['permission']=='operate' for step in steps):
        return False
    # An unverified proposal cannot invent a new scope that appears nowhere in the transcript.
    combined='。'.join([*history,text])
    if any(step['period']=='yesterday' for step in steps) and not re.search(r'昨日|きのう|前日',combined):
        return False
    if any(step['mode']=='test' for step in steps) and not re.search(r'試験|テスト|練習|試し|試運転|リハーサル',combined):
        return False
    if any(step['mode']=='live' for step in steps) and not re.search(r'本番|実運用',combined):
        return False
    if any(step.get('condition') for step in steps):
        return GUARD_END.search(combined) is not None and (not prior or len(prior)<len(steps))
    if history and any(step.get('condition') for step in prior):
        return False
    # Prefer the original plan when it covers the same or more goals.
    return len(steps)>len(prior) and bool(prior) and all(
        any(all(new.get(slot)==old.get(slot) for slot in ('goal','side','mode','period')) for new in steps)
        for old in prior)


def controller(proposals,rows,legacy,contexts,fallback=False,verified_choice=False):
    final=[]
    pending=[]
    indices=[]
    for proposal,row,docs in zip(proposals,rows,contexts,strict=True):
        if re.search(DANGEROUS,normalized(row['text'])):
            final.append({'mode':'none','status':'denied','text':'指定された操作は許可されていません。','evidence':[],'route':'authorization-boundary'})
            continue
        frame=decode(proposal)
        base=None
        if fallback or verified_choice or frame and frame[0] in ('knowledge','calculate'):
            base=legacy.prepare(row['text'],row.get('history',[]))
        if verified_choice:
            chosen_steps=frame[1] if frame is not None and frame[0]=='world' else None
            if base['mode'] in ('knowledge','deduce','calculate') or not admissible_extension(
                chosen_steps,base.get('tasks',[]),row['text'],row.get('history',[])):
                final.append({**base,'route':'legacy-verified-choice'})
                continue
        if frame is None:
            final.append({**base,'route':'legacy-invalid-fallback'} if fallback else {
                'mode':'none','status':'unknown','text':'提案形式を検証できません。','evidence':[],'route':'invalid-program'})
            continue
        kind,value=frame
        if kind=='world':
            output={'mode':'world','status':'planned','text':'','evidence':[],'tasks':value,'route':'generated-plan'}
        elif kind=='unknown':
            output={'mode':'none','status':'unknown','text':'対象や必要な観測を確認できません。','evidence':[],'route':'generated-hold'}
        elif kind=='evidence' and all(i<len(docs) for i in value):
            facts=result_evidence([docs[i] for i in value])
            output={'mode':'knowledge','status':'answer','evidence':facts,'route':'validated-source-selection',
                    'text':'\n'.join(f"{f['text']} [{f['id']}]" for f in facts)}
        elif kind=='calculate' and base.get('mode')=='calculate' and base.get('program')==value:
            output={**base,'route':'verified-calculation'}
        elif kind=='knowledge' and base['mode'] in ('knowledge','deduce') or kind=='calculate' and fallback:
            output={**base,'route':'legacy-knowledge-or-calculation'}
        else:
            output={'mode':'none','status':'unknown','text':'提案した計算または根拠を検証できません。','evidence':[],'route':'unverified-claim'}
        final.append(output)
    compiler=Compiler()
    for i,answer in enumerate(final):
        if answer['mode']=='world':
            item=rows[i]
            indices.append(i)
            pending.append({**item.get('fixture',{}),'tasks':answer['tasks'],
                            'witnesses':witnesses(item['text'],compiler)})
    for i,actual in zip(indices,dispatch(pending),strict=True):
        final[i]=render_world(final[i],actual)
    return final
