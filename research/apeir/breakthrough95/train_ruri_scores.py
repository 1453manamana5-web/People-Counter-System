"""Score local source topics and facts using a frozen, quantized Japanese encoder."""
import argparse
import json
from pathlib import Path
import sys

import numpy as np


HERE = Path(__file__).resolve().parent


def score_queries(queries, knowledge, assets):
    """Return topic and per-fact cosine scores in the catalog's order."""
    sys.path.insert(0, str(HERE.parent / "breakthrough"))
    from semantic import Ruri

    engine = Ruri(assets)

    def encode(texts, prefix, batch_size):
        blocks = []
        for offset in range(0, len(texts), batch_size):
            tokens = engine.tokenizer.encode_batch([prefix + text for text in texts[offset:offset + batch_size]])
            ids = np.array([token.ids for token in tokens], dtype=np.int64)
            mask = np.array([token.attention_mask for token in tokens], dtype=np.int64)
            hidden, = engine.session.run(None, {"input_ids": ids, "attention_mask": mask})
            pooled = (hidden * mask[..., None]).sum(1)
            blocks.append(pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-8))
        return np.concatenate(blocks)

    # One short document per fact prevents late facts in a topic from
    # exceeding the tokenizer's context limit.
    docs = []
    boundaries = []
    for topic in knowledge["topics"]:
        boundaries.append(len(docs))
        docs.append(topic["title"] + "。" + "、".join(topic["terms"]))
        docs.extend(topic["title"] + "。" + fact["text"] for fact in topic["facts"])
    if queries:
        # Dynamic ONNX quantization can vary a query's activations with the
        # other items in its batch. Score each request independently.
        query = encode(queries, "検索クエリ: ", 1)
        document = encode(docs, "検索文書: ", 32)
        similarities = query @ document.T
    else:
        similarities = np.zeros((0, len(docs)))
    scores = np.maximum.reduceat(similarities, boundaries, axis=1)
    ends = [*boundaries[1:], len(docs)]
    by_fact = [similarities[:, start + 1:end] for start, end in zip(boundaries, ends, strict=True)]
    return scores, by_fact, engine.signature


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("assets", type=Path)
    p.add_argument("knowledge", type=Path, nargs="?", default=HERE / "app_knowledge.json")
    args = p.parse_args()
    catalog = json.loads(args.knowledge.read_text(encoding="utf-8"))
    queries = json.load(sys.stdin)
    if not isinstance(queries, list) or not all(isinstance(query, str) for query in queries):
        p.error("Stdin must contain a JSON array of query strings")
    topics, facts, signature = score_queries(queries, catalog, args.assets)
    order = sorted(range(len(catalog["topics"])), key=lambda i: catalog["topics"][i]["id"])
    json.dump({"topicIds": [catalog["topics"][i]["id"] for i in order],
               "scores": topics[:, order].tolist(),
               "factScores": [[facts[i][j].tolist() for i in order] for j in range(len(queries))],
               "assets_sha256": signature}, sys.stdout, ensure_ascii=False)
    print()
