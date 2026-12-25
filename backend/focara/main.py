import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import date

import uvicorn
from fastapi import FastAPI
from sqlalchemy.orm import Session

from focara.ai import toc_import
from focara.ai.jobs import JobRunner
from focara.api.ai_jobs import router as ai_jobs_router
from focara.api.ai_registrations import router as ai_registrations_router
from focara.api.ai_suggestions import router as ai_suggestions_router
from focara.api.books import router as books_router
from focara.api.config import router as config_router
from focara.api.deps import get_ai_provider, get_config, get_engine
from focara.api.habits import router as habits_router
from focara.api.holidays import router as holidays_router
from focara.api.logs import router as logs_router
from focara.api.projects import router as projects_router
from focara.api.properties import router as properties_router
from focara.api.schedule import router as schedule_router
from focara.api.tasks import router as tasks_router
from focara.api.toc_imports import router as toc_imports_router
from focara.config import BACKEND_HOST, load_config
from focara.db import create_db_engine, upgrade_db
from focara.habit_generator import auto_cancel_overdue, carry_over_overdue, generate_all
from focara.process_title import apply_process_name
from focara.task_status import release_due_waiting

RELEASE_INTERVAL_SECONDS = 60
HABIT_CHECK_INTERVAL_SECONDS = 60


def _release_due() -> None:
    with Session(app.dependency_overrides.get(get_engine, get_engine)()) as session:
        release_due_waiting(session)


async def _release_loop() -> None:
    """待ち日時を過ぎた条件待ちタスクを定期的に next へ戻す。"""
    while True:
        try:
            await asyncio.to_thread(_release_due)
        except Exception:  # noqa: BLE001  一時的な失敗でループを止めない
            logging.getLogger(__name__).exception("条件待ちタスクの復帰に失敗しました")
        await asyncio.sleep(RELEASE_INTERVAL_SECONDS)


def _generate_habits() -> None:
    ahead = app.dependency_overrides.get(get_config, get_config)().habit.generate_ahead_days
    with Session(app.dependency_overrides.get(get_engine, get_engine)()) as session:
        today = date.today()
        generate_all(session, today, ahead)
        auto_cancel_overdue(session, today)
        carry_over_overdue(session, today)
        session.commit()


async def _habit_loop() -> None:
    """起動時と日付が変わったときに、習慣の子タスクを先行生成する。"""
    last: date | None = None
    while True:
        today = date.today()
        if today != last:
            try:
                await asyncio.to_thread(_generate_habits)
                last = today
            except Exception:  # noqa: BLE001  失敗してもループは止めず、次の周期で再試行する
                logging.getLogger(__name__).exception("習慣の子タスク生成に失敗しました")
        await asyncio.sleep(HABIT_CHECK_INTERVAL_SECONDS)


def _override(dep):
    return app.dependency_overrides.get(dep, dep)


def _purge_toc_images() -> None:
    """前回の起動で残った目次の画像を消す(順番待ちのジョブの分は残す)。"""
    try:
        with Session(_override(get_engine)()) as session:
            toc_import.purge_orphans(session, toc_import.images_root(_override(get_config)()))
    except Exception:  # noqa: BLE001  失敗しても起動は続ける
        logging.getLogger(__name__).exception("目次の画像の後始末に失敗しました")


def _job_runner() -> JobRunner:
    return JobRunner(
        engine_factory=lambda: _override(get_engine)(),
        provider_factory=lambda: _override(get_ai_provider)(),
        max_concurrency=_override(get_config)().ai.max_concurrency,
    )


@asynccontextmanager
async def lifespan(_: FastAPI):
    await asyncio.to_thread(_purge_toc_images)
    tasks = [
        asyncio.create_task(_release_loop()),
        asyncio.create_task(_habit_loop()),
        # 起動時に中断ジョブを回収し、AI ジョブを上限の範囲で実行し続ける
        asyncio.create_task(_job_runner().run_forever()),
    ]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()


app = FastAPI(title="Focara", lifespan=lifespan)
app.include_router(config_router)
app.include_router(projects_router)
app.include_router(tasks_router)
app.include_router(schedule_router)
app.include_router(properties_router)
app.include_router(logs_router)
app.include_router(habits_router)
app.include_router(ai_jobs_router)
app.include_router(ai_suggestions_router)
app.include_router(ai_registrations_router)
app.include_router(holidays_router)
app.include_router(books_router)
app.include_router(toc_imports_router)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


def run() -> None:
    apply_process_name()
    # 常に 127.0.0.1 に bind する。公開は frontend 側のみで行う。
    cfg = load_config()  # 不正な設定は ConfigError で起動時に失敗する
    engine = create_db_engine(cfg.db.path)  # DBファイルが無ければ作成する
    upgrade_db(engine)
    engine.dispose()
    uvicorn.run("focara.main:app", host=BACKEND_HOST, port=cfg.backend.port)


if __name__ == "__main__":
    run()
