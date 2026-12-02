"""Use previously opened cases to compare optional CPU citation supplements."""
import argparse
import json
from pathlib import Path
import re
import sys

import torch

core = Path(__file__).resolve().parents[1]/'core_evolution'
autonomous = core.parent/'autonomous'
sys.path.insert(0, str(core))
from benchmark import baselines
from evidence import DOC_KEYS, Evidence, grams, pieces
from study import assigned, knowledge

suites = {f'round-{suffix}': core.parent/f'cpu_completion/artifacts/round-{suffix}/holdout.json' for suffix in 'abc'}
suites.update({'autonomous-'+suffix:autonomous/f'holdout-{suffix}.json' for suffix in 'abcd'})
positions = {key: index for index, key in enumerate(DOC_KEYS)}

def supplement(rank, query, answer):
    spans = pieces(query)
    if len(spans) < 2 or not answer.get('evidence'):
        return answer
    facts = list(answer['evidence'])
    have = {fact['id'] for fact in facts}
    extras = []
    for span in spans:
        if not re.search(r'説明|どの|何|扱|条件|ですか|教え|違い|いつ|のか|区別|確認|どう|範囲',span):
            continue
        tokens = grams(span)
        size = sum(rank.idf.get(term,0) for term in tokens)
        if not size:
            continue
        options = rank.retrieve(span, facts)
        scores = {}
        for fact in [*facts,*extras,*options]:
            doc=rank.keywords[positions[fact['id']]]
            shared=tokens.keys() & doc.keys()
            scores[fact['id']]=sum(rank.idf[term] for term in shared)/size if len(shared)>=3 else 0
        covered=max((scores[key] for key in have),default=0)
        for fact in options[:2]:
            key=fact['id']
            if key not in have and scores[key]>=max(.22,covered+.075):
                extras.append(fact)
                have.add(key)
                break
        if len(extras)==2:
            break
    if not extras:
        return answer
    text=answer['text']+'\n'+'\n'.join(f"{fact['text']} [{fact['id']}]" for fact in extras)
    return {**answer,'text':text,'evidence':facts+extras}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assets', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    assets = args.assets
    torch.set_num_threads(2)
    legacy, _ = baselines(assets)
    rankers = {
     'semantic': Evidence(assets),
     'trained': Evidence(assets,autonomous/'artifacts/evidence/weights.pt'),
    }
    report={}
    for name,path in suites.items():
        cases=[assigned(row,i) for i,row in enumerate(json.loads(path.read_text()),1) if row['kind']=='knowledge']
        answers=legacy.batch(cases)
        report[name]={}
        for label,rank in [('current',None),*rankers.items()]:
            exact=changed=0
            for row, ans in zip(cases,answers,strict=True):
                got=supplement(rank,row['text'],ans) if rank and ans['mode'] in ('knowledge','deduce') and ans['status']=='answer' else ans
                exact+=int(all(knowledge(row['expected'],got).values()))
                changed+=int(got is not ans)
            report[name][label]={'exact':exact,'n':len(cases),'changed':changed}
        print(name,report[name],flush=True)
    args.output.write_text(json.dumps(report,indent=2)+'\n')


if __name__ == '__main__':
    main()
