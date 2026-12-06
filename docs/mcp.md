# MCP サーバー

AI(Claude Desktop / Claude Code / Codex など MCP クライアント)から focara のタスクを操作するための MCP サーバーです(`docs/requirements.md` 2.6)。

## 構成

- focara の REST API(`/api/*`)を呼ぶ薄いプロセスです。DB には直接アクセスせず、ビジネスルールは API 側に一本化します。
- トランスポートは **stdio** です。MCP クライアントがローカルPC上でサブプロセスとして起動します。
- 実装は `backend/focara/mcp/`(MCP Python SDK 2.x の `MCPServer`。1.x の `FastMCP` に相当)。
  - `api_client.py`: focara API を呼ぶ HTTP クライアント(`httpx`)。API のエラー(4xx/5xx)・接続失敗・タイムアウトは `FocaraApiError`(MCP の `ToolError`)にし、AI が読んで直せるメッセージ(HTTP ステータス・メソッド・パス、検証エラーの項目ごとの内容、対処方法)で返します。
  - `server.py`: ツールを登録したサーバーを組み立てます。
  - `tools/`: ツール。用途ごとにモジュールを分け、各モジュールの `register(server, api)` を `tools/__init__.py` の `TOOL_MODULES` に追加します。入力は型注釈、出力は pydantic モデルの戻り値型で宣言し、MCP の入出力スキーマにします。
- Googleカレンダーなど外部データの読み取りは AI 側のコネクタで行います。focara にはカレンダー同期や OAuth を作りません。
- 認証は設けません(focara は `127.0.0.1` bind のローカル運用のため)。リモートの MCP クライアント(HTTP トランスポート)対応は、必要になった時点で別途検討します。

## ツール

| ツール | 内容 |
| --- | --- |
| `ping` | 接続先の focara API への疎通と、API・MCP サーバーのバージョンを返す(動作確認用) |

| `create_task` | タスクを1件登録する。`source="ai"`・ステータス `inbox` で登録し、人が整理画面で仕分ける |
| `create_tasks` | タスクを最大50件まとめて登録する。1件ずつ成否を返し、一部失敗しても残りは登録する |
| `list_projects` | プロジェクトの ID・名前を返す(登録時の `project_id` 用) |

その他のタスク操作のツールは順次追加します。

### タスク登録(`create_task` / `create_tasks`)

- AI が登録したタスクは `tasks.source = 'ai'`、`ai_reviewed_at = NULL`(未確認)で記録されます。人が確認・取り消す画面は別途追加します。削除・取り消しのツールは作りません。
- 入力のタイムゾーンは AI に任せず、日付は `YYYY-MM-DD`、日時は ISO 8601(オフセット付き。例: `2026-12-05T10:00:00+09:00`)で受けます。オフセットなしの日時はエラーです。
- 予定時刻(`fixed_at`)をつけたタスクの枠(朝・午後・夜)は開始時刻から自動で決まります。
- カレンダーなど外部データ由来のタスクは、重複登録を後から検出できるよう `memo` の末尾に出典(例: `出典: Googleカレンダー <イベント名> 2026-12-05 10:00`)を書くようツールの説明で案内しています。重複の検出は検索ツールで AI 側が行います。
- `create_tasks` は1件ごとに検証・登録し、`results` に成否と失敗理由を返します。失敗した件だけを直して再実行してください。

## 起動と接続先

```sh
cd backend
uv run python -m focara.mcp
```

通常は手で起動せず、MCP クライアントの設定に書いてクライアントから起動させます。起動前に focara の backend(`scripts/start.sh` 等)を起動しておいてください。backend が止まっていても MCP サーバーは起動し、ツール呼び出しが「接続できません」のエラーになります。

- 設定ファイルは backend と同じものを読みます(`FOCARA_CONFIG` > `../config/config.yaml`。相対パスは作業ディレクトリ基準)。MCP クライアントは任意の作業ディレクトリで起動するため、`uv run --directory <backend の絶対パス>` で `backend/` を作業ディレクトリにしてください。
- 接続先は `mcp.backend_url` です。未指定なら `http://127.0.0.1:<backend.port>`(既定 `http://127.0.0.1:8800`)なので、同じ `config.yaml` を読めば通常は指定不要です。
- 設定が不正なときは、エラーを stderr に出して終了コード1で終了します。stdout は MCP のプロトコルに使うため、ログは stderr に出します。

起動用のラッパースクリプトは用意していません。`uv run --directory` で作業ディレクトリと仮想環境が決まり、追加の環境変数も不要なためです。

## クライアント設定例

`/path/to/focara` は focara の配置先(配布版は展開先 `focara-<version>`)の絶対パスに置き換えてください。`uv` が MCP クライアントの `PATH` に無い場合は、`which uv` で調べた絶対パスを `command` に書きます(Claude Desktop は GUI アプリのため、シェルの `PATH` を引き継がないことがあります)。

### Claude Code(`claude mcp add`)

```sh
claude mcp add focara -- uv run --directory /path/to/focara/backend python -m focara.mcp
```

既定はこのディレクトリだけで使える `local` スコープです。全プロジェクトで使うなら `--scope user` を付けます。

### Claude Code(プロジェクトの `.mcp.json`)

```json
{
  "mcpServers": {
    "focara": {
      "command": "uv",
      "args": ["run", "--directory", "/path/to/focara/backend", "python", "-m", "focara.mcp"]
    }
  }
}
```

### Claude Desktop(`claude_desktop_config.json`)

macOS では `~/Library/Application Support/Claude/claude_desktop_config.json` です(Claude Desktop の「設定 > 開発者 > 構成を編集」から開けます)。

```json
{
  "mcpServers": {
    "focara": {
      "command": "/opt/homebrew/bin/uv",
      "args": ["run", "--directory", "/path/to/focara/backend", "python", "-m", "focara.mcp"]
    }
  }
}
```

設定ファイルを既定以外の場所に置く場合は、`"env": { "FOCARA_CONFIG": "/path/to/config.yaml" }` を追加します。

開発中に動作確認用インスタンス(`scripts/dev-instance.sh`。backend は18000番台)へ向ける場合も、`"env": { "FOCARA_CONFIG": "/path/to/focara/.dev-run/config.yaml" }` を指定します(指定しないと運用側の `config/config.yaml` を読み、運用の backend を呼びます)。Claude Code なら `claude mcp add focara -e FOCARA_CONFIG=/path/to/focara/.dev-run/config.yaml -- uv run ...` です。

接続できたら、クライアントから `ping` を呼んで `status: ok` と `api_version` が返ることを確認してください。

## AI 実行基盤(`claude -p`)から使う場合の許可ツール

focara 自身が `AIProvider`(`ClaudeCodeProvider`、`claude -p`)で AI を実行するときは、`--dangerously-skip-permissions` を使わず、`AIRequest.allowed_tools`(`--allowedTools` に渡る)で使わせるツールを限定します(`docs/architecture.md` 4-2)。

- MCP ツールの名前は `mcp__<サーバー名>__<ツール名>` です。サーバー名を `focara` で登録した場合、`ping` は `mcp__focara__ping` になります。
- 用途ごとに必要なツールだけを個別に列挙するのを基本とします(例: `allowed_tools=("mcp__focara__ping",)`)。focara の全ツールを許可してよい用途に限り、`mcp__focara__*`(またはサーバー名だけの `mcp__focara`)を指定します。ワイルドカードの扱いは Claude Code のバージョンで変わりうるため、使う機能の実装時に、対象のバージョンで効くことを確認してください。
- `claude -p` は `ai.workdir` を作業ディレクトリとして起動します。MCP サーバーの登録(`--mcp-config` 等)を `AIRequest` から指定する仕組みは、MCP 経由でタスクを登録する機能を実装するときに追加します。現時点(ツールは `ping` のみ)では、AI 実行基盤から MCP ツールを使う用途はありません。
- `ClaudeCodeProvider` は子プロセスに `FOCARA_CONFIG` を渡しません。MCP サーバーは `uv run --directory <backend>` で起動し、既定の `../config/config.yaml` を読ませてください(別の設定ファイルを使う場合は MCP サーバーの設定の `env` で明示します)。
