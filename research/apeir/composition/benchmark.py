"""Freeze candidates on development data, then run a held-out evaluation."""
import argparse
import hashlib
import json
from pathlib import Path
import time

from dataset import GOALS, build, normalized
from integrated import CompositeApeir
from model import digest, save
from study import rank, score
from world_eval import score_world


def evaluate(rows, candidates, paths):
    for name, path, segmented in candidates:
        start = time.perf_counter()
        app = CompositeApeir(paths[path] if path else None, segment=segmented)
        predictions = [app.goals(row["text"], row["prior"]) for row in rows]
        stats = {"authored": score(rows, predictions), "load_and_parse_seconds": time.perf_counter()-start}
        if path:
            stats["without_context"] = score(rows, [app.goals(row["text"], []) for row in rows])
        yield name, app, predictions, stats


def candidates():
    yield "baseline", None, False
    for name in ("initial", "multiscale"):
        yield name+"-joint", name, False
        yield name+"-segments", name, True


def signature(paths):
    here = Path(__file__).resolve().parent
    files = {name: here/name for name in ("benchmark.py", "integrated.py", "model.py", "world_eval.py", "ledger_fixture.mjs")}
    repo = here.parents[2]
    files["app-ledger"] = repo/"counter-app/public/people-counter/ledger.mjs"
    files["previous-language-manifest"] = here.parent/"japanese/artifacts/champion.json"
    return {key: hashlib.sha256(path.read_bytes()).hexdigest() for key, path in {**files, **paths}.items()}


def freeze(paths, manifest):
    rows = build()["validation"]
    development = {}
    for name, app, _, result in evaluate(rows, candidates(), paths):
        result["world"] = score_world(app, rows, "development")
        development[name] = result
    selected = max(development, key=lambda name: rank(development[name]["authored"]))
    candidate = max((name for name in development if name != "baseline"), key=lambda name: rank(development[name]["authored"]))
    save(manifest, {"selected": selected, "best_new_candidate": candidate, "development": development, "frozen_sha256": signature(paths),
                    "dataset_sha256": digest(build()), "ordering": "false answers, exact goal set, abstentions"})


def final(paths, manifest, holdout, output):
    protocol = json.loads(manifest.read_text())
    if protocol["frozen_sha256"] != signature(paths) or protocol["dataset_sha256"] != digest(build()):
        raise ValueError("The frozen checkpoint or corpus changed")
    rows = json.loads(holdout.read_text())
    old_phrases = {normalized(row["text"]) for cases in build().values() for row in cases}
    keys = [(normalized(row["text"]), tuple(sorted(row["prior"]))) for row in rows]
    if any(text in old_phrases for text, _ in keys) or len(keys) != len(set(keys)):
        raise ValueError("Invalid independent split")
    for row in rows:
        if any(goal not in GOALS for goal in row["expected"]+row["prior"]):
            raise ValueError("Unknown goal in holdout")
        row["kind"] = "compound" if len(row["expected"]) >= 2 else "context" if row["prior"] else (
            "single" if row["expected"] else "clarify")
    results = {}
    for name, app, predictions, result in evaluate(rows, candidates(), paths):
        start = time.perf_counter()
        result["world"] = score_world(app, rows, "holdout")
        result["world_seconds"] = time.perf_counter()-start
        result["failures"] = [{**row, "actual": actual} for row, actual in zip(rows, predictions, strict=True)
                              if sorted(row["expected"]) != actual]
        results[name] = result
    save(output, {"selection": protocol["selected"], "best_new_candidate": protocol["best_new_candidate"],
                  "holdout_sha256": hashlib.sha256(holdout.read_bytes()).hexdigest(),
                  "results": results})
    print({key: value["authored"]["total"] for key, value in results.items()})


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("initial", type=Path)
    p.add_argument("multiscale", type=Path)
    p.add_argument("manifest", type=Path)
    p.add_argument("--holdout", type=Path)
    p.add_argument("--output", type=Path)
    a = p.parse_args()
    if bool(a.holdout) != bool(a.output):
        p.error("A held-out evaluation needs both --holdout and --output.")
    weights = {"initial": a.initial, "multiscale": a.multiscale}
    if a.holdout:
        final(weights, a.manifest, a.holdout, a.output)
    else:
        freeze(weights, a.manifest)
