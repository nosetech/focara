"""MCP サーバーから focara API を呼ぶ HTTP クライアント。

API のエラー(4xx/5xx)や接続失敗は `FocaraApiError` にして送出する。`FocaraApiError` は
MCP の `ToolError` なので、ツールから送出するとメッセージがそのまま AI に返る
(`is_error` の結果になる)。メッセージは AI が読んで入力を直せるように、検証エラーの内容を含める。
"""

from __future__ import annotations

from typing import Any

import httpx
from mcp.server.mcpserver.exceptions import ToolError

DEFAULT_TIMEOUT_SECONDS = 30.0

_STATUS_HINTS = {
    400: "リクエストが不正です。",
    404: "対象が見つかりません。ID が正しいか確認してください。",
    409: "現在の状態では実行できません。対象の最新の状態を取得してから操作してください。",
    422: "入力内容が不正です。次の項目を直して再実行してください。",
}


class FocaraApiError(ToolError):
    """focara API の呼び出しに失敗した(エラー応答・接続失敗)。"""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def _format_validation_errors(errors: list[Any]) -> list[str]:
    lines = []
    for err in errors:
        if not isinstance(err, dict):
            lines.append(f"- {err}")
            continue
        loc = err.get("loc")
        # FastAPI の loc は ["body", "title"] のような形。先頭の body/query/path は省く
        parts = [str(p) for p in loc] if isinstance(loc, list | tuple) else []
        if parts and parts[0] in ("body", "query", "path"):
            parts = parts[1:]
        field = ".".join(parts) or "(全体)"
        lines.append(f"- {field}: {err.get('msg', err)}")
    return lines


def _error_message(response: httpx.Response) -> str:
    request = response.request
    head = f"focara API がエラーを返しました(HTTP {response.status_code} {request.method} "
    head += f"{request.url.path})。"
    if response.status_code >= 500:
        hint = "focara の内部エラーです。backend のログを確認してください。"
    else:
        hint = _STATUS_HINTS.get(response.status_code, "")
    lines = [head + hint]
    try:
        body = response.json()
    except ValueError:
        body = None
    detail = body.get("detail") if isinstance(body, dict) else None
    if isinstance(detail, list):
        lines += _format_validation_errors(detail)
    elif detail is not None:
        lines.append(f"詳細: {detail}")
    elif response.text.strip():
        lines.append(f"詳細: {response.text.strip()[:500]}")
    return "\n".join(lines)


class FocaraApi:
    """focara API の呼び出し口。ツールはこれを経由して API を呼ぶ。

    `transport` はテストで API をスタブにするために差し替える(`httpx.MockTransport` 等)。
    """

    def __init__(
        self,
        base_url: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._transport = transport
        self._timeout = timeout

    async def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json: Any = None,
    ) -> Any:
        """API を呼び、成功時は JSON(本文が無ければ None)を返す。失敗は FocaraApiError。"""
        try:
            async with httpx.AsyncClient(
                base_url=self.base_url, transport=self._transport, timeout=self._timeout
            ) as client:
                response = await client.request(method, path, params=params, json=json)
        except httpx.TimeoutException as e:
            raise FocaraApiError(
                f"focara API({self.base_url})の応答がタイムアウトしました"
                f"({method} {path})。時間をおいて再実行してください: {e!r}"
            ) from e
        except httpx.RequestError as e:
            raise FocaraApiError(
                f"focara API({self.base_url})に接続できません。focara の backend が起動しているか、"
                f"config.yaml の mcp.backend_url が正しいか確認してください: {e!r}"
            ) from e
        if response.is_error:
            raise FocaraApiError(_error_message(response), response.status_code)
        if not response.content:
            return None
        try:
            return response.json()
        except ValueError as e:
            raise FocaraApiError(
                f"focara API の応答を JSON として解釈できません({method} {path})。"
                f"mcp.backend_url が focara の backend を指しているか確認してください。"
            ) from e

    async def get(self, path: str, *, params: dict[str, Any] | None = None) -> Any:
        return await self.request("GET", path, params=params)

    async def post(self, path: str, *, json: Any = None) -> Any:
        return await self.request("POST", path, json=json)

    async def patch(self, path: str, *, json: Any = None) -> Any:
        return await self.request("PATCH", path, json=json)

    async def delete(self, path: str) -> Any:
        return await self.request("DELETE", path)
