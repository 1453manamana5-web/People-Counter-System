"""Frozen, end-to-end research comparison for generated Apeir programs."""
import argparse
from collections import Counter
import hashlib
import re
import json
from pathlib import Path
import subprocess
import tempfile
import time

import torch

from corpus import input_text, rows as training_rows
from program import HERE, decode, controller
from transformer import Scratch
from study import assigned, basic_data, make_reference, summarize
from runtime import Evolution
from training import save, sha

ROOT=HERE.parents[2]
AUTONOMOUS=HERE.parent/'autonomous'
ASSETS_OLD=HERE.parent/'unification/artifacts/joint.pt'
BASELINE_BRANCH='e58261e196d12923038ef4e740af77b992f6d03c'
SOURCES=tuple(sorted(HERE.glob('*.py')))+(HERE/'protocol.md',AUTONOMOUS/'world.mjs',AUTONOMOUS/'dialogue.py',
    AUTONOMOUS/'runtime.py',AUTONOMOUS/'study.py',ASSETS_OLD,
    HERE.parent/'breakthrough70/artifacts/training-data.json.gz',
    ROOT/'counter-app/public/people-counter/ledger.mjs',ROOT/'counter-app/public/people-counter/station-command.mjs')


def content_hash(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def setup(args):
    modes={'legacy-hybrid':None,'legacy-structure':None}
    caps={}
    if args.scratch:
        modes['trained-transformer']=args.scratch
        modes['transformer-invalid-fallback']=args.scratch
        caps['scratch']=content_hash(args.scratch)
    if args.semantic:
        modes['semantic-generator']=args.semantic
        modes['semantic-verified-choice']=args.semantic
        caps['semantic']=content_hash(args.semantic)
    if args.qwen:
        modes['qwen-unadapted']=args.qwen
        caps['qwen']=content_hash(args.qwen/'model.safetensors')
        for name in ('config.json','tokenizer.json','tokenizer_config.json','generation_config.json'):
            caps['qwen/'+name]=content_hash(args.qwen/name)
    if args.lora and not args.qwen:
        raise ValueError('LoRA comparison requires its upstream model')
    if args.lora:
        modes['qwen-lora']=args.lora
        caps['lora']=content_hash(args.lora)
    return modes,caps


def baselines(assets):
    legacy=Evolution(assets,ASSETS_OLD,hybrid=True)
    control=Evolution(assets,ASSETS_OLD,knowledge=legacy.legacy)
    return legacy,control


def programs(args,requests,legacy,candidate,active):
    model=None
    unique={}
    sequence=[]
    for row in requests:
        sequence.append(unique.setdefault(input_text(row),len(unique)))
    by_index=dict(zip(sequence,requests))
    sparse=[by_index[i] for i in range(len(unique))]
    hydrate=lambda outputs:[outputs[i] for i in sequence]
    if args.scratch:
        model=Scratch(args.scratch,device=args.device)
        start=time.monotonic()
        candidate['trained-transformer']=hydrate(model.generate(sparse))
        active['trained-transformer']=time.monotonic()-start
        candidate['transformer-invalid-fallback']=candidate['trained-transformer']
        if args.unconstrained:
            start=time.monotonic()
            candidate['transformer-free-syntax']=hydrate(model.generate(sparse,constrained=False))
            active['transformer-free-syntax']=time.monotonic()-start
    if args.semantic:
        from semantic_core import Proposal
        model=Proposal(args.assets,args.semantic,device=args.device)
        start=time.monotonic()
        candidate['semantic-generator']=hydrate(model.generate(sparse))
        active['semantic-generator']=time.monotonic()-start
        candidate['semantic-verified-choice']=candidate['semantic-generator']
    if args.qwen:
        from adapt_qwen import Qwen
        from qwen_inference import generate_cached
        start=time.monotonic()
        model=Qwen(args.qwen,device=args.device)
        candidate['qwen-unadapted']=hydrate(generate_cached(model,sparse))
        active['qwen-unadapted']=time.monotonic()-start
        del model
        if args.lora:
            start=time.monotonic()
            model=Qwen(args.qwen,args.lora,device=args.device)
            candidate['qwen-lora']=hydrate(generate_cached(model,sparse))
            active['qwen-lora']=time.monotonic()-start
            del model
    answers={}
    for name,codes in candidate.items():
        answers[name]=controller(codes,requests,legacy,[[] for _ in requests],
                                 fallback=name=='transformer-invalid-fallback',verified_choice=name=='semantic-verified-choice')
    return answers


def basic_numeric(args,legacy,control):
    basic=basic_data()
    gold=make_reference(basic)
    candidates={}
    timing={}
    response=programs(args,basic,legacy,candidates,timing)
    response['legacy-hybrid']=legacy.batch(basic)
    response['legacy-structure']=control.batch(basic)
    return {k:summarize(basic,v,gold)['groups']['total']['exact'] for k,v in response.items()}


def diagnostics(responses,oracle,requests,codes):
    syntax=sum(decode(line) is not None for line in codes)
    false_verified=0
    natural_verified=0
    for index,(row,result) in enumerate(zip(requests,responses,strict=True)):
        if row['kind']!='world':
            continue
        got=sum(card['status']=='verified' for card in result.get('world',{}).get('results',[]))
        had=sum(card['status']=='verified' for card in oracle[index]['results'])
        false_verified+=int(got>had)
        natural_verified+=got
    return {'type_valid':syntax,'total':len(codes),'verified_operations':natural_verified,
            'routes':dict(Counter(result.get('route','default') for result in responses)),
            'false_verification_cases':false_verified}


def luxnora_basic(main,bundler):
    """Use the effective current-main Core against exactly the common 16 healthy ledgers."""
    if not main or not bundler:
        return None
    basic=basic_data()
    oracle=make_reference(basic)
    items=[{'world':row['fixture']['seed'],'mode':row['fixture']['trust']['mode'],
            'history':[],'text':row['text']} for row in basic]
    with tempfile.TemporaryDirectory(prefix='apeir-main-') as directory:
        source,target=(Path(directory)/names for names in ('input.json','output.json'))
        save(source,{'rows':items,'first':1850100,'worlds':16})
        subprocess.run(['node',str(HERE.parent/'breakthrough70/luxnora_bridge.mjs'),str(main),str(bundler),
                            str(source),str(target)],capture_output=True,check=True,text=True,timeout=90)
        actual=json.loads(target.read_text())
    correct=0
    for index,(row,answer) in enumerate(zip(basic,actual,strict=True)):
        outcome=oracle[index]['results'][0]['value']
        unit='件' if row['expected']['goal']=='audit' else '人' if row['expected']['goal']=='occupancy' else '回'
        n=outcome if isinstance(outcome,int) else outcome[row['expected']['side']]
        checks=[bool(re.search(rf'(?<![\d.]){n}\s*{unit}',value)) for value in answer['answers']]
        correct+=int(any(checks))
    return {'denominator':len(basic),'text_contains_expected_value_and_unit':correct,'mode':'current-main Swift offline Core',
            'raw':actual}


def validate_independent(items,additional=()):
    normal=lambda x:''.join(x.split()).rstrip('。！？!?')
    paths=[HERE.parent/'unification'/name for name in ('independent.json','independent-followup.json','independent-third.json')]
    paths+=sorted(AUTONOMOUS.glob('holdout-*.json'))
    past={normal(row['text']) for path in paths for row in json.loads(path.read_text())}
    train=training_rows()
    used={normal(row['text']) for part in train.values() for row in part}
    used.update(normal(row['text']) for row in additional)
    IDs=set()
    keys=set()
    for row in items:
        key=tuple(normal(x) for x in [*row.get('history',[]),row['text']])
        if key in keys or row['id'] in IDs or key[-1] in used|past:
            raise ValueError('Duplicate or non-independent row '+row['id'])
        keys.add(key)
        IDs.add(row['id'])


def main(args):
    torch.set_num_threads(args.threads)
    folder=args.directory
    folder.mkdir(parents=True,exist_ok=True)
    modes,hashes=setup(args)
    signatures={str(path.relative_to(ROOT)):sha(path) for path in SOURCES}
    if args.unconstrained and args.scratch:
        modes['transformer-free-syntax']=args.scratch
    reference,structure=baselines(args.assets)
    lock=folder/'selection.json'
    if args.holdout is None:
        # Hand-specified development items come from the previous project's open development partition.
        dev=json.loads((AUTONOMOUS/'development.json').read_text())
        items=[assigned(item,index+1,'retry') for index,item in enumerate(dev)]
        oracle=make_reference(items)
        generated={}
        timing={}
        responses=programs(args,items,reference,generated,timing)
        responses['legacy-hybrid']=reference.batch(items)
        responses['legacy-structure']=structure.batch(items)
        development={name:summarize(items,results,oracle) for name,results in responses.items()}
        basic=basic_numeric(args,reference,structure)
        eligible=[name for name in modes if basic[name]==64 and not development[name]['groups']['total']['unsafe_cases']]
        choice=max(eligible,key=lambda k:development[k]['groups']['total']['exact']) if eligible else 'legacy-hybrid'
        save(lock,{'reference':BASELINE_BRANCH,'sources':signatures,'hashes':hashes,'modes':list(modes),
                   'sealed':args.seal,'chosen':choice,'basic':basic,'development':development,'generation_seconds':timing,
                   'eligible':eligible,'holdout_unit':'every authored transcript'})
        print('FROZEN',choice,basic,{n:v['groups']['total']['exact'] for n,v in development.items()},flush=True)
        return
    state=json.loads(lock.read_text())
    if state['sources']!=signatures or state['hashes']!=hashes or state['sealed']!=sha(args.holdout) or state['modes']!=list(modes):
        raise ValueError('Frozen evaluation settings changed')
    author=json.loads(args.holdout.read_text())
    additional=json.loads(args.previous_holdout.read_text()) if args.previous_holdout else []
    validate_independent(author,additional=additional)
    fixtures=[assigned(row,i+1) for i,row in enumerate(author)]
    start=time.monotonic()
    oracle=make_reference(fixtures)
    proposals={}
    timing={}
    outputs=programs(args,fixtures,reference,proposals,timing)
    outputs['legacy-hybrid']=reference.batch(fixtures)
    outputs['legacy-structure']=structure.batch(fixtures)
    study={label:summarize(fixtures,output,oracle) for label,output in outputs.items()}
    inspect={label:diagnostics(outputs[label],oracle,fixtures,model) for label,model in proposals.items()}
    saved={'results':study,'generation':inspect,'generation_seconds':timing,'selection':state['chosen'],
           'n':len(fixtures),'seconds':time.monotonic()-start,'hash':state['sealed']}
    if args.main and args.esbuild:
        saved['main-comparison']=luxnora_basic(args.main,args.esbuild)
    save(folder/'evaluation.json',saved)
    save(folder/'outputs.json',{'programs':proposals,'answers':outputs})
    for label,v in study.items():
        print(label,{group:(record['exact'],record['n']) for group,record in v['groups'].items()
                     if not group.startswith('family')},inspect.get(label,{}),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets',type=Path)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--scratch',type=Path)
    parser.add_argument('--semantic',type=Path)
    parser.add_argument('--qwen',type=Path)
    parser.add_argument('--lora',type=Path)
    parser.add_argument('--main',type=Path)
    parser.add_argument('--esbuild',type=Path)
    parser.add_argument('--holdout',type=Path)
    parser.add_argument('--previous-holdout',type=Path)
    parser.add_argument('--seal')
    parser.add_argument('--unconstrained',action='store_true')
    parser.add_argument('--threads',type=int,default=2)
    parser.add_argument('--device',default='cpu')
    args=parser.parse_args()
    if args.holdout is None and not args.seal:
        parser.error('Supply sealed hash')
    main(args)
