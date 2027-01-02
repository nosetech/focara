import json

import pytest
from fastapi.testclient import TestClient

from focara.ai import AIRateLimitError, AIRequest, AIResult, jobs, reading_summary
from focara.ai.base import AIProvider
from focara.ai.jobs import JobRunner
from focara.api.deps import get_engine
from focara.db import create_db_engine, upgrade_db
from focara.main import app

CHAPTERS = [{"title": "はじめに"}, {"title": "本論"}, {"title": "おわりに"}]


class FakeProvider(AIProvider):
    def __init__(self, text="## この本の要点\n要点", error=None):
        self.text = text
        self.error = error
        self.requests: list[AIRequest] = []

    def run(self, request):
        self.requests.append(request)
        if self.error:
            raise self.error
        return AIResult(text=self.text, session_id="s")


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


def _book(client, *memos) -> dict:
    book = client.post("/api/books", json={"title": "本", "chapters": CHAPTERS}).json()
    for task, memo in zip(book["tasks"], memos, strict=False):
        assert client.patch(f"/api/tasks/{task['id']}", json={"memo": memo}).status_code == 200
    return book


def _summarize(client, book) -> int:
    res = client.post(f"/api/books/{book['id']}/summary")
    assert res.status_code == 202, res.text
    return res.json()["job_id"]


def _run(engine, provider) -> None:
    runner = JobRunner(lambda: engine, lambda: provider)
    runner.execute(runner.claim_next())


def _get(client, book) -> dict:
    return client.get(f"/api/books/{book['id']}").json()


def test_summarizes_memos_in_chapter_order(client, engine):
    book = _book(client, "最初の学び", "  ", "最後の学び")
    job_id = _summarize(client, book)
    assert _get(client, book)["summary_job"]["status"] == "pending"

    provider = FakeProvider(text="```markdown\n## この本の要点\n要点\n```")
    _run(engine, provider)

    request = provider.requests[0]
    # ツールは持たせない
    assert (request.tools, request.allowed_tools, request.isolated) == ((), (), True)
    assert request.prompt.index("最初の学び") < request.prompt.index("最後の学び")
    assert '"はじめに"' in request.prompt
    assert "本論" not in request.prompt  # メモの無い章は渡さない
    got = _get(client, book)
    assert got["summary"] == "## この本の要点\n要点"
    assert got["summary_generated_at"] is not None
    assert got["summary_memo_count"] == 2
    assert (got["summary_job"]["id"], got["summary_job"]["status"]) == (job_id, "succeeded")


@pytest.mark.parametrize("memos", [(), ("", " \n ")])
def test_rejects_book_without_memo(client, memos):
    book = _book(client, *memos)
    assert client.post(f"/api/books/{book['id']}/summary").status_code == 422
    assert _get(client, book)["summary_job"] is None


def test_unknown_book(client):
    assert client.post("/api/books/999/summary").status_code == 404


def test_rejects_second_job_for_same_book(client, engine):
    book, other = _book(client, "メモ"), _book(client, "メモ")
    _summarize(client, book)
    assert client.post(f"/api/books/{book['id']}/summary").status_code == 409
    _summarize(client, other)
    assert JobRunner(lambda: engine, FakeProvider).claim_next() is not None
    assert client.post(f"/api/books/{book['id']}/summary").status_code == 409  # 実行中
    JobRunner(lambda: engine, FakeProvider).recover_interrupted()
    _run(engine, FakeProvider())
    _summarize(client, book)  # 終わった後は再生成できる


@pytest.mark.parametrize(
    "provider", [FakeProvider(error=AIRateLimitError("上限")), FakeProvider(text="  ")]
)
def test_failure_keeps_previous_summary(client, engine, provider):
    book = _book(client, "メモ")
    _summarize(client, book)
    _run(engine, FakeProvider(text="前の要約"))
    before = _get(client, book)

    _summarize(client, book)
    _run(engine, provider)

    got = _get(client, book)
    assert got["summary"] == "前の要約"
    assert got["summary_generated_at"] == before["summary_generated_at"]
    assert got["summary_job"]["status"] == "failed"
    assert got["summary_job"]["error"]


def test_interrupted_job_is_not_applied(client, engine):
    book = _book(client, "メモ")
    _summarize(client, book)
    runner = JobRunner(lambda: engine, FakeProvider)
    job_id = runner.claim_next()

    class Interrupting(FakeProvider):
        def run(self, request):
            runner.recover_interrupted()
            return super().run(request)

    runner._provider_factory = Interrupting
    runner.execute(job_id)

    got = _get(client, book)
    assert got["summary"] is None
    assert got["summary_job"]["status"] == "failed"


def test_delete_book_cancels_pending_and_ignores_running(client, engine):
    book = _book(client, "メモ")
    job_id = _summarize(client, book)
    assert client.delete(f"/api/books/{book['id']}").status_code == 204
    assert client.get(f"/api/ai/jobs/{job_id}").json()["status"] == "cancelled"

    book = _book(client, "メモ")
    job_id = _summarize(client, book)

    class Deleting(FakeProvider):
        def run(self, request):
            client.delete(f"/api/books/{book['id']}")
            return super().run(request)

    _run(engine, Deleting())
    assert client.get(f"/api/ai/jobs/{job_id}").json()["status"] == "succeeded"


def test_failed_apply_rolls_back(client, engine, monkeypatch):
    book = _book(client, "メモ")
    job_id = _summarize(client, book)

    def broken(session, params, result):
        reading_summary.apply(session, params, result)
        session.flush()
        raise RuntimeError("保存に失敗")

    monkeypatch.setitem(jobs._applies, reading_summary.KIND, broken)
    runner = JobRunner(lambda: engine, FakeProvider, save_retry_seconds=0)
    runner.execute(runner.claim_next())

    assert client.get(f"/api/ai/jobs/{job_id}").json()["status"] == "failed"
    assert _get(client, book)["summary"] is None


def test_section_memos_are_grouped_by_chapter(client, engine):
    chapters = [
        {"title": "はじめに"},
        {"title": "1.1", "chapter_title": "第1章"},
        {"title": "1.2", "chapter_title": "第1章"},
    ]
    book = client.post("/api/books", json={"title": "本", "chapters": chapters}).json()
    for i, task in enumerate(book["tasks"]):
        client.patch(f"/api/tasks/{task['id']}", json={"memo": f"学び{i}"})
    _summarize(client, book)
    provider = FakeProvider()
    _run(engine, provider)

    prompt = provider.requests[0].prompt
    sent = json.loads(prompt[prompt.rindex("\n{\n") :])
    assert sent["chapters"] == [
        {"title": "はじめに", "memo": "学び0"},
        {
            "title": "第1章",
            "sections": [{"title": "1.1", "memo": "学び1"}, {"title": "1.2", "memo": "学び2"}],
        },
    ]
    assert _get(client, book)["summary_memo_count"] == 3
