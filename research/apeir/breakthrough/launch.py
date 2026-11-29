"""Run a bounded local collection of training and learning-curve experiments."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

from experiment import write

HERE = Path(__file__).resolve().parent


def directory_size(directory):
    return sum(path.stat().st_size for path in directory.rglob('*') if path.is_file())


def launch(args):
    args.out.mkdir(parents=True,exist_ok=True)
    root=args.out.resolve()
    jobs=[('scratch',73,0),('ruri',73,0),
          ('scratch',79,args.curriculum_at),('ruri',79,args.curriculum_at)]
    job_contract={'jobs':jobs,'epochs':args.epochs,'memory_mib':args.memory_mib,'features':str(args.features.resolve())}
    # Store the exact contract before starting a child so the probes can be resumed.
    manifest=root/'launcher.json'
    contract_data=json.loads(json.dumps(job_contract))
    if manifest.exists():
        state=json.loads(manifest.read_text())
        if state['contract']!=contract_data:
            raise ValueError('Launcher settings changed. Choose a new output directory.')
    else:
        state={'contract':contract_data,'status':{},'finished':False}
    cap=args.capacity_mib*1024**2
    end=time.monotonic()+args.seconds
    for kind,seed,curriculum in jobs:
        name=f'{kind}-{seed}'
        if state['status'].get(name)=='finished':
            continue
        remaining=int(end-time.monotonic())
        quota=min(24,(cap-directory_size(root))//1024**2-1)
        if remaining<4 or quota<8:
            break
        write(manifest,state)
        command=[sys.executable,str(HERE/'experiment.py'),str(root/name),kind,'--seed',str(seed),
                 '--epochs',str(args.epochs),'--seconds',str(remaining-2),'--threads','1',
                 '--capacity-mib',str(quota),'--memory-mib',str(args.memory_mib),
                 '--curriculum-at',str(curriculum)]
        if kind=='ruri':
            command.extend(('--features',str(args.features.resolve())))
        try:
            result=subprocess.run(command,check=True,capture_output=True,text=True,timeout=remaining)
        except subprocess.TimeoutExpired:
            state['status'][name]='deadline'
            write(manifest,state)
            return
        print(result.stdout,end='',flush=True)
        state['status'][name]=result.stdout.splitlines()[-1]
        write(manifest,state)
        if state['status'][name]!='finished':
            break
    state['finished']=all(value=='finished' for value in state['status'].values()) and len(state['status'])==len(jobs)
    write(manifest,state)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('out',type=Path)
    p.add_argument('features',type=Path)
    p.add_argument('--seconds',type=int,default=240)
    p.add_argument('--capacity-mib',type=int,default=48)
    p.add_argument('--memory-mib',type=int,default=900)
    p.add_argument('--epochs',type=int,default=10)
    p.add_argument('--curriculum-at',type=int,default=5)
    args=p.parse_args()
    if not (10<=args.seconds<=900 and 24<=args.capacity_mib<=128 and 150<=args.memory_mib<=1500
            and 1<=args.epochs<=60 and 0<=args.curriculum_at<=args.epochs):
        p.error('Invalid local limits')
    launch(args)
