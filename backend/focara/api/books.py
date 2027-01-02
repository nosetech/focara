"""読書の本(親)と章ごとの子タスクの API。子は通常のタスクとして扱う。"""

import threading
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import case, delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from focara.ai import jobs, reading_summary
from focara.api.ai_jobs import JobStatus
from focara.api.deps import SessionDep
from focara.api.tasks import TaskOut, ensure_project_open
from focara.db.models import AIJob, Book, Task, TaskLog

router = APIRouter(prefix="/api/books", tags=["books"])

DEFAULT_MINUTES_PER_PAGE = 2
# 同じ本の要約の確認と登録の間に、別のリクエストが割り込まないようにする
_summary_lock = threading.Lock()

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
# SQLite の整数を超える値や、見積があふれる値を拒否する
Page = Annotated[int, Field(ge=1, le=100_000)]
MinutesPerPage = Annotated[int, Field(ge=1, le=60)]


class ChapterIn(BaseModel):
    """子タスク1件分。節の単位では title が節の名前、chapter_title が章の名前。"""

    title: Title
    chapter_title: Title | None = None
    page_start: Page | None = None
    page_end: Page | None = None

    @model_validator(mode="after")
    def _check_range(self) -> "ChapterIn":
        start, end = self.page_start, self.page_end
        if start is not None and end is not None and end < start:
            raise ValueError("終了ページは開始ページ以降にしてください")
        return self


class BookFields(BaseModel):
    author: str | None = None
    total_pages: Page | None = None
    # null(空欄)は既定の 2 分
    minutes_per_page: MinutesPerPage | None = None
    project_id: int | None = None


class BookCreate(BookFields):
    title: Title
    # 並び順がそのまま章の順番になる
    chapters: list[ChapterIn] = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def _check_pages(self) -> "BookCreate":
        # 直前までの章の、分かっている最後のページ(境界の同じページは次の章の開始にできる)
        last = 0
        for number, chapter in enumerate(self.chapters, 1):
            # 開始ページが分からない章は、終了ページで順序を確認する
            first = chapter.page_start or chapter.page_end
            if first is not None and first < last:
                raise ValueError(f"{number} 番目の章のページが、前の章と重なっています")
            for page in (chapter.page_start, chapter.page_end):
                if page is None:
                    continue
                if self.total_pages is not None and page > self.total_pages:
                    raise ValueError(f"{number} 番目の章が総ページ数を超えています")
                last = max(last, page)
        return self


class BookUpdate(BookFields):
    """部分更新。本の項目だけを変え、登録済みの子タスクには反映しない。"""

    title: Title | None = None


class BookOut(BookFields):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    minutes_per_page: int
    summary: str | None = None
    summary_generated_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    # 進捗。章数は残っている子タスクの数、ページ数は完了した章のページ数の合計
    total_chapters: int = 0
    done_chapters: int = 0
    done_pages: int = 0
    # 節の単位のタスクがある本は、件数を「章」ではなくタスクで表す
    has_sections: bool = False


class BookTaskOut(TaskOut):
    chapter_order: int | None = None
    chapter_title: str | None = None


class SummaryJob(BaseModel):
    """直近の要約ジョブの状態。"""

    model_config = ConfigDict(from_attributes=True)

    id: int
    status: JobStatus
    error: str | None
    started_at: datetime | None


class SummaryCreated(BaseModel):
    job_id: int


class BookDetail(BookOut):
    tasks: list[BookTaskOut] = []
    summary_job: SummaryJob | None = None
    # 今の要約のもとにした章のメモの数
    summary_memo_count: int | None = None


def _progress(session: Session, book_id: int | None = None) -> dict[int, dict[str, int]]:
    done = Task.status == "done"
    stmt = (
        select(
            Task.book_id,
            func.count().label("total_chapters"),
            func.sum(case((done, 1), else_=0)).label("done_chapters"),
            func.count(Task.chapter_title).label("sections"),
        )
        .where(Task.book_id.is_not(None))
        .group_by(Task.book_id)
    )
    if book_id is not None:
        stmt = stmt.where(Task.book_id == book_id)
    pages = _done_pages(session, book_id)
    return {
        row.book_id: {
            "total_chapters": row.total_chapters,
            "done_chapters": row.done_chapters,
            "done_pages": pages.get(row.book_id, 0),
            "has_sections": row.sections > 0,
        }
        for row in session.execute(stmt)
    }


def _done_pages(session: Session, book_id: int | None) -> dict[int, int]:
    """本ごとの完了したページ数。複数のタスクが含むページは1回だけ数える。"""
    # ページ範囲が分からないタスクは含めない
    stmt = (
        select(Task.book_id, Task.page_start, Task.page_end)
        .where(
            Task.book_id.is_not(None),
            Task.status == "done",
            Task.page_start.is_not(None),
            Task.page_end.is_not(None),
        )
        .order_by(Task.book_id, Task.page_start)
    )
    if book_id is not None:
        stmt = stmt.where(Task.book_id == book_id)
    totals: dict[int, int] = {}
    last: dict[int, int] = {}  # 本ごとの、数え終えた最後のページ
    for row in session.execute(stmt):
        counted = last.get(row.book_id, 0)
        added = max(0, row.page_end - max(row.page_start - 1, counted))
        totals[row.book_id] = totals.get(row.book_id, 0) + added
        last[row.book_id] = max(counted, row.page_end)
    return totals


def _to_out(book: Book, progress: dict[int, dict[str, int]]) -> BookOut:
    columns = {c.key: getattr(book, c.key) for c in Book.__table__.columns}
    return BookOut(**columns, **progress.get(book.id, {}))


def _to_detail(session: Session, book: Book) -> BookDetail:
    tasks = session.scalars(
        select(Task).where(Task.book_id == book.id).order_by(Task.chapter_order, Task.id)
    )
    out = _to_out(book, _progress(session, book.id))
    latest = reading_summary.latest_job(session, book.id)
    used = reading_summary.latest_job(session, book.id, "succeeded")
    return BookDetail(
        **out.model_dump(),
        tasks=[BookTaskOut.model_validate(t) for t in tasks],
        summary_job=None if latest is None else SummaryJob.model_validate(latest),
        summary_memo_count=None if used is None else len(used.params["chapters"]),
    )


def _get_or_404(session: Session, book_id: int) -> Book:
    book = session.get(Book, book_id)
    if book is None:
        raise HTTPException(404, "本が見つかりません")
    return book


def _commit(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError as e:
        session.rollback()
        raise HTTPException(422, f"不正な値です(プロジェクト): {e.orig}") from e


def _estimate(chapter: ChapterIn, minutes_per_page: int) -> int | None:
    """ページ数 × 1ページあたりの分数。ページ数が分からない章は空にする。"""
    if chapter.page_start is None or chapter.page_end is None:
        return None
    return (chapter.page_end - chapter.page_start + 1) * minutes_per_page


def _task_title(book_title: str, chapter: ChapterIn) -> str:
    names = [chapter.chapter_title, chapter.title]
    return f"{book_title}: {' / '.join(n for n in names if n)}"


@router.get("", response_model=list[BookOut])
def list_books(session: SessionDep) -> list[BookOut]:
    progress = _progress(session)
    return [_to_out(b, progress) for b in session.scalars(select(Book).order_by(Book.id))]


@router.get("/{book_id}", response_model=BookDetail)
def get_book(book_id: int, session: SessionDep) -> BookDetail:
    return _to_detail(session, _get_or_404(session, book_id))


@router.post("", response_model=BookDetail, status_code=201)
def create_book(body: BookCreate, session: SessionDep) -> BookDetail:
    """本と章(または節)ごとの子タスクを1トランザクションで登録する。"""
    ensure_project_open(session, body.project_id)
    values = body.model_dump(exclude={"chapters"})
    values["minutes_per_page"] = body.minutes_per_page or DEFAULT_MINUTES_PER_PAGE
    book = Book(**values)
    book.tasks = [
        Task(
            title=_task_title(book.title, chapter),
            status="next",
            source="user",
            project_id=body.project_id,
            estimate_minutes=_estimate(chapter, book.minutes_per_page),
            page_start=chapter.page_start,
            page_end=chapter.page_end,
            chapter_order=order,
            chapter_title=chapter.chapter_title,
        )
        for order, chapter in enumerate(body.chapters)
    ]
    session.add(book)
    _commit(session)
    return _to_detail(session, book)


@router.patch("/{book_id}", response_model=BookDetail)
def update_book(book_id: int, body: BookUpdate, session: SessionDep) -> BookDetail:
    book = _get_or_404(session, book_id)
    values = body.model_dump(exclude_unset=True)
    if "title" in values and values["title"] is None:
        raise HTTPException(422, "title は null にできません")
    if "minutes_per_page" in values:
        values["minutes_per_page"] = values["minutes_per_page"] or DEFAULT_MINUTES_PER_PAGE
    if "project_id" in values and values["project_id"] != book.project_id:
        ensure_project_open(session, values["project_id"])
    total = values.get("total_pages")
    if total is not None:
        last = session.scalar(
            select(func.max(func.coalesce(Task.page_end, Task.page_start))).where(
                Task.book_id == book.id
            )
        )
        if last is not None and total < last:
            raise HTTPException(422, "総ページ数は、章のページより小さくできません")
    for key, value in values.items():
        setattr(book, key, value)
    _commit(session)
    return _to_detail(session, book)


@router.post("/{book_id}/summary", response_model=SummaryCreated, status_code=202)
def create_summary(book_id: int, session: SessionDep) -> SummaryCreated:
    """章のメモを1ページにまとめる要約ジョブを登録する。読了前でも実行できる。"""
    with _summary_lock:
        book = _get_or_404(session, book_id)
        latest = reading_summary.latest_job(session, book.id)
        if latest is not None and latest.status in ("pending", "running"):
            raise HTTPException(409, "この本の要約は、すでに作成中です")
        try:
            job = reading_summary.enqueue(session, book)
        except reading_summary.NoMemoError as e:
            raise HTTPException(422, str(e)) from e
        return SummaryCreated(job_id=job.id)


@router.delete("/{book_id}", status_code=204)
def delete_book(book_id: int, session: SessionDep) -> Response:
    """削除: 完了していない子は予定日にかかわらず削除し、完了済みは book_id=NULL で残す。"""
    book = _get_or_404(session, book_id)
    # 順番待ちの要約は実行しても使い道が無いので取り消す
    for job_id in session.scalars(
        reading_summary.jobs_of(book.id)
        .with_only_columns(AIJob.id)
        .where(AIJob.status == "pending")
    ).all():
        jobs.cancel(session, job_id)
    book = _get_or_404(session, book_id)
    open_tasks = session.scalars(
        select(Task).where(Task.book_id == book.id, Task.status != "done")
    ).all()
    # 削除する子の後回しの記録は、タスクの削除と同じく一緒に消す
    session.execute(
        delete(TaskLog).where(
            TaskLog.task_id.in_([t.id for t in open_tasks]), TaskLog.habit_id.is_(None)
        )
    )
    for task in open_tasks:
        session.delete(task)
    session.flush()
    # 残る子の book_id は外部キー(ON DELETE SET NULL)で外れる
    session.expire(book, ["tasks"])
    session.delete(book)
    session.commit()
    return Response(status_code=204)
