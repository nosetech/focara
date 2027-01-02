from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from focara.api.deps import get_engine
from focara.db import create_db_engine, upgrade_db
from focara.db.models import Book, Task, TaskLog
from focara.main import app

CHAPTERS = [
    {"title": "はじめに", "page_start": 1, "page_end": 10},
    {"title": "本論", "page_start": 10, "page_end": 30},
    {"title": "おわりに", "page_start": 31},
]


@pytest.fixture
def engine(tmp_path):
    e = create_db_engine(tmp_path / "focara.db")
    upgrade_db(e)
    yield e
    e.dispose()


@pytest.fixture
def client(engine):
    app.dependency_overrides[get_engine] = lambda: engine
    yield TestClient(app)
    app.dependency_overrides.clear()


def _book(client, **kw) -> dict:
    res = client.post("/api/books", json={"title": "本", "chapters": CHAPTERS, **kw})
    assert res.status_code == 201, res.text
    return res.json()


def _count(engine) -> tuple[int, int]:
    with Session(engine) as s:
        return len(s.scalars(select(Book)).all()), len(s.scalars(select(Task)).all())


def test_create_book_with_chapter_tasks(client):
    project = client.post("/api/projects", json={"name": "学習"}).json()
    book = _book(client, project_id=project["id"], author="著者", total_pages=40)

    assert book["minutes_per_page"] == 2
    assert [t["title"] for t in book["tasks"]] == ["本: はじめに", "本: 本論", "本: おわりに"]
    assert [t["estimate_minutes"] for t in book["tasks"]] == [20, 42, None]
    for t in book["tasks"]:
        assert (t["status"], t["source"], t["scheduled_date"]) == ("next", "user", None)
        assert (t["book_id"], t["project_id"]) == (book["id"], project["id"])
    # 章は通常のタスクとしてタスク API にも出る
    first = client.get(f"/api/tasks/{book['tasks'][0]['id']}").json()
    assert (first["book_id"], first["page_start"], first["page_end"]) == (book["id"], 1, 10)


def test_minutes_per_page(client):
    assert _book(client, minutes_per_page=3)["tasks"][0]["estimate_minutes"] == 30
    assert _book(client, minutes_per_page=None)["minutes_per_page"] == 2


@pytest.mark.parametrize(
    "body",
    [
        {"title": " "},
        {"chapters": []},
        {"chapters": [{"title": ""}]},
        {"chapters": [{"title": "a", "page_start": 5, "page_end": 4}]},
        {"total_pages": 20},
        {
            "chapters": [
                {"title": "a", "page_start": 1, "page_end": 30},
                {"title": "b", "page_end": 10},
            ]
        },
        {"chapters": [{"title": "a", "page_end": 10}, {"title": "b", "page_start": 9}]},
        {
            "chapters": [
                {"title": "a", "page_start": 1, "page_end": 10},
                {"title": "不明"},
                {"title": "b", "page_start": 5},
            ]
        },
        {"minutes_per_page": 0},
        {"minutes_per_page": 61},
        {"project_id": 999},
    ],
)
def test_create_rejects_invalid(client, engine, body):
    res = client.post("/api/books", json={"title": "本", "chapters": CHAPTERS, **body})
    assert res.status_code == 422, res.text
    assert _count(engine) == (0, 0)


def test_create_rolls_back_when_child_insert_fails(client, engine):
    def fail(mapper, connection, target):
        if target.chapter_order == 1:
            raise RuntimeError("boom")

    event.listen(Task, "before_insert", fail)
    try:
        with pytest.raises(RuntimeError):
            _book(client)
    finally:
        event.remove(Task, "before_insert", fail)
    assert _count(engine) == (0, 0)


def test_progress_list_and_detail(client):
    book = _book(client)
    ids = [t["id"] for t in book["tasks"]]
    client.patch(f"/api/tasks/{ids[0]}", json={"memo": "学び"})
    for task_id in (ids[0], ids[2]):
        assert client.post(f"/api/tasks/{task_id}/complete", json={}).status_code == 200

    (listed,) = client.get("/api/books").json()
    # ページ数が分からない章は章数にだけ数える
    assert (listed["total_chapters"], listed["done_chapters"], listed["done_pages"]) == (3, 2, 10)
    detail = client.get(f"/api/books/{book['id']}").json()
    assert detail["tasks"][0]["memo"] == "学び"
    assert detail["done_pages"] == 10
    assert client.get("/api/books/999").status_code == 404


def test_create_section_tasks(client):
    chapters = [
        {"title": "はじめに", "page_start": 1, "page_end": 4},
        {"title": "1.1", "chapter_title": "第1章", "page_start": 5, "page_end": 5},
        {"title": "1.2", "chapter_title": "第1章", "page_start": 5, "page_end": 12},
    ]
    book = _book(client, chapters=chapters, total_pages=12)

    assert [t["title"] for t in book["tasks"]] == [
        "本: はじめに",
        "本: 第1章 / 1.1",
        "本: 第1章 / 1.2",
    ]
    assert [t["chapter_title"] for t in book["tasks"]] == [None, "第1章", "第1章"]
    assert [t["estimate_minutes"] for t in book["tasks"]] == [8, 2, 16]
    for t in book["tasks"]:
        client.post(f"/api/tasks/{t['id']}/complete", json={})
    # 同じページを含むタスクがあっても、1回だけ数える
    assert client.get(f"/api/books/{book['id']}").json()["done_pages"] == 12
    (listed,) = client.get("/api/books").json()
    assert (listed["done_pages"], listed["has_sections"]) == (12, True)
    assert _book(client)["has_sections"] is False


def test_update_changes_only_book(client):
    book = _book(client)
    res = client.patch(f"/api/books/{book['id']}", json={"title": "改題", "minutes_per_page": 5})
    assert res.status_code == 200, res.text
    updated = res.json()
    assert (updated["title"], updated["minutes_per_page"]) == ("改題", 5)
    assert updated["tasks"][0]["title"] == "本: はじめに"
    assert updated["tasks"][0]["estimate_minutes"] == 20
    assert client.patch(f"/api/books/{book['id']}", json={"title": None}).status_code == 422


def test_update_rejects_total_pages_below_chapters(client):
    book = _book(client)
    url = f"/api/books/{book['id']}"
    assert client.patch(url, json={"total_pages": 30}).status_code == 422
    assert client.patch(url, json={"total_pages": 31}).status_code == 200


def test_book_id_is_not_reused(client):
    first = _book(client)["id"]
    client.delete(f"/api/books/{first}")
    assert _book(client)["id"] != first


def test_delete_rolls_back_on_failure(client, engine):
    book = _book(client)
    client.post(f"/api/tasks/{book['tasks'][0]['id']}/postpone", json={})

    def fail(mapper, connection, target):
        raise RuntimeError("boom")

    event.listen(Book, "before_delete", fail)
    try:
        with pytest.raises(RuntimeError):
            client.delete(f"/api/books/{book['id']}")
    finally:
        event.remove(Book, "before_delete", fail)
    assert _count(engine) == (1, 3)
    with Session(engine) as s:
        assert len(s.scalars(select(TaskLog)).all()) == 1


def test_delete_keeps_only_done_children(client, engine):
    book = _book(client)
    done, past, unscheduled = (t["id"] for t in book["tasks"])
    client.post(f"/api/tasks/{done}/complete", json={})
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    client.patch(f"/api/tasks/{past}", json={"scheduled_date": yesterday})
    assert client.post(f"/api/tasks/{unscheduled}/postpone", json={}).status_code == 200

    assert client.delete(f"/api/books/{book['id']}").status_code == 204

    with Session(engine) as s:
        (remaining,) = s.scalars(select(Task)).all()
        assert (remaining.id, remaining.status, remaining.book_id) == (done, "done", None)
        assert [log.task_id for log in s.scalars(select(TaskLog))] == [done]
    assert client.get("/api/books").json() == []


def test_project_delete_keeps_book(client):
    project = client.post("/api/projects", json={"name": "学習"}).json()
    book = _book(client, project_id=project["id"])
    assert client.delete(f"/api/projects/{project['id']}").status_code == 204
    assert client.get(f"/api/books/{book['id']}").json()["project_id"] is None
