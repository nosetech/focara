"""MCP サーバーの Streamable HTTP 起動(`python -m focara.mcp --transport http`)。

bind 先は frontend と同じく環境変数 LAN_IP / TAILSCALE_IP(どちらか一方)で決める。
未指定は 127.0.0.1、両方指定はエラー、0.0.0.0 は使わない。認証は環境変数 MCP_AUTH_TOKEN の
Bearer トークン。トークン未設定で 127.0.0.1 以外に bind する場合は起動エラーにする。
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass

from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.applications import Starlette

from focara.config import Config, ConfigError
from focara.mcp.auth import BearerAuthMiddleware

LOCAL_HOST = "127.0.0.1"
PROCESS_NAME_ENV = "MCP_PROCESS_NAME"
DEFAULT_PROCESS_NAME = "focara-mcp"


@dataclass(frozen=True)
class HttpBind:
    host: str
    token: str | None

    @property
    def public(self) -> bool:
        return self.host != LOCAL_HOST


def resolve_bind(env: Mapping[str, str] | None = None) -> HttpBind:
    """環境変数から bind 先とトークンを決める。不正な組み合わせは ConfigError。"""
    env = os.environ if env is None else env
    lan = env.get("LAN_IP", "").strip()
    ts = env.get("TAILSCALE_IP", "").strip()
    if lan and ts:
        raise ConfigError(
            "LAN_IP と TAILSCALE_IP は同時に指定できません。どちらか一方だけを指定してください"
        )
    host = lan or ts or LOCAL_HOST
    if host in ("0.0.0.0", "::"):  # noqa: S104  拒否するための比較
        raise ConfigError(
            "0.0.0.0 には bind できません。LAN_IP / TAILSCALE_IP に具体的なIPを指定してください"
        )
    token = env.get("MCP_AUTH_TOKEN", "").strip() or None
    if host != LOCAL_HOST and token is None:
        raise ConfigError(
            f"{host} に公開するには認証トークン MCP_AUTH_TOKEN の設定が必要です"
            "(未設定のまま LAN/Tailscale に公開することはできません)"
        )
    return HttpBind(host=host, token=token)


def create_http_app(server: MCPServer, cfg: Config, bind: HttpBind) -> Starlette:
    """認証・Host/Origin 検証つきの Streamable HTTP の ASGI アプリを返す(stateless)。"""
    port = cfg.mcp.http.port
    hosts = {LOCAL_HOST, "localhost", bind.host}
    allowed_hosts = [h for name in hosts for h in (name, f"{name}:{port}")]
    allowed_origins = [f"http://{h}" for h in allowed_hosts]
    app = server.streamable_http_app(
        streamable_http_path=cfg.mcp.http.path,
        stateless_http=True,
        host=bind.host,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=allowed_hosts,
            allowed_origins=allowed_origins,
        ),
    )
    app.add_middleware(BearerAuthMiddleware, token=bind.token)
    return app


def run_http(server: MCPServer, cfg: Config, bind: HttpBind) -> None:
    import uvicorn

    app = create_http_app(server, cfg, bind)
    uvicorn.run(app, host=bind.host, port=cfg.mcp.http.port, log_level="warning")
