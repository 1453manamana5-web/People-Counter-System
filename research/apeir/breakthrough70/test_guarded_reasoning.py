from pathlib import Path
import json
import unittest
from unittest.mock import Mock

from data import hash_file
from grounded_reasoning import GroundedInterpreter, retain_steps
from plans import Condition, Scope, Task
from reasoning import Lexicon

HERE=Path(__file__).resolve().parent


class GroundedTests(unittest.TestCase):
    def one(self,text,history=(),guide=None):
        parser=GroundedInterpreter(Lexicon(),None,guide)
        return parser.read({'text':text,'history':history})

    def test_cancelled_request_is_not_a_referent(self):
        self.assertEqual(self.one('前の調査をもう一度',
            ('出口は動いているか診断','先ほどの依頼はやめます')),())
        self.assertEqual(self.one('当該指示は取り消して。今は滞在人数を知りたい',
            ('本番の入口の入場回数を確認',)),(Task('occupancy'),))

    def test_no_execution_upgrade_through_advice(self):
        plan=self.one('入口も復旧する方法だけ説明して',('出口の端末を点検して',))
        self.assertEqual(plan[-1].goal,'recover')
        self.assertFalse(any(task.asks_operation for task in plan))

    def test_selecting_a_document_cannot_create_an_app_operation(self):
        source=Mock()
        source.choose.return_value='event.lifecycle'
        self.assertEqual(self.one('閉場がどう進むか説明してください',guide=source),
                         (Task('explain',topic='event.lifecycle'),))
        result=self.one('権限を勝手に管理者へ変更して',guide=source)
        self.assertFalse(any(step.asks_operation for step in result))

    def test_dropped_steps_cannot_retarget_result_dependency(self):
        steps=[Task('count',Scope('in')),
               Task('compare',Scope('out'),reference='previous'),
               Task('audit',condition=Condition('decline',after=1))]
        updated=retain_steps(steps,lambda task:task.goal!='count')
        self.assertEqual(updated[-1].condition.after,0)
        self.assertEqual(retain_steps(steps,lambda task:task.goal!='compare'),[steps[0]])

    def test_locked_set_and_regression_artifacts_remain_unchanged(self):
        guard=json.loads((HERE/'artifacts/round3-lock.json').read_text())
        self.assertEqual(hash_file(HERE/guard['path']),guard['sha256'])
        self.assertEqual(hash_file(HERE/'protocol.md'),guard['protocol_sha256'])
        for name,value in guard['prior_rounds'].items():
            self.assertEqual(hash_file(HERE/'artifacts'/name),value)


if __name__=='__main__':
    unittest.main()
