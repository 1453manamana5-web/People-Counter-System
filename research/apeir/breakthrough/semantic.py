"""Local frozen Ruri v3, with no network access at encoding time."""
import argparse
import hashlib
from pathlib import Path
import re
import time

import numpy as np

from contract import normalize

LANES = 6
DIM = 256
CUT = re.compile(r'[。！？!?]+|[、,，](?=(?:それと|次に|あわせ|あと|それから|続けて|さらに|そのうえで))')


def segments(row):
    active = normalize(row['text'])
    clauses = [clause for clause in CUT.split(active) if clause]
    turns = [normalize(text) for text in row['history'][-2:]]
    return [*turns, active, *clauses][:LANES]


class Ruri:
    def __init__(self, directory):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        tokenizer = directory/'tokenizer.json'
        weights = directory/'onnx/model_quantized.onnx'
        self.signature = {path.name: hashlib.file_digest(path.open('rb'), 'sha256').hexdigest()
                          for path in (tokenizer,weights)}
        self.tokenizer = Tokenizer.from_file(str(tokenizer))
        self.tokenizer.enable_padding()
        self.tokenizer.enable_truncation(max_length=128)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(weights), sess_options=options, providers=['CPUExecutionProvider'])

    def embed(self, texts):
        batch = self.tokenizer.encode_batch(['トピック: ' + text for text in texts])
        ids = np.asarray([item.ids for item in batch], dtype=np.int64)
        mask = np.asarray([item.attention_mask for item in batch],dtype=np.int64)
        hidden, = self.session.run(None, {'input_ids': ids, 'attention_mask': mask})
        pooled = (hidden * mask[...,None]).sum(1)/np.maximum(1,mask.sum(1,keepdims=True))
        return (pooled / np.maximum(1e-8,np.linalg.norm(pooled,axis=1,keepdims=True))).astype(np.float32)

    def encode(self, rows):
        lists = list(map(segments,rows))
        texts = sorted(set(sum(lists,[])),key=lambda text:(len(text),text))
        vectors = {}
        for start in range(0,len(texts),32):
            group = texts[start:start+32]
            vectors.update(zip(group,self.embed(group),strict=True))
        out = np.zeros((len(rows),LANES,DIM),np.float32)
        for i, group in enumerate(lists):
            out[i,:len(group)] = [vectors[text] for text in group]
        return out


if __name__ == '__main__':
    from corpus import build

    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('assets',type=Path)
    p.add_argument('output',type=Path)
    args=p.parse_args()
    start=time.monotonic()
    ruri=Ruri(args.assets)
    features={name:ruri.encode(rows) for name,rows in build().items()}
    from program_model import canonical
    np.savez_compressed(args.output,**features, corpus_sha256=canonical(build()), **ruri.signature)
    print(ruri.signature, time.monotonic()-start)
