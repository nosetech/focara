"""focara の MCP サーバー。

MCP クライアント(Claude Desktop / Claude Code / Codex など)から focara のタスクを操作する。
focara の REST API(`/api/*`)を呼ぶ薄いプロセスで、DB には直接アクセスしない
(ビジネスルールを API 側に一本化する)。起動は `uv run python -m focara.mcp`(stdio)。
"""

from importlib.metadata import PackageNotFoundError, version


def package_version() -> str:
    """focara パッケージのバージョン(MCP サーバーのバージョンとして使う)。"""
    try:
        return version("focara")
    except PackageNotFoundError:
        return "unknown"
