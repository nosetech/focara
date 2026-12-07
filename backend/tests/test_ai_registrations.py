from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from focara.api.deps import get_engine
from focara.db import create_db_engine, upgrade_db
from focara.db.models import Habit, Task, TaskLog
from focara.main import app


@pytest.fixture
def engine(tmp_path):
    engine = create_db_engine(tmp_path / "focara.db")
    upgrade_db(engine)
    app.dependency_overrides[get_engine] = lambda: engine
    yield engine
    app.dependency_overrides.clear()
    engine.dispose()


@pytest.fixture
def client(engine):
    return TestClient(app)


def _ai(client, title="t", **kw) -> int:
    return client.post("/api/tasks", json={"title": title, "source": "ai", **kw}).json()["id"]


def _results(res) -> dict:
    assert res.status_code == 200
    return {r["task_id"]: r for r in res.json()["results"]}


def test_list_only_unreviewed_ai_newest_first(client, engine):
    a = _ai(client, "a")
    b = _ai(client, "b")
    client.post("/api/tasks", json={"title": "user"})
    done = _ai(client, "done")
    client.post("/api/ai/registrations/review", json={"task_ids": [done]})
    with Session(engine) as s:
        s.get(Task, a).created_at = datetime(2026, 1, 1, tzinfo=UTC)
        s.commit()
    body = client.get("/api/ai/registrations").json()
    assert [t["id"] for t in body["items"]] == [b, a]
    assert body["unreviewed_count"] == 2


def test_list_filters(client, engine):
    a = _ai(client, "a")
    b = _ai(client, "b")
    client.patch(f"/api/tasks/{b}", json={"status": "next"})
    with Session(engine) as s:
        s.get(Task, a).created_at = datetime(2026, 1, 1, tzinfo=UTC)
        s.commit()
    ids = lambda q: [t["id"] for t in client.get("/api/ai/registrations", params=q).json()["items"]]  # noqa: E731
    assert ids({"status": "inbox"}) == [a]
    assert ids({"registered_from": "2026-06-01T00:00:00Z"}) == [b]
    assert ids({"registered_to": "2026-06-01T00:00:00Z"}) == [a]
    # 絞り込んでもバッジ用の総数は変わらない
    res = client.get("/api/ai/registrations", params={"status": "inbox"}).json()
    assert res["unreviewed_count"] == 2
    assert client.get("/api/ai/registrations", params={"status": "bad"}).status_code == 422


def test_count(client):
    assert client.get("/api/ai/registrations/count").json() == {"unreviewed_count": 0}
    a = _ai(client)
    _ai(client)
    client.post("/api/tasks", json={"title": "user"})
    assert client.get("/api/ai/registrations/count").json() == {"unreviewed_count": 2}
    client.post("/api/ai/registrations/review", json={"task_ids": [a]})
    assert client.get("/api/ai/registrations/count").json() == {"unreviewed_count": 1}


def test_review_partial_results(client):
    a = _ai(client)
    user = client.post("/api/tasks", json={"title": "user"}).json()["id"]
    res = _results(client.post("/api/ai/registrations/review", json={"task_ids": [a, 999, user]}))
    assert res[a]["result"] == "ok"
    assert res[999]["result"] == "not_found"
    assert res[user]["result"] == "not_found"
    assert client.get(f"/api/tasks/{a}").json()["ai_reviewed_at"] is not None
    again = _results(client.post("/api/ai/registrations/review", json={"task_ids": [a, a]}))
    assert list(again) == [a] and again[a]["result"] == "already_reviewed"


def test_revert_deletes_untouched_ai_task(client):
    a = _ai(client)
    res = _results(client.post("/api/ai/registrations/revert", json={"task_ids": [a, 999]}))
    assert res[a]["result"] == "ok"
    assert res[999]["result"] == "not_found"
    assert client.get(f"/api/tasks/{a}").status_code == 404


def test_revert_rejects_unrevertable(client, engine):
    user = client.post("/api/tasks", json={"title": "user"}).json()["id"]
    reviewed = _ai(client)
    client.post("/api/ai/registrations/review", json={"task_ids": [reviewed]})
    started = _ai(client)
    client.patch(f"/api/tasks/{started}", json={"status": "next"})
    edited = _ai(client)
    with Session(engine) as s:
        t = s.get(Task, edited)
        t.updated_at = t.created_at + timedelta(minutes=5)
        habit = Habit(
            title="h", start_date="2026-01-01", recurrence_type="weekly", recurrence_weekdays=1
        )
        s.add(habit)
        s.flush()
        child = Task(title="c", source="ai", habit_id=habit.id)
        s.add(child)
        s.commit()
        child_id = child.id
    ids = [user, reviewed, started, edited, child_id]
    res = _results(client.post("/api/ai/registrations/revert", json={"task_ids": ids}))
    for i in ids:
        assert res[i]["result"] == "not_revertable"
        assert res[i]["reason"]
        assert client.get(f"/api/tasks/{i}").status_code == 200


def test_revert_removes_task_logs(client, engine):
    a = _ai(client)
    with Session(engine) as s:
        s.add(TaskLog(task_id=a, action="postponed", task_title="t"))
        s.commit()
    assert (
        _results(client.post("/api/ai/registrations/revert", json={"task_ids": [a]}))[a]["result"]
        == "ok"
    )


@pytest.mark.parametrize("path", ["review", "revert"])
@pytest.mark.parametrize("body", [{}, {"task_ids": []}, {"task_ids": ["x"]}, {"task_ids": [1.5]}])
def test_input_validation(client, path, body):
    assert client.post(f"/api/ai/registrations/{path}", json=body).status_code == 422
