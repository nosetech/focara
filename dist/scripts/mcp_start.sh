#!/usr/bin/env bash
# 配布版: MCP サーバー(Streamable HTTP)をバックグラウンドで起動する(start.sh からも呼ばれる)。
# bind 先は .env の LAN_IP / TAILSCALE_IP(どちらか一方。未指定なら 127.0.0.1)、
# 認証トークンは .env の MCP_AUTH_TOKEN。127.0.0.1 以外に公開する場合はトークンが必須。
set -euo pipefail
LAUNCHD_HINT="登録を解除してから実行してください"
# shellcheck source=/dev/null
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# .env(利用者固有の設定)を読み込んで export する
if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

load_config
resolve_frontend_host
start_mcp
# 一括起動(start.sh)からは FOCARA_BATCH=1 で呼ばれ、案内は start.sh がまとめて出す
if [ -z "${FOCARA_BATCH:-}" ]; then
  echo "起動しました: MCP http://$FRONTEND_HOST:$MCP_PORT$MCP_PATH"
  if [ "$FRONTEND_PUBLIC" = 0 ]; then
    echo "MCP はローカルのみ(127.0.0.1)で待ち受けています。LAN/Tailscale に公開するには .env に LAN_IP か TAILSCALE_IP と MCP_AUTH_TOKEN を設定してください"
  fi
  echo "ログ: $LOG_DIR/mcp.log"
fi
