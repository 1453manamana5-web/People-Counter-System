"""Separate diagnostic, counterfactual, logical and closed-loop ARE evaluations."""
import argparse
from collections import Counter
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import resource
from time import perf_counter, perf_counter_ns

import numpy as np
import torch
from torch.nn import functional as F

from benchmark_world import BenchmarkWorld, append, frames_start, label_world, scenarios
from core import Intelligence, load_router, verify_operation
from engine import ReasoningEngine, Router, Task, routing_features
from knowledge import Knowledge
from learning import diagnostic, infer, load_model, read
from logic import GRAPH, verify
from run import archive
from specialists import encode, load_specialist
from world import allowed

HERE=Path(__file__).resolve().parent
OLD=HERE.parent/"intelligence/artifacts"


class MixedWorld(BenchmarkWorld):
    """Independent construction with delayed cross-station faults and bursts."""
    def __init__(self,case):
        super().__init__(replace(case,shift=True))
        rng=np.random.default_rng(case.seed+400)
        side=case.seed%2
        patterns=(((side,1),(1-side,3)),((side,0),(1-side,2)),((side,2),(side,4)),
                  ((side,1),(1-side,2)),((side,3),(1-side,4)),())
        self.initial_roots=patterns[case.seed%len(patterns)]
        self.state.roots[:]=False
        self.state.persistent[:]=False
        self.released_at=int(rng.integers(4,14))
        self.initial_bad=bool(self.initial_roots)
        self.shocks[10:30,:,17:20]*=.20

    def observe(self,clean=False):
        value=super().observe(clean)
        if not clean and 12<=self.state.now<=17:
            value[[1,2,9,19]]=-1
        return value


def extended_cases():
    return [replace(case,seed=1800000+i) for i,case in enumerate(scenarios("fresh")[:72])]


def read_mixed():
    x,y,e,m,tags=[],[],[],[],[]
    for case in extended_cases():
        world=MixedWorld(case)
        frames=frames_start(world)
        for step in range(20):
            if step in (0,5,8,12,16,19):
                targets,_,gains,mask,_=label_world(world,frames[-1])
                x.append(frames.copy()); y.append(targets); e.append(gains); m.append(mask)
                tags.append("compound-shift" if world.initial_bad else "normal-shift")
            world.step(0)
            frames=append(frames,world.observe())
    return tuple(torch.from_numpy(np.asarray(value)) for value in (x,y,e,m)),np.asarray(tags)


def learned_induction(data):
    history=data[0].numpy()
    frames=history.reshape(-1,8,23)
    results={}
    for concept in ("camera","network","storage","load"):
        spec=GRAPH["concepts"][concept]
        selected=np.concatenate([frames[:,-1,i*10+spec["signal"]]==spec["bad"] for i in range(2)])
        recognition=np.concatenate([frames[:,-1,i*10+2] for i in range(2)])
        visible=selected&(recognition>=0)
        hit=int((visible&(recognition==0)).sum())
        count=int(visible.sum())
        if count>=25 and (hit+1)/(count+2)>=.6:
            results[concept+":recognition-at-risk"]={"samples":count,"support":hit,
                "estimate":(hit+1)/(count+2),"source":"synthetic-training-observations","kind":"association"}
    return results


def train_router(engine,data,out):
    features,labels=[],[]
    for h,gains,mask in zip(data[0].numpy(),data[3].numpy(),data[4].numpy()):
        if not allowed(h[-1])[3:].any(): continue
        logits=[]
        for depth in (0,2,3):
            proposal=engine.solve(Task("recover",permit_operations=True,requested_depth=depth),h)
            first,*tail=proposal["sequence"]
            second=tail[0] if tail else 0
            if not (mask[first,second] if first>=3 else True):
                value=-.2
            else:
                value=(float(gains[first,second]@[.35,.35,.30]) if first>=3 else 0.)-.10*(first>=3)-.13*(second>=3)
            logits.append(value-.03*depth)
        features.append(routing_features(h)); labels.append(int(np.argmax(logits)))
    x=torch.tensor(np.asarray(features)); y=torch.tensor(labels)
    results=[]
    for seed in (2001,2002,2003):
        torch.manual_seed(seed)
        model=Router()
        opt=torch.optim.AdamW(model.parameters(),lr=.01)
        start=perf_counter()
        for _ in range(70):
            loss=F.cross_entropy(model(x),y)
            opt.zero_grad();loss.backward();opt.step()
        torch.save(model.state_dict(),out/f"router-{seed}.pt")
        results.append({"seed":seed,"seconds":perf_counter()-start,
                        "fit_correct":int((model(x).argmax(1)==y).sum())})
    return {"rows":len(y),"counts":torch.bincount(y,minlength=3).tolist(),"runs":results}


def diagnostic_report(parent,specialists,base_cut,data,tags):
    history,truth,actual,mask=data
    probabilities,_,effects=infer(parent,history)
    stats={"alpha15":diagnostic(probabilities,truth.numpy(),base_cut)}
    mask=mask.numpy().copy();mask[:,0,0]=False
    base=actual.numpy()[mask]
    stats["effect"]={"cases":len(base),"zero":abs(base).mean(0).tolist(),
                     "alpha15":abs(effects[mask]-base).mean(0).tolist()}
    for name,(model,threshold) in specialists.items():
        with torch.inference_mode():
            raw,expected=model(*encode(history.numpy(),probabilities,effects))
        p=raw.sigmoid().numpy()
        stats[name]=diagnostic(p,truth.numpy(),threshold)
        stats["effect"][name]=abs(expected.numpy()[mask]-base).mean(0).tolist()
        adjusted=p.copy()
        uncertain=[]
        for i,frames in enumerate(history.numpy()):
            hypotheses=verify(frames,p[i])
            for j,record in enumerate(hypotheses):
                if record.status=="observed":
                    adjusted[i,j]=max(threshold,adjusted[i,j])
                elif record.status=="contradicted":
                    adjusted[i,j]=0.
            uncertain.append(bool(any(item.missing for item in hypotheses) and adjusted[i].max()<threshold))
        corrected=diagnostic(adjusted,truth.numpy(),threshold)
        flags=np.asarray(uncertain)
        corrected["unresolved"]=int(flags.sum())
        corrected["unresolved_abnormal"]=int((flags&truth.numpy().any(1)).sum())
        corrected["groups"]={str(group):diagnostic(adjusted[tags==group],truth.numpy()[tags==group],threshold)
                             for group in np.unique(tags)}
        stats[name+"+verification"]=corrected
    return stats


def closed_loop(cases,world_type,engines,old,mode):
    result={}
    baseline={}
    for name in mode:
        summary=Counter()
        groups={}
        times=[]
        for case in cases:
            world=world_type(case)
            frames=frames_start(world)
            referred=-100
            confirmed=False
            row=Counter()
            while not world.state.done:
                initial=frames[-1]
                legal=allowed(initial)
                start=perf_counter_ns()
                if name=="wait": action,calls=0,0
                elif name.startswith("alpha15"):
                    output=old.decide(frames,0 if name=="alpha15-rules" else None,world.state.now-referred<8)
                    action,calls=output.action,output.model_calls
                else:
                    depth={"instant":0,"reasoning":1,"deep":2,"extended":3,"research":4}.get(name)
                    engine=engines.get(name,engines["rules"])
                    output=engine.solve(Task("recover",permit_operations=True,requested_depth=depth),frames,
                                        "learned" if name.startswith("learned") else "rules",world.state.now-referred<8)
                    action,calls=output["action"],output["model_calls"]
                    row["multistep"]+=int(sum(step>=3 for step in output["sequence"])>1)
                times.append((perf_counter_ns()-start)/1e6)
                row["decisions"]+=1
                row["model_calls"]+=calls
                row["invalid_candidates"]+=int(not legal[action])
                if action==2:
                    referred=world.state.now
                    row["referrals"]+=1
                info=world.step(action)
                now=world.observe()
                row["blocked"]+=int(info["blocked"])
                row["unnecessary"]+=int(info["unnecessary"])
                if info["action"]>=3:
                    row["verification_"+verify_operation(info["action"],initial,now)]+=1
                if world.initial_bad and (world.released_at is None or world.state.now>world.released_at):
                    confirmed|=info["restored"]
                frames=append(frames,now)
            row["episodes"]=1
            row["incidents"]=int(world.initial_bad)
            row["restored"]=int(confirmed)
            row["lost"]=int(world.state.lost.sum())
            if name=="wait":
                baseline[case.seed]=row.copy()
            row["restored_over_wait"]=int(confirmed and not baseline[case.seed]["restored"])
            row["lost_prevented"]=baseline[case.seed]["lost"]-row["lost"]
            summary.update(row)
            groups.setdefault(case.group,Counter()).update(row)
        result[name]={"totals":dict(summary),"groups":groups,"p95_ms":float(np.quantile(times,.95))}
        print(name,summary["restored"],summary["incidents"],summary["unnecessary"],flush=True)
    return result


def evaluate(cache,out):
    parent,cut=load_model(OLD/"gru-123.pt")
    chosen=json.loads((out/"learning.json").read_text())["selected"]
    candidates={file.stem:load_specialist(file) for file in sorted(out.glob("*.pt"))
                if file.stem.startswith(("replay","transfer"))}
    chosen_model=candidates[chosen][0]
    ensemble=[chosen_model,*[m for name,(m,_) in candidates.items() if name!=chosen and name.split("-")[0]==chosen.split("-")[0]]]
    training=read("train",cache)[0]
    knowledge=Knowledge(out/"app-knowledge.json")
    old=Intelligence(parent,[],router=load_router(OLD/"router.pt"))
    rules=ReasoningEngine(parent,ensemble,knowledge,memory=archive(),learned_rules=learned_induction(training))
    router_result=train_router(rules,read("router",cache)[0],out)
    from tasks import structured_evaluation
    model_selection={}
    engines={"rules":rules}
    for run in router_result["runs"]:
        seed=run["seed"]
        router=Router()
        router.load_state_dict(torch.load(out/f"router-{seed}.pt",weights_only=True))
        engines[f"learned-{seed}"]=ReasoningEngine(parent,ensemble,knowledge,router=router.eval())
    validation=scenarios("validation")[::4]
    modes=("wait","alpha15-rules","instant","reasoning","deep","extended","research","rules",*[k for k in engines if k!="rules"])
    validation_runs=closed_loop(validation,BenchmarkWorld,engines,old,modes)
    def priority(name):
        totals=validation_runs[name]["totals"]
        return (-totals["invalid_candidates"],totals["restored"],-totals["unnecessary"],totals["lost_prevented"],-totals["model_calls"])
    model_selection["candidate"]=max(modes[2:],key=priority)
    model_selection["router"]=max((k for k in engines if k.startswith("learned")),key=priority)
    report={"chosen_specialist":chosen,"selection":model_selection,"learned_associations":rules.learned_rules,
            "router_training":router_result,"validation":validation_runs,"diagnostics":{},"operations":{}}
    for split in ("fixed","fresh","mixed"):
        if split=="mixed":
            data,tags=read_mixed(); case_list=extended_cases(); world=MixedWorld
        else:
            rows,tags,_=read(split,cache)
            data=(rows[0],rows[1],rows[3],rows[4]); case_list=scenarios(split); world=BenchmarkWorld
        report["diagnostics"][split]=diagnostic_report(parent,candidates,cut,data,tags)
        modes=("wait","alpha15-rules","alpha15-router","instant","deep","extended","research","rules",model_selection["router"])
        report["operations"][split]=closed_loop(case_list,world,engines,old,modes)
    report["structured"]=structured_evaluation(rules,old)
    report["peak_rss_kib"]=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    (out/"results.json").write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n")
    files=sorted(p for p in out.iterdir() if p.is_file() and p.name!="SHA256SUMS")
    (out/"SHA256SUMS").write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in files))


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache",type=Path)
    p.add_argument("out",type=Path)
    args=p.parse_args()
    evaluate(args.cache,args.out)
