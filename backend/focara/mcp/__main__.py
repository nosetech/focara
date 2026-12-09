"""`python -m focara.mcp [--transport stdio|http]`: MCP サーバーを起動する。

既定は stdio。stdout は MCP のプロトコルに使うため、ログ・エラーは stderr に出す。
`--transport http` は Streamable HTTP で待ち受ける(`focara.mcp.http` 参照)。
"""

from __future__ import annotations

import argparse
import logging
import sys

from focara.config import ConfigError, load_config
from focara.mcp.api_client import FocaraApi
from focara.mcp.server import create_server


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m focara.mcp")
    parser.add_argument("--transport", choices=["stdio", "http"], default="stdio")
    args = parser.parse_args(argv)

    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    try:
        cfg = load_config()
        server = create_server(FocaraApi(cfg.mcp_backend_url))
        if args.transport == "http":
            from focara.mcp.http import (
                DEFAULT_PROCESS_NAME,
                PROCESS_NAME_ENV,
                resolve_bind,
                run_http,
            )
            from focara.process_title import apply_process_name

            bind = resolve_bind()
            apply_process_name(PROCESS_NAME_ENV, DEFAULT_PROCESS_NAME)
            run_http(server, cfg, bind)
            return
    except ConfigError as e:
        print(f"focara MCP サーバーを起動できません: {e}", file=sys.stderr)
        sys.exit(1)
    server.run("stdio")


if __name__ == "__main__":
    main()
