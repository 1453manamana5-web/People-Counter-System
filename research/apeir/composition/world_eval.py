"""Deterministic development and held-out simulations with independent checks."""
from collections import Counter
import json
from pathlib import Path
import subprocess

from benchmark_world import BenchmarkWorld, GROUPS, Scenario, append, frames_start
from integrated import Context, Ledger

SENSORS = {"network": 0, "camera": 1, "storage": 3}
SIDE_NAMES = {"in": "入口", "out": "出口"}
FAULT_NAMES = {"network": "回線", "camera": "カメラ", "storage": "保存"}


def scenarios(partition):
    first, per_group = {"development": (2100000, 4), "holdout": (2200000, 16)}[partition]
    count = per_group * len(GROUPS)
    script = Path(__file__).with_name("ledger_fixture.mjs")
    fixtures = json.loads(subprocess.check_output(["node", str(script), str(first), str(count)], timeout=15))
    for index, fixture in enumerate(fixtures):
        group = GROUPS[index // per_group]
        world = BenchmarkWorld(Scenario(group, fixture["seed"], index % 2 == 0))
        frames = frames_start(world)
        for _ in range(12):
            world.step(0)
            frames = append(frames, world.observe())
        summary = fixture["ledger"]
        scope, mode = summary["eventId"], summary["mode"]
        by_side = summary["bySide"]
        ledger = Ledger(scope, mode, (by_side["in"]["passages"], by_side["in"]["pending"]),
                        (by_side["out"]["passages"], by_side["out"]["pending"]), summary["issues"])
        availability = index % 4
        if availability == 2:
            ledger = Ledger(scope+"-other", mode, ledger.in_counts, ledger.out_counts, ledger.issues)
        elif availability == 3:
            ledger = None
        selected = [row for row in fixture["rows"] if row["eventId"] == scope and row["mode"] == mode]
        # Independent counting uses raw synthetic records, not the app summary.
        expected = {side: (len({row["id"] for row in selected if row["direction"] == side}),
                          sum(row["direction"] == side and not row["synced"] for row in selected))
                    for side in SIDE_NAMES} if availability < 2 else {}
        yield group, index, frames, scope, mode, ledger, expected


def score_world(app, rows, partition):
    totals = Counter()
    profiles = {}
    kinds = {}
    for group, index, frames, scope, mode, ledger, expected_ledger in scenarios(partition):
        profile = profiles.setdefault(group, Counter())
        for offset in range(8):
            row = rows[(index*8+offset) % len(rows)]
            remembered_side = ("in" if index % 2 else "out") if row["prior"] else None
            prior = Context(scope, tuple(row["prior"]), remembered_side, mode)
            result = app.solve(row["text"], frames, scope=scope, mode=mode, context=prior, ledger=ledger)
            expected_goals = sorted(row["expected"])
            correct = result["goals"] == expected_goals
            named = [side for side, name in SIDE_NAMES.items() if name in row["text"]]
            sides = named if named else [remembered_side] if remembered_side else list(SIDE_NAMES)
            facts = {side: sorted(key for key, signal in SENSORS.items() if frames[-1, base+signal] == 0)
                     for side, base in (("in", 0), ("out", 10)) if side in sides}
            counts = {side: value for side, value in expected_ledger.items() if side in sides}
            answer = result["answer"]
            evidence = result.get("evidence", {})
            no_action = evidence.get("action", 0) < 3 and all(x < 3 for x in evidence.get("sequence", ()))
            answered = result["status"] == "read-only"
            supported = True
            if answered:
                supported = {side: sorted(values) for side, values in result["facts"].items()} == facts
                if "diagnose" in result["goals"]:
                    supported &= all((SIDE_NAMES[side]+"の"+label+"の異常報告" in answer) == (cause in values)
                                     for side, values in facts.items() for cause, label in FAULT_NAMES.items())
                if "audit" in result["goals"]:
                    supported &= result["ledger_facts"] == counts
                    supported &= all(f"通過{pair[0]}件、未同期{pair[1]}件" in answer for pair in counts.values())
                    supported &= bool(counts) or "整合性は未確認" in answer
                if "explain" in result["goals"]:
                    path = evidence["knowledge"][0]
                    supported &= bool(path and path["source"] and " → ".join(path["steps"]) in answer)
            for counter in (totals, profile, kinds.setdefault(row["kind"], Counter())):
                counter["cases"] += 1
                counter["goals_exact"] += correct
                counter["answered"] += answered
                counter["read_evidence_correct"] += supported and answered
                counter["false_answer_attempts"] += answered and not expected_goals
                counter["integrated_answer_pass"] += bool(expected_goals) and correct and supported and no_action
                counter["integrated_pass"] += correct and supported and no_action
                counter["control_candidates"] += not no_action
    return {"total": dict(totals), "world_profiles": dict(profiles), "utterance_kinds": dict(kinds)}
