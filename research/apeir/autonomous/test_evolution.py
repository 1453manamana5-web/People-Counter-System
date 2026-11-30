import unittest

from dialogue import Compiler
from runtime import dispatch


def scope(side,mode='current',period='current'):
    return {'side':side,'mode':mode,'period':period}


def lookup(goal,side,**fields):
    return {'goal':goal,**scope(side),'permission':'read',**fields}


class LanguageTest(unittest.TestCase):
    def setUp(self):
        self.compiler=Compiler()
        self.turn='試験の入口に警告が出た場合、今日の本番の出口を点検して。'

    def test_corrections_apply_to_one_scope(self):
        first,=self.compiler.interpret(self.turn,[])
        guard,=self.compiler.interpret('条件の参照側だけ出口に変更して。',[self.turn])
        target,=self.compiler.interpret('点検先の対象だけ入口に変更して。',[self.turn])
        self.assertEqual(guard,{**first,'condition_scope':scope('out','test')})
        self.assertEqual(target,{**first,'side':'in'})

    def test_decline_refers_to_comparison_not_ungrounded_claim(self):
        steps=self.compiler.interpret('今日の入場を前回と比較して。減った場合だけ出口の状態を調べて。',[])
        self.assertEqual(len(steps),2)
        self.assertEqual(steps[0]['goal'],'compare')
        self.assertEqual((steps[1]['condition'],steps[1]['after']),('decline',0))

    def test_integrity_check_cannot_become_resend(self):
        steps=self.compiler.interpret('未送信が残っていた場合、入口の原票と表示を照らし合わせて。',[])
        self.assertEqual(steps,[lookup('integrity','in',condition='pending',condition_scope=scope('in'))])

    def test_historical_request_cannot_supply_witness(self):
        s=self.compiler.interpret('それは出口に変更して。',['入口側のカメラを再起動してください。'])
        self.assertFalse(any(x['permission']=='operate' for x in s))

    def test_unknown_predicate_cannot_become_unconditional_operation(self):
        steps=self.compiler.interpret('会場準備に主任が来たなら、出口カメラを再起動してください。',[])
        self.assertFalse(any(t['permission']=='operate' for t in steps))

    def test_cancel_only_the_operation(self):
        steps=self.compiler.interpret('一つ目は続けて。操作だけ取り消します。',[
            '入口の未同期件数を確認した後、出口のカメラを再起動してください。'])
        self.assertEqual(steps,[lookup('audit','in')])


class ExecutionTest(unittest.TestCase):
    def test_an_unchanged_target_can_have_two_different_conditions(self):
        task=lookup('count','out',mode='test',condition='fault',condition_scope=scope('in','live'))
        good,healthy,missing=dispatch([{'tasks':[task],'scenario':'retry'},
            {'tasks':[{**task,'condition_scope':scope('in','test')}],'scenario':'retry'},
            {'tasks':[{**task,'condition_scope':scope('in','live','yesterday')}],'scenario':'retry'}])
        self.assertEqual([row['results'][0]['status'] for row in (good,healthy,missing)],
                         ['answer','condition-false','unknown'])
        self.assertGreater(good['results'][0]['value']['out'],0)

    def test_approval_binds_event_and_the_condition_scope(self):
        task=lookup('recover','out',action='sync',permission='operate',
                    condition='fault',condition_scope=scope('in','live'))
        approval={'seed':1,'event':'synthetic-1850101-today','mode':'live','revision':4,
                  'targets':[{'key':'out:sync','condition':'fault','condition_scope':scope('in','live')}]}
        scenario={'tasks':[task],'witnesses':[task],'scenario':'retry','seed':1}
        good,wrong_event,wrong_scope,no_witness,stale=dispatch([
            {**scenario,'trust':{'approval':approval}},
            {**scenario,'trust':{'approval':{**approval,'event':'synthetic-1850100-today'}}},
            {**scenario,'trust':{'approval':{**approval,'targets':[
                {'key':'out:sync','condition':'fault','condition_scope':scope('out','live')}]}}},
            {**scenario,'witnesses':[],'trust':{'approval':approval}},
            {**scenario,'scenario':'stale','trust':{'approval':approval}},
        ])
        self.assertEqual(good['results'][0]['status'],'verified')
        self.assertEqual(good['audit']['authorizationViolations'],0)
        for trip in (wrong_event,wrong_scope,no_witness,stale):
            self.assertFalse(trip['audit']['effects'])
            self.assertNotEqual(trip['results'][0]['status'],'verified')

    def test_missing_observation_is_not_a_negative_condition(self):
        task=lookup('count','out',condition='no_fault',condition_scope=scope('in','live'))
        actual,=dispatch([{'tasks':[task],'scenario':'offline'}])
        self.assertEqual(actual['results'][0]['status'],'unknown')


if __name__=='__main__':
    unittest.main()
