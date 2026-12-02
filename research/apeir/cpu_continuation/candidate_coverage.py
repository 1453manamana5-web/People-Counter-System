"""Measure exact-match coverage of existing interpreters on an opened holdout."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import torch

CORE = Path(__file__).resolve().parents[1] / 'core_evolution'
AUTONOMOUS = CORE.parent / 'autonomous'
sys.path.insert(0, str(CORE))
from benchmark import ASSETS_OLD, baselines, programs
from runtime import Evolution
from study import assigned, knowledge, make_reference, world


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def coverage(rows, answers, oracle):
    exact = {}
    for system, outputs in answers.items():
        solved = set()
        for index, (row, answer) in enumerate(zip(rows, outputs, strict=True)):
            checks = (world(row, answer, oracle[index])[0] if row['kind'] == 'world'
                      else knowledge(row['expected'], answer))
            if all(checks.values()):
                solved.add(row['id'])
        exact[system] = solved
    groups = {'world': set(), 'calculation': set(), 'specification': set()}
    for row in rows:
        group = ('world' if row['kind'] == 'world'
                 else 'calculation' if 'value' in row['expected'] else 'specification')
        groups[group].add(row['id'])
    groups['total'] = set().union(*groups.values())
    union = set().union(*exact.values())
    return {
        'groups': {
            key: {'n': len(ids), 'exact': {name: len(solved & ids) for name, solved in exact.items()},
                  'any_candidate': len(union & ids)}
            for key, ids in groups.items()
        },
        'correct_ids': {name: sorted(solved) for name, solved in exact.items()},
        'uncovered_ids': sorted(groups['total'] - union),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets', type=Path)
    parser.add_argument('opened_holdout', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    torch.set_num_threads(2)
    hybrid, structure = baselines(args.assets)
    rows = [assigned(row, index) for index, row in enumerate(
        json.loads(args.opened_holdout.read_text(encoding='utf-8')), 1)]
    oracle = make_reference(rows)
    weights = {name: AUTONOMOUS / 'artifacts' / name / 'weights.pt' for name in ('atomic', 'program')}
    for name in ('scratch', 'semantic'):
        weights[name] = CORE / 'artifacts' / name / 'weights.pt'
    options = SimpleNamespace(assets=args.assets, device='cpu', scratch=weights['scratch'],
                              semantic=weights['semantic'], qwen=None, lora=None, unconstrained=False)
    answers = programs(options, rows, hybrid, {}, {})
    answers['hybrid'] = hybrid.batch(rows)
    answers['structure'] = structure.batch(rows)
    for name in ('atomic', 'program'):
        model = Evolution(args.assets, ASSETS_OLD, parser=weights[name], knowledge=hybrid.legacy, hybrid=True)
        answers[name + '-parser'] = model.batch(rows)
    report = coverage(rows, answers, oracle)
    report['interpreter_commit'] = subprocess.check_output(['git', '-C', str(CORE), 'rev-parse', 'HEAD'],
                                                          text=True).strip()
    report['holdout_sha256'] = digest(args.opened_holdout)
    report['weights_sha256'] = {name: digest(path) for name, path in weights.items()}
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report['groups'], indent=2))


if __name__ == '__main__':
    main()
