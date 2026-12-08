"""`python -m focara.mcp`: MCP サーバーを stdio で起動する。

stdout は MCP のプロトコルに使うため、ログ・エラーは stderr に出す。
"""

from __future__ import annotations

import logging
import sys

from focara.config import ConfigError, load_config
from focara.mcp.api_client import FocaraApi
from focara.mcp.server import create_server


def main() -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    try:
        cfg = load_config()
    except ConfigError as e:
        print(f"focara MCP サーバーを起動できません: {e}", file=sys.stderr)
        sys.exit(1)
    create_server(FocaraApi(cfg.mcp_backend_url)).run("stdio")


if __name__ == "__main__":
    main()
