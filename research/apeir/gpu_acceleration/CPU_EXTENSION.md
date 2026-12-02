# CPU追加学習

GPU版の研究ブランチに保存した監査済みCPUモデルの14エポック目から、同じデータ、シード、最適化器、乱数状態で60エポックまで続けた。CPU 2スレッドで約97秒。モデル選びには開発527件の計画完全一致を用い、56エポック目の147/527を採用した。以前の最良は121/527。60エポック目は75/527だったため、再開用の60エポック目と評価用の56エポック目を両方保存した。

| 構成 | 回帰30問 | 公開回帰46問 | 基本集計64件 |
| --- | ---: | ---: | ---: |
| 以前の監査済みCPUモデル | 7/30 | 12/46 | 48/64 |
| 追加学習後 | **9/30** | **13/46** | **64/64** |
| 追加学習後のint8版 | 10/30 | 13/46 | 64/64 |
| 旧Apeir | 17/30 | 18/46 | 64/64 |

過去に開封済みの30問と46問を固定分母で再実行した。今回の新規独立評価は未実施。既存の実行器と権限判定を通し、権限外操作は0件だった。旧Apeirと追加学習モデルを検証付きで併用した結果は17/30、18/46、64/64。

追加学習後の予測ヘッドのint8保存は617,153バイトから170,571バイト。計画出力はfloat32版と30問中28問、46問中46問で一致した。int8版の推論時はfloat32に復元する。iPad Safariでの動作・速度・メモリは未計測。

旧データ、監査済みデータ、追加学習の3候補について、計画スコアの重み付けと幅4のビーム探索も比較した。開発セットで選んだ組み合わせは155/527だったが、回帰では8/30、12/46、48/64で、追加学習モデル単独の再現成績を下回った。研究候補としては追加学習モデル単独を維持する。

[学習曲線・重み・評価記録](artifacts/cpu/extension/) · [組み合わせ比較コード](compare_cpu_ensemble.py)

## 再現

基礎特徴キャッシュを `EMBEDDINGS`、監査済みデータの展開先を `DATA`、量子化Ruriの場所を `RURI` とする。別フォルダに以前の `initial.pt`、`best.pt`、`resume.pt` をコピーすると、元の結果を保ったまま続けられる。

```sh
RESEARCH=research/apeir/gpu_acceleration
mkdir -p "$RUN"
cp "$RESEARCH"/artifacts/cpu/audited/{initial,best,resume}.pt "$RUN/"
python "$RESEARCH/factorized_core.py" fit "$RURI" "$EMBEDDINGS" "$RUN" --epochs 60 --audited-data "$DATA"
python "$RESEARCH/factorized_core.py" quantize "$RUN/best.pt" "$RUN/int8.pt"
python "$RESEARCH/factorized_core.py" evaluate "$RURI" "$RESEARCH/evaluation/fresh-cpu/holdout.json" \
  "$RUN/regression.json" "$RUN"/{initial,best,int8}.pt
```
