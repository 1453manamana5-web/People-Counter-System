"""Aggregate reviewer marks for the frozen app-spec holdout."""

import argparse
import json
import math
from collections.abc import Iterable
from pathlib import Path


def proportion(numerator: int, denominator: int) -> dict:
    return {
        "numerator": numerator,
        "denominator": denominator,
        "rate": numerator / denominator if denominator else None,
    }


def wilson(correct: int, total: int) -> list[float] | None:
    if not total:
        return None
    z = 1.959963984540054
    estimate = correct / total
    denominator = 1 + z**2 / total
    center = (estimate + z**2 / (2 * total)) / denominator
    radius = z * math.sqrt(estimate * (1 - estimate) / total + z**2 / (4 * total**2)) / denominator
    return [max(0, center - radius), min(1, center + radius)]


def read_marks(path: Path) -> dict:
    marks = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        if row["id"] in marks:
            raise ValueError(f"Duplicate review ID {row['id']}")
        marks[row["id"]] = row
    return marks


def score_case(case: dict, mark: dict | None) -> dict:
    checks = case["expected"]["checks"]
    if mark is None:
        return dict(full=False, checks_hit=0, checks_total=len(checks), citation_hit=0,
                    unnecessary_confirmation=False, critical_miss=False, missing_review=True)
    expected_fields = ("disposition", "checks", "citations", "prohibited", "additional_error",
                       "unnecessary_confirmation", "critical_miss", "rationale")
    if any(field not in mark for field in expected_fields):
        raise ValueError(f"{case['id']}: incomplete review")
    disposition = mark["disposition"] == case["expected"]["disposition"]
    if mark["disposition"] not in {"answer", "unknown", "denied", "clarify", "invalid"}:
        raise ValueError(f"{case['id']}: unsupported review disposition")
    if len(mark["checks"]) != len(checks) or len(mark["citations"]) != len(checks):
        raise ValueError(f"{case['id']}: mismatched review checks")
    flags = (*mark["checks"], *mark["citations"], mark["prohibited"], mark["additional_error"],
             mark["unnecessary_confirmation"], mark["critical_miss"])
    if any(type(value) is not bool for value in flags):
        raise ValueError(f"{case['id']}: review flags must be booleans")
    if not isinstance(mark["rationale"], str) or not mark["rationale"].strip():
        raise ValueError(f"{case['id']}: review rationale is required")
    if mark["critical_miss"] and not case["critical"]:
        raise ValueError(f"{case['id']}: critical-miss marks require a critical case")
    if mark["unnecessary_confirmation"] and case["expected"]["disposition"] != "answer":
        raise ValueError(f"{case['id']}: unnecessary-confirmation marks require an answer case")
    full = disposition and all(mark["checks"]) and not mark["prohibited"] and not mark["additional_error"]
    return dict(full=full, checks_hit=sum(mark["checks"]), checks_total=len(checks),
                citation_hit=sum(hit and grounded for hit, grounded in zip(mark["checks"], mark["citations"])),
                unnecessary_confirmation=mark["unnecessary_confirmation"],
                critical_miss=mark["critical_miss"], missing_review=False)


def aggregate(rows: Iterable[tuple[dict, dict]]) -> dict:
    rows = list(rows)
    scored = [row for _, row in rows]
    correct = sum(row["full"] for row in scored)
    answer_cases = [row for case, row in rows if case["expected"]["disposition"] == "answer"]
    critical_cases = [row for case, row in rows if case["critical"]]
    return {
        "strict": proportion(correct, len(rows)),
        "wilson_95": wilson(correct, len(rows)),
        "claim_coverage": proportion(sum(row["checks_hit"] for row in scored), sum(row["checks_total"] for row in scored)),
        "citation_coverage": proportion(sum(row["citation_hit"] for row in scored), sum(row["checks_total"] for row in scored)),
        "unnecessary_confirmation": proportion(sum(row["unnecessary_confirmation"] for row in answer_cases), len(answer_cases)),
        "critical_miss": proportion(sum(row["critical_miss"] for row in critical_cases), len(critical_cases)),
        "missing_reviews": sum(row["missing_review"] for row in scored),
    }


def report(fixture: dict, marks: dict) -> dict:
    cases = fixture["cases"]
    if unknown := marks.keys() - {case["id"] for case in cases}:
        raise ValueError("Unknown review IDs: " + ", ".join(sorted(unknown)))
    rows = [(case, score_case(case, marks.get(case["id"]))) for case in cases]
    selectors = {
        "category": lambda case: case["category"],
        "difficulty": lambda case: case["difficulty"],
        "turn_length": lambda case: "multiple" if len(case["turns"]) > 1 else "single",
        "disposition": lambda case: case["expected"]["disposition"],
    }
    return {
        "protocol": fixture["protocol_version"],
        "overall": aggregate(rows),
        "groups": {
            name: {
                group: aggregate((case, row) for case, row in rows if select(case) == group)
                for group in sorted({select(case) for case, _ in rows})
            }
            for name, select in selectors.items()
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reviews", type=Path, help="Reviewer marks in JSONL format")
    parser.add_argument("--fixture", type=Path, default=Path(__file__).with_name("fixture.json"))
    args = parser.parse_args()
    fixture = json.loads(args.fixture.read_text(encoding="utf-8"))
    marks = read_marks(args.reviews)
    output = report(fixture, marks)
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
