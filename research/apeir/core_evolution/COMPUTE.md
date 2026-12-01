# 計算環境と上流モデル

2026年12月1日に研究用Cloud環境を確認した。CPUの割当は2枠、cgroupのメモリ上限は8 GiB。PyTorch 2.8.0のCPUビルドはCUDAを検出せず、NVIDIAのデバイスも存在しなかった。本研究で行った学習・評価はローカルのCPU処理。訪問者・認証・本番のデータを学習用に持ち出す工程はない。

| 環境 | 確認した条件 | 今回の扱い |
| --- | --- | --- |
| 選択済みのCodex Cloud | 2 CPU枠、8 GiB、利用可能なGPUなし | 実際の学習と隔離評価 |
| 手元の CUDA 搭載機または承認済み研究機 | 利用者側のGPUとCUDA対応PyTorchが必要 | `--device cuda` を用意。今回の機材では未計測 |
| Google Colab無償枠 | GPUの割当と使用枠は動的。無償利用では機種や連続稼働が保証されない | 承認済みセッションなし。利用する場合はGoogleアカウントでノートブックを開き、ランタイムのハードウェアアクセラレータで空きGPUを選び、学習ディレクトリを永続領域に指定する |
| Kaggle Notebooks | NotebookのSettingsにあるAcceleratorからGPUを選ぶ。アカウントに利用枠が必要 | 承認済みセッションなし。利用する場合はログインし、必要と表示された本人確認を本人が行い、無償GPU枠を確認してから設定する |

外部環境を使う場合は、公開上流重みとこの研究の訓練用コードだけを入れ、隔離された評価ファイルは学習中に読み込まない。CUDA用PyTorchのある環境で `python -c 'import torch; print(torch.cuda.is_available())'` が `True` であることを確認する。ノートブックを終了する前に最良の重みと `resume.pt` を持ち帰る。 [Colab公式FAQ](https://research.google.com/colaboratory/faq.html) · [Kaggle公式Notebook手順](https://www.kaggle.com/docs/notebooks)

上流LLMはApache-2.0の `Qwen/Qwen2.5-0.5B-Instruct`、固定リビジョン `7ae557604adf67be50417f59c2c2f167def9a775`。公式カードは日本語を含む多言語対応を掲げる。研究時は公開safetensorsを取得し、推論と学習にはローカルファイルだけを読む。約943 MiBの上流重みはGitに格納せず、専用アダプターと再開状態を保存する。LoRAは凍結した重みの一部に低ランク行列を足す方式。今回はCPUの計算量を測るためbf16のまま用い、QLoRAやGPU向けの高速化は未計測。 [固定モデルカード](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/tree/7ae557604adf67be50417f59c2c2f167def9a775) · [LoRA論文](https://arxiv.org/abs/2106.09685)

```sh
qwen_revision=7ae557604adf67be50417f59c2c2f167def9a775
qwen_url="https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/resolve/$qwen_revision"
mkdir -p "$QWEN"
for file in config.json tokenizer.json tokenizer_config.json generation_config.json model.safetensors LICENSE; do
  curl -fL "$qwen_url/$file" -o "$QWEN/$file" || exit
done
```

iPad Safariでの実用判定には、量子化したエンコーダ・生成器、端末内ファイルの配布、WebAssemblyまたは対応するWebGPUでの推論、オフライン再起動を実機で検証する必要がある。今回のQwen bf16とCPU PyTorchは研究用。小型生成器の性能が改善した段階で、量子化の前後を同じ独立セットで測る。 [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/)
