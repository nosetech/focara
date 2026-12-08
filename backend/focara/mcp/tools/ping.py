"""動作確認用のツール。"""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer
from pydantic import BaseModel, Field

from focara.mcp import package_version
from focara.mcp.api_client import FocaraApi


class PingResult(BaseModel):
    status: str = Field(description="focara API の状態(正常なら ok)")
    api_version: str = Field(description="接続先の focara(backend)のバージョン")
    mcp_server_version: str = Field(description="この MCP サーバーのバージョン")
    backend_url: str = Field(description="接続先の focara API の URL")


def register(server: MCPServer, api: FocaraApi) -> None:
    @server.tool()
    async def ping() -> PingResult:
        """focara API への疎通とバージョンを確認する。接続できないときはエラーになる。"""
        health = await api.get("/api/health")
        config = await api.get("/api/config")
        return PingResult(
            status=str(health.get("status", "unknown")) if isinstance(health, dict) else "unknown",
            api_version=str(config.get("version", "unknown"))
            if isinstance(config, dict)
            else "unknown",
            mcp_server_version=package_version(),
            backend_url=api.base_url,
        )
