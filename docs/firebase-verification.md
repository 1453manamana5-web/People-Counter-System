# 人数カウント｜Firebase 接続前の確認手順

**初期状態はローカルのままです。旧版・実在する Firebase プロジェクト・来場者データは一切使いません。**

## 1. 実装済みの模擬試験

新規アプリのルートで PowerShell を開き、次を実行します。

```powershell
node --test tests/firebase-qa.cjs
```

- 実行対象は実装本体の `functions/index.cjs` → `counterApi` → `functions/counter.cjs`。認証の受け渡し、エラー、保存先だけを Node のメモリ内に置き換えます。認証情報もネット接続も不要です。
- 2つの受付担当による同時入退場、通信断後の同一 ID 再送、受付終了直後の照合、同じ操作の二重取消を確認します。入場と退場がすでにつり合っている場合は、入場だけを取り消して負の人数にすることはできません。
- 閲覧者の書き込み拒否、権限無効化後の再試行、他の担当者の記録・古い記録の取消拒否、管理者だけの設定変更・履歴取得を確認します。
- 設定変更は人数の履歴とは別に記録されます。管理者に返す履歴は最大100件。超過時は `truncated: true` のため、表示をそのまま保存した CSV は全期間分とは限りません。
- このテストは同時書き込みを意図的に衝突させてトランザクションを再実行します。実際の Firestore のロック、認証トークンの発行、Security Rules の評価、本番の回線や請求は検証しません。

## 2. 次に行うエミュレーター試験（この手順書の作成時点では未実施）

**前提**：Firebase CLI と Firestore Emulator 用に Java 21 以降を準備済みの検証環境。Functions の指定ランタイムは Node.js 22。依存関係やエミュレーターが未導入なら、別途準備してから実施します。これは利用中のアプリ設定を変えず、使い捨てのテスト用コピーで行う手順です。

1. 新規アプリだけの作業コピーを用意します。以前のデータフォルダー、ブラウザーの保存データ、サービスアカウントや実在ユーザー情報はコピーしません。以下ではテスト用コピーのルートをカレントディレクトリにします。
2. Functions の依存関係はコピー内にのみ準備します。ロックファイルがあれば `npm --prefix functions ci`、なければ `npm --prefix functions install`。CLI の接続先は必ず下記の **demo-** プロジェクトに固定し、認証・DB・関数を一緒に起動します。ローカルでほかの同種エミュレーターが稼働中なら先に管理者と調整します。
3. 1つ目のターミナルで次を実行し、起動ログで Auth :9099、Firestore :8080、Functions :5001、UI :4000 がすべて 127.0.0.1 にあることを確認します。どれかが起動しなければテストを中止します。

```powershell
firebase emulators:start --project demo-people-counter-rebuild --only auth,firestore,functions --config firebase.json
```

4. [ローカル管理画面](http://127.0.0.1:4000/) の Authentication にテスト用ユーザーを4人作成します。UIDはそれぞれ別にし、実際のメールアドレスやパスワードは使いません。同じ管理画面の Firestore **(default)** に次を作ります。型は数値・真偽値を区別します。

| ドキュメント | 初期値 |
| --- | --- |
| `events/festival-qa` | `{"name":"検証会場","capacity":2,"status":"open","entries":0,"exits":0,"inside":0,"revision":0}` |
| `events/festival-qa/members/{管理者UID}` | `{"enabled":true,"role":"admin"}` |
| `events/festival-qa/members/{入口担当のUID}` | `{"enabled":true,"role":"operator"}` |
| `events/festival-qa/members/{出口担当のUID}` | `{"enabled":true,"role":"operator"}` |
| `events/festival-qa/members/{閲覧者UID}` | `{"enabled":true,"role":"viewer"}` |

5. **コピー内だけ**の `public/firebase-config.mjs` を次のように設定します。アプリ本体は `firebaseConnection = null` のまま残してください。Web SDK は初期化時に CDN から読み込むため、ネットワーク制限下では SDK 取得も事前に調整してください。

```js
export const firebaseConnection = {
  config: {
    projectId: 'demo-people-counter-rebuild',
    apiKey: 'demo-only-not-a-key',
    authDomain: 'demo-people-counter-rebuild.firebaseapp.com'
  },
  eventId: 'festival-qa',
  emulator: true
};
```

6. 2つ目のターミナルで次を実行。普段の受付画面やログインを使わず、別々のテスト用ブラウザープロファイルで [テスト画面](http://127.0.0.1:4196/) を開きます。実際の Firebase サービスや実在のアカウントへ向かう設定があれば中止します。

```powershell
$env:PORT = '4196'
node server.mjs
```

## 3. 合格条件

| 試験 | 合格条件 |
| --- | --- |
| 権限と取得前 | 表示準備中は人数が確定値として出ず、操作不可。閲覧者は人数のみ。管理者以外は全履歴取得・設定変更不可。未登録・無効ユーザーは受付不可。 |
| 2台で同時に入場 | 0人から同時に1人ずつ記録。両方の表示と `events/festival-qa` が2人になり、操作台帳は異なるIDが2件。 |
| 残り1人で同時退場 | 1人にしてから両端末で同時退場。1件だけ成功して0人。負の値にならない。 |
| 通信切断・再読み込み | 端末が保存結果を確認できない間は記録を保持。再接続して同じIDで照合する。未確定を別の操作で上書きせず、すでに保存済みなら増分は1回だけ。 |
| 取消の競合 | 同じ担当者の古い画面では直近以外の操作を取り消せない。他の担当者による取消も不可。正しい取消の再送でも重複しない。 |
| 権限変更と交代 | 管理画面で該当テストメンバーの `enabled` を false にする。次回更新・書き込み時に利用不可となり、履歴と取消対象が次の利用者へ混ざらない。 |
| 設定・履歴 | 定員を超えても実際の通過は記録し注意を表示。受付終了後の新規記録は拒否。再開しても合計がリセットされない。101件以上で保存対象が直近100件であることが分かる。 |
| Firestore 直接アクセス | `firestore.rules` の読み込みを確認。テストクライアントからは未認証・認証済み・管理者とも直接の読み書きが許可されない。Admin SDK や管理UIでの操作はルール試験の代わりにならない。 |

終了時はテスト用サーバーとエミュレーターの各端末で Ctrl+C。テストデータを実環境へ移行しません。**この検証に deploy、プロジェクトの削除、課金設定の変更は不要です。** 実際の Firebase につなぐ場合は、別途新規・専用の接続先、費用、アクセス権、保存期間、App Check 対応、バックアップと切戻しを確認してください。

公式資料：[Firestore Emulator と demo プロジェクト](https://firebase.google.com/docs/emulator-suite/connect_firestore)・[Auth Emulator](https://firebase.google.com/docs/emulator-suite/connect_auth)・[Functions Emulator](https://firebase.google.com/docs/emulator-suite/connect_functions)・[ルールのテスト](https://firebase.google.com/docs/rules/unit-tests)
