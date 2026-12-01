"""Build the only corpus files intended for GPU export."""

import argparse
from collections import Counter
import csv
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import unicodedata

HERE = Path(__file__).resolve().parent
APEIR = HERE.parent
ROOT = APEIR.parent.parent
CORE = APEIR / "core_evolution"
sys.path.insert(0, str(CORE))
import corpus
from program import decode

SCHEMA_VERSION = "apeir-gpu-corpus-v1"
PROGRAM_SCHEMA = "core-evolution-program-12-slot-v1"
SOURCE_ALLOWLIST = {
    "train": {
        "synthetic-program", "synthetic-numeric", "authored-forms",
        "archive-luxnora-v52", "archive-luxnora-v50", "archive-luxnora-v41",
        "archive-authored", "archive-apeir", "source-question",
    },
    "dev": {
        "synthetic-program", "synthetic-numeric", "authored-forms",
        "archive-author-dev", "archive-luxnora-v52",
    },
}
MANUAL_ASSETS = {"train": "curated-train.jsonl", "dev": "curated-dev.jsonl"}
CAPS = {"train": {"family": 384, "template": 48}, "dev": {"family": 48, "template": 12}}
PRIOR_CASE_FILES = (
    "evaluation/luxnora-holdout.json",
    "evaluation/luxnora-reasoning.json",
    "evaluation/luxnora-reasoning-independent.json",
    "research/apeir/autonomous/development.json",
    "research/apeir/autonomous/holdout-a.json",
    "research/apeir/autonomous/holdout-b.json",
    "research/apeir/autonomous/holdout-c.json",
    "research/apeir/autonomous/holdout-d.json",
    "research/apeir/core_evolution/holdout-a.json",
    "research/apeir/core_evolution/holdout-b.json",
    "research/apeir/unification/development.json",
    "research/apeir/unification/independent.json",
    "research/apeir/unification/independent-followup.json",
    "research/apeir/unification/independent-third.json",
    "research/apeir/breakthrough/independent.json",
    "research/apeir/breakthrough/independent-boundary.json",
    "research/apeir/composition/independent.json",
    "research/apeir/breakthrough70/development.tsv",
    "research/apeir/breakthrough70/independent.tsv",
    "research/apeir/breakthrough70/followup.tsv",
    "research/apeir/breakthrough70/validation-round3.tsv",
    "research/apeir/breakthrough95/evaluation/round1/inputs.jsonl",
    "research/apeir/breakthrough95/evaluation/round2/inputs.jsonl",
)
PRIOR_PARTITIONS = (
    ("research/apeir/breakthrough/language.json", ("validation",)),
    ("research/apeir/breakthrough/artifacts/train-validation.json.gz", ("validation",)),
    ("research/apeir/breakthrough70/artifacts/training-data.json.gz", ("utterance_classification", "validation")),
    ("research/apeir/breakthrough70/examples.json", ("validation",)),
    ("research/apeir/breakthrough70/reference_examples.json", ("validation",)),
    ("research/apeir/composition/language.json", ("validation",)),
    ("research/apeir/japanese/corpus.json", ("test",)),
    ("research/apeir/japanese/corpus.json", ("validation",)),
    ("research/apeir/unification/plan_examples.json", ("dev",)),
)
PROVENANCE_FILES = (
    "research/apeir/core_evolution/corpus.py",
    "research/apeir/core_evolution/program.py",
    "research/apeir/autonomous/forge.py",
    "research/apeir/breakthrough70/artifacts/training-data.json.gz",
    "research/apeir/unification/concepts.json",
)
MAX_TEXT_CHARS = 800
MAX_HISTORY = 4


def sha_bytes(data):
    return hashlib.sha256(data).hexdigest()


def normalized(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    return "".join(text.split()).strip("。！？!?、,.;；")


def transcript(history, text):
    return tuple(normalized(value) for value in [*history, text] if value.strip())


def read_json(path):
    if path.name.endswith(".gz"):
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            return json.load(stream)
    return json.loads(path.read_text(encoding="utf-8"))


def json_lines(path):
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            if line.strip():
                yield json.loads(line)


def prior_episode(row):
    if isinstance(row, str):
        return transcript([], row)
    if "turns" in row:
        turns = row["turns"]
        inputs = [item if isinstance(item, str) else item["text"] for item in turns]
        return transcript(inputs[:-1], inputs[-1])
    history = row.get("history", row.get("prior", [])) or []
    if isinstance(history, str):
        history = [history]
    return transcript(history, row["text"])


def prior_file_episodes(path):
    if path.suffix == ".tsv":
        with path.open(encoding="utf-8", newline="") as stream:
            for row in csv.reader(stream, delimiter="\t"):
                if row and not row[0].startswith("#"):
                    turns = row[1].split("||")
                    yield transcript(turns[:-1], turns[-1])
        return
    if path.suffix == ".jsonl":
        rows = json_lines(path)
    else:
        data = read_json(path)
        rows = data["cases"] if isinstance(data, dict) else data
    for row in rows:
        yield prior_episode(row)


def prior_partition_episodes(path, keys):
    part = read_json(path)
    for key in keys:
        part = part[key]
    rows = [item for group in part.values() for item in group] if isinstance(part, dict) else part
    return (prior_episode(row) for row in rows)


def prior_index(extra_paths=()):
    checks = []
    partitions = list(PRIOR_PARTITIONS)
    files = [(name, ROOT / name) for name in PRIOR_CASE_FILES]
    files.extend((f"local-evaluation-{index}", path) for index, path in enumerate(extra_paths, 1))
    sources = [(name, prior_file_episodes(path)) for name, path in files]
    sources.extend(
        (name + "#" + ".".join(keys), prior_partition_episodes(ROOT / name, keys))
        for name, keys in partitions
    )
    episodes = set()
    for name, rows in sources:
        found = [row for row in rows if row and all(row)]
        if not found:
            raise ValueError(f"Evaluation audit source is empty: {name}")
        episodes.update(found)
        checks.append({"source": name, "episodes": len(found)})
    return episodes, {turn for episode in episodes for turn in episode}, checks


def substitution_table():
    phrases = {}
    for label, variants in corpus.GOALS.items():
        for phrase in variants:
            phrases[normalized(phrase)] = f" goal_{label} "
    for label, variants in corpus.GUARDS.items():
        for phrase in variants:
            phrases[normalized(phrase)] = f" guard_{label} "
    for label, variants in corpus.ACTIONS.items():
        for phrase in variants:
            phrases[normalized(phrase)] = f" action_{label} "
    for prefixes in (corpus.DAY, corpus.MODE, corpus.SIDE):
        for prefix in prefixes.values():
            if prefix:
                phrases[normalized(prefix)] = " scope "
    pattern = re.compile("|".join(re.escape(key) for key in sorted(phrases, key=len, reverse=True)))
    return pattern, phrases


PATTERN, PHRASES = substitution_table()


def template_of(episode):
    result = []
    for turn in episode:
        turn = turn.removeprefix("必要なところだけで大丈夫です。")
        turn = PATTERN.sub(lambda match: PHRASES[match.group()], turn)
        turn = re.sub(r"\d+(?:\.\d+)?", "#", turn)
        result.append("".join(character for character in turn if not unicodedata.category(character).startswith("P")))
    return tuple(result)


def family_of(kind, program, history):
    if kind != "world":
        return kind + ("-" + program if isinstance(program, str) else "")
    clauses = []
    for row in program:
        clauses.append("-".join(
            str(row[key]) for key in ("goal", "permission", "action", "condition") if key in row
        ))
    return ("dialogue/" if history else "request/") + "+".join(clauses)


def record(raw, source, name=None):
    text, history, target = (raw[field] for field in ("text", "history", "target"))
    if (not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_CHARS
            or not isinstance(history, list) or len(history) > MAX_HISTORY
            or any(not isinstance(turn, str) or not turn.strip() or len(turn) > MAX_TEXT_CHARS for turn in history)
            or not isinstance(target, str) or target.strip() != target or "\n" in target):
        raise ValueError(f"Malformed corpus row in {source}")
    decoded = decode(target)
    if decoded is None or decoded[0] == "evidence":
        raise ValueError(f"Unsupported program in corpus source {source}")
    episode = transcript(history, text)
    if len(episode) != len(history) + 1 or not all(episode):
        raise ValueError(f"Empty normalized utterance in corpus source {source}")
    family = raw["family"] if name else family_of(*decoded, history)
    row_id = name or "core-" + sha_bytes(json.dumps(episode, ensure_ascii=False).encode())[:20]
    return {"id": row_id, "history": history, "text": text, "target": target, "source": source, "family": family}


def candidates():
    base = corpus.rows()
    for split, manual_name in MANUAL_ASSETS.items():
        manual = [record(row, f"curated-{split}-2026-12",
                         row["id"]) for row in json_lines(HERE / manual_name)]
        for row in base[split]:
            if row["source"] not in SOURCE_ALLOWLIST[split]:
                raise ValueError(f"Core corpus source is not approved for {split}: {row['source']}")
        existing = [record(row, row["source"]) for row in base[split]]
        # Deterministic ordering avoids systematically keeping early generator variants.
        existing.sort(key=lambda row: row["id"])
        yield split, manual + existing


def select(split, rows, prior_episodes, prior_turns, dev_episodes=(), dev_terminals=()):
    accepted = []
    rejected = Counter()
    templates = Counter()
    families = Counter()
    seen_ids = set()
    seen_episodes = set()
    for row in rows:
        episode = transcript(row["history"], row["text"])
        family = row["source"], row["family"]
        template = template_of(episode)
        if row["id"] in seen_ids or episode in seen_episodes:
            reason = "duplicate"
        elif episode in prior_episodes:
            reason = "prior_exact_transcript"
        elif prior_turns.intersection(episode):
            reason = "prior_exact_turn"
        elif episode in dev_episodes:
            reason = "development_exact_transcript"
        elif episode[-1] in dev_terminals:
            reason = "development_exact_terminal"
        elif families[family] >= CAPS[split]["family"]:
            reason = "family_cap"
        elif templates[template] >= CAPS[split]["template"]:
            reason = "template_cap"
        else:
            accepted.append(row)
            seen_ids.add(row["id"])
            seen_episodes.add(episode)
            families[family] += 1
            templates[template] += 1
            continue
        rejected[reason] += 1
        if row["source"] == f"curated-{split}-2026-12":
            raise ValueError(f"Curated row {row['id']} rejected by audit: {reason}")
    return accepted, {"rejected": dict(sorted(rejected.items())), "distinct_templates": len(templates),
                      "max_template_rows": max(templates.values(), default=0),
                      "max_source_family_rows": max(families.values(), default=0)}


def data_manifest(file, rows, digest):
    return {
        "file": file,
        "sha256": digest,
        "rows": len(rows),
        "by_source": dict(sorted(Counter(row["source"] for row in rows).items())),
        "by_family": dict(sorted(Counter(row["family"] for row in rows).items())),
        "by_route": dict(sorted(Counter(decode(row["target"])[0] for row in rows).items())),
        "with_history": sum(bool(row["history"]) for row in rows),
        "distinct_targets": len({row["target"] for row in rows}),
    }


def write_atomic(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(value)
            stream.flush()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)
    return sha_bytes(value)


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


def prepare(output_dir, prior_paths=()):
    all_candidates = dict(candidates())
    prior_episodes, prior_turns, audit_sources = prior_index(prior_paths)
    dev, dev_audit = select("dev", all_candidates["dev"], prior_episodes, prior_turns)
    dev_episodes = {transcript(row["history"], row["text"]) for row in dev}
    dev_terminals = {row[-1] for row in dev_episodes}
    train, train_audit = select(
        "train", all_candidates["train"], prior_episodes, prior_turns, dev_episodes, dev_terminals
    )
    accepted = {"train": train, "dev": dev}
    train_curated = {row["family"] for row in train if row["source"] == "curated-train-2026-12"}
    dev_curated = {row["family"] for row in dev if row["source"] == "curated-dev-2026-12"}
    if not train_curated or not dev_curated or train_curated & dev_curated:
        raise ValueError("Curated train and dev need separately authored families")
    output_dir.mkdir(parents=True, exist_ok=True)
    data_sets = {}
    for split, rows in accepted.items():
        if not rows:
            raise ValueError(f"Empty export split {split}")
        file = f"{split}.jsonl"
        content = b"".join(json_bytes(row) for row in rows)
        data_sets[split] = data_manifest(file, rows, write_atomic(output_dir / file, content))
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "program_schema": PROGRAM_SCHEMA,
        "datasets": data_sets,
        "audit": {
            "prior_sources": audit_sources,
            "prior_distinct_episodes": len(prior_episodes),
            "prior_distinct_turns": len(prior_turns),
            "candidate_rows": {split: len(rows) for split, rows in all_candidates.items()},
            "caps": CAPS,
            "train": train_audit,
            "dev": dev_audit,
            "cross_split_shared_core_families": len(
                {row["family"] for row in train if not row["source"].startswith("curated-")}
                & {row["family"] for row in dev if not row["source"].startswith("curated-")}
            ),
            "match_method": "NFKC, casefold, whitespace and terminal punctuation removal; exact transcript and individual prior turns; terminal turns across splits",
            "semantic_overlap_estimated": False,
        },
        "provenance": {
            "core_builder": "research/apeir/core_evolution/corpus.py:rows",
            "core_source_allowlist": {split: sorted(sources) for split, sources in SOURCE_ALLOWLIST.items()},
            "input_sha256": {name: sha_bytes((ROOT / name).read_bytes()) for name in PROVENANCE_FILES},
            "curated_sha256": {name: sha_bytes((HERE / name).read_bytes()) for name in MANUAL_ASSETS.values()},
            "development_role": "Selection only. Core synthetic families may recur across partitions.",
            "knowledge_route": "K only. E indices require ranked documents, which these prompts do not provide.",
        },
    }
    write_atomic(output_dir / "manifest.json", json_bytes(manifest))
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=HERE / "data-export")
    parser.add_argument("--prior-evaluation", action="append", type=Path, default=[],
                        help="Additional local JSON, JSONL, or TSV audit source, excluded from output")
    args = parser.parse_args()
    manifest = prepare(args.output_dir, args.prior_evaluation)
    for split, info in manifest["datasets"].items():
        print(f"{split}: {info['rows']} rows, sha256={info['sha256']}")
    print(args.output_dir / "manifest.json")


if __name__ == "__main__":
    main()
