# MCP サーバー

AI(Claude Desktop / Claude Code / Codex など MCP クライアント)から focara のタスクを操作するための MCP サーバーです(`docs/requirements.md` 2.6)。

## 構成

- focara の REST API(`/api/*`)を呼ぶ薄いプロセスです。DB には直接アクセスせず、ビジネスルールは API 側に一本化します。
- トランスポートは **stdio**(既定)と **Streamable HTTP** です。stdio は MCP クライアントがローカルPC上でサブプロセスとして起動します。HTTP は別PCのクライアントから URL で接続します(「HTTP(リモート接続)」参照)。
- 実装は `backend/focara/mcp/`(MCP Python SDK 2.x の `MCPServer`。1.x の `FastMCP` に相当)。
  - `api_client.py`: focara API を呼ぶ HTTP クライアント(`httpx`)。API のエラー(4xx/5xx)・接続失敗・タイムアウトは `FocaraApiError`(MCP の `ToolError`)にし、AI が読んで直せるメッセージ(HTTP ステータス・メソッド・パス、検証エラーの項目ごとの内容、対処方法)で返します。
  - `server.py`: ツールを登録したサーバーを組み立てます。
  - `http.py` / `auth.py`: HTTP 起動(bind 先の解決、Host/Origin 検証、Bearer 認証ミドルウェア)。
  - `skill_catalog.py` / `skills/`: Skills over MCP(SEP-2640)で配信するスキル本体(`skills/<name>/SKILL.md`)と、その manifest 生成・配信(下記「スキル(Skills over MCP)」参照)。
  - `tools/`: ツール。用途ごとにモジュールを分け、各モジュールの `register(server, api)` を `tools/__init__.py` の `TOOL_MODULES` に追加します。入力は型注釈、出力は pydantic モデルの戻り値型で宣言し、MCP の入出力スキーマにします。
- Googleカレンダーなど外部データの読み取りは AI 側のコネクタで行います。focara にはカレンダー同期や OAuth を作りません。
- stdio に認証は設けません(ローカルのサブプロセスのため)。HTTP は Bearer トークン認証が必須です。

## ツール

| ツール | 内容 |
| --- | --- |
| `ping` | 接続先の focara API への疎通と、API・MCP サーバーのバージョンを返す(動作確認用) |
| `create_task` | タスクを1件登録する。`source="ai"`・ステータス `inbox` で登録し、人が整理画面で仕分ける |
| `create_tasks` | タスクを最大50件まとめて登録する。1件ずつ成否を返し、一部失敗しても残りは登録する |
| `list_projects` | プロジェクトの ID・名前を返す(登録時の `project_id` 用) |
| `search_tasks` | タスクを絞り込んで検索する(重複登録の確認にも使う) |
| `get_task` | id からタスクの詳細(メモ全文を含む)を返す |
| `update_task` | タスクを部分更新する(ステータス以外) |
| `transition_task` | タスクのステータスを変える |

**削除のツールは作りません**(誤操作の影響を抑えるため)。

### 利用者向けドキュメントの更新

ツールの追加・削除、入出力の項目、制約(API 側の遷移ルールなどを含む)を変えたときは、この文書に加えて、利用者向けの次の2か所も更新してください。

- `dist/SETUP.md` の「MCP でできること / できないこと」
- `README.md` の「MCP サーバー(AI 連携)」

### タスクの検索・詳細・更新(`search_tasks` / `get_task` / `update_task` / `transition_task`)

- `search_tasks`
  - 入力(すべて任意・AND 結合): `keyword`(タイトル・メモの部分一致)、`status`、`project_id`、`scheduled_from` / `scheduled_to`(予定日の範囲。YYYY-MM-DD、両端を含む)、`source`(`user` / `ai`)、`limit`(既定 50、最大 200)。
  - 出力: `tasks`(id・title・status・scheduled_date・due_date・time_slot・fixed_at・project_id・project_name・priority・estimate_minutes・source)、`count`、`truncated`(上限を超えて残りがあれば `true`)。メモなどの詳細は `get_task` で取得します。
- `get_task`: 入力は `task_id`。出力は上記に加え、メモ全文・待ち条件・`habit_id`・`ai_reviewed_at`・`created_at` / `updated_at`。
- `update_task`: タイトル・メモ・優先度・見積もり(分)・予定日・対応期限(`due_date`)・時間帯・予定時刻(開始・終了)・プロジェクトを部分更新します。指定した項目だけが変わり、未指定は変更されません。空(null)に戻したい項目は `clear_fields` に列挙します。同じ項目を更新と `clear_fields` の両方に指定するとエラーです。
- `transition_task`: `done` / `cancelled` / `next` / `someday` / `waiting` へ変更します。`waiting` にする場合は `wait_condition` か `wait_until` のどちらかが必須で、`waiting` 以外では指定できません。許されない遷移は API のエラー(409 / 422)がそのまま返ります。`cancelled` にできるのは習慣の子タスクだけで、`done` / `cancelled` からは `next` にだけ戻せます。同じステータスへの変更はできないため、`waiting` の待ち条件は一度 `next` に戻してから指定し直します(遷移ルールは `backend/focara/task_status.py`)。
- 人が作ったタスク(`source=user`)も AI は更新できます。`source` は変わらず、`updated_at` で更新を追えます。人の確認フローの対象は AI が**登録**したタスクに限ります。
- 習慣から生成された子タスク(`habit_id` あり)は、タイトル・予定日の更新(`clear_fields` での消去を含む)を拒否します。習慣の定義側で管理するためです。対応期限・メモなどその他の項目は更新できます。
- 検索の絞り込みは `GET /api/tasks` のクエリパラメータ(`q` / `scheduled_from` / `scheduled_to` / `source` / `limit`)で行います(画面の既存の呼び出しには影響しません)。

### タスク登録(`create_task` / `create_tasks`)

- AI が登録したタスクは `tasks.source = 'ai'`、`ai_reviewed_at = NULL`(未確認)で記録されます。人が整理画面の「AI登録の確認」で承認・取り消します(`docs/architecture.md` 4-4)。削除・取り消しのツールは作りません。
- 入力のタイムゾーンは AI に任せず、日付は `YYYY-MM-DD`、日時は ISO 8601(オフセット付き。例: `2026-12-05T10:00:00+09:00`)で受けます。オフセットなしの日時はエラーです。
- 予定時刻(`fixed_at`)をつけたタスクの枠(朝・午後・夜)は開始時刻から自動で決まります。
- `due_date`(`YYYY-MM-DD`)は対応期限(いつまでに対応するか)です。着手する日を表す `scheduled_date` とは別の項目で、省略できます。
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

## HTTP(リモート接続)

別PCの MCP クライアントから、運用中の focara を操作するための起動方法です。

```sh
cd backend
MCP_AUTH_TOKEN=<トークン> TAILSCALE_IP=100.x.y.z uv run python -m focara.mcp --transport http
```

通常は `scripts/start.sh` / `stop.sh` が backend・frontend とあわせて起動・停止します(配布版は `.env` を読む)。MCP だけの起動・停止は `scripts/mcp_start.sh` / `mcp_stop.sh` です。ログは `log.dir` の `mcp.log` です。

**`start.sh` は MCP も起動するため、`LAN_IP` / `TAILSCALE_IP` を指定する場合は `MCP_AUTH_TOKEN` が必須です**(frontend だけを公開したい場合も同様)。トークンが無いと、何も起動せずエラーで終了します。

- **設定**(`config.yaml`): `mcp.http.port`(既定 8900。`backend.port` / `frontend.port` と重複すると `ConfigError`)、`mcp.http.path`(既定 `/mcp`)。
- **bind 先**: 環境変数 `LAN_IP` / `TAILSCALE_IP`(どちらか一方。frontend と同じルール)。未指定は `127.0.0.1`、両方指定はエラー、`0.0.0.0` には bind しません。
- **認証**: 環境変数 `MCP_AUTH_TOKEN` の Bearer トークン(`Authorization: Bearer <token>`)。定数時間で比較し、無い・不一致は 401。トークンはログ・エラーに出しません。**`127.0.0.1` 以外に bind するのにトークンが未設定なら起動エラー**です(`scripts/mcp_start.sh` は起動前に検出して失敗します)。`127.0.0.1` のみのときはトークンなしでも起動できます。
- **Host / Origin 検証**: DNS リバインディング対策として、許可するのは `127.0.0.1` / `localhost` / bind 先IP(ポート付き)だけです。ホスト名経由(MagicDNS 等)で接続する場合は、現状では許可されません(IP で指定してください)。
- **stateless**: 個人用・単一ユーザーのため、セッションを持たない stateless で動かします(再起動してもクライアントのセッションが切れません)。
- **ps 上のプロセス名**: `MCP_PROCESS_NAME`(既定 `focara-mcp`、空文字は変更しない。`dev-instance.sh` は末尾に `-dev`)。停止は PID で行います。
- **常時起動(launchd)**: `scripts/service.sh install`(配布版も同じ)が backend・frontend とあわせて MCP の LaunchAgent(`com.nosetech.focara.<instance>.mcp`、テンプレート `scripts/com.nosetech.focara.mcp.plist.example`)も登録します。bind 先・トークン・プロセス名は install / restart 時の環境変数(配布版は `.env`)を plist に埋め込むため、変更したら `service.sh restart` が必要です。トークンを含む plist は権限 600 で生成します。
- **トークンのローテーション**: `.env`(または環境変数)を書き換えて MCP を再起動(launchd なら `service.sh restart`)し、クライアント側の設定も更新します。
- TLS は持ちません。Tailscale など信頼できるネットワーク内でのみ使い、インターネットには公開しないでください。
- 動作確認用: `scripts/dev-instance.sh` は MCP も起動します(18000番台から自動採番、`127.0.0.1` のみ・認証なし)。

### リモートのクライアント設定例

Claude Code:

```sh
claude mcp add --transport http focara http://<IP>:8900/mcp --header "Authorization: Bearer <token>"
```

Claude Desktop など HTTP 直接接続に未対応のクライアントは、`mcp-remote` 経由にします。

```json
{
  "mcpServers": {
    "focara": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://<IP>:8900/mcp", "--allow-http", "--header", "Authorization:${FOCARA_MCP_AUTH}"],
      "env": { "FOCARA_MCP_AUTH": "Bearer <token>" }
    }
  }
}
```

(`mcp-remote` は `http://` の接続に `--allow-http` が必要です。ヘッダー値の空白は設定ファイルの扱いで壊れやすいため、環境変数経由にしています。)

## クライアント設定例(stdio)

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
- `claude -p` は `ai.workdir` を作業ディレクトリとして起動します。MCP サーバーの登録(`--mcp-config` 等)を `AIRequest` から指定する仕組みは、MCP 経由でタスクを登録する機能を実装するときに追加します。現時点では、AI 実行基盤から MCP ツールを使う用途はありません。
- `ClaudeCodeProvider` は子プロセスに `FOCARA_CONFIG` を渡しません。MCP サーバーは `uv run --directory <backend>` で起動し、既定の `../config/config.yaml` を読ませてください(別の設定ファイルを使う場合は MCP サーバーの設定の `env` で明示します)。


## スキル(Skills over MCP)

MCP サーバー経由 Skills(SEP-2640、`io.modelcontextprotocol/skills`)で、ツールの使い方の手順書を配信します。対応クライアント(Claude Code v2.1.353 以降など)では `/focara:<スキル名>` として使えます。自分用配信のため、`cacheScope` は `private`、`resources/directory/read`(directoryRead)は宣言しません。ファイルは manifest(SHA-256 digest・サイズ付き)に載ったものだけを `skill://<name>/SKILL.md` で配信します。

| スキル | 用途 | 主に使うツール |
| --- | --- | --- |
| `focara-capture` | 会話・外部データからタスク候補を抽出し、重複確認のうえ登録 | `search_tasks` `list_projects` `create_task` `create_tasks` |
| `focara-review` | 検索・詳細確認・部分更新・ステータス遷移 | `search_tasks` `get_task` `update_task` `transition_task` |
| `focara-plan` | 今日・今週の計画立案(読み取り中心、変更は承認後のみ) | `search_tasks` `get_task` |

- スキル本体は `backend/focara/mcp/skills/<name>/SKILL.md` です。frontmatter は `name` / `description` のみ書きます(MCP 経由では `allowed-tools` 等は無視されるため)。
- 権限制御はスキル側ではなくクライアントの settings 側で行います。自分用の設定例(読み取り allow、書き込み ask、`transition_task(status:cancelled)` deny)は `docs/examples/claude-code-settings.json` にあります。`~/.claude/settings.json` へマージして使ってください。パラメータ単位ルールは Claude Code v2.1.352 以降で、deny / ask のみに使えます。
- `claude -p`(非対話)・GitHub Actions・Agent SDK では MCP 経由スキルは使えません。focara 自身の AI 実行基盤とは別経路です。
- スキルファイルを変更すると manifest の digest が変わり、クライアント側の承認は失効して再承認が必要になります。
- 実装には MCP Python SDK 2.4 以降(`mcp[skills]`)が必要です。プロトコルリビジョン 2026-07-28 で配信します。
