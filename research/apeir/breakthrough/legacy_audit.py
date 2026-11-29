"""Replay the published Apeir composition validation using both encoder versions."""

import argparse
import hashlib
import io
import sys
import tarfile
import unicodedata
from pathlib import Path

import torch

COMPOSITION = Path(__file__).resolve().parent.parent / "composition"
sys.path.insert(0, str(COMPOSITION))

from dataset import build
from model import BINS, Parser, digest, inputs, predict, save
from study import calibrate, score


def legacy_inputs(rows, kind):
    """Original shared binary unigram/bigram/trigram hashing and L2 normalization."""
    grams, chars, prior, labels = inputs(rows, kind)
    grams.zero_()
    for i, row in enumerate(rows):
        text = unicodedata.normalize("NFKC", row["text"])
        for order in (1, 2, 3):
            for start in range(len(text) - order + 1):
                bin_index = 0
                for character in text[start:start + order]:
                    bin_index = (31 * bin_index + ord(character)) % BINS
                grams[i, bin_index] = 1
    return grams / grams.norm(dim=1, keepdim=True).clamp_min(1), chars, prior, labels


def sha256(value):
    return hashlib.sha256(value).hexdigest()


def load(raw):
    stored = torch.load(io.BytesIO(raw), map_location="cpu", weights_only=True)
    model = Parser(stored["kind"])
    model.load_state_dict(stored["weights"], strict=True)
    return model.eval(), stored


def verify(model, batches, validation, expected, fixed_thresholds=None):
    results = {}
    for encoding, batch in batches.items():
        thresholds, metrics = calibrate(model, batch, validation)
        predictions = predict(model, batch, thresholds)
        results[encoding] = {
            "thresholds": thresholds,
            "calibrated_rows_sha256": digest(predictions),
            "calibrated_metrics": metrics,
            "calibrated_metrics_sha256": digest(metrics),
            "matches_published_all_fields": metrics == expected,
        }
        if fixed_thresholds is not None:
            fixed = predict(model, batch, fixed_thresholds)
            results[encoding]["stored_threshold_metrics"] = score(validation, fixed)
            results[encoding]["stored_threshold_rows_sha256"] = digest(fixed)
    return results


def run():
    import json

    torch.set_num_threads(1)
    artifact = COMPOSITION / "artifacts"
    report_path = artifact / "initial-study.json"
    profile = json.loads(report_path.read_text())
    corpus = build()
    validation = corpus["validation"]
    if digest(corpus) != profile["corpus_digest"]:
        raise ValueError("Composition corpus differs from the archived study")
    encoded = {
        kind: {"pooled-union-123": legacy_inputs(validation, kind),
               "committed-trigram": inputs(validation, kind)}
        for kind in ("pooled", "cnn")
    }
    archive_path = artifact / "initial-checkpoints.tar.gz"
    runs = []
    with tarfile.open(archive_path, "r:gz") as archive:
        for round_record in profile["rounds"]:
            for run in round_record["runs"]:
                kind, seed = run["kind"], run["seed"]
                checkpoint = f"round-{round_record['number']}-{kind}-{seed}.pt"
                member = archive.extractfile(archive.getmember("./" + checkpoint))
                if member is None:
                    raise ValueError(f"No checkpoint body for {checkpoint}")
                raw = member.read()
                model, _ = load(raw)
                expected = run["validation"]
                runs.append({
                    "checkpoint": checkpoint,
                    "checkpoint_sha256": sha256(raw),
                    "published_metrics_sha256": digest(expected),
                    "encodings": verify(model, encoded[kind], validation, expected),
                })
    champion_path = artifact / "initial.pt"
    raw = champion_path.read_bytes()
    model, stored = load(raw)
    expected = profile["champion"]["validation"]
    return {
        "scope": "original checked-in corpus, development validation only",
        "corpus_sha256": digest(corpus),
        "validation_rows": len(validation),
        "inputs_sha256": {
            path.relative_to(COMPOSITION).as_posix(): sha256(path.read_bytes()) for path in (
                COMPOSITION / "dataset.py", COMPOSITION / "model.py", COMPOSITION / "study.py",
                COMPOSITION / "language.json", archive_path, report_path, champion_path,
            )
        },
        "encodings": {
            "pooled-union-123": "Hash full character unigrams, bigrams and trigrams into the same binary 768-vector.",
            "committed-trigram": "Hash trigrams into one binary 768-vector, including the final two shorter suffixes.",
        },
        "published_trials_reproduced": {
            encoding: sum(run["encodings"][encoding]["matches_published_all_fields"] for run in runs)
            for encoding in encoded["pooled"]
        },
        "champion": {
            "kind": profile["champion"]["kind"],
            "seed": profile["champion"]["seed"],
            "published_metrics": expected,
            "published_metrics_sha256": digest(expected),
            "stored_thresholds": stored["thresholds"],
            "encodings": verify(model, encoded[model.kind], validation, expected, stored["thresholds"]),
        },
        "runs": runs,
    }


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path)
    save(cli.parse_args().output, run())
