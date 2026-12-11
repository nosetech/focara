import json
from datetime import date, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from focara.ai import AIProvider, AIRequest, AIResult, schedule_suggestion
from focara.ai.jobs import JobRunner
from focara.api.deps import get_config, get_engine
from focara.config import Config
from focara.db import create_db_engine, upgrade_db
from focara.db.models import AIJob, Holiday
from focara.main import app

TODAY = date.today()
TOMORROW = TODAY + timedelta(days=1)
YESTERDAY = TODAY - timedelta(days=1)


class StubProvider(AIProvider):
    """決まったテキストを返すスタブ。"""

    def __init__(self, text: str = "") -> None:
        self.text = text
        self.calls: list[AIRequest] = []

    def run(self, request: AIRequest) -> AIResult:
        self.calls.append(request)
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
    app.dependency_overrides[get_config] = lambda: Config()
    yield TestClient(app)
    app.dependency_overrides.clear()


def _task(client, **body) -> int:
    res = client.post("/api/tasks", json={"title": "t", **body})
    assert res.status_code == 201, res.text
    return res.json()["id"]


def _run(engine, provider) -> None:
    runner = JobRunner(lambda: engine, lambda: provider, poll_interval=0.01)
    job_id = runner.claim_next()
    assert job_id is not None
    runner.execute(job_id)


def _job(engine, job_id) -> AIJob:
    with Session(engine) as s:
        return s.get(AIJob, job_id)


def _output(*items) -> str:
    return json.dumps({"suggestions": list(items)}, ensure_ascii=False)


def _s(task_id, day=TOMORROW, slot="morning", reason="理由") -> dict:
    return {"task_id": task_id, "scheduled_date": str(day), "time_slot": slot, "reason": reason}


def _fixed_at(day: date, hour: int) -> str:
    return datetime.combine(day, time(hour)).astimezone().isoformat()


def _create_job(client, **body) -> int:
    res = client.post("/api/ai/suggestions/schedule", json=body or None)
    assert res.status_code == 202, res.text
    return res.json()["job_id"]


def test_create_job_snapshots_targets_and_existing(client, engine):
    inbox = _task(client, title="資料を読む", priority=1, estimate_minutes=30)
    overdue = _task(client, status="next", scheduled_date=str(YESTERDAY), time_slot="morning")
    no_slot = _task(client, status="someday", scheduled_date=str(TOMORROW))
    scheduled = _task(
        client, status="next", scheduled_date=str(TOMORROW), time_slot="afternoon",
        estimate_minutes=60,
    )  # fmt: skip
    _task(client, status="done")
    res = client.post("/api/ai/suggestions/schedule")
    assert res.status_code == 202
    assert res.json()["target_count"] == 3

    job = _job(engine, res.json()["job_id"])
    assert (job.kind, job.status) == ("schedule_suggestion", "pending")
    params = job.params
    assert [t["task_id"] for t in params["targets"]] == [inbox, overdue, no_slot]
    assert params["targets"][0]["title"] == "資料を読む"
    assert params["targets"][0]["priority"] == 1
    assert params["today"] == TODAY.isoformat()
    assert params["day_end_hour"] == 22
    assert len(params["calendar"]) == params["days"] == 14
    assert params["existing"] == [
        {
            "date": TOMORROW.isoformat(),
            "time_slot": "afternoon",
            "task_count": 1,
            "estimate_minutes_total": 60,
            "fixed": [],
        }
    ]
    assert scheduled not in [t["task_id"] for t in params["targets"]]


def test_create_job_with_task_ids(client, engine):
    scheduled = _task(client, status="next", scheduled_date=str(TOMORROW), time_slot="morning")
    job_id = _create_job(client, task_ids=[scheduled, scheduled], days=3)
    params = _job(engine, job_id).params
    assert [t["task_id"] for t in params["targets"]] == [scheduled]
    assert params["existing"] == []  # 対象自身は既存の割り当てに数えない
    assert len(params["calendar"]) == 3

    done = _task(client, status="done")
    url = "/api/ai/suggestions/schedule"
    assert client.post(url, json={"task_ids": [999]}).status_code == 404
    assert client.post(url, json={"task_ids": [done]}).status_code == 422
    assert client.post(url, json={"task_ids": []}).status_code == 422
    assert client.post(url, json={"days": 0}).status_code == 422


def test_calendar_marks_weekends_and_holidays(client, engine):
    with Session(engine) as s:
        s.add(Holiday(date=TOMORROW, name="独自休日", kind="custom"))
        s.commit()
    calendar = _job(engine, _create_job(client)).params["calendar"]
    by_date = {d["date"]: d for d in calendar}
    assert by_date[TOMORROW.isoformat()]["day_type"] == "holiday"
    assert by_date[TOMORROW.isoformat()]["holiday_names"] == ["独自休日"]
    for d in calendar:
        if d["date"] != TOMORROW.isoformat():
            expected = "holiday" if date.fromisoformat(d["date"]).weekday() >= 5 else "weekday"
            assert d["day_type"] == expected


def test_run_saves_validated_suggestions_without_changing_tasks(client, engine):
    a = _task(client, title="a")
    b = _task(client, title="b")
    fixed = _task(client, title="会議", fixed_at=_fixed_at(TOMORROW, 15))
    job_id = _create_job(client)
    provider = StubProvider(
        _output(
            _s(a, slot="evening", reason="夜が空いている"),
            _s(a, slot="morning"),  # 重複
            _s(999),  # 対象に無い
            {"task_id": "x", "scheduled_date": str(TOMORROW), "time_slot": "morning"},
            _s(b, slot="night"),  # 不正な枠
            _s(b, day=YESTERDAY),  # 過去日
            _s(b, day=TODAY + timedelta(days=30)),  # 期間外
            _s(b, day="2026-13-01"),  # 不正な日付
            _s(fixed, slot="morning"),  # 予定時刻の枠と食い違う
            "not an object",
        )
    )
    _run(engine, provider)

    job = _job(engine, job_id)
    assert job.status == "succeeded", job.error
    assert job.result["suggestions"] == [
        {
            "task_id": a,
            "title": "a",
            "scheduled_date": TOMORROW.isoformat(),
            "time_slot": "evening",
            "reason": "夜が空いている",
        }
    ]
    warned = [w["task_id"] for w in job.result["warnings"]]
    assert warned == [a, 999, None, b, b, b, b, fixed, None]
    assert "午後" in job.result["warnings"][7]["message"]

    # ツールは許可せず、データはプロンプトに埋め込む
    request = provider.calls[0]
    assert request.allowed_tools == ()
    assert '"title": "会議"' in request.prompt
    assert "{{context}}" not in request.prompt

    # 提案だけではタスクは変わらない
    task = client.get(f"/api/tasks/{a}").json()
    assert (task["scheduled_date"], task["time_slot"]) == (None, None)


def test_run_rejects_fixed_date_and_day_type_mismatch(client, engine):
    fixed = _task(client, title="会議", fixed_at=_fixed_at(TOMORROW, 9))
    # 期間内で、明日と平日/休日が異なる日
    tomorrow_holiday = TOMORROW.weekday() >= 5
    other = next(
        TOMORROW + timedelta(days=i)
        for i in range(1, 8)
        if ((TOMORROW + timedelta(days=i)).weekday() >= 5) != tomorrow_holiday
    )
    typed = _task(client, title="平日だけ", day_type="holiday" if tomorrow_holiday else "weekday")
    job_id = _create_job(client)
    _run(engine, StubProvider(_output(_s(fixed, day=other), _s(typed, day=other))))
    result = _job(engine, job_id).result
    assert result["suggestions"] == []
    assert [w["task_id"] for w in result["warnings"]] == [fixed, typed]


@pytest.mark.parametrize(
    "text",
    [
        "```json\n" + _output(_s(1)) + "\n```",
        "提案です。\n" + _output(_s(1)) + "\n以上です。",
        json.dumps([_s(1)]),
    ],
)
def test_run_parses_wrapped_output(client, engine, text):
    assert _task(client) == 1
    job_id = _create_job(client)
    _run(engine, StubProvider(text))
    job = _job(engine, job_id)
    assert job.status == "succeeded", job.error
    assert [s["task_id"] for s in job.result["suggestions"]] == [1]


@pytest.mark.parametrize("text", ["JSONではない", '{"other": []}'])
def test_run_fails_on_invalid_output(client, engine, text):
    _task(client)
    job_id = _create_job(client)
    _run(engine, StubProvider(text))
    job = _job(engine, job_id)
    assert job.status == "failed"
    assert job.error.startswith("ValueError: AI の出力")


def test_run_without_targets_does_not_call_ai(client, engine):
    job_id = _create_job(client)
    provider = StubProvider()
    _run(engine, provider)
    job = _job(engine, job_id)
    assert job.status == "succeeded"
    assert job.result["suggestions"] == []
    assert len(job.result["warnings"]) == 1
    assert provider.calls == []


def _succeeded_job(client, engine, *suggestions) -> int:
    job_id = _create_job(client)
    _run(engine, StubProvider(_output(*suggestions)))
    assert _job(engine, job_id).status == "succeeded"
    return job_id


def test_apply_updates_tasks_partially(client, engine):
    a = _task(client, title="a")
    b = _task(client, title="b")
    fixed = _task(client, title="会議", fixed_at=_fixed_at(TOMORROW, 15))
    not_suggested = _task(client, title="c")
    job_id = _succeeded_job(client, engine, _s(a), _s(b), _s(fixed, slot="afternoon"))

    day_after = TOMORROW + timedelta(days=1)
    res = client.post(
        f"/api/ai/suggestions/schedule/{job_id}/apply",
        json={
            "items": [
                # ユーザーが編集した値で反映する
                {"task_id": a, "scheduled_date": str(day_after), "time_slot": "evening"},
                # 予定時刻つきタスクの枠の食い違いは既存どおり 422
                {"task_id": fixed, "scheduled_date": str(TOMORROW), "time_slot": "morning"},
                {"task_id": not_suggested, "scheduled_date": str(TOMORROW), "time_slot": "morning"},
            ]
        },
    )
    assert res.status_code == 200
    results = {r["task_id"]: r for r in res.json()["results"]}
    assert results[a]["ok"] is True
    assert results[a]["task"]["scheduled_date"] == day_after.isoformat()
    assert (results[fixed]["ok"], results[fixed]["status_code"]) == (False, 422)
    assert (results[not_suggested]["ok"], results[not_suggested]["status_code"]) == (False, 422)

    task_a = client.get(f"/api/tasks/{a}").json()
    assert (task_a["scheduled_date"], task_a["time_slot"]) == (day_after.isoformat(), "evening")
    task_fixed = client.get(f"/api/tasks/{fixed}").json()
    assert task_fixed["scheduled_date"] is None
    assert client.get(f"/api/tasks/{b}").json()["scheduled_date"] is None

    # 反映後もジョブは履歴として残り、反映済みが記録される
    job = client.get(f"/api/ai/jobs/{job_id}").json()
    assert job["status"] == "succeeded"
    assert set(job["result"]["applied"]) == {str(a)}
    assert job["result"]["applied"][str(a)]["time_slot"] == "evening"

    # 二重反映は 409。未反映の項目は後から反映できる
    res = client.post(
        f"/api/ai/suggestions/schedule/{job_id}/apply",
        json={
            "items": [
                {"task_id": a, "scheduled_date": str(TOMORROW), "time_slot": "morning"},
                {"task_id": b, "scheduled_date": str(TOMORROW), "time_slot": "morning"},
                {"task_id": b, "scheduled_date": str(TOMORROW), "time_slot": "afternoon"},
            ]
        },
    )
    assert [(r["ok"], r["status_code"]) for r in res.json()["results"]] == [
        (False, 409),
        (True, None),
        (False, 409),
    ]
    assert client.get(f"/api/tasks/{a}").json()["time_slot"] == "evening"
    assert client.get(f"/api/tasks/{b}").json()["time_slot"] == "morning"


def test_apply_rejects_closed_and_deleted_tasks(client, engine):
    done = _task(client, title="done")
    deleted = _task(client, title="deleted")
    job_id = _succeeded_job(client, engine, _s(done), _s(deleted))
    client.post(f"/api/tasks/{done}/transition", json={"status": "done"})
    client.delete(f"/api/tasks/{deleted}")
    res = client.post(
        f"/api/ai/suggestions/schedule/{job_id}/apply",
        json={
            "items": [
                {"task_id": done, "scheduled_date": str(TOMORROW), "time_slot": "morning"},
                {"task_id": deleted, "scheduled_date": str(TOMORROW), "time_slot": "morning"},
            ]
        },
    )
    assert [r["status_code"] for r in res.json()["results"]] == [409, 404]


def test_apply_requires_succeeded_job(client, engine):
    a = _task(client)
    job_id = _create_job(client)
    body = {"items": [{"task_id": a, "scheduled_date": str(TOMORROW), "time_slot": "morning"}]}
    url = f"/api/ai/suggestions/schedule/{job_id}/apply"
    assert client.post(url, json=body).status_code == 409  # pending

    _run(engine, StubProvider("JSONではない"))
    assert client.post(url, json=body).status_code == 409  # failed
    assert client.get(f"/api/tasks/{a}").json()["scheduled_date"] is None

    assert client.post("/api/ai/suggestions/schedule/999/apply", json=body).status_code == 404
    assert client.post(url, json={"items": []}).status_code == 422
    bad_slot = {"items": [{"task_id": a, "scheduled_date": str(TOMORROW), "time_slot": "x"}]}
    assert client.post(url, json=bad_slot).status_code == 422


def test_handler_is_registered():
    from focara.ai import jobs

    assert jobs.get_handler(schedule_suggestion.KIND) is schedule_suggestion.run


def test_apply_rejects_date_different_from_fixed_at(client, engine):
    fixed = _task(client, title="会議", fixed_at=_fixed_at(TOMORROW, 15))
    job_id = _succeeded_job(client, engine, _s(fixed, slot="afternoon"))
    other_day = TOMORROW + timedelta(days=2)
    res = client.post(
        f"/api/ai/suggestions/schedule/{job_id}/apply",
        json={
            "items": [
                {"task_id": fixed, "scheduled_date": str(other_day), "time_slot": "afternoon"}
            ]
        },
    )
    assert [(r["ok"], r["status_code"]) for r in res.json()["results"]] == [(False, 422)]
    assert client.get(f"/api/tasks/{fixed}").json()["scheduled_date"] is None
    assert _job(engine, job_id).result.get("applied") is None

    res = client.post(
        f"/api/ai/suggestions/schedule/{job_id}/apply",
        json={
            "items": [{"task_id": fixed, "scheduled_date": str(TOMORROW), "time_slot": "afternoon"}]
        },
    )
    assert res.json()["results"][0]["ok"] is True


def test_fixed_tasks_outside_period_are_not_targets(client, engine):
    in_range = _task(client, title="明日の会議", fixed_at=_fixed_at(TOMORROW, 10))
    far = _task(client, title="来月の会議", fixed_at=_fixed_at(TODAY + timedelta(days=20), 10))
    past = _task(client, title="昨日の会議", fixed_at=_fixed_at(YESTERDAY, 10))
    params = _job(engine, _create_job(client)).params
    assert [t["task_id"] for t in params["targets"]] == [in_range]
    url = "/api/ai/suggestions/schedule"
    assert client.post(url, json={"task_ids": [far]}).status_code == 422
    assert client.post(url, json={"task_ids": [past]}).status_code == 422
    assert client.post(url, json={"task_ids": [far], "days": 31}).status_code == 202


def _local_dt(day: date, hour: int) -> datetime:
    return datetime.combine(day, time(hour)).astimezone()


def test_current_state_closes_today_after_day_end_hour():
    state = schedule_suggestion.current_state(_local_dt(TODAY, 13), 22)
    assert (state["today"], state["current_slot"], state["first_open_slot"]) == (
        TODAY.isoformat(),
        "afternoon",
        "afternoon",
    )
    state = schedule_suggestion.current_state(_local_dt(TODAY, 23), 22)
    assert (state["current_slot"], state["first_open_slot"]) == ("evening", None)


def _params(**overrides) -> dict:
    state = schedule_suggestion.current_state(_local_dt(TODAY, 9), 22)
    target = {
        "task_id": 1,
        "title": "a",
        "fixed_slot": None,
        "fixed_date": None,
        "day_type": None,
    }
    calendar = [
        {"date": (TODAY + timedelta(days=i)).isoformat(), "day_type": "weekday"} for i in range(3)
    ]
    return {**state, "days": 3, "calendar": calendar, "targets": [target], **overrides}


@pytest.mark.parametrize(
    ("now", "day", "slot", "ok"),
    [
        (_local_dt(TODAY, 9), TODAY, "morning", True),
        (_local_dt(TODAY, 13), TODAY, "morning", False),  # 実行時点で過ぎた枠
        (_local_dt(TODAY, 13), TODAY, "afternoon", True),
        (_local_dt(TODAY, 23), TODAY, "evening", False),  # day_end_hour を過ぎた
        (_local_dt(TOMORROW, 9), TODAY, "evening", False),  # 実行時点では過去日
        (_local_dt(TOMORROW, 9), TOMORROW, "morning", True),
    ],
)
def test_run_validates_with_current_time(now, day, slot, ok):
    provider = StubProvider(_output(_s(1, day=day, slot=slot)))
    result = schedule_suggestion.run(provider, _params(), now=now)
    assert (len(result["suggestions"]) == 1) is ok
    # プロンプトにも実行時点の今日・枠を渡す
    assert f'"now": "{now.isoformat(timespec="minutes")}"' in provider.calls[0].prompt


def test_job_targets_include_due_date(client, engine):
    _task(client, title="期限あり", due_date=str(TOMORROW))
    _task(client, title="期限なし")
    res = client.post("/api/ai/suggestions/schedule")
    targets = _job(engine, res.json()["job_id"]).params["targets"]
    assert [t["due_date"] for t in targets] == [TOMORROW.isoformat(), None]


def test_run_rejects_date_after_due_date(client, engine):
    later = TOMORROW + timedelta(days=1)
    late = _task(client, title="期限超え", due_date=str(TOMORROW))
    on_due = _task(client, title="期限当日", due_date=str(TOMORROW))
    overdue = _task(client, title="期限切れ", due_date=str(YESTERDAY))
    fixed = _task(client, title="会議", due_date=str(TODAY), fixed_at=_fixed_at(TOMORROW, 9))
    job_id = _create_job(client)
    output = _output(_s(late, day=later), _s(on_due), _s(overdue, day=later), _s(fixed))
    _run(engine, StubProvider(output))
    result = _job(engine, job_id).result
    assert [s["task_id"] for s in result["suggestions"]] == [on_due, overdue, fixed]
    assert [w["task_id"] for w in result["warnings"]] == [late]
