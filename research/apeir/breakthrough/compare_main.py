"""Score the same available-ledger cases as the actual current-main Luxnora Core."""
import argparse
from collections import Counter
import json
from pathlib import Path

import numpy as np
import torch

from benchmark import infer_file
from contract import Goal
from dataclasses import asdict
from executor import Executor
from experiment import write
from program_model import file_hash
from semantic import Ruri


def main(args):
    torch.set_num_threads(2)
    fixture=json.loads(args.input.read_text())
    text=sorted({row['text'] for row in fixture})
    rows=[{'text':query,'history':[],'expected':[]} for query in text]
    results=infer_file(args.candidate,rows,Ruri(args.assets))
    plans=dict(zip(text,results,strict=True))
    app=Executor()
    totals={}
    summaries=[]
    frames=np.ones((8,23),dtype=np.float32)
    for row in fixture:
        task=asdict(Goal(**row['task']))
        result=app.solve(plans[row['text']],frames,row['fixture'],current_mode=row['mode'])
        expected=output=None
        if result['results']:
            expected=next((item for item in result['results'] if item['task']['goal']==task['goal']),None)
        if expected is not None:
            output=expected['value']
            if isinstance(output,dict):
                output=output.get(task['side'])
        apeir_ok=output==row['expected'] and result['control_operations']==0
        total=totals.setdefault(row['type'],Counter())
        total.update(n=1,luxnora_correct=row['luxnora']['correct'],apeir_correct=apeir_ok)
        summaries.append({'index':row['index'],'text':row['text'],'mode':row['mode'],'expected':row['expected'],
                          'luxnora':row['luxnora'],'apeir':{'value':output,'correct':apeir_ok,'answer':result['answer']}})
    write(args.output,{'main':args.main,'candidate_sha256':file_hash(args.candidate),
                        'distinct_queries':len(text),'synthetic_trials':len(fixture),'by_query':totals,'rows':summaries})
    print(totals)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('input',type=Path)
    p.add_argument('candidate',type=Path)
    p.add_argument('assets',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--main',required=True)
    main(p.parse_args())
