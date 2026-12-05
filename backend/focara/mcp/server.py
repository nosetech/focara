"""MCP サーバーの組み立て。"""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer

from focara.mcp import package_version
from focara.mcp.api_client import FocaraApi
from focara.mcp.tools import TOOL_MODULES

SERVER_NAME = "focara"

INSTRUCTIONS = (
    "focara(個人用タスク管理)のタスクを操作するツール群です。"
    "ツールは focara の REST API を呼びます。エラー結果のメッセージには、"
    "直すべき入力項目や接続先の確認方法が書かれているので、読んで対処してください。"
)


def create_server(api: FocaraApi) -> MCPServer:
    """ツールを登録した MCP サーバーを返す。

    ツールは `focara.mcp.tools` の各モジュールが登録する。
    """
    server = MCPServer(SERVER_NAME, version=package_version(), instructions=INSTRUCTIONS)
    for module in TOOL_MODULES:
        module.register(server, api)
    return server
