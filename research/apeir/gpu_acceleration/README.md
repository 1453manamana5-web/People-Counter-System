# Luxnora Apeir | GPU ACCELERATION

研究の基準は `apeir/infinity-core-evolution` の `da377e6`。研究用の学習、評価、永続化用ファイルはこのディレクトリに置く。

## 無料GPUで開始する

1. GoogleアカウントでColabにログインし、Notebookを開く。メニューの「ランタイム」→「ランタイムのタイプを変更」で無料枠の **T4 GPU** を選び、接続する。GPUの名前、VRAM、空きVRAM、システムメモリは最初のセルで確認できる。 [Colabで開く](https://colab.research.google.com/github/1453manamana5-web/People-Counter-System/blob/apeir/infinity-gpu-acceleration/research/apeir/gpu_acceleration/Apeir_GPU_Training.ipynb)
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
