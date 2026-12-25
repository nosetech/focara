# Focara セットアップ(配布版)

GitHub Releases の `focara-<version>.tar.gz` を展開した状態からのセットアップ手順です。対象OSは macOS です。
Focara は認証を持たないため、信頼できるネットワーク / tailnet 内でのみ使ってください。

## 前提

- Python 3.11+ と [uv](https://docs.astral.sh/uv/)
- Node.js 22+(frontend はビルド済みのため `npm` やビルドは不要)

## 1. 展開と依存の導入

```sh
shasum -a 256 -c focara-<version>.tar.gz.sha256   # 任意: 改ざん・破損の確認
tar xzf focara-<version>.tar.gz
cd focara-<version>
(cd backend && uv sync --frozen)
```

## 2. 設定

```sh
cp config/config.yaml.example config/config.yaml   # ポート・DB・ログの場所などを必要に応じて編集
cp .env.example .env                               # frontend の公開先IP(任意)
```

`.env` では frontend の公開先IP(backend は常に `127.0.0.1`)と、`ps` に表示するプロセス名を指定できます。

| 変数 | 用途 |
| --- | --- |
| `LAN_IP` | 同一LAN内の別端末からアクセスする。自機のLAN IPを指定 |
| `TAILSCALE_IP` | 外出先から Tailscale 経由でアクセスする。`tailscale ip -4` のIPを指定 |

- 両方指定すると起動時エラーになります(どちらか一方だけ指定)。
- どちらも未指定なら `127.0.0.1`(ローカルのみ)で待ち受けます。`0.0.0.0` は使いません。

`ps` に表示するプロセス名は `BACKEND_PROCESS_NAME`(未指定は `focara-backend`)と `FRONTEND_PROCESS_NAME`(未指定は `focara-frontend`。32 バイトを超える分は切り捨て)で指定します。空文字(例: `BACKEND_PROCESS_NAME=`)なら変更しません。停止は停止スクリプトで行ってください。

## 3. 起動・停止

```sh
scripts/start.sh   # backend と frontend をバックグラウンドで起動
scripts/stop.sh    # 停止
```

片方だけ操作する場合は `scripts/backend_start.sh` / `backend_stop.sh` / `frontend_start.sh` / `frontend_stop.sh` を使います(いずれもバックグラウンドで起動して即終了)。PID・ログは共通なので、一括と個別を混在させても `stop.sh` で止められます。個別の停止は、対象が起動していないと失敗終了します。

起動時にDBのスキーマが最新へ自動で更新されます。ログとPIDファイルは `config.yaml` の `log.dir`(既定 `backend/logs/`)に出力します。

## 4. 新バージョンへの更新(マイグレーション)

新バージョンを別ディレクトリに展開し(手順1)、旧バージョンから設定・DB・`.env` を引き継ぎます。

```sh
cd focara-<新version>
./scripts/migrate.sh <旧展開先> [--with-logs] [--force]
```

- 引き継ぎ対象: `config/config.yaml` / DB(`db.path`、`sqlite3 .backup` でコピー。旧バージョン稼働中でも可) / `.env` / `logs/`(`--with-logs` のみ)
- 新展開先に同名ファイルがあればスキップします。`--force` で `<file>.bak-<timestamp>` に退避して上書きします。何度実行しても安全です。
- 旧展開先は変更・削除しません。旧DBのスキーマが新バージョンより新しい場合は停止します。
- 旧バージョンと並行稼働する場合は、新側の `config/config.yaml` で `instance` / `backend.port` / `frontend.port` / `db.path` を変更してください。
- 移行後に、旧バージョンで `scripts/stop.sh`、新バージョンで `scripts/start.sh` を実行します。

## 5. 常時起動(任意)

ログイン時の自動起動とクラッシュ時の自動再起動を、launchd の LaunchAgent で設定できます。

```sh
scripts/service.sh install     # plist を生成して登録・起動(再実行で更新)
scripts/service.sh status      # 稼働状態
scripts/service.sh restart     # config.yaml / .env を読み直して plist を再生成し、再起動
scripts/service.sh stop        # 停止(次回ログイン時に再び起動)
scripts/service.sh uninstall   # 停止して登録を解除
```

- `install` は **ログイン項目を変更**します。内容を確認してから実行してください。
- `scripts/start.sh` とは併用できません。起動中は先に `scripts/stop.sh` を実行してください(登録中は `start.sh` が拒否します)。
- frontend の bind 先は `install` / `restart` 時の `.env`(`LAN_IP` / `TAILSCALE_IP`)で決まり、plist に埋め込まれます。
- `node` / `uv` のパス(nvm・volta 等のバージョン付きパス)は plist に埋め込まれます。更新・移動したら `restart` で作り直してください。
- 新バージョンに更新したら、新しい展開先で `install` し直します(旧展開先は先に `uninstall`。同じ `instance` だと登録名が同じです)。

## 6. MCP サーバー(任意)

AI(Claude Desktop / Claude Code など)から focara を操作するための MCP サーバーを同梱しています。MCP クライアントがサブプロセスとして起動するため、常駐の設定は不要です。先に手順3で backend を起動しておいてください。

Claude Code の例(`<展開先>` は絶対パス):

```sh
claude mcp add focara -- uv run --directory <展開先>/backend python -m focara.mcp
```

Claude Desktop の例(`~/Library/Application Support/Claude/claude_desktop_config.json`。`uv` は `which uv` で調べた絶対パスを書く):

```json
{
  "mcpServers": {
    "focara": {
      "command": "/opt/homebrew/bin/uv",
      "args": ["run", "--directory", "<展開先>/backend", "python", "-m", "focara.mcp"]
    }
  }
}
```

- 接続先の API は `config/config.yaml` の `mcp.backend_url` です。未指定なら `http://127.0.0.1:<backend.port>` を使うので、通常は設定不要です。
- 接続できたら、クライアントから `ping` ツールを呼んで `status: ok` が返ることを確認してください。
- Claude Code など対応クライアントでは、ツールの使い方の手順書(スキル: `focara-capture` / `focara-review` / `focara-plan`)も MCP サーバー経由で配信され、`/focara:focara-capture` のように使えます。権限の初期設定例(読み取りは許可、書き込みは確認、`cancelled` への遷移は禁止)はリポジトリの `docs/examples/claude-code-settings.json` にあります。
- 新バージョンに更新したら、MCP クライアントの設定のパスも新しい展開先に書き換えてください。

### 別 PC から HTTP で接続する(任意)

運用中の Mac の focara を、別 PC の Claude Code / Claude Desktop などから使う場合は、MCP サーバーを HTTP(Streamable HTTP)で使います。`scripts/start.sh` が backend・frontend とあわせて起動します(常時起動も同様)。

1. `.env` に公開先と認証トークンを設定する(`.env.example` 参照)。
   - `TAILSCALE_IP`(または `LAN_IP`)に自機のIPを設定する(frontend と同じ値。どちらか一方)。
   - `MCP_AUTH_TOKEN` に推測されにくい長いランダム文字列を設定する(例: `openssl rand -hex 32`)。**`127.0.0.1` 以外に公開する場合は必須**で、未設定だと起動エラーになります。
2. `scripts/start.sh`(または `scripts/service.sh install` / `restart`)で起動する。MCP だけなら `scripts/mcp_start.sh` / `scripts/mcp_stop.sh` です。待ち受けは `http://<IP>:8900/mcp` です(ポート・パスは `config/config.yaml` の `mcp.http.port` / `mcp.http.path`)。
3. 別 PC のクライアントに登録する。
   - Claude Code: `claude mcp add --transport http focara http://<IP>:8900/mcp --header "Authorization: Bearer <トークン>"`
   - Claude Desktop など HTTP 直接接続に未対応のクライアント: `mcp-remote` 経由(`docs/mcp.md` の設定例を参照)。
4. `ping` ツールで `status: ok` が返ることを確認する。

注意:

- TLS は持ちません。**Tailscale など信頼できるネットワーク内でのみ使い、インターネットには公開しないでください。** `0.0.0.0` では待ち受けません。
- トークンを変更するときは `.env` を書き換えて再起動(`scripts/stop.sh` → `start.sh`、常時起動なら `service.sh restart`)し、クライアント側の設定も更新します。
- `LAN_IP` / `TAILSCALE_IP` を設定していると、`start.sh` / `service.sh install` は MCP も同じIPで公開しようとするため、`MCP_AUTH_TOKEN` が未設定だとエラーになります(frontend だけを公開する場合も必須)。
- ps 上のプロセス名は `.env` の `MCP_PROCESS_NAME`(既定 `focara-mcp`)です。

### MCP でできること / できないこと

「取得」は AI が読めること、「設定」は AI が登録・変更できることです。

| 情報 | 取得 | 設定 | 備考 |
| --- | :---: | :---: | --- |
| 接続状態・バージョン | ○ | × | `ping`。接続先の URL も返ります |
| タスクの一覧 | ○ | — | `search_tasks`。キーワード(タイトル・メモ)・ステータス・プロジェクト・予定日の範囲・登録元(人 / AI)で絞り込み。既定50件、最大200件(超えた分は条件を絞って取得) |
| タスクの詳細 | ○ | — | `get_task`。メモ全文・予定の終了時刻・待ち条件・習慣のID・AI登録の確認日時・作成/更新日時など |
| タスクの新規登録 | — | ○ | `create_task` / `create_tasks`(最大50件まとめて)。必ず「AIが登録」の inbox になります |
| タイトル・メモ・優先度・見積もり・予定日・時間帯・予定時刻(開始・終了)・プロジェクト | ○ | ○ | 登録時に指定でき、あとから `update_task` で変更できます。タイトル以外は空に戻せます。習慣から生成されたタスクのタイトル・予定日は変更できません |
| ステータス | ○ | △ | `transition_task`。`next` / `someday` / `waiting` / `done` / `cancelled` へ変更できます(制限は下記) |
| 待ち条件・待ち日時 | ○ | △ | `waiting` へ変更するときだけ指定できます |
| プロジェクト | △ | × | `list_projects`。ID・名前・説明・完了済みかのみ(タグ・進捗は取得できません)。作成・編集・完了はできません |
| 習慣 | × | × | タスクの詳細に習慣のIDが出るだけで、習慣の内容は取得できません |
| 休日・アプリの設定 | × | × | |
| 完了・後回しの記録(履歴) | × | × | 「後回し」の操作もできません |
| 実行順・プロジェクト内の並び順・平日/休日の区分 | × | × | |

予定時刻の制限:

- 予定時刻(開始)があるタスクの時間帯は、開始時刻から自動で決まります。食い違う時間帯の指定や、時間帯だけを空にする操作はエラーになります。
- 終了時刻は開始時刻より後で、開始時刻があるときだけ設定できます。開始時刻を空に戻すときは、終了時刻も一緒に空にします。

ステータス変更の制限:

- `inbox` へ戻すことはできません。
- `cancelled` にできるのは、習慣から生成されたタスクだけです。
- `done` / `cancelled` のタスクは `next` にだけ戻せます。
- `waiting` にするには、待ち条件か待ち日時が必要です。`waiting` のまま条件だけを変えることはできません(一度 `next` に戻してから指定し直します)。

そのほかにできないこと:

- **タスクの削除**: 削除のツールは意図的に用意していません。
- **AI登録タスクの承認・取り消し**: 人が整理画面の「AI登録の確認」で行います。取り消せるのは、未確認で inbox のまま、登録後に編集されていないタスクだけです(AI が `update_task` で更新した場合も、取り消せなくなります)。
- **完了済みプロジェクトへの登録・割り当て**
- **Google カレンダーなど外部データの取得**: focara にカレンダー同期はありません。AI 側のコネクタで読み取り、タスクとして登録させてください。

利用時の注意:

- 人が作ったタスクも AI は更新・ステータス変更ができます。
- stdio 接続(上記)に認証はありません。MCP クライアントを同じ Mac で動かす前提です。別 PC から使う場合は、下の「別 PC から HTTP で接続する」を参照してください(認証トークン必須)。
- 日付は `YYYY-MM-DD`、日時はオフセット付きの ISO 8601(例: `2026-12-05T10:00:00+09:00`)で扱います。オフセットのない日時はエラーになります。
