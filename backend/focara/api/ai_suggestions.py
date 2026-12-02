"""AI によるいつやるかの提案 API(docs/requirements.md 2.4)。

- POST /api/ai/suggestions/schedule: 提案ジョブを登録して job_id を返す。
  結果(提案・警告)は GET /api/ai/jobs/{id} で取得する。
- POST /api/ai/suggestions/schedule/{job_id}/apply: ユーザーが確認・編集した提案をタスクに反映する。

提案ジョブの result は {"suggestions": [...], "warnings": [...], "applied": {task_id: {...}}}。
applied は反映済みの項目の記録で、同じ提案の二重反映を防ぐ(反映後もジョブは履歴として残す)。
"""

from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from focara.ai import schedule_suggestion
from focara.api.deps import ConfigDep, SessionDep
from focara.api.tasks import TaskOut, TaskUpdate, TimeSlot, update_task
from focara.db.models import AIJob, Task

router = APIRouter(prefix="/api/ai/suggestions/schedule", tags=["ai"])


class ScheduleSuggestionRequest(BaseModel):
    # 省略時は、日付か枠が未設定・予定日が過ぎた未完了タスクの全て
    task_ids: Annotated[list[int], Field(min_length=1)] | None = None
    days: int = Field(
        default=schedule_suggestion.DEFAULT_DAYS, ge=1, le=schedule_suggestion.MAX_DAYS
    )


class ScheduleSuggestionCreated(BaseModel):
    job_id: int
    target_count: int


class ApplyItem(BaseModel):
    task_id: int
    scheduled_date: date
    time_slot: TimeSlot


class ApplyRequest(BaseModel):
    items: Annotated[list[ApplyItem], Field(min_length=1)]


class ApplyItemResult(BaseModel):
    task_id: int
    ok: bool
    # 失敗時の HTTP ステータス相当(404 / 409 / 422)と理由
    status_code: int | None = None
    detail: str | None = None
    task: TaskOut | None = None


class ApplyResponse(BaseModel):
    job_id: int
    results: list[ApplyItemResult]


@router.post("", response_model=ScheduleSuggestionCreated, status_code=202)
def create_schedule_suggestion(
    session: SessionDep, config: ConfigDep, body: ScheduleSuggestionRequest | None = None
) -> ScheduleSuggestionCreated:
    """提案ジョブを登録する。この時点ではタスクを変更しない。"""
    body = body or ScheduleSuggestionRequest()
    try:
        params = schedule_suggestion.build_params(
            session,
            now=datetime.now(UTC),
            day_end_hour=config.ui.day_end_hour,
            task_ids=body.task_ids,
            days=body.days,
        )
    except schedule_suggestion.TaskSelectionError as e:
        raise HTTPException(404 if e.not_found else 422, str(e)) from e
    job = schedule_suggestion.enqueue(session, params)
    session.commit()
    return ScheduleSuggestionCreated(job_id=job.id, target_count=len(params["targets"]))


def _get_job_or_404(session: Session, job_id: int) -> AIJob:
    job = session.get(AIJob, job_id)
    if job is None or job.kind != schedule_suggestion.KIND:
        raise HTTPException(404, "提案ジョブが見つかりません")
    return job


def _fail(task_id: int, status_code: int, detail: str) -> ApplyItemResult:
    return ApplyItemResult(task_id=task_id, ok=False, status_code=status_code, detail=detail)


def _apply_one(session: Session, job: AIJob, item: ApplyItem) -> ApplyItemResult:
    result: dict[str, Any] = job.result or {}
    suggested = {s["task_id"] for s in result.get("suggestions", [])}
    if item.task_id not in suggested:
        return _fail(item.task_id, 422, "この提案ジョブに含まれないタスクです")
    if str(item.task_id) in (result.get("applied") or {}):
        return _fail(item.task_id, 409, "この提案はすでに反映済みです")
    task = session.get(Task, item.task_id)
    if task is None:
        return _fail(item.task_id, 404, "タスクが見つかりません")
    if task.status in schedule_suggestion.CLOSED_STATUSES:
        return _fail(item.task_id, 409, "完了・キャンセル済みのタスクには反映できません")
    try:
        # 既存のタスク更新ロジックで反映する(予定時刻つきタスクの枠の食い違いは 422)
        updated = update_task(
            item.task_id,
            TaskUpdate(scheduled_date=item.scheduled_date, time_slot=item.time_slot),
            session,
        )
    except HTTPException as e:
        session.rollback()
        return _fail(item.task_id, e.status_code, str(e.detail))
    out = TaskOut.model_validate(updated)

    # 反映済みとして記録する(JSON 列は再代入しないと変更が検出されない)
    applied = dict(result.get("applied") or {})
    applied[str(item.task_id)] = {
        "scheduled_date": item.scheduled_date.isoformat(),
        "time_slot": item.time_slot,
        "applied_at": datetime.now(UTC).isoformat(),
    }
    job.result = {**result, "applied": applied}
    session.commit()
    return ApplyItemResult(task_id=item.task_id, ok=True, task=out)


@router.post("/{job_id}/apply", response_model=ApplyResponse)
def apply_schedule_suggestion(
    job_id: int, body: ApplyRequest, session: SessionDep
) -> ApplyResponse:
    """提案(ユーザーが編集した日付・枠)をタスクに反映する。

    ジョブが succeeded でなければ 409。項目ごとに反映し、一部が失敗しても他は反映する。
    """
    job = _get_job_or_404(session, job_id)
    if job.status != "succeeded":
        raise HTTPException(409, "完了(succeeded)した提案ジョブだけ反映できます")
    results = [_apply_one(session, job, item) for item in body.items]
    return ApplyResponse(job_id=job_id, results=results)
