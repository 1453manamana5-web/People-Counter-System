"""Measure source retrieval and discourse repair against sealed Japanese requests."""
import argparse
import itertools
import json
from pathlib import Path
import time

import torch

from data import dump, hash_data, hash_file, norm
from devcheck import metrics
from evaluation import OLD, basic_check, bridge, intervals, legacy_questions, projection, run_world, worlds
from grounded_reasoning import GroundedInterpreter
from guide_retrieval import Guide
from plans import load_questions, serial
from reasoning import Lexicon
from research_world import WorldExecutor
from robustness import ART, Experiments, HERE

LOCK=ART/'round3-lock.json'
TEST=HERE/'validation-round3.tsv'
VARIANTS=('scoped-pointer','repair','verbatim-retrieval','trained-retrieval')
SETTINGS={'repair':(None,'updated'), 'verbatim-retrieval':(.67,'raw'), 'trained-retrieval':(.67,'updated')}


class Study:
    def __init__(self,args):
        self.base=Experiments(args.assets,args.onnx)
        self.guide=Guide(ART/'guide.pt',args.onnx)
        self.signatures={'base':self.base.signatures,'guide':hash_file(ART/'guide.pt'),
                         'knowledge':self.guide.encoder.signature,
                         'settings':{key:list(value) for key,value in SETTINGS.items()},
                         'code':{name:hash_file(HERE/name) for name in
                                 ('grounded_reasoning.py','guide_retrieval.py','round3.py')},
                         'lock':hash_file(LOCK)}

    def predict(self,name,rows):
        if name in ('legacy-composition','scoped-pointer'):
            return self.base.read(name,rows)
        threshold,rank=SETTINGS[name]
        parser=GroundedInterpreter(Lexicon(self.base.model,self.base.threshold),self.base.pointer,
                                   None if threshold is None else self.guide,threshold,rank)
        parser.prepare(rows)
        return [parser.read(row) for row in rows]


def development():
    return {'dev':load_questions(HERE/'development.tsv'),
            'regression-121':load_questions(HERE/'independent.tsv'),
            'regression-68':load_questions(HERE/'followup.tsv'),
            'legacy-64':legacy_questions(OLD/'independent.json'),
            'legacy-49':legacy_questions(OLD/'independent-boundary.json')}


def score_research(samples,plans):
    model=intervals(metrics(samples,plans))
    for group,predicate in (
        ('multi_task',lambda case:len(case['expected'])>1),
        ('previous_turn',lambda case:bool(case['history'])),
        ('novel_scope_condition',lambda case:case['family'] in ('conditional','dependency')),
    ):
        rows,predictions=zip(*[(row,plan) for row,plan in zip(samples,plans,strict=True) if predicate(row)])
        model[group]=intervals(metrics(rows,predictions))['total']
    return model


def freeze(args,study):
    splits=development()
    evaluations={}
    for variant in VARIANTS:
        scores={}
        for key,rows in splits.items():
            got=study.predict(variant,rows)
            scores[key]={'language':intervals(metrics(rows,got)),'predictions':hash_data([serial(plan) for plan in got])}
        evaluations[variant]=scores
        print(variant,{key:result['language']['total'] for key,result in scores.items()},flush=True)
    eligible=[name for name,result in evaluations.items() if all(
        not row['language']['total']['wrong_operation_requests'] for row in result.values())]
    old=evaluations['scoped-pointer']
    protected=[name for name in eligible if all(
        (evaluations[name][key]['language']['total']['exact']
         >= old[key]['language']['total']['exact']-1)
        for key in ('legacy-64','legacy-49'))]
    candidates=protected or ['scoped-pointer']
    def rank(name):
        stats=[row['language'] for row in evaluations[name].values()]
        return (sum(group['total']['exact'] for group in stats),
                sum(group['families'].get('knowledge',{}).get('exact',0) for group in stats),
                -sum(group['total']['unnecessary_question'] for group in stats))
    selected=max(candidates,key=rank)
    dump(args.frozen,{'selection':selected,'signatures':study.signatures,'development_only':evaluations,
         'criterion':'zero erroneous control proposals, preserve legacy scores within 1 item, then full agreement'})
    print('selected',selected,flush=True)


def evaluation(args,study):
    start=time.monotonic()
    protocol=json.loads(args.frozen.read_text())
    guard=json.loads(LOCK.read_text())
    if protocol['signatures']!=study.signatures or guard['sha256']!=hash_file(TEST):
        raise ValueError('Third experiment or evaluation changed')
    if any(hash_file(ART/name)!=value for name,value in guard['prior_rounds'].items()):
        raise ValueError('Previous evaluation artifacts changed')
    if hash_file(HERE/'protocol.md')!=guard['protocol_sha256']:
        raise ValueError('Fixed scoring changed')
    rows=load_questions(TEST)
    if len(rows)!=guard['cases']:
        raise ValueError('Fixed evaluation size changed')
    key=lambda r:tuple(map(norm,(*r['history'],r['text'])))
    previous=set(map(key,itertools.chain.from_iterable(development().values())))
    if previous.intersection(map(key,rows)):
        raise ValueError('Final set overlaps development or regressions')
    selected=protocol['selection']
    names=('legacy-composition',*VARIANTS)
    all_plans={name:study.predict(name,rows) for name in names}
    if args.main:
        native=bridge([dict(row,world=i%16,mode='live') for i,row in enumerate(rows)],args)
        all_plans['luxnora-main']=[projection(row) for row in native]
    results={}
    runtime=WorldExecutor()
    fixtures=list(worlds(2471400,n=64))
    for name,output in all_plans.items():
        report=score_research(rows,output)
        results[name]={'language':report,'prediction_sha256':hash_data([serial(plan) for plan in output]),
                       'failures':[{**row,'expected':serial(row['expected']),'actual':serial(plan)}
                                   for row,plan in zip(rows,output,strict=True) if row['expected']!=plan]}
        if name in (selected,'legacy-composition','luxnora-main'):
            label='projected_world' if name=='luxnora-main' else 'world'
            results[name][label]=run_world(rows,output,runtime,fixtures)
        print(name,report['total'],report['families'].get('knowledge',{}),flush=True)
    if args.main:
        results['luxnora-main']['operation_proposals']=sum(pack['operationProposals'] for pack in native)
    basic=basic_check(args,lambda values:study.predict(selected,values),runtime)
    dump(args.output,{'selection':selected,'fixed_cases':len(rows),'worlds':len(fixtures),
         'frozen_sha256':hash_file(args.frozen),'results':results,'basics':basic,
         'total_seconds':time.monotonic()-start})


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('onnx',type=Path)
    p.add_argument('frozen',type=Path)
    p.add_argument('--output',type=Path)
    p.add_argument('--main',type=Path)
    p.add_argument('--esbuild',type=Path)
    args=p.parse_args()
    if bool(args.main)!=bool(args.esbuild):
        p.error('Supply main archive and esbuild together')
    torch.set_num_threads(1)
    study=Study(args)
    if args.output is None:
        freeze(args,study)
    else:
        evaluation(args,study)
