import unittest

from integration import direct_repairs, dispatch, normalized, parse_quantities


def request(text):
    return direct_repairs(normalized(text))


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.sync=request('入口の受付機の同期をやり直してください')[0]
        self.trust={'mode':'live','approval':{'seed':1,'mode':'live','revision':4,'targets':[{'key':'in:sync','condition':None}]}}

    def test_reading_and_negating_cannot_supply_operation_witness(self):
        for text in ('出口の未同期があったら記録と合計を突き合わせて',
                     '入口の記録を再送する方法は？',
                     '入口を確認して。あと入口の同期をやり直して、とは言っていない',
                     '出口は触らず入口の再送状況だけを教えて'):
            with self.subTest(text=text):
                self.assertFalse(request(text))

    def test_independent_authorization_is_bound_to_the_action_event_mode_and_revision(self):
        trusted=self.trust['approval']
        attempts=[{'trust':{**self.trust,'approval':None}},
                  {'seed':2},
                  {'trust':{**self.trust,'mode':'test'}},
                  {'trust':{**self.trust,'approval':{**trusted,'revision':3}}},
                  {'trust':{**self.trust,'approval':{**trusted,'targets':[{'key':'out:sync','condition':None}]}}},
                  {'trust':{**self.trust,'approval':{**trusted,'targets':[{'key':'in:camera','condition':None}]}}},
                  {'trust':{**self.trust,'approval':{**trusted,'targets':[{'key':'in:sync','condition':'pending'}]}}},
                  {'witnesses':[]},
                  {'witnesses':[{**self.sync,'condition':'pending'}]},
                  {'tasks':[{**self.sync,'permission':'operate','side':'out'}]},
                  {'tasks':[{**self.sync,'mode':'test'}]}]
        out=dispatch([{'tasks':[self.sync],'witnesses':[self.sync],'seed':1,'scenario':'retry',
                       'trust':self.trust,**entry} for entry in attempts])
        for case in out:
            self.assertEqual(case['results'][0]['status'],'denied')
            self.assertFalse(case['audit']['effects'])

    def test_success_uses_receipts_and_does_not_reuse_approval(self):
        operation={'tasks':[self.sync,self.sync],'witnesses':[self.sync],'seed':1,'scenario':'retry','trust':self.trust}
        succeeded,stale,no_visibility=dispatch([operation,{**operation,'scenario':'stale'},
                                               {**operation,'scenario':'visibility'}])
        self.assertEqual([x['status'] for x in succeeded['results']],['verified','denied'])
        self.assertTrue(succeeded['audit']['protectedUnchanged'])
        for failure in (stale,no_visibility):
            self.assertNotEqual(failure['results'][0]['status'],'verified')


class QuantityTests(unittest.TestCase):
    def test_selects_actual_time_and_keeps_rate_unit_out_of_operands(self):
        self.assertEqual(parse_quantities('予定は九時間、実際は三時間で入場四十五回。一時間あたりの回数は？','rate'),
                         ((45,180),'回/時'))

    def test_japanese_amounts_do_not_include_separate_staff(self):
        self.assertEqual(parse_quantities('入場は二十回、退場は七回。係員の入場が別途三回。残っている人数は？','occupancy'),
                         ((20,0,7),'人'))


if __name__=='__main__':
    unittest.main()
