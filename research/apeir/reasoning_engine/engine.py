"""ARE consumes structured, observable evidence and returns bounded proposals."""
from dataclasses import asdict, dataclass

import numpy as np
import torch

from core import DEPTHS, possible_plans
from logic import SIDES, consequences, verify
from planning import strong_rules
from specialists import encode
from world import allowed


@dataclass(frozen=True)
class Task:
    goal: str
    side: str | None = None
    permit_operations: bool = False
    requested_depth: int | None = None

    def __post_init__(self):
        if self.goal not in ("diagnose","recover","explain","audit") or self.side not in (*SIDES,None):
            raise ValueError("Unknown structured task")
        if type(self.permit_operations) is not bool:
            raise ValueError("Operation permission must be a trusted boolean")
        if self.requested_depth is not None and (
            type(self.requested_depth) is not int or self.requested_depth not in range(len(DEPTHS))
        ):
            raise ValueError("Unsupported reasoning depth")


class Router(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.layers=torch.nn.Sequential(torch.nn.Linear(7,16),torch.nn.SiLU(),torch.nn.Linear(16,3))

    def forward(self,features):
        return self.layers(features)


def routing_features(frames):
    obs=frames[-1]
    return np.asarray([float((obs<0).mean()),float((frames<0).mean()),float((obs[[0,1,2,3,10,11,12,13]]==0).mean()),
        float(allowed(obs)[3:].sum()/6),float(allowed(obs)[5:].sum()/4),float(obs[[4,14]].clip(0,1).mean()),
        float((abs(obs-frames[0])>.3).mean())],np.float32)


class ReasoningEngine:
    def __init__(self, parent, specialists, knowledge=None, memory=None, router=None, learned_rules=None):
        self.parent=parent
        self.specialists=specialists
        self.knowledge=knowledge
        self.memory=memory
        self.router=router
        self.learned_rules=learned_rules or {}

    @torch.inference_mode()
    def infer(self,frames,ensemble=False):
        history=torch.from_numpy(frames[None])
        raw,_,base=self.parent(history)
        features=encode(frames[None],raw.sigmoid().numpy(),base.numpy())
        models=self.specialists if ensemble else self.specialists[:1]
        predictions=[model(*features) for model in models]
        probabilities=np.stack([row[0].sigmoid().numpy()[0] for row in predictions])
        effects=np.stack([row[1].numpy()[0] for row in predictions])
        return probabilities.mean(0),effects.mean(0),effects.std(0),len(models)+1

    def depth(self,task,frames,policy):
        if task.requested_depth is not None:
            return task.requested_depth
        if policy=="learned" and self.router is not None and task.goal=="recover":
            with torch.inference_mode():
                return (0,2,3)[int(self.router(torch.from_numpy(routing_features(frames))).argmax())]
        if task.goal in ("audit","explain"):
            return 2
        return 3 if task.goal=="recover" and allowed(frames[-1])[5:].sum()>=2 else 1

    def solve(self,task,frames,policy="rules",referred=False):
        frames=np.asarray(frames,dtype=np.float32)
        if frames.shape!=(8,23) or not np.isfinite(frames).all() or (frames<-1).any() or (frames>1).any():
            raise ValueError("Invalid observation window")
        obs=frames[-1]
        depth=self.depth(task,frames,policy)
        eligible=allowed(obs)
        if task.side:
            for action in range(3,9):
                if (action-3)%2!=SIDES.index(task.side):
                    eligible[action]=False
        if not task.permit_operations or task.goal!="recover":
            eligible[3:]=False
        if referred:
            eligible[2]=False
        candidates=np.flatnonzero(eligible[3:])+3
        rule=strong_rules(obs)
        fallback=rule if eligible[rule] else 1
        if candidates.size and fallback<3:
            fallback=int(candidates[0])
        action=fallback
        sequence=(action,)
        calls=0
        effects=spread=None
        hypotheses=()
        result={"goal":task.goal,"side":task.side,"depth":DEPTHS[depth],"facts":{},"missing":[],
                "hypotheses":[],"unknown":False,"learned_findings":[],"knowledge":[]}
        if depth>0:
            probabilities,effects,spread,calls=self.infer(frames,depth==4)
            if depth==4 and self.memory is not None:
                related,distance=self.memory.find(frames[-3:])
                if related and distance <= .12:
                    result["memory"]={"matches":len(related),"version":related[0].version,
                                      "purpose":"similarity-only"}
            if depth>1:
                hypotheses=verify(frames,probabilities)
                for i,side in enumerate(SIDES):
                    if task.side not in (None,side):
                        continue
                    entries=[item for item in hypotheses if item.side==side]
                    facts={item.cause for item in entries if item.status=="observed"}
                    if obs[10*i+4]>0:
                        facts.add("queued")
                    result["facts"][side]=consequences(facts)
                    sources={entry.cause for entry in entries if entry.support}
                    for cause in sorted(sources):
                        key=f"{cause}:recognition-at-risk"
                        if key in self.learned_rules:
                            result["learned_findings"].append({"side":side,"rule":key,**self.learned_rules[key]})
                result["hypotheses"]=[asdict(item) for item in hypotheses if task.side in (None,item.side) and
                                      (item.score>=.22 or item.support or item.missing)]
                result["missing"]=sorted({fact for item in hypotheses if task.side in (None,item.side) for fact in item.missing})
                result["unknown"]=bool(result["missing"] and not any(
                    item.status=="observed" and task.side in (None,item.side) for item in hypotheses))
            else:
                result["hypotheses"]=[{"side":SIDES[i//5],"cause":i%5,"score":float(p),"status":"unverified"}
                                      for i,p in enumerate(probabilities) if p>=.3 and task.side in (None,SIDES[i//5])]
        if depth>=2 and self.knowledge is not None and task.goal in ("audit","explain"):
            result["knowledge"]=[self.knowledge.answer("dependencies",key) for key in ("sync.order","station.recovery")]
        if depth>=3 and len(candidates) and effects is not None:
            plans=[pair for pair in dict.fromkeys(possible_plans(obs)) if eligible[pair[0]] and
                   (pair[1]==0 or task.side in (None,SIDES[(pair[1]-3)%2]))][:24]
            def value(pair):
                a,b=pair
                cost=.11*(a>=3)+.18*(b>=3)+.04*(a==0 and b!=0)
                return float((effects[a,b]-.65*spread[a,b]) @ [.35,.35,.30])-cost
            pair=max(plans,key=value)
            anchor=(fallback if fallback>=3 else 0,0)
            if pair[0]>=3 and value(pair)>=max(.11,value(anchor)+.07):
                action=pair[0]
                sequence=pair
        # Avoid restarting recognition when visible camera is healthy and load is
        # reported, unless the recognition fault is corroborated by low-load history.
        if depth>=2 and action>=7:
            offset=((action-7)%2)*10
            block=frames[:,offset:offset+10]
            low_recognition=(block[:,1]==1)&(block[:,2]==0)&(block[:,9]==0)
            if obs[offset+9]==1 and not low_recognition.any():
                safer=[int(a) for a in candidates if a<7]
                action=safer[0] if safer else 1
                sequence=(action,)
        if not eligible[action]:
            action=1
            sequence=(1,)
        result.update(action=action,sequence=sequence,model_calls=calls)
        return result
