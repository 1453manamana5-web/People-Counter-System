# Firebase Sparkと端末承認
本番切替を行う前に、Firebaseコンソールでプロジェクトのプランが **Spark** で、請求先がリンクされていないことを確認する。無料条件では従量課金のプロジェクトに接続しない。Cloud Functionsやその他の課金サービスは不要。

## テスト環境
- Node.jsとFirebase CLI、Java 21を用意して、`npm install` と `npm run test:firebase`。専用の `demo-people-counter-rebuild` に対してAuth（9099）とFirestore（8080）のみを起動する。
- テストは申請、未承認拒否、受付承認、同一記録の再送、取消、管理履歴、停止、閲覧専用を確認する。旧承認は引き継がない。
- Windowsの画面操作は `npm run test:browser`。機密データと本番Firebaseを使わない。

## 本番への接続前の条件
1. 既存の専用プロジェクト `people-counter-system-aed75` がSparkのままか確認する。Cloud Billingはリンクしない。データベースの既存設定とデータはここから変更しない。
2. 匿名認証を使う。アプリが生成する新方式の端末IDは旧版の承認と独立。Web公開経路を選んだら、対象サイトを確認してから、この版のSecurity Rulesと一緒に切り替える。Rulesは旧アプリを公開するためのものではない。Firestoreに残る旧データ自体は削除しない。
3. 管理者端末が匿名認証したUIDを、所有者が安全な手段で照合する。新しい会場のデバイス文書 `rebuildSessions/{eventId}/devices/{uid}` に `uid`、`label`、`role: "admin"`、`status: "approved"`、`requestedAt`、`decidedAt`、`decidedBy` を信頼されたFirebase管理者だけが登録する。日時はFirestore Timestamp、`decidedBy` は管理者を示すUID。受付を開くと最初の集計を0人・終了状態で作る。
4. `public/firebase-config.mjs` は既定で `null`。実稼働を承認した場合だけ、Firebaseの公開用Web設定、会場ID、`engine: "spark"`、検証済みの `confirmExistingSparkProject` を追加する。鍵やパスワード、サービスアカウントのJSONをリポジトリに保存しない。
5. 独立した2端末で申請と承認、操作中の停止、同時受付と再送を確認する。承認情報はブラウザの端末IDに紐づく。ブラウザやサイトの保存データを変えると、再申請が必要な場合がある。

GitHubへのコード反映だけでは本番設定・認証・Firestore Rulesは変更されない。Firebaseの無料枠内で運用し、利用上限に達した場合は受付が止まり得る。別の手段での記録を準備しておく。
