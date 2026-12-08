"""MCP ツール。

ツールは用途ごとにモジュールを分け、各モジュールに `register(server, api)` を置いて
`TOOL_MODULES` に追加する。ツールの実装ルール:

- API は `api`(`FocaraApi`)経由で呼ぶ。DB や backend の内部モジュールを直接使わない。
- 入力は型注釈(必要なら `Annotated[..., Field(description=...)]`)で、出力は pydantic モデルの
  戻り値型で宣言する(MCP の入出力スキーマになる)。ツールの説明は docstring に書く。
- API のエラー・接続失敗は `FocaraApiError` として送出されるので、ツール側で握りつぶさない
  (メッセージが AI にそのまま返る)。ツール独自の検証エラーも `ToolError` で送出する。
"""

from __future__ import annotations

from typing import Protocol

from mcp.server.mcpserver import MCPServer

from focara.mcp.api_client import FocaraApi
from focara.mcp.tools import ping, task_ops, tasks


class ToolModule(Protocol):
    def register(self, server: MCPServer, api: FocaraApi) -> None: ...


TOOL_MODULES: tuple[ToolModule, ...] = (ping, tasks, task_ops)
