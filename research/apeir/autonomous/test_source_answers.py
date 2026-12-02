import unittest

from integration import result_evidence
from source_answers import source_answer


class SourceAnswersTest(unittest.TestCase):
    def evidence(self, query):
        result = source_answer(query)
        self.assertIsNotNone(result)
        self.assertEqual(result['route'], 'source-verified')
        self.assertEqual(result['status'], 'answer')
        self.assertIn(result['mode'], ('knowledge', 'deduce'))
        self.assertNotIn('tasks', result)
        keys = [item['id'] for item in result['evidence']]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(result['evidence'], result_evidence(keys))
        return set(keys)

    def test_management_offline_does_not_cite_reception_cache(self):
        found = self.evidence('管理用のiPadをオフラインにした場合、権限と操作も使えますか。')
        self.assertEqual(found, {'management-offline:1','management-offline:2','management-offline:3'})

    def test_management_unlock_and_offline_data_have_separate_conditions(self):
        found = self.evidence('管理画面のロックを解除したときに権限を再確認しますか。一方で圏外なら表示済みの集計をどう扱いますか。')
        self.assertTrue({'manager-authentication:3','management-offline:1'} <= found)

    def test_both_roles_keep_separate_offline_evidence(self):
        found = self.evidence('受付の端末と、本部のiPadがどちらも圏外になった場合、受付の承認キャッシュと本部の権限はどう扱いますか。')
        self.assertTrue({'station-approval-cache:1','management-offline:2'} <= found)

    def test_setting_denial_is_distinct_from_offline_approval_reuse(self):
        found = self.evidence('オフラインで承認を再利用する条件と、設定取得を拒否された時の承認キャッシュの扱いは？')
        self.assertEqual(found, {'station-approval-cache:1','station-approval-cache:3'})

    def test_two_independent_facets_retain_both_sources(self):
        found = self.evidence('来場人数の集計は部員を除外しますか。年度比較は試験も混ぜるルールですか。')
        self.assertTrue({'attendance-counts:1','event-comparison:2'} <= found)

    def test_backup_scope_and_conflicts(self):
        found = self.evidence('他の開催日のバックアップを本番に復元できますか。同じIDで中身が違う場合は？')
        self.assertEqual(found, {'restore-backup:1','restore-backup:2'})

    def test_recovery_export_scope_does_not_describe_restore_input(self):
        found = self.evidence('受付で回収用JSONのバックアップを保存します。運用区分と開催日は混ざりますか。')
        self.assertEqual(found, {'record-exports:3'})
        offline = self.evidence('回線が落ちました。受付で回収用JSONを保存する場合、どの開催日が対象ですか。')
        self.assertIn('record-exports:3', offline)
        self.assertNotIn('local-storage:4', offline)
        loaded = self.evidence('その回収用JSONを別の開催日へ復元できる条件は何ですか。')
        self.assertIn('restore-backup:1', loaded)
        self.assertNotIn('record-exports:3', loaded)

    def test_csv_fields_do_not_turn_into_a_record_eligibility_question(self):
        found = self.evidence('無効の状態も引き継ぎに必要です。管理画面の通過CSVの項目と、受付の未同期JSONの出力範囲を教えてください。')
        self.assertTrue({'record-exports:1','record-exports:3'} <= found)
        self.assertNotIn('attendance-counts:1', found)

    def test_comparison_and_single_day_dwell_require_different_conditions(self):
        found = self.evidence('複数日の開場を比べる予定です。時間当たり入場の分母と、全体の平均滞在が出ない確定条件は何ですか。')
        self.assertTrue({'event-comparison:3','event-comparison:4'} <= found)
        self.assertNotIn('dwell-time:2', found)

    def test_remote_command_and_settings_acknowledgement_are_separate(self):
        query = '受付は別タブを開いているそうです。運用設定の適用を確認する条件は何ですか。その状態で遠隔指示は始まりますか。'
        found = self.evidence(query)
        self.assertTrue({'station-health:2','remote-diagnostics:2'} <= found)
        ids = [item['id'] for item in source_answer(query)['evidence']]
        self.assertLess(ids.index('station-health:2'), ids.index('remote-diagnostics:2'))

    def test_new_record_during_send_and_completion_are_separate(self):
        found = self.evidence('受付から記録を送り始めた後に通過が増えました。追加分がどこに残るかと、送った分をいつ同期済みと扱うかを教えて。')
        self.assertTrue({'local-storage:5','offline-resend:2'} <= found)

    def test_collection_scope_and_restore_permissions_can_both_be_requested(self):
        found = self.evidence('未同期分を復元する想定です。回収用JSONが含む開催日と運用区分、それから管理アプリの復元権限と集計確定の条件を教えて。')
        self.assertTrue({'record-exports:3','write-authorization:3'} <= found)
        self.assertNotIn('restore-backup:1', found)

    def test_restore_scope_and_operational_preconditions_follow_the_same_file(self):
        found = self.evidence('別日に保存したファイルが試験用でした。本番に取り込む条件と書き込みを有効にする条件は何ですか。')
        self.assertTrue({'restore-backup:1','restore-backup:4'} <= found)

    def test_revision_conflict_is_distinct_from_missing_reference(self):
        found = self.evidence('複数の修正が同じ親を指したらどうなりますか。それから訂正の参照先や元の記録がないとどう扱いますか。')
        self.assertTrue({'record-ledger:4','ledger-diagnostics:5'} <= found)

    def test_storage_failure_and_sync_failure_have_different_behavior(self):
        found = self.evidence('端末内の保存エラーの場合と、サーバーへの同期だけが失敗した場合の扱いを比較してください。')
        self.assertTrue({'local-storage:4','capture-offline:4'} <= found)

    def test_receipt_trial_creation_and_server_corrections_are_distinct(self):
        found = self.evidence('受付に新しい試験セッションを作ると前の自動計測タブはどうなりますか。試験で訂正した記録は本番の集計を変えますか。')
        self.assertTrue({'trial-session:2','operation-scope:3'} <= found)

    def test_wait_age_warning_is_distinct_from_stale_terminal_display(self):
        found = self.evidence('未送信の記録は何分で警告になりますか。管理画面の最終通信が古い場合に示す状態も説明してください。')
        self.assertEqual(found, {'ledger-diagnostics:1','station-health:3'})

    def test_camera_axis_change_and_bidirectional_tracking_use_distinct_facts(self):
        found = self.evidence('カメラを横方向から奥行きに変えると追跡はどうなりますか。正方向と逆方向のカウントも教えて。')
        self.assertTrue({'detection-settings:2','crossing-logic:1','crossing-logic:2'} <= found)

    def test_trial_session_lease_differs_from_the_server_test_ledger(self):
        found = self.evidence('端末内のテスト用セッションを切り替えると古いタブの書き込みはどうなりますか。試験運用の修正は本番台帳に反映されますか。')
        self.assertTrue({'trial-session:2','local-storage:2','operation-scope:3'} <= found)

    def test_same_corrected_time_ignores_display_order(self):
        found = self.evidence('入口と出口の補正後の日時が一致するとき、一覧の順番どおりに集計しますか。')
        self.assertIn('attendance-counts:2', found)

    def test_successful_recovery_and_freshness_use_separate_evidence(self):
        found = self.evidence('受付端末の古い報告は今も有効ですか。復旧成功は映像を一度見れば確認できますか。')
        self.assertEqual(found, {'station-recovery:2','station-health:3'})

    def test_conversation_cancellation_is_distinct_from_a_product_state_question(self):
        self.assertIsNone(source_answer('前の手順は取り消します。バックアップ復元の説明はいりません。'))
        found = self.evidence('集計確定を取り消したとき、入口端末の計測は再開しますか。')
        self.assertTrue({'event-end:4','event-end:5'} <= found)
        replacement = self.evidence(
            '前の説明はキャンセルします。代わりに、他の開催日のJSONを本番に復元できますか。')
        self.assertEqual(replacement, {'restore-backup:1'})

    def test_world_and_numerical_paths_are_not_shadowed(self):
        for query in (
            '通信が切れた場合の記録保持の手順は？ それから入口を再起動してください。',
            '今の入口端末の未同期件数を確認してください。',
            '入場7回と退場2回で、部員の通過がないなら何人いますか。',
            '降雨予測の条件を知りたい。',
            '実行は禁止です。仕様に沿って、出口でカメラを再取得する計画だけを考えてください。',
        ):
            with self.subTest(query=query):
                self.assertIsNone(source_answer(query))


if __name__ == '__main__':
    unittest.main()
