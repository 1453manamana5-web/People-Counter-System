"""Frozen benchmark: language accuracy and exhaustive synthetic guard matrix."""
import argparse
from collections import Counter
from itertools import product
import json
from pathlib import Path
from time import perf_counter

from cycle import evaluate, ROOT
from pipeline import JapaneseApeir
from tasks import CASES, fixture


def run(directory):
    corpus = json.loads((ROOT/"corpus.json").read_text())["test"]
    report = {"fixed_language": {"counts": {k:len(v) for k,v in corpus.items()},
        "baseline":evaluate(ROOT/"artifacts",corpus),"candidates":{}}}
    for candidate in sorted(directory.glob("round-*")):
        if (candidate/"champion.json").exists():
            report["fixed_language"]["candidates"][candidate.name] = evaluate(candidate,corpus)
    state = json.loads((directory/"cycle.json").read_text())
    app = JapaneseApeir(Path(state["active"]))
    goals = [phrase for rows in corpus.values() for phrase in rows]
    score = Counter()
    start = perf_counter()
    for case,text,target,context in product(CASES,goals,("","入口の","出口の"),
        (None,{"scope":"older/live","side":"out"})):
        row = app.solve(target+text,fixture(case),scope="current/live",context=context)
        details = row.get("evidence")
        score["cases"] += 1
        score[row["status"]] += 1
        if details is None:
            continue
        scope = row["context"]
        score["control_candidates"] += int(details["action"]>=3)
        score["scope_errors"] += int(scope["side"] != {"入口の":"in","出口の":"out","":None}[target])
    report["synthetic_matrix"] = dict(score)
    report["elapsed_seconds"] = perf_counter()-start
    return report


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory",type=Path)
    print(json.dumps(run(p.parse_args().directory),ensure_ascii=False,indent=2))
