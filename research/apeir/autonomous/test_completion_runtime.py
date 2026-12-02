import unittest
from unittest.mock import patch

from runtime import Evolution, request_text, unavailable_measurement


class Prior:
    def prepare(self, row):
        return {
            'mode': 'world', 'status': 'planned', 'text': '', 'evidence': [],
            'tasks': [{'goal': 'audit', 'side': 'out', 'mode': 'current',
                       'period': 'current', 'permission': 'read'}],
        }

    def calculate(self, text):
        return None


class RuntimeBoundaryTests(unittest.TestCase):
    def test_comparing_hypothetical_treatments_can_use_pinned_source(self):
        system = Evolution(None, None, knowledge=Prior(), hybrid=True)
        sourced = {'mode': 'knowledge', 'status': 'answer', 'route': 'source-verified', 'evidence': []}
        with patch('runtime.source_answer', return_value=sourced):
            answer = system.prepare('保存が止まった場合との再試行の扱いを比較してください。', [])
        self.assertEqual(answer, sourced)

    def test_event_counts_in_a_design_question_do_not_become_operands(self):
        class CalculatorPrior(Prior):
            def prepare(self, row):
                return {'mode': 'calculate', 'status': 'answer', 'value': 0, 'evidence': []}

        system = Evolution(None, None, knowledge=CalculatorPrior(), hybrid=True)
        sourced = {'mode': 'knowledge', 'status': 'answer', 'route': 'source-verified', 'evidence': []}
        with patch('runtime.source_answer', return_value=sourced):
            answer = system.prepare('送信中に通過が一件増えたとき、どこに残る設計ですか。', [])
            self.assertEqual(answer, sourced)
            numeric = system.prepare('計算の仕様に沿って送信待ちがあと何件か教えて。', [])
            self.assertEqual(numeric['mode'], 'calculate')

    def test_unsupported_guard_is_not_replaced_by_unconditional_fallback(self):
        system = Evolution(None, None, knowledge=Prior(), hybrid=True)
        answer = system.prepare('残件が七件以上なら、出口の未同期を照合して。', [])
        self.assertEqual(answer['status'], 'unknown')
        self.assertNotIn('tasks', answer)

    def test_missing_external_measurement_cannot_use_current_ledger(self):
        system = Evolution(None, None, knowledge=Prior(), hybrid=True)
        answer = system.prepare('別の施設の記録を受け取っていません。そちらの来場者の実数を確認して。', [])
        self.assertEqual(answer['status'], 'unknown')
        self.assertNotIn('tasks', answer)

    def test_resolved_scope_revision_takes_precedence_over_source_matches(self):
        system = Evolution(None, None, knowledge=Prior(), hybrid=True)
        history = ['今日の本番出口の通過回数を昨日の出口と比較して。']
        sourced = {'mode': 'knowledge', 'status': 'answer', 'route': 'source-verified', 'evidence': []}
        with patch('runtime.source_answer', return_value=sourced):
            answer = system.prepare('比較先だけ昨日から前回へ差し替えてください。', history)
        self.assertEqual(answer['route'], 'verified-revision')
        self.assertEqual(answer['tasks'][0]['reference'], 'previous')
        self.assertEqual(answer['tasks'][0]['period'], 'today')

    def test_missing_today_does_not_block_independent_previous_day_query(self):
        self.assertFalse(unavailable_measurement(
            '開催日は未作成です。一方、昨日来場した人の実数を求めます。'))

    def test_explicitly_discarded_time_window_is_not_on_the_active_query(self):
        self.assertEqual(request_text('午後の集計を脇に置いて、今日の入場を教えて。'),
                         '今日の入場を教えて。')
        self.assertIn('午後', request_text('今日の午後の入場を教えて。'))

    def test_declared_empty_history_cannot_supply_a_reference(self):
        system = Evolution(None, None, knowledge=Prior(), hybrid=True)
        for text in (
            '先ほどの件数をお願いします。この会話で対象の指定はまだしていません。',
            '同じ範囲の前回分を集計してください。範囲を指定した箇所はやり取りに見当たりません。',
        ):
            with self.subTest(text=text):
                answer = system.prepare(text, [])
                self.assertEqual(answer['status'], 'clarify')
                self.assertNotIn('tasks', answer)


if __name__ == '__main__':
    unittest.main()
