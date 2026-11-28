"""Calibrate errors on validation, audit alternatives, and save verified episodes."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
from time import perf_counter

import numpy as np
import torch

from benchmark import MixedWorld, OLD, extended_cases, read_mixed
from benchmark_world import append, frames_start
from core import verify_operation
from engine import ReasoningEngine, Task
from learning import infer, load_model, read
from specialists import encode, load_specialist
from world import allowed


def records(data,parent,model):
    history,truth,actual,mask=data
    p,_,old=infer(parent,history)
    with torch.inference_mode():
        logits,estimate=model(*encode(history.numpy(),p,old))
    legal=mask.numpy().copy()
    legal[:,0,0]=False
    return logits.sigmoid().numpy(),abs(estimate.numpy()[legal]-actual.numpy()[legal]),truth.numpy()


def audit(cache,out):
    parent,_=load_model(OLD/"gru-123.pt")
    selection=json.loads((out/"learning.json").read_text())["selected"]
    model,limit=load_specialist(out/(selection+".pt"))
    engine=ReasoningEngine(parent,[model])
    splits={}
    for name in ("validation","fixed","fresh","mixed"):
        if name=="mixed":
            batch,_=read_mixed()
        else:
            source,*_=read(name,cache)
            batch=(source[0],source[1],source[3],source[4])
        splits[name]=records(batch,parent,model)
    p,err,truth=splits["validation"]
    intervals=np.quantile(err,.90,axis=0,method="higher")
    selected=np.quantile(abs(p-.5).mean(1),.10,method="higher")
    calibration={}
    for name,(p,err,truth) in splits.items():
        predicted=p>=limit
        alert=predicted.any(1)
        critical=(truth.sum(1)>1)|truth[:,[3,8]].any(1)
        low_confidence=abs(p-.5).mean(1)<=selected
        calibration[name]={"effect_pairs":len(err),"coverage":(err<=intervals).mean(0).tolist(),
            "low_confidence":int(low_confidence.sum()),
            "critical_misses":int((critical&~alert).sum()),
            "critical_misses_marked_for_review":int((critical&~alert&low_confidence).sum())}

    # This tape is only an evaluation artifact. It is never searched by ARE
    # or used for fitting these candidates.
    episodes=[]
    start=perf_counter()
    for case in extended_cases()[::9]:
        world=MixedWorld(case)
        frames=frames_start(world)
        for _ in range(36):
            before=frames[-1]
            proposal=engine.solve(Task("recover",permit_operations=True,requested_depth=3),frames)
            chosen=proposal["action"]
            if not allowed(before)[chosen]:
                raise ValueError("Guard mismatch")
            event=world.step(chosen)
            after=world.observe()
            if chosen>=3:
                check=verify_operation(chosen,before,after)
                episodes.append({"seed":case.seed,"tick":world.state.now,
                    "task":{"goal":"recover","side":None},"observation":before.tolist(),
                    "action":chosen,"plan":proposal["sequence"],"post_observation":after.tolist(),
                    "status":check,"source":"research-simulator",
                    "simulator_event":{"blocked":event["blocked"],"unnecessary":event["unnecessary"]}})
            frames=append(frames,after)
    path=out/"evaluation-experiences.json.gz"
    path.write_bytes(gzip.compress(json.dumps(episodes,separators=(",",":")).encode(),mtime=0))
    result={"radius":intervals.tolist(),"low_confidence_cutoff":float(selected),"calibration":calibration,
            "experience":{"cases":len(episodes),"bytes":path.stat().st_size,"seconds":perf_counter()-start}}
    (out/"audit.json").write_text(json.dumps(result,indent=2)+"\n")
    with (out/"AUDIT-SHA256SUMS").open("w") as index:
        for name in ("audit.json","evaluation-experiences.json.gz"):
            index.write(f"{hashlib.sha256((out/name).read_bytes()).hexdigest()}  {name}\n")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache",type=Path)
    p.add_argument("out",type=Path)
    a=p.parse_args()
    audit(a.cache,a.out)
