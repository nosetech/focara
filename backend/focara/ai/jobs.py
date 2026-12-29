"""AI ジョブの登録と実行管理(docs/architecture.md 4-2)。

状態は pending → running → succeeded | failed。実行前(pending)にキャンセルすると cancelled。

`claude -p` は時間がかかるため API リクエスト内で完結させず、ai_jobs に記録して
常駐ループ(JobRunner.run_forever)が非同期に実行する。

- 用途(kind)ごとに register_handler でハンドラを登録し、enqueue でジョブを積む。
- 同時実行数は ai.max_concurrency で制限し、超えた分は pending のまま待つ。
- 失敗(上限到達・異常終了・タイムアウト等の例外)は failed + error に記録する。自動リトライはしない。
- 起動時に running のまま残っているジョブ(前回の異常終了)は failed(中断)にする。
- 一時ファイルを持つ用途は register_cleanup で後始末を登録する。ジョブが終わったとき
  (成功・失敗・キャンセル・中断)に params を渡して呼ぶ。
- 成功した結果を DB に反映する用途は register_apply で反映処理を登録する。ハンドラは DB を
  触らず、反映はジョブを succeeded にするのと同じトランザクションで行う。
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, select, update
from sqlalchemy.orm import Session

from focara.ai.base import AIError, AIProvider, AIRequest, AIResult
from focara.db.models import AIJob

logger = logging.getLogger(__name__)

# ハンドラ: プロバイダとジョブの params を受け取り、結果(JSON にできる dict か None)を返す。
# 失敗は例外で知らせる(AIError のサブクラス以外も failed として記録する)。
# 登録は用途別モジュールの import 時に行い、ワーカーの開始前に済ませておく。
JobHandler = Callable[[AIProvider, dict[str, Any]], dict[str, Any] | None]

INTERRUPTED_ERROR = "中断されました(実行中にバックエンドが停止しました)"
SAVE_FAILED_ERROR = "結果を保存できませんでした"
POLL_INTERVAL_SECONDS = 1.0
# 結果の保存(DB ロック等)の再試行回数と間隔
SAVE_ATTEMPTS = 3
SAVE_RETRY_SECONDS = 1.0

# 後始末: ジョブの params を受け取る。複数回呼ばれても問題ないようにする。
JobCleanup = Callable[[dict[str, Any]], None]

# 反映: 成功したジョブの params と result を受け取り、DB を更新する(commit はしない)。
JobApply = Callable[[Session, dict[str, Any], dict[str, Any] | None], None]

_handlers: dict[str, JobHandler] = {}
_applies: dict[str, JobApply] = {}
_cleanups: dict[str, JobCleanup] = {}


def register_handler(kind: str, handler: JobHandler) -> None:
    """用途(kind)のハンドラを登録する。同じ kind は後から登録したもので置き換える。"""
    _handlers[kind] = handler


def register_cleanup(kind: str, cleanup: JobCleanup) -> None:
    _cleanups[kind] = cleanup


def register_apply(kind: str, apply: JobApply) -> None:
    _applies[kind] = apply


def run_cleanup(kind: str, params: dict[str, Any] | None) -> None:
    """用途の後始末を呼ぶ。失敗してもジョブの処理は止めない。"""
    cleanup = _cleanups.get(kind)
    if cleanup is None:
        return
    try:
        cleanup(params or {})
    except Exception:  # noqa: BLE001
        logger.exception("AI ジョブ(kind=%s)の後始末に失敗しました", kind)


def unregister_handler(kind: str) -> None:
    _handlers.pop(kind, None)


def get_handler(kind: str) -> JobHandler | None:
    return _handlers.get(kind)


def _now() -> datetime:
    return datetime.now(UTC)


def _check_json_object(value: Any, name: str) -> None:
    """API で返せる形(dict か None で、JSON にできる)か確かめる。違えば ValueError。"""
    if value is not None and not isinstance(value, dict):
        raise ValueError(f"{name} は dict にしてください: {type(value).__name__}")
    try:
        json.dumps(value, allow_nan=False)
    except (TypeError, ValueError) as e:
        raise ValueError(f"{name} を JSON にできません: {e}") from e


def enqueue(session: Session, kind: str, params: dict[str, Any] | None = None) -> AIJob:
    """ジョブを pending で登録する。commit は呼び出し側。

    用途別の機能(提案など)から呼ぶ内部関数で、汎用の登録 API は公開しない。
    未登録の kind や JSON にできない params は ValueError。
    """
    if kind not in _handlers:
        raise ValueError(f"未登録の用途です: {kind}")
    _check_json_object(params, "params")
    job = AIJob(kind=kind, status="pending", params=params)
    session.add(job)
    session.flush()
    return job


def cancel(session: Session, job_id: int) -> bool:
    """pending のジョブを cancelled にする。pending でなければ False。commit は呼び出し側。

    取り出し(claim_next)と競合しないよう、status が pending のときだけ更新する。
    """
    res = session.execute(
        update(AIJob)
        .where(AIJob.id == job_id, AIJob.status == "pending")
        .values(status="cancelled", finished_at=_now())
    )
    session.expire_all()
    return res.rowcount == 1


def recover_interrupted(session: Session) -> int:
    """running のまま残っているジョブを failed(中断)にして件数を返す。commit は呼び出し側。

    起動時(ワーカー開始前)に呼ぶ。実行中のジョブがある状態で呼んではいけない。
    """
    res = session.execute(
        update(AIJob)
        .where(AIJob.status == "running")
        .values(status="failed", error=INTERRUPTED_ERROR, finished_at=_now())
    )
    session.expire_all()
    return res.rowcount


class _RecordingProvider(AIProvider):
    """ハンドラに渡すプロバイダ。最後の実行ログのパスを記録し、停止を中継する。"""

    def __init__(self, inner: AIProvider) -> None:
        self.inner = inner
        self.log_path: Path | None = None

    def run(self, request: AIRequest) -> AIResult:
        try:
            result = self.inner.run(request)
        except AIError as e:
            if e.log_path is not None:
                self.log_path = e.log_path
            raise
        if result.log_path is not None:
            self.log_path = result.log_path
        return result

    def terminate(self) -> None:
        self.inner.terminate()


def _error_message(e: Exception) -> str:
    if isinstance(e, AIError):
        # ログのパスは log_path 列に残すので、メッセージには含めない
        return f"{type(e).__name__}: {e.message}"
    return f"{type(e).__name__}: {e}"


class JobRunner:
    """ai_jobs から pending を取り出して実行する。

    1つのバックエンドで1つだけ動かす前提(running は全てこのランナーが実行中のもの)。
    """

    def __init__(
        self,
        engine_factory: Callable[[], Engine],
        provider_factory: Callable[[], AIProvider],
        max_concurrency: int = 1,
        poll_interval: float = POLL_INTERVAL_SECONDS,
        save_retry_seconds: float = SAVE_RETRY_SECONDS,
    ) -> None:
        if max_concurrency < 1:
            raise ValueError("max_concurrency は 1 以上にしてください")
        self._engine_factory = engine_factory
        self._provider_factory = provider_factory
        self.max_concurrency = max_concurrency
        self.poll_interval = poll_interval
        self.save_retry_seconds = save_retry_seconds
        # 実行中のプロバイダ。停止時に子プロセスを止めるため保持する
        self._active: set[_RecordingProvider] = set()
        self._lock = threading.Lock()

    def _session(self) -> Session:
        return Session(self._engine_factory())

    def recover_interrupted(self) -> int:
        with self._session() as session:
            interrupted = session.execute(
                select(AIJob.kind, AIJob.params).where(AIJob.status == "running")
            ).all()
            count = recover_interrupted(session)
            session.commit()
        for kind, params in interrupted:
            run_cleanup(kind, params)
        if count:
            logger.warning("中断された AI ジョブを failed にしました: %d 件", count)
        return count

    def claim_next(self) -> int | None:
        """最も古い pending を running にして id を返す。無ければ None。"""
        with self._session() as session:
            while True:
                job_id = session.scalar(
                    select(AIJob.id).where(AIJob.status == "pending").order_by(AIJob.id).limit(1)
                )
                if job_id is None:
                    return None
                res = session.execute(
                    update(AIJob)
                    .where(AIJob.id == job_id, AIJob.status == "pending")
                    .values(status="running", started_at=_now())
                )
                session.commit()
                if res.rowcount == 1:
                    return job_id
                # 取り出す直前にキャンセルされた。次の pending を探す

    def _update_running(self, job_id: int, values: dict[str, Any]) -> None:
        with self._session() as session:
            res = session.execute(
                update(AIJob).where(AIJob.id == job_id, AIJob.status == "running").values(**values)
            )
            # 中断されたジョブ(running でない)の結果は反映しない
            if res.rowcount == 1 and values["status"] == "succeeded":
                job = session.get(AIJob, job_id)
                apply = _applies.get(job.kind)
                if apply is not None:
                    apply(session, job.params or {}, values["result"])
            session.commit()

    def _save(self, job_id: int, values: dict[str, Any]) -> None:
        """結果を保存する。DB ロック等で失敗したら再試行し、それでも駄目なら failed だけ残す。"""
        for attempt in range(SAVE_ATTEMPTS):
            try:
                self._update_running(job_id, values)
                return
            except Exception:  # noqa: BLE001
                logger.exception("AI ジョブ(id=%s)の結果の保存に失敗しました", job_id)
                if attempt + 1 < SAVE_ATTEMPTS:
                    time.sleep(self.save_retry_seconds)
        # running のまま残すと次の起動まで終わらない表示になるため、最小限の更新で failed にする
        self._update_running(
            job_id,
            {
                "status": "failed",
                "result": None,
                "error": SAVE_FAILED_ERROR,
                "log_path": values.get("log_path"),
                "finished_at": _now(),
            },
        )

    def execute(self, job_id: int) -> None:
        """running のジョブを実行し、結果またはエラーを保存する。"""
        with self._session() as session:
            job = session.get(AIJob, job_id)
            if job is None or job.status != "running":
                return
            kind, params = job.kind, job.params or {}

        provider: _RecordingProvider | None = None
        status, result, error = "failed", None, None
        try:
            handler = get_handler(kind)
            if handler is None:
                raise LookupError(f"未登録の用途です: {kind}")
            provider = _RecordingProvider(self._provider_factory())
            with self._lock:
                self._active.add(provider)
            try:
                result = handler(provider, params)
            finally:
                with self._lock:
                    self._active.discard(provider)
            _check_json_object(result, "結果")  # API で返せない結果は失敗として扱う
            status = "succeeded"
        except Exception as e:  # noqa: BLE001  どの失敗もジョブに記録してワーカーは止めない
            result = None
            error = _error_message(e)
            if not isinstance(e, AIError):
                logger.exception("AI ジョブ(id=%s, kind=%s)の実行に失敗しました", job_id, kind)

        # 終了の状態が見えた時点で一時ファイルが残らないよう、保存の前に後始末する
        run_cleanup(kind, params)
        log_path = provider.log_path if provider is not None else None
        self._save(
            job_id,
            {
                "status": status,
                "result": result,
                "error": error,
                "log_path": str(log_path) if log_path is not None else None,
                "finished_at": _now(),
            },
        )

    def shutdown(self) -> None:
        """停止時: 実行中のジョブを failed(中断)にし、AI の子プロセスを止める。

        先に DB を中断にするため、止められたジョブの結果(異常終了)では上書きされない。
        """
        try:
            self.recover_interrupted()
        except Exception:  # noqa: BLE001  停止処理は最後まで進める
            logger.exception("停止時に実行中の AI ジョブを中断にできませんでした")
        with self._lock:
            active = list(self._active)
        for provider in active:
            try:
                provider.terminate()
            except Exception:  # noqa: BLE001
                logger.exception("AI の実行を停止できませんでした")

    async def run_forever(self) -> None:
        """起動時に中断ジョブを回収し、上限の範囲で pending を実行し続ける。

        DB 操作と実行は asyncio.to_thread で行う。例外はログに出してループは止めない。
        キャンセル(停止)されたら shutdown で実行中のジョブを中断にして子プロセスを止める。
        """
        running: set[asyncio.Task] = set()

        def on_done(task: asyncio.Task) -> None:
            running.discard(task)
            if not task.cancelled() and task.exception() is not None:
                logger.error("AI ジョブの結果を保存できませんでした", exc_info=task.exception())

        try:
            # 回収できないまま実行を始めると running が残り続けるため、成功するまで再試行する
            while True:
                try:
                    await asyncio.to_thread(self.recover_interrupted)
                    break
                except Exception:  # noqa: BLE001
                    logger.exception("中断された AI ジョブの回収に失敗しました")
                await asyncio.sleep(self.poll_interval)

            while True:
                try:
                    while len(running) < self.max_concurrency:
                        job_id = await asyncio.to_thread(self.claim_next)
                        if job_id is None:
                            break
                        task = asyncio.create_task(asyncio.to_thread(self.execute, job_id))
                        running.add(task)
                        task.add_done_callback(on_done)
                except Exception:  # noqa: BLE001  一時的な失敗でループを止めない
                    logger.exception("AI ジョブの取り出しに失敗しました")
                await asyncio.sleep(self.poll_interval)
        finally:
            self.shutdown()
            for task in list(running):
                task.cancel()
