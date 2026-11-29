import unittest
from unittest.mock import patch

from pipeline import JapaneseApeir
from language_train import ROOT
from tasks import CASES, fixture


class PipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = JapaneseApeir(ROOT/"artifacts")
        cls.frames = fixture(CASES[0])

    def test_scope_and_permission(self):
        with patch.object(self.app, "classify", return_value="recover"):
            for context, expected in (
                ({"scope":"b/live","side":"out"}, None),
                ({"scope":"a/live","side":"out"}, "out"),
            ):
                row = self.app.solve("復旧案を考えて", self.frames, scope="a/live", context=context)
                self.assertEqual(row["context"]["side"], expected)
                self.assertLess(row["evidence"]["action"], 3)
            row = self.app.solve("入口の復旧案を考えて", self.frames, scope="a/live")
            self.assertEqual(row["context"]["side"], "in")
            self.assertLess(row["evidence"]["action"], 3)

    def test_unknown_skips_reasoning(self):
        with patch.object(self.app.engine, "solve") as solve:
            self.assertEqual(self.app.solve("", self.frames, scope="a/live")["status"], "clarify")
            solve.assert_not_called()


if __name__ == "__main__":
    unittest.main()
