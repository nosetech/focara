# Focara(フォカラ)

Focara(フォカラ)は、集中して作業に取り組むためのアプリです。

> このリポジトリは立ち上げ段階です。要件・仕様は順次 `docs/` 配下に整備します。

## 開発に参加する

ブランチ運用・PR作成ルール・コミット規約は [CONTRIBUTING.md](./CONTRIBUTING.md) を、
AIエージェント向けのガイドは [CLAUDE.md](./CLAUDE.md) を参照してください。

## 配布版(GitHub Releases)

利用者向けの tarball は GitHub Releases で配布します。セットアップ・更新手順は tarball 内の `SETUP.md`(ソースでは [dist/SETUP.md](./dist/SETUP.md))を参照してください。

## MCP サーバー(AI 連携)

Claude Desktop / Claude Code などの MCP クライアントから、focara のタスクを操作できます。

| | 内容 |
| --- | --- |
| できること | タスクの検索・詳細の取得、登録(inbox に入り、人が仕分ける)、内容の更新、ステータス変更。プロジェクトのID・名前などの取得 |
| できないこと | タスクの削除、`inbox` へ戻す操作、プロジェクトの作成・編集、習慣・休日・設定・履歴の取得と編集、AI登録タスクの承認・取り消し(人が画面で行う)、カレンダーなど外部データの取得 |

対応クライアント(Claude Code など)では、ツールの使い方の手順書(スキル)も MCP サーバー経由で配信されます(`/focara:focara-capture` など)。このほか、ステータス変更や習慣から生成されたタスクの更新には制限があります。既定は同じPCのクライアントからの stdio 接続です。別PCから使う場合は HTTP でも公開できます(Bearer トークン認証必須、Tailscale など信頼できるネットワーク内での利用が前提)。

- 接続手順と、情報ごとの取得・設定の可否: [dist/SETUP.md の「6. MCP サーバー(任意)」](./dist/SETUP.md#6-mcp-サーバー任意)
- ツールの詳細仕様・開発者向け情報: [docs/mcp.md](./docs/mcp.md)

## 起動・停止

```sh
scripts/start.sh   # backend と frontend をバックグラウンドで起動(frontend は未ビルドなら build)
scripts/stop.sh    # 停止
```

片方だけ操作したい場合(プロセスごとに管理するツールへ登録する場合など)は、個別のスクリプトを使います。いずれもバックグラウンドで起動して即終了します。

```sh
scripts/backend_start.sh  / scripts/backend_stop.sh
scripts/frontend_start.sh / scripts/frontend_stop.sh   # LAN_IP / TAILSCALE_IP / FOCARA_FRONTEND_MODE はこちらで有効
```

PID ファイルとログは一括と共通なので、一括と個別を混在させても停止できます(個別に起動したものを `stop.sh` で止める、など)。個別の停止スクリプトは、対象が起動していないと失敗終了します(`stop.sh` は常に成功)。

設定は `config/config.yaml`(`config/config.yaml.example` をコピー)から読みます。ログと PID ファイルは `log.dir`(既定 `backend/logs/`)に出力します。

### プロセス名(`ps` での見分け)

`ps` に表示するプロセス名は環境変数で指定できます(macOS で確認。Linux での表示は未検証)。

| プロセス | 環境変数 | 未指定の場合 | 空文字の場合 |
| --- | --- | --- | --- |
| backend | `BACKEND_PROCESS_NAME` | `focara-backend` | 変更しない(`python`) |
| frontend | `FRONTEND_PROCESS_NAME` | `focara-frontend` | 変更しない(`next-server (v...)` / `node`) |

- 例: `BACKEND_PROCESS_NAME=my-backend scripts/start.sh`。配布版は `.env` に書きます。常時起動では `install` / `restart` 時の値が使われます。
- frontend の名前は 32 バイトを超える分を切り捨てます。
- `scripts/dev-instance.sh` で起動した場合は、末尾に `-dev` が付きます。
- backend の名前の変更には `setproctitle` が必要です(`uv sync` で入ります。無ければ警告を出して元の名前のまま起動します)。
- 名前は見分けるためのものです。停止は停止スクリプトで行ってください(`pkill` / `killall` は使わない)。

## 常時起動(macOS / launchd)

Mac へのログイン時に自動で起動し、落ちても自動で再起動させるには、launchd の LaunchAgent に登録します。

```sh
scripts/service.sh install    # 登録して起動(再実行で更新)
scripts/service.sh status     # 状態
scripts/service.sh restart    # config.yaml / LAN_IP / TAILSCALE_IP / プロセス名を読み直して再起動
scripts/service.sh stop       # 停止(次回ログイン時に再び起動)
scripts/service.sh uninstall  # 登録解除(plist も削除)
```

事前に `backend/` で `uv sync`、`frontend/` で `npm install` を済ませてください。`scripts/start.sh` との併用はできません(二重起動を防ぐため、どちらかが動いていると他方は止まります)。詳細は [docs/service.md](./docs/service.md) を参照してください。

## LAN/Tailscaleからアクセスする

既定ではすべて `127.0.0.1` のみで待ち受けます。別端末から使うときは **frontend の bind 先だけ** を切り替えます(backend は常に `127.0.0.1` のままで、frontend の `/api/*` 中継経由でのみ到達します)。

1. 環境変数 `LAN_IP`(LANのIP)か `TAILSCALE_IP`(TailscaleのIP)の**どちらか一方**を指定して `scripts/start.sh` を起動します(例: `LAN_IP=192.168.10.101 scripts/start.sh`)。そのIPにのみ bind し、`0.0.0.0` では待ち受けません。両方指定するとエラーで起動しません。どちらも未指定なら `127.0.0.1` のみです。
2. `/api/*` は frontend の Route Handler が実行時に `BACKEND_URL`(`scripts/start.sh` が `backend.port` から設定)へ中継するため、`backend.port` を変えてもビルドし直す必要はありません。
3. 開発サーバで使う場合(`FOCARA_FRONTEND_MODE=dev scripts/start.sh`)は、bind 先のIPが `FRONTEND_ALLOWED_DEV_ORIGINS` の既定値になります。ホスト名など他の許可元が必要なら、カンマ区切りで明示してください。
4. 別端末のブラウザで `http://<IPまたはホスト名>:3800` を開きます。

認証はありません。信頼できるネットワーク(自宅LAN・Tailscale)以外には公開しないでください。

## ライセンス

[LICENSE](./LICENSE) を参照してください。
