"""Ask the frozen research representative about one synthetic event."""
import argparse
from dataclasses import asdict
import json
from pathlib import Path

import torch

from evaluation import worlds
from plans import serial
from research_world import WorldExecutor
from round3 import ART, Study


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('text')
    p.add_argument('--history',action='append',default=[])
    p.add_argument('--assets',type=Path,required=True)
    p.add_argument('--onnx',type=Path,required=True)
    p.add_argument('--seed',type=int,default=3102500)
    p.add_argument('--mode',choices=('test','live'),default='live')
    p.add_argument('--deny-reads',action='store_true')
    args=p.parse_args()
    if not 1<=args.seed<100_000_000:
        p.error('Synthetic seed out of range')
    torch.set_num_threads(1)
    protocol=json.loads((ART/'round3-selection.json').read_text())
    study=Study(args)
    if study.signatures!=protocol['signatures']:
        raise ValueError('Frozen research artifacts changed')
    row={'history':args.history[-4:],'text':args.text}
    plan,=study.predict(protocol['selection'],[row])
    _,profile,frames,fixture=next(worlds(args.seed,1))
    output=WorldExecutor().execute(plan,frames,fixture,mode=args.mode,permitted=not args.deny_reads)
    print(json.dumps({'research_representative':protocol['selection'],'synthetic_world':profile,
        'plan':serial(plan), 'trace':output['trace'], 'facts':[asdict(fact) for fact in output['facts']],
        'answer':output['answer'] or '対象、目的、または必要な条件を確認してください。',
        'executed_operations':output['executed_operations']},ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
