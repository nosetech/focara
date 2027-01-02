# Focara アーキテクチャ・技術選定

[requirements.md](./requirements.md) の確定事項を前提に、フェーズ0で確定した実装技術と方針を記録する。構成は同じ作者の deep-tracker を基本とし、AI実行方式は producer-desk の実装を調査して決めた。

## 1. 技術選定一覧

| 領域 | 採用 | 備考 |
|---|---|---|
| DB | SQLite（WALモード） | マイグレーションは Alembic |
| DBアクセス | SQLAlchemy 2.x（同期API） | Alembic と同一のモデル定義を使う |
| Webフレームワーク | FastAPI + uvicorn | |
| Python | 3.11 以上 | deep-tracker・producer-desk と同じ |
| Pythonパッケージ管理 | uv + `pyproject.toml`（`uv.lock` をコミット） | lint/format は ruff、テストは pytest |
| フロント | Next.js（App Router）/ TypeScript | |
| フロントのパッケージ管理 | npm（`package-lock.json` をコミット） | |
| frontend ⇔ backend | Next.js の `rewrites` で `/api/*` をバックエンドへ中継 | |
| モバイル対応 | PWA（ホーム画面追加、スワイプ操作） | ネイティブアプリは作らない |
| AI実行 | `AIProvider` 抽象化 + Claude Code CLI（`claude -p`） | Codex・APIは将来拡張 |

## 2. 選定理由

### 2-1. DB: SQLite

- 利用者は1名で、データ量はタスク・日記ログ程度（年間数千〜数万行）。SQLite で性能上の問題はない。
- サーバプロセスが不要で、ローカルPC・launchd 運用と相性が良い。DBファイル単体のコピーでバックアップでき、バージョン別のDB分離（3章）も容易。
- 書き込みはAPIと将来のAIジョブなど複数の経路から並行しうるため、WALモードと `busy_timeout` を有効にする（MCPサーバーはDBに直接アクセスせず API を呼ぶ。4-3）。
- スキーマ変更は Alembic で管理する。SQLite の `ALTER TABLE` 制約には batch mode（`render_as_batch=True`）で対応する。
- 将来 PostgreSQL 等へ移す場合に備え、SQLAlchemy を介して SQLite 固有機能への依存を最小限にする。

### 2-2. Webフレームワーク: FastAPI

- 型ヒントからリクエスト/レスポンス検証と OpenAPI を自動生成でき、TypeScript 側の型生成にも使える。
- API サーバは同期の SQLAlchemy を使うため、エンドポイントは基本的に `def`（スレッドプール実行）で書く。
- `claude -p` 呼び出しなどの長時間処理は、APIリクエスト内で完結させずジョブとして切り出す（Phase 4。4章）。

### 2-3. Python / パッケージ管理

- Python 3.11 以上。deep-tracker・producer-desk と揃え、実装の流用をしやすくする。
- uv: ロックファイルによる再現性と高速な環境構築が得られる。lint/format は ruff、テストは pytest。
- Next.js は npm。追加のツール導入が不要で、macOS 環境に既にある。pnpm は導入しない。

### 2-4. frontend と backend の通信

- ブラウザは常に Next.js のオリジンへ `/api/*` でアクセスし、Route Handler（`frontend/app/api/[...path]/route.ts`）がバックエンドへ中継する。同一オリジンになるため CORS 設定が不要になる。
- 中継先は環境変数 `BACKEND_URL`（既定 `http://127.0.0.1:<backend_port>`）で指定する。ビルド時に固定される `rewrites` ではなく実行時に読むため、`backend.port` を変えてもビルドし直し不要。バックエンド停止時は 502 を返す。SSE 等のストリーミング応答は使っていない。
- LAN / Tailscale 公開時もブラウザが到達するのは Next.js のポートのみでよく、バックエンドは常に `127.0.0.1` に bind したままにできる。frontend の bind 先は環境変数 `LAN_IP` / `TAILSCALE_IP` のどちらか一方で指定する（両方指定はエラー、未指定は `127.0.0.1`。`0.0.0.0` は使わない）。公開範囲は要件どおり LAN / Tailscale のみで、インターネットには公開しない。

### 2-5. モバイル対応: PWA

- モバイルは新規タスク作成・タスク実行が主用途のため、ホーム画面に追加してアプリのように起動できる PWA とする（Phase 2 で実装）。
- タスクの後回し（横スワイプ）などはタッチ操作を前提としたUIで実装し、ネイティブアプリは作らない。
- Service Worker によるオフライン動作は必須としない。まずは manifest によるホーム画面追加と全画面表示を対象とする。
- Tailscale 経由のアクセスなど、PWAのインストールに必要な HTTPS 要件は公開方式（Phase 2「LAN/Tailscale公開」）で別途確認する。
  - Android/Chrome は HTTPS（または localhost）でないと Service Worker が登録されず、インストール（アプリとして追加）できない。`http://<LANのIP>:3800` では「ホーム画面に追加」がアドレスバー付きのショートカットになる。iOS/Safari は HTTP でも追加できる。Tailscale の HTTPS（`tailscale serve --bg 3800` → `https://<host>.<tailnet>.ts.net`）経由でアクセスする。
  - `npm run dev` に LAN/Tailscale の別端末からアクセスする場合は、環境変数 `FRONTEND_ALLOWED_DEV_ORIGINS`（ホスト名をカンマ区切り。例: `192.168.10.101,host.tailnet.ts.net`）を指定する（`scripts/start.sh` は bind 先のIPを既定にする）。未指定だと `/_next/*` が403になり、JSが動かずテーマ切替などが効かない。

### 2-6. 画面デザインの運用

- 画面デザインは Claude の Artifacts（https://claude.ai/artifacts）にあるファイルを**正**とし、実装はこれを忠実に再現する。レイアウト・配色・コンポーネント構成・インタラクションを独自解釈で変更しない。
- デザインを修正する場合は、Claude のチャットから指示して行う。
- 参照するデザインの取得手順は `CLAUDE.md` の「画面デザインの実装ルール」に記載する。
- デザインと `docs/` の仕様に齟齬がある場合は、実装前にどちらを正とするかを確認する。
- ライト/ダークの両テーマを切り替えられるようにする（requirements.md 3章）。

## 3. ポート・DBパス・複数バージョン並行稼働

バージョンごとに展開先ディレクトリを分け、設定ファイルも各展開先に同梱する。バージョン間で衝突する資源は、すべて設定ファイルの値から導出する。

| 資源 | 方針 |
|---|---|
| ポート | `backend.port` と `frontend.port` を設定ファイルで別々に持つ。既定は backend **8800** / frontend **3800**。並行稼働時はバージョンごとに +10 ずつずらす（8810 / 3810）。他プロジェクト（deep-tracker は 8700 / 3700、ほか 3000・4000・8787 など）と衝突しない値を選んだ |
| DBパス | `db.path` で指定する。既定は展開先配下の `data/focara.db`。展開先ごとに別ファイルになる |
| 待ち受けアドレス | 既定は `127.0.0.1`。LAN/Tailscale公開は設定で有効化し、適用するのは frontend のみ |
| launchdジョブ名 | `com.nosetech.focara.<instance>.<job>`（`<job>` は `backend` / `frontend` など）。`instance` は設定ファイルで指定する |
| ログ | 展開先配下の `logs/` に出力する |
| MCPサーバー(HTTP)の待ち受け | `mcp.http.port`(既定 **8900**。backend / frontend と重複不可)・`mcp.http.path`(既定 `/mcp`)。bind 先は frontend と同じ `LAN_IP` / `TAILSCALE_IP`(未指定は `127.0.0.1`)、認証トークンは `MCP_AUTH_TOKEN`。`start.sh` が backend・frontend とあわせて起動する(個別起動は `mcp_start.sh`)。常時起動は launchd(`service.sh`、`com.nosetech.focara.<instance>.mcp`) |
| MCPサーバーの接続先 | `mcp.backend_url` で指定する。未指定なら `http://127.0.0.1:<backend.port>` で、同じ展開先の backend を呼ぶ |
| 1日の終了時刻 | `ui.day_end_hour`（0〜23、既定 22）で指定する。この時刻以降、未完了が残っていると実行画面が「1日の予定を終えた」画面に切り替わる。frontend は `GET /api/config` で取得する |

- 設定は YAML ファイル（`config/config.yaml.example` をコミット、実ファイル `config.yaml` は `.gitignore`）で行い、反映はアプリの再起動とする。
- 同じ DB ファイルを複数バージョンが同時に開かない。スキーマの異なるバージョンが同一DBを触るとマイグレーションが衝突するため、DBパスは必ずバージョンごとに分ける。
- ポートが使用中の場合は起動時にエラーで終了し、自動で別ポートへ退避しない。

### 想定ディレクトリ構成

```
backend/
  pyproject.toml
  uv.lock
  alembic.ini
  migrations/     # Alembic（env.py / versions/）
  focara/         # api / db / ai / mcp / config
  tests/
frontend/
  package.json
  package-lock.json
  next.config.ts  # rewrites
config/
  config.yaml.example
docs/
```

## 4. AI実行方式の方針

producer-desk の `orchestrator/orchestrator/agent_runner.py` の実装を調査し、以下を踏襲または調整する。

### 4-1. producer-desk の実行方式（調査結果）

| 項目 | producer-desk の実装 |
|---|---|
| 起動 | `subprocess.Popen` で `claude -p <message>` をワンショット実行する（常駐させない） |
| 出力 | `--output-format stream-json --verbose`。NDJSON（1行1JSON）を逐次読み、最後の `"type":"result"` イベントから結果（`result`・`is_error`・`api_error_status` など）を取り出す。JSONでない行（stderr混在）はスキップする |
| セッション | 新規は `--session-id <uuid>`、継続は `--resume <uuid>`。session_id は issue 単位で JSON ファイルに永続化し、会話量・ターン数が閾値を超えたらリセットする |
| 作業ディレクトリ | worktree のパスを subprocess の `cwd` に渡す |
| 権限 | `--dangerously-skip-permissions`（非対話のため）。システムプロンプトは `--append-system-prompt` で追加する |
| 環境変数 | 親プロセスの環境変数から不要なキーを除去し、必要なものだけ上書きして子プロセスに渡す |
| ログ | 実行ごとにログファイル（`logs/<repo>/<timestamp>.log`）へ出力を逐次追記し、保持日数を超えた古いログを削除する |
| 失敗時 | 終了コードと `result` の `is_error` / 上限到達（429等）を判定し、ログのパスとともに通知する |

### 4-2. Focara の方針

- AI呼び出しは `AIProvider` インターフェースの裏に置く。呼び出し側（タスク割り当て提案・MCP経由のタスク登録・スキル実行）は、プロバイダ固有のコマンドや出力形式を知らない。当面の実装は `ClaudeCodeProvider`（`claude -p`）のみで、Codex・APIは同じインターフェースの別実装として追加する。
- `ClaudeCodeProvider` の実行方式は producer-desk に合わせる。
  - **ワンショット実行**: リクエストごとに `claude -p` をサブプロセスとして起動し、常駐させない。サブスクリプションプランの Claude Code CLI を利用し、APIキーは使わない。
  - **出力**: `--output-format stream-json --verbose` の最終 `result` イベントを結果とする。
  - **セッション**: 既定は毎回新規セッション（`--session-id`）。分析など文脈を継続したい用途（スキル実行）のみ、呼び出し側が session_id を保持して `--resume` で再開する。
  - **作業ディレクトリ**: タスク管理用途ではコードリポジトリを触らないため、専用の作業ディレクトリ（設定 `ai.workdir`）を `cwd` に指定する。スキル・プロンプトはここに置く。
  - **権限**: 非対話のため権限確認ができない。producer-desk のように `--dangerously-skip-permissions` を常用せず、利用するツールを `--allowedTools` で最小限に限定することを基本とする。MCPサーバー（Phase 5）経由のタスク登録に必要なツールのみ許可する（MCPツールの指定方法は 4-3）。
  - **ログ**: 実行ごとにログファイルを `logs/ai/` に出力し、保持日数を設定で変更できるようにする。
- **実装**(`backend/focara/ai/`): `AIProvider.run(AIRequest) -> AIResult`。`AIRequest` はプロンプト・許可ツール(`allowed_tools`)・継続する `session_id`(省略時は新規)・追加のシステムプロンプトを持つ。プロンプトは引数でなく標準入力で渡す。失敗は種別の分かる例外(`AIRateLimitError`(429等) / `AIExecutionError`(`is_error`・異常終了・結果なし) / `AITimeoutError` / `AICommandNotFoundError`、いずれも `AIError` のサブクラスでログのパスを持つ)で返す。
  - 設定: `ai.workdir`(既定 `data/ai`) / `ai.claude_command`(既定 `claude`) / `ai.timeout_seconds`(既定600) / `ai.log_retention_days`(既定30)。ログは `log.dir` 配下の `ai/<timestamp>.log`。
  - 子プロセスには `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL`(APIキー課金・接続先の差し替えを防ぐ)、`CLAUDECODE` 等(入れ子判定)、`FOCARA_CONFIG` を渡さない。タイムアウト時はプロセスグループごと停止する。
- 実行はAPIリクエスト内で完結させず、`ai_jobs` 相当のジョブとして記録し、状態（pending / running / succeeded / failed。実行前にキャンセルしたものは cancelled）と結果・エラーを残す。結果はジョブから取得する。
  - **実装**(`backend/focara/ai/jobs.py`): 用途(`kind`)ごとに `register_handler(kind, handler)` でハンドラ(`(AIProvider, params) -> result`)を登録し、用途別の機能が `enqueue(session, kind, params)` で `pending` のジョブを積む(汎用の登録APIは公開しない)。`lifespan` の常駐ループ(`JobRunner.run_forever`)が古い順に取り出して `running` にし、`asyncio.to_thread` で実行して `succeeded`(`result`)/ `failed`(`error`)と実行ログのパス(`log_path`)を保存する。失敗は自動リトライしない。
  - ハンドラの結果は dict か None(APIで返せる JSON)に限り、それ以外は `failed` にする。ハンドラの登録は用途別モジュールの import 時に行い、ワーカーの開始前に済ませる。
  - 起動時に `running` のまま残っているジョブ(前回の異常終了)は `failed`(中断)にする。バックエンドの停止時も、実行中のジョブを `failed`(中断)にしてから `AIProvider.terminate()` で `claude` の子プロセスを止める(別プロセスグループのため、止めないと停止後も利用枠を消費し続ける)。
  - 結果の保存に失敗(DBロック等)したら再試行し、それでも保存できなければ `failed`(結果を保存できませんでした)にする。
  - API: `GET /api/ai/jobs`(新しい順。`status` / `kind` / `limit` で絞り込み)、`GET /api/ai/jobs/{id}`、`POST /api/ai/jobs/{id}/cancel`(`pending` のみ。`cancelled` にする。それ以外は409)。
- **いつやるかの提案**(`backend/focara/ai/schedule_suggestion.py`、kind `schedule_suggestion`): `POST /api/ai/suggestions/schedule`(任意で `task_ids` / `days`)で、対象タスク・期間内の割り当て状況・曜日種別などを DB から集めてジョブの `params` に保存し、`job_id` を返す(202)。ハンドラは DB を触らず、`params` をプロンプト(`backend/focara/ai/prompts/schedule_suggestion.md`)に埋め込み、ツールを許可せずに実行する。出力の JSON(`suggestions[]`: `task_id` / `scheduled_date` / `time_slot` / `reason`)を検証し、不正な項目は除外して `warnings` に残す。この時点ではタスクを変更しない。ジョブは待たされることがあるため、今日・割り当てられる最初の枠(`ui.day_end_hour` を過ぎたら今日は終わり)は実行時点の値で判定する。予定時刻から決まる日付・枠が期間外か過ぎているタスクは対象にしない。
  - 反映は `POST /api/ai/suggestions/schedule/{job_id}/apply`(`items[]`: `task_id` / `scheduled_date` / `time_slot`)。ジョブが `succeeded` でなければ409。項目ごとに既存のタスク更新ロジック(`PATCH /api/tasks/{id}` と同じ)で反映し、成否(失敗は404 / 409 / 422 / 500 相当と理由)を返す。予定時刻があるタスクは、日付が予定時刻の日付と異なれば422。一部が失敗しても他は反映する。反映済みの項目はジョブの `result.applied` に、タスクの更新と同じトランザクションで記録し、二重反映は409にする。反映はプロセス内のロックで直列化する。
- Claude Code の利用上限はアプリ側で設けない。上限到達（429等）や異常終了は、ジョブを `failed` にしてエラー内容を返す。
- 同時実行数は設定 `ai.max_concurrency`(既定1、1〜16)で制限する。超えた分は `pending` のまま待つ。サブスクリプションの利用枠を意図せず消費しないようにするため。
- フェーズ計画上、AI基盤の実装は Phase 4 で行う。MVP（Phase 0〜3）では `AIProvider` のインターフェース定義の要否も含め、実装しない。

### 4-3. MCPサーバー

- `backend/focara/mcp/`。既定はMCPクライアント（Claude Desktop / Claude Code / Codex など）がローカルPC上でサブプロセスとして起動する stdio サーバーで、`uv run python -m focara.mcp` で起動する。別PCから使う場合は `--transport http`（Streamable HTTP、stateless）で待ち受ける。
- focara の REST API（`/api/*`）を呼ぶ薄いプロセスとし、DBへは直接アクセスしない（ビジネスルールを API 側に一本化する）。接続先は設定 `mcp.backend_url`（3章）。
- API のエラー（4xx/5xx）・接続失敗は、AI が読んで直せるメッセージ（検証エラーの項目ごとの内容・対処方法）を持つツールのエラー結果として返す。
- 認証: stdio は設けない（ローカルのサブプロセスのため）。HTTP は Bearer トークン（環境変数 `MCP_AUTH_TOKEN`、定数時間比較、不一致は 401）を必須とし、トークン未設定で `127.0.0.1` 以外に bind する場合は起動エラーにする。`0.0.0.0` には bind しない。Host / Origin ヘッダーを bind 先に限定して DNS リバインディングを防ぐ。TLS は持たないため、Tailscale など信頼できるネットワーク内でのみ使う。Googleカレンダーなど外部データは AI 側のコネクタで読み、focara にはカレンダー同期や OAuth を作らない。
- `AIProvider`（`claude -p`）から MCPツールを使わせる場合は、`AIRequest.allowed_tools` に `mcp__focara__<ツール名>` を用途に必要な分だけ列挙する。focara の全ツールを許可してよい用途に限り `mcp__focara__*`（またはサーバー名だけの `mcp__focara`）を使う。どちらの書式が効くかは、使う機能の実装時に対象の Claude Code のバージョンで確認する。`claude -p` への MCPサーバーの登録方法は、MCP経由のタスク登録を実装するときに `AIRequest` に追加する。
- ツール一覧・クライアント設定例・実装の構成は `docs/mcp.md` を参照する。

### 4-4. AI登録タスクの確認フロー

MCP 経由で AI が登録したタスク(`source=ai`)を、人が確認して承認する・取り消せるようにする。実装は `backend/focara/api/ai_registrations.py`。

状態遷移:

```
登録(source=ai, ai_reviewed_at=NULL = 未確認)
  ├─ 承認(POST /api/ai/registrations/review)→ 確認済み(ai_reviewed_at=現在時刻。一覧から消える)
  └─ 取り消し(POST /api/ai/registrations/revert)→ タスクを削除
```

- 一覧 `GET /api/ai/registrations`(新しい順。`status` / `registered_from`(以上) / `registered_to`(未満) / `limit` で絞り込み。絞り込みに関係ない未確認の総数 `unreviewed_count` も返す)、件数 `GET /api/ai/registrations/count`(バッジ用)。
- 承認・取り消しは `{task_ids: [...]}` を受け、項目ごとの結果を返す(一部が不正でも全体は失敗にしない)。承認は `ok` / `not_found`(存在しない・AI登録でない)/ `already_reviewed`、取り消しは `ok` / `not_found` / `not_revertable`(理由つき)。
- 取り消せるのは、未確認の `source=ai` タスクで、登録後に着手・編集されていないものだけ。次は `not_revertable`: `source=user`、習慣の子、確認済み、`status` が `inbox` 以外、`updated_at` が `created_at` より1秒を超えて進んでいるもの(登録直後は両者が別々に採番されるため1秒の許容を持つ)。
- タスク詳細で内容を編集しても、確認済みとはみなさない(承認は明示的な操作のみ)。編集したタスクは取り消せなくなる。

## 5. 読書の実装方針

[requirements.md](./requirements.md) 2.9 の実装方針。実装は #249〜#254 で行う(#249 でデータモデルと本の API を実装済み)。

**データモデル**(Alembic マイグレーション)

| テーブル | 列 |
|---|---|
| `books`(新規) | `title`、`author`(NULL 可)、`total_pages`(NULL 可)、`minutes_per_page`(整数 1〜60。既定 2)、`project_id`(NULL 可。`ON DELETE SET NULL`)、`summary`(Markdown。NULL 可)、`summary_generated_at`(NULL 可)、`created_at`、`updated_at` |
| `tasks`(列の追加) | `book_id`(NULL 可。`ON DELETE SET NULL`)、`page_start`、`page_end`、`chapter_order`、`chapter_title`(いずれも NULL 可) |

- 親を通常タスクにすると、実行画面・3枠割り当て・各一覧のすべてで除外が必要になるため、習慣と同じく専用テーブルで持つ。
- `chapter_title` は、節の単位で登録した子だけが持つ所属する章の名前(章の単位の子と `0021` より前のデータは NULL)。章は専用テーブルにしない。
- 章・節を通した読む順番は `chapter_order`(登録時の並び順)で持つ。ページが分からない章があっても位置が失われないようにするため。
- `tasks` への外部キー追加はテーブルの作り直しが必要で、そのままでは `task_properties` が CASCADE で消え、`task_logs.task_id` が NULL になる。`0020_add_books.py` は両テーブルを退避して復元する。batch モードは過去の列単位 CHECK を表単位に変えて 0017 / 0018 の downgrade が失敗するため、現在の定義の SQL に外部キーを足して作り直す。
- 本の削除は API 側で、`done` 以外の子を予定日にかかわらずすべて削除(`task_logs` もタスク削除と同じく削除)してから親を削除する。習慣の `remove_future_children` は未来の子だけが対象なので流用しない。完了済みの子は `book_id` が NULL になって残る。

**API**: 本の一覧・詳細・登録・更新・削除。一覧と詳細は進捗(完了した章数・ページ数)を返し、詳細は子タスクとメモを返す。登録は親と子を 1 トランザクションで作る。登録の項目は子 1 件分の平らな一覧で、節の単位では `chapter_title`(任意)に章の名前、`title` に節の名前を指定する。完了ページ数は、完了した子のページ範囲の和集合で数える。タスクの出力に `book_id` / `page_start` / `page_end` を加える。更新は本の項目(書名・著者・総ページ数・分数・プロジェクト)だけを変え、子のタイトル・見積・プロジェクトには反映しない(画面からの編集は対象外)。

**目次の取り込み**(AI ジョブ): 4-2 の「いつやるかの提案」と同じく「ジョブ登録 → 出力 JSON の検証 → ユーザーが確認・編集 → 反映」の流れにする。

- 出力は `{title, author, total_pages, chapters: [{title, page_start, sections: [{title, page_start}]}]}`(分からない値は `null`。節が分からない章は `sections` を空にする)。検証では空タイトルを除き、章と節を合わせて 500 件までにする。写真とネット検索は同じ形式(`title` / `author` は写真だけが読み取り、検索では `null`)。`title` / `author` は空白を正規化して 200 文字まで。写真の読み取りは、章が 0 件でも書名か著者があれば成功とし、目次がないという警告を付ける(何も読めない場合と、検索で章が 0 件の場合は `TocNotFoundError`)。見積は backend が計算する。
- 写真は表紙・裏表紙・目次をまとめて受け付け(12 枚まで)、どれが何かは AI が判断する。書名・著者は確認画面の空欄と、前の読み取りで入れた欄にだけ入れる(手で入力した値は上書きしない)。章が 0 件なら、入力済みの章は変えない。
- 写真: 画像は 1 リクエストに 1 枚ずつ本文で受け取り(休日 CSV の取り込みと同様で、依存を増やさない)、`ai.workdir` 配下の取り込み単位のディレクトリに一時保存してからジョブを登録する。形式・サイズ・枚数の上限を検証し、ファイル名はサーバー側で採番する。画像はジョブの終了(成功・失敗)、順番待ちのキャンセル、起動時の中断ジョブの後処理で削除し、ジョブにならなかった分も起動時に削除する。
- ジョブ ID はブラウザに保持し、シートを開き直したら直近の取り込みの状態と結果を表示する。
- ネット検索: `WebSearch` / `WebFetch` のみを許可し、参照元 URL も返させる。
- `--allowedTools` は許可の追加で制限ではないため、`--tools` で使える組み込みツールを限定し(写真は `Read`、ネット検索は `WebSearch,WebFetch`)、`--setting-sources` と `--strict-mcp-config` でユーザー設定の許可と MCP を引き継がない。`Read` の許可は画像のディレクトリに限る(目次内の指示で別のファイルを読ませないため)。実際の `claude -p` で、指定以外が使えないこと、AI の実行ログに画像の内容が残らないかを確認する。
- 実装(#251): `backend/focara/ai/toc_import.py`(kind `toc_import`)と `api/toc_imports.py`。
  - API: `POST /api/ai/toc-imports/images?import_id=`(本文は画像1枚。形式は中身の先頭バイトで判定)、`POST /api/ai/toc-imports/{import_id}`(ジョブ登録。202)、`DELETE /api/ai/toc-imports/{import_id}`(ジョブにする前の画像を捨てる)。状態・キャンセルは AI ジョブの API を使う。
  - 画像は `<ai.workdir>/toc/uploads/<id>/` に受け付け、ジョブにしたら `toc/jobs/<id>/` に移して、そこを `cwd` にする。削除は `jobs.register_cleanup` で登録する。
  - 制限は `AIRequest(tools=("Read",), isolated=True, cwd=...)`。`--tools Read --setting-sources "" --strict-mcp-config --disable-slash-commands --permission-mode dontAsk --no-session-persistence` を付け、自動メモリと git の情報も渡さない。`--allowedTools` に `Read` は足さない(足すとディレクトリ外も読めるようになる)ため、`cwd` の中だけが読める。
  - 実行ログに書く前に、画像などの base64 を取り除く(stream-json の出力には読み込んだ画像がそのまま含まれる)。
  - 確認(Claude Code 2.1.358): 使えるツールは `Read` だけで、`cwd` の外の読み取りは拒否された。
- 実装(#252、ネット検索): 写真と同じ kind `toc_import` のジョブで、`params` が `query`(書名・著者・ISBN)を持つと検索になる。
  - API: `POST /api/ai/toc-imports/search`(`title` 必須、`author` / `isbn` 任意。ジョブ登録。202)。プロンプトは `ai/prompts/toc_search.md`。
  - 制限は `AIRequest(tools=("WebSearch","WebFetch"), allowed_tools=(同じ), isolated=True)`。`dontAsk` は事前に許可していない操作を拒否するため、`allowed_tools` にも指定する。
  - 結果の `sources` は `http` / `https` の URL だけを残す(画面でリンクにするため)。書名・著者は AI に返させず、画面で検索条件の値を入れる。
  - 確認(Claude Code 2.1.358): 使えるツールは `WebSearch` / `WebFetch` だけで、ファイルの読み書き・コマンド実行・Agent・Skill・MCP は提供されない。`file://` と `localhost` は `WebFetch` が拒否する。
  - 残るリスク: `WebFetch` は `127.0.0.1` などの IP へも接続する(HTTP は HTTPS に切り替えるため、HTTP の backend には届かない)。ページに仕込まれた指示に従うと、読んだ内容を `WebFetch` の URL に載せて外部へ送ることもできる。依頼として渡すのは検索条件だけだが、Claude Code が作業ディレクトリのパスなどを文脈に含める可能性がある。

**要約**(AI ジョブ `reading_summary`): ツールを許可せず、章順に並べた子のメモをプロンプトに埋め込んで 1 ページ分の Markdown にまとめる。ジョブの `params` に `book_id` を持たせる。ハンドラは DB を触らない方針(4-2)のままにするため、`JobRunner` に成功後の反映処理を用途ごとに登録できるようにし、成功したときだけ `books.summary` / `summary_generated_at` を更新する(本が削除されていれば何もしない)。同じ本に `pending` / `running` の要約ジョブがあれば 409。本の詳細は直近の要約ジョブの状態とエラーを返す。メモが 0 件なら API でも拒否する。表示は `MarkdownView` を使う。

- 実装(#254): `backend/focara/ai/reading_summary.py`(kind `reading_summary`)。反映は `jobs.register_apply` で登録し、ジョブを `succeeded` にするのと同じトランザクションで行う。
  - API: `POST /api/books/{id}/summary`(ジョブ登録。202。メモが 0 件は 422、実行中は 409)。順番待ちのキャンセルは AI ジョブの API を使う。本の詳細は直近のジョブ `summary_job` と、今の要約のもとにしたメモの数 `summary_memo_count` を返す。本を削除すると順番待ちの要約は取り消す。
  - 制限は `AIRequest(tools=(), isolated=True)`。
