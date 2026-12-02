"""Select an ensemble of frozen CPU planning heads on development data."""
import argparse
from itertools import product
from pathlib import Path
import sys

import torch

from factorized_core import (CORE, COLUMNS, ROUTES, CacheEncoder, data_and_inputs, hard_decode,
                             fixtures, load, next_chars, sha, tensor_rows, validation, write, controller)


@torch.inference_mode()
def logits(models, table, indices):
    for model in models:
        model.eval()
    return [[model(table, block) for model in models] for block in indices.split(256)]


def beam_decode(headers, fields):
    columns = [field.tolist() for field in fields]
    for index, route in enumerate(headers.argmax(1).tolist()):
        label = ROUTES[route]
        if not label.startswith('W'):
            yield label
            continue
        beam = [(0.0, 'W')]
        for slot in range(int(label[1:])):
            if slot:
                beam = [(score, plan+';') for score, plan in beam]
            for field, symbols in enumerate(COLUMNS):
                scores = columns[field][index][slot]
                proposals = []
                for score, plan in beam:
                    allowed = next_chars(plan)
                    proposals.extend((score + scores[i], plan + token)
                                     for i, token in enumerate(symbols) if token in allowed)
                beam = sorted(proposals, reverse=True)[:4]
        yield beam[0][1]


def decode_blocks(blocks, weights, decoder=hard_decode):
    for block in blocks:
        active = [(weight, head, fields) for weight, (head, fields) in zip(weights, block, strict=True) if weight]
        header = sum(weight * head for weight, head, _ in active)
        columns = tuple(sum(weight * fields[i] for weight, _, fields in active)
                        for i in range(len(active[0][2])))
        yield from decoder(header, columns)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets', type=Path)
    parser.add_argument('embeddings', type=Path)
    parser.add_argument('audited_data', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('checkpoints', type=Path, nargs=3)
    parser.add_argument('--regression', type=Path, action='append', default=[])
    args = parser.parse_args()
    torch.set_num_threads(2)
    encoder = CacheEncoder(args.assets)
    _, dev, table, _, dev_x = data_and_inputs(args, encoder)
    models = [load(path, encoder) for path in args.checkpoints]
    choices = [weights for weights in product(range(5), repeat=len(models)) if sum(weights) == 4]
    values = logits(models, table, dev_x)
    scores = [(weights, validation(dev, list(decode_blocks(values, weights)))) for weights in choices]
    weights, greedy_score = max(scores, key=lambda row: (row[1]['all']['exact'], row[0][1], row[0][0]))
    beam_score = validation(dev, list(decode_blocks(values, weights, beam_decode)))
    decoder = beam_decode if beam_score['all']['exact'] > greedy_score['all']['exact'] else hard_decode
    args.output.mkdir(parents=True, exist_ok=False)
    write(args.output/'selection.json', {
        'checkpoints': [sha(path) for path in args.checkpoints],
        'evaluator_sha256': sha(Path(__file__)),
        'dev_sha256': sha(args.audited_data/'dev.jsonl'),
        'selected_weights': weights,
        'selected_decoder': decoder.__name__,
        'beam_development': beam_score,
        'development': [{'weights': w, 'score': score} for w, score in scores],
    })
    sys.path.insert(0, str(CORE))
    from benchmark import baselines
    from study import assigned, basic_data, make_reference, summarize
    import json

    legacy, _ = baselines(args.assets)
    for path, name in [(None, 'basic'), *((path, path.stem) for path in args.regression)]:
        rows = basic_data() if path is None else [
            assigned(item, i) for i, item in enumerate(json.loads(path.read_text()), 1)
        ]
        oracle = make_reference(rows)
        table, (indices,), _ = fixtures(encoder, rows)
        values = logits(models, table, tensor_rows(indices))
        candidates = {'legacy': legacy.batch(rows)}
        for label, combination in (('original', (0, 4, 0)), ('extended', (0, 0, 4)), ('ensemble', weights)):
            programs = list(decode_blocks(values, combination, decoder if label == 'ensemble' else hard_decode))
            candidates[label] = controller(programs, rows, legacy, [[] for _ in rows])
            candidates[label+'-guarded'] = controller(programs, rows, legacy, [[] for _ in rows], verified_choice=True)
        results = {label: summarize(rows, answers, oracle) for label, answers in candidates.items()}
        write(args.output/(name+'.json'), {'sha256': sha(path) if path else None, 'results': results})
        print(name, {label: result['groups']['total']['exact'] for label, result in results.items()}, flush=True)


if __name__ == '__main__':
    main()
