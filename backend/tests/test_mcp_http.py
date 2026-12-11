"""MCP サーバーの Streamable HTTP(認証・bind 先・Host 検証・stdio の後方互換)のテスト。"""

import httpx
import pytest
from mcp.client import Client
from mcp.client.streamable_http import streamable_http_client

from focara.config import Config, ConfigError, parse_config
from focara.mcp.api_client import FocaraApi
from focara.mcp.http import HttpBind, create_http_app, resolve_bind
from focara.mcp.server import create_server

TOKEN = "s3cret-token"
INIT = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-06-18",
        "capabilities": {},
        "clientInfo": {"name": "t", "version": "0"},
    },
}
HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def _app(token: str | None = TOKEN, host: str = "127.0.0.1"):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"status": "ok", "version": "0"})

    api = FocaraApi("http://focara.test", transport=httpx.MockTransport(handler))
    return create_http_app(create_server(api), Config(), HttpBind(host, token))


# --- resolve_bind ---


def test_bind_default_is_local_without_token() -> None:
    assert resolve_bind({}) == HttpBind("127.0.0.1", None)


def test_bind_lan_or_tailscale_with_token() -> None:
    assert resolve_bind({"LAN_IP": "192.168.1.5", "MCP_AUTH_TOKEN": "x"}).host == "192.168.1.5"
    assert resolve_bind({"TAILSCALE_IP": "100.1.2.3", "MCP_AUTH_TOKEN": "x"}).host == "100.1.2.3"


def test_bind_both_ips_rejected() -> None:
    with pytest.raises(ConfigError, match="同時に指定できません"):
        resolve_bind({"LAN_IP": "192.168.1.5", "TAILSCALE_IP": "100.1.2.3", "MCP_AUTH_TOKEN": "x"})


@pytest.mark.parametrize("key", ["LAN_IP", "TAILSCALE_IP"])
def test_bind_public_without_token_rejected(key: str) -> None:
    with pytest.raises(ConfigError, match="MCP_AUTH_TOKEN"):
        resolve_bind({key: "100.1.2.3"})
    with pytest.raises(ConfigError, match="MCP_AUTH_TOKEN"):
        resolve_bind({key: "100.1.2.3", "MCP_AUTH_TOKEN": "  "})


def test_bind_wildcard_rejected() -> None:
    with pytest.raises(ConfigError, match="0.0.0.0"):
        resolve_bind({"LAN_IP": "0.0.0.0", "MCP_AUTH_TOKEN": "x"})


# --- 設定 ---


def test_http_config_defaults_and_override() -> None:
    cfg = parse_config(None)
    assert (cfg.mcp.http.port, cfg.mcp.http.path) == (8900, "/mcp")
    cfg = parse_config({"mcp": {"http": {"port": 9001, "path": "/m/"}}})
    assert (cfg.mcp.http.port, cfg.mcp.http.path) == (9001, "/m")


@pytest.mark.parametrize(
    "raw",
    [
        {"mcp": {"http": {"port": 8800}}},  # backend と重複
        {"mcp": {"http": {"port": 3800}}},  # frontend と重複
        {"backend": {"port": 8900}},  # mcp.http 既定と重複
        {"mcp": {"http": {"port": 0}}},
        {"mcp": {"http": {"path": "mcp"}}},
        {"mcp": {"http": {"path": "/"}}},
        {"mcp": {"http": {"path": "/a b"}}},
        {"mcp": {"http": {"unknown": 1}}},
        {"mcp": {"http": "x"}},
    ],
)
def test_http_config_invalid(raw: dict) -> None:
    with pytest.raises(ConfigError):
        parse_config(raw)


# --- 認証・Host 検証 ---


async def _post(app, headers: dict, path: str = "/mcp", host: str = "127.0.0.1:8900"):
    transport = httpx.ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=transport, base_url=f"http://{host}") as c:
            return await c.post(path, json=INIT, headers={**HEADERS, **headers})


@pytest.mark.anyio
async def test_no_token_is_401() -> None:
    r = await _post(_app(), {})
    assert r.status_code == 401
    assert TOKEN not in r.text


@pytest.mark.anyio
@pytest.mark.parametrize("auth", ["Bearer wrong", f"Basic {TOKEN}", TOKEN, "Bearer "])
async def test_bad_token_is_401(auth: str) -> None:
    r = await _post(_app(), {"Authorization": auth})
    assert r.status_code == 401


@pytest.mark.anyio
async def test_valid_token_succeeds() -> None:
    r = await _post(_app(), {"Authorization": f"Bearer {TOKEN}"})
    assert r.status_code == 200


@pytest.mark.anyio
async def test_foreign_host_rejected() -> None:
    r = await _post(_app(), {"Authorization": f"Bearer {TOKEN}"}, host="evil.example:8900")
    assert r.status_code in (400, 421)


@pytest.mark.anyio
async def test_bind_ip_host_allowed() -> None:
    app = _app(host="100.1.2.3")
    r = await _post(app, {"Authorization": f"Bearer {TOKEN}"}, host="100.1.2.3:8900")
    assert r.status_code == 200


@pytest.mark.anyio
async def test_tools_usable_over_http() -> None:
    app = _app()
    transport = httpx.ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        http = httpx.AsyncClient(
            transport=transport,
            base_url="http://127.0.0.1:8900",
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
        async with http:
            async with Client(
                streamable_http_client("http://127.0.0.1:8900/mcp", http_client=http)
            ) as client:
                result = await client.call_tool("ping", {})
    assert "ok" in "\n".join(c.text for c in result.content)


def test_main_http_refuses_public_bind_without_token(monkeypatch, capsys, tmp_path) -> None:
    from focara.mcp.__main__ import main

    cfg = tmp_path / "config.yaml"
    cfg.write_text("{}\n")
    monkeypatch.setenv("FOCARA_CONFIG", str(cfg))
    monkeypatch.setenv("TAILSCALE_IP", "100.1.2.3")
    monkeypatch.delenv("LAN_IP", raising=False)
    monkeypatch.delenv("MCP_AUTH_TOKEN", raising=False)
    with pytest.raises(SystemExit) as e:
        main(["--transport", "http"])
    assert e.value.code == 1
    assert "MCP_AUTH_TOKEN" in capsys.readouterr().err
