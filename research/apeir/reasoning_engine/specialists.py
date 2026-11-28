"""Learn transfer corrections and paired-effect residuals without holdout labels."""
import argparse
import json
from pathlib import Path
from time import perf_counter

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from learning import infer, load_model, read, threshold_for
from logic import evidence_features

HERE=Path(__file__).resolve().parent
INTELLIGENCE=HERE.parent/"intelligence/artifacts"
torch.set_num_threads(1)


class Specialists(nn.Module):
    def __init__(self, inputs):
        super().__init__()
        self.inputs=inputs
        self.encoder=nn.Sequential(nn.Linear(inputs,48),nn.SiLU(),nn.Linear(48,32),nn.SiLU())
        self.diagnose=nn.Linear(32,10)
        self.effect=nn.Linear(32,9*9*3)

    def forward(self,x,probability,effect):
        hidden=self.encoder(x)
        return torch.logit(probability.clamp(.001,.999))+self.diagnose(hidden), effect+self.effect(hidden).reshape(-1,9,9,3)


def encode(history,p,delta):
    x=np.concatenate((evidence_features(history),p),axis=1)
    return tuple(torch.from_numpy(v) for v in (x,p,delta))


def load_specialist(path):
    checkpoint=torch.load(path,weights_only=True)
    model=Specialists(checkpoint["inputs"])
    model.load_state_dict(checkpoint["weights"])
    return model.eval(),checkpoint["threshold"]


def fit(cache,out):
    old=load_model(INTELLIGENCE/"gru-123.pt")[0]
    sets={}
    for split in ("train","adaptation","validation"):
        data,_,_=read(split,cache)
        probability,_,delta=infer(old,data[0])
        sets[split]=(*encode(data[0].numpy(),probability,delta),data[1],data[3],data[4])
    results={}
    for policy in ("transfer","replay"):
        training=sets["adaptation"] if policy=="transfer" else tuple(
            torch.cat((a,b)) for a,b in zip(sets["train"],sets["adaptation"]))
        for seed in (1601,1602,1603):
            name=f"{policy}-{seed}"
            torch.manual_seed(seed)
            model=Specialists(training[0].shape[1])
            for layer in (model.diagnose,model.effect):
                nn.init.zeros_(layer.weight)
                nn.init.zeros_(layer.bias)
            opt=torch.optim.AdamW(model.parameters(),lr=.0015)
            rng=torch.Generator().manual_seed(seed)
            curve=[]
            start=perf_counter()
            for _ in range(16):
                errors=[]
                for idx in torch.randperm(len(training[0]),generator=rng).split(96):
                    x,p,e,y,actual,mask=(a[idx] for a in training)
                    diagnosis,effect=model(x,p,e)
                    cost=F.binary_cross_entropy_with_logits(diagnosis,y.float(),pos_weight=torch.full((10,),1.6))
                    cost+=.8*F.smooth_l1_loss(effect[mask],actual[mask])
                    opt.zero_grad()
                    cost.backward()
                    opt.step()
                    errors.append(float(cost.detach()))
                curve.append(float(np.mean(errors)))
            x,p,e,y,target,mask=sets["validation"]
            with torch.inference_mode():
                diagnosis,effect=model.eval()(x,p,e)
            threshold=threshold_for(diagnosis.sigmoid().numpy(),y.numpy())
            from learning import diagnostic
            metrics=diagnostic(diagnosis.sigmoid().numpy(),y.numpy(),threshold)
            mask=mask.clone()
            mask[:,0,0]=False
            mae=(effect[mask]-target[mask]).abs().mean(0).tolist()
            path=out/(name+".pt")
            torch.save({"inputs":model.inputs,"weights":model.state_dict(),"threshold":threshold},path)
            results[name]={"seed":seed,"rows":len(training[0]),"threshold":threshold,
                           "seconds":perf_counter()-start,"bytes":path.stat().st_size,
                           "curve":curve,"validation":metrics,"effect_mae":mae}
    def merit(row):
        d=row["validation"]
        return d["exact"]-4*d["severe_missed"]-1.5*d["missed"]-.3*d["false_alarms"],-row["effect_mae"][-1]
    selected=max(results,key=lambda name:merit(results[name]))
    (out/"learning.json").write_text(json.dumps({"selected":selected,"runs":results},indent=2)+"\n")
    print(selected,flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache",type=Path)
    parser.add_argument("out",type=Path)
    args=parser.parse_args()
    fit(args.cache,args.out)
