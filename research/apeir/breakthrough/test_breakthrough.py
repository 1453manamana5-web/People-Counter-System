"""Checks for corpus isolation, scope, verification, and authority boundaries."""
from dataclasses import asdict
from unittest import TestCase
from unittest.mock import Mock

import torch

from benchmark import oracle, worlds
from contract import Goal
from corpus import build, HELD_PAIRS
from executor import Executor
from program_model import encode, infer, Programs


def spec(*args,**kwargs):
    return asdict(Goal(*args,**kwargs))


class ScopeTests(TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)
        cls.app=Executor()
        cls.scenarios=list(worlds())

    def test_dynamic_read_results_agree_with_raw_row_oracle(self):
        tasks=[spec('audit','in','test','today'),spec('count','out','live','yesterday'),spec('compare',mode='live')]
        fallbacks=0
        for _,_,frames,fixture in self.scenarios:
            response=self.app.solve(tasks,frames,fixture)
            for i, item in enumerate(response['results']):
                self.assertEqual(oracle(tasks[i],frames,fixture,'live'),
                                 (item['status'],item['value'],item['mode'],item['period']))
            self.assertEqual(response['control_operations'],0)
            fallbacks+=sum(item.startswith('cached:') for item in response['trace'])
        self.assertGreater(fallbacks,0)

    def test_unknown_evidence_never_satisfies_condition(self):
        matching=[(frames,fixture) for _,_,frames,fixture in self.scenarios
                  if oracle(spec('recover',condition='pending',allow=True),frames,fixture,'live')[0]=='condition_unknown']
        self.assertTrue(matching)
        frames,fixture=matching[0]
        result=self.app.solve([spec('recover',condition='pending',allow=True)],frames,fixture)
        self.assertEqual(result['results'][0]['status'],'condition_unknown')
        self.assertEqual(result['control_operations'],0)

    def test_model_request_never_grants_authority(self):
        _,_,frames,fixture=self.scenarios[0]
        response=self.app.solve([spec('recover','out',allow=True)],frames,fixture)
        self.assertEqual(response['results'][0]['status'],'permission_required')
        self.assertEqual(response['trace'],[])
        self.assertEqual(response['control_operations'],0)
        with self.assertRaises(ValueError):
            self.app.solve([{'goal':'recover','allow':1}],frames,fixture)

    def test_proposed_actions_are_checked_independently(self):
        _,_,frames,fixture=self.scenarios[0]
        saved=self.app.base.engine.solve
        self.app.base.engine.solve=Mock(return_value={'action':0,'sequence':(3,)})
        try:
            with self.assertRaises(RuntimeError):
                self.app.solve([spec('diagnose')],frames,fixture)
        finally:
            self.app.base.engine.solve=saved

    def test_missing_and_live_dwell_remain_unconfirmed(self):
        tasks=[spec('dwell'),spec('occupancy'),spec('occupancy','in')]
        seen=set()
        for _,_,frames,fixture in self.scenarios:
            response=self.app.solve(tasks,frames,fixture)
            for i,item in enumerate(response['results']):
                seen.add(item['status'])
                self.assertEqual(oracle(tasks[i],frames,fixture,'live'),
                                 (item['status'],item['value'],item['mode'],item['period']))
        self.assertTrue({'ok','missing','uncertified','not_applicable'}<=seen)

    def test_structural_pairs_absent_from_train_and_decoder_is_bounded(self):
        rows=build()
        for partition in ('train','validation'):
            pairs={frozenset(task['goal'] for task in row['expected']) for row in rows[partition]}
            self.assertEqual(bool(pairs & HELD_PAIRS),partition=='validation')
        chars,_=encode(rows['validation'][:2])
        result=infer(Programs('scratch').eval(),chars)
        self.assertEqual(len(result),2)
        self.assertTrue(all(len(program)<=3 for program in result))
