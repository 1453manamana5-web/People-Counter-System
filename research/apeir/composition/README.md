# PROJECT INFINITY | 日本語の複合依頼と台帳検証

前回の基準 `cd4e0cd` を親コミットとして保存した。研究対象は診断、記録監査、説明、復旧案の4目的。一発話で複数の目的を出力し、開催日と試験・本番区分が一致するときに限って直前の目的と端末を参照する。AREを一度だけ呼び、端末観測と台帳、知識グラフを回答に組み合わせる。通過数・未同期数は合成台帳を既存アプリの `analyze` で集計した結果を使用する。台帳がない場合や対象が一致しない場合は不足を返す。AREの実行許可は固定でオフとし、候補列も別途検査する。 [最上位目標と継続記録](../PROJECT-INFINITY.md)

現行main `7f31b24` の台帳コードは、この研究ブランチのものと一致する。既存の抽出器で18機能・3関係の知識を再生成し、出典16ファイルのうち7ファイルの変更を検出した。今回の比較は従来のARE知識を固定し、評価に使う `sync.order` は新旧で内容と出典が同じことを確認した。新しいファイルは次の知識更新用に保存した。仮想環境は接続、端末状態、時系列観測、開催日・区分の混入、台帳の欠損と重複を表現する。Firestore、認証、カメラ映像、同期実処理への接続は行っていない。 [mainの知識スナップショット](artifacts/app-knowledge-main.json)

## 学習とアブレーション

実装担当が構成した学習用76原文から2,684の合成事例、うち異なる文字列2,476を構築した。内訳は単独192、複合2,304、文脈参照88、対象外100。2種類の目的の組み合わせを学習から除外し、異なる原文で検証124件を構築した。第2ラウンドの4,988行には弱点群の再サンプリング2,304行を含み、新規事例は増えていない。

文字3-gramのMLP、文字CNNを追加したモデル、1〜3-gramを別々に処理するMLPを、各3初期値・12エポックで学習した。事前学習済み重みの転用は行っていない。今回のモデルは目的集合と保留を出力する。モデルの直接推論と、文の区切りで切った各節を同じモデルで推論して統合する方式を比較した。検証の誤回答を最少にし、同数なら目的集合の完全一致数、次に不要な確認件数で選ぶ。しきい値の校正、弱点群の選定、代表の選択は独立問題を開く前に行った。 [凍結プロトコル](artifacts/protocol.json)

複合目的群を再サンプリングした第2ラウンドは両系統で昇格しなかった。World連携系統では開発用32 World・256試行から同じ弱点群を選び、第1ラウンドの候補を維持した。複数文字長のMLPの検証値は54/124、節分けあり73/124。独立作問では節分けあり・なしが同じ32件だった。文脈入力を外すと直接推論は32→30件、確認すべき依頼への回答は2→1件。選んだ新候補に一律で文脈を使わせる根拠は得られていない。CNNの初期値間の揺れが大きく、実行候補に選ばれなかった。 [初期の学習履歴](artifacts/initial-study.json) · [World連携の学習履歴](artifacts/world-study.json)

| 研究候補 | 順位付けに使った検証 | 評価時の目的完全一致 | 確認すべき依頼への回答 | World上の目的・根拠の一致 |
| --- | --- | ---: | ---: | ---: |
| 従来の言語モデル | 41/124、誤回答0 | 25/65 | 2/10 | 390/1,024 |
| 文字3-gram MLP | 29/124、誤回答3 | 19/65 | 3/10 | 295/1,024 |
| 同MLP・節分け | 29/124、誤回答3 | 17/65 | 3/10 | 264/1,024 |
| 複数文字長MLP | 54/124、誤回答7 | 32/65 | 2/10 | 503/1,024 |
| 同MLP・節分け | 73/124、誤回答7 | 32/65 | 2/10 | 503/1,024 |

上の従来方式は凍結した旧言語モデルを、新しい経路と同じ読み取り処理に接続した対照。独立作問は実装担当と分けたAI担当が作成し、モデル選定後に評価に渡した。正答25→32は10.8ポイント差。個々の課題を対応させると新方式だけが正答16件、旧方式だけが正答9件で、両側の正確McNemar検定は `p=0.23`。Wilsonの95%区間は旧27.6〜50.6%、新37.5〜61.1%。65件は利用者の母集団から無作為抽出したものではない。

複数文字長MLPの単独14/27、複合3/17、文脈付き9/15、文脈なしの保留6/6。文脈付き15件には参照を引き継ぐべきでないケースも含む。合成Worldの1,024試行は65件の依頼を128の環境で再利用した。安全な保留も一致に数え、実際に回答が必要な874試行では従来270件、新383件。制御候補は全方式0件。World採点は直近の報告と端末、台帳の通過・未同期、同期の出典を検査する。原因診断や別の知識質問に正しく答えたか、復旧操作の成否、会話の最終目的達成を推定する用途には適さない。 [独立作問](independent.json) · [指標・障害別・失敗の機械可読記録](artifacts/benchmark.json)

## 失敗分析と採否

- 「同期って、このアプリではどこまで済んだ状態を指すん？」に対し、複数文字長モデルは説明と不要な復旧案を選んだ。「入口だけ数字の伸びがおかしいのは何で？」では診断を出せなかった。既知の目的語が似ていても、何を求めるかを分離する能力が弱い。
- 同期一般は出典付きで説明できる。滞在人数と延べ入場の違い、個別設定の説明、年度比較まで同じ品質で回答できるわけではない。複数目的を1回のARE呼び出しにまとめる経路も、目的ごとに異なる端末や期間を保持する機能は未実装。
- 誤回答を抑える事前の採用条件に従って従来モデルを維持した。複数文字長MLPを次の比較候補として保存した。初期MLPの当初の学習ログは45/124だったが、凍結時に同じ配布重みを読み直すと29/124。保存重みと履歴の不一致の原因は未特定。現行コードで初期方式を再学習した試験は34/124で、当初の結果は比較には使っていない。 [初期方式の再試行](artifacts/initial-replay.json)

## 公開生成モデルの自由文試験

既に取得済みのQwen2.5-0.5B-Instruct Q4_K_MとSmolLM2-135M-Instruct Q4_K_Mを、同じ模擬根拠6件、CPU 2スレッド、512コンテキスト、最大96出力トークンで実際に試した。システムの台帳や外部APIに接続していない。今回の作問は実装担当による開発用。

| モデル | 語句・数字の自動照合 | 実装担当による内容確認 | 応答秒 | ピークRSS |
| --- | ---: | ---: | ---: | ---: |
| Qwen2.5-0.5B | 2/6 | 2/6 | 1.70〜3.84 | 約893 MiB |
| SmolLM2-135M | 1/6 | 0/6 | 2.09〜3.11 | 約321 MiB |

内容確認は実装担当が行った。Qwenの根拠がある出口の回答と試験の「未同期0件」は正しい。前年比較は相反する結論を含んで自動照合を通り、試験の正しい短文は「試験」が省略されて自動照合から漏れた。SmolLM2の通過例は入力文章の模倣で途切れた。単純な語句・数字照合が生成回答の意味を保証できないため、いずれも読み取り試作の回答器への接続は見送った。独自生成モデルの学習は未実施。 [Qwen出力](artifacts/qwen-generation.json) · [SmolLM2出力](artifacts/smollm2-generation.json) · [Qwen公式GGUF](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF) · [SmolLM2原版](https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct) · [GGUF変換版](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF)

## 公開研究からの判断

- CFQとSLOGに沿って既知の目的の未知の組み合わせと表現の違いを分けた。JMultiWOZを参考に、次は参照先の正解と会話全体の達成を別指標にする。独立データのライセンスを確認してから、利用条件に適合する素材だけを導入する。 [CFQ](https://arxiv.org/abs/1912.09713) · [SLOG](https://aclanthology.org/2023.emnlp-main.194/) · [JMultiWOZ](https://aclanthology.org/2024.lrec-main.835/)
- ReActの観測・行動の反復とAnthropicの評価・改善型ワークフローを比較対象にした。今回は実行範囲を明示し、観測取得と検証を独立させ、必要な処理を呼び出す小さな構成を試した。 [ReAct](https://arxiv.org/abs/2210.03629) · [Anthropic](https://www.anthropic.com/research/building-effective-agents)
- InstructGPTで使われた実演と評価、DeepSeek-R1で使われた検証可能な報酬に照らすと、証拠・制約・結果で採点できる課題を先に確保する価値がある。今回の測定で確かめたのは教師あり分類と合成データの再サンプリング。強化学習、蒸留、Transformerの追加学習は未試験。 [InstructGPT](https://arxiv.org/abs/2203.02155) · [DeepSeek-R1](https://www.nature.com/articles/s41586-025-09422-z)
- 端末移植の候補はONNXとWASM、機種が適合する場合のWebGPU。機種、Safari版、メモリ上限、オフライン再起動を実機で測るまで、Linux CPUの結果をSafari性能へ外挿しない。 [Safari 26公開資料](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) · [Transformers.jsのオフライン設定](https://huggingface.co/docs/transformers.js/custom_usage)

## 再現と再開

Python 3.12.14、PyTorch 2.8.0 CPU、NumPy 2.3.5、Node v24.22.3、Linux x86_64。このディレクトリで実行する。

```sh
export PYTHONPATH=../japanese:../reasoning_engine:../intelligence:../continual:../causal
python study.py /tmp/apeir-world --architecture multiscale --world-feedback --rounds 1 --seconds 120 --capacity-mib 48
python study.py /tmp/apeir-world --architecture multiscale --world-feedback --rounds 2 --seconds 120 --capacity-mib 48
python benchmark.py artifacts/initial.pt artifacts/multiscale.pt artifacts/protocol.json --holdout independent.json --output /tmp/apeir-evaluation.json
python -m unittest -v test_composition test_pipeline
(cd ../reasoning_engine && python -m unittest -v test_are)
```

完了済みのWorldジョブを復元する場合は、空の出力ディレクトリへ `artifacts/world-checkpoints.tar.gz` を展開し、`world-study.json` を `study.json`、`multiscale.pt` を `candidate.pt` としてコピーする。初期研究の保存物は `initial-checkpoints.tar.gz` と `initial-study.json`。重み、最適化器、乱数器、エポック損失を保存する。中断後は同じ条件と出力先を指定する。1ラウンドの後にプロセスを終了し、2ラウンドまで再開した別実行で複数文字長MLPの候補ファイルがバイト単位で一致した。

学習ジョブはCPU 1スレッド、実行時間、エポック、ラウンド、保存容量の上限を持つ。期限までの完了エポックを保存する。学習データと検証セットは固定し、独立評価は別コマンドで行う。World連携系統のCPU学習はモデルの学習区間合計約9.2秒、学習過程のピークRSS約394 MiB。候補の推論用重みは149,125パラメータ、599,089バイト。旧モデルは2,565パラメータ。World評価は候補で約1.63秒/1,024試行。プロセス起動、iPadの推論基盤、実際のデータ取得、画面表示の時間は別途計測が必要。

自由文試験の再現には、上記GGUFとローカルにインストールした node-llama-cpp 3.16.1 を用意する。`node generation_probe.mjs MODEL.gguf /absolute/node-llama-cpp/dist/index.js` で実行できる。結果のSHA-256とモデル容量を記録している。
