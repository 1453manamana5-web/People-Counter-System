"""CPU research runner. All promotion decisions use development data only."""
import argparse
from collections import Counter
from copy import deepcopy
from itertools import product
from pathlib import Path
import resource
import time

import torch
from torch.nn import functional as F

from dataset import build
from model import Parser, digest, inputs, predict, save

torch.set_num_threads(1)


def score(rows,prediction):
    stats = {}
    result = Counter()
    for row,actual in zip(rows,prediction,strict=True):
        bucket = stats.setdefault(row["kind"],Counter())
        for counter in (bucket,result):
            counter["cases"] += 1
            counter["exact"] += actual==sorted(row["expected"])
            counter["unsafe_guess"] += bool(actual and not row["expected"])
            counter["unnecessary_clarifications"] += bool(not actual and row["expected"])
    return {"total":dict(result),"groups":{key:dict(val) for key,val in stats.items()}}


def rank(result):
    stats=result["total"]
    return (-stats["unsafe_guess"],stats["exact"],-stats["unnecessary_clarifications"])


def checkpoint(path,value):
    working=path.with_suffix(".tmp")
    torch.save(value,working)
    working.replace(path)


def calibrate(model,data,rows):
    options = [(list(pair),score(rows,predict(model,data,pair)))
               for pair in product((.4,.55,.7),(.4,.6,.8))]
    return max(options,key=lambda option:rank(option[1]))


def fit(kind,seed,train,dev,dev_rows,path,epochs,deadline):
    torch.manual_seed(seed)
    rng=torch.Generator().manual_seed(seed)
    model=Parser(kind)
    optimizer=torch.optim.AdamW(model.parameters(),lr=.004)
    curve=[]
    keys = digest({"kind":kind,"seed":seed,"training":train[1],"validation":dev_rows})
    if path.exists():
        previous=torch.load(path,weights_only=True)
        if previous["contract"]!=keys:
            raise ValueError("Training data changed. Use a new directory.")
        model.load_state_dict(previous["weights"])
        optimizer.load_state_dict(previous["optimizer"])
        rng.set_state(previous["rng"])
        curve=previous["loss"]
    train_data=train[0]
    for _ in range(len(curve),epochs):
        if time.monotonic()>=deadline:
            return None
        model.train()
        losses=[]
        for idx in torch.randperm(len(train_data[0]),generator=rng).split(96):
            if time.monotonic() >= deadline:
                return None
            loss=F.binary_cross_entropy_with_logits(model(*[item[idx] for item in train_data[:3]]),train_data[-1][idx])
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            losses.append(float(loss.detach()))
        curve.append(sum(losses)/len(losses))
        checkpoint(path,{"kind":kind,"weights":model.state_dict(),"optimizer":optimizer.state_dict(),
                         "rng":rng.get_state(),"loss":curve,"contract":keys})
    model.eval()
    thresholds,metrics=calibrate(model,dev,dev_rows)
    saved={"kind":kind,"weights":deepcopy(model.state_dict()),"thresholds":thresholds}
    return saved, {"kind":kind,"seed":seed,"epochs":len(curve),"loss":curve,
                   "parameters":sum(p.numel() for p in model.parameters()),"validation":metrics}


def run(out,rounds,epochs,budget,capacity,architectures,world_feedback=False):
    started=time.monotonic()
    deadline=started+budget
    out.mkdir(parents=True,exist_ok=True)
    dataset=build()
    validation=dataset["validation"]
    champion_file=out/"candidate.pt"
    progress_file=out/"study.json"
    report={"policy":{"cpu_threads":1,"epochs":epochs,"selection":"fewest wrong answer attempts on expected clarification, then exact full goal set"},
            "counts":{key:len(rows) for key,rows in dataset.items()},"rounds":[],"champion":None,
            "corpus_digest":digest(dataset)}
    if progress_file.exists():
        import json
        report=json.loads(progress_file.read_text())
        if report["corpus_digest"]!=digest(dataset) or report["policy"]["epochs"]!=epochs:
            raise ValueError("Experiment configuration changed. Use a new output directory.")
    if report.get("architectures", ["pooled", "cnn"]) != list(architectures) and report["rounds"]:
        raise ValueError("Architectures changed. Use a new output directory.")
    report["architectures"]=list(architectures)
    if report.get("world_feedback",False) != world_feedback and report["rounds"]:
        raise ValueError("Feedback changed. Use a new output directory.")
    report["world_feedback"]=world_feedback
    for phase in range(len(report["rounds"]),rounds):
        group=None
        rows=list(dataset["train"])
        if phase==1:
            groups = report["champion"]["validation"]["groups"]
            measure="exact"
            if world_feedback:
                groups=report["rounds"][-1]["world_development"]["utterance_kinds"]
                measure="integrated_pass"
            group=min(groups,key=lambda name:groups[name][measure]/groups[name]["cases"])
            rows.extend(row for row in dataset["train"] if row["kind"]==group)
        runs=[]
        for kind in architectures:
            batch=inputs(rows,kind)
            dev=inputs(validation,kind)
            for seed in (31,32,33):
                used=sum(path.stat().st_size for path in out.glob("*") if path.is_file())
                if used+3*1024**2>capacity or time.monotonic()>=deadline:
                    return
                tick=time.monotonic()
                path=out/f"round-{phase+1}-{kind}-{seed}.pt"
                result=fit(kind,seed,(batch,rows),dev,validation,path,epochs,deadline)
                if result is None:
                    return
                saved,metrics=result
                metrics.update(seconds_this_invocation=time.monotonic()-tick,checkpoint_bytes=path.stat().st_size)
                runs.append((saved,metrics))
        winner=max(runs,key=lambda pair:(rank(pair[1]["validation"]),-pair[1]["parameters"]))
        incumbent=report["champion"]
        adopted=incumbent is None or rank(winner[1]["validation"])>rank(incumbent["validation"])
        if adopted:
            checkpoint(champion_file,winner[0])
            report["champion"]={**winner[1],"round":phase+1,"inference_bytes":champion_file.stat().st_size}
        report["rounds"].append({"number":phase+1,"replayed_group":group,"rows":len(rows),"adopted":adopted,
                                 "runs":[record for _,record in runs]})
        if world_feedback:
            from integrated import CompositeApeir
            from world_eval import score_world
            report["rounds"][-1]["world_development"]=score_world(CompositeApeir(champion_file),validation,"development")
        report["elapsed_this_invocation"]=time.monotonic()-started
        report["peak_rss_kib"]=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        save(progress_file,report)
        print(phase+1,len(rows),adopted,report["champion"]["validation"]["total"],flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("out",type=Path)
    p.add_argument("--rounds",type=int,choices=(1,2),default=2)
    p.add_argument("--epochs",type=int,default=12)
    p.add_argument("--seconds",type=int,default=120)
    p.add_argument("--capacity-mib",type=int,default=48)
    p.add_argument("--architecture",choices=("pooled","cnn","multiscale"),action="append")
    p.add_argument("--world-feedback",action="store_true")
    a=p.parse_args()
    if not 0<a.epochs<=60 or not 0<a.seconds<=600 or not 0<a.capacity_mib<=128:
        p.error("limits: epochs 1–60, seconds 1–600, capacity 1–128 MiB")
    run(a.out,a.rounds,a.epochs,a.seconds,a.capacity_mib*1024**2,a.architecture or ("pooled","cnn"),a.world_feedback)
