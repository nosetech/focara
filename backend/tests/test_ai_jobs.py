import asyncio
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from focara.ai import AIExecutionError, AIProvider, AIRateLimitError, AIRequest, AIResult, jobs
from focara.ai.jobs import JobRunner
from focara.api.deps import get_engine
from focara.db import create_db_engine, upgrade_db
from focara.db.models import AIJob
from focara.main import app


class StubProvider(AIProvider):
    """プロンプトに応じて結果を返す・失敗する・待つスタブ。"""

    def __init__(self) -> None:
        self.calls: list[AIRequest] = []
        self.release = threading.Event()
        self.lock = threading.Lock()
        self.active = 0
        self.max_active = 0
        self.terminated = threading.Event()

    def run(self, request: AIRequest) -> AIResult:
        with self.lock:
            self.calls.append(request)
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            if request.prompt == "rate_limit":
                raise AIRateLimitError("利用上限に達しました", status=429, log_path=Path("x.log"))
            if request.prompt == "wait":
                assert self.release.wait(5)
                if self.terminated.is_set():
                    raise AIExecutionError("停止されました")
            return AIResult(text=f"echo:{request.prompt}", session_id="s", log_path=Path("ok.log"))
        finally:
            with self.lock:
                self.active -= 1

    def terminate(self) -> None:
        self.terminated.set()
        self.release.set()


def _echo(provider: AIProvider, params: dict) -> dict:
    return {"text": provider.run(AIRequest(prompt=params["prompt"])).text}


def _broken(provider: AIProvider, params: dict) -> dict:
    raise RuntimeError("壊れた")


def _returns(provider: AIProvider, params: dict):
    return params["value"]


@pytest.fixture(autouse=True)
def handlers():
    jobs.register_handler("echo", _echo)
    jobs.register_handler("broken", _broken)
    jobs.register_handler("returns", _returns)
    yield
    jobs.unregister_handler("echo")
    jobs.unregister_handler("broken")
    jobs.unregister_handler("returns")


@pytest.fixture
def engine(tmp_path):
    e = create_db_engine(tmp_path / "focara.db")
    upgrade_db(e)
    yield e
    e.dispose()


@pytest.fixture
def provider():
    p = StubProvider()
    yield p
    p.release.set()


def _runner(engine, provider, max_concurrency=1):
    return JobRunner(lambda: engine, lambda: provider, max_concurrency, poll_interval=0.01)


def _enqueue(engine, kind="echo", **params) -> int:
    with Session(engine) as s:
        job = jobs.enqueue(s, kind, params)
        s.commit()
        return job.id


def _job(engine, job_id) -> AIJob:
    with Session(engine) as s:
        return s.get(AIJob, job_id)


def _run_once(runner) -> int | None:
    job_id = runner.claim_next()
    if job_id is not None:
        runner.execute(job_id)
    return job_id


def test_succeeded(engine, provider):
    job_id = _enqueue(engine, prompt="hi")
    assert _job(engine, job_id).status == "pending"
    assert _run_once(_runner(engine, provider)) == job_id
    job = _job(engine, job_id)
    assert job.status == "succeeded"
    assert job.result == {"text": "echo:hi"}
    assert job.error is None
    assert job.log_path == "ok.log"
    assert job.started_at is not None and job.finished_at >= job.started_at


def test_ai_error_is_recorded_as_failed(engine, provider):
    job_id = _enqueue(engine, prompt="rate_limit")
    _run_once(_runner(engine, provider))
    job = _job(engine, job_id)
    assert job.status == "failed"
    assert job.error == "AIRateLimitError: 利用上限に達しました"
    assert job.log_path == "x.log"
    assert job.result is None


def test_handler_exception_is_recorded_as_failed(engine, provider):
    job_id = _enqueue(engine, kind="broken")
    _run_once(_runner(engine, provider))
    job = _job(engine, job_id)
    assert (job.status, job.error) == ("failed", "RuntimeError: 壊れた")


def test_unregistered_kind_at_execution_fails(engine, provider):
    job_id = _enqueue(engine, kind="broken")
    jobs.unregister_handler("broken")
    _run_once(_runner(engine, provider))
    assert _job(engine, job_id).status == "failed"


def test_enqueue_rejects_unknown_kind_and_non_json_params(engine):
    with Session(engine) as s:
        with pytest.raises(ValueError):
            jobs.enqueue(s, "unknown")
        with pytest.raises(ValueError):
            jobs.enqueue(s, "echo", {"x": object()})
        with pytest.raises(ValueError):
            jobs.enqueue(s, "echo", ["list"])
        with pytest.raises(ValueError):
            jobs.enqueue(s, "echo", {"x": float("nan")})


@pytest.mark.parametrize("value", [None, {"ok": [1, 2]}])
def test_result_dict_or_none_succeeds(engine, provider, value):
    job_id = _enqueue(engine, kind="returns", value=value)
    _run_once(_runner(engine, provider))
    job = _job(engine, job_id)
    assert (job.status, job.result) == ("succeeded", value)


@pytest.mark.parametrize("value", [[1, 2], "text", {"x": float("inf")}])
def test_result_not_returnable_by_api_fails(engine, provider, value, client):
    job_id = _enqueue(engine, kind="returns", value="placeholder")
    with Session(engine) as s:
        s.get(AIJob, job_id).params = {"value": value}
        s.commit()
    _run_once(_runner(engine, provider))
    job = _job(engine, job_id)
    assert job.status == "failed"
    assert job.error.startswith("ValueError: 結果")
    assert client.get("/api/ai/jobs").status_code == 200


def test_claim_skips_job_cancelled_just_before(engine, provider, monkeypatch):
    first = _enqueue(engine, prompt="a")
    second = _enqueue(engine, prompt="b")
    runner = _runner(engine, provider)
    original = jobs.update
    cancelled = []

    def cancel_first_then_update(*args):
        # 取り出し対象を選んだ直後(UPDATE の直前)にキャンセルされた状況を作る
        if not cancelled:
            cancelled.append(first)
            with Session(engine) as s:
                jobs.cancel(s, first)
                s.commit()
        return original(*args)

    monkeypatch.setattr(jobs, "update", cancel_first_then_update)
    assert runner.claim_next() == second
    assert _job(engine, first).status == "cancelled"


def test_save_retries_then_falls_back_to_failed(engine, provider, monkeypatch):
    job_id = _enqueue(engine, prompt="a")
    runner = JobRunner(lambda: engine, lambda: provider, save_retry_seconds=0)
    original = runner._update_running
    calls = []

    def flaky(jid, values):
        calls.append(values["status"])
        if values.get("error") != jobs.SAVE_FAILED_ERROR:
            raise RuntimeError("database is locked")
        original(jid, values)

    monkeypatch.setattr(runner, "_update_running", flaky)
    _run_once(runner)
    assert calls == ["succeeded"] * jobs.SAVE_ATTEMPTS + ["failed"]
    job = _job(engine, job_id)
    assert (job.status, job.error, job.log_path) == ("failed", jobs.SAVE_FAILED_ERROR, "ok.log")


def test_jobs_run_in_order_without_retry(engine, provider):
    a = _enqueue(engine, prompt="rate_limit")
    b = _enqueue(engine, prompt="b")
    runner = _runner(engine, provider)
    assert [_run_once(runner), _run_once(runner), _run_once(runner)] == [a, b, None]
    assert len(provider.calls) == 2  # 失敗したジョブを再実行しない


def test_recover_interrupted(engine, provider):
    running = _enqueue(engine, prompt="a")
    pending = _enqueue(engine, prompt="b")
    runner = _runner(engine, provider)
    assert runner.claim_next() == running  # 実行中に停止した想定
    assert runner.recover_interrupted() == 1
    job = _job(engine, running)
    assert (job.status, job.error) == ("failed", jobs.INTERRUPTED_ERROR)
    assert job.finished_at is not None
    assert _job(engine, pending).status == "pending"


def test_cancel_only_pending(engine, provider):
    job_id = _enqueue(engine, prompt="a")
    with Session(engine) as s:
        assert jobs.cancel(s, job_id)
        s.commit()
    job = _job(engine, job_id)
    assert (job.status, job.error) == ("cancelled", None)
    assert job.finished_at is not None
    assert _runner(engine, provider).claim_next() is None  # キャンセル済みは実行しない
    with Session(engine) as s:
        assert not jobs.cancel(s, job_id)


async def _wait_until(cond, timeout=5.0):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while not cond():
        assert loop.time() < end, "条件を満たさないままタイムアウトしました"
        await asyncio.sleep(0.01)


def _statuses(engine, ids):
    return [_job(engine, i).status for i in ids]


@pytest.mark.parametrize("limit", [1, 2])
def test_concurrency_limit(engine, provider, limit):
    ids = [_enqueue(engine, prompt="wait") for _ in range(3)]

    async def scenario():
        task = asyncio.create_task(_runner(engine, provider, limit).run_forever())
        try:
            await _wait_until(lambda: provider.active == limit)
            await asyncio.sleep(0.1)  # 上限を超えて取り出さないことを確かめる
            assert _statuses(engine, ids).count("running") == limit
            assert _statuses(engine, ids).count("pending") == 3 - limit
            provider.release.set()
            await _wait_until(lambda: _statuses(engine, ids) == ["succeeded"] * 3)
        finally:
            task.cancel()

    asyncio.run(scenario())
    assert provider.max_active == limit


def test_stop_interrupts_running_job_and_terminates_provider(engine, provider):
    job_id = _enqueue(engine, prompt="wait")

    async def scenario():
        task = asyncio.create_task(_runner(engine, provider).run_forever())
        await _wait_until(lambda: provider.active == 1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        # 止められた実行の結果(異常終了)で、中断の記録が上書きされないこと
        await _wait_until(lambda: provider.active == 0)
        await asyncio.sleep(0.1)

    asyncio.run(scenario())
    assert provider.terminated.is_set()
    job = _job(engine, job_id)
    assert (job.status, job.error) == ("failed", jobs.INTERRUPTED_ERROR)


def test_run_forever_recovers_interrupted_first(engine, provider):
    stale = _enqueue(engine, prompt="a")
    _runner(engine, provider).claim_next()
    fresh = _enqueue(engine, prompt="b")

    async def scenario():
        task = asyncio.create_task(_runner(engine, provider).run_forever())
        try:
            await _wait_until(lambda: _job(engine, fresh).status == "succeeded")
        finally:
            task.cancel()

    asyncio.run(scenario())
    assert _job(engine, stale).error == jobs.INTERRUPTED_ERROR
    assert [c.prompt for c in provider.calls] == ["b"]


@pytest.fixture
def client(engine):
    app.dependency_overrides[get_engine] = lambda: engine
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_api_list_and_detail(client, engine, provider):
    a = _enqueue(engine, prompt="a")
    b = _enqueue(engine, kind="broken")
    _run_once(_runner(engine, provider))  # a が succeeded

    res = client.get("/api/ai/jobs")
    assert res.status_code == 200
    assert [j["id"] for j in res.json()] == [b, a]
    assert [j["id"] for j in client.get("/api/ai/jobs?status=succeeded").json()] == [a]
    assert [j["id"] for j in client.get("/api/ai/jobs?kind=broken").json()] == [b]
    assert client.get("/api/ai/jobs?status=unknown").status_code == 422

    detail = client.get(f"/api/ai/jobs/{a}").json()
    assert detail["status"] == "succeeded"
    assert detail["params"] == {"prompt": "a"}
    assert detail["result"] == {"text": "echo:a"}
    assert detail["log_path"] == "ok.log"
    assert client.get("/api/ai/jobs/9999").status_code == 404


def test_api_cancel(client, engine, provider):
    done = _enqueue(engine, prompt="a")
    _run_once(_runner(engine, provider))
    pending = _enqueue(engine, prompt="b")

    res = client.post(f"/api/ai/jobs/{pending}/cancel")
    assert res.status_code == 200
    assert (res.json()["status"], res.json()["error"]) == ("cancelled", None)
    assert [j["id"] for j in client.get("/api/ai/jobs?status=cancelled").json()] == [pending]
    assert client.get("/api/ai/jobs?status=failed").json() == []
    assert client.post(f"/api/ai/jobs/{pending}/cancel").status_code == 409
    assert client.post(f"/api/ai/jobs/{done}/cancel").status_code == 409
    assert client.post("/api/ai/jobs/9999/cancel").status_code == 404


def test_no_public_enqueue_api(client):
    assert client.post("/api/ai/jobs", json={"kind": "echo"}).status_code == 405


def test_status_check_constraint(engine):
    from sqlalchemy.exc import IntegrityError

    with Session(engine) as s:
        s.add(AIJob(kind="echo", status="cancelled"))
        s.commit()
        s.add(AIJob(kind="echo", status="unknown"))
        with pytest.raises(IntegrityError):
            s.commit()
