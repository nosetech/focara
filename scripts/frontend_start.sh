#!/usr/bin/env bash
# frontend をバックグラウンドで起動する。
#   FOCARA_FRONTEND_MODE=start(既定。未ビルドなら build する) | dev
# bind 先は LAN_IP / TAILSCALE_IP(どちらか一方)で指定する。未指定なら 127.0.0.1。
# ps 上のプロセス名は FRONTEND_PROCESS_NAME(既定 focara-frontend。空文字なら変更しない)。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_config
resolve_frontend_host
resolve_frontend_mode
guard_start frontend
mkdir -p "$LOG_DIR"
ensure_frontend_build

# BACKEND_URL は /api/* の中継先。backend は常に 127.0.0.1
# 開発サーバは bind 先を許可オリジンの既定にする(未指定だと /_next/* が403になる)
DEV_ORIGINS="${FRONTEND_ALLOWED_DEV_ORIGINS:-}"
if [ -z "$DEV_ORIGINS" ] && [ "$FRONTEND_PUBLIC" = 1 ]; then DEV_ORIGINS="$FRONTEND_HOST"; fi

# & はコマンド単体に掛ける(cd && ... のリストに掛けると $! が bash の PID になる)
(
  cd "$ROOT/frontend"
  # ビルド(ensure_frontend_build)には渡さず、サーバーの起動にだけ渡す
  unset PROCESS_TITLE_SUFFIX
  # PID ファイルにはサーバー自身の PID を書く。npm run は子プロセスとしてサーバーを起こし、
  # npm は改名されないため、node で next を直接起動する(service.sh の plist と同じ方式)。
  # プロセス名のスクリプトは NODE_OPTIONS ではなく引数で渡す(set_process_title.cjs 参照)。
  # PROCESS_TITLE が空なら set_process_title.cjs は何もしない。
  if [ "$MODE" = start ]; then export NODE_ENV=production; fi
  FRONTEND_ALLOWED_DEV_ORIGINS="$DEV_ORIGINS" FRONTEND_HOST="$FRONTEND_HOST" FRONTEND_PORT="$FRONTEND_PORT" \
    BACKEND_URL="http://127.0.0.1:$BACKEND_PORT" \
    PROCESS_TITLE="$(frontend_process_name)" \
    nohup node --require "$ROOT/frontend/scripts/set_process_title.cjs" \
      node_modules/next/dist/bin/next "$MODE" -H "$FRONTEND_HOST" -p "$FRONTEND_PORT" \
      >>"$LOG_DIR/frontend.log" 2>&1 &
  echo $! >"$(pid_file frontend)"
)

# 一括起動(start.sh)からは FOCARA_BATCH=1 で呼ばれ、案内は start.sh がまとめて出す
if [ -z "${FOCARA_BATCH:-}" ]; then
  echo "起動しました: frontend http://$FRONTEND_HOST:$FRONTEND_PORT"
  if [ "$FRONTEND_PUBLIC" = 0 ]; then
    echo "frontend はローカルのみ(127.0.0.1)で待ち受けています。LAN/Tailscale に公開するには LAN_IP か TAILSCALE_IP を指定してください"
  fi
  echo "ログ: $LOG_DIR/frontend.log"
fi
