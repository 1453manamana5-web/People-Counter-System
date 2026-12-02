# Luxnora Apeir | GPU ACCELERATION

研究の基準は `apeir/infinity-core-evolution` の `da377e6`。研究用の学習、評価、永続化用ファイルはこのディレクトリに置く。

## 無料GPUで開始する

1. GoogleアカウントでColabにログインし、Notebookを開く。メニューの「ランタイム」→「ランタイムのタイプを変更」で無料枠の **T4 GPU** を選び、接続する。GPUの名前、VRAM、空きVRAM、システムメモリは最初のセルで確認できる。 [Colabで開く](https://colab.research.google.com/github/1453manamana5-web/People-Counter-System/blob/cfdbaef3697a7042a1261dc5103ac38d00b6086e/research/apeir/gpu_acceleration/Apeir_GPU_Training.ipynb)
2. 「すべてのセルを実行」を選び、保存先にGoogle Driveを使う場合はColabの認証画面で接続を許可する。既定はQwen2.5-1.5B-Instruct、300更新、25更新ごとに保存。Google Driveの使用を希望しない場合は、セッション内に保存し、セッションが切れる前にZIPをダウンロードする。
3. 切断後は同じ保存先を設定し、学習セルの `RESUME` を有効にする。最新の完全なチェックポイントを自動で選ぶ。700更新まで続ける場合は、同じモデル・データ・保存先で `STEPS` を700にする。学習率は固定ウォームアップ後に一定となるため、更新数の延長でスケジュールが変わらない。
4. 成果物のセルで評価用アダプターか、再開状態を含むZIPを選んで取得する。完全な再開にはアダプター、最適化器、スケジューラー、乱数状態と実行マニフェストを保持する。結果取り出し時は新たな学習を開始せずに保存先をマウントできる。

| 環境 | 確認した利用条件 |
| --- | --- |
| Colab Free | T4は16 GBのVRAM。システムRAMは標準プロファイル。GPU機種、割当、アイドル制限は動的で、連続利用は最長12時間。Googleアカウントで割当を確認する。 |
| Kaggle Notebooks | 通常はT4×2、各16 GB。公式仕様のシステムRAMは29 GB、1セッション最長12時間。ログイン後に必要な本人確認と残りGPU枠を確認し、Notebook設定でGPUを選ぶ。トレーナーは1枚を使用する。 |
| Codex Cloud | cgroupの割当はCPU 4枠、メモリ16 GiB。CUDA GPUなし。外部サービスに接続済みの認証セッションや割当は確認できなかった。 |

無料GPUの空きと残り枠は利用者のセッションで確認する。Kaggleを使う場合は下記の5ファイルZIPを作業領域に取得し、Pythonトレーナーに `/kaggle/working` 配下の保存先を指定する。必要に応じて本人がInternet設定を有効化し、切断前に保存バージョンかダウンロードで成果を退避する。 [Colab公式FAQ](https://research.google.com/colaboratory/faq.html#resource-limits) · [Kaggle公式仕様](https://www.kaggle.com/docs/notebooks#technical-specifications) · [Kaggle GPU更新](https://www.kaggle.com/product-announcements/735239) · [T4仕様](https://www.nvidia.com/en-us/data-center/tesla-t4/)

## データとモデル

外部へ渡す `training-bundle.zip` は `train_qlora.py`、依存ライブラリ設定、訓練13,310件、開発527件、マニフェストの5ファイル。選定用データと最終評価を分けた。Notebookが固定したSHA-256を照合し、不一致時は停止する。外部環境でリポジトリ全体を取得する工程はない。公開モデル、合成・手書き研究データのみを扱う。 [学習用ZIP](training-bundle.zip)

旧15,199件の訓練候補を見直し、テンプレート上限で1,441件、意味構造の出典別上限で506件を除外した。開発候補のうち、過去の評価・開発資料と完全一致した102件も除いた。訓練に58件、開発用に別の23件の手書き例を加えた。訓練は構造428種、テンプレート署名5,554種、出力プログラム8,566種。過去32区分と完全一致を照合した。生成型データの構造182種が訓練・開発に共通し、意味的な重複率は未測定。 [データ構築](prepare_data.py)

既定の研究候補はQwen2.5-1.5B-Instruct。以前の0.5Bも固定リビジョンで選択できる。NF4の凍結基盤に対して、注意とMLPにランク16のQLoRAを学習する。入力の文章は損失からマスクし、既存の型付き計画を出力として学習する。計画の権限判定・数値計算・台帳操作は既存の隔離実行器が担当する。GPU学習の完了後、固定した同一入力で基盤とアダプターを比較する。 [1.5Bモデルカード](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct/tree/989aa7980e4cf806f80c7fef2b1adb7bc71aa306) · [0.5Bモデルカード](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/tree/7ae557604adf67be50417f59c2c2f167def9a775)

## 実施結果

CPU推論をその後3回改修し、条件、会話、出典、計算を評価し直した。 [CPU推論改修の結果](../cpu_completion/README.md)

後続のCPUのみの実験では、60エポックまで追加学習し、回帰30問で7/30から9/30、基本集計で48/64から64/64へ改善した。 [CPU追加学習の記録](CPU_EXTENSION.md)

**95%に未達。** 認証済みの外部GPU割当が得られず、Qwen2.5のGPU学習と精度は未測定。代替として、凍結Ruriと文字特徴から計画の目的・対象・条件などを個別に予測する小型モデルをCPUで学習した。旧コーパスと監査済みコーパスで各14エポック実施し、開発集合で選んだ重みとint8版を固定してから別担当の新規30問を開封した。開発と訓練に対する完全一致の漏洩は会話0/30、個別発話0/36。 [候補固定](artifacts/cpu/fresh-selection.json) · [採点規定](evaluation/fresh-cpu/rubric.md)

| 構成 | 独立30問 | 公開回帰46問 | 基本集計64試行 |
| --- | ---: | ---: | ---: |
| CPUヘッドの初期状態 | 4/30 | 5/46 | 0/64 |
| 旧データで学習したCPUヘッド | 4/30 | 11/46 | 48/64 |
| 監査済みデータで学習したCPUヘッド | **7/30** | **12/46** | 48/64 |
| 監査済みCPUヘッドをint8で保存 | 7/30 | 11/46 | 48/64 |
| 旧Apeirの切替構成 | **17/30** | **18/46** | 64/64 |
| 旧ApeirとCPUヘッドの検証付き併用 | 17/30 | 18/46 | 64/64 |

監査済みCPUヘッドの独立完全達成は23.3%（95% Wilson区間11.8–40.9%）、回答可能分は5/22。旧Apeirは56.7%（39.2–72.6%）、回答可能分は13/22。併用版は独立30問で旧経路29件、明示的な拒否1件で、学習した追加計画の採用は0件だった。現行Luxnora Swiftは同じ64試行の回答本文に期待された値と単位を含んだ。 [独立30問の計測](artifacts/cpu/audited/fresh30.json) · [公開回帰](artifacts/cpu/audited/regression-b.json) · [現行Swiftの集計](artifacts/cpu/current-swift-basic.json)

監査済み候補の独立成績は仕様・計算の区分で4/8、仮想実行で3/22。複合指示と観測条件が特に弱かった。各比較で権限外操作は0件。既存の権限・隔離実行の契約テスト7件が通過した。今回の評価で測れた範囲は、固定の出典と合成世界での正誤・実行確認。重大異常、自己修正、長時間会話、事実正確性99%の達成は未確認。独立1,000問への拡張も残る。 [分野別・権限結果](artifacts/cpu/audited/fresh30.json)

共通の開発504問で、旧データ＋Ruriは75件、監査済みデータ＋Ruriは109件、文字特徴だけの候補は43件の計画が完全一致した。新規手書き開発23問では9件、12件、1件。訓練コーパスと候補選定用区分が変わったため、手書き58件だけの効果は分離していない。凍結エンコーダーの特徴計算は約72秒、CPU 2スレッドでの各学習は約32〜41秒。監査済みヘッドは14エポックの状態から15エポックへ再開できた。 [開発比較](artifacts/cpu/cross-development.json) · [再開確認](artifacts/cpu/resume-verification.json)

### 軽量化

ヘッドの保存サイズは617,153バイトから170,571バイトへ72.4%減少した。int8を読み込み時にfloat32へ戻す評価で、独立30問の計画は30/30一致し、公開回帰46問では45/46一致した。Ruriとトークナイザーの43,773,448バイトは同じ。GPU研究モデルの蒸留、ブラウザー用の実装、学校のiPad Safariでのオフライン実機検証を経て実用モデルを判定する。 [量子化前後の成績](artifacts/cpu/audited/fresh30.json)

## ツールの再現

```sh
RESEARCH=research/apeir/gpu_acceleration
python "$RESEARCH/prepare_data.py" --output-dir /tmp/apeir-gpu-data
python "$RESEARCH/package_training.py" /tmp/apeir-gpu-data /tmp/apeir-training.zip
python "$RESEARCH/train_qlora.py" --data-dir /tmp/apeir-gpu-data --validate-only
python -m unittest discover -s "$RESEARCH" -p 'test_*.py' -v
```

CUDA環境で端末から学習する場合は、既存のCUDA対応PyTorchを使い、ZIPに含まれる依存ライブラリを入れる。出力先はランタイム切断後も使えるディレクトリを指定する。

```sh
python -m pip install -r "$TRAINING/requirements-gpu.txt"
python "$TRAINING/train_qlora.py" --data-dir "$TRAINING" --output-dir "$CHECKPOINTS" \
  --model qwen25-1.5b --steps 300 --save-steps 25 --seed 95
```

### CPU比較の再現

`RURI` は固定済みの `tokenizer.json` と `onnx/model_quantized.onnx` を含む。独立30問は今回のCPU候補の選定後に開封した。今後ここから改善の判断を行う場合は回帰用とし、本評価用データは別に封印する。

```sh
python "$RESEARCH/factorized_core.py" encode-corpus "$RURI" /tmp/apeir-gpu-embeddings.pt
python "$RESEARCH/factorized_core.py" fit "$RURI" /tmp/apeir-gpu-embeddings.pt /tmp/apeir-cpu-fit \
  --epochs 14 --audited-data /tmp/apeir-gpu-data
python "$RESEARCH/factorized_core.py" evaluate "$RURI" "$RESEARCH/evaluation/fresh-cpu/holdout.json" \
  /tmp/apeir-fresh-results.json "$RESEARCH"/artifacts/cpu/audited/{initial,best,int8}.pt
```

### GPU学習後の独立評価

成果物をローカルの研究環境へ取り込む。`QWEN` は学習と同じ上流モデルのローカルスナップショット。`RESULT_ZIP` はNotebookから取得した成果物、`SHA256` は独立作問担当が事前に封印した評価ファイルのハッシュ。評価器は入力、ベース重み、アダプター、設定を固定した後にのみ問題を開く。最終評価を外部の学習用ZIPに含めない。アダプターなし・ありを同じプロンプト、精度、デコード、隔離実行器で比較し、正常台帳64試行を追加する。

```bash
EVAL=(--lock "$LOCK" --data-dir "$TRAINING" --base "$QWEN" --adapter "$RESULT_ZIP" \
  --ruri-assets "$RURI" --compare-legacy)
python "$RESEARCH/evaluate_qlora.py" lock "${EVAL[@]}" --seal "$SHA256"
python "$RESEARCH/evaluate_qlora.py" run "${EVAL[@]}" --holdout "$HOLDOUT" --output "$RESULTS"
```

学習保存と再開は、小型のQwen2とPEFTによるCPUスモークで1更新目から2更新目まで確認した。同じ形式のZIPからアダプターを照合し、2件の架空課題と64基本試行を評価器に通した。ハッシュ不一致の問題ファイルと、固定後に変更した設定は拒否された。GPUのNF4実行、実際のGoogle Driveへの保存、学校のiPad上の動作は未確認。 [アダプター評価器](evaluate_qlora.py)
