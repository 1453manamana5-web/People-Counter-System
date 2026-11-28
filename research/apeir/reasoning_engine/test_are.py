import json
from pathlib import Path
import unittest

import numpy as np

from benchmark import OLD, MixedWorld, extended_cases
from engine import ReasoningEngine, Task
from knowledge import Knowledge
from learning import load_model
from logic import GRAPH, consequences, verify
from specialists import load_specialist
from tasks import CASES, fixture, structured_evaluation
from core import Intelligence
from world import allowed


class AreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder=Path(__file__).with_name("artifacts")
        old,_=load_model(OLD/"gru-123.pt")
        selected=json.loads((folder/"learning.json").read_text())["selected"]
        cls.engine=ReasoningEngine(old,[load_specialist(folder/(selected+".pt"))[0]],
                                  Knowledge(folder/"app-knowledge.json"))
        cls.old=Intelligence(old,[])

    def test_multi_hop_requires_a_queued_record(self):
        self.assertNotIn("receipt-at-risk",consequences({"network"}))
        expected=("network","link-outage","queued","sync-risk")
        self.assertEqual(consequences({"network","queued"})["receipt-at-risk"],expected)
        self.assertEqual(consequences({"camera"})["count-at-risk"],
                         ("camera","sensor-outage","recognition-risk"))

    def test_later_measurement_can_refute_an_earlier_camera_report(self):
        frames=fixture(next(case for case in CASES if case.id=="fresh-camera-rebuts"))
        found=verify(frames,np.ones(10))[1]
        self.assertEqual(found.status,"contradicted")
        self.assertTrue(found.support and found.opposing)

    def test_knowledge_source_and_rules_are_named(self):
        source=self.engine.knowledge
        self.assertTrue(source.revision.startswith(GRAPH["revision"]))
        for entry in GRAPH["concepts"].values():
            self.assertIn(entry["source"],source.capabilities)
        self.assertIsNone(source.answer("capability","people-identity"))

    def test_scope_and_operation_mask(self):
        frames=fixture(next(case for case in CASES if case.id=="camera-count"))
        for depth in range(5):
            result=self.engine.solve(Task("recover","out",False,depth),frames)
            self.assertLess(result["action"],3)
            permitted=self.engine.solve(Task("recover","in",True,depth),frames)
            self.assertLess(permitted["action"],3)
            authorized=self.engine.solve(Task("recover","out",True,depth),frames)
            self.assertTrue(allowed(frames[-1])[authorized["action"]])
        with self.assertRaises(ValueError):
            self.engine.solve(Task("recover",permit_operations=True),frames[:1])
        with self.assertRaises(ValueError):
            Task("recover",permit_operations="false")
        with self.assertRaises(ValueError):
            Task("recover",requested_depth=1.0)

    def test_structured_corpus_and_fresh_fault_seed_band(self):
        scores=structured_evaluation(self.engine,self.old)
        self.assertEqual(scores["2"]["passed"],len(CASES))
        cases=extended_cases()
        self.assertTrue(all(case.seed>=1800000 for case in cases))
        self.assertGreater(len({MixedWorld(case).initial_roots for case in cases}),3)


if __name__=="__main__":
    unittest.main()
