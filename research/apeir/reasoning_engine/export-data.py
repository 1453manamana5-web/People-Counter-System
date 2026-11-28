"""Export benchmark provenance and verify that splits have disjoint scenario IDs."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

import numpy as np

from benchmark import extended_cases
from benchmark_world import SEEDS
from tasks import CASES


def main(cache,out):
    seen=set()
    rows={}
    for name in ("train","adaptation","router","validation","fixed","fresh"):
        path=cache/(name+".npz")
        with np.load(path) as data:
            seed_set={int(seed) for seed in data["seed"]}
            if seen&seed_set:
                raise ValueError("Scenario ID leaked between partitions")
            seen|=seed_set
            labels,counts=np.unique(data["tags"],return_counts=True)
            rows[name]={"scenarios":len(seed_set),"observations":len(data["history"]),
                       "profile_counts":dict(zip(labels.tolist(),counts.tolist())),
                       "seed_band":SEEDS[name],"cache_sha256":sha256(path.read_bytes()).hexdigest()}
    mixed=[case.seed for case in extended_cases()]
    if set(mixed)&seen:
        raise ValueError("Mixed environment interferes with prior partitions")
    rows["mixed"]={"scenarios":len(mixed),"observations":len(mixed)*6,"first_seed":min(mixed),"last_seed":max(mixed)}
    rows["authored"]={"cases":len(CASES),"case_ids":[case.id for case in CASES]}
    out.write_text(json.dumps(rows,indent=2)+"\n")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache",type=Path)
    p.add_argument("out",type=Path)
    a=p.parse_args()
    main(a.cache,a.out)
