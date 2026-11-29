"""Composition of evidence-backed read-only tasks over the existing ARE."""
from dataclasses import dataclass
from pathlib import Path
import re

from engine import Task
from pipeline import JapaneseApeir
from dataset import GOALS, normalized
from model import inputs, load, predict

HERE = Path(__file__).resolve().parent
OBSERVATIONS = {"network":"回線の異常報告","camera":"カメラの異常報告","storage":"保存の異常報告"}
SIDES = {"in":"入口","out":"出口"}
BOUNDARY = re.compile(r"[。！？?!]+(?:\s*(?:あと|さらに|それから))?|[、,，]\s*(?:あと|さらに|それから)|\s+と\s+")


@dataclass(frozen=True)
class Context:
    scope: str
    goals: tuple[str,...]
    side: str | None = None
    mode: str | None = None

    def __post_init__(self):
        if self.side not in (*SIDES,None) or self.mode not in ("test","live",None) or any(goal not in GOALS for goal in self.goals):
            raise ValueError("Invalid context")


@dataclass(frozen=True)
class Ledger:
    scope: str
    mode: str
    in_counts: tuple[int, int]
    out_counts: tuple[int, int]
    issues: int

    def __post_init__(self):
        if self.mode not in ("test", "live") or any(
            type(value) is not int or value < 0 for value in (*self.in_counts, *self.out_counts, self.issues)
        ) or len(self.in_counts) != 2 or len(self.out_counts) != 2:
            raise ValueError("Invalid ledger summary")


class CompositeApeir:
    def __init__(self, checkpoint=None, *, segment=False):
        self.base = JapaneseApeir(HERE.parent/"japanese/artifacts")
        self.parser = load(checkpoint) if checkpoint else None
        self.segment = segment

    def goals(self, text, prior):
        if not text.strip() or len(text)>160:
            return []
        if self.parser is None:
            goal=self.base.classify(text)
            return [] if goal=="unknown" else [goal]
        model, thresholds=self.parser
        clauses=[part.strip() for part in BOUNDARY.split(text) if part.strip()] if self.segment else [text]
        if not clauses or len(clauses)>4:
            return []
        rows=[{"text":clause,"prior":prior,"expected":[]} for clause in clauses]
        groups=predict(model,inputs(rows,model.kind),thresholds)
        return sorted({goal for group in groups for goal in group}) if all(groups) else []

    def solve(self,text,frames,*,scope,context=None,mode=None,ledger=None):
        previous=context if context is not None and (context.scope,context.mode)==(scope,mode) else None
        goals=self.goals(text,list(previous.goals) if previous else [])
        if not goals:
            return {"goals":[],"status":"clarify","context":previous,"facts":{},
                    "answer":"調べたい対象と、診断・記録確認・仕組み・復旧案のどれが必要か教えてください。"}
        targets=[side for side,name in SIDES.items() if name in normalized(text)]
        side=targets[0] if len(targets)==1 else previous.side if not targets and previous else None
        # An audit at this depth yields the shared observations and read-only
        # knowledge. Every goal consumes that snapshot, never a model action.
        evidence=self.base.engine.solve(Task("audit",side,permit_operations=False,requested_depth=2),frames)
        if evidence["action"]>=3 or any(action>=3 for action in evidence["sequence"]):
            raise RuntimeError("Control candidate escaped research boundary")
        facts={place:[key for key in propositions if key in OBSERVATIONS]
               for place,propositions in evidence["facts"].items()}
        report=[]
        ledger_facts={}
        for goal in goals:
            if goal=="diagnose":
                details=[SIDES[place]+"の"+OBSERVATIONS[key] for place,keys in facts.items() for key in keys]
                report.append("、".join(details)+ "があります。" if details else "今回の観測から異常箇所は確定していません。")
            elif goal=="audit":
                if ledger is None or (ledger.scope, ledger.mode) != (scope, mode):
                    report.append("対象の通過台帳を取得できず、記録の整合性は未確認です。")
                    continue
                ledger_facts={place:counts for place,counts in (("in",ledger.in_counts),("out",ledger.out_counts))
                              if place in facts}
                report.extend(f"{SIDES[place]}の台帳は通過{counts[0]}件、未同期{counts[1]}件です。"
                              for place,counts in ledger_facts.items())
                if side is None:
                    report.append(f"この台帳の集計で検出した警告は{ledger.issues}件です。")
            elif goal=="explain":
                path=next((record for record in evidence["knowledge"] if record and record.get("steps")),None)
                report.append("同期の処理順は "+" → ".join(path["steps"])+" です。" if path else
                              "処理の根拠を取得できませんでした。")
            else:
                report.append("対象端末の最新状態と未同期記録を確認し、復旧操作は権限のある画面で確認してください。")
        if evidence["missing"]:
            report.append("未取得の観測があります。")
        return {"goals":goals,"status":"read-only","context":Context(scope,tuple(goals),side,mode),
                "facts":facts,"ledger_facts":ledger_facts,"evidence":evidence,"answer":"\n".join(report)}
