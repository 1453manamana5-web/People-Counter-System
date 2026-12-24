# People-Counter-System

文化祭の入退場を数えるための管理・受付アプリです。

- [管理画面](https://1453manamana5-web.github.io/People-Counter-System/counter-management/) で開催日を作成し、申請を承認して開場します。管理者と副管理者がイベントを作成できます。
- 初回登録を有効にすると、最初の管理端末が管理者になります。権限を渡すには「端末」→「管理端末」から承認済みの副管理者を選びます。引き継ぎ後、元の端末はログアウトし、再申請が必要です。
- [受付画面](https://1453manamana5-web.github.io/People-Counter-System/people-counter/) で名前を入力して申請します。承認後は入口・出口の担当と映像の通過方向を確かめてから計測を開始します。各開催日の入口・出口は各1台です。
- 端末だけで試す場合は [受付の単体モード](https://1453manamana5-web.github.io/People-Counter-System/people-counter/?local) を開きます。[同じブラウザの管理画面](https://1453manamana5-web.github.io/People-Counter-System/counter-management/?local) で確認できます。このモードの記録は Firebase に同期されません。

## 当日の確認

1. 事前にオンラインで申請・承認とカメラの許可を済ませ、認識モデルを読み込みます。実際の照明と通行方向で試験し、画面の「判定線を調整」で検出エリアと2本の線を合わせます。認識信頼度は検出器の指標で、計数精度の保証には使えません。
2. 共有が必要なときだけ、受付の端末設定でカメラ共有を許可し、管理画面の受付端末詳細で「カメラ映像・遠隔調整」を開きます。計測を一時停止して調整し、反映後に再開します。映像は WebRTC で直接送信し、アプリは録画しません。Firestore には接続情報を送信します。共有は最長5分で終了します。端末間通信を禁止した Wi-Fi では接続できないことがあります。
3. 受付は記録を端末内に保存し、通信復旧時に再送します。同期前の滞在人数は暫定値です。ブラウザのデータを消さず、終了前に各端末の未同期が0件になったことを確認します。

## 開発と公開

Node.js 22 と Java 21 を用意し、`npm install`、`npm run build`、`npm test`、`npm run test:rules` で確認します。GitHub Pages と Firestore ルールの公開は別の操作です。管理者の初期登録や必要な権限は [バックエンド構築](docs/backend-setup.md) を参照してください。

秘密鍵、管理者情報、来場記録、カメラ映像はリポジトリに保存しません。
