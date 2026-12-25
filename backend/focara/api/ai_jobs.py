"""AI ジョブの参照・キャンセル API。

ジョブの登録は用途別の機能から focara.ai.jobs.enqueue で行う(汎用の登録 API は公開しない)。
"""

from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select

from focara.ai import jobs
from focara.api.deps import SessionDep
from focara.db.models import AIJob

router = APIRouter(prefix="/api/ai/jobs", tags=["ai"])

JobStatus = Literal["pending", "running", "succeeded", "failed", "cancelled"]


class AIJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    status: JobStatus
    params: dict[str, Any] | None
    result: dict[str, Any] | None
    error: str | None
    log_path: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


def _get_or_404(session, job_id: int) -> AIJob:
    job = session.get(AIJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="AIジョブが見つかりません")
    return job


@router.get("", response_model=list[AIJobOut])
def list_jobs(
    session: SessionDep,
    status: JobStatus | None = None,
    kind: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[AIJob]:
    """新しい順に返す。status / kind で絞り込める。"""
    stmt = select(AIJob).order_by(AIJob.id.desc()).limit(limit)
    if status is not None:
        stmt = stmt.where(AIJob.status == status)
    if kind is not None:
        stmt = stmt.where(AIJob.kind == kind)
    return list(session.scalars(stmt))


@router.get("/{job_id}", response_model=AIJobOut)
def get_job(job_id: int, session: SessionDep) -> AIJob:
    return _get_or_404(session, job_id)


@router.post("/{job_id}/cancel", response_model=AIJobOut)
def cancel_job(job_id: int, session: SessionDep) -> AIJob:
    """pending のジョブだけキャンセルできる(cancelled にする)。それ以外は 409。"""
    _get_or_404(session, job_id)
    if not jobs.cancel(session, job_id):
        session.rollback()
        raise HTTPException(status_code=409, detail="待機中(pending)のジョブだけキャンセルできます")
    session.commit()
    job = _get_or_404(session, job_id)
    jobs.run_cleanup(job.kind, job.params)
    return job
