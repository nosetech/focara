#!/usr/bin/env bash
# MCP サーバー(Streamable HTTP)をバックグラウンドで起動する(start.sh からも呼ばれる)。
# bind 先は LAN_IP / TAILSCALE_IP(どちらか一方。未指定なら 127.0.0.1)、認証トークンは MCP_AUTH_TOKEN。
# 127.0.0.1 以外に公開する場合は MCP_AUTH_TOKEN が必須。
# ps 上のプロセス名は MCP_PROCESS_NAME(既定 focara-mcp。空文字なら変更しない)。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_config
resolve_frontend_host
start_mcp
# 一括起動(start.sh)からは FOCARA_BATCH=1 で呼ばれ、案内は start.sh がまとめて出す
if [ -z "${FOCARA_BATCH:-}" ]; then
  echo "起動しました: MCP http://$FRONTEND_HOST:$MCP_PORT$MCP_PATH"
  if [ "$FRONTEND_PUBLIC" = 0 ]; then
    echo "MCP はローカルのみ(127.0.0.1)で待ち受けています。LAN/Tailscale に公開するには LAN_IP か TAILSCALE_IP と MCP_AUTH_TOKEN を指定してください"
  fi
  echo "ログ: $LOG_DIR/mcp.log"
fi
