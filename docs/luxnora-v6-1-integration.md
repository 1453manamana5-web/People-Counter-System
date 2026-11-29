# Luxnora Ver.6.1 統合候補

最新main `04a29e7` を起点に内部知能 `e3740ed` を統合した。受付コード、Firestore規則、Apeirはmainのまま。管理パネルのモーション素材、端末の警告・復旧報告、グラフと報告書のプレビューを保持し、入力欄をCoreとタスクキューへ接続した。プレビューには同じ処理で検証した開催区分と台帳を使用する。独自時間指定の予測は既存の検証済みテキスト・分析画面へ送る。最初の予定・開催状態の提案は開催日、運用区分、版と承認に紐付く。

支援設定からVer.6.1と処理モードを確認できる。公開用ワークフローのビルド識別にはGitのSHAを使用し、管理バンドルにはViteのコンテンツハッシュを使用する。現時点では開発ブランチのみ。既存のデプロイと認証境界でのキャッシュ移行や、iPad Safariの動作は未検証。

## 評価

独立担当が日本語10件を作成。隔離Coreの入力と実行結果を比較すると、単一4件中3件、複合4件中3件、会話2件中0件。言い換えた未同期照会、閉場の否定を含む照会、直前の対象の訂正、人数指標の訂正が未達。操作・予定変更候補は0件。 [独立結果](../research/luxnora-v61/independent-results.json)

Chromiumで管理アプリが使用するLuxnoraPanel、CSS、同じCoreを起動し、実際の入力欄へ入力した。未同期件数、報告書とグラフのプレビュー、取り消しをオンラインと通信切断後の再読み込みで確認。データと画面遷移先は試験用。認証付きダッシュボードや配備中のService Workerを通した試験ではない。 [ブラウザ試験](../research/luxnora-v61/browser-results.json)

## 生成モデル

Qwen3-0.6Bの公式GGUF Q8_0（639,446,688バイト、Apache-2.0）を、無料のローカルCPUで検討した。実験コードは依頼と確認済みの根拠を入力し、根拠IDの並びをJSONとして受け取る。必須のIDが欠ける、重複する、存在しない場合は元の根拠順に戻す。生成文をそのまま画面に流さず、既存のRuriは意味検索に限定して利用する。CPU試験は3件とも15秒の中断信号の後にタイムアウトとして終了した。呼び出しが返るまで約18.1〜19.8秒で、有効な生成出力は0/3件。全件が確認済みの根拠順に戻った。この結果を受け、回答経路には組み込まなかった。約640 MBのCPU用資産からiPad Safari上の実用性は判断できない。ONNX・WebGPUによる生成モデル実行、専門追加学習、自由文生成の品質比較は未実施。 [CPU計測](../research/luxnora-v61/generation-results.json) · [実験コード](../research/luxnora-v61/generate.mjs) · [公式モデル](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF)

SmolLM3-3BとMLX 4bit版もモデルカードを確認した。両方Apache-2.0。3Bの重みとMLXの実行方式をこのiPad向けブラウザ試験の対象から外した。過去のQwen2.5-0.5BとSmolLM2-135MはVer.5.1の成績を参照し、再試験していない。 [SmolLM3](https://huggingface.co/HuggingFaceTB/SmolLM3-3B) · [MLX版](https://huggingface.co/mlx-community/SmolLM3-3B-4bit)

## 再現

```sh
npm install
npm test
npm run test:rules
npm run build
node research/luxnora-v61/evaluate.mjs
node research/luxnora-v61/browser.mjs /abs/path/to/playwright-core/index.mjs
node research/luxnora-v61/generate.mjs /abs/path/to/Qwen3-0.6B-Q8_0.gguf /abs/path/to/node-llama-cpp/dist/index.js
```
