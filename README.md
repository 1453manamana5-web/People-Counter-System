# 人数カウント（新規設計）
文化祭の受付向け。既存システムのコードやFirebaseプロジェクトを使わない独立版です。

## Windowsで開く
Node.js 24を使い、このフォルダーで `node server.mjs` を実行してから、 http://127.0.0.1:4180/ を開きます。
最初はこのPCだけで使うローカルモードです。複数のブラウザータブでも同じ保存先を使い、画面を再読込しても記録が残ります。他のPCに公開されません。

1. 受付で、通る人1人につき「入場を記録」か「退場を記録」。
2. 押し間違えたら直前の操作だけ取り消せます。
3. 管理で、会場名・定員・受付の開始／終了を設定し、履歴を確認・CSV出力できます。定員超過は警告とし、正しい人数の記録は止めません。
4. 通信結果が分からない記録は未確定として残し、同じ操作IDで再確認してから次の入力に進みます。

来場者の氏名・顔画像・チケット情報は保存しません。この版は手動の人数記録に絞っており、カメラによる自動計測・Luxnora・QRチケットは別です。

## テスト
`node --test tests/local-api.test.mjs`：ローカルのAPIと保存処理（専用のテスト用保存先）。
`node tests/browser-smoke.mjs`：Windows Edgeの隔離プロファイルで画面を確認。
`node --test tests/firebase-qa.cjs`：Firebase用サーバー処理の模擬テスト。Firebase自体に通信しません。

## Firebase
初期設定は `public/firebase-config.mjs` の `null`。そのままでは外部に接続しません。
専用の新しいプロジェクトでのみ、Auth（メール／パスワード）、Firestore、東京リージョンのCallable Functionsを利用します。
実運用の前に、同じプロジェクトIDでAuth・Firestore・Functionsをローカルエミュレーターで検証してください。`docs/firebase-verification.md` を参照。
エミュレーター向けブラウザー設定例：

```js
export const firebaseConnection = {
  config: { projectId: 'demo-people-counter-rebuild', apiKey: 'demo-key' },
  eventId: 'festival',
  emulator: true
};
```

Functionsが数値や操作IDを検査し、会場ごとの権限を確認して、操作台帳と集計をまとめて更新します。Firestoreへの直接アクセスを許可しません。接続先の変更、公開、既存資産の削除は、この実装と別の作業です。

## 旧版と公開先
この版は新しいローカル実行用サーバーと、専用のFirebaseに接続するための実装です。GitHub Pagesに `public/` をそのまま置いてもローカル受付のAPIは動きません。旧公開サイトの再配信とFirebaseへのデプロイは行いません。旧版のカメラ計測・Luxnoraは引き継がず、Git履歴から確認できます。QR-Ticket-Systemには変更を加えていません。
