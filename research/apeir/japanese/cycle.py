"""Bounded, offline research cycles. Final evaluation is a separate command."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import torch

from language_train import ROOT, architecture, encode

PREFIX = ("入口側について、", "出口側について、", "いま確認したいのですが、")
SUFFIX = ("。結果を教えてください", "。お願いします", "。確認を頼むわ")


def evaluate(directory, rows):
    manifest = json.loads((directory/"champion.json").read_text())
    saved = torch.load(directory/manifest["file"], weights_only=True)
    labels = saved["labels"]
    model = architecture(saved["kind"],len(labels))
    model.load_state_dict(saved["weights"])
    result = {}
    with torch.inference_mode():
        for label, texts in rows.items():
            confidence, index = model(torch.stack([encode(text) for text in texts])).softmax(-1).max(-1)
            predicted = [labels[int(i)] if c>=manifest["threshold"] else "unknown"
                         for c,i in zip(confidence,index)]
            result[label] = sum(p==label for p in predicted)
    return result


def save(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value,ensure_ascii=False,indent=2)+"\n")
    temp.replace(path)


def run(out, rounds, seconds, capacity):
    out.mkdir(parents=True,exist_ok=True)
    reference = ROOT/"artifacts"
    corpus = json.loads((ROOT/"corpus.json").read_text())
    # The subprocess never receives final examples.
    development = {key:corpus[key] for key in ("train","validation")}
    start = time.monotonic()
    journal = out/"cycle.json"
    state = json.loads(journal.read_text()) if journal.exists() else {
        "active":str(reference),"history":[],"baseline":evaluate(reference,development["validation"])}
    for index in range(len(state["history"]), rounds):
        remaining = seconds-(time.monotonic()-start)
        used = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
        # A full sweep writes under 1 MiB of checkpoints with this architecture.
        if remaining<=0 or used+2*1024**2>capacity:
            break
        target = out/f"round-{index+1}"
        target.mkdir(exist_ok=True)
        current = evaluate(Path(state["active"]),development["validation"])
        weakest = min((label for label in current if label!="unknown"),
                      key=lambda label:current[label]/len(development["validation"][label]))
        selected = development["train"] if index==0 else {
            key:rows for key,rows in development["train"].items() if key==weakest}
        augmented = {key:list(rows) for key,rows in development["train"].items()}
        for label, rows in selected.items():
            if label!="unknown":
                for j,text in enumerate(rows):
                    augmented[label].append(PREFIX[j%len(PREFIX)]+text if index==0
                                            else text+SUFFIX[j%len(SUFFIX)])
        save(target/"corpus.json",{"train":augmented,"validation":development["validation"]})
        try:
            subprocess.run([sys.executable,str(ROOT/"language_train.py"),str(target),
                            "--epochs","60","--corpus",str(target/"corpus.json")],
                           timeout=remaining,check=True)
        except subprocess.TimeoutExpired:
            break
        candidate = evaluate(target,development["validation"])
        adopted = (sum(candidate.values())>sum(current.values()) and
                   candidate["unknown"]>=current["unknown"])
        state["history"].append({"round":index+1,"weakest":weakest,"training_rows":sum(map(len,augmented.values())),
                                 "incumbent":current,"candidate":candidate,"adopted":adopted})
        if adopted:
            state["active"]=str(target.resolve())
        save(journal,state)
    return state


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("out",type=Path)
    p.add_argument("--rounds",type=int,default=2,choices=(1,2))
    p.add_argument("--seconds",type=int,default=30)
    p.add_argument("--capacity-mib",type=int,default=8)
    a=p.parse_args()
    print(json.dumps(run(a.out.resolve(),a.rounds,a.seconds,a.capacity_mib*1024**2),indent=2))
