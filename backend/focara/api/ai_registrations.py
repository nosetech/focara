"""AI 登録タスクの確認・承認・取り消し API(docs/architecture.md 4-4)。

- GET  /api/ai/registrations: 未確認(source=ai かつ ai_reviewed_at IS NULL)のタスクを
  新しい順に返す。
- GET  /api/ai/registrations/count: 未確認の件数(ナビゲーションのバッジ用)。
- POST /api/ai/registrations/review: 承認(ai_reviewed_at を現在時刻にする)。
- POST /api/ai/registrations/revert: 取り消し(タスクを削除する)。

承認・取り消しは項目ごとに結果を返し、一部が不正でも全体は失敗にしない。
"""

import threading
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from focara.api.deps import SessionDep
from focara.api.tasks import Status, TaskOut
from focara.db.models import Task, TaskLog

router = APIRouter(prefix="/api/ai/registrations", tags=["ai"])

# 承認・取り消しは直列に行う(同時に取り消しと承認が走って判定が食い違わないように)。
# バックエンドは1プロセスで動かす前提(docs/architecture.md 4-2)。
_lock = threading.Lock()

# 登録直後の created_at と updated_at は別々に採番されるため、
# この差までは「登録後に編集されていない」とみなす
EDIT_TOLERANCE = timedelta(seconds=1)

TaskIds = Annotated[list[int], Field(min_length=1, max_length=500)]

ReviewResult = Literal["ok", "not_found", "already_reviewed"]
RevertResult = Literal["ok", "not_found", "not_revertable"]


class RegistrationList(BaseModel):
    items: list[TaskOut]
    # 絞り込みに関係ない未確認の総数(バッジ用)
    unreviewed_count: int


class RegistrationCount(BaseModel):
    unreviewed_count: int


class TaskIdsRequest(BaseModel):
    task_ids: TaskIds


class ReviewItem(BaseModel):
    task_id: int
    result: ReviewResult


class ReviewResponse(BaseModel):
    results: list[ReviewItem]


class RevertItem(BaseModel):
    task_id: int
    result: RevertResult
    # not_revertable の理由
    reason: str | None = None


class RevertResponse(BaseModel):
    results: list[RevertItem]


def _unreviewed():
    return (Task.source == "ai", Task.ai_reviewed_at.is_(None))


def _count(session: Session) -> int:
    return session.scalar(select(func.count()).select_from(Task).where(*_unreviewed())) or 0


def _unique(ids: list[int]) -> list[int]:
    return list(dict.fromkeys(ids))


@router.get("", response_model=RegistrationList)
def list_registrations(
    session: SessionDep,
    status: Status | None = None,
    registered_from: AwareDatetime | None = None,
    registered_to: AwareDatetime | None = None,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> RegistrationList:
    """未確認の AI 登録タスクを、登録が新しい順に返す。

    registered_from は以上、registered_to は未満。
    """
    stmt = select(Task).where(*_unreviewed()).order_by(Task.created_at.desc(), Task.id.desc())
    if status is not None:
        stmt = stmt.where(Task.status == status)
    if registered_from is not None:
        stmt = stmt.where(Task.created_at >= registered_from)
    if registered_to is not None:
        stmt = stmt.where(Task.created_at < registered_to)
    if limit is not None:
        stmt = stmt.limit(limit)
    items = list(session.scalars(stmt))
    return RegistrationList(
        items=[TaskOut.model_validate(t) for t in items], unreviewed_count=_count(session)
    )


@router.get("/count", response_model=RegistrationCount)
def count_registrations(session: SessionDep) -> RegistrationCount:
    return RegistrationCount(unreviewed_count=_count(session))


@router.post("/review", response_model=ReviewResponse)
def review_registrations(body: TaskIdsRequest, session: SessionDep) -> ReviewResponse:
    """承認する。確認済みになり、一覧から消える。"""
    now = datetime.now(UTC)
    results: list[ReviewItem] = []
    with _lock:
        for task_id in _unique(body.task_ids):
            task = session.get(Task, task_id)
            if task is None or task.source != "ai":
                results.append(ReviewItem(task_id=task_id, result="not_found"))
            elif task.ai_reviewed_at is not None:
                results.append(ReviewItem(task_id=task_id, result="already_reviewed"))
            else:
                task.ai_reviewed_at = now
                results.append(ReviewItem(task_id=task_id, result="ok"))
        session.commit()
    return ReviewResponse(results=results)


def revert_blocker(task: Task) -> str | None:
    """取り消せない理由を返す(取り消せるなら None)。

    取り消せるのは、未確認の AI 登録タスクで、登録後にユーザーが着手・編集していないものだけ。
    - 着手: status が inbox 以外
    - 編集: updated_at が created_at より EDIT_TOLERANCE を超えて進んでいる
    """
    if task.source != "ai":
        return "AI が登録したタスクではありません"
    if task.habit_id is not None:
        return "習慣から生成されたタスクです"
    if task.ai_reviewed_at is not None:
        return "確認済みです"
    if task.status != "inbox":
        return "登録後にステータスが変更されています"
    if task.updated_at - task.created_at > EDIT_TOLERANCE:
        return "登録後に編集されています"
    return None


@router.post("/revert", response_model=RevertResponse)
def revert_registrations(body: TaskIdsRequest, session: SessionDep) -> RevertResponse:
    """取り消す(タスクを削除する)。取り消せないものは削除せず not_revertable を返す。"""
    results: list[RevertItem] = []
    with _lock:
        for task_id in _unique(body.task_ids):
            task = session.get(Task, task_id)
            if task is None:
                results.append(RevertItem(task_id=task_id, result="not_found"))
                continue
            reason = revert_blocker(task)
            if reason is not None:
                results.append(RevertItem(task_id=task_id, result="not_revertable", reason=reason))
                continue
            session.execute(
                delete(TaskLog).where(TaskLog.task_id == task.id, TaskLog.habit_id.is_(None))
            )
            session.delete(task)
            results.append(RevertItem(task_id=task_id, result="ok"))
        session.commit()
    return RevertResponse(results=results)
