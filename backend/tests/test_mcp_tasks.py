"""MCP のタスク登録ツール(create_task / create_tasks / list_projects)のテスト。

実際の focara API(ASGI + 一時 DB)を呼んで、登録内容を DB 側から確認する。
"""

import httpx
import pytest
from mcp.client import Client
from sqlalchemy.orm import Session

from focara.api.deps import get_engine
from focara.db import create_db_engine, upgrade_db
from focara.db.models import Task
from focara.main import app
from focara.mcp.api_client import FocaraApi
from focara.mcp.server import create_server

BASE = "http://focara.test"


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def engine(tmp_path):
    engine = create_db_engine(tmp_path / "focara.db")
    upgrade_db(engine)
    app.dependency_overrides[get_engine] = lambda: engine
    yield engine
    app.dependency_overrides.clear()
    engine.dispose()


async def _call(name: str, args: dict | None = None):
    api = FocaraApi(BASE, transport=httpx.ASGITransport(app=app))
    async with Client(create_server(api)) as client:
        return await client.call_tool(name, args or {})


def _text(result) -> str:
    return "\n".join(c.text for c in result.content)


@pytest.mark.anyio
async def test_create_task_registers_as_ai_inbox(engine) -> None:
    result = await _call(
        "create_task",
        {
            "title": " 歯医者 ",
            "memo": "出典: Googleカレンダー 歯医者 2026-12-05 10:00",
            "scheduled_date": "2026-12-05",
            "fixed_at": "2026-12-05T10:00:00+09:00",
            "fixed_end_at": "2026-12-05T11:00:00+09:00",
            "priority": 2,
            "estimate_minutes": 60,
        },
    )
    assert not result.is_error, _text(result)
    out = result.structured_content
    assert (out["title"], out["status"], out["source"]) == ("歯医者", "inbox", "ai")
    with Session(engine) as s:
        task = s.get(Task, out["id"])
        assert task.source == "ai"
        assert task.ai_reviewed_at is None
        assert task.status == "inbox"
        assert task.scheduled_date == "2026-12-05"
        assert task.time_slot is not None  # 予定時刻から自動で決まる
        assert task.estimate_minutes == 60


@pytest.mark.anyio
async def test_create_task_validation_errors(engine) -> None:
    # オフセットなしの日時
    result = await _call("create_task", {"title": "a", "fixed_at": "2026-12-05T10:00:00"})
    assert result.is_error
    assert "fixed_at" in _text(result)
    # 不正な日付
    assert (await _call("create_task", {"title": "a", "scheduled_date": "12/05"})).is_error
    # API 側の検証エラー(存在しないプロジェクトではなく、終了が開始より前)
    result = await _call(
        "create_task",
        {
            "title": "a",
            "fixed_at": "2026-12-05T10:00:00+09:00",
            "fixed_end_at": "2026-12-05T09:00:00+09:00",
        },
    )
    assert result.is_error
    assert "fixed_end_at" in _text(result)
    with Session(engine) as s:
        assert s.query(Task).count() == 0


@pytest.mark.anyio
async def test_create_tasks_partial_failure(engine) -> None:
    result = await _call(
        "create_tasks",
        {
            "tasks": [
                {"title": "a"},
                {"title": "b", "fixed_at": "2026-12-05T10:00:00"},  # オフセットなし
                {"title": "c", "unknown": 1},  # 未知の項目
                {"title": "d", "time_slot": "evening"},
            ]
        },
    )
    assert not result.is_error, _text(result)
    out = result.structured_content
    assert (out["created_count"], out["failed_count"]) == (2, 2)
    assert [r["ok"] for r in out["results"]] == [True, False, False, True]
    assert [r["index"] for r in out["results"]] == [0, 1, 2, 3]
    assert "fixed_at" in out["results"][1]["error"]
    assert "unknown" in out["results"][2]["error"]
    with Session(engine) as s:
        tasks = s.query(Task).order_by(Task.id).all()
        assert [t.title for t in tasks] == ["a", "d"]
        assert {t.source for t in tasks} == {"ai"}


@pytest.mark.anyio
async def test_create_tasks_api_error_is_per_item(engine) -> None:
    result = await _call(
        "create_tasks", {"tasks": [{"title": "a", "project_id": 999}, {"title": "b"}]}
    )
    out = result.structured_content
    assert [r["ok"] for r in out["results"]] == [False, True]
    assert "HTTP" in out["results"][0]["error"]


@pytest.mark.anyio
async def test_create_tasks_limits(engine) -> None:
    assert (await _call("create_tasks", {"tasks": []})).is_error
    result = await _call("create_tasks", {"tasks": [{"title": str(i)} for i in range(51)]})
    assert result.is_error
    assert "50" in _text(result)
    result = await _call("create_tasks", {"tasks": [{"title": str(i)} for i in range(50)]})
    assert result.structured_content["created_count"] == 50


@pytest.mark.anyio
async def test_list_projects(engine) -> None:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=BASE) as c:
        pid = (await c.post("/api/projects", json={"name": "家"})).json()["id"]
    result = await _call("list_projects")
    assert result.structured_content["projects"] == [
        {"id": pid, "name": "家", "description": None, "completed": False}
    ]
    out = await _call("create_task", {"title": "a", "project_id": pid})
    assert out.structured_content["project_id"] == pid


@pytest.mark.anyio
async def test_tool_schemas_and_no_delete_tools() -> None:
    api = FocaraApi(BASE, transport=httpx.ASGITransport(app=app))
    async with Client(create_server(api)) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
    assert {"create_task", "create_tasks", "list_projects"} <= set(tools)
    assert not [n for n in tools if "delete" in n or "cancel" in n]
    items = tools["create_tasks"].input_schema["properties"]["tasks"]["items"]
    assert "fixed_at" in items["properties"]
    assert "ISO 8601" in tools["create_task"].description
    assert "出典" in tools["create_task"].description


@pytest.mark.anyio
async def test_create_task_and_tasks_accept_due_date(engine) -> None:
    one = await _call("create_task", {"title": "a", "due_date": "2026-12-20"})
    assert not one.is_error, _text(one)
    assert one.structured_content["due_date"] == "2026-12-20"
    many = await _call("create_tasks", {"tasks": [{"title": "b", "due_date": "2026-12-21"}]})
    assert not many.is_error, _text(many)
    assert many.structured_content["results"][0]["task"]["due_date"] == "2026-12-21"
    with Session(engine) as s:
        assert [t.due_date for t in s.query(Task).order_by(Task.id)] == [
            "2026-12-20",
            "2026-12-21",
        ]
