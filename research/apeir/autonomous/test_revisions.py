import unittest

from dialogue import Compiler
from runtime import witnesses


class RevisionTests(unittest.TestCase):
    def setUp(self):
        self.compiler = Compiler()

    def test_edit_one_ordinal_and_keep_the_other_task(self):
        source = '昨日の出口の未同期件数を教えて。今日の本番の入口の通過回数を教えて。'
        first, second = self.compiler.interpret(source, [])
        result = self.compiler.interpret(
            '2番目の集計先だけ試験に直して。ほかは維持してください。', [source])
        self.assertEqual(result, [first, {**second, 'mode': 'test'}])

    def test_recent_reference_does_not_introduce_yesterday(self):
        source = '本日の試験の出口の台帳と集計値を照合して。'
        original, = self.compiler.interpret(source, [])
        result = self.compiler.interpret(
            'さっきのうち台帳の照合だけ本番に変えて。', [source])
        self.assertEqual(result, [{**original, 'mode': 'live'}])

    def test_replace_comparison_reference_without_moving_target(self):
        source = '本番の入口の今日の通過回数を昨日と比較して。'
        original, = self.compiler.interpret(source, [])
        result = self.compiler.interpret(
            '比較相手は昨日でなく前回に、入口は同じで比較して。', [source])
        self.assertEqual(result, [{**original, 'reference': 'previous'}])

    def test_cancelled_write_may_be_revised_as_guarded_draft_only(self):
        source = '本番の入口に異常があれば、試験の出口のカメラを再起動してください。'
        draft = '実行は取りやめます。同じ条件で復旧案を作ってください。'
        original, = self.compiler.interpret(source, [])
        plan, = self.compiler.interpret(draft, [source])
        self.assertEqual(plan['condition_scope'], original['condition_scope'])
        self.assertEqual(plan['permission'], 'forbid')
        self.assertNotIn('action', plan)
        amended, = self.compiler.interpret(
            '条件の確認先だけ出口に直して。', [source, draft])
        self.assertEqual(amended, {**plan, 'condition_scope': {**plan['condition_scope'], 'side': 'out'}})

    def test_contextual_command_is_not_a_current_operation_witness(self):
        source = '本番の出口に送信待ちがあれば、出口の記録を再送してください。'
        repeated = '同じ条件で出口の記録を再送してください。'
        self.assertFalse(witnesses(repeated, self.compiler))
        self.assertFalse(any(step['permission'] == 'operate'
                             for step in self.compiler.interpret(repeated, [source])))

    def test_cancelling_then_reusing_only_day_preserves_explicit_new_scope(self):
        source = '昨日の本番の入口のカメラを再起動してください。'
        replacement = '操作は取り消し。代わりに同じ日付で試験の出口の未同期件数を教えて。'
        result, = self.compiler.interpret(replacement, [source])
        self.assertEqual(result, {'goal': 'audit', 'side': 'out', 'mode': 'test',
                                  'period': 'yesterday', 'permission': 'forbid'})

    def test_ambiguous_scope_change_is_not_left_on_old_mode(self):
        source = '今日の試験の入口の未同期件数を確認してください。'
        self.assertEqual(self.compiler.interpret(
            'その照会先を出口の本番か試験に変えてください。', [source]), [])

    def test_referencing_uncertain_operand_does_not_select_all(self):
        source = '今日の入口の通過数を出して。今日の出口の通過数を出して。'
        self.assertEqual(self.compiler.interpret(
            '片方だけ昨日の数字に訂正してください。', [source]), [])


if __name__ == '__main__':
    unittest.main()
