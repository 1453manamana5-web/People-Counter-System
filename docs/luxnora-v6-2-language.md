# Luxnora Ver.6.2 言語・公開前評価

Ver.6.1の `2834367` が最新main `7f31b24` の祖先であることを確認し、mainを起点に開発した。mainにはすでにVer.6.1とオフライン用の管理画面シェルが統合されていた。今回のブランチは公開候補であり、配備は未実施。

受付アプリの開催日選択・端末名入力・申請と、管理画面での承認・役割割り当てを案内する。受付のフォームと管理画面のソース、案内の一致を回帰テストで確認する。受付コード、Firestore規則、Apeirは変更対象外。

読み取り依頼の訂正は、否定された語句と置き換える対象を分け、同じ開催区分で記憶した端末照会の対象だけを変更する。現在の滞在人数と累計入場を区別し、運用操作の否定を含む照会では読み取り制約を保持する。既存のCoreとPlannerで実行する。自由な言い換えを理解する新しい主要経路は未完成。

- Ver.6.1の10件は修正に使った回帰セットで、6→10件。認識した依頼は台帳の入場・滞在人数、承認済み端末の未同期件数を既存の検証経路で返した。
- 別担当の未見12件ではmainと今回がともに単一2/4、複合0/4、会話0/4。操作候補0件。ローカル保留記録の言い換え、両端末の分離、否定を伴う訂正が引き続き弱い。100構造・50会話の目標には届いていない。
- Ver.5.3軽量参照モデルを実際のCoreにシャドー接続したが、この独立セットでは候補採点対象となるプレビューが0件。Ver.5.2モデルの追加接続と新規学習は未実施。既存のRuri経路は維持した。
- 約101 MiBのSmolLM2-135Mの量子化資産を、短コンテキスト・最大20トークンのCPU条件で再試験した。応答は約0.76〜1.07秒、必須根拠の選択は1/3で、残りは確認済みの回答へ切り替えた。前回のQwen3とモデル・条件が異なる。自由文生成、SafariでのONNX・WebGPU・WASM実測、蒸留、新規の生成モデル採用は未実施。

認証前の実ビルド管理画面でChromiumのService Worker登録、キャッシュ、オフライン再起動を確認した。模擬パネルと認証後の管理アプリ全体の操作は別試験である。認証済みの開催日選択・承認までの一貫試験とiPad実機は未検証。今回のmainへの反映・本番公開は行っていない。

## 再現

```sh
npm test
npm run test:rules
npm run build
node research/luxnora-v61/evaluate.mjs "$PWD" research/luxnora-v62/independent.json
LUX_REFERENCE_MODEL=research/luxnora-v53/artifacts/state.json node research/luxnora-v61/evaluate.mjs "$PWD" research/luxnora-v62/independent.json
node research/luxnora-v62/probe.mjs /absolute/smol.gguf /absolute/node-llama-cpp/dist/index.js
```
