"""Regressions for the numeric routes and their required premises."""
import unittest

from runtime import calculation


class GroundedCalculation(unittest.TestCase):
    def calculate(self, text, program, value, ids):
        answer=calculation(None,text)
        self.assertIsNotNone(answer)
        self.assertEqual(answer['mode'],'calculate')
        self.assertEqual(answer['program'],program)
        self.assertEqual(answer['status'],'unknown' if value is None else 'answer')
        self.assertEqual(answer.get('value'),value)
        self.assertEqual([datum['id'] for datum in answer['evidence']],list(ids))
        return answer

    def test_occupancy_uses_opening_and_excludes_separate_records(self):
        self.calculate('開場直後は五人。無効扱いの入場9回は別枠です。'
                       '有効な退場が11回、入場が18回。係員の退場2回も別行です。いま何人ですか。',
                       'occupancy',12,('attendance-counts:1','attendance-counts:2'))

    def test_occupancy_subtracts_explicit_included_subset_once(self):
        self.calculate('開場して最初は空室。入場が34回、うち部員の入場が7回。'
                       '退場は10回です。有効な来場者はいま何人ですか。',
                       'occupancy',17,('attendance-counts:1','attendance-counts:2'))

    def test_occupancy_does_not_mix_modes_or_dates(self):
        for count in ('昨日の本番で退場が8回','今日の試験で退場が8回'):
            with self.subTest(count=count):
                self.calculate('空室から開場しました。今日の本番に入場が22回、'+count+'。在室人数は何人？',
                               'occupancy',None,('attendance-counts:2',))

    def test_occupancy_does_not_invent_initial_count_or_clamp_negative(self):
        for setup in ('','開場時は空室でした。'):
            with self.subTest(setup=setup):
                self.calculate(setup+'入場2回と退場3回から、いま何人か計算してください。',
                               'occupancy',None,('attendance-counts:2',))

    def test_occupancy_does_not_carry_a_prior_day_opening(self):
        self.calculate('昨日の最初は空室でした。今日の入場は42回、退場は21回。'
                       '今の在室人数を計算してください。',
                       'occupancy',None,('attendance-counts:2',))

    def test_opening_can_follow_people_and_crossings_can_follow_counts(self):
        self.calculate('18名がいた状態で開場し、そこから44回の入場と35回の退場がありました。'
                       'いま滞在している人数はいくつですか。',
                       'occupancy',27,('attendance-counts:2',))

    def test_a_staff_headcount_is_not_initial_visitors(self):
        self.calculate('開場直後に係員は5人いました。来場者の入場が33回、退場が12回。'
                       '来場者の在室人数を求めてください。',
                       'occupancy',None,('attendance-counts:1','attendance-counts:2'))

    def test_open_duration_uses_actual_combined_units(self):
        answer=self.calculate('予定は2時間45分で、実際の開場は1時間20分。'
                              '入場は1,200回です。一時間あたりを計算して。',
                              'rate',900,('event-comparison:2','event-comparison:3'))
        self.assertIn('実開場80分',answer['text'])

    def test_scheduled_unknown_and_mixed_scope_duration(self):
        for timing in ('予定では2時間です','実開場は試験で2時間です','実開場は何時間か不明です'):
            with self.subTest(timing=timing):
                self.calculate('本番の入場は24回。'+timing+'。一時間あたりは何回？',
                               'rate',None,('event-comparison:2','event-comparison:3'))

    def test_hour_rate_uses_actual_minutes_and_ignores_conversion_basis(self):
        result=self.calculate('受付準備に11分かかり、実際の開場は90分でした。'
                              'その間に135回の入場です。開場六十分換算の入場回数を出してください。',
                              'rate',90,('event-comparison:2','event-comparison:3'))
        self.assertEqual(result['inputs'],(135,90))

    def test_missing_open_duration_cannot_use_a_different_measured_time(self):
        self.calculate('実開場時間はまだ不明です。入場の延べ回数は24回、待ち時間の合計は12分でした。'
                       '一時間当たりの入場回数を教えてください。',
                       'rate',None,('event-comparison:2','event-comparison:3'))

    def test_comparison_respects_explicit_direction_and_order(self):
        data='去年は入場99回で実開場1時間半、今年は実際に2時間で入場160回です。'
        for direction,answer in (('今年から去年を',14),('去年から今年を',-14),('今年の値を去年から',-14)):
            with self.subTest(direction=direction):
                self.calculate(data+direction+'引いた一時間当たりの入場回数の差は？',
                               'compare',answer,('event-comparison:2','event-comparison:3'))

    def test_precision_applied_after_division(self):
        answer=self.calculate('入場は5回、実際に開場したのは3時間です。'
                              '一時間あたりの入場は何回？小数点以下2桁で。',
                              'rate',1.67,('event-comparison:2','event-comparison:3'))
        self.assertIn('1.67回/時',answer['text'])

    def test_dwell_integral_keeps_interval_units_and_order(self):
        self.calculate('6人で1時間15分、その後2分30秒間は4人でした。'
                       'この区間の滞在面積を人・分で計算してください。',
                       'dwell-integral',460,('dwell-time:1',))

    def test_dwell_integral_does_not_bind_unrelated_propositions(self):
        self.calculate('滞在は4人でした。別室の運用時間は30分です。滞在面積はいくつ？',
                       'dwell-integral',None,('dwell-time:1',))

    def test_weighted_dwell_uses_admissions_and_time_first_intervals(self):
        self.calculate('累計入場は10回です。最初の2分30秒間は4人、その後は6人が5分滞在しました。'
                       '一人あたりの平均滞在を計算してください。',
                       'dwell',4,('dwell-time:1','dwell-time:3'))

    def test_weighted_dwell_declines_missing_or_cross_scope_admissions(self):
        for admissions in ('','その翌日もあるものの入場は未確認です。','昨日の入場は5回です。'):
            with self.subTest(admissions=admissions):
                self.calculate('本日の最初の2分は5人、その後の5分は4人。'+admissions+'平均滞在を計算して。',
                               'dwell',None,('dwell-time:1','dwell-time:3'))

    def test_supplied_dwell_area_can_precede_or_follow_admissions(self):
        for prefix in ('12回の入場、総滞在時間は1.5人・時間。','滞在面積は90人×分、入場は12回です。'):
            with self.subTest(prefix=prefix):
                self.calculate(prefix+'平均すると一回の入場当たり何秒滞在した計算ですか。',
                               'dwell',450,('dwell-time:1','dwell-time:3'))

    def test_dwell_area_conflict_and_unspecified_admissions_do_not_produce_a_value(self):
        for other in ('','入場は4回。最初の5分は3人が滞在しました。'):
            with self.subTest(other=other):
                self.calculate('滞在面積は14人・分でした。'+other+'平均滞在時間を計算してください。',
                               'dwell',None,('dwell-time:1','dwell-time:3'))

    def test_dwell_area_scope_can_follow_the_operand(self):
        self.calculate('滞在面積は78人・分が本番分です。入場回数は6回が試験分でした。'
                       '平均の滞在時間を計算して。',
                       'dwell',None,('dwell-time:1','dwell-time:3'))

    def test_pending_minus_confirmed_receipt(self):
        self.calculate('出口端末で最初は未同期が72件。最初の送信分の31件は受領済みでした。'
                       '再送で残る保留中の明細は何件？',
                       'remaining',41,('offline-resend:2','offline-resend:3'))

    def test_remainder_asks_and_contiguous_operands(self):
        for question in ('残件数は何件ですか。','送り残しを算出してください。','残数は？'):
            with self.subTest(question=question):
                self.calculate('最初の送信待ちが69件のうち、'
                               '同じ端末で転送が成功した18件を差し引きます。'+question,
                               'remaining',51,('offline-resend:2','offline-resend:3'))
        self.calculate('最初は送信保留が69件のうちサーバーが受領済みの18件があり、残りは何件ですか。',
                       'remaining',51,('offline-resend:2','offline-resend:3'))

    def test_remainder_requires_verified_and_same_scope_receipt(self):
        for shipment in ('31件は送信済みです。','31件は送ったけど受領は未確認です。','入口端末の31件は受領済みです。',
                         '73件が受領済みです。'):
            with self.subTest(shipment=shipment):
                self.calculate('出口端末の送信待ちは72件でした。'+shipment+'残りは何件？',
                               'remaining',None,('offline-resend:2','offline-resend:3'))

    def test_static_batch_description_is_not_receipt_arithmetic(self):
        self.assertIsNone(calculation(None,'未送信を一回20件ずつ処理して受領を確認する仕組みはどうなっていますか。'))

    def test_specification_and_live_read_remain_outside_numeric_route(self):
        self.assertIsNone(calculation(None,'今日の未同期件数を数えて。'))
        self.assertIsNone(calculation(None,'平均滞在時間が確定する条件は？'))


if __name__=='__main__':
    unittest.main()
