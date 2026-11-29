"""Training-only reuse of archived, synthetic Luxnora and Apeir examples."""
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import random
import re
import unicodedata

HERE = Path(__file__).resolve().parent
PREVIOUS = HERE.parent / 'breakthrough'
GUIDES = ('event.create', 'event.schedule', 'event.lifecycle', 'mode', 'station.pair', 'station.health',
          'station.offline', 'station.setup', 'station.vision', 'records', 'records.edit',
          'analysis.summary', 'analysis.range', 'analysis.compare', 'analysis.forecast',
          'data.export', 'data.restore', 'access', 'sync')
LABELS = ('outside', 'count', 'count_in', 'count_out', 'occupancy', 'dwell', 'audit', 'integrity',
          'diagnose', 'recover', 'operate', 'compare', *(f'explain:{key}' for key in GUIDES))


def norm(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text).strip())


def hash_file(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def hash_data(data):
    value = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(value.encode()).hexdigest()


def dump(path, data):
    staging = path.with_suffix('.tmp')
    staging.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n')
    staging.replace(path)


def atomic(source):
    additions = json.loads((HERE/'examples.json').read_text())
    previous = json.loads((PREVIOUS/'language.json').read_text())
    inputs = {}
    for key, path in [('v41', 'research/japanese-intent/corpus.json'),
                      ('v50', 'research/application-language/corpus.json'),
                      ('v52', 'research/luxnora-v52/data/train.jsonl.gz')]:
        inputs[key] = source/path
    holdout = defaultdict(set)
    choices = defaultdict(dict)
    for label, texts in additions['validation'].items():
        for text in texts:
            holdout[norm(text)].add(label)
    for label, texts in previous['validation'].items():
        if label in ('diagnose','dwell','occupancy','compare','recover','operate','outside'):
            for text in texts:
                holdout[norm(text)].add(label)
    for label, texts in additions['train'].items():
        for text in texts:
            choices[norm(text)][label] = 'authored'
    for label, texts in previous['train'].items():
        if label=='count':
            label_map=lambda text: 'count_in' if re.search(r'入場|来場|来た|入った',text) else 'count_out' if '退場' in text and '入退場' not in text else 'count'
        elif label=='audit':
            label_map=lambda text:'audit' if re.search(r'未同期|未送信|送信待ち|同期漏れ',text) else 'integrity'
        elif label=='explain':
            # Existing purpose label does not tell us which detail is requested.
            continue
        else:
            label_map=lambda text:label
        for text in texts:
            choices[norm(text)][label_map(text)] = 'apeir'
    v41 = {'entries':'count_in', 'exits':'count_out','occupancy':'occupancy','stations':'diagnose','issues':'integrity'}
    for key, texts in json.loads(inputs['v41'].read_text())['train'].items():
        for text in texts:
            if key in v41:
                choices[norm(text)][v41[key]] = 'luxnora-v41'
    for key, texts in json.loads(inputs['v50'].read_text())['train'].items():
        for text in texts:
            if key in ('mode','event.create','station.pair','station.offline'):
                choices[norm(text)]['explain:'+key] = 'luxnora-v50'
    v52 = defaultdict(list)
    with gzip.open(inputs['v52'],'rt') as stream:
        for line in stream:
            row = json.loads(line)
            raw = norm(row['text'])
            intent = row['expected']['intent']
            if intent=='guide' and len(row['expected']['capabilities'])==1:
                label = 'explain:'+row['expected']['capabilities'][0]
            elif intent in ('count','compare','outside','health'):
                if intent=='count':
                    if not re.search(r'入場|退場|滞在|来場|通過|人数|何人',raw):
                        continue
                    label = ('occupancy' if '滞在' in raw else 'count_in' if re.search(r'入場|来場',raw) else
                             'count_out' if '退場' in raw else 'count')
                elif intent=='health':
                    label = 'audit' if '未同期' in raw else 'diagnose'
                else:
                    label=intent
            else:
                continue
            if label in LABELS:
                v52[label].append(raw)
    rng = random.Random(913)
    for label, texts in sorted(v52.items()):
        distinct=sorted(set(texts))
        for text in rng.sample(distinct,min(len(distinct),100)):
            choices[text].setdefault(label,'luxnora-v52')
    train=[]
    for text, labels in sorted(choices.items()):
        if text not in holdout and len(labels)==1:
            label, origin = next(iter(labels.items()))
            train.append({'text':text,'label':label,'origin':origin})
    validation=[{'text':text,'label':next(iter(labels)),'origin':'author-dev'}
                for text, labels in sorted(holdout.items()) if len(labels)==1]
    # Guides from an existing corpus get a lexical-group split rather than a
    # random repeat split. V52 examples which differ only in mode and title
    # are intentionally kept out of this additional validation slice.
    by_label=defaultdict(list)
    for row in train:
        if row['label'].startswith('explain:') and row['origin']=='luxnora-v52':
            by_label[row['label']].append(row)
    for group in by_label.values():
        chosen=group[::max(1,len(group)//2)][:2]
        validation.extend(chosen)
        train=[row for row in train if row not in chosen]
    for split in (train,validation):
        if any(row['label'] not in LABELS for row in split):
            raise ValueError('Annotation references unknown label')
    if {row['text'] for row in train}&{row['text'] for row in validation}:
        raise ValueError('Atomic split overlaps')
    return {'train':train,'validation':validation}, {key:hash_file(path) for key,path in inputs.items()}


def statistics(rows):
    return {key:{'examples':len(items),'utterances':len({row['text'] for row in items}),
                 'labels':dict(Counter(row['label'] for row in items)),
                 'origins':dict(Counter(row['origin'] for row in items))}
            for key,items in rows.items()}
