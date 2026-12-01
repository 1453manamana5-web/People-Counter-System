"""Train a Japanese program generator with query/value LoRA on Qwen2.5."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import random
import time

import torch
from torch import nn
from transformers import AutoModelForCausalLM, AutoTokenizer

from corpus import input_text, rows
from program import decode

PROMPT = (
    'Apeir人数管理。依頼から次のコードだけを出力。最後の依頼を優先して、必要なら前の依頼を参照。\n'
    '不明・取消はU、仕様質問はK。数値計算F＋種別(o在室 a時間当たり bバッチ r残件 u誤差 s滞在面積 x率差)。\n'
    '実行案はWに続けて12文字ずつ、複数は;で区切る。'
    '目標(c通過 o在室 d滞在 a未同期 i整合 h診断 r復旧 x比較)、対象(i入口 o出口 b全体)、'
    '運用(c現行 t試験 l本番)、日(c現行 t今日 y昨日 p前回)、権限(r参照 f変更禁止 w操作)、'
    '比較日(_なし t今日 y昨日 p前回)、操作(_なし s同期 vカメラ e認識)、'
    '条件(_なし p未同期 n未同期なし f異常 g正常 d減少)、条件の対象・運用・日、依存番号(_なし)。\n'
    '例「今日の出口の通過数」→Wcoctr_______\n'
    '例「入口に本番で未送信があれば試験の出口の診断」→Whotcr__pilc_\n'
    '例「取り消します」→U\n'
)


class LowRank(nn.Module):
    def __init__(self,layer,rank):
        super().__init__()
        self.layer=layer
        self.down=nn.Parameter(torch.empty(rank,layer.in_features))
        self.up=nn.Parameter(torch.zeros(layer.out_features,rank))
        nn.init.kaiming_uniform_(self.down,a=5**.5)
        self.scale=2

    def forward(self,x):
        first=nn.functional.linear(x,self.down.to(x.dtype))
        return self.layer(x)+self.scale*nn.functional.linear(first,self.up.to(x.dtype))


def file_hash(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


class Qwen:
    def __init__(self,source,weights=None,device='cpu',adapt=False):
        self.device=torch.device(device)
        self.tokenizer=AutoTokenizer.from_pretrained(source,local_files_only=True)
        self.model=AutoModelForCausalLM.from_pretrained(source,local_files_only=True,dtype=torch.bfloat16)
        for value in self.model.parameters():
            value.requires_grad_(False)
        self.adapter={}
        if adapt or weights is not None:
            for i,layer in enumerate(self.model.model.layers[-8:]):
                for name in ('q_proj','v_proj'):
                    block=LowRank(getattr(layer.self_attn,name),12)
                    setattr(layer.self_attn,name,block)
                    self.adapter[f'{i}.{name}.down']=block.down
                    self.adapter[f'{i}.{name}.up']=block.up
        self.model.to(self.device).eval()
        if weights is not None:
            capsule=torch.load(weights,map_location=self.device,weights_only=True)
            if capsule['signature']['base']!=file_hash(Path(source)/'model.safetensors'):
                raise ValueError('Wrong upstream weights')
            self.set_adapter(capsule['weights'])

    def prompt(self,row):
        messages=[
            {'role':'system','content':PROMPT},
            {'role':'user','content':input_text(row)}
        ]
        return self.tokenizer.apply_chat_template(messages,tokenize=False,add_generation_prompt=True)

    def set_adapter(self,weights):
        with torch.no_grad():
            if weights.keys()!=self.adapter.keys():
                raise ValueError('Wrong LoRA layers')
            for name,value in weights.items():
                self.adapter[name].copy_(value)

    @torch.inference_mode()
    def generate(self,problems):
        self.tokenizer.padding_side='left'
        out=[]
        for i in range(0,len(problems),8):
            prompts=[self.prompt(row) for row in problems[i:i+8]]
            items=self.tokenizer(prompts,return_tensors='pt',padding=True,add_special_tokens=False).to(self.device)
            tokens=self.model.generate(**items,max_new_tokens=34,do_sample=False,
                                       pad_token_id=self.tokenizer.pad_token_id,
                                       eos_token_id=self.tokenizer.eos_token_id)
            generated=self.tokenizer.batch_decode(tokens[:,items['input_ids'].shape[1]:],skip_special_tokens=True)
            out.extend(text.strip().split('\n')[0] for text in generated)
        return out


def fit(args):
    torch.set_num_threads(args.threads)
    torch.manual_seed(args.seed)
    began=time.monotonic()
    arch=Qwen(args.base,adapt=True,device=args.device)
    corpus=rows()
    groups=defaultdict(list)
    for item in corpus['train']:
        groups[(item['target'][0],bool(item['history']),';' in item['target'])].append(item)
    group_list=list(groups.values())
    weights=[1+len(items)**.5 for items in group_list]
    sampler=random.Random(args.seed)
    dev=random.Random(204).sample(corpus['dev'],24)
    parameters=list(arch.adapter.values())
    optimizer=torch.optim.AdamW(parameters,lr=.0025)
    folder=args.directory
    folder.mkdir(parents=True,exist_ok=True)
    signature={'seed':args.seed,'base':file_hash(args.base/'model.safetensors'),
               'tokenizer':file_hash(args.base/'tokenizer.json'),
               'corpus_code':file_hash(Path(__file__).with_name('corpus.py')),
               'training_code':file_hash(Path(__file__)),'batch':args.batch}
    curve=[]
    step=0
    checkpoint=folder/'resume.pt'
    seen=set()
    if checkpoint.exists():
        state=torch.load(checkpoint,map_location='cpu',weights_only=True)
        if state['signature']!=signature:
            raise ValueError('Study inputs changed')
        arch.set_adapter(state['weights'])
        optimizer.load_state_dict(state['optimizer'])
        sampler.setstate(state['rng'])
        curve=state['curve']
        step=state['step']
        seen=set(state['seen'])
    best=max((item['generated_exact'] for item in curve),default=-1)
    tok=arch.tokenizer
    loss_history=[]
    phase_at=step
    while step<args.steps:
        sampled=[sampler.choice(group) for group in sampler.choices(group_list,weights,k=args.batch)]
        tensors=[]
        labels=[]
        for row in sampled:
            seen.add(input_text(row))
            prompt=tok.encode(arch.prompt(row),add_special_tokens=False)
            output=tok.encode(row['target'],add_special_tokens=False)+[tok.eos_token_id]
            tensors.append(prompt+output)
            labels.append([-100]*len(prompt)+output)
        maxlen=max(map(len,tensors))
        x=torch.tensor([row+[tok.pad_token_id]*(maxlen-len(row)) for row in tensors],device=arch.device)
        y=torch.tensor([row+[-100]*(maxlen-len(row)) for row in labels],device=arch.device)
        mask=y[:,1:]!=-100
        attention=torch.arange(maxlen,device=arch.device)[None,:]<torch.tensor([len(row) for row in tensors],
                                                                               device=arch.device)[:,None]
        optimizer.zero_grad(set_to_none=True)
        hidden=arch.model.model(input_ids=x,attention_mask=attention,use_cache=False).last_hidden_state
        logits=arch.model.lm_head(hidden[:,:-1][mask]).float()
        loss=nn.functional.cross_entropy(logits,y[:,1:][mask])
        loss.backward()
        nn.utils.clip_grad_norm_(parameters,1.0)
        optimizer.step()
        step+=1
        loss_history.append(float(loss.detach()))
        elapsed=time.monotonic()-began
        if step==phase_at+1 or step%10==0:
            print({'step':step,'loss':loss_history[-1],'seconds':elapsed},flush=True)
        stop=elapsed>=args.seconds
        if step==args.steps or step%40==0 or stop:
            generated=arch.generate(dev)
            summary={'step':step,'mean_loss':sum(loss_history)/len(loss_history),
                     'generated_exact':sum(a==b['target'] for a,b in zip(generated,dev)),
                     'typed':sum(decode(value) is not None for value in generated),
                     'dev_n':len(dev),'elapsed_seconds':time.monotonic()-began,
                     'distinct_training_requests':len(seen)}
            curve.append(summary)
            entry={'signature':signature,'weights':{name:value.detach().cpu().clone() for name,value in arch.adapter.items()}}
            if summary['generated_exact']>best:
                best=summary['generated_exact']
                torch.save(entry,folder/'weights.pt')
            torch.save({**entry,'optimizer':optimizer.state_dict(),'step':step,'rng':sampler.getstate(),
                        'curve':curve,'seen':sorted(seen)},checkpoint.with_suffix('.tmp'))
            checkpoint.with_suffix('.tmp').replace(checkpoint)
            report={'model':'Qwen/Qwen2.5-0.5B-Instruct','parameters':sum(p.numel() for p in arch.model.parameters()),
                    'trainable':sum(p.numel() for p in parameters),'device':args.device,'threads':args.threads,
                    'curve':curve,'weights_sha256':file_hash(folder/'weights.pt')}
            (folder/'study.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
            print(summary,flush=True)
            loss_history.clear()
        if stop:
            break


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('base',type=Path)
    p.add_argument('directory',type=Path)
    p.add_argument('--steps',type=int,default=120)
    p.add_argument('--batch',type=int,default=2)
    p.add_argument('--threads',type=int,default=1)
    p.add_argument('--seed',type=int,default=94)
    p.add_argument('--device',default='cpu')
    p.add_argument('--seconds',type=int,default=600)
    fit(p.parse_args())
