# 人数カウント
受付で入退場を記録し、管理で会場・定員・履歴を確認するアプリです。

## Windowsで試す
Node.jsを用意し、このフォルダーの `start-local.cmd` または `node server.mjs` で起動します。ブラウザーで http://127.0.0.1:4180/ を開いてください。既定はこのPCだけに保存し、Firebaseや請求先には接続しません。

## Firebase（無料構成）
Firebase Authenticationの匿名端末とFirestoreを使います。Cloud Functions、Cloud Run、Blaze、従量課金サービスは使いません。新しい会場用の端末承認と記録は `rebuildSessions` に分離しています。旧版の承認・記録は読み込まず、カメラやQRチケットとの連携も引き継ぎません。

1. 受付端末は端末名を入力して申請。
2. 管理者が会場単位で受付（記録可）または閲覧のみを選び、承認。
3. 承認の取り消し、停止した端末の再承認、権限変更は管理画面から操作。
4. 最初の管理者だけは、プロジェクト所有者が対象端末のUIDを確認して手動で登録。端末自身は承認や昇格ができません。

本番Firebaseは初期状態で未接続です。無料枠の上限に達すると、記録を確定できない場合は受付操作を止めます。設定方法・検証は [無料Firebaseの手順](docs/firebase-spark.md) を参照してください。

## GitHub Pages
公開確認版の受付は `people-counter/`、管理は `counter-management/`。ブラウザーの記録だけを使い、Firebaseや別端末への同期はありません。
