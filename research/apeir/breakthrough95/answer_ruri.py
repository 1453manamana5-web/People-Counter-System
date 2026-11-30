"""Feed local Ruri document similarities into the same source-grounded answerer."""

import argparse
import json
from pathlib import Path
import subprocess
import sys

from train_ruri_scores import score_queries


HERE = Path(__file__).resolve().parent


def run_node(rows, *options):
    payload = ''.join(json.dumps(row, ensure_ascii=False)+'\n' for row in rows)
    output = subprocess.run(['node', str(HERE/'answer.mjs'), *options], input=payload,
                            text=True, capture_output=True, check=True, timeout=120).stdout
    return [json.loads(line) for line in output.splitlines()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets', type=Path)
    args = parser.parse_args()
    rows = [json.loads(line) for line in sys.stdin if line.strip()]
    queries = run_node(rows, '--queries')
    unique = list(dict.fromkeys(q for row in queries for q in row['queries']))
    if unique:
        knowledge = json.loads((HERE/'app_knowledge.json').read_text())
        topic_scores, fact_scores, _ = score_queries(unique, knowledge, args.assets)
        topics = [topic['id'] for topic in knowledge['topics']]
        all_scores = {
            query: {topic: {'score': float(score), 'facts': [float(fact) for fact in facts]}
                    for topic, score, facts in zip(topics, scores, per_fact, strict=True)}
            for query, scores, per_fact in zip(unique, topic_scores,
                ([values[position] for values in fact_scores] for position in range(len(unique))), strict=True)
        }
        for row, request in zip(rows, queries, strict=True):
            row['semantics'] = {q: all_scores[q] for q in request['queries']}
    for result in run_node(rows, '--semantic-scores'):
        print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
