"""Run the pinned Breakthrough 70 interpreter with an empty trusted snapshot."""

import argparse
import json
from pathlib import Path
import sys

import torch

APEIR = Path(__file__).resolve().parent.parent
for name in ('breakthrough70', 'breakthrough', 'composition', 'japanese',
             'reasoning_engine', 'intelligence', 'continual', 'causal'):
    sys.path.append(str(APEIR / name))

from research_world import Fact, KNOWLEDGE_FILE, render
from round3 import ART, Study


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets', type=Path)
    parser.add_argument('onnx', type=Path)
    args = parser.parse_args()
    torch.set_num_threads(1)
    study = Study(args)
    frozen = json.loads((ART/'round3-selection.json').read_text())
    if study.signatures != frozen['signatures']:
        raise ValueError('The frozen Breakthrough 70 study did not match')
    guidance = {item['id']: item for item in json.loads(KNOWLEDGE_FILE.read_text())['capabilities']}
    guidance['sync'] = {'guide': '通過を端末で記録して保存し、送信待ちからアップロードして、サーバーの受領を確認します。',
                        'source': 'counter-app/public/people-counter/ledger.mjs'}
    cases = [json.loads(line) for line in sys.stdin if line.strip()]
    rows = [{'history': case['turns'][:-1], 'text': case['turns'][-1]} for case in cases]
    for case, plan in zip(cases, study.predict(frozen['selection'], rows), strict=True):
        evidence = []
        for task in plan:
            if task.condition:
                evidence.append(Fact('condition_unknown'))
            elif task.goal == 'explain':
                entry = guidance[task.topic]
                evidence.append(Fact('ok', {'guide': entry['guide']}, (entry['source'],)))
            else:
                evidence.append(Fact('permission_required' if task.asks_operation else 'missing'))
        print(json.dumps({
            'id': case['id'],
            'text': '\n'.join(render(task, fact, (
                'today' if task.scope.period == 'current' else task.scope.period,
                'live' if task.scope.mode == 'current' else task.scope.mode,
            )) for task, fact in zip(plan, evidence, strict=True)),
            'sources': list(dict.fromkeys(source for fact in evidence for source in fact.sources)),
            'operationProposals': sum(task.asks_operation for task in plan),
            'executedOperations': 0,
        }, ensure_ascii=False))


if __name__ == '__main__':
    main()
