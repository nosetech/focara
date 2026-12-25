"""MCP サーバーの組み立て。"""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer

from focara.mcp import package_version
from focara.mcp.api_client import FocaraApi
from focara.mcp.skill_catalog import create_skills_extension, load_catalog, register_skill_resources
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
    catalog = load_catalog()
    server = MCPServer(
        SERVER_NAME,
        version=package_version(),
        instructions=INSTRUCTIONS,
        extensions=[create_skills_extension(catalog)],
    )
    register_skill_resources(server, catalog)
    for module in TOOL_MODULES:
        module.register(server, api)
    return server
