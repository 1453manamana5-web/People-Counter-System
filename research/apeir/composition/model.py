"""Local multilabel language model with scoped context as a separate input."""
import hashlib
import json
import unicodedata

import torch
from torch import nn

from dataset import GOALS, LABELS

BINS = 768
LENGTH = 112


def inputs(rows, kind=None):
    orders = (1, 2, 3) if kind == "multiscale" else (3,)
    grams = torch.zeros(len(rows), len(orders), BINS)
    chars = torch.zeros(len(rows), LENGTH, dtype=torch.long)
    prior = torch.zeros(len(rows), len(GOALS))
    labels = torch.zeros(len(rows), len(LABELS))
    for i,row in enumerate(rows):
        text = unicodedata.normalize("NFKC", row["text"])
        chars[i,:min(len(text),LENGTH)] = torch.tensor([1+ord(c)%1023 for c in text[:LENGTH]], dtype=torch.long)
        for channel, order in enumerate(orders):
            length = max(0, len(text) - order + 1) if kind == "multiscale" else len(text)
            for start in range(length):
                hash_value = 0
                for char in text[start:start+order]:
                    hash_value = (31*hash_value+ord(char))%BINS
                grams[i,channel,hash_value] = 1
        for goal in row.get("prior",[]):
            prior[i,GOALS.index(goal)] = 1
        for goal in row["expected"] or ["clarify"]:
            labels[i,LABELS.index(goal)] = 1
    return (grams / grams.norm(dim=2,keepdim=True).clamp(min=1)).flatten(1), chars, prior, labels


class Parser(nn.Module):
    def __init__(self, kind):
        super().__init__()
        if kind not in ("pooled","cnn","multiscale"):
            raise ValueError("Unknown parser architecture")
        self.kind = kind
        self.embed = nn.Embedding(1024, 20, padding_idx=0) if kind=="cnn" else None
        if self.embed is not None:
            self.conv = nn.Conv1d(20, 24, 5, padding=2)
        # Cross prior with the text features so "again" can retain several
        # goals without the model treating prior goals as new instructions.
        width = 3 * BINS if kind == "multiscale" else BINS
        self.shared = nn.Sequential(nn.Linear(width+(48 if self.embed is not None else 0),64),nn.SiLU())
        self.head = nn.Linear(64*(1+len(GOALS)),len(LABELS))

    def forward(self, grams, chars, prior):
        if self.embed is not None:
            values = self.conv(self.embed(chars).transpose(1,2)).relu()
            values = values * chars.ne(0)[:,None,:]
            grams = torch.cat((grams,values.amax(-1),values.sum(-1)/chars.ne(0).sum(-1).clamp_min(1)[:,None]),1)
        features = self.shared(grams)
        interaction = features[:,None,:]*prior[:,:,None]
        return self.head(torch.cat((features,interaction.flatten(1)),1))


@torch.inference_mode()
def predict(model, data, thresholds):
    logits = torch.cat([model(*[item[start:start+128] for item in data[:3]])
                        for start in range(0,len(data[0]),128)]).sigmoid()
    return [sorted(goal for goal,value in zip(GOALS,row[:-1]) if value>=thresholds[0])
            if row[-1]<thresholds[1] else [] for row in logits]


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False).encode()).hexdigest()


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value,ensure_ascii=False,indent=2)+"\n")
    tmp.replace(path)


def load(path):
    saved = torch.load(path,weights_only=True)
    model = Parser(saved["kind"])
    model.load_state_dict(saved["weights"])
    return model.eval(), saved["thresholds"]
