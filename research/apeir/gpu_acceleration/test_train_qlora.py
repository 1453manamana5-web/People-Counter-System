import tempfile
import unittest
from pathlib import Path

from train_qlora import CHECKPOINT_FILES, checkpoint_state, mark_checkpoint, resume_path


class CheckpointTests(unittest.TestCase):
    def test_resume_uses_latest_complete_verified_checkpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            older = root/'checkpoint-25'
            newer = root/'checkpoint-50'
            for directory, step in ((older, 25), (newer, 50)):
                directory.mkdir()
                for name in (*CHECKPOINT_FILES, 'scaler.pt'):
                    (directory/name).write_text(f'{name} {step}')
                mark_checkpoint(directory, step)
            (root/'checkpoint-75').mkdir()
            self.assertEqual(resume_path(root), newer)
            self.assertEqual(checkpoint_state(newer), 50)
            (newer/'scaler.pt').write_text('truncated')
            self.assertEqual(resume_path(root), older)

    def test_marker_is_written_only_after_optimizer_and_rng_exist(self):
        with tempfile.TemporaryDirectory() as tmp:
            checkpoint = Path(tmp)/'checkpoint-25'
            checkpoint.mkdir()
            self.assertRaises(FileNotFoundError, mark_checkpoint, checkpoint, 25)
            self.assertFalse((checkpoint/'resume-complete.json').exists())


if __name__ == '__main__':
    unittest.main()
