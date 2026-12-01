# Luxnora Apeir — CORE EVOLUTION

2026年12月1日。基準は `apeir/infinity-autonomous-evolution` の `e58261e`。現行Luxnoraの比較対象は `main` の `bbe1ffc`。すべての操作評価は合成台帳・仮想端末で行う。

## 研究した構成

| 構成 | 学習したもの | 実行と計算 |
| --- | --- | --- |
| 独自Transformer | 文字埋め込み、エンコーダー2層、デコーダー2層を同時に更新。発話と会話から手順全体を自己回帰生成 | 型検証後に旧World・台帳を呼ぶ |
| Ruriを使う生成器 | 凍結した日本語事前学習済みエンコーダーの節表現と文字情報を入力し、会話の注意層と自己回帰デコーダーを学習 | 生成器単独と、従来経路を優先し範囲を確認できた読み取りを追加する候補を比較 |
| Qwen2.5-0.5B | 固定した公開モデルの最後の8層の注意のQ・V行列にランク12のLoRAを追加し、専門計画の生成を教師あり追加学習 | 同じ指示、出力長、型検証、実行器で追加学習前後を比較 |

生成計画は目的・端末・日・運用区分・許可意図・比較日・処理種別・条件と、その条件を確認する別の範囲または依存先を表す。最大4手順。モデルが提案した処理に対し、独立した承認と、現在の発話にある明示要求、対象・状態・版の一致を検証する。復旧は模擬台帳または端末の観測で検証する。仕様の出典検索と数値の計算は旧実装に委ね、各モデルで同じ方法を使う。自由文の回答生成、幅広い因果推論は今回の学習範囲外。 [計画の型と検証](program.py) · [採点条件](protocol.md)

## データ

教師付き候補は15,199件。13,416件の合成計画と970件の合成計算を含み、既存の訓練専用コーパスおよび出典付きの問いを再利用した。計画表現の異なる出力は8,640種類、履歴付きは5,243件。同じ語彙と雛形で範囲だけを変えた事例を含む。開発606件は別の表現群と過去の開発分割を使い、モデルの学習中に抽出した発話で全計画の生成一致を測った。母集団への汎化は別担当の封印評価で測る。コーパスの入力、各分割、ラベル、出典の種類、ハッシュを保存した。 [コーパス構築](corpus.py)

## 資源と再開

CPU 2枠で実施した。GPU環境の比較、上流モデルのライセンス・取得バージョン、iPad向けの検証条件は別記する。 [計算環境](COMPUTE.md) · [上流ファイルのSHA-256](artifacts/qwen-upstream.json)

以下は使い捨ての作業ツリーで実行する。 `RURI` は `tokenizer.json` と `onnx/model_quantized.onnx` を含む既存資産の場所。 `QWEN` は固定済みのQwen上流重みの場所。作業ディレクトリに対応する `resume.pt`、`weights.pt`、`study.json` をコピーし、同じシード・バッチ・コードを使って `--epochs` または `--steps` を増やす。Ruriの学習キャッシュは再計算できる。GPUで再開する際はデバイスに応じて学習を検証し直す。

```sh
cd research/apeir/core_evolution
export PYTHONDONTWRITEBYTECODE=1
python -m unittest discover -v
python transformer.py /tmp/apeir-core-transformer --epochs 5 --threads 1
python semantic_core.py "$RURI" /tmp/apeir-core-semantic --epochs 6 --threads 1
python adapt_qwen.py "$QWEN" /tmp/apeir-core-qwen --steps 120 --seconds 540 --threads 1
```

iPad Safariでの実機・オフライン性能と、Astra 6.2との同条件比較は未評価。
