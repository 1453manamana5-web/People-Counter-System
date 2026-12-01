"""End-to-end character Transformer for Japanese transcript to typed programs."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import sys
import time

import torch
from torch import nn

from corpus import input_text, rows, stats
from program import decode, next_chars

START,END,PAD,UNK=0,1,2,3
WIDTH=144
MAX_INPUT=216
MAX_OUTPUT=52


def alphabet(data):
    chars=set('WKUEF_;0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ')
    for row in data:
        chars.update(input_text(row))
        chars.update(row['target'])
    return ['<start>','<end>','<pad>','<unk>',*sorted(chars)]


def encode_input(text,vocab):
    return [START,*[vocab.get(c,UNK) for c in text[-(MAX_INPUT-2):]],END]


def padded(items,device):
    width=max(map(len,items))
    return torch.tensor([row+[PAD]*(width-len(row)) for row in items],device=device)


class TextToProgram(nn.Module):
    def __init__(self,size):
        super().__init__()
        self.word=nn.Embedding(size,WIDTH,padding_idx=PAD)
        self.pos_in=nn.Embedding(MAX_INPUT,WIDTH)
        self.pos_out=nn.Embedding(MAX_OUTPUT,WIDTH)
        self.encoder=nn.TransformerEncoder(nn.TransformerEncoderLayer(WIDTH,4,WIDTH*3,.1,
            batch_first=True,norm_first=True),2,norm=nn.LayerNorm(WIDTH),enable_nested_tensor=False)
        self.decoder=nn.TransformerDecoder(nn.TransformerDecoderLayer(WIDTH,4,WIDTH*3,.1,
            batch_first=True,norm_first=True),2,norm=nn.LayerNorm(WIDTH))
        self.out=nn.Linear(WIDTH,size,bias=False)

    def embed_input(self,source):
        source_mask=source.eq(PAD)
        i=torch.arange(source.shape[1],device=source.device)
        mem=self.encoder(self.word(source)+self.pos_in(i),src_key_padding_mask=source_mask)
        return mem,source_mask

    def complete(self,tokens,mem,source_mask):
        positions=torch.arange(tokens.shape[1],device=tokens.device)
        causal=positions[None,:]>positions[:,None]
        doc=self.decoder(self.word(tokens)+self.pos_out(positions),mem,tgt_mask=causal,
                         tgt_key_padding_mask=tokens.eq(PAD),memory_key_padding_mask=source_mask)
        return self.out(doc)

    def forward(self,source,target):
        return self.complete(target,*self.embed_input(source))


@torch.inference_mode()
def generate_model(net,vocab,alphabet,inputs,device,constrained=True):
    char_ids={c:i for c,i in vocab.items() if len(c)==1 and (c.isascii() and c in 'WKUEF_;0123456789abcdefghijklmnopqrstuvwxyz')}
    mem,mask=net.embed_input(padded(inputs,device))
    prefix=['']*len(inputs)
    done=[False]*len(inputs)
    tokens=torch.full((len(inputs),1),START,device=device,dtype=torch.long)
    for _ in range(MAX_OUTPUT-1):
        logits=net.complete(tokens,mem,mask)[:,-1,:]
        picks=[]
        for i,text in enumerate(prefix):
            if done[i]:
                choices=[END]
            elif constrained:
                codes=next_chars(text)
                choices=[END if c=='\0' else char_ids[c] for c in codes]
            else:
                choices=[END,*char_ids.values()]
            pick=choices[int(logits[i,choices].argmax())]
            picks.append(pick)
            if pick==END:
                done[i]=True
            else:
                prefix[i]+=alphabet[pick]
        if all(done):
            break
        tokens=torch.cat((tokens,torch.tensor(picks,device=device)[:,None]),dim=1)
    return prefix


class Scratch:
    def __init__(self,path,device='cpu'):
        state=torch.load(path,map_location=device,weights_only=True)
        self.alphabet=state['alphabet']
        self.vocab={char:i for i,char in enumerate(self.alphabet)}
        self.net=TextToProgram(len(self.alphabet))
        self.net.load_state_dict(state['weights'])
        self.device=torch.device(device)
        self.net.to(self.device).eval()

    def generate(self,problems,constrained=True):
        inputs=[encode_input(input_text(row),self.vocab) for row in problems]
        return [item for i in range(0,len(inputs),24) for item in generate_model(
            self.net,self.vocab,self.alphabet,inputs[i:i+24],self.device,constrained)]


def canonical(data):
    return json.dumps(data,ensure_ascii=False,separators=(',',':')).encode()


def fit(args):
    torch.set_num_threads(args.threads)
    torch.manual_seed(args.seed)
    start=time.monotonic()
    corpus=rows()
    alphabet_list=alphabet(corpus['train'])
    vocab={c:i for i,c in enumerate(alphabet_list)}
    def encode(dataset):
        return [(encode_input(input_text(row),vocab),[START,*[vocab[c] for c in row['target']],END])
                for row in dataset]
    train=encode(corpus['train'])
    dev=encode(corpus['dev'])
    prepared=args.directory
    prepared.mkdir(parents=True,exist_ok=True)
    fingerprint=hashlib.sha256(canonical(corpus)).hexdigest()
    device=torch.device(args.device)
    model=TextToProgram(len(alphabet_list)).to(device)
    optimizer=torch.optim.AdamW(model.parameters(),lr=.0018)
    random=torch.Generator().manual_seed(args.seed)
    initial={'seed':args.seed,'data':fingerprint,'batch':args.batch,'code':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    resume=prepared/'resume.pt'
    curve=[]
    if resume.exists():
        checkpoint=torch.load(resume,map_location='cpu',weights_only=True)
        if checkpoint['signature']!=initial:
            raise ValueError('Study inputs changed')
        model.load_state_dict(checkpoint['weights'])
        optimizer.load_state_dict(checkpoint['optimizer'])
        random.set_state(checkpoint['shuffle'])
        torch.set_rng_state(checkpoint['torch_rng'])
        if device.type=='cuda':
            torch.cuda.set_rng_state(checkpoint['cuda_rng'])
        curve=checkpoint['curve']
    else:
        (prepared/'data.json.gz').write_bytes(gzip.compress(canonical(corpus),mtime=0))
    best=max((row['generated_exact'] for row in curve),default=-1)
    dev_ids=torch.randperm(len(dev),generator=torch.Generator().manual_seed(610))[:144].tolist()
    dev_x=[dev[i][0] for i in dev_ids]
    dev_y=[corpus['dev'][i]['target'] for i in dev_ids]
    criterion=nn.CrossEntropyLoss(ignore_index=PAD)
    for epoch in range(len(curve),args.epochs):
        losses=[]
        order=sorted(torch.randperm(len(train),generator=random).tolist(),key=lambda i:len(train[i][0])//20)
        batches=[order[i:i+args.batch] for i in range(0,len(order),args.batch)]
        model.train()
        for k in torch.randperm(len(batches),generator=random):
            ids=batches[int(k)]
            source=padded([train[i][0] for i in ids],device)
            target=padded([train[i][1] for i in ids],device)
            optimizer.zero_grad(set_to_none=True)
            logits=model(source,target[:,:-1])
            loss=criterion(logits.flatten(0,1),target[:,1:].flatten())
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(),1.)
            optimizer.step()
            losses.append(float(loss.detach()))
        model.eval()
        predicted=[y for i in range(0,len(dev_x),24) for y in generate_model(
            model,vocab,alphabet_list,dev_x[i:i+24],device)]
        row={'epoch':epoch+1,'loss':sum(losses)/len(losses),'generated_exact':sum(a==b for a,b in zip(predicted,dev_y)),
             'typed':sum(decode(x) is not None for x in predicted),'dev_n':len(dev_ids),'elapsed_seconds':time.monotonic()-start}
        curve.append(row)
        state={'weights':model.state_dict(),'alphabet':alphabet_list,'signature':initial}
        if row['generated_exact']>best:
            torch.save(state,prepared/'weights.pt')
            best=row['generated_exact']
        torch.save({**state,'optimizer':optimizer.state_dict(),'shuffle':random.get_state(),'torch_rng':torch.get_rng_state(),
                    'cuda_rng':torch.cuda.get_rng_state() if device.type=='cuda' else None,'curve':curve},resume.with_suffix('.tmp'))
        resume.with_suffix('.tmp').replace(resume)
        report={'parameters':sum(p.numel() for p in model.parameters()),'device':args.device,'threads':args.threads,
                'data':stats(corpus),'signature':initial,'curve':curve}
        (prepared/'study.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
        print(row,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--epochs',type=int,default=5)
    parser.add_argument('--seed',type=int,default=173)
    parser.add_argument('--batch',type=int,default=56)
    parser.add_argument('--device',default='cpu')
    parser.add_argument('--threads',type=int,default=2)
    fit(parser.parse_args())
