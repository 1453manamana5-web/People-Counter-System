"""CPU-only prediction of typed Apeir programs with field-wise supervision."""
from argparse import ArgumentParser
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import sys
import time

import torch
from torch import nn
from torch.nn import functional as F


DEFAULT_CORE = Path(__file__).resolve().parent.parent / "core_evolution"
CORE = Path(os.environ.get("APEIR_CORE_EVOLUTION", str(DEFAULT_CORE))).resolve()
if not CORE.is_dir():
    raise RuntimeError("Set APEIR_CORE_EVOLUTION to the core_evolution source directory")
sys.path.insert(0, str(CORE))
from corpus import rows, stats
from program import FORMULA, TABLES, controller, decode, next_chars
from semantic_core import CacheEncoder, HASH_DIM, fixtures
from transformer import canonical


WIDTH = 112
SOURCE_WIDTH = 256 + HASH_DIM
SLOT_COUNT = 4
SPAN_COUNT = 10
ROUTES = ("U", "K", *("F" + key for key in FORMULA), *(f"W{i}" for i in range(1, SLOT_COUNT + 1)))
COLUMNS = tuple(tuple(table) for table in TABLES)
SEED = 631


def write(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def save(path, value):
    tmp = path.with_suffix(".tmp")
    torch.save(value, tmp)
    tmp.replace(path)


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class Fields(nn.Module):
    def __init__(self, ruri=True):
        super().__init__()
        self.ruri = ruri
        self.project = nn.Sequential(nn.Linear(SOURCE_WIDTH if ruri else HASH_DIM, WIDTH), nn.LayerNorm(WIDTH))
        self.position = nn.Embedding(SPAN_COUNT, WIDTH)
        self.plan = nn.Parameter(torch.randn(SLOT_COUNT + 1, WIDTH) * 0.15)
        self.context = nn.TransformerEncoderLayer(WIDTH, 4, 2 * WIDTH, 0.1, batch_first=True, norm_first=True)
        self.readout = nn.LayerNorm(WIDTH)
        self.header = nn.Linear(WIDTH, len(ROUTES))
        self.slots = nn.Linear(WIDTH, sum(map(len, COLUMNS)))

    def forward(self, table, indices):
        pad = indices.eq(0)
        x = table[indices]
        if not self.ruri:
            x = x[..., 256:]
        text = self.project(x * 5) + self.position(torch.arange(indices.shape[1], device=indices.device))
        tokens = torch.cat((self.plan.expand(len(indices), -1, -1), text), dim=1)
        mask = F.pad(pad, (SLOT_COUNT + 1, 0), value=False)
        output = self.readout(self.context(tokens, src_key_padding_mask=mask)[:, :SLOT_COUNT + 1])
        return self.header(output[:, 0]), self.slots(output[:, 1:]).split(tuple(map(len, COLUMNS)), -1)


def encode(records):
    header, slots = [], []
    padding = [-100] * len(COLUMNS)
    for row in records:
        target = row["target"]
        if target.startswith("W"):
            parts = target[1:].split(";")
            header.append(ROUTES.index(f"W{len(parts)}"))
            slots.append([[col.index(mark) for col, mark in zip(COLUMNS, step, strict=True)]
                          for step in parts] + [padding] * (SLOT_COUNT - len(parts)))
        else:
            header.append(ROUTES.index(target))
            slots.append([padding] * SLOT_COUNT)
    return torch.tensor(header), torch.tensor(slots)


def hard_decode(headers, fields):
    predicted = []
    logits = [block.tolist() for block in fields]
    for i, h in enumerate(headers.argmax(1).tolist()):
        label = ROUTES[h]
        if not label.startswith("W"):
            predicted.append(label)
            continue
        plan = "W"
        for s in range(int(label[1:])):
            if s:
                plan += ";"
            for symbols, scores in zip(COLUMNS, logits, strict=True):
                allowed = next_chars(plan)
                values = scores[i][s]
                best = max((j for j,c in enumerate(symbols) if c in allowed), key=values.__getitem__)
                plan += symbols[best]
        if decode(plan) is None:
            raise RuntimeError("Constrained program did not decode")
        predicted.append(plan)
    return predicted


def tensor_rows(data):
    return torch.tensor([row + [0] * (SPAN_COUNT - len(row)) for row in data])


def provenance(rows):
    return ["synthetic" if row["source"].startswith("synthetic") else
            "archive" if row["source"].startswith("archive") else row["source"] for row in rows]


@torch.inference_mode()
def predict(net, table, inputs):
    net.eval()
    return [line for block in inputs.split(256) for line in hard_decode(*net(table, block))]


def validation(rows, pred):
    sources = provenance(rows)
    result = {}
    for key in ("all", *sorted(set(sources))):
        chosen = [(row["target"], value) for row, value, source in zip(rows, pred, sources, strict=True)
                  if key == "all" or key == source]
        result[key] = {"n": len(chosen), "exact": sum(target == value for target, value in chosen)}
    return result


def key(row):
    return tuple("".join(value.split()).rstrip("。？?！!") for value in [*row.get("history", []), row["text"]])


def read_audited_dataset(directory):
    groups = []
    already = set()
    for name in ("train", "dev"):
        with (directory / (name + ".jsonl")).open(encoding="utf-8") as stream:
            part = [json.loads(line) for line in stream]
        for row in part:
            identity = key(row)
            if identity in already:
                raise ValueError("Repeated transcript across audited datasets")
            already.add(identity)
            if decode(row["target"]) is None or row["target"].startswith("E"):
                raise ValueError("Unsupported audited training target")
        groups.append(part)
    return groups


def build_embeddings(args):
    torch.set_num_threads(args.threads)
    encoder = CacheEncoder(args.assets)
    corpus = rows()
    started = time.monotonic()
    table, inputs, spans = fixtures(encoder, corpus["train"], corpus["dev"])
    save(args.output, {"table":table, "inputs":inputs, "spans":spans,
                       "data_sha256":hashlib.sha256(canonical(corpus)).hexdigest(), "assets":encoder.signature})
    print({"encoder_spans":spans, "seconds":round(time.monotonic()-started,2)}, flush=True)


def data_and_inputs(args, encoder):
    corpus = rows()
    train, dev = corpus["train"], corpus["dev"]
    fingerprint = hashlib.sha256(canonical(corpus)).hexdigest()
    entry = torch.load(args.embeddings, map_location="cpu", weights_only=True)
    if entry["data_sha256"] != fingerprint or entry["assets"] != encoder.signature:
        raise ValueError("Encoder cache belongs to a different corpus or asset version")
    table, (train_x, dev_x) = entry["table"], entry["inputs"]
    if args.audited_data:
        original = {key(row):value for row,value in zip(train+dev, train_x+dev_x, strict=True)}
        train, dev = read_audited_dataset(args.audited_data)
        missing = [row for row in train+dev if key(row) not in original]
        if missing:
            extra_tbl, (vectors,), _ = fixtures(encoder, missing)
            original.update((key(row),[offset + len(table) - 4 for offset in sequence])
                            for row,sequence in zip(missing,vectors,strict=True))
            table = torch.cat((table, extra_tbl[4:]))
        train_x = [original[key(row)] for row in train]
        dev_x = [original[key(row)] for row in dev]
    return train, dev, table, tensor_rows(train_x), tensor_rows(dev_x)


def fit(args):
    start = time.monotonic()
    torch.set_num_threads(args.threads)
    torch.manual_seed(SEED)
    generator = torch.Generator().manual_seed(SEED + 1)
    out = args.directory
    out.mkdir(parents=True, exist_ok=True)
    encoder = CacheEncoder(args.assets)
    train, dev, table, train_x, dev_x = data_and_inputs(args, encoder)
    headers, slots = encode(train)
    signature = {"assets": encoder.signature, "data_sha256": hashlib.sha256(canonical([train, dev])).hexdigest(),
                 "code_sha256": sha(Path(__file__)), "seed": SEED, "batch": args.batch, "samples": args.samples,
                 "threads": args.threads, "ruri": not args.no_ruri}
    net = Fields(ruri=signature["ruri"])
    optimizer = torch.optim.AdamW(net.parameters(), lr=.0018)
    checkpoint = out / "resume.pt"
    def record():
        return {"signature": signature, "weights": net.state_dict()}

    if checkpoint.exists():
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        if state["signature"] != signature:
            raise ValueError("Cannot resume with changed data or hyperparameters")
        net.load_state_dict(state["weights"])
        optimizer.load_state_dict(state["optimizer"])
        generator.set_state(state["order"])
        torch.set_rng_state(state["rng"])
        curve = state["curve"]
    else:
        save(out / "initial.pt", record())
        baseline = validation(dev, predict(net, table, dev_x))
        curve = [{"epoch": 0, "dev": baseline}]
        print(curve[0], flush=True)
    best = max((item["dev"]["all"]["exact"] for item in curve if item["epoch"]), default=-1)
    weights = torch.tensor([1.0 if source.startswith("synthetic") else
                            6.0 if source.startswith("archive") else 12.0 for source in [r["source"] for r in train]])
    for epoch in range(curve[-1]["epoch"] + 1, args.epochs + 1):
        net.train()
        indices = torch.multinomial(weights, args.samples, replacement=True, generator=generator)
        losses = []
        for ids in indices.split(args.batch):
            chosen = slots[ids]
            planner, generated = net(table, train_x[ids])
            loss = F.cross_entropy(planner, headers[ids])
            active = max(int((chosen[..., 0] != -100).sum()), 1)
            field_loss = sum(F.cross_entropy(pred.flatten(0,1), chosen[...,field].reshape(-1),
                                            ignore_index=-100, reduction="sum")
                             for field,pred in enumerate(generated))
            loss = loss + field_loss / (len(COLUMNS) * active)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 1.0)
            optimizer.step()
            losses.append(float(loss.detach()))
        current = validation(dev, predict(net, table, dev_x))
        item = {"epoch": epoch, "mean_loss": sum(losses) / len(losses), "dev": current,
                "unique_draws": len(indices.unique()), "elapsed_seconds": round(time.monotonic()-start,2)}
        curve.append(item)
        if current["all"]["exact"] > best:
            best = current["all"]["exact"]
            save(out / "best.pt", record())
        save(checkpoint, {**record(), "optimizer": optimizer.state_dict(), "order": generator.get_state(),
                         "rng": torch.get_rng_state(), "curve": curve})
        write(out / "training.json", {"selected_epoch": max(curve[1:], key=lambda x:x["dev"]["all"]["exact"])["epoch"],
                                      "curve": curve, "data": stats({"train": train, "dev": dev}),
                                      "parameters": sum(p.numel() for p in net.parameters()), "signature": signature})
        print(item, flush=True)


def quantize(checkpoint, output):
    state = torch.load(checkpoint, map_location="cpu", weights_only=True)
    raw, packed = {}, {}
    for name, value in state["weights"].items():
        if value.ndim < 2:
            raw[name] = value
            continue
        flat = value.reshape(value.shape[0], -1)
        scale = flat.abs().amax(-1, keepdim=True).clamp_min(1e-10) / 127
        packed[name] = (torch.round(flat / scale).clamp(-127,127).to(torch.int8).reshape_as(value), scale)
    save(output, {"signature": state["signature"], "raw": raw, "int8": packed})


def load(checkpoint, encoder):
    state = torch.load(checkpoint, map_location="cpu", weights_only=True)
    if state["signature"]["assets"] != encoder.signature:
        raise ValueError("Different encoder assets")
    net = Fields(ruri=state["signature"]["ruri"])
    values = state.get("weights")
    if values is None:
        values = {**state["raw"], **{name: (q.reshape(q.shape[0], -1).float() * s).reshape_as(q)
                                   for name,(q,s) in state["int8"].items()}}
    net.load_state_dict(values)
    return net


def predict_rows(checkpoint, assets, requests, threads=2):
    torch.set_num_threads(threads)
    encoder = CacheEncoder(assets)
    table, (inputs,), _ = fixtures(encoder, requests)
    return predict(load(checkpoint, encoder), table, tensor_rows(inputs))


def evaluate(args):
    # The legacy implementation prepends paths containing a different benchmark.py.
    sys.path.insert(0, str(CORE))
    from benchmark import baselines, diagnostics
    from study import assigned, basic_data, make_reference, summarize

    torch.set_num_threads(args.threads)
    original = json.loads(args.questions.read_text(encoding="utf-8"))
    requests = [assigned(row, i) for i,row in enumerate(original, start=1)]
    sets = {"suite": requests, "basic": basic_data()}
    baseline, scoped = baselines(args.assets)
    encoder = CacheEncoder(args.assets)
    result = {"input": str(args.questions), "input_sha256": sha(args.questions), "groups": {}, "checkpoints": {}}
    outputs = {}
    files = [(path.stem, path) for path in args.checkpoints]
    if len(files) != len({name for name,_ in files}):
        raise ValueError("Checkpoint filenames must have distinct stems")
    heads = {"legacy-hybrid": baseline, "legacy-structure": scoped}
    for group, sample in sets.items():
        gold = make_reference(sample)
        table, (indices,), _ = fixtures(encoder,sample)
        inputs = tensor_rows(indices)
        response = {name: interpreter.batch(sample) for name,interpreter in heads.items()}
        history = {}
        plans = {}
        for name, file in files:
            started = time.monotonic()
            wire = predict(load(file, encoder), table, inputs)
            plans[name] = wire
            wall = round(time.monotonic()-started,3)
            direct = controller(wire, sample, baseline, [[] for _ in sample])
            guarded = controller(wire, sample, baseline, [[] for _ in sample], verified_choice=True)
            for suffix, answers in (("", direct), ("-guarded", guarded)):
                label = name + suffix
                response[label] = answers
                history[label] = {**diagnostics(answers, gold, sample, wire), "model_seconds":wall}
            result["checkpoints"][name] = {"bytes":file.stat().st_size,"sha256":sha(file)}
        if "best" in plans:
            history["program_agreement_with_best"] = {name: sum(a==b for a,b in zip(plans["best"], wire, strict=True))
                                                      for name,wire in plans.items()}
        result["groups"][group] = {"outcomes": {name:summarize(sample, answers, gold) for name,answers in response.items()},
                                   "diagnostics": history}
        outputs[group] = {"programs": plans, "answers": response}
    write(args.result, result)
    write(args.result.with_name(args.result.stem + "-outputs.json"), outputs)
    for group, item in result["groups"].items():
        print(group, {name:tally["groups"]["total"] for name,tally in item["outcomes"].items()}, flush=True)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(required=True, dest="command")
    train = sub.add_parser("fit")
    train.add_argument("assets", type=Path)
    train.add_argument("embeddings", type=Path)
    train.add_argument("directory", type=Path)
    train.add_argument("--epochs", type=int, default=12)
    train.add_argument("--batch", type=int, default=112)
    train.add_argument("--samples", type=int, default=9600)
    train.add_argument("--threads", type=int, default=2)
    train.add_argument("--audited-data", type=Path)
    train.add_argument("--no-ruri", action="store_true")
    check = sub.add_parser("evaluate")
    check.add_argument("assets", type=Path)
    check.add_argument("questions", type=Path)
    check.add_argument("result", type=Path)
    check.add_argument("checkpoints", type=Path, nargs="+")
    check.add_argument("--threads", type=int, default=2)
    compact = sub.add_parser("quantize")
    compact.add_argument("input", type=Path)
    compact.add_argument("output", type=Path)
    prepare = sub.add_parser("encode-corpus")
    prepare.add_argument("assets", type=Path)
    prepare.add_argument("output", type=Path)
    prepare.add_argument("--threads", type=int, default=1)
    args = parser.parse_args()
    if args.command == "fit":
        fit(args)
    elif args.command == "evaluate":
        evaluate(args)
    elif args.command == "quantize":
        quantize(args.input, args.output)
    else:
        build_embeddings(args)
