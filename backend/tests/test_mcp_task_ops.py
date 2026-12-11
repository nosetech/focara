"""MCP のタスク検索・更新ツールのテスト。"""

import httpx
import pytest
from mcp.client import Client
from sqlalchemy.orm import Session

from focara.api.deps import get_engine
from focara.db import create_db_engine, upgrade_db
from focara.db.models import Habit, Task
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


def _add(engine, **kw) -> int:
    with Session(engine) as s:
        task = Task(**{"title": "t", "status": "next", **kw})
        s.add(task)
        s.commit()
        return task.id


async def _search(**args):
    result = await _call("search_tasks", args)
    assert not result.is_error, _text(result)
    return result.structured_content


@pytest.mark.anyio
async def test_search_filters(engine) -> None:
    a = _add(engine, title="歯医者", memo="100%_確認", scheduled_date="2026-12-05", source="ai")
    b = _add(engine, title="買い物", memo="歯ブラシ", scheduled_date="2026-12-10")
    c = _add(engine, title="done", status="done")

    def ids(out):
        return [t["id"] for t in out["tasks"]]

    assert ids(await _search(keyword="歯")) == [a, b]  # タイトル・メモの部分一致
    assert ids(await _search(keyword="100%_")) == [a]  # ワイルドカードは文字扱い
    assert ids(await _search(keyword="%")) == [a]
    assert ids(await _search(status="done")) == [c]
    assert ids(await _search(source="ai")) == [a]
    assert ids(await _search(scheduled_from="2026-12-06")) == [b]
    assert ids(await _search(scheduled_to="2026-12-05")) == [a]
    assert ids(await _search(scheduled_from="2026-12-05", scheduled_to="2026-12-10")) == [a, b]


@pytest.mark.anyio
async def test_search_project_name_and_minimal_fields(engine) -> None:
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as c:
        pid = (await c.post("/api/projects", json={"name": "家"})).json()["id"]
    tid = _add(engine, project_id=pid, memo="長いメモ")
    out = await _search(project_id=pid)
    task = out["tasks"][0]
    assert task["id"] == tid and task["project_name"] == "家"
    assert "memo" not in task
    assert out["truncated"] is False


@pytest.mark.anyio
async def test_search_limit_truncated(engine) -> None:
    for i in range(3):
        _add(engine, title=f"t{i}")
    out = await _search(limit=2)
    assert out["count"] == 2 and out["truncated"] is True
    out = await _search(limit=3)
    assert out["count"] == 3 and out["truncated"] is False
    assert (await _call("search_tasks", {"limit": 201})).is_error
    assert (await _call("search_tasks", {"limit": 0})).is_error


@pytest.mark.anyio
async def test_get_task_and_not_found(engine) -> None:
    tid = _add(engine, memo="全文メモ")
    result = await _call("get_task", {"task_id": tid})
    assert result.structured_content["memo"] == "全文メモ"
    assert result.structured_content["updated_at"]
    missing = await _call("get_task", {"task_id": 999})
    assert missing.is_error and "404" in _text(missing)


@pytest.mark.anyio
async def test_update_task_partial_and_clear(engine) -> None:
    tid = _add(engine, title="旧", memo="m", priority=1, source="user")
    result = await _call("update_task", {"task_id": tid, "title": "新", "estimate_minutes": 30})
    assert not result.is_error, _text(result)
    with Session(engine) as s:
        t = s.get(Task, tid)
        assert (t.title, t.memo, t.priority, t.estimate_minutes) == ("新", "m", 1, 30)
        assert t.source == "user"
    result = await _call("update_task", {"task_id": tid, "clear_fields": ["memo", "priority"]})
    assert not result.is_error, _text(result)
    with Session(engine) as s:
        t = s.get(Task, tid)
        assert t.memo is None and t.priority is None and t.title == "新"


@pytest.mark.anyio
async def test_update_task_validation_errors(engine) -> None:
    tid = _add(engine)
    assert (await _call("update_task", {"task_id": tid})).is_error  # 項目なし
    assert (await _call("update_task", {"task_id": tid, "time_slot": "noon"})).is_error
    both = await _call("update_task", {"task_id": tid, "memo": "a", "clear_fields": ["memo"]})
    assert both.is_error
    # 予定時刻と食い違う枠は API が 422
    bad = await _call(
        "update_task",
        {"task_id": tid, "fixed_at": "2026-12-05T10:00:00+09:00", "time_slot": "evening"},
    )
    assert bad.is_error and "422" in _text(bad)
    assert (await _call("update_task", {"task_id": 999, "memo": "a"})).is_error


@pytest.mark.anyio
async def test_update_habit_child_rejects_title_and_date(engine) -> None:
    with Session(engine) as s:
        habit = Habit(
            title="習慣", recurrence_type="weekly", recurrence_weekdays=1, start_date="2026-12-01"
        )
        s.add(habit)
        s.flush()
        child = Task(title="子", status="next", habit_id=habit.id, scheduled_date="2026-12-05")
        s.add(child)
        s.commit()
        tid = child.id
    for args in (
        {"title": "x"},
        {"scheduled_date": "2026-12-06"},
        {"clear_fields": ["scheduled_date"]},
    ):
        result = await _call("update_task", {"task_id": tid, **args})
        assert result.is_error and "習慣" in _text(result)
    ok = await _call("update_task", {"task_id": tid, "memo": "メモ"})
    assert not ok.is_error, _text(ok)
    with Session(engine) as s:
        t = s.get(Task, tid)
        assert (t.title, t.scheduled_date, t.memo) == ("子", "2026-12-05", "メモ")


@pytest.mark.anyio
async def test_transition_task(engine) -> None:
    tid = _add(engine, status="inbox")
    out = await _call("transition_task", {"task_id": tid, "status": "someday"})
    assert out.structured_content["status"] == "someday"
    # waiting は条件が必須
    assert (await _call("transition_task", {"task_id": tid, "status": "waiting"})).is_error
    out = await _call(
        "transition_task", {"task_id": tid, "status": "waiting", "wait_condition": "返信待ち"}
    )
    assert out.structured_content["wait_condition"] == "返信待ち"
    # waiting 以外に待ち条件は指定できない
    assert (
        await _call(
            "transition_task",
            {"task_id": tid, "status": "next", "wait_until": "2026-12-05T10:00:00+09:00"},
        )
    ).is_error
    # inbox へは戻せない・不正なステータス
    assert (await _call("transition_task", {"task_id": tid, "status": "inbox"})).is_error
    done = await _call("transition_task", {"task_id": tid, "status": "done"})
    assert done.structured_content["status"] == "done"


@pytest.mark.anyio
async def test_no_delete_tool() -> None:
    api = FocaraApi(BASE, transport=httpx.ASGITransport(app=app))
    async with Client(create_server(api)) as client:
        names = {t.name for t in (await client.list_tools()).tools}
    assert {"search_tasks", "get_task", "update_task", "transition_task"} <= names
    assert not [n for n in names if "delete" in n or "remove" in n]


@pytest.mark.anyio
async def test_update_task_sets_and_clears_due_date(engine) -> None:
    tid = _add(engine)
    result = await _call("update_task", {"task_id": tid, "due_date": "2026-12-20"})
    assert not result.is_error, _text(result)
    assert result.structured_content["due_date"] == "2026-12-20"
    assert (await _search())["tasks"][0]["due_date"] == "2026-12-20"
    cleared = await _call("update_task", {"task_id": tid, "clear_fields": ["due_date"]})
    assert not cleared.is_error, _text(cleared)
    assert cleared.structured_content["due_date"] is None


@pytest.mark.anyio
async def test_update_habit_child_due_date_is_allowed(engine) -> None:
    with Session(engine) as s:
        habit = Habit(
            title="習慣", recurrence_type="weekly", recurrence_weekdays=1, start_date="2026-12-01"
        )
        s.add(habit)
        s.commit()
        habit_id = habit.id
    tid = _add(engine, habit_id=habit_id, scheduled_date="2026-12-05")
    result = await _call("update_task", {"task_id": tid, "due_date": "2026-12-20"})
    assert not result.is_error, _text(result)
    assert result.structured_content["due_date"] == "2026-12-20"
