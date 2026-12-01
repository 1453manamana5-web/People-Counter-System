"""Check the audited data export without shipping historical evaluation inputs."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from prepare_data import CAPS, MANUAL_ASSETS, decode, json_lines, normalized, prepare, prior_index, record, select, transcript


class CorpusAuditTest(unittest.TestCase):
    def sample(self, utterance, history=None, target="K"):
        return record({"text": utterance, "history": history or [], "target": target},
                      "synthetic-test")

    def test_rejects_an_evaluation_turn_in_new_context(self):
        previous = transcript([], " 合言葉Ａを 確認してください！ ")
        repeated = self.sample("では翌日の扱いも調べて。", ["合言葉Aを確認してください"])
        independent = self.sample("未送信の明細だけを点検して。")
        rows, audit = select("train", [repeated, independent], {previous}, set(previous))
        self.assertEqual(rows, [independent])
        self.assertEqual(audit["rejected"], {"prior_exact_turn": 1})

    def test_rejects_cross_split_terminal_with_different_history(self):
        text = "次のは対象期間だけ変えてください"
        row = self.sample(text, ["ここのAI診断について教えて。"])
        rows, audit = select("train", [row], set(), set(), dev_terminals={normalized(text)})
        self.assertEqual(rows, [])
        self.assertEqual(audit["rejected"], {"development_exact_terminal": 1})

    def test_caps_digit_only_template_changes(self):
        limit = CAPS["dev"]["template"]
        rows = [self.sample(f"未送信が{i}件あります。どう扱いますか？") for i in range(limit + 3)]
        selected, audit = select("dev", rows, set(), set())
        self.assertEqual(len(selected), limit)
        self.assertEqual(audit["rejected"], {"template_cap": 3})

    def test_corpus_program_rejects_document_indices_with_no_context(self):
        with self.assertRaisesRegex(ValueError, "Unsupported program"):
            self.sample("アプリの仕組みはどうなっていますか。", target="E1")

    def test_exports_repeatable_audited_splits(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            marker = "評価用の仮データだけに置く固有の送り状を照合します"
            private = directory / "private-evaluation.jsonl"
            private.write_text(json.dumps({"turns": [marker]}, ensure_ascii=False) + "\n", encoding="utf-8")
            output = directory / "export"
            alternate = directory / "repeat"
            first = prepare(output, [private])
            self.assertEqual(first, prepare(alternate, [private]))
            self.assertEqual({p.name for p in output.iterdir()}, {"train.jsonl", "dev.jsonl", "manifest.json"})
            _, prior_turns, _ = prior_index([private])
            terminal = {}
            for split in MANUAL_ASSETS:
                path = output / f"{split}.jsonl"
                data = path.read_bytes()
                self.assertEqual(data, (alternate / path.name).read_bytes())
                self.assertEqual(first["datasets"][split]["sha256"], hashlib.sha256(data).hexdigest())
                self.assertNotIn(marker.encode(), data)
                rows = list(json_lines(path))
                self.assertEqual(len(rows), first["datasets"][split]["rows"])
                self.assertEqual(len({row["id"] for row in rows}), len(rows))
                episode = [transcript(row["history"], row["text"]) for row in rows]
                self.assertEqual(len(set(episode)), len(rows))
                self.assertTrue(all(not prior_turns.intersection(item) for item in episode))
                self.assertTrue(all(decode(row["target"]) for row in rows))
                self.assertTrue(any(row["source"].startswith("curated-") for row in rows))
                terminal[split] = {item[-1] for item in episode}
            self.assertFalse(terminal["train"] & terminal["dev"])
            self.assertNotIn(marker.encode(), (output / "manifest.json").read_bytes())
            self.assertNotIn(str(private).encode(), (output / "manifest.json").read_bytes())


if __name__ == "__main__":
    unittest.main()
