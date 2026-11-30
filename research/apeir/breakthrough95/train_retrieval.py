"""Fit a CPU-only rank calibration on archival and current-source development questions."""
import argparse
from collections import Counter
import gzip
import hashlib
import json
import platform
from pathlib import Path
import re
import subprocess
import time
import unicodedata

import numpy as np
import scipy
from scipy.optimize import minimize
from scipy.special import logsumexp

from train_ruri_scores import score_queries


HERE = Path(__file__).resolve().parent
ARCHIVE = HERE.parent / "breakthrough70/artifacts/training-data.json.gz"
CORPUS = HERE / "train-paraphrases.tsv"
MAP = HERE / "train-topic-map.json"
BASE_WEIGHTS = np.array([1, 2, 2.5, 1.5, 1])
FUSION_WEIGHTS = np.r_[BASE_WEIGHTS * 0.5, 4.0]
PENALTY = 0.01


def canonical(text):
    normalized = unicodedata.normalize("NFKC", text).casefold()
    return re.sub(r"[\s。？！?!、,]+", "", normalized)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def write_json(path, data):
    staging = path.with_suffix(".tmp")
    staging.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    staging.replace(path)


def load_corpus(topics):
    mapping = json.loads(MAP.read_text(encoding="utf-8"))
    groups = {"train": [], "development": [], "archival_validation": []}
    source_counts = Counter()
    with gzip.open(ARCHIVE, "rt", encoding="utf-8") as f:
        archived = json.load(f)["utterance_classification"]
    for split, rows in archived.items():
        group = "train" if split == "train" else "archival_validation"
        for row in rows:
            label = row["label"].removeprefix("explain:")
            if label == row["label"]:
                continue
            source_counts[f"{group}:{row['origin']}"] += 1
            text = row["text"]
            # Application code removed the old QR-only pairing UI. Reuse
            # still-valid task descriptions without these stale prompts.
            if label == "station.pair" and "QR" in unicodedata.normalize("NFKC", text).upper():
                source_counts[f"{group}:excluded-qr"] += 1
                continue
            groups[group].append({"text": text, "targets": mapping[label],
                                  "family": row["origin"], "structure": label})
    for line in CORPUS.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        split, family, structure, target, text = line.split("\t")
        targets = mapping[target[1:]] if target.startswith("@") else target.split("|")
        groups[split].append({"text": text, "targets": targets,
                              "family": family, "structure": structure})

    owners = {}
    for split, rows in groups.items():
        for row in rows:
            if not row["targets"] or set(row["targets"]) - topics:
                raise ValueError(f"Unknown topic in sample: {row['targets']}")
            key = canonical(row["text"])
            if key in owners:
                raise ValueError(f"Duplicate question in {split} and {owners[key]}: {key}")
            owners[key] = split
    return groups, dict(sorted(source_counts.items()))


def js_features(knowledge, samples):
    return json.loads(subprocess.run(
        ["node", str(HERE / "train_features.mjs"), str(knowledge)],
        input=json.dumps([sample["text"] for sample in samples], ensure_ascii=False),
        text=True, encoding="utf-8", stdout=subprocess.PIPE, check=True
    ).stdout)


def target_mask(samples, topics):
    return np.array([[topic in sample["targets"] for topic in topics] for sample in samples])


def probabilities(logits, norm):
    return np.exp(logits - norm[:, None])


def learn(features, answers, samples, prior):
    # Equal total loss per provenance/semantic-label group limits the influence
    # of one generated wording family. Topic logits share the same weights.
    group_keys = [(row["family"], row["structure"]) for row in samples]
    counts = Counter(group_keys)
    importance = np.array([1 / counts[key] for key in group_keys])
    importance /= importance.sum()

    def objective(weight):
        logits = features @ weight
        gold = np.where(answers, logits, -np.inf)
        log_all = logsumexp(logits, axis=1)
        log_gold = logsumexp(gold, axis=1)
        error = (probabilities(logits, log_all) - probabilities(gold, log_gold)) * importance[:, None]
        difference = weight - prior
        loss = importance @ (log_all - log_gold) + PENALTY * (difference @ difference)
        gradient = np.einsum("qt,qtf->f", error, features) + 2 * PENALTY * difference
        return loss, gradient

    budget = prior.sum()
    result = minimize(objective, prior, jac=True, method="SLSQP",
                      bounds=[(0, budget)] * len(prior),
                      constraints=[{"type": "eq", "fun": lambda w: w.sum() - budget,
                                    "jac": lambda w: np.ones_like(w)}],
                      options={"ftol": 1e-12, "maxiter": 200})
    if not result.success:
        raise RuntimeError(result.message)
    return result.x, {"start": float(objective(prior)[0]),
                      "end": float(result.fun), "iterations": result.nit}


def scores(values, answers, samples, topics):
    names = np.broadcast_to(topics, values.shape)
    rankings = np.lexsort((names, -values), axis=1)
    ranks = np.argmax(np.take_along_axis(answers, rankings, axis=1), axis=1) + 1

    def summarize(places):
        return {"n": len(places), "top1": int((places == 1).sum()),
                "top3": int((places <= 3).sum()), "mrr": round(float(np.mean(1 / places)), 6)}

    return {**summarize(ranks),
            "by_family": {family: summarize(ranks[[row["family"] == family for row in samples]])
                          for family in sorted({row["family"] for row in samples})}}


def main(args):
    start = time.monotonic()
    knowledge = json.loads(args.knowledge.read_text(encoding="utf-8"))
    corpus, provenance = load_corpus({topic["id"] for topic in knowledge["topics"]})
    samples = [row for rows in corpus.values() for row in rows]
    data = js_features(args.knowledge, samples)
    if data["features"] != ["title", "aliases", "facts", "exactAlias", "rareOverlap"]:
        raise ValueError("Unexpected feature order")
    features = np.asarray(data["rows"], dtype=float)
    if not np.isfinite(features).all() or features.shape != (len(samples), len(data["topics"]), len(BASE_WEIGHTS)):
        raise ValueError("Missing or non-finite feature vector")
    answers = target_mask(samples, data["topics"])
    size = len(corpus["train"])
    weights, objective = learn(features[:size], answers[:size], corpus["train"], BASE_WEIGHTS)
    model = {"features": data["features"], "weights": weights.tolist(),
             "source_commit": knowledge["source_commit"], "knowledge_sha256": digest(args.knowledge)}
    predictions = {"fixed_lexical": features @ BASE_WEIGHTS, "trained_lexical": features @ weights}
    assets = None
    fusion = None
    if args.ruri is not None:
        semantic, _, assets = score_queries([row["text"] for row in samples], knowledge, args.ruri)
        predictions["frozen_ruri"] = semantic
        joined = np.dstack((features, semantic))
        learned_fusion, fusion_objective = learn(joined[:size], answers[:size], corpus["train"], FUSION_WEIGHTS)
        predictions["fixed_fusion"] = joined @ FUSION_WEIGHTS
        predictions["trained_fusion"] = joined @ learned_fusion
        fusion = {"features": [*data["features"], "ruri_cosine"],
                  "fixed_weights": FUSION_WEIGHTS.tolist(), "weights": learned_fusion.tolist(),
                  "objective": fusion_objective, "assets_sha256": assets}
        model["offline_fusion"] = fusion
    evaluation = {}
    offset = 0
    for split, rows in corpus.items():
        items = slice(offset, offset + len(rows))
        evaluation[split] = {name: scores(value[items], answers[items], rows, data["topics"])
                             for name, value in predictions.items()}
        offset += len(rows)
    comparison = evaluation["development"]
    preferred = max(("fixed_lexical", "trained_lexical"),
                    key=lambda key: tuple(comparison[key][measure] for measure in ("top1", "top3", "mrr")))
    report = {
        "source_commit": knowledge["source_commit"],
        "inputs_sha256": {path.name: digest(path) for path in
                          (ARCHIVE, CORPUS, MAP, args.knowledge, HERE / "knowledge.mjs",
                           HERE / "train_features.mjs", HERE / "train_ruri_scores.py", Path(__file__))},
        "environment": {"python": platform.python_version(), "numpy": np.__version__,
                        "scipy": scipy.__version__, "device": "CPU"},
        "archive_input_provenance": provenance,
        "datasets": {name: {"unique_utterances": len(rows),
                             "topic_labels": len({target for row in rows for target in row["targets"]}),
                             "annotated_semantic_families": len({row["structure"] for row in rows}),
                             "provenance": dict(sorted(Counter(row["family"] for row in rows).items()))}
                     for name, rows in corpus.items()},
        "training": {"parameters": len(weights), "objective": objective, "l2_to_fixed": PENALTY,
                     "fixed_weights": BASE_WEIGHTS.tolist(), "trained_weights": weights.tolist()},
        "frozen_ruri_assets_sha256": assets,
        "ruri_fusion_training": fusion,
        "cpu_wall_seconds": round(time.monotonic() - start, 3),
        "evaluation": evaluation,
        "development_preference": preferred,
        "selection_rule": "Development top-1, then top-3, then MRR; fixed wins exact ties. "
                          "Only dependency-free candidates eligible.",
        "limitations": [
            "Single-topic retrieval, not answer correctness or deployment performance.",
            "The newly authored train and development questions are text-disjoint and were authored by one AI from source.",
            "Archival validation includes generator families also seen in archival training and has no role in selection.",
            "No independent Breakthrough 95 holdout questions were read by this experiment."
        ],
    }
    args.output.mkdir(parents=True, exist_ok=True)
    write_json(args.output / "retrieval-model.json", model)
    write_json(args.output / "training-results.json", report)
    print(json.dumps({"development": comparison, "preferred": preferred, "weights": model["weights"]},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--knowledge", type=Path, default=HERE / "app_knowledge.json")
    parser.add_argument("--output", type=Path, default=HERE)
    parser.add_argument("--ruri", type=Path, help="Optional locally prepared Ruri ONNX assets")
    main(parser.parse_args())
