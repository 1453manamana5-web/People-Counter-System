"""Versioned read-only evidence graph and independent observation verifier."""
from dataclasses import dataclass
import json
from pathlib import Path

import numpy as np

HERE=Path(__file__).resolve().parent
GRAPH=json.loads((HERE/"graph.json").read_text())
ROOTS=tuple(GRAPH["concepts"])
SIDES=("in","out")


@dataclass(frozen=True)
class Hypothesis:
    side: str
    cause: str
    score: float
    status: str
    support: tuple[str,...]
    opposing: tuple[str,...]
    missing: tuple[str,...]


def verify(history, probabilities):
    items=[]
    for side_index,side in enumerate(SIDES):
        block=history[:,side_index*10:side_index*10+10]
        for root_index,(cause,spec) in enumerate(GRAPH["concepts"].items()):
            key=spec["signal"]
            now=block[-1,key]
            channel=block[:,key]
            visible=channel[channel>=0]
            support=[]
            opposing=[]
            missing=[]
            if now<0:
                missing.append(f"{side}:{cause}:fresh-observation")
                if len(visible) and visible[-1]==spec["bad"]:
                    support.append("earlier-unhealthy-report")
            elif now!=spec["bad"]:
                opposing.append("latest-healthy-report")
                if len(visible)>1 and visible[-2]==spec["bad"]:
                    support.append("earlier-unhealthy-report")
            elif cause=="engine":
                support.append("recognition-signal-low")
                if block[-1,1]!=1 or block[-1,9]!=0:
                    missing.append(f"{side}:separate-camera-engine-load")
                    if block[-1,1]==0 or block[-1,9]==1:
                        opposing.append("alternative-explanation")
            elif cause=="load":
                support.append("reported-load")
                if block[-1,2]==1 or len(visible)>1 and visible[-2]!=visible[-1]:
                    opposing.append("conflicting-or-changing-telemetry")
            else:
                support.append("latest-unhealthy-report")
            if not support and not opposing:
                status="unknown"
            elif opposing and not support:
                status="contradicted"
            elif opposing and support==["earlier-unhealthy-report"]:
                status="contradicted"
            elif opposing:
                status="contested"
            elif support==["earlier-unhealthy-report"]:
                status="possible"
            elif cause in ("engine","load"):
                status="possible"
            else:
                status="observed"
            items.append(Hypothesis(side,cause,float(probabilities[side_index*5+root_index]),
                                  status,tuple(support),tuple(opposing),tuple(missing)))
    return tuple(items)


def consequences(facts, limit=4):
    """Rules infer potential consequences with provenance, never certain root causes."""
    known={fact:(fact,) for fact in sorted(facts)}
    for _ in range(limit):
        additions={}
        for rule in GRAPH["manual_rules"]:
            result=rule["produces"]
            if result not in known and all(fact in known for fact in rule["requires"]):
                proof=tuple(dict.fromkeys(step for fact in rule["requires"] for step in known[fact]))
                additions.setdefault(result,(*proof,rule["id"]))
        if not additions:
            break
        known.update(additions)
    return known


def evidence_features(history):
    """Observed value, presence, ages, disagreement and missingness by channel."""
    latest=history[:,-1,:]
    present=history>=0
    positions=np.arange(1,history.shape[1]+1)[None,:,None]
    last_index=(present*positions).max(1)-1
    old=np.take_along_axis(history,np.maximum(last_index,0)[:,None,:],axis=1)[:,0,:]
    old=np.where(last_index>=0,old,-1)
    age=(history.shape[1]-1-last_index)/history.shape[1]
    return np.concatenate((latest,old,age,present.mean(1),
                           (history==0).mean(1),(history==1).mean(1)),axis=1).astype(np.float32)
