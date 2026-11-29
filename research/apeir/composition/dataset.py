"""Versioned procedural corpus. Counts describe synthetic tasks, not unique human intents."""
from itertools import combinations, product
from pathlib import Path
import json
import unicodedata

HERE=Path(__file__).resolve().parent
GOALS=("diagnose","audit","explain","recover")
LABELS=(*GOALS,"clarify")
HELD_PAIRS={frozenset(("audit","recover")),frozenset(("diagnose","explain"))}


def normalized(text):
    return "".join(unicodedata.normalize("NFKC",text).split())


def build():
    source=json.loads((HERE/"language.json").read_text())
    sets={}
    for split,phrases in source.items():
        rows={}
        def add(text, expected, kind, prior=()):
            key=(normalized(text),tuple(prior))
            record={"text":text,"prior":list(prior),"expected":sorted(expected),"kind":kind}
            if key in rows and rows[key]["expected"]!=record["expected"]:
                raise ValueError("Contradictory task")
            rows[key]=record
        for goal in GOALS:
            for text in phrases[goal]:
                add(text,[goal],"single")
                for intro in ("入口について、","出口について、") if split=="train" else ("受付側について、",):
                    add(intro+text,[goal],"single")
                add(text,[goal],"single",("audit",) if goal!="audit" else ("diagnose",))
        for a,b in combinations(GOALS,2):
            if split=="train" and frozenset((a,b)) in HELD_PAIRS:
                continue
            for i,j in product(range(len(phrases[a])),range(len(phrases[b]))):
                add(phrases[a][i]+"。"+phrases[b][j],[a,b],"compound")
                add(phrases[b][j]+"、さらに"+phrases[a][i],[a,b],"compound")
                if split=="train":
                    add(phrases[a][i]+"、それから"+phrases[b][j],[a,b],"compound")
                    add(phrases[b][j]+" と "+phrases[a][i],[a,b],"compound")
        for text in phrases["outside"]:
            add(text,[],"outside")
            for prior in GOALS:
                add(text,[],"outside",(prior,))
        for text in phrases["reference"]:
            add(text,[],"reference")
            for prior in [(key,) for key in GOALS]+list(combinations(GOALS,2)):
                add(text,prior,"reference",prior)
        sets[split]=list(rows.values())
    train_text={normalized(row["text"]) for row in sets["train"]}
    if train_text.intersection(normalized(row["text"]) for row in sets["validation"]):
        raise ValueError("Phrase crosses partitions")
    return sets
