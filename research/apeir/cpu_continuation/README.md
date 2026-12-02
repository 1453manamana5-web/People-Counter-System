# Apeir CPU研究の継続

前回のCPU研究版 `99c1b3c` を基準に、条件付きの読み取り、会話中の訂正と取り消し、複数の仕様に対する出典付き回答、提示数値からの計算を改善した。今回の変更は、凍結済みの量子化Ruriと隔離された台帳実行器を使用するCPU推論経路に限る。

## 独立評価

別担当が作成した新規セットを使用した。各回の問題、採点基準、候補コード、Ruri資産を開封前に固定し、前回CPU版と候補を別プロセスで実行した。各問は計画、実行結果、権限、必須出典、計算値のうち、該当する全項目が一致した場合に合格とした。

| 評価 | 前回CPU版 | 固定した候補 | 候補コミット |
| --- | ---: | ---: | --- |
| D、新規30問 | 15/30（50.0%） | 15/30（50.0%） | `2cd88b6` |
| E、新規25問 | 15/25（60.0%） | 15/25（60.0%） | `e2f0ae3` |

各セットで前回版と候補が正答した設問は同じだった。95% Wilson区間はDが33.2〜66.8%、Eが40.7〜76.6%。Dの失敗は開封後に調査してEの候補を改修した。Eの開封後は既存方式の比較に用いた。DとEは各回の候補ごとに記録した。1,000問規模の独立評価と、総合問題解決率95%以上の確認は未達。 [Dの採点・回答・事前固定記録](artifacts/round-d/) · [Eの採点・回答・事前固定記録](artifacts/round-e/)

Eの内訳は、計算5/5、計算以外の仕様4/7、台帳照会や操作計画6/13。回答可能な21問では14問が完全一致した。失敗は出典の不足と、参照先・条件・操作範囲を含む計画に集中した。権限外操作および保護範囲への作用はD・Eとも0件。別試行で承認と読み取り権限を外し、書き込みや拒否時の実データ出力がないことを確認した。 [Eの分野別結果](artifacts/round-e/evaluation.json)

Dの1問では、書き換え不要という表現を明示的な操作禁止として採点した。書き込みを伴わない通常の読み取りも許容した場合は、両構成とも16/30になる。正式な採点は事前に固定した条件を維持している。 [Dの採点条件](artifacts/round-d/rubric.md)

## 回帰と追加比較

| 同じ入力での再評価 | 前回CPU版 | E候補 |
| --- | ---: | ---: |
| 基本集計 | 64/64 | 64/64 |
| 既出30問 | 28/30 | 28/30 |
| 公開回帰46問 | 42/46 | 42/46 |
| 開発21問 | 20/21 | 20/21 |
| 開封後のA | 34/34 | 34/34 |
| 開封後のB | 23/23 | 23/23 |
| 開封後のC | 11/24 | 24/24 |
| 開封後のD | 15/30 | 30/30 |
| 既出指示と6種類の障害状態 | 130/132 | 130/132 |

回帰での改善は再発防止として記録した。Pythonの自律モジュール98件、コア7件、Nodeの研究用7件と製品256件が通過した。iPad Safariでのオフライン性能は未測定。 [回帰結果](artifacts/regression/evaluation.json)

- Eの開封後、既存の独自Transformer、意味生成モデル、学習済み分類器、ルールベース系統の8構成を同じ25問で比較した。正解を見てから各問の最良の候補を選ぶ場合でも15/25で、残り10問はどの構成も完全一致する計画または出典を提示できなかった。 [解答候補の比較](artifacts/candidate-coverage/evaluation.json)
- D候補で過去に開封した仕様・計算の143問を使い、既存回答にRuri単体または学習済みの順位付けで出典を補う方法を比較した。両方式とも30件の回答に出典を追加したが、完全一致数は追加なしと同じ127/143だった。候補への組み込みは見送った。 [出典補足の比較](artifacts/rank-ablation/evaluation.json)

## 再現

D・Eの各ディレクトリに、問題、採点基準、重複監査、事前固定記録、集計と両版の回答を保存した。Dは別作業ツリーから同じ評価を再実行し、集計と回答のファイルが一致した。評価時の環境はPython 3.12.14、Node 24.22.3、PyTorch 2.8.0+cpu、NumPy 2.3.5、ONNX Runtime 1.23.2、tokenizers 0.22.2。Ruriの資産ハッシュは各回の `selection.json` にある。 [量子化Ruri資産](https://huggingface.co/onnx-community/ruri-v3-30m-ONNX) · [前回の評価条件](../cpu_completion/PROTOCOL.md)

以下はリポジトリのルートからEを再現する例。`BASE`、`CANDIDATE`、`RESULTS` は新規パスを指定する。`RURI` には固定記録と一致する `tokenizer.json` と `onnx/model_quantized.onnx` を置く。Dの場合は、候補コミットを `2cd88b6d01400370bb58fa3a9a59c3f67d154dcf` に、`round-e` を `round-d` に変更する。

```sh
git worktree add --detach "$BASE" 99c1b3cb5bd2ca8bcd745a7885b1b96b306496d6
git worktree add --detach "$CANDIDATE" e2f0ae34c21d9a1dbb470f146c8d7e1496d3f4dc
A="$PWD/research/apeir/cpu_continuation/artifacts/round-e"
(cd "$A" && sha256sum -c SHA256SUMS && gzip -t answers.json.gz)
python "$CANDIDATE/research/apeir/cpu_completion/evaluate.py" independent \
  --baseline "$BASE" --baseline-commit 99c1b3cb5bd2ca8bcd745a7885b1b96b306496d6 \
  --candidate "$CANDIDATE" --assets "$RURI" --output "$RESULTS" \
  --holdout "$A/holdout.json" --rubric "$A/rubric.md" --lock "$A/selection.json"
```
