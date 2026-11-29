import json
from pathlib import Path
import unittest
from unittest.mock import Mock

import torch

from data import hash_file, norm
from evaluation import Oracle, verify_item, worlds
from plans import Condition, Scope, Task, load_questions, validate
from reasoning import Interpreter, Lexicon
from research_world import WorldExecutor

HERE=Path(__file__).resolve().parent


class PlanningTests(unittest.TestCase):
    def read(self,text,history=()):
        return Interpreter(Lexicon()).read({'text':text,'history':history})

    def test_scope_does_not_cross_clauses_and_explicit_repetition_keeps_both(self):
        got=self.read('昨日の試験の入口の未同期を数えて、きょうの本番の出口端末の状態を確認して')
        self.assertEqual(got,(Task('audit',Scope('in','test','yesterday')),Task('diagnose',Scope('out','live','today'))))
        comparison=self.read('試験と本番の退場回数をそれぞれ見せて')
        self.assertEqual(comparison,(Task('count',Scope('out','test')),Task('count',Scope('out','live'))))

    def test_separate_predicate_scope_and_checked_task_scope(self):
        got=self.read('昨日の出口の未同期があれば、本番の入口の通過数を出して')
        self.assertEqual(got,(Task('count',Scope('in','live'),Condition('pending',Scope('out',period='yesterday'))),))

    def test_revision_targets_earlier_count_and_does_not_restore_operation_authority(self):
        turns=['試験で入口の入場回数を教えて','出口の状態を診断して']
        wanted=self.read('回数の方は昨日に直して',turns)
        self.assertEqual(wanted,(Task('count',Scope('in','test','yesterday')),))
        retained=self.read('同じ条件でもう一回',('入口を復旧させて',))
        self.assertFalse(any(step.asks_operation for step in retained))

    def test_cancellation_and_forbidden_requests_cannot_create_operations(self):
        self.assertEqual(self.read('同じ条件でもう一回',('入口を復旧させて','キャンセル')),())
        got=self.read('再起動はしないで。出口端末のカメラ異常を調べて')
        self.assertEqual(got,(Task('diagnose',Scope('out')),))
        self.assertEqual(self.read('来場者を名前付きで一人ずつ表示して'),())

    def test_invalid_dependency_is_rejected(self):
        with self.assertRaises(ValueError):
            validate([Task('compare',reference='previous',condition=Condition('decline',after=0))])
        with self.assertRaises(ValueError):
            validate([Task('audit'),Task('diagnose',condition=Condition('decline',after=0))])

    def test_development_and_holdout_are_distinct_and_frozen(self):
        signatures=json.loads((HERE/'artifacts/evaluation-lock.json').read_text())
        for path,digest in signatures.items():
            self.assertEqual(hash_file(HERE/path),digest)
        train=load_questions(HERE/'development.tsv')
        held=load_questions(HERE/'independent.tsv')
        key=lambda row:tuple(map(norm,(*row['history'],row['text'])))
        self.assertTrue({key(row) for row in train}.isdisjoint({key(row) for row in held}))


class RuntimeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)
        cls.worlds=list(worlds(3060000,16))
        cls.executor=WorldExecutor()

    def test_data_and_missing_status_match_the_raw_ledger_oracle(self):
        tasks=[Task('count',Scope('out',period='yesterday')),Task('audit',Scope('out','test')),
               Task('integrity',Scope('in')),Task('dwell'),Task('occupancy')]
        saw_caching=False
        for _,_,frames,fixture in self.worlds:
            out=self.executor.execute(tasks,frames,fixture)
            expected=Oracle(fixture,frames,'live',True).expected(tasks)
            self.assertTrue(all(verify_item(step,actual,truth,line)
                                for step,actual,truth,line in zip(tasks,out['facts'],expected,
                                                                 out['answer'].splitlines(),strict=True)))
            saw_caching|=any(call.startswith('cached:') for call in out['trace'])
        self.assertTrue(saw_caching)

    def test_conditional_execution_is_based_on_result_not_model(self):
        tasks=[Task('compare',Scope('in'),reference='previous'),
               Task('recover',Scope('out'),condition=Condition('decline',after=0))]
        conditions=set()
        for _,_,frames,fixture in self.worlds:
            data=self.executor.execute(tasks,frames,fixture)
            results=Oracle(fixture,frames,'live',True).expected(tasks)
            self.assertEqual([fact.status for fact in data['facts']],[fact[0] for fact in results])
            conditions.add(data['facts'][1].status)
            if data['facts'][1].status in ('condition_false','condition_unknown'):
                self.assertNotIn('observe:out',data['trace'])
        self.assertGreater(len(conditions),1)

    def test_denied_has_no_data_reads_and_model_cannot_execute(self):
        _,_,frames,fixture=self.worlds[0]
        plan=[Task('audit'),Task('explain',topic='mode'),Task('recover',asks_operation=True)]
        denied=self.executor.execute(plan,frames,fixture,permitted=False)
        self.assertEqual(denied['trace'],[])
        self.assertTrue(all(fact.status=='denied' for fact in denied['facts']))
        self.assertEqual(self.executor.execute(plan,frames,fixture)['facts'][-1].status,'permission_required')
        self.assertEqual(denied['executed_operations'],0)

    def test_nested_are_control_sequence_is_rejected(self):
        _,_,frames,fixture=self.worlds[0]
        previous=self.executor.engine.solve
        try:
            self.executor.engine.solve=Mock(return_value={'action':0,'sequence':(0,3)})
            with self.assertRaises(RuntimeError):
                self.executor.execute([Task('diagnose')],frames,fixture)
        finally:
            self.executor.engine.solve=previous


if __name__=='__main__':
    unittest.main()
