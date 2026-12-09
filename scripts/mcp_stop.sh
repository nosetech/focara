#!/usr/bin/env bash
# MCP サーバーを停止する(起動していなければ失敗終了する)。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_config
stop_service mcp
