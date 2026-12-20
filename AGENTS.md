# AGENTS.md

AIエージェントおよび開発者向けのプロジェクト共通規約です。コードを変更する前に、本ファイルと `docs/` 配下を必ず確認してください。

---

## 1. Project Core（地図と絶対制約）

### プロジェクト概要
- **名称**: `m_macro_gemini`
- **種別**: Tampermonkey ユーザースクリプト（ビルドなしの単一 `.user.js`）
- **目的**: Gemini（`https://gemini.google.com/*`）で開いている会話の全履歴を Notion データベースへ保存する（`Sync`）。保存済みの会話には、未保存の発言だけを追記する。あわせて、モデルと思考レベルの切り替えを自動化する（`Neon 高`）。

### ディレクトリ構成
```text
.
├── AGENTS.md           # 本ファイル（プロジェクト地図・実装規約）
├── script.user.js      # ユーザースクリプト本体（単一ファイルで完結）
├── .gitignore          # Git除外設定
├── docs/
│   ├── SPEC.md         # 実装済み機能の仕様書
│   ├── DECISIONS.md    # 設計判断・実装しない機能・改善バックログ
│   └── VERIFY.md       # 変更後の動作確認手順
├── README.md           # 英語版 README
├── README.ja.md        # 日本語版 README
└── README.zh-CN.md     # 簡体字中国語版 README
```

### 詳細ドキュメント
- 機能・UI・設定の仕様: `docs/SPEC.md`
- 設計判断、実装しない機能、既知の不具合候補: `docs/DECISIONS.md`
- 動作確認の手順: `docs/VERIFY.md`

### 絶対禁止事項（Guardrails）
1. **秘密情報を直書きしない**: Notion のトークン、データベースID、ワークスペース識別子を、コード・ドキュメント・コミット履歴に書かない。設定値は Tampermonkey のストレージ（`GM_setValue` / `GM_getValue`）で扱う。テスト用の実キーや、キーに似た文字列も書かない。
2. **個人パスを書かない**: ユーザー名を含むパスなど、特定のPCに固有の絶対パスをコードやドキュメントに書かない。
3. **`.agents/` を作らない**: 環境に依存するフック設定もリポジトリに入れない。
4. **実装しない機能を勝手に追加しない**: `docs/DECISIONS.md` の Non-Goals を確認する。
5. **ドキュメントを同期する**: 機能、UI、操作方法、設定項目、`@match` / `@grant` / `@connect` を変えたら、完了前に `docs/SPEC.md` と3言語の README を更新する。

---

## 2. Coding & UI Conventions（現行コード基準の実装規約）

現行コードの多数派の書き方を、そのまま基準とする。

### ファイル構成
- `script.user.js` の単一ファイル構成を維持する。300行を超えていても、外部ファイルへの分割やバンドラの導入はしない。
- 全体を1つの即時実行関数（`'use strict'`）で包み、`// ==========================================` の見出しコメントで区切る。
- 現行の並び: 設定定数 → 設定の保存・入力 → 保存済みの会話の記録 → UI・通知 → DOM から Markdown への変換 → Notion ブロック構築 → 通信 → 全体同期 → モデルと思考レベルの切り替え → 初期化

### 命名規則
- **関数・変数**: `camelCase`（例: `syncEntireChat`, `domToMarkdown`）
- **定数**: `UPPER_SNAKE_CASE`（例: `API_BASE`, `BLOCKS_PER_TOGGLE`）
- **DOM の ID**: `gemini-` で始まる `kebab-case`（例: `gemini-notion-sync-btn`）
  - 外れ値: 変換用の隠し要素だけは `notion-sync-sandbox`。`domToMarkdown` がこのIDを参照しているため、変える時は両方を直す。
- **関数の書き方**: 主要な処理は `function name() {}` / `async function name() {}`。関数内の小さな補助処理はアロー関数。

### 状態管理
- 実行中の状態は、即時実行関数内の `let` 変数だけで持つ（`isSyncing`, `isSwitchingModel`, `totalSyncTurns`, `currentSyncTurns`, `currentNotionPageUrl`）。
- 設定（Notion APIキー、データベースID）は Tampermonkey のストレージだけに保存する。項目名は定数 `STORAGE_NOTION_TOKEN` / `STORAGE_NOTION_DATABASE` を使う。Gemini 側の `localStorage` には保存しない。
- 会話ごとの保存記録（保存先ページと保存済みの発言）も Tampermonkey のストレージに保存する。項目名は `STORAGE_SAVED_CHAT_PREFIX` に会話IDを付けたもの。会話の本文は記録に含めない。

### UI
- 要素は `document.createElement` で作り、スタイルは `element.style.cssText` に書く。SVG は `createElementNS` で作る。現行コードは `innerHTML` を使っていない。
- ボタンは画面右下に固定し、角丸 `8px`、文字 `14px` の太字、押下時は `scale(0.95)`。

| 用途 | 色 |
|---|---|
| `Sync` ボタンと進捗表示 | `#fbbc04`（文字は黒） |
| `Neon 高` ボタン、エラー通知 | `#d93025` |
| 通常の通知 | `#1a73e8` |
| `↗` ボタン | `#5f6368` |

- 利用者への通知は、日本語の `showToast(message, isError, duration)` で行う。表示時間は通常3秒で、設定の見直しの案内など、長い通知だけ10秒にする。詳しいエラーは `console.error` / `console.warn` に出すが、トークンや `Authorization` ヘッダは出力しない。
- APIキーの入力には `window.prompt` を使う。ページ内の入力欄は Gemini 側のスクリプトから読めるため、使わない。
- 外れ値: 文字の設定に `innerText` と `textContent` が混在している。新しいコードでは、周囲の書き方に合わせる。

### Gemini の画面の読み取り
- 発言の取得は `getChatTurns`、質問と回答の判別は `getTurnRole` を通す。セレクタは定数 `LEGACY_TURN_SELECTOR` / `NEW_TURN_SELECTOR` にまとめる。
- 新しい画面では、`x9f...` のような自動生成のクラス名を使わず、`data-test-id` などの属性で要素を探す。
- 一方の画面のために変更した時は、もう一方の画面でも動作を確認する。

### 通信
- Notion API の呼び出しは、必ず `fetchNotionAPI` を通す（再試行の処理をまとめているため）。
- 子ブロックの追加は `appendBlocksRecursively` を通す（1回の件数と入れ子の制限に対応しているため）。
- `@connect` は `api.notion.com` だけにする。`@connect *` は使わない。
