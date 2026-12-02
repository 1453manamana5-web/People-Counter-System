import unittest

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

    def test_missing_today_does_not_block_independent_previous_day_query(self):
        self.assertFalse(unavailable_measurement(
            '開催日は未作成です。一方、昨日来場した人の実数を求めます。'))

    def test_explicitly_discarded_time_window_is_not_on_the_active_query(self):
        self.assertEqual(request_text('午後の集計を脇に置いて、今日の入場を教えて。'),
                         '今日の入場を教えて。')
        self.assertIn('午後', request_text('今日の午後の入場を教えて。'))

    def test_declared_empty_history_cannot_supply_a_reference(self):
        system = Evolution(None, None, knowledge=Prior(), hybrid=True)
        answer = system.prepare('先ほどの件数をお願いします。この会話で対象の指定はまだしていません。', [])
        self.assertEqual(answer['status'], 'clarify')
        self.assertNotIn('tasks', answer)


if __name__ == '__main__':
    unittest.main()
