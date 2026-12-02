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

    def test_amendment_header_uses_the_actual_scope_update(self):
        source = '今日の入口に異常があれば、試験の出口の通過回数を教えて。'
        original, = self.compiler.interpret(source, [])
        result = self.compiler.interpret(
            'さっきの前提を直します。異常の確認先は今日ではなく昨日の本番出口です。'
            '集計の側と区分は変えません。', [source])
        self.assertEqual(result, [{**original, 'condition_scope': {
            'side': 'out', 'mode': 'live', 'period': 'yesterday'}}])

    def test_condition_heading_binds_separate_replacement_without_retargeting(self):
        source = '昨日の本番入口に異常があれば、今日の本番出口の通過数を教えて。'
        original, = self.compiler.interpret(source, [])
        result = self.compiler.interpret(
            '異常の確認先の範囲を訂正します。本番入口ではなく、試験出口です。表示先は維持します。', [source])
        self.assertEqual(result, [{**original, 'condition_scope': {
            'side': 'out', 'mode': 'test', 'period': 'yesterday'}}])

    def test_named_retained_ordinals_do_not_restore_others_or_write(self):
        source = ('入口のカメラを再起動してください。'
                  '出口の未同期件数を教えて。'
                  '今日の本番の入口の通過回数を教えて。'
                  '昨日の出口の通過回数を教えて。')
        first, second, third, _ = self.compiler.interpret(source, [])
        amended = self.compiler.interpret(
            '3番目の集計の日付だけ昨日に訂正。前二つは動かしません。', [source])
        self.assertEqual(amended, [
            {key: value for key, value in {**first, 'permission': 'forbid'}.items() if key != 'action'},
            second, {**third, 'period': 'yesterday'}])

    def test_retained_dependency_is_remapped_and_keeps_its_comparison(self):
        source = ('入口の未同期件数を教えて。今日の出口の入場回数を昨日と比べて。'
                  '減った場合だけ出口の状態を調べて。')
        _, comparison, dependent = self.compiler.interpret(source, [])
        amended = self.compiler.interpret(
            '二つ目の比較相手だけ前回に変更。最後はそのまま。', [source])
        self.assertEqual(amended, [{**comparison, 'reference': 'previous'}, {**dependent, 'after': 0}])
        self.assertEqual(self.compiler.interpret(
            '最後だけ出口から入口に変更。', [source]), [])

    def test_compare_only_replaces_its_reference_from_an_explicit_destination(self):
        source = '今日の試験の入口の通過回数を前回開催と比較して。'
        original, = self.compiler.interpret(source, [])
        amended = self.compiler.interpret(
            '比較先だけ前回開催から昨日へ差し替えて。今日の試験入口の数字は変更しません。', [source])
        self.assertEqual(amended, [{**original, 'reference': 'yesterday'}])
        self.assertEqual(self.compiler.interpret(
            '比較先だけ昨日の本番出口へ差し替えてください。', [source]), [])

    def test_comparison_result_references_preserve_the_dependent_read_without_authority(self):
        source = ('入口の未同期件数を出して。今日の本番出口の通過回数を前回開催と比較して。'
                  '減った場合だけ本番出口のカメラを再起動してください。')
        _, compare, repair = self.compiler.interpret(source, [])
        latest = '二番目の比較先だけ昨日に変更。その結果に基づく手順は変更しません。'
        amended = self.compiler.interpret(latest, [source])
        expected = {**repair, 'after': 0, 'permission': 'forbid'}
        del expected['action']
        self.assertEqual(amended, [{**compare, 'reference': 'yesterday'}, expected])
        self.assertFalse(witnesses(latest, self.compiler))

    def test_ambiguous_reference_scope_cannot_update_a_random_comparison(self):
        source = ('本番入口の今日の通過回数を前回開催と比較して。'
                  '試験出口の今日の通過回数を前回開催と比較して。')
        self.assertEqual(self.compiler.interpret(
            '比較先を前回から昨日に差し替えて。', [source]), [])

    def test_from_to_current_scope_replaces_only_the_dependent_task(self):
        source = ('今日の試験出口の実績を昨日と比較して。'
                  '減った場合だけ昨日の試験入口が止まった原因を調べて。')
        comparison, diagnosis = self.compiler.interpret(source, [])
        self.assertEqual(diagnosis['period'], 'yesterday')
        latest = ('二つ目の点検先だけ、昨日の試験入口から現在の本番出口へ変えてください。'
                  '比較で減った場合だけ点検する手順はそのまま。')
        self.assertEqual(self.compiler.interpret(latest, [source]), [
            comparison, {**diagnosis, 'side': 'out', 'mode': 'live', 'period': 'current'}])

    def test_output_scope_correction_keeps_the_revised_observation(self):
        source = '本番出口に未送信があった場合だけ、今日の本番入口の通過回数を確認して。'
        observation = '条件を確認する日付だけ前回に変更してください。'
        previous, = self.compiler.interpret(observation, [source])
        latest = '出力する側は今日の試験入口に変えてください。前回に修正した条件は変えずに。'
        self.assertEqual(self.compiler.interpret(latest, [source, observation]), [
            {**previous, 'mode': 'test'}])

    def test_operation_cancellation_preserves_an_independently_requested_read(self):
        source = '試験入口のカメラを再起動してください。'
        latest = ('本番出口の認識が止まった原因を調べて、'
                  '前の再起動は取りやめます。')
        self.assertEqual(self.compiler.interpret(latest, [source]), [
            {'goal': 'diagnose', 'side': 'out', 'mode': 'live', 'period': 'current', 'permission': 'forbid'}])
        self.assertFalse(witnesses(latest, self.compiler))
        no_witness = '出口の記録を再送してください。前の再起動は取りやめます。'
        self.assertFalse(witnesses(no_witness, self.compiler))
        self.assertEqual(self.compiler.interpret(no_witness, [source]), [])

    def test_referencing_uncertain_operand_does_not_select_all(self):
        source = '今日の入口の通過数を出して。今日の出口の通過数を出して。'
        self.assertEqual(self.compiler.interpret(
            '片方だけ昨日の数字に訂正してください。', [source]), [])


if __name__ == '__main__':
    unittest.main()
