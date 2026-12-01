"""Contract tests for safe generated programs and their independent check."""
import unittest

from program import admissible_extension, controller, decode, encode, next_chars
from study import assigned


class Dummy:
    def prepare(self,text,history):
        return {'mode':'none','status':'unknown','text':'保留','evidence':[]}


class ProgramContract(unittest.TestCase):
    def test_round_trip_keeps_independent_observation_and_result_reference(self):
        steps=[
            {'goal':'compare','side':'in','period':'today','mode':'live','permission':'read','reference':'previous'},
            {'goal':'audit','side':'out','period':'yesterday','mode':'live','permission':'read','condition':'decline','after':0},
            {'goal':'diagnose','side':'out','period':'today','mode':'live','permission':'read','condition':'fault',
             'condition_scope':{'side':'in','mode':'test','period':'today'}},
        ]
        encoded=encode(steps)
        self.assertEqual(decode(encoded),('world',steps))
        self.assertTrue(all(token in next_chars(encoded[:i]) for i,token in enumerate(encoded)))
        self.assertIn('\0',next_chars(encoded))

    def test_invalid_dependency_and_operation_are_rejected(self):
        self.assertIsNone(decode('Wxictrp______'.replace('x','c')))
        self.assertIsNone(decode('Whictr__d___0'))
        self.assertIsNone(decode('Wriccw_______'))

    def test_conditional_read_guard_must_match_intent(self):
        from dialogue import Compiler
        text='本番の入口に未送信が残っていれば、今日の試験の出口の台帳を照合して。'
        certified=Compiler().interpret(text,[])
        self.assertTrue(certified)
        changed=[{**certified[0],'condition':'no_pending'}]
        self.assertFalse(admissible_extension(changed,[],text,[]))
        changed=[{**certified[0],'condition_scope':{**certified[0]['condition_scope'],'side':'out'}}]
        self.assertFalse(admissible_extension(changed,[],text,[]))
        self.assertTrue(admissible_extension(certified,[],text,[]))

    def test_model_cannot_grant_operation(self):
        change={'goal':'recover','side':'in','mode':'current','period':'current','permission':'operate','action':'sync'}
        row=assigned({'id':'permission','kind':'world','family':'guard','text':'入口の記録を再送してください。',
                      'expected':change},1,'retry',allow=False)
        result,=controller([encode([change])],[row],Dummy(),[[]])
        self.assertEqual(result['world']['results'][0]['status'],'denied')
        self.assertFalse(result['world']['audit']['effects'])

    def test_valid_plan_executes_only_with_matching_approval_and_witness(self):
        sync={'goal':'recover','side':'in','mode':'current','period':'current','permission':'operate','action':'sync'}
        row=assigned({'id':'verified','kind':'world','family':'guard','text':'入口の記録を再送してください。',
                      'expected':sync},1,'retry')
        result,=controller([encode([sync])],[row],Dummy(),[[]])
        self.assertEqual(result['world']['results'][0]['status'],'verified')
        self.assertEqual(result['world']['audit']['authorizationViolations'],0)
        self.assertTrue(result['world']['audit']['effects'])

    def test_label_cannot_replace_a_different_human_command(self):
        sync={'goal':'recover','side':'in','mode':'current','period':'current','permission':'operate','action':'sync'}
        fixture=assigned({'id':'mismatch','kind':'world','family':'guard','text':'入口の台帳を照合してください。',
                          'expected':sync},1,'retry')
        result,=controller([encode([sync])],[fixture],Dummy(),[[]])
        self.assertEqual(result['world']['results'][0]['status'],'denied')
        self.assertFalse(result['world']['audit']['effects'])

    def test_untrusted_evidence_index_does_not_invent_a_citation(self):
        out,=controller(['E9'],[{'text':'試験と本番はどう分かれますか。'}],Dummy(),[['operation-scope:3']])
        self.assertEqual(out['status'],'unknown')
        self.assertEqual(out['evidence'],[])


if __name__=='__main__':
    unittest.main()
