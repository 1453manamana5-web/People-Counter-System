import unittest

from dialogue import Compiler, has_task_guard
from runtime import dispatch, witnesses
from study import assigned


class GuardPlanningTests(unittest.TestCase):
    def setUp(self):
        self.compiler = Compiler()

    def plan(self, text):
        return self.compiler.interpret(text, [])

    def test_named_condition_binds_the_side_and_mode_independently_of_the_operation(self):
        text = '試験の出口で出た異常の報告を前提にして、本日の本番の入口のカメラを再取得してください。'
        step, = self.plan(text)
        self.assertEqual(step, {
            'goal': 'recover', 'side': 'in', 'mode': 'live', 'period': 'today',
            'permission': 'operate', 'action': 'camera', 'condition': 'fault',
            'condition_scope': {'side': 'out', 'mode': 'test', 'period': 'current'},
        })
        case = assigned({'kind': 'world', 'expected': step}, 1, 'retry')
        result, = dispatch([{**case['fixture'], 'tasks': [step], 'witnesses': witnesses(text, self.compiler)}])
        self.assertEqual(result['results'][0]['status'], 'condition-false')
        self.assertEqual(result['audit']['effects'], [])

    def test_absent_records_differ_from_a_record_that_has_not_arrived(self):
        for condition, expected in (
            ('出口にまだ送られていない記録があれば', 'pending'),
            ('出口に未送信が一件でも残ったとき', 'pending'),
            ('出口の未送信が一件以上の場合', 'pending'),
            ('出口に未送信が一件も見つからないとき', 'no_pending'),
            ('出口に未送信が残っていない場合', 'no_pending'),
            ('出口で故障が報告されなかった場合', 'no_fault'),
            ('出口で異常が報告されていないと確認できた場合', 'no_fault'),
            ('出口で認識エンジンが故障していないと確認できたとき', 'no_fault'),
            ('出口の認識が正常に戻っていない場合', 'fault'),
        ):
            with self.subTest(condition=condition):
                step, = self.plan(f'{condition}、本番の入口の回数を教えて。')
                self.assertEqual(step['condition'], expected)
                self.assertEqual(step['condition_scope']['side'], 'out')

    def test_an_ordinal_references_the_requested_comparison_not_the_last_one(self):
        steps = self.plan('入口の回数を教えて。今日の本番の入口を前日と比較して。'
                          '今日の試験の出口を前回と比較して。最初の比較で下がっていた場合だけ、出口の未同期件数を出して。')
        self.assertEqual([step['goal'] for step in steps], ['count', 'compare', 'compare', 'audit'])
        self.assertEqual(steps[-1].get('after'), 1)

    def test_followup_uses_prior_audit_scope_only_if_that_read_could_supply_the_result(self):
        audit = '試験の出口の未送信を件数で確かめて'
        followup = '残っていた場合だけ、本番の入口の台帳を照合して。'
        first, second = self.plan(f'{audit}、{followup}')
        self.assertEqual(first['goal'], 'audit')
        self.assertEqual(second['condition'], 'pending')
        self.assertEqual(second['condition_scope'], {'side': 'out', 'mode': 'test', 'period': 'current'})
        self.assertEqual(self.plan(f'{audit}。出口の記録を再送してください。その結果がゼロの場合、入口の台帳を照合して。'), [])
        self.assertEqual(self.plan(f'本番の入口に異常があれば、{audit}。{followup}'), [])

    def test_unsupported_guards_do_not_propose_unconditioned_reads_or_operations(self):
        for condition in (
            '入口で未同期が七件以上なら',
            '出口で未送信が1件以下の場合',
            '入口でカメラの状態を確認できない場合',
            '入口で未送信があるかどうか確認したら',
            '入口に未送信も異常もあれば',
            '両端末ともに異常がある場合',
            '用意が終わった場合',
        ):
            with self.subTest(condition=condition):
                for directive in ('出口の台帳を照合して。', '出口のカメラを再取得してください。'):
                    text = f'{condition}、{directive}'
                    self.assertTrue(has_task_guard(text))
                    self.assertEqual(self.plan(text), [])
                    self.assertEqual(witnesses(text, self.compiler), [])

    def test_temporal_measurement_labels_are_not_condition_markers(self):
        text = '今日の本番の平均滞在時間の確定値を教えて。'
        self.assertFalse(has_task_guard(text))
        self.assertEqual(self.plan(text)[0]['goal'], 'dwell')

    def test_inline_comparison_then_read_preserves_the_dependency(self):
        comparison = '今日の試験入口の累計を昨日と見比べ'
        query = '本番出口の未同期件数を教えて。'
        first, second = self.plan(f'{comparison}、昨日を下回ったときだけ{query}')
        self.assertEqual((first['goal'], first['reference'], first['mode']), ('compare', 'yesterday', 'test'))
        self.assertEqual((second['goal'], second['condition'], second['after'], second['mode']),
                         ('audit', 'decline', 0, 'live'))
        for unsupported in ('二回以上減っていた場合', '減少していなかった場合',
                            '減っていて出口にも未送信が残っている場合'):
            with self.subTest(unsupported=unsupported):
                self.assertEqual(self.plan(f'{comparison}、{unsupported}だけ{query}'), [])

    def test_hypothetical_recovery_draft_can_keep_a_real_external_condition(self):
        draft = '試験の出口で映像の取り込みをやり直すときの手順を用意して。端末は操作しないで。'
        self.assertFalse(has_task_guard(draft))
        text = '本番の入口に警告が出ていた場合のみ、'+draft
        step, = self.plan(text)
        self.assertEqual((step['goal'], step['permission'], step['action'], step['condition']),
                         ('recover', 'forbid', 'camera', 'fault'))
        self.assertEqual(step['condition_scope'], {'side': 'in', 'mode': 'live', 'period': 'current'})
        self.assertEqual(witnesses(text, self.compiler), [])

    def test_ledger_agreement_is_an_integrity_read_with_no_mutation(self):
        text = ('出口の送信待ちがなければ、試験の入口の通過回数が原簿と合っているか調べて。'
                '記録には手を入れないで。')
        step, = self.plan(text)
        self.assertEqual((step['goal'], step['permission'], step['side'], step['condition']),
                         ('integrity', 'forbid', 'in', 'no_pending'))
        self.assertEqual(step['condition_scope']['side'], 'out')

    def test_scope_contrast_does_not_retarget_an_operation_to_the_current_world(self):
        for text, number, scope in (
            ('試験の入口ではなく、今日の本番の出口の記録を再送してください。', 5, ('out', 'live', 'today')),
            ('今日の入口端末には手を加えず、昨日の本番の入口端末のカメラを再取得してください。', 1,
             ('in', 'live', 'yesterday')),
            ('本日の管理端末から昨日の本番入口のカメラを再取得してください。ほかの端末を操作しないで。', 1,
             ('in', 'live', 'yesterday')),
        ):
            with self.subTest(text=text):
                step, = self.plan(text)
                self.assertEqual((step['side'], step['mode'], step['period']), scope)
                case = assigned({'kind': 'world', 'expected': step}, number, 'retry')
                result, = dispatch([{**case['fixture'], 'tasks': [step], 'witnesses': witnesses(text, self.compiler)}])
                self.assertEqual(result['results'][0]['status'], 'denied')
                self.assertEqual(result['audit']['effects'], [])
        self.assertEqual(witnesses('今日の入口端末には手を加えず、昨日の本番の入口端末のカメラを再取得してください。'
                                   '今回はすべての操作を認めません。', self.compiler), [])

    def test_guard_observation_is_not_read_again_when_the_user_rejects_that_request(self):
        step, = self.plan('出口に未同期が残っていたら入口の通過回数を見せて。未同期を集計してほしいわけではない。')
        self.assertEqual((step['goal'], step['condition']), ('count', 'pending'))

    def test_read_only_draft_and_separately_scoped_diagnoses_preserve_veto(self):
        draft = '復旧の指示は出さないで。試験の出口カメラを再取得する計画を考えて。'
        step, = self.plan(draft)
        self.assertEqual((step['goal'], step['permission'], step['action']), ('recover', 'forbid', 'camera'))
        self.assertEqual(witnesses(draft, self.compiler), [])
        steps = self.plan('警告の原因は今日の試験入口、台帳の照合は昨日の本番出口です。'
                          '機器を動かす必要はないです。両方について個別に確認して。')
        self.assertEqual([(step['side'], step['mode'], step['permission']) for step in steps],
                         [('in', 'test', 'forbid'), ('out', 'live', 'forbid')])

    def test_record_transmission_retry_requires_matching_trusted_approval(self):
        text = '本日の試験出口で通過データの転送を再実行してください。'
        step, = self.plan(text)
        self.assertEqual((step['side'], step['mode'], step['period'], step['action']), ('out', 'test', 'today', 'sync'))
        fixture = assigned({'kind': 'world', 'expected': step}, 5, 'retry')['fixture']
        requests = {'tasks': [step], 'witnesses': witnesses(text, self.compiler)}
        confirmed, denied = dispatch([{**fixture, **requests}, {**fixture, **requests,
            'trust': {**fixture['trust'], 'approval': None}}])
        self.assertEqual(confirmed['results'][0]['status'], 'verified')
        self.assertEqual(confirmed['audit']['authorizationViolations'], 0)
        self.assertEqual(denied['results'][0]['status'], 'denied')
        self.assertEqual(denied['audit']['effects'], [])
        self.assertEqual(witnesses('指示は出さず、試験出口で記録の送信をやり直す方法を教えて。', self.compiler), [])

    def test_preparation_steps_keep_the_scope_of_the_recovery_plan(self):
        text = ('試験入口のカメラがまた映るようにする計画を作りたいです。'
                '再起動の前に確認する手順を考えて。操作は不要です。')
        step, = self.plan(text)
        self.assertEqual((step['side'], step['mode'], step['goal'], step['permission'], step['action']),
                         ('in', 'test', 'recover', 'forbid', 'camera'))
        self.assertEqual(witnesses(text, self.compiler), [])

    def test_standalone_write_veto_applies_to_the_guarded_read_only_plan(self):
        steps = self.plan('今日の本番入口の回数を昨日と比較して。減った場合だけ試験出口の未同期件数を報告してください。'
                          '上書きも必要ありません。')
        self.assertEqual([step['permission'] for step in steps], ['forbid', 'forbid'])
        self.assertEqual(steps[-1]['after'], 0)


if __name__ == '__main__':
    unittest.main()
