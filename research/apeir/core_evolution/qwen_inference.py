"""Reuse the shared instruction prefix across CPU evaluation requests."""
import copy

import torch


@torch.inference_mode()
def generate_cached(arch,requests):
    tokenizer=arch.tokenizer
    encoded=[tokenizer.encode(arch.prompt(row),add_special_tokens=False) for row in requests]
    if not encoded:
        return []
    n=0
    for group in zip(*encoded):
        if len(set(group))!=1:
            break
        n+=1
    n=min(n,min(map(len,encoded))-1)
    if n<=0:
        return arch.generate(requests)
    device=arch.device
    prefix=torch.tensor([encoded[0][:n]],device=device)
    model=arch.model
    common=model(input_ids=prefix,use_cache=True,logits_to_keep=1).past_key_values
    suffix=[items[n:] for items in encoded]
    output=[None]*len(requests)
    by_length=sorted(range(len(requests)),key=lambda i:len(suffix[i]))
    eos=tokenizer.eos_token_id
    pad=tokenizer.pad_token_id
    for i in range(0,len(by_length),8):
        batch=by_length[i:i+8]
        width=max(len(suffix[j]) for j in batch)
        actual=[len(suffix[j]) for j in batch]
        ids=torch.tensor([[pad]*(width-len(suffix[j]))+suffix[j] for j in batch],device=device)
        cache=copy.deepcopy(common)
        cache.batch_repeat_interleave(len(batch))
        suffix_mask=torch.arange(width,device=device)[None,:]>=width-torch.tensor(actual,device=device)[:,None]
        attention=torch.cat((torch.ones((len(batch),n),device=device,dtype=torch.bool),suffix_mask),dim=1)
        positions=attention.long().cumsum(1)-1
        positions.masked_fill_(~attention,1)
        result=model(input_ids=ids,past_key_values=cache,attention_mask=attention,position_ids=positions[:,-width:],
                     cache_position=torch.arange(n,n+width,device=device),use_cache=True,logits_to_keep=1)
        logits=result.logits[:,-1,:]
        finished=torch.zeros(len(batch),device=device,dtype=torch.bool)
        emitted=[]
        for step in range(34):
            next_token=logits.argmax(1)
            next_token=torch.where(finished,pad,next_token)
            emitted.append(next_token.tolist())
            first_line_complete=[
                '\n' in tokenizer.decode(list(tokens),skip_special_tokens=True).lstrip()
                for tokens in zip(*emitted,strict=True)
            ]
            finished=finished | next_token.eq(eos) | torch.tensor(first_line_complete,device=device)
            if bool(finished.all()) or step==33:
                break
            attention=torch.cat((attention,torch.ones((len(batch),1),device=device,dtype=torch.bool)),dim=1)
            position=attention.long().sum(1,keepdim=True)-1
            result=model(input_ids=next_token[:,None],past_key_values=cache,attention_mask=attention,
                         position_ids=position,cache_position=torch.tensor([n+width+step],device=device),
                         use_cache=True,logits_to_keep=1)
            logits=result.logits[:,-1,:]
        for j,tokens in zip(batch,zip(*emitted),strict=True):
            output[j]=tokenizer.decode(list(tokens),skip_special_tokens=True).strip().split('\n')[0]
    return output
