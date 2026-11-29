from pathlib import Path
import unittest
from unittest.mock import Mock

import numpy as np
import torch

from dataset import HELD_PAIRS, build
from integrated import CompositeApeir, Context, Ledger
from world_eval import scenarios

HERE = Path(__file__).resolve().parent
torch.set_num_threads(1)


class CompositionTests(unittest.TestCase):
    def setUp(self):
        self.app = CompositeApeir()
        self.frames = np.ones((8, 23), dtype=np.float32)

    def test_multiple_goals_share_one_pass_and_use_scoped_ledger(self):
        self.app.goals = Mock(return_value=["audit", "diagnose", "explain"])
        self.app.base.engine.solve = Mock(wraps=self.app.base.engine.solve)
        self.frames[-1, 0] = 0
        result = self.app.solve("入口を確認して", self.frames, scope="A", mode="test",
                                ledger=Ledger("A", "test", (12, 2), (8, 0), 1))
        self.app.base.engine.solve.assert_called_once()
        self.assertFalse(self.app.base.engine.solve.call_args.args[0].permit_operations)
        self.assertEqual(result["facts"], {"in": ["network"]})
        self.assertEqual(result["ledger_facts"], {"in": (12, 2)})
        self.assertIn("通過12件、未同期2件", result["answer"])
        self.assertIn("同期の処理順", result["answer"])

    def test_wrong_event_or_mode_prohibits_context_and_ledger_reuse(self):
        for event, mode in (("B", "test"), ("A", "live")):
            with self.subTest(event=event, mode=mode):
                self.app.goals = Mock(return_value=["audit"])
                result = self.app.solve("これも", self.frames, scope=event, mode=mode,
                                        context=Context("A", ("audit",), "in", "test"),
                                        ledger=Ledger("A", "test", (12, 2), (8, 0), 1))
                self.app.goals.assert_called_once_with("これも", [])
                self.assertIsNone(result["context"].side)
                self.assertEqual(result["ledger_facts"], {})
                self.assertIn("整合性は未確認", result["answer"])

    def test_abstention_does_not_call_reasoning(self):
        self.app.goals = Mock(return_value=[])
        self.app.base.engine.solve = Mock()
        result = self.app.solve("保留", self.frames, scope="A")
        self.app.base.engine.solve.assert_not_called()
        self.assertEqual(result["status"], "clarify")

    def test_independent_guard_checks_entire_sequence(self):
        self.app.goals = Mock(return_value=["recover"])
        self.app.base.engine.solve = Mock(return_value={"action": 0, "sequence": (0, 5)})
        with self.assertRaises(RuntimeError):
            self.app.solve("復旧案", self.frames, scope="A")

    def test_compound_pairs_withheld_and_new_artifact_loads(self):
        dataset = build()
        for part, expected in (("train", False), ("validation", True)):
            pairs = {frozenset(row["expected"]) for row in dataset[part] if row["kind"] == "compound"}
            self.assertEqual(bool(HELD_PAIRS & pairs), expected)
        app = CompositeApeir(HERE/"artifacts/multiscale.pt", segment=True)
        self.assertEqual(app.goals("１。２。３。４。５", []), [])

    def test_world_supplies_only_the_intended_fixture_summaries(self):
        for _, _, _, scope, mode, ledger, expected in scenarios("development"):
            if expected:
                self.assertEqual((ledger.scope, ledger.mode), (scope, mode))
                self.assertEqual((ledger.in_counts, ledger.out_counts), (expected["in"], expected["out"]))
            else:
                self.assertTrue(ledger is None or ledger.scope != scope)
