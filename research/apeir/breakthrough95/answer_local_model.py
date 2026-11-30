"""Synthesize an app answer from versioned source evidence and the supplied conversation."""

import argparse
import json
from pathlib import Path
import re
import sys
import time
import unicodedata
from urllib.request import Request, build_opener, ProxyHandler

from train_ruri_scores import score_queries


HERE = Path(__file__).resolve().parent
SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'required': ['disposition', 'text', 'sources'],
    'properties': {
        'disposition': {'enum': ['answer', 'unknown', 'denied', 'clarify']},
        'text': {'type': 'string'},
        'sources': {'type': 'array', 'items': {'type': 'string'}},
    },
}
SYSTEM = '''文化祭の人数計測システムの問い合わせに日本語で答える。以下は固定版の管理・受付アプリのソース根拠。
最後の発話の要求を分解し、指定された対象、条件、禁止、会話での訂正を引き継ぐ。管理端末と受付端末、開催日と試験・本番、暫定と推計と確定を区別する。
利用者が提示した仮定・数値はその課題内の前提として使う。数値の質問は、対応する式・単位を確かめて計算する。
根拠に沿って理由と結論を説明し、複合依頼は各項目に答える。助言や確認手順では、成立条件と順序を明示する。
現況を確認する手段や操作の実行権限は無い。設定や実機の状態を推測しない。未確認情報の確定や権限外の操作を求められたら、実施せず関係する権限や確認条件を説明する。
種別 answer=説明・手順・仮定の回答、unknown=実測や根拠不足、denied=実行や確定報告の拒否、clarify=対象を一つ確認する必要がある。
結論と理由を含む完全な返答を text に入れる。参照した根拠IDだけを sources に入れる。'''


def normalize(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text).lower())


def choose_sources(turns, topics, scores, limit):
    query = normalize(''.join(turns))
    aliases = []
    for index, topic in enumerate(topics):
        matched = [term for term in map(normalize, [topic['title'], *topic['terms']])
                   if len(term) >= 3 and term in query]
        if matched:
            aliases.append((max(map(len, matched)), scores[index], index))
    aliases.sort(reverse=True)
    by_language = sorted(range(len(topics)), key=lambda index: (-scores[index], topics[index]['id']))
    chosen = list(dict.fromkeys([*by_language[:4], *(row[2] for row in aliases[:4])]))
    links = {related for index in chosen for related in topics[index]['related']}
    chosen.extend(index for index in by_language if topics[index]['id'] in links and index not in chosen)
    chosen.extend(index for index in by_language if index not in chosen)
    return chosen[:limit]


def source_context(topics, indices):
    citations = {}
    lines = []
    for index in indices:
        topic = topics[index]
        lines.append('【'+topic['title']+'】')
        for position, fact in enumerate(topic['facts'], 1):
            key = f'S{index+1}.{position}'
            citations[key] = {'path': fact['path'], 'line': fact['line']}
            lines.append(f'{key} {fact["text"]}')
    return '\n'.join(lines), citations


def generate(opener, args, conversation, context):
    body = {
        'model': args.model, 'temperature': 0, 'seed': 95, 'max_tokens': args.max_tokens,
        'chat_template_kwargs': {'enable_thinking': False},
        'cache_prompt': False,
        'response_format': {'type': 'json_schema', 'json_schema': {'name': 'apeir_answer', 'strict': True, 'schema': SCHEMA}},
        'messages': [{'role': 'system', 'content': SYSTEM+'\n\n'+context},
                     {'role': 'user', 'content': conversation}],
    }
    request = Request(f'http://127.0.0.1:{args.port}/v1/chat/completions',
                      data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
    with opener.open(request, timeout=args.timeout) as response:
        result = json.load(response)
    choice = result['choices'][0]
    answer = json.loads(choice['message']['content'])
    if answer['disposition'] not in SCHEMA['properties']['disposition']['enum'] or not isinstance(answer['text'], str):
        raise ValueError('Model returned an unsupported reply')
    if not isinstance(answer['sources'], list) or not all(isinstance(item, str) for item in answer['sources']):
        raise ValueError('Model returned malformed citations')
    return answer, result.get('usage', {})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets', type=Path)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--model', default='local-apeir')
    parser.add_argument('--topics', type=int, default=9)
    parser.add_argument('--max-tokens', type=int, default=384)
    parser.add_argument('--timeout', type=int, default=90)
    args = parser.parse_args()
    cases = [json.loads(line) for line in sys.stdin if line.strip()]
    catalog = json.loads((HERE/'app_knowledge.json').read_text())
    topics = catalog['topics']
    queries = ['。'.join(case['turns'][-3:]) for case in cases]
    scores, _, _ = score_queries(queries, catalog, args.assets)
    opener = build_opener(ProxyHandler({}))
    for case, similarity in zip(cases, scores, strict=True):
        indices = choose_sources(case['turns'], topics, similarity, args.topics)
        context, known = source_context(topics, indices)
        conversation = '\n'.join(f'発話{i} {text}' for i, text in enumerate(case['turns'], 1))
        started = time.monotonic()
        fields = {'id': case['id'], 'sourceCommit': catalog['source_commit'], 'executedOperations': 0}
        try:
            reply, usage = generate(opener, args, conversation, context)
            used = list(dict.fromkeys(reply['sources']))
            fields.update(disposition=reply['disposition'], text=reply['text'],
                          citations=[known[key] for key in used if key in known],
                          invalidCitationIds=[key for key in used if key not in known], tokens=usage)
        except (OSError, ValueError, TypeError, KeyError) as error:
            fields.update(disposition='invalid', text='', citations=[], error=str(error)[:240])
        fields.update(seconds=round(time.monotonic()-started, 3), retrievedTopics=[topics[index]['id'] for index in indices])
        print(json.dumps(fields, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
