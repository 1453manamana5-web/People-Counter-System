# Luxnora Ver.7.0　読み取り依頼の合成実験

Ver.6.2 `c8340e6` を基準とし、最新main `7f31b24` がその祖先であることを確認した。変更は管理用Luxnoraと評価に限定した。

日本語56例で文字1〜3グラムを使う線形分類器を学習し、整数化した重みを保存した。出力は未同期、滞在、入場、退場、端末、対象外の候補。個々の節で候補を作り、許可される読み取りの組み合わせだけをCoreへ渡す。操作、日時、比較、条件節などを含む依頼は既存経路へ渡す。未同期の数値や根拠は既存Plannerから取得し、モデルは数値も操作も出力しない。実験フラグの既定値は無効。1,000件の学習目標には届いていない。

別担当が実装を参照せず作成した17課題・25ターンを、Ver.6.2と実験経路で比較した。難易度別の完全達成は両方式とも L1 2/4、L2 1/4、L3 1/4、L4 1/3、L5 0/2。総計5/17、操作候補0。実用化に必要な広い目的構造・会話規模への拡張は未完了。内訳、失敗回答、期待する根拠は評価ファイルに保存した。 [独立評価](../research/luxnora-v70)

指数の試案は、固定ベンチマークで難易度ごとの「全必須結果達成率」を等重みで平均し、10×今回の平均÷基準の平均とする。ある能力の基準がゼロの場合は倍率から外し、別の絶対件数で示す。今回は同得点なので試算10。件数が少なく、自然さ・認証付き画面・長時間運用の軸をまだ含まない。総合知能の10倍化を示せる指数は未確立。

既存の知識選別、検算、再計画は引き続き使う。新しい汎用計画、自由文生成と生成モデル比較、iPad実機、認証後の管理アプリ総合試験、公開は未実施。今回の分類器を通常応答に採用していない。

## 再現

```sh
python research/luxnora-v70/train.py
git worktree add --detach /tmp/luxnora-v62 c8340e6
LUX_PROFILE=auto node research/luxnora-v61/evaluate.mjs /tmp/luxnora-v62 research/luxnora-v70/independent.json
LUX_PROFILE=auto LUX_COMPOSITION=1 node research/luxnora-v61/evaluate.mjs "$PWD" research/luxnora-v70/independent.json
npm test
npm run build
```
