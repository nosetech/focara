"""MCP サーバー(focara.mcp)のテスト。API はスタブ(httpx.MockTransport / ASGI)にする。"""

import json
import sys
from pathlib import Path

import httpx
import pytest
from mcp.client import Client
from mcp.client.stdio import StdioServerParameters

from focara.api.deps import get_config
from focara.config import Config
from focara.main import app
from focara.mcp import package_version
from focara.mcp.api_client import FocaraApi, FocaraApiError
from focara.mcp.server import create_server

BASE = "http://focara.test"


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def _mock_api(handler) -> FocaraApi:
    return FocaraApi(BASE, transport=httpx.MockTransport(handler))


async def _call(api: FocaraApi, name: str, args: dict | None = None):
    async with Client(create_server(api)) as client:
        return await client.call_tool(name, args or {})


def _text(result) -> str:
    return "\n".join(c.text for c in result.content)


@pytest.mark.anyio
async def test_list_tools_has_ping_with_schema() -> None:
    async with Client(create_server(_mock_api(lambda r: httpx.Response(200)))) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
    assert "ping" in tools
    schema = tools["ping"].output_schema
    assert schema is not None
    assert set(schema["required"]) == {"status", "api_version", "mcp_server_version", "backend_url"}


@pytest.mark.anyio
async def test_ping_against_real_api() -> None:
    """実際の focara API(ASGI)を呼んで疎通・バージョンを返す。"""
    app.dependency_overrides[get_config] = lambda: Config()
    try:
        api = FocaraApi(BASE, transport=httpx.ASGITransport(app=app))
        result = await _call(api, "ping")
    finally:
        app.dependency_overrides.clear()
    assert not result.is_error
    assert result.structured_content == {
        "status": "ok",
        "api_version": package_version(),
        "mcp_server_version": package_version(),
        "backend_url": BASE,
    }


@pytest.mark.anyio
async def test_connect_error_is_readable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    result = await _call(_mock_api(handler), "ping")
    assert result.is_error
    text = _text(result)
    assert "に接続できません" in text
    assert BASE in text
    assert "mcp.backend_url" in text


@pytest.mark.anyio
async def test_timeout_is_readable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    result = await _call(_mock_api(handler), "ping")
    assert result.is_error
    assert "タイムアウト" in _text(result)


@pytest.mark.anyio
async def test_server_error_is_readable() -> None:
    result = await _call(_mock_api(lambda r: httpx.Response(500, text="boom")), "ping")
    assert result.is_error
    text = _text(result)
    assert "HTTP 500 GET /api/health" in text
    assert "backend のログ" in text
    assert "boom" in text


@pytest.mark.anyio
async def test_validation_error_lists_fields() -> None:
    detail = [
        {"loc": ["body", "title"], "msg": "Field required", "type": "missing"},
        {"loc": ["query", "limit"], "msg": "Input should be a valid integer", "type": "x"},
    ]
    api = _mock_api(lambda r: httpx.Response(422, json={"detail": detail}))
    with pytest.raises(FocaraApiError) as exc_info:
        await api.post("/api/tasks", json={})
    err = exc_info.value
    assert err.status_code == 422
    msg = str(err)
    assert "HTTP 422 POST /api/tasks" in msg
    assert "- title: Field required" in msg
    assert "- limit: Input should be a valid integer" in msg


@pytest.mark.anyio
async def test_string_detail_and_hint() -> None:
    api = _mock_api(lambda r: httpx.Response(409, json={"detail": "すでに完了しています"}))
    with pytest.raises(FocaraApiError, match="詳細: すでに完了しています") as exc_info:
        await api.patch("/api/tasks/1", json={"status": "done"})
    assert "現在の状態では実行できません" in str(exc_info.value)


@pytest.mark.anyio
async def test_success_body_handling() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/empty":
            return httpx.Response(204)
        if request.url.path == "/html":
            return httpx.Response(200, text="<html></html>")
        return httpx.Response(200, json={"q": request.url.params.get("q")})

    api = _mock_api(handler)
    assert await api.get("/json", params={"q": "x"}) == {"q": "x"}
    assert await api.delete("/empty") is None
    with pytest.raises(FocaraApiError, match="JSON として解釈できません"):
        await api.get("/html")


@pytest.mark.anyio
async def test_stdio_server_starts_and_answers_ping(tmp_path: Path) -> None:
    """`python -m focara.mcp` を stdio で起動し、MCP クライアントから ping を呼べる。"""
    config = tmp_path / "config.yaml"
    # 接続できない接続先にして、設定が読まれていることとエラー変換を確認する
    config.write_text("mcp:\n  backend_url: http://127.0.0.1:9/\n")
    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "focara.mcp"],
        env={"FOCARA_CONFIG": str(config)},
        cwd=str(Path(__file__).parents[1]),
    )
    async with Client(params) as client:
        names = [t.name for t in (await client.list_tools()).tools]
        result = await client.call_tool("ping", {})
    assert "ping" in names
    assert result.is_error
    assert "focara API(http://127.0.0.1:9)に接続できません" in _text(result)


def test_stdio_server_rejects_invalid_config(tmp_path: Path) -> None:
    import subprocess

    config = tmp_path / "config.yaml"
    config.write_text(json.dumps({"mcp": {"backend_url": "ftp://example"}}))
    proc = subprocess.run(
        [sys.executable, "-m", "focara.mcp"],
        env={"FOCARA_CONFIG": str(config), "PATH": "/usr/bin:/bin"},
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 1
    assert "mcp.backend_url" in proc.stderr
    assert proc.stdout == ""
