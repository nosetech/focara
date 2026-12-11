#!/usr/bin/env bash
# 配布版: backend・frontend・MCP(HTTP)をバックグラウンドで起動する(backend_start.sh → frontend_start.sh → mcp_start.sh を順に呼ぶ)。
# frontend・MCP の bind 先は .env の LAN_IP / TAILSCALE_IP(どちらか一方)で指定する。未指定なら 127.0.0.1。
# 127.0.0.1 以外に公開する場合は .env の MCP_AUTH_TOKEN が必須(未設定なら何も起動せず失敗する)。
set -euo pipefail
LAUNCHD_HINT="登録を解除してから実行してください"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "$DIR/lib.sh"

# .env(利用者固有の設定)を読み込んで export する
if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

load_config
resolve_frontend_host

[ -f "$ROOT/frontend/server.js" ] || { echo "frontend/server.js がありません。展開物が壊れていないか確認してください" >&2; exit 1; }
command -v node >/dev/null || { echo "node が見つかりません" >&2; exit 1; }

# どちらかが起動できない場合は、何も起動しない
for svc in backend frontend mcp; do guard_start "$svc"; done
[ -x "$ROOT/backend/.venv/bin/python" ] || { echo "backend/.venv がありません。backend で uv sync --frozen を実行してください" >&2; exit 1; }
check_mcp_config

export FOCARA_BATCH=1
"$DIR/backend_start.sh"
"$DIR/frontend_start.sh"
"$DIR/mcp_start.sh"

echo "起動しました: backend http://127.0.0.1:$BACKEND_PORT / frontend http://$FRONTEND_HOST:$FRONTEND_PORT / MCP http://$FRONTEND_HOST:$MCP_PORT$MCP_PATH"
if [ "$FRONTEND_PUBLIC" = 0 ]; then
  echo "frontend はローカルのみ(127.0.0.1)で待ち受けています。LAN/Tailscale に公開するには .env に LAN_IP か TAILSCALE_IP(と MCP_AUTH_TOKEN)を設定してください(MCP も同じ bind 先)"
fi
echo "ログ: $LOG_DIR/{backend,frontend,mcp}.log"
