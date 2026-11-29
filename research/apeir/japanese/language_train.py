"""Bounded CPU training. Keep checkpoints in a dedicated research directory."""
import argparse
import hashlib
import json
from pathlib import Path
from time import perf_counter
import unicodedata

import torch
from torch import nn

ROOT = Path(__file__).resolve().parent
BINS = 512
torch.set_num_threads(1)


def encode(text):
    text = unicodedata.normalize("NFKC", text)
    vector = torch.zeros(BINS)
    for start in range(len(text)):
        key = 0
        for char in text[start:start + 3]:
            key = (key * 31 + ord(char)) % BINS
            vector[key] = 1
    return vector / vector.norm().clamp(min=1)


def architecture(kind, classes):
    if kind == "linear":
        return nn.Linear(BINS, classes)
    return nn.Sequential(nn.Linear(BINS, 32), nn.GELU(), nn.Linear(32, classes))


def main(out, epochs, corpus_path=ROOT/"corpus.json"):
    raw = corpus_path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    corpus = json.loads(raw)
    labels = list(corpus["train"])
    sets = {
        key: [(text, labels.index(label)) for label, texts in rows.items() for text in texts]
        for key, rows in corpus.items()
    }
    normalized = [unicodedata.normalize("NFKC", text) for rows in sets.values() for text, _ in rows]
    if len(normalized) != len(set(normalized)):
        raise ValueError("Duplicate utterance between or within splits")
    matrices = {
        key: (torch.stack([encode(text) for text, _ in rows]), torch.tensor([label for _, label in rows]))
        for key, rows in sets.items()
    }
    trials = []
    x, y = matrices["train"]
    vx, vy = matrices["validation"]
    for kind in ("linear", "mlp"):
        for seed in (21, 22, 23):
            torch.manual_seed(seed)
            model = architecture(kind, len(labels))
            optimizer = torch.optim.AdamW(model.parameters(), lr=.02)
            path = out / f"{kind}-{seed}.pt"
            curve = []
            seconds = 0.
            start = perf_counter()
            if path.exists():
                saved = torch.load(path, weights_only=True)
                if saved["corpus_sha256"] != digest:
                    raise ValueError("Use a new output directory for an updated corpus")
                model.load_state_dict(saved["weights"])
                optimizer.load_state_dict(saved["optimizer"])
                curve = saved["loss"]
                seconds = saved["seconds"]
            for _ in range(len(curve), epochs):
                loss = nn.functional.cross_entropy(model(x), y)
                optimizer.zero_grad()
                loss.backward()
                optimizer.step()
                curve.append(float(loss.detach()))
                partial = path.with_suffix(".tmp")
                torch.save({"kind": kind, "labels": labels, "weights": model.state_dict(),
                            "optimizer": optimizer.state_dict(), "loss": curve,
                            "seconds": seconds + perf_counter() - start,
                            "corpus_sha256": digest}, partial)
                partial.replace(path)
            with torch.inference_mode():
                scores = model(vx).softmax(-1)
                conf, pred = scores.max(-1)
                unknown = labels.index("unknown")
                cutoff = max((.35,.5,.65,.8), key=lambda t: int((torch.where(conf>=t,pred,unknown)==vy).sum()))
                valid = int((torch.where(conf>=cutoff,pred,unknown)==vy).sum())
            trials.append({"file":path.name, "validation":valid,"threshold":cutoff,
                           "parameters":sum(p.numel() for p in model.parameters()),
                           "bytes":path.stat().st_size, "loss":curve, "seconds":seconds+perf_counter()-start})
    winner = max(trials, key=lambda r:(r["validation"],-r["parameters"]))
    # Generation selection uses validation only, and can retain the prior champion.
    manifest = out / "champion.json"
    previous = json.loads(manifest.read_text()) if manifest.exists() else None
    if previous and previous["validation"] > winner["validation"]:
        winner = previous
    else:
        import shutil
        champion = out / "champion.pt"
        tmp = champion.with_suffix(".tmp")
        shutil.copyfile(out / winner["file"], tmp)
        tmp.replace(champion)
        winner = {**winner, "file":"champion.pt"}
        manifest.write_text(json.dumps(winner,indent=2)+"\n")
    report = {"cases":{key:len(rows) for key,rows in sets.items()}, "trials":trials, "champion":winner}
    (out/"training.json").write_text(json.dumps(report,indent=2)+"\n")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("out", type=Path)
    p.add_argument("--epochs", type=int, default=60)
    p.add_argument("--corpus",type=Path,default=ROOT/"corpus.json")
    args = p.parse_args()
    if args.epochs < 1:
        p.error("epochs must be positive")
    args.out.mkdir(exist_ok=True, parents=True)
    main(args.out, args.epochs,args.corpus)
