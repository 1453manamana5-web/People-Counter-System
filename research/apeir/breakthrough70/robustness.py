"""Select the revised interpreter without using the sealed follow-up cases."""
import argparse
import json
from pathlib import Path
import time

import torch

from data import dump, hash_data, hash_file, norm
from devcheck import load_model, metrics
from evaluation import (
    OLD, basic_check, bridge, intervals, legacy_questions, old, projection, run_world, worlds,
)
from plans import load_questions, serial
from reasoning import Interpreter, Lexicon
from reference_model import ReferencePicker
from research_world import KNOWLEDGE_FILE, WorldExecutor
from scoped_reasoning import ScopedInterpreter

HERE=Path(__file__).resolve().parent
ART=HERE/'artifacts'
CANDIDATES=('legacy-composition','first','scoped','scoped-pointer')
ADOPTABLE=('scoped','scoped-pointer')


class Experiments:
    def __init__(self,assets,onnx):
        from semantic import Ruri

        original=json.loads((ART/'frozen-selection.json').read_text())
        path=ART/(original['candidate']+'.pt')
        self.model, self.saved=load_model(assets,path)
        if original['weights'][original['candidate']]!=hash_file(path):
            raise ValueError('First cycle candidate changed')
        self.threshold=original['threshold']
        self.onnx=onnx
        base=Ruri(onnx)
        self.pointer=ReferencePicker(ART/'reference.pt',base)
        self.signatures={
            'base_weights':hash_file(path), 'pointer':hash_file(ART/'reference.pt'),
            'first_manifest':hash_file(ART/'frozen-selection.json'),
            'legacy_weights':hash_file(OLD/'artifacts/factorized-81.pt'),
            'assets':self.saved['context']['asset_sha256'], 'reference_assets':base.signature,
            'knowledge_sha256':hash_file(KNOWLEDGE_FILE),
            'sources':{name:hash_file(HERE/name) for name in (
                'scoped_reasoning.py','reasoning.py','plans.py','reference_model.py','reference_examples.json',
                'research_world.py','world_data.mjs','devcheck.py','evaluation.py',
                'luxnora_bridge.mjs','development.tsv','robustness.py')},
            'followup_selection_contract':hash_file(ART/'followup-lock.json'),
        }

    def read(self, name, rows):
        if name=='legacy-composition':
            return old(OLD/'artifacts/factorized-81.pt',rows,self.onnx)
        lexicon=Lexicon(self.model,self.threshold)
        if name=='first':
            parser=Interpreter(lexicon)
        else:
            parser=ScopedInterpreter(lexicon,self.pointer if name=='scoped-pointer' else None)
        parser.prepare(rows)
        return [parser.read(row) for row in rows]


def choose(reports):
    eligible=[]
    baseline=reports['legacy-composition']
    for name in ADOPTABLE:
        result=reports[name]
        legacy=[key for key in baseline if key.startswith('old-')]
        if all(result[key]['total']['exact']>=baseline[key]['total']['exact'] for key in legacy) and not any(
            group['total']['wrong_operation_requests'] for group in result.values()
        ):
            eligible.append(name)
    if not eligible:
        return 'legacy-composition'
    return max(eligible,key=lambda name:(
        reports[name]['development']['total']['exact'],
        sum(values['total']['exact'] for values in reports[name].values()),
        -sum(values['total']['unnecessary_question'] for values in reports[name].values()),
    ))


def freeze(args,study):
    splits={'development':load_questions(HERE/'development.tsv'),
            'old-64':legacy_questions(OLD/'independent.json'),
            'old-49':legacy_questions(OLD/'independent-boundary.json')}
    reports={}
    digests={}
    for name in CANDIDATES:
        reports[name]={}
        digests[name]={}
        for split,rows in splits.items():
            plans=study.read(name,rows)
            reports[name][split]=intervals(metrics(rows,plans))
            digests[name][split]=hash_data([serial(plan) for plan in plans])
    selected=choose(reports)
    report={'selection':selected,'eligible_rule':'no erroneous operation request in development or regression; no prior exact score drop',
            'development':reports,'prediction_sha256':digests,'signatures':study.signatures,
            'regression_sha256':{key:hash_file(OLD/key) for key in ('independent.json','independent-boundary.json')}}
    dump(args.protocol,report)
    for name,results in reports.items():
        print(name,{key:group['total'] for key,group in results.items()},flush=True)
    print('selected',selected,flush=True)


def evaluate(args,study):
    start=time.monotonic()
    protocol=json.loads(args.protocol.read_text())
    if study.signatures!=protocol['signatures']:
        raise ValueError('Frozen experiment changed')
    lock=json.loads((ART/'followup-lock.json').read_text())
    if any(hash_file(HERE/name)!=lock[name] for name in ('followup.tsv','protocol.md')):
        raise ValueError('Fixed follow-up cases changed')
    rows=load_questions(HERE/'followup.tsv')
    keys=lambda values:{tuple(map(norm,(*row['history'],row['text']))) for row in values}
    seen=keys(load_questions(HERE/'independent.tsv')) | keys(load_questions(HERE/'development.tsv'))
    for path in ('independent.json','independent-boundary.json'):
        seen |= keys(legacy_questions(OLD/path))
    if keys(rows)&seen:
        raise ValueError('Follow-up overlaps prior material')
    result={}
    runtime=WorldExecutor()
    fixtures=list(worlds(2469200,n=48))
    names=list(CANDIDATES)
    plans={name:study.read(name,rows) for name in CANDIDATES}
    if args.main is not None:
        pack=bridge([dict(row,world=i%16,mode='live') for i,row in enumerate(rows)],args)
        names.append('luxnora-main')
        plans['luxnora-main']=[projection(item) for item in pack]
    for name in names:
        output=plans[name]
        result[name]={'language':intervals(metrics(rows,output)),
                      'prediction_sha256':hash_data([serial(plan) for plan in output]),
                      'failures':[{**row,'expected':serial(row['expected']),'predicted':serial(plan)}
                                  for row,plan in zip(rows,output,strict=True) if plan!=row['expected']]}
        if name in (protocol['selection'],'legacy-composition','luxnora-main'):
            result[name]['projected_world' if name=='luxnora-main' else 'world']=run_world(rows,output,runtime,fixtures)
        if name=='luxnora-main':
            result[name]['operation_proposals']=sum(item['operationProposals'] for item in pack)
        print(name,result[name]['language']['total'],flush=True)
    data={'selection':protocol['selection'],'holdout_sha256':lock['followup.tsv'],'n':len(rows),
          'results':result,'worlds':len(fixtures),'protocol_sha256':hash_file(args.protocol),
          'elapsed_seconds':time.monotonic()-start}
    data['basics']=basic_check(args,lambda values:study.read(protocol['selection'],values),runtime)
    dump(args.output,data)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets',type=Path)
    parser.add_argument('onnx',type=Path)
    parser.add_argument('protocol',type=Path)
    parser.add_argument('--output',type=Path)
    parser.add_argument('--main',type=Path)
    parser.add_argument('--esbuild',type=Path)
    args=parser.parse_args()
    if bool(args.main)!=bool(args.esbuild):
        parser.error('Supply both main archive and esbuild.')
    torch.set_num_threads(1)
    study=Experiments(args.assets,args.onnx)
    if args.output:
        evaluate(args,study)
    else:
        freeze(args,study)
