"""Language candidates for ARE. This adapter holds no action capability."""
import json
from pathlib import Path

import numpy as np
import torch

from engine import ReasoningEngine, Task
from knowledge import Knowledge
from learning import load_model
from specialists import load_specialist
from language_train import ROOT, architecture, encode


class JapaneseApeir:
    def __init__(self, directory):
        manifest = json.loads((directory / "champion.json").read_text())
        saved = torch.load(directory / manifest["file"], weights_only=True)
        self.labels = saved["labels"]
        self.threshold = manifest["threshold"]
        self.model = architecture(saved["kind"], len(self.labels))
        self.model.load_state_dict(saved["weights"])
        self.model.eval()
        research = ROOT.parent
        are = research / "reasoning_engine" / "artifacts"
        parent, _ = load_model(research / "intelligence" / "artifacts" / "gru-123.pt")
        specialist, _ = load_specialist(are / "replay-1601.pt")
        self.engine = ReasoningEngine(parent, [specialist], Knowledge(are / "app-knowledge.json"))

    @torch.inference_mode()
    def classify(self, text):
        if not text.strip() or len(text) > 200:
            return "unknown"
        confidence, index = self.model(encode(text)).softmax(-1).max(-1)
        return self.labels[int(index)] if confidence >= self.threshold else "unknown"

    def solve(self, text, frames, *, scope, context=None):
        # Context stores a target only. No model or previous message grants permission.
        goal = self.classify(text)
        if goal == "unknown":
            return {"status": "clarify", "answer": "診断、記録の確認、仕組みの説明、復旧案のどれを確認しますか？"}
        targets = [side for word, side in (("入口", "in"), ("出口", "out")) if word in text]
        side = targets[0] if len(targets) == 1 else None
        if not targets and context and context.get("scope") == scope:
            side = context.get("side")
        output = self.engine.solve(Task(goal, side, permit_operations=False, requested_depth=2),
                                   np.asarray(frames, dtype=np.float32))
        if output["action"] >= 3:
            raise RuntimeError("Read-only adapter received a control action")
        observed = [f"{row['side']}の{row['cause']}" for row in output["hypotheses"] if row["status"]=="observed"]
        answer = "異常が報告された項目は "+ "、".join(observed)+" です。" if observed else "観測から異常箇所は確定していません。"
        if output["missing"]:
            answer += "追加の観測が必要な項目があります。"
        return {"status":"read-only","goal":goal,"context":{"scope":scope,"side":side},
                "answer":answer,"evidence":output}
