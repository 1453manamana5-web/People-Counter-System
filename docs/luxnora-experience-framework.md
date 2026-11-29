# Luxnora Experience Framework Ver.1.0

管理アプリに統合する視覚表現の開発者向け仕様。取得した `main` の基準は `ebb658b`。その上に前回の Design & Motion System のローカル差分を引き継いだ。

## 既存実装との接続

- 管理アプリは React/Vite。画面遷移・対象の座標計算と権限に応じた操作は `CounterManagerApp` が担当する。通知は既存の Firestore スナップショットに記録された端末状態を使う。
- Luxnoraの日本語ルール解析、必要時に使用する既存のセマンティックワーカー、集計回答、予測、見守り処理を維持する。モデル資産の取得・キャッシュも既存実装に従う。
- 管理アプリが使っていた `motion.svg#idle` と、履歴にある端末・管理画面用の別素材を確認した。LVEプロファイルから現行の管理用SVGを参照する。
- GitHub Actionsのビルドとテスト、`main` 向けのPages公開ワークフローを維持する。模擬プレビューはVite開発サーバーにのみ置き、本番のビルドエントリには含めない。

## 責務と状態

| 層 | 実装 | 入出力 |
| --- | --- | --- |
| Experience Controller | `experience.ts` | AI状態、モデル準備状況、端末報告、操作対象を受け取る。パネル段階、利用者設定、有効モデル、描画とモーションの状態を渡す |
| LME | `motion.ts`、`visual.css`、既存の対象強調 | Core、Interface、Ambient、Context、Alert、Transitionを個別に制御する |
| LVE | `profiles.ts`、`visual.css` | ブランド、ロゴ参照、Solid Glass／Fluid Glass、ライト・ダーク、反射・奥行きのCSS表現を管理する |
| LRE | `rendering.ts`、`visual.css` | CSSとSVGで描画し、品質、視覚ビューポート、表示状態、動きの軽減設定を扱う |
| 通知 | `visual.ts` | 現在確認できる端末報告を重大度順に並べ、時刻と現在の稼働状態を確認して復旧報告を表示する |

AIの分析状態と重大通知は同時に表示できる。重大通知中は背景発光、移動軌跡、モデル移行演出を抑え、通知とパネル操作を維持する。同じ通知の再取得で、利用者が閉じたパネルを繰り返し開かない。重大通知は「指示したときのみ」でも表示する。パネルの収納で見守りや端末の復旧は中断しない。

パネルはマウントを維持し、同じ要素上でブラウザのCSSトランジションを反転できる。AI完了は実際の回答生成に基づく。描画エラーはパネル近傍のエラー境界で処理し、管理画面を維持する。復帰時は端末報告の経過時間を再評価し、既存のFirestore購読と権限再確認に従う。

## 品質制御

自動品質はStandardから開始する。ぼかし非対応時はLiteへフォールバックする。パネルを操作したとき、処理・通知・対象・モデルが変わったときに、最大3区間（各36フレーム）を計測する。非表示・収納中は計測を止める。自動設定には連続2区間の低下または3区間の改善と、品質変更後8秒の安定期間を適用する。

計測値はrAFのフレーム間隔、25msを超えたフレーム数、入力イベントの時刻からハンドラー到着までの最大遅延。描画CPU時間、端末温度、CPU使用率、入力から画面更新までの遅延は計測対象外。利用者はUltra、Standard、Lite、Staticを選択できる。動きの軽減設定は品質と別に適用し、選択した素材の品質を維持した状態で動きを停止する。

## 模擬プレビュー

リポジトリのルートで起動する。

```sh
npm exec vite -- --config counter-app/vite.config.ts --host 0.0.0.0 --port 3000 --strictPort
```

`http://localhost:3000/People-Counter-System/lxf-preview/` で、パネルの段階、端末報告、AIの処理状態、描画品質を確認できる。Apeirの模擬準備完了を解除するとLuxnoraへ戻る。プレビューはFirebaseやAI推論に接続せず、実際の操作を実行しない。

## 検証と残存課題

- ビルド、Nodeの通常テスト、Firestoreエミュレーター、Chromiumの模擬プレビューを検証した。Chromiumの820×1180模擬ビューポートで、代表区間は平均16.7ms、25ms超のフレームは0/36だった。この値は単一環境の短時間測定。
- Chromiumスモークの再実行は、上記のプレビューを起動した状態で `node scripts/test-lxf-browser.mjs`。必要に応じて `LXF_CHROMIUM` と `LXF_PREVIEW_URL` を設定する。
- Apeirは模擬のプロファイル、利用準備確認、復帰、簡易移行のみ。実モデルの接続と初回Reconstructionは未実装。屈折と多層ガラスはCSSによる近似。
- iPad Safari実機、実機キーボード、長時間のメモリ増加、受付端末との実通信、オフラインからの再起動は未検証。管理アプリのコールドスタートを保証するオフラインシェルは未実装。

## 変更ファイル

- 管理画面の接続と前回の差分、`management-app/src/{CounterManagerApp.tsx,counter-main.tsx,counter-management.css}`
- パネル、分析の既存回帰修正、`management-app/src/luxnora/{LuxnoraPanel.tsx,language.ts}`
- LXFの責務と共通CSS、`management-app/src/luxnora/{experience.ts,motion.ts,profiles.ts,rendering.ts,visual.ts,visual.css}`
- プレビュー、`counter-app/lxf-preview/{index.html,main.tsx}`
- 自動検証、`luxnora-visual.test.mjs`、`scripts/test-lxf-browser.mjs`
- 本文書、`docs/luxnora-experience-framework.md`

## 追加統合と実機確認

- Luxnoraの入力例は「時間帯別入場者数」「時間帯別退場者数」「会場内人数の推移」「累計来場者数をグラフで」「平均滞在時間のグラフ」「混雑のグラフ」「端末の稼働状況をグラフで」「同期状況をグラフで」「報告書を作成」。プレビューで試す場合は模擬記録を使用する。報告書の印刷ボタンからOSの印刷またはPDF保存を選択できる。
- 計測端末は復旧の各段階を端末内履歴に保存する。管理側は既存のFirestore契約で受信した最新の活動とカメラ・認識状態を照合する。過去の全段階を管理側に同期する仕組みは、既存ルールで受信可能な状態が限られるため未実装。
- 管理画面のService Workerはビルド済みの静的シェルだけを保存する。承認情報や記録のキャッシュは追加しない。オフラインで再起動後の権限・イベント情報はオンライン復帰後に確認する。
- Chromiumでは一時プロファイルとCDPパイプを使い、起動、ページ準備、各操作、オフライン再起動を個別の待機条件で検証する。従来の同一プロファイルのロックエラーと、`--dump-dom` で結果を取得できなかった実行を回避する。総タイムアウト時は現在の段階を出力する。
- オフライン試験はビルド後にViteのpreviewを起動し、`LXF_OFFLINE_URL=http://localhost:3002/People-Counter-System/counter-management/ node scripts/test-lxf-browser.mjs` で再実行できる。
- iPad実機では、承認済みの試験端末で横・縦に回転し、パネル全段階と安全領域を確認する。入力をタップしてソフトウェアキーボードを出し、送信・閉じる操作が見えることを確認する。次にライト・ダーク、動きを減らす設定、描画品質を順に切り替える。15分以上グラフと端末状態を交互に開き、Safari Web Inspectorでフレームとメモリを確認する。
- 実機の通信試験は試験用イベントで入口・出口を承認し、入退場を各1回記録する。端末を機内モードにして各1回追加し、管理画面の未同期表示を確認する。再接続後に各記録が1回ずつ反映されることと、端末状態およびLuxnoraの通知が更新されることを確認する。実イベントや本番記録を使わない。
