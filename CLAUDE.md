# CLAUDE.md

Focara(フォカラ)リポジトリでAIエージェントが従うガイドです。
ブランチ運用・PR・コミットの詳細は [CONTRIBUTING.md](./CONTRIBUTING.md) を参照してください。

## 基本ルール

- `master` / `develop` に直接コミットしない。`develop` から `feature/*` を切り、PRで `develop` に取り込む。
- PR本文には対応issueを独立した行で `Closes #<issue番号>` と記載する。

## リポジトリの現状

- DB: SQLAlchemy + Alembic(`backend/focara/db/`)。マイグレーションは `migrations/versions/`、起動時に `upgrade_db()` で最新まで適用する。

## コマンド

- `scripts/start.sh` / `scripts/stop.sh`: backend と frontend をまとめて起動・停止(`LAN_IP` / `TAILSCALE_IP` のどちらか一方で frontend の bind 先を指定。未指定は `127.0.0.1`、両方指定はエラー。`0.0.0.0` は使わない)

- `scripts/backend_start.sh` / `backend_stop.sh` / `frontend_start.sh` / `frontend_stop.sh`: 片方だけ起動・停止(いずれもバックグラウンド起動で即終了。PID・ログは `start.sh` / `stop.sh` と共通なので混在しても停止できる。個別停止は未起動だと失敗終了、`stop.sh` は常に成功)。`start.sh` / `stop.sh` はこれらを順に呼ぶ薄いラッパー

- `ps` 上のプロセス名: `BACKEND_PROCESS_NAME` / `FRONTEND_PROCESS_NAME`(未指定は `focara-backend` / `focara-frontend`、空文字は変更しない。`dev-instance.sh` は末尾に `-dev`)。frontend は `frontend/scripts/set_process_title.cjs` を事前読み込みする。名前は見分け用で、停止は PID で行う。

- `scripts/service.sh install|uninstall|start|stop|restart|status`: launchd の LaunchAgent による常時起動(運用用。詳細は `docs/service.md`)。登録は利用者のログイン項目を変更するため、人間の了承なしに実行しない。`start.sh` とは併用不可。配布版には standalone 起動用の `dist/scripts/service.sh` が含まれる。

- `scripts/dev-instance.sh start|stop|status`: 動作確認用インスタンス(運用と分離。ポートは18000番台から自動採番、設定・DB・ログ・PID記録は `.dev-run/`)。画面・APIの動作確認はこれで行う。`pkill` / `killall` / ポート検索による kill はしない(運用や他worktreeのインスタンスを巻き込むため)。
- `dist/`: 配布用ファイル(`SETUP.md` / `.env.example` / `config/config.yaml.example` / `scripts/start.sh` / `scripts/migrate.sh`)。リリースは `.github/workflows/release.yml`(`v*.*.*` タグ)、準備は `/release-prepare`、対応表は CONTRIBUTING.md の「リリース」。

backend(`backend/` で実行。uv + Python 3.11+):

- `uv sync`: 依存関係のインストール
- `uv run python -m focara.main`: 起動(`127.0.0.1`、ポートは `config/config.yaml` の `backend.port`、既定 8800)
- `uv run python -m focara.mcp`: MCP サーバー(stdio。接続先は `mcp.backend_url`、クライアント設定例は `docs/mcp.md`)
- `uv run ruff check . && uv run ruff format --check .`: lint
- `uv run pytest`: テスト

frontend(`frontend/` で実行。npm):

- `npm install`: 依存関係のインストール
- `npm run dev`: 開発サーバ(既定ポート 3800、`FRONTEND_PORT` で変更。`/api/*` は Route Handler が実行時に `BACKEND_URL`(既定 `http://127.0.0.1:8800`)へ中継。別端末からアクセスする場合は `FRONTEND_ALLOWED_DEV_ORIGINS` にホスト名をカンマ区切りで指定)
- `npm run lint`: ESLint
- `npm run format:check`: Prettier チェック(`npm run format` で整形)
- `npm run typecheck`: 型チェック(tsc)
- `npm run build`: ビルド(`package.json` で `NODE_ENV=production` に固定。シェルが `NODE_ENV=development` でも成功する)
- `npm test`: テスト

## 画面デザインの実装ルール

画面デザインは Claude の Artifacts(https://claude.ai/artifacts)にあるファイルを正とする(以前の Claude Design からは移管済み)。画面を実装する際は、必ず Artifacts 上のデザインのソースを参照し、それに合わせて実装する(スクリーンショットや推測で実装しない)。

- デザインURL: https://claude.ai/artifact/KBdkTZzjLzEb5tX6sNt94p(「Focara実行画面デザイン」。一覧は https://claude.ai/artifacts)
- 取得手順: ブラウザ操作は不要。`Artifact` ツールで取得する。
  1. `action: "list"`、`scope: "files"` でこのURLのファイル一覧を取る。
  2. 実装対象の画面を `action: "read"`、`path: "project/<ファイル名>"`(例: `project/Focara 実行画面.dc.html`)で読む。ファイルはローカルにも保存される。
  - 前提: Claude Code が claude.ai アカウントで `/login` 済みであること。
  - `artifact-type/` と `SKILL.md` は Artifact の仕組み側のファイルでデザインではない。読まない。
- デザインを修正する場合は、Claude のチャットから指示して行う(ファイルを直接編集しない)。
- 主なファイル(`project/` 配下。`.dc.html` がデザイン本体、`support.js` は共通スクリプト):
  - `Focara 実行画面.dc.html`: 実行画面(モバイル)。通常 / 1日の予定を終えた / 空 / 読み込み中 / エラー
  - `Focara タスク詳細・クイック追加.dc.html`、`TaskDetail.dc.html`、`QuickAdd.dc.html`: タスク詳細とinboxクイック追加
  - `Focara 整理画面.dc.html`: 整理画面(デスクトップ中心)
  - `HabitSheet.dc.html`: 習慣の作成・編集シート
  - `Focara アイコン案.dc.html`: アプリアイコン案
  - 読書(#247。依頼文は `docs/design-prompt-ui-reading.md`。マスターへの統合前のため `project/feature/` 配下):
    - `feature/issue-248-reading.dc.html`: 読書画面(本の一覧、進捗、章のタスクとメモ、要約)
    - `feature/issue-248-book-sheet.dc.html`: 本の登録・確認シート(手入力 / 目次の写真 / ネット検索)
    - `feature/issue-248-task-detail.dc.html`: 読書の子タスク詳細(本への導線)
    - `feature/issue-248-run.dc.html`: 実行画面のメモ入力欄とページ範囲
    - `feature/issue-258-organize.dc.html`: 整理画面(3枠割り当て・カレンダー)の読書バッジ
- 仕様(`docs/requirements.md`、`docs/design-prompt-ui.md`)とデザインに齟齬がある場合は、勝手にどちらかに寄せず、issueで確認する。
- デザイン内の配色トークン(`--bg` `--surface` `--ink` `--accent` 等)、書体(Zen Kaku Gothic New / IBM Plex Mono)、ライト・ダークの切替(`data-theme`)を踏襲する。
- 横スワイプで後回し・タップで詳細・FABでクイック追加といった操作と、各状態(空 / 読み込み中 / エラー)の表示を実装から落とさない。
