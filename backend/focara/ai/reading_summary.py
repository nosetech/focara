"""読書の章のメモを1ページの要約にまとめる(docs/requirements.md 2.9.4)。

- 章のメモは、ジョブ登録時に DB から集めて params に保存する。ハンドラは DB を触らない。
- AI(`claude -p`)にはツールを持たせず、利用者の設定も引き継がない。
- 成功したときだけ books.summary / summary_generated_at を更新する(失敗は以前の要約を残す)。
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from focara.ai import jobs
from focara.ai.base import AIProvider, AIRequest
from focara.db.models import AIJob, Book, Task

KIND = "reading_summary"
PROMPT_PATH = Path(__file__).parent / "prompts" / "reading_summary.md"
MAX_SUMMARY_LENGTH = 20_000

# 出力全体がコードブロックで囲まれていたときに外す
_FENCE = re.compile(r"\A```(?:markdown|md)?[ \t]*\n(.*)\n```\Z", re.DOTALL)


class NoMemoError(ValueError):
    """メモが1件もなく、要約できない。"""


def jobs_of(book_id: int) -> Select[tuple[AIJob]]:
    return select(AIJob).where(AIJob.kind == KIND, AIJob.params["book_id"].as_integer() == book_id)


def latest_job(session: Session, book_id: int, status: str | None = None) -> AIJob | None:
    stmt = jobs_of(book_id).order_by(AIJob.id.desc()).limit(1)
    if status is not None:
        stmt = stmt.where(AIJob.status == status)
    return session.scalar(stmt)


def chapter_memos(session: Session, book: Book) -> list[dict[str, str]]:
    """メモのある章・節を読む順に返す。節は所属する章の名前(chapter)を持つ。"""
    tasks = session.scalars(
        select(Task).where(Task.book_id == book.id).order_by(Task.chapter_order, Task.id)
    )
    prefix = f"{book.title}: "
    memos = []
    for t in tasks:
        if not (t.memo and t.memo.strip()):
            continue
        memo = {"title": t.title.removeprefix(prefix), "memo": t.memo.strip()}
        if t.chapter_title:
            memo["title"] = memo["title"].removeprefix(f"{t.chapter_title} / ")
            memo["chapter"] = t.chapter_title
        memos.append(memo)
    return memos


def _by_chapter(memos: list[dict[str, str]]) -> list[dict[str, Any]]:
    """節のメモを章ごとにまとめる(読む順で隣り合う同じ章の節を1つにする)。"""
    chapters: list[dict[str, Any]] = []
    for memo in memos:
        name = memo.get("chapter")
        if name is None:
            chapters.append(memo)
            continue
        if not chapters or "sections" not in chapters[-1] or chapters[-1]["title"] != name:
            chapters.append({"title": name, "sections": []})
        chapters[-1]["sections"].append({"title": memo["title"], "memo": memo["memo"]})
    return chapters


def enqueue(session: Session, book: Book) -> AIJob:
    """要約ジョブを登録して commit する。メモが無ければ NoMemoError。"""
    chapters = chapter_memos(session, book)
    if not chapters:
        raise NoMemoError("章のメモがまだないため、要約は作れません")
    params = {"book_id": book.id, "title": book.title, "chapters": chapters}
    job = jobs.enqueue(session, KIND, params)
    session.commit()
    return job


def build_prompt(params: dict[str, Any]) -> str:
    template = PROMPT_PATH.read_text(encoding="utf-8")
    book = {"title": params["title"], "chapters": _by_chapter(params["chapters"])}
    return template.replace("{{book}}", json.dumps(book, ensure_ascii=False, indent=2))


def run(provider: AIProvider, params: dict[str, Any]) -> dict[str, Any]:
    """ジョブのハンドラ。要約の Markdown を返す。"""
    result = provider.run(AIRequest(prompt=build_prompt(params), tools=(), isolated=True))
    text = result.text.strip()
    if fenced := _FENCE.match(text):
        text = fenced.group(1).strip()
    if not text:
        raise ValueError("AI の出力が空でした")
    if len(text) > MAX_SUMMARY_LENGTH:
        raise ValueError("AI の出力が長すぎます")
    return {"summary": text}


def apply(session: Session, params: dict[str, Any], result: dict[str, Any] | None) -> None:
    """成功した要約を本に保存する。本が削除されていれば何もしない。"""
    book = session.get(Book, params["book_id"])
    if book is None or result is None:
        return
    book.summary = result["summary"]
    book.summary_generated_at = datetime.now(UTC)


jobs.register_handler(KIND, run)
jobs.register_apply(KIND, apply)
