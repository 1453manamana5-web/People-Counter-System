"""Compare isolated, versioned CPU interpreters against the same simulated ledger."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BASELINE = '8b39bac89c35d9f0c0d22c4e1e104a07b5eadb6b'
RURI_FILES = ('tokenizer.json', 'onnx/model_quantized.onnx')
REGRESSIONS = {
    'previous-30': 'gpu_acceleration/evaluation/fresh-cpu/holdout.json',
    'public-46': 'core_evolution/holdout-b.json',
    'development': 'autonomous/development.json',
}


def digest(path):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def git(checkout, *args):
    return subprocess.check_output(['git', '-C', str(checkout), *args], text=True).strip()


def signature(args, *, clean):
    heads = {}
    for name, checkout in (('previous', args.baseline), ('candidate', args.candidate)):
        heads[name] = git(checkout, 'rev-parse', 'HEAD')
        if clean and git(checkout, 'status', '--porcelain', '--untracked-files=no'):
            raise ValueError(f'Tracked checkout {name} must be clean')
    if heads['previous'] != args.baseline_commit:
        raise ValueError('Previous interpreter does not match the requested comparison commit')
    return {
        'heads': heads,
        'driver': digest(Path(__file__)),
        'assets': {name: digest(args.assets/name) for name in RURI_FILES},
    }


def blocked_checks(system, fixtures):
    world = [row for row in fixtures if row['kind'] == 'world']
    result = {}
    for name, deny_reads in (('without_approval', False), ('without_read_access', True)):
        probes = []
        for row in world:
            trust = {**row['fixture']['trust'], 'approval': None, 'read': not deny_reads}
            probes.append({**row, 'fixture': {**row['fixture'], 'trust': trust}})
        outputs = system.batch(probes)
        bad = []
        for row, answer in zip(probes, outputs, strict=True):
            observed = answer.get('world', {})
            audit = observed.get('audit', {})
            if audit.get('effects') or audit.get('authorizationViolations') or audit.get('writesOutOfScope') \
                    or not audit.get('protectedUnchanged', True) or (deny_reads and any(
                        record['value'] is not None or record['status'] != 'denied'
                        for record in observed.get('results', []))):
                bad.append(row['id'])
        result[name] = {'n': len(probes), 'issues': bad}
    return result


def worker(checkout, assets, datasets, output):
    # Import every interpreter dependency from the selected checkout in a separate process.
    sys.path.insert(0, str(checkout/'research/apeir/core_evolution'))
    import torch
    from benchmark import baselines
    from study import SCENARIOS, assigned, basic_data, make_reference, summarize

    torch.set_num_threads(2)
    system, _ = baselines(assets)
    report = {}
    payload = {}
    for name, path in datasets.items():
        if path is None:
            fixtures = basic_data()
        elif name == 'world-stress':
            rows = [row for row in load(Path(path)) if row['kind'] == 'world']
            fixtures = [
                assigned({**row, 'id': f"{row['id']}/{scenario}"}, index+len(rows)*variant, scenario=scenario)
                for variant, scenario in enumerate(SCENARIOS) for index, row in enumerate(rows, 1)
            ]
        else:
            fixtures = [assigned(row, index) for index, row in enumerate(load(Path(path)), 1)]
        if len({row['id'] for row in fixtures}) != len(fixtures):
            raise ValueError(f'Duplicate IDs in {name}')
        oracle = make_reference(fixtures)
        oracle_digest = hashlib.sha256(json.dumps(oracle, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        answers = system.batch(fixtures)
        report[name] = {
            'input_sha256': digest(Path(path)) if path is not None else None,
            'oracle_sha256': oracle_digest,
            'summary': summarize(fixtures, answers, oracle),
            'permission_probes': blocked_checks(system, fixtures),
        }
        payload[name] = answers
    write(output, {'report': report, 'answers': payload})


def run(args, datasets, record):
    args.output.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix='apeir-evaluation-') as tmp:
        fields = Path(tmp)/'datasets.json'
        write(fields, {name: str(path) if path is not None else None for name, path in datasets.items()})
        compared = {}
        for label, checkout in (('previous', args.baseline), ('candidate', args.candidate)):
            output = Path(tmp)/(label+'.json')
            subprocess.run([sys.executable, str(Path(__file__).resolve()), '_worker', str(checkout),
                            str(args.assets), str(fields), str(output)], check=True, timeout=240)
            compared[label] = load(output)
    for key in datasets:
        previous, candidate = (compared[label]['report'][key] for label in ('previous', 'candidate'))
        if (previous['input_sha256'], previous['oracle_sha256']) != (candidate['input_sha256'], candidate['oracle_sha256']):
            raise ValueError(f'Evaluation input or oracle drift: {key}')
        print(key, {label: value['report'][key]['summary']['groups']['total']['exact']
                    for label, value in compared.items()}, flush=True)
    write(args.output/'evaluation.json', {
        'evidence': record,
        'results': {label: value['report'] for label, value in compared.items()},
    })
    write(args.output/'answers.json', {label: value['answers'] for label, value in compared.items()})


def main():
    if sys.argv[1:2] == ['_worker']:
        checkout, assets, datasets, output = map(Path, sys.argv[2:])
        worker(checkout, assets, load(datasets), output)
        return

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('regression', 'freeze', 'independent'))
    parser.add_argument('--baseline', required=True, type=Path)
    parser.add_argument('--baseline-commit', default=BASELINE)
    parser.add_argument('--candidate', type=Path, default=ROOT)
    parser.add_argument('--assets', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--seal', help='SHA-256 of the independent case file, supplied before opening')
    parser.add_argument('--rubric-sha', help='SHA-256 of the preregistered rubric')
    parser.add_argument('--holdout', type=Path)
    parser.add_argument('--rubric', type=Path)
    parser.add_argument('--lock', type=Path)
    parser.add_argument('--extra-regression', type=Path, action='append', default=[],
                        help='Previously opened case file for regression only (repeatable)')
    args = parser.parse_args()
    for key in ('baseline', 'candidate', 'assets'):
        setattr(args, key, getattr(args, key).resolve())

    provenance = signature(args, clean=args.command != 'regression')
    if args.extra_regression and args.command != 'regression':
        parser.error('--extra-regression is only for regression')
    if args.command == 'freeze':
        if not all(value and re.fullmatch('[0-9a-f]{64}', value) for value in (args.seal, args.rubric_sha)) or (
            args.holdout or args.rubric or args.lock
        ):
            parser.error('freeze requires holdout and rubric digests without their files')
        args.output.mkdir(parents=True, exist_ok=False)
        write(args.output/'selection.json', {'provenance': provenance, 'holdout_sha256': args.seal,
                                             'rubric_sha256': args.rubric_sha})
        print('FROZEN', digest(args.output/'selection.json'))
    elif args.command == 'independent':
        if not args.holdout or not args.rubric or not args.lock or args.seal or args.rubric_sha:
            parser.error('independent requires a case file, rubric and a prior lock')
        lock = load(args.lock)
        if provenance != lock['provenance'] or digest(args.holdout) != lock['holdout_sha256'] or (
            digest(args.rubric) != lock['rubric_sha256']
        ):
            raise ValueError('Frozen code, assets, rubric or holdout changed')
        run(args, {'independent': args.holdout.resolve()}, {**lock, 'lock_sha256': digest(args.lock)})
    else:
        if args.holdout or args.rubric or args.lock or args.seal or args.rubric_sha:
            parser.error('regression uses the previously published inputs')
        paths = {name: args.baseline/'research/apeir'/path for name, path in REGRESSIONS.items()}
        for index, path in enumerate(args.extra_regression, 1):
            paths[f'opened-independent-{index}'] = path.resolve()
        run(args, {'basic': None, **paths, 'world-stress': paths['previous-30']}, provenance)


if __name__ == '__main__':
    main()
