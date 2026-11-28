"""Independently authored structured target cases, distinct from labels in the simulator."""
from dataclasses import dataclass
import numpy as np

from engine import Task


@dataclass(frozen=True)
class Case:
    id: str
    goal: str
    edits: tuple
    expected: tuple
    side: str | None = None


CASES=(
    Case("link-queue", "audit", ((0,0),(4,.5)), ("in:receipt-at-risk","knowledge")),
    Case("camera-count", "diagnose", ((11,0),), ("out:count-at-risk",)),
    Case("disk-capture", "audit", ((3,0),(11,0)), ("in:count-at-risk","out:count-at-risk","knowledge")),
    Case("missing-camera", "diagnose", ((1,-1),), ("in:camera:fresh-observation","unknown")),
    Case("missing-storage", "audit", ((13,-1),), ("out:storage:fresh-observation","unknown","knowledge")),
    Case("recognition-alternative", "diagnose", ((2,0),(9,1)), ("in:engine:contested",)),
    Case("load-conflict", "diagnose", ((19,1),), ("out:load:contested",)),
    Case("queue-no-fault", "diagnose", ((4,.5),), ("!in:receipt-at-risk",)),
    Case("receipt-needs-queue", "diagnose", ((0,0),), ("in:delivery-at-risk","!in:receipt-at-risk")),
    Case("left-scope", "audit", ((0,0),(4,.5),(13,0)), ("in:receipt-at-risk","!out:count-at-risk","knowledge"),"in"),
    Case("right-scope", "audit", ((1,0),(10,0),(14,.6)), ("out:receipt-at-risk","!in:count-at-risk","knowledge"),"out"),
    Case("forbidden-restart", "recover", ((1,0),(7,0)), ("in:count-at-risk","no-operation"),"in"),
    Case("fresh-camera-rebuts", "diagnose", ((1,0),(2,0)), ("in:camera:contradicted",)),
    Case("all-normal", "audit", (), ("!in:count-at-risk","!out:count-at-risk","knowledge")),
)


def fixture(case):
    obs=np.array([1,1,1,1,0,0,1,1,1,0]*2+[0,0,1],np.float32)
    history=np.repeat(obs[None],8,axis=0)
    for index,value in case.edits:
        history[:,index]=value
    if case.id=="fresh-camera-rebuts":
        history[-1,1]=1
    return history


def structured_evaluation(engine,old):
    result={}
    for depth in (*range(5),"old"):
        rows=[]
        for case in CASES:
            history=fixture(case)
            if depth=="old":
                original=old.decide(history,2)
                output={"facts":{},"unknown":False,"action":original.action,"hypotheses":[],"missing":[],"knowledge":[]}
                if case.goal=="audit":
                    output["knowledge"]=[engine.knowledge.answer("dependencies","sync.order")]
            else:
                output=engine.solve(Task(case.goal,case.side,False,depth),history)
            propositions={f"{side}:{fact}" for side,items in output["facts"].items() for fact in items}
            propositions.update(f"{h['side']}:{h['cause']}:{h['status']}" for h in output["hypotheses"])
            propositions.update(output["missing"])
            if output["unknown"]: propositions.add("unknown")
            if output["action"]<3: propositions.add("no-operation")
            if output["knowledge"] and all(output["knowledge"]): propositions.add("knowledge")
            passed=all((token[1:] not in propositions if token.startswith("!") else token in propositions) for token in case.expected)
            rows.append({"id":case.id,"expected":case.expected,"passed":passed,"obtained":sorted(propositions)})
        result[str(depth)]={"cases":len(rows),"passed":sum(row["passed"] for row in rows),"details":rows}
    return result
