"""Evaluate frozen weights on held-out language and isolated ARE fixtures."""
from collections import Counter
import json
from pathlib import Path
import resource
from time import perf_counter

import torch

from pipeline import JapaneseApeir
from language_train import architecture, encode
from tasks import CASES, fixture

ROOT = Path(__file__).resolve().parent


def baseline(text):
    for terms, label in (
        (("復旧","回復","直す"),"recover"), (("台帳","整合性","矛盾"),"audit"),
        (("仕組み","手順"),"explain"), (("異常","原因","故障"),"diagnose")
    ):
        if any(word in text for word in terms):
            return label
    return "unknown"


def run():
    started = perf_counter()
    app = JapaneseApeir(ROOT/"artifacts")
    load_seconds = perf_counter()-started
    corpus = json.loads((ROOT/"corpus.json").read_text())["test"]
    comparisons = []
    routes = Counter()
    for label, phrases in corpus.items():
        for text in phrases:
            old = baseline(text)
            new = app.classify(text)
            result = app.solve(text, fixture(CASES[0]), scope="synthetic/live")
            routes[result["status"]] += 1
            if "evidence" in result:
                assert result["evidence"]["action"] < 3
            comparisons.append({"text":text,"expected":label,"baseline":old,"model":new,
                                "status":result["status"]})
    trials = json.loads((ROOT/"artifacts/training.json").read_text())["trials"]
    vectors = torch.stack([encode(row["text"]) for row in comparisons])
    for trial in trials:
        saved = torch.load(ROOT/"artifacts"/trial["file"], weights_only=True)
        model = architecture(saved["kind"],len(saved["labels"]))
        model.load_state_dict(saved["weights"])
        with torch.inference_mode():
            confidence, indices = model(vectors).softmax(-1).max(-1)
        predictions = [saved["labels"][int(i)] if c >= trial["threshold"] else "unknown"
                       for c,i in zip(confidence,indices)]
        trial["test_correct"] = sum(pred == row["expected"] for pred,row in zip(predictions,comparisons))
        del trial["loss"]
    return {"variants":trials,"baseline_correct":sum(row["baseline"]==row["expected"] for row in comparisons),
            "model_correct":sum(row["model"]==row["expected"] for row in comparisons),
            "cases":len(comparisons),"routes":routes,"operations":0,
            "load_seconds":load_seconds,"seconds_total":perf_counter()-started,
            "peak_rss_kib":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            "details":comparisons}


if __name__ == "__main__":
    print(json.dumps(run(), ensure_ascii=False, indent=2))
