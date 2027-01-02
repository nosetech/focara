import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from focara.ai import AIRateLimitError, AIRequest, AIResult, toc_import
from focara.ai.base import AIProvider
from focara.ai.claude_code import redact_binary
from focara.ai.jobs import JobRunner
from focara.api.deps import get_config, get_engine
from focara.config import parse_config
from focara.db import create_db_engine, upgrade_db
from focara.db.models import AIJob, Book
from focara.main import app

PNG = b"\x89PNG\r\n\x1a\n" + b"x" * 16
JPEG = b"\xff\xd8\xff\xe0" + b"x" * 16
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"x" * 8
OUTPUT = {"total_pages": None, "chapters": [{"title": "はじめに", "page_start": 1}]}


class FakeProvider(AIProvider):
    def __init__(self, text=None, error=None):
        self.text = json.dumps(OUTPUT) if text is None else text
        self.error = error
        self.requests: list[AIRequest] = []
        self.seen: list[str] = []

    def run(self, request):
        self.requests.append(request)
        if request.cwd is not None:
            self.seen = sorted(p.name for p in request.cwd.iterdir())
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
def config(tmp_path):
    return parse_config({"ai": {"workdir": str(tmp_path / "ai")}})


@pytest.fixture
def client(engine, config):
    app.dependency_overrides[get_engine] = lambda: engine
    app.dependency_overrides[get_config] = lambda: config
    yield TestClient(app)
    app.dependency_overrides.clear()


def _upload(client, data=PNG, import_id=None):
    params = {"import_id": import_id} if import_id else {}
    return client.post("/api/ai/toc-imports/images", params=params, content=data)


def _start(client, *images) -> tuple[int, str]:
    import_id = None
    for data in images or (PNG,):
        res = _upload(client, data, import_id)
        assert res.status_code == 201, res.text
        import_id = res.json()["import_id"]
    res = client.post(f"/api/ai/toc-imports/{import_id}")
    assert res.status_code == 202, res.text
    return res.json()["job_id"], import_id


def _files(config) -> list[Path]:
    return [p for p in toc_import.images_root(config).rglob("*") if p.is_file()]


def _runner(engine, provider) -> JobRunner:
    return JobRunner(lambda: engine, lambda: provider)


def _run(engine, provider) -> None:
    runner = _runner(engine, provider)
    runner.execute(runner.claim_next())


def _job(client, job_id) -> dict:
    return client.get(f"/api/ai/jobs/{job_id}").json()


def test_reads_images_in_order_and_removes_them(client, engine, config):
    job_id, _ = _start(client, PNG, JPEG, WEBP)
    provider = FakeProvider()
    _run(engine, provider)

    assert provider.seen == ["page-01.png", "page-02.jpg", "page-03.webp"]
    [request] = provider.requests
    assert request.tools == ("Read",)
    assert request.isolated
    assert request.allowed_tools == ()
    assert request.prompt.index("page-01.png") < request.prompt.index("page-02.jpg")
    job = _job(client, job_id)
    assert job["status"] == "succeeded"
    assert job["result"]["chapters"] == [{**c, "sections": []} for c in OUTPUT["chapters"]]
    assert job["result"]["total_pages"] is None
    assert _files(config) == []
    assert not request.cwd.exists()
    with Session(engine) as session:
        assert session.query(Book).count() == 0


@pytest.mark.parametrize(
    ("provider", "error"),
    [
        (FakeProvider(error=AIRateLimitError("limit")), "AIRateLimitError"),
        (FakeProvider(text='{"chapters": []}'), "TocNotFoundError"),
        (FakeProvider(text="読めませんでした"), "ValueError"),
    ],
)
def test_removes_images_on_failure(client, engine, config, provider, error):
    job_id, _ = _start(client)
    _run(engine, provider)
    job = _job(client, job_id)
    assert job["status"] == "failed"
    assert job["error"].startswith(error)
    assert _files(config) == []


def test_removes_images_on_cancel(client, config):
    job_id, _ = _start(client)
    assert _files(config)
    assert client.post(f"/api/ai/jobs/{job_id}/cancel").status_code == 200
    assert _files(config) == []


def test_removes_images_of_interrupted_job(client, engine, config):
    _start(client)
    runner = _runner(engine, FakeProvider())
    runner.claim_next()
    runner.recover_interrupted()
    assert _files(config) == []


@pytest.mark.parametrize("data", [b"", b"GIF89a....", b"<svg></svg>", b"%PDF-1.7"])
def test_rejects_unsupported_format(client, config, data):
    res = _upload(client, data)
    assert res.status_code == 422
    assert not toc_import.images_root(config).exists()


def test_rejects_large_image_and_too_many(client, config):
    res = _upload(client, PNG + b"x" * toc_import.MAX_IMAGE_BYTES)
    assert res.status_code == 413
    import_id = _upload(client).json()["import_id"]
    for _ in range(toc_import.MAX_IMAGES - 1):
        assert _upload(client, PNG, import_id).status_code == 201
    assert _upload(client, PNG, import_id).status_code == 422
    assert len(_files(config)) == toc_import.MAX_IMAGES


def test_unknown_or_started_import_is_404(client):
    _, import_id = _start(client)
    assert _upload(client, PNG, import_id).status_code == 404
    assert client.post(f"/api/ai/toc-imports/{import_id}").status_code == 404
    assert _upload(client, PNG, "../jobs").status_code == 404
    assert client.delete("/api/ai/toc-imports/not-an-id").status_code == 404


def test_discard_upload(client, config):
    import_id = _upload(client).json()["import_id"]
    assert client.delete(f"/api/ai/toc-imports/{import_id}").status_code == 204
    assert _files(config) == []


def test_purge_orphans_keeps_pending_jobs(client, engine, config):
    _, pending = _start(client)
    stale, _ = _start(client)
    _upload(client)
    with Session(engine) as session:
        session.get(AIJob, stale).status = "failed"
        session.commit()
        toc_import.purge_orphans(session, toc_import.images_root(config))
    assert [p.parent.name for p in _files(config)] == [pending]


def test_lifespan_purges_uploads(client, config):
    _upload(client)

    async def startup():
        async with app.router.lifespan_context(app):
            pass

    asyncio.run(startup())
    assert _files(config) == []


def test_validate_output_nulls_unknown_values():
    result = toc_import.validate_output(
        {
            "total_pages": "240",
            "chapters": [
                {"title": "  第1章\n 始まり ", "page_start": 0},
                {"title": "", "page_start": 3},
                {"title": "第2章", "page_start": True},
            ],
        }
    )
    assert result["total_pages"] is None
    assert result["chapters"] == [
        {"title": "第1章 始まり", "page_start": None, "sections": []},
        {"title": "第2章", "page_start": None, "sections": []},
    ]
    assert len(result["warnings"]) == 1


def test_validate_output_book_fields():
    result = toc_import.validate_output(
        {
            "title": "  静かな集中の\nつくり方 ",
            "author": "あ" * 300,
            "chapters": [{"title": "はじめに", "page_start": 1}],
        }
    )
    assert result["title"] == "静かな集中の つくり方"
    assert result["author"] == "あ" * toc_import.MAX_TITLE_LENGTH
    empty = toc_import.validate_output(
        {"title": 1, "author": "  ", "chapters": [{"title": "はじめに"}]}
    )
    assert (empty["title"], empty["author"]) == (None, None)


@pytest.mark.parametrize("key", ["title", "author"])
def test_validate_output_cover_only(key):
    result = toc_import.validate_output({key: "値", "chapters": []}, allow_book_only=True)
    assert result[key] == "値"
    assert result["chapters"] == []
    assert result["warnings"] == [toc_import.NO_TOC_WARNING]
    # ネット検索は章が必要なまま
    with pytest.raises(toc_import.TocNotFoundError):
        toc_import.validate_output({key: "値", "chapters": []})


def test_validate_output_nothing_readable():
    with pytest.raises(toc_import.TocNotFoundError):
        toc_import.validate_output({"total_pages": 200, "chapters": []}, allow_book_only=True)


def test_validate_output_sections():
    result = toc_import.validate_output(
        {
            "chapters": [
                {
                    "title": "第1章",
                    "page_start": 3,
                    "sections": [
                        {"title": " 1.1\n 節 ", "page_start": 5, "sections": [{"title": "深い"}]},
                        {"title": "", "page_start": 6},
                        {"title": "1.2", "page_start": 0},
                        "不正",
                    ],
                },
                {"title": "付録", "sections": None},
            ],
        }
    )
    assert result["chapters"] == [
        {
            "title": "第1章",
            "page_start": 3,
            "sections": [
                {"title": "1.1 節", "page_start": 5},
                {"title": "1.2", "page_start": None},
            ],
        },
        {"title": "付録", "page_start": None, "sections": []},
    ]
    assert len(result["warnings"]) == 2


def test_validate_output_limits_chapters_and_sections_together():
    sections = [{"title": f"節{i}"} for i in range(toc_import.MAX_CHAPTERS)]
    result = toc_import.validate_output(
        {"chapters": [{"title": "第1章", "sections": sections}, {"title": "第2章"}]}
    )
    assert [c["title"] for c in result["chapters"]] == ["第1章"]
    assert len(result["chapters"][0]["sections"]) == toc_import.MAX_CHAPTERS - 1
    assert len(result["warnings"]) == 1


def test_redact_binary_removes_image_data():
    line = json.dumps(
        {
            "message": {"content": [{"source": {"type": "base64", "data": "AAAA"}}]},
            "tool_use_result": {"file": {"base64": "BBBB"}},
        }
    )
    redacted = redact_binary(line + "\n")
    assert "AAAA" not in redacted and "BBBB" not in redacted
    assert redacted.endswith("\n")


SEARCH_OUTPUT = {
    **OUTPUT,
    "total_pages": 196,
    "sources": [
        "https://example.com/book",
        "https://example.com/book",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https://exa mple.com/",
        "http://[",
        1,
        "http://example.org/toc",
    ],
}


def _search(client, **body) -> int:
    res = client.post("/api/ai/toc-imports/search", json={"title": "本", **body})
    assert res.status_code == 202, res.text
    return res.json()["job_id"]


def test_search_allows_only_web_tools_and_returns_sources(client, engine, config):
    job_id = _search(client, title="  統計の本  ", author="高橋", isbn="")
    provider = FakeProvider(text=json.dumps(SEARCH_OUTPUT))
    _run(engine, provider)

    [request] = provider.requests
    assert request.tools == ("WebSearch", "WebFetch")
    assert request.allowed_tools == ("WebSearch", "WebFetch")
    assert request.isolated
    assert request.cwd is None
    assert '{"title": "統計の本", "author": "高橋"}' in request.prompt
    job = _job(client, job_id)
    assert job["status"] == "succeeded", job["error"]
    assert job["params"] == {"query": {"title": "統計の本", "author": "高橋", "isbn": None}}
    assert job["result"]["total_pages"] == 196
    assert job["result"]["sources"] == ["https://example.com/book", "http://example.org/toc"]
    assert job["result"]["warnings"] == []
    with Session(engine) as session:
        assert session.query(Book).count() == 0


def test_search_without_sources_warns(client, engine):
    job_id = _search(client)
    _run(engine, FakeProvider())
    assert _job(client, job_id)["result"]["warnings"] == [toc_import.NO_SOURCES_WARNING]


def test_search_without_chapters_fails(client, engine):
    job_id = _search(client)
    provider = FakeProvider(text='{"chapters": []}')
    _run(engine, provider)
    job = _job(client, job_id)
    assert job["status"] == "failed"
    assert job["error"].startswith("TocNotFoundError")


@pytest.mark.parametrize(
    "body", [{}, {"title": "   "}, {"title": "x" * 201}, {"title": "本", "isbn": "1" * 33}]
)
def test_search_rejects_invalid_query(client, body):
    assert client.post("/api/ai/toc-imports/search", json=body).status_code == 422


def test_pending_search_can_be_cancelled_and_survives_purge(client, engine, config):
    job_id = _search(client)
    with Session(engine) as session:
        toc_import.purge_orphans(session, toc_import.images_root(config))
    assert client.post(f"/api/ai/jobs/{job_id}/cancel").status_code == 200
