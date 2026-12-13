# 人数カウント｜サーバー運用メモ

## 状態
このフォルダーは新規実装。既存プロジェクトの指定、認証情報、実データ、デプロイ設定の別名は含めない。本番の削除や移行は不要。既存の Firebase に対してこのアクセス規則を適用すると、ほかのアプリからの直接アクセスも止まるため、必ず分離する。

## 通信しないテスト
プロジェクト直下で Node.js を使い、次を実行する（SDKやサービスアカウント不要）。

    node --test functions/counter.test.cjs

この単体テストは実装本体をインメモリの模擬データで検証する。Firebase Authentication、実際のルール、競合、ネットワークは別途検証すること。

## 契約と権限
- Cloud Functions 第2世代、asia-northeast1、呼出名 counterApi。Firebase Authentication の UID で会場ごとに権限を判定。端末から role や uid は受け付けない。全リクエストは {eventId, action, input}。
- state / input:{} は enabled:true の admin・operator・viewer 用。返却は {uid,role,event,latest}。latest はログイン中の本人が最後に行った入場または退場の1件。閉場・閲覧者・取消後は null。履歴や権限ユーザー一覧は含めない。
- record は admin・operator のみ。{id,kind,amount,parent}。id は1操作ごとに UUID v4、kind は in / out / undo、amount は整数1〜50。通常は parent:null、取消は元IDと同人数。戻り値には opId を追加。定員は警告用で0は未指定。在場者・入退場の各合計は負にできない。
- history / input:{} は admin のみ。revision 降順で直近100件の {id,kind,amount,at,inside} と truncated。at はサーバーのエポックミリ秒で、厳密な順序には revision を使う。履歴表示が必要な場合は管理者権限で別途取得する。
- control は admin のみ。{status:'open'|'closed',name?,capacity?}。名称は空白だけ不可、80文字以内、定員は0〜100万。実際に変更した場合だけ改訂番号を進め、controls に前後の設定を記録する。
- 会場ごとに events/{eventId}、配下に members/{uid}・operations/{id}・controls/{revision}。すべてのクライアント直接読み書きは拒否。API がサーバーで所属と enabled を確認する。退任時は該当 members の enabled を false にする。active:false も拒否。認証アカウントだけの無効化ではなく、この会場権限も停止する。

## オフラインと再送
送信前に会場・UID別に操作全体を保存。応答が不明なら同じID・同じ内容でだけ再送し、opId の一致を確認してから対象だけ確定する。古い改訂番号の応答で現在の人数を巻き戻さない。権限の失効・閉場・照合エラーでは受付を止め、未確定IDの記録を残して管理者が照合する。IDの再送保護は台帳の保持が前提。台帳を消した後に同じ会場IDを再利用しない。再開時は別イベントIDを用意する。

## 将来のローカル結合確認（まだ実施していない）
1. 新規の開発用フォルダーで Node.js 22、Firebase CLI、Firestoreエミュレーターに対応するJDKを用意。functions 配下で npm install を実行し、依存を固定・確認する。本番用の秘密鍵を使用しない。
2. プロジェクト直下から次を実行。demo- で始まる専用IDを使い、実組織のプロジェクトは選ばない。

       firebase emulators:start --project demo-people-counter-rebuild --only auth,firestore,functions

3. 127.0.0.1:4000 のエミュレーターUIで、Authに架空のテストユーザーを作成。Firestoreに events/festival を作成して以下の各フィールドを設定する。オブジェクト丸ごとを文字列にせず、数値・真偽値の型を揃える。

       {"name":"テスト会場","capacity":100,"status":"open","entries":0,"exits":0,"inside":0,"revision":0}

   events/festival/members/{テストUID} を作成する。受付は operator、管理は admin、閲覧のみは viewer。初期例は次のとおり。

       {"enabled":true,"role":"operator","latest":null}

4. 検証専用クライアントは同じ demo- のIDで Auth を 127.0.0.1:9099、Functions を 127.0.0.1:5001 に明示接続。アクセス規則を確認する場合は Firestore も 127.0.0.1:8080 を指定。接続を忘れた状態で認証や記録は行わない。
5. 閲覧者の書込拒否、閉場、複数端末同時保存、通信中断と再送、メンバー失効、直接読み書き拒否を確認する。本番公開前には負荷テストと実機の復旧テストを行う。特に全端末が同じ会場文書に書き込むため、スループットを実測する。

## 公開前の追加判断
- 公開前に分離した新規プロジェクト、運用責任者、予算、保持期間、初期管理者の作成を決定。端末の外にサービスアカウント秘密鍵を出さない。ユーザー名簿や来場者個人情報は不要。管理用ログの閲覧は権限を限定する。
- App Check は既定で未強制。クライアント登録・試験・モニタリングが終わった後に COUNTER_ENFORCE_APP_CHECK=true で関数の再構築と適用を検討。権限確認・利用量監視・再送制御は別途必要。
- Firestore ルールと関数の両方を新規プロジェクトで確認し、未承認の本番反映を行わない。旧システムの設定、ユーザー、データはこの実装から変更しない。

## Auth エミュレーターで作ったテストUIDを登録する補助コマンド

上の手順3で Auth のダミーユーザーを作成後、プロジェクト直下の別ターミナルで下記の TEST_AUTH_UID をそのテストUIDに置換する（パスワードは不要）。admin と viewer も各自別のテストUIDで実行できる。Node.js 22、functions 配下に入れた Admin SDK、既定のローカルエミュレーターハブ 127.0.0.1:4400 が必要。

    node functions/seed-emulator.cjs --local-only TEST_AUTH_UID operator

対象は demo-people-counter-rebuild の festival のみ。既存の件数や既存メンバー設定を上書きしない。実プロジェクト設定や認証鍵を読み込むターミナルでは実行を中断する。準備コマンド自体は本番でも実エミュレーターでも未実行。インメモリ確認は次のとおり。

    node --test functions/counter.test.cjs functions/seed-emulator.test.cjs
