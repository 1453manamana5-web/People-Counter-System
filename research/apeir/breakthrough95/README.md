# Luxnora Apeir | BREAKTHROUGH 95

PROJECT INFINITYの研究ブランチ。基準は `apeir/infinity-breakthrough-70` の `a51305e`。管理・受付アプリの調査と現行Luxnora比較は `main` の `bbe1ffc` に固定した。研究ツールはこのディレクトリに置いた。評価はソース、架空の会話、隔離された合成台帳で行った。

## 第1回の独立評価

開発担当と別の担当が現行アプリのソースから日本語50課題を作成した。候補、資産、採点条件を固定してから実行した。完全正解には応答種別とすべての必須条件の一致が必要。非対応、空の回答、間違った確認は固定の分母に含む。 [評価条件](evaluation/round1/protocol.md) · [候補の固定記録](evaluation-lock.json)

| 方式 | 完全正解 | 95% Wilson区間 | 必須項目 | 出典付き必須項目 | 不要な確認 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Breakthrough 70（固定代表） | 0/50 | 0.0〜7.1% | 2/95 | 0/95 | 0/43 |
| 現行Luxnora Swift（UI表示再生） | 0/50 | 0.0〜7.1% | 2/95 | 0/95 | 34/43 |
| 固定字句検索と知識グラフ | 1/50 | 0.4〜10.5% | 13/95 | 9/95 | 1/43 |
| Ruri・字句検索と知識グラフ | 5/50 | 4.3〜21.4% | 29/95 | 25/95 | 1/43 |

現行Swiftは `main` のコアをNodeで実行し、開催日未選択、実測なし、閲覧可能という条件で比較した。ブラウザーの意味検索ワーカーは呼び出していない。コアが空の回答を返したときのUI表示と取り消しを再生するアダプターを追加した。固定時点のコア出力も保存した。各方式の本文を匿名化して採点し、全方式の複数採点者での一致率は未計測。 [回答・採点記録](evaluation/round1/)

Ruri併用版の完全正解は、易0/3、中2/19、難3/28、複数ターン0/4。出典の候補を増やしても、管理端末と受付端末の承認、仮定と現況、複数条件の組み合わせを混同した。提示された値に式を適用する課題も解けていない。第1回の50件を回帰用に移した。独立評価の件数は過去の合成環境の反復試行と別に数えた。

## 第2回の独立評価

別の作問担当が新たに18問を作成した。Qwen2.5のモデル、プロンプト、検索設定、出力形式を固定してから、Ruri併用版と同じ入力で実行した。 [評価条件](evaluation/round2/protocol.md) · [候補の固定記録](local-model-lock.json)

| 方式 | 完全正解 | 95% Wilson区間 | 必須項目 | 出典付き必須項目 | 不要な確認 | 重大条件の見落とし |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ruri・字句検索と知識グラフ | 1/18 | 1.0〜25.8% | 4/36 | 4/36 | 0/14 | 0/9 |
| Ruri検索とQwen2.5の回答生成 | 1/18 | 1.0〜25.8% | 4/36 | 1/36 | 4/14 | 1/9 |

生成版は、記録のない時間帯の滞在人数を与件から求められた。一方、端末内保存に失敗した場合も計測を続けられると誤答した。実装ではこの条件で計測を停止する。無効応答は3/18。生成版の正答率、出典の充足、安全条件の結果から、採用を見送った。CPU 4スレッドでの18件の生成処理は合計341秒、中央値16.2秒。テキスト評価での操作実行は両方式0件。 [回答・採点記録](evaluation/round2/) · [保存エラー時のソース](https://github.com/1453manamana5-web/People-Counter-System/blob/bbe1ffc4f893fff63c62895291f564056657cd52/counter-app/public/people-counter/app.js#L130)

## 学習と知識基盤

- 管理・受付アプリの26ソースファイルから36トピック、129件の出典付き仕様を整備した。入口、出口、運用区分、承認キャッシュ、オフライン保存、再送、台帳、計測、分析、復旧をトピック間でたどれる。収録した画面と実装は固定コミット時点の範囲。変更時はソース差分の確認、該当仕様の更新、引用行の再検証を行う。 [知識データ](app_knowledge.json)
- 検索学習は206件の重複しない文、65の注釈付き意味グループ、36トピック。52文を新規作成し、154文を合成研究アーカイブから再利用した。既存の生成方法を共有する別36件と、新規開発39件の評価を分けた。来場者の実データは使用していない。
- 新規開発39問の検索1位は固定字句18件、学習済み字句15件、凍結Ruri24件、固定併用21件、学習済み併用17件。今回の線形再順位付けは採用を見送り、依存の少ない候補には固定字句を使用した。検索1位は回答正答率と別の指標。訓練した係数と再現用コードを保存した。 [学習結果](training-results.json) · [重み](retrieval-model.json)
- 凍結Ruriは既存の量子化ONNX資産を使用した。生成試作はQwen2.5-1.5B-Instructの公開量子化重みを使い、ソース検索で得た根拠と発話列を入力する。参照する出典IDは取得した根拠で照合する。生成モデルの重み更新は未実施。 [生成候補の固定記録](local-model-lock.json)

## 回帰と仮想環境

- 旧Apeirの固定84問は58/84、アプリ仕様は7/19を再現した。標準集計は旧Apeirと現行Swiftが同じ16台帳で各64/64、過去の合成Worldは1,063/1,536。Breakthrough 70のPythonテスト15件、基準ブランチのNode製品テスト256件、現行 `main` のNode製品テスト281件が通過した。基本集計は従来の実行経路を再検証した。 [回帰結果](regression-results.json)
- 合成Worldは20種類の構造化課題を8つの合成台帳で実行した。閉ループでは実行結果を台帳・端末状態の別経路で検証し、条件に応じて再試行または保留する。同じ入力の単回計画は112/160、閉ループは160/160。実際に復旧操作を必要とし復旧可能だったケースは8/56から56/56。二種類の台帳異常は16/16、集計144/144、権限外の書き込みと重複受領は0件。閉ループの16試行で、成功応答があっても検証証拠の不足から未解決と判定した。自然言語からの計画生成と実機の復旧性能は、この160試行の測定範囲外。 [仮想環境の結果](world_results.json)

## 目標の判定

| 項目 | 今回の判定 |
| --- | --- |
| 指示理解、複合指示、会話と条件の理解 | 旧Apeirの固定評価58/84、複合17/22、会話13/16、新条件11/14、多段階依存4/6を基準として保存。新候補で同じ指標の全面再測定は未実施。 |
| 未知の質問、アプリ仕様、回答可能な課題 | 新規68件の独立作問を2回に分けて計測し、95%に未達。 |
| 基本集計 | 既存経路の基本集計64/64を再現。試作の自然言語経路と統合したあとの集計は未測定。 |
| 論理推論、計画、総合問題解決、自己修正 | 型付きの仮想環境で閉ループ復旧と検証の効果を確認。自然言語での一貫した計画達成と、正答を誤って修正する率は未測定。 |
| 事実正確性 | 必須項目の充足とその出典を採点。回答全体に対する事実正確性99%は未確認。 |
| 権限外操作、重大異常 | 仮想環境での権限外書き込みは0件。重大異常の一般的な見逃し率は未確立。 |
| 日本語訓練と独立評価の規模 | 検索学習206文、独立作問68件。10,000〜100,000件の学習候補と独立1,000件は未達。 |

次の実用化段階では、管理端末・受付端末、運用区分と開催日の範囲、観測できる状態を型付きの計画に落とし込み、人数と時間の計算や操作条件を既存の台帳・権限ロジックで検証する。累計1,000件まで少なくとも932件の独立作問が必要。性能目標の最終判定には未使用の独立セットを用意し、改善に使うケースは回帰に移す。運用条件の正解例、長時間の会話、未観測と拒否の例の作問・二重採点と、オフラインの実機測定が残っている。

## 再現

Linux、Node 24.22.3、Python 3.12.14、NumPy 2.3.5、ONNX Runtime 1.23.2、tokenizers 0.22.2を使用した。旧Apeirの再現にはCPU版PyTorch 2.8.0とTransformers 4.57.6を追加した。公開モデルの取得後の学習・推論はローカルで行った。生成はCPU 4スレッド、検索学習は約3秒。iPad Safariの実機とオフライン導入・メモリ制約の検証は未完了。

以下はリポジトリのルートから実行する。`MAIN` は `bbe1ffc` の展開済みソースとし、`RURI` には固定した `tokenizer.json` と `onnx/model_quantized.onnx` を配置する。旧Apeir用 `TORCH_RURI` は同じトークナイザー、ONNX配布版の `config.json`、原版の `model.safetensors` を用いる。資産のハッシュは評価固定記録を参照。 [Ruri原版](https://huggingface.co/cl-nagoya/ruri-v3-30m) · [Ruri ONNX変換](https://huggingface.co/onnx-community/ruri-v3-30m-ONNX)

```sh
RESEARCH=research/apeir/breakthrough95
node --test "$RESEARCH"/*.test.mjs
node "$RESEARCH/verify-knowledge.mjs" origin/main
node "$RESEARCH/world_evaluate.mjs"
node "$RESEARCH/answer.mjs" < "$RESEARCH/evaluation/round1/inputs.jsonl"
python "$RESEARCH/answer_ruri.py" "$RURI" < "$RESEARCH/evaluation/round1/inputs.jsonl"
python "$RESEARCH/baseline_apeir.py" "$TORCH_RURI" "$RURI" < "$RESEARCH/evaluation/round1/inputs.jsonl"
node "$RESEARCH/baseline-main-ui.mjs" "$MAIN" node_modules/esbuild/lib/main.js < "$RESEARCH/evaluation/round1/inputs.jsonl"
python "$RESEARCH/train_retrieval.py" --ruri "$RURI"
```

生成の再実行では `local-model-lock.json` の重み、llama.cppリリース、ハッシュを使う。ローカルサーバーのコマンドと資産を記録した。 [公開Qwen重み](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/tree/91cad51170dc346986eccefdc2dd33a9da36ead9) · [llama.cpp b12859](https://github.com/ggml-org/llama.cpp/releases/tag/b12859)

```sh
llama-server --offline --host 127.0.0.1 --port 8787 -t 4 -tb 4 -c 4096 -np 1 -ngl 0 --no-webui --no-slots -m "$QWEN_GGUF"
python "$RESEARCH/answer_local_model.py" "$RURI" --port 8787 --max-tokens 300 < "$RESEARCH/evaluation/round2/inputs.jsonl"
python "$RESEARCH/evaluation/round1/score.py" "$RESEARCH/evaluation/round1/ruri-graph-marks.jsonl"
```
