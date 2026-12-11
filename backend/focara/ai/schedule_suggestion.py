"""いつやるかの提案(docs/requirements.md 2.4)。

対象タスクを「日付 × 枠(午前中 / 午後 / 夜)」に割り当てる提案を AI に作らせる。

- 提案に必要なデータ(対象タスク・期間内の割り当て状況など)は、ジョブ登録時に
  build_params で DB から集めて params に保存する。ハンドラ(実行時)は DB を触らない。
- AI(`claude -p`)にはツールを許可せず、データはプロンプトに埋め込む。
- AI の出力は JSON で受け取り、validate_suggestions で検証する。不正な項目は除外して警告に残す。
- 提案ではタスクを変更しない。反映は API(apply)で、ユーザーが確認・編集した値で行う。
"""

from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from focara.ai import jobs
from focara.ai.base import AIProvider, AIRequest
from focara.db.models import Holiday, Task
from focara.habit_generator import slot_for_datetime

KIND = "schedule_suggestion"
PROMPT_PATH = Path(__file__).parent / "prompts" / "schedule_suggestion.md"

# 提案の対象にするステータス(完了・キャンセル済みは対象外)
TARGET_STATUSES = ("inbox", "next", "someday", "waiting")
CLOSED_STATUSES = ("done", "cancelled")
TIME_SLOTS = ("morning", "afternoon", "evening")
SLOT_LABELS = {"morning": "午前中", "afternoon": "午後", "evening": "夜"}
WEEKDAY_LABELS = ("月", "火", "水", "木", "金", "土", "日")
DEFAULT_DAYS = 14
MAX_DAYS = 31


class TaskSelectionError(ValueError):
    """指定されたタスクを提案の対象にできない(存在しない・完了済みなど)。"""

    def __init__(self, message: str, *, not_found: bool = False) -> None:
        super().__init__(message)
        self.not_found = not_found


def current_state(now: datetime, day_end_hour: int) -> dict[str, Any]:
    """現在の日付・時刻・枠と、今日のうち割り当てられる最初の枠(サーバーのローカル時刻)。

    day_end_hour を過ぎたら今日は終わったものとして、今日の枠は全て閉じる(first_open_slot は None)。
    """
    local_now = now.astimezone()
    current = slot_for_datetime(local_now)
    ended = local_now.hour >= day_end_hour
    return {
        "today": local_now.date().isoformat(),
        "now": local_now.isoformat(timespec="minutes"),
        "current_slot": current,
        "first_open_slot": None if ended else current,
        "day_end_hour": day_end_hour,
    }


def _slot_open(state: dict[str, Any], day: date, slot: str) -> bool:
    """day の slot がまだ割り当てられるか(過去日・今日すでに過ぎた枠は不可)。"""
    today = date.fromisoformat(state["today"])
    if day != today:
        return day > today
    first = state["first_open_slot"]
    return first is not None and TIME_SLOTS.index(slot) >= TIME_SLOTS.index(first)


def _fixed_schedulable(task: Task, state: dict[str, Any], days: int) -> bool:
    """予定時刻つきタスクの、予定時刻から決まる日付・枠が提案の期間内で、まだ過ぎていないか。"""
    if task.fixed_at is None:
        return True
    day = task.fixed_at.astimezone().date()
    last_day = date.fromisoformat(state["today"]) + timedelta(days=days - 1)
    return day <= last_day and _slot_open(state, day, slot_for_datetime(task.fixed_at))


def _local(dt: datetime | None) -> datetime | None:
    return dt.astimezone() if dt is not None else None


def _local_iso(dt: datetime | None) -> str | None:
    local = _local(dt)
    return local.isoformat(timespec="minutes") if local is not None else None


def _target_info(task: Task) -> dict[str, Any]:
    fixed_local = _local(task.fixed_at)
    info: dict[str, Any] = {
        "task_id": task.id,
        "title": task.title,
        "status": task.status,
        "project": task.project.name if task.project is not None else None,
        "priority": task.priority,
        "estimate_minutes": task.estimate_minutes,
        "due_date": task.due_date,
        "scheduled_date": task.scheduled_date,
        "time_slot": task.time_slot,
        "day_type": task.day_type,
        "fixed_at": _local_iso(task.fixed_at),
        "fixed_end_at": _local_iso(task.fixed_end_at),
        # 予定時刻つきタスクは、日付・枠が開始時刻から決まる
        "fixed_date": fixed_local.date().isoformat() if fixed_local is not None else None,
        "fixed_slot": slot_for_datetime(task.fixed_at) if task.fixed_at is not None else None,
        "wait_condition": task.wait_condition,
        "wait_until": _local_iso(task.wait_until),
        # 対応期限は due_date を優先する。日付型のプロパティ(「期限」など)も参考として渡す
        "date_properties": {
            p.key: p.value for p in task.properties if p.value_type == "date" and p.value
        },
    }
    return info


def _day_types(session: Session, start: date, days: int) -> list[dict[str, Any]]:
    """期間内の日付ごとの曜日・平日/休日(土日と休日管理の日付を休日とする。2.4.2 と同じ判定)。"""
    end = start + timedelta(days=days - 1)
    names: dict[date, list[str]] = {}
    for h in session.scalars(
        select(Holiday).where(Holiday.date >= start, Holiday.date <= end).order_by(Holiday.id)
    ):
        names.setdefault(h.date, []).append(h.name)
    result = []
    for i in range(days):
        d = start + timedelta(days=i)
        holiday = d.weekday() >= 5 or d in names
        result.append(
            {
                "date": d.isoformat(),
                "weekday": WEEKDAY_LABELS[d.weekday()],
                "day_type": "holiday" if holiday else "weekday",
                "holiday_names": names.get(d, []),
            }
        )
    return result


def _existing(
    session: Session, start: date, days: int, exclude_ids: set[int]
) -> list[dict[str, Any]]:
    """期間内の既存の割り当て(日・枠ごとの件数・見積合計と、予定時刻つきタスク)。"""
    end = start + timedelta(days=days - 1)
    tasks = session.scalars(
        select(Task)
        .where(
            Task.scheduled_date >= start.isoformat(),
            Task.scheduled_date <= end.isoformat(),
            Task.status.not_in(CLOSED_STATUSES),
        )
        .order_by(Task.scheduled_date, Task.id)
    )
    groups: dict[tuple[str, str | None], dict[str, Any]] = {}
    for task in tasks:
        if task.id in exclude_ids:
            continue
        key = (task.scheduled_date, task.time_slot)
        g = groups.setdefault(
            key,
            {
                "date": task.scheduled_date,
                "time_slot": task.time_slot,
                "task_count": 0,
                "estimate_minutes_total": 0,
                "fixed": [],
            },
        )
        g["task_count"] += 1
        g["estimate_minutes_total"] += task.estimate_minutes or 0
        if task.fixed_at is not None:
            g["fixed"].append(
                {
                    "title": task.title,
                    "start": _local_iso(task.fixed_at),
                    "end": _local_iso(task.fixed_end_at),
                }
            )
    order = {s: i for i, s in enumerate(TIME_SLOTS)}
    return sorted(groups.values(), key=lambda g: (g["date"], order.get(g["time_slot"], -1)))


def build_params(
    session: Session,
    *,
    now: datetime,
    day_end_hour: int,
    task_ids: list[int] | None = None,
    days: int = DEFAULT_DAYS,
) -> dict[str, Any]:
    """提案ジョブの params(AI への入力のスナップショット)を作る。

    task_ids を省略すると、未完了(習慣の子を除く)で日付か枠が未設定、または予定日が過ぎた
    全タスクを対象にする。task_ids を指定すると、日付・枠が設定済みのタスクも対象にできる。
    指定したタスクが存在しない・完了済みなら TaskSelectionError。
    now は aware(サーバーのローカル時刻で日付・枠を判定する)。
    """
    if not 1 <= days <= MAX_DAYS:
        raise ValueError(f"days は 1〜{MAX_DAYS} にしてください")
    state = current_state(now, day_end_hour)
    today = date.fromisoformat(state["today"])
    if task_ids is None:
        candidates = session.scalars(
            select(Task)
            .where(
                Task.status.in_(TARGET_STATUSES),
                Task.habit_id.is_(None),
                or_(
                    Task.scheduled_date.is_(None),
                    Task.time_slot.is_(None),
                    Task.scheduled_date < today.isoformat(),
                ),
            )
            .order_by(Task.id)
        )
        # 予定時刻から決まる日付・枠が期間外・過ぎたものは、提案しようがないので除く
        targets = [t for t in candidates if _fixed_schedulable(t, state, days)]
    else:
        targets = []
        for task_id in dict.fromkeys(task_ids):
            task = session.get(Task, task_id)
            if task is None:
                raise TaskSelectionError(f"タスクが見つかりません: {task_id}", not_found=True)
            if task.status not in TARGET_STATUSES:
                raise TaskSelectionError(
                    f"完了・キャンセル済みのタスクは対象にできません: {task_id}"
                )
            if not _fixed_schedulable(task, state, days):
                raise TaskSelectionError(
                    f"予定時刻が提案の期間外か、すでに過ぎているタスクは対象にできません: {task_id}"
                )
            targets.append(task)

    return {
        **state,
        "days": days,
        "calendar": _day_types(session, today, days),
        "targets": [_target_info(t) for t in targets],
        "existing": _existing(session, today, days, {t.id for t in targets}),
    }


def enqueue(session: Session, params: dict[str, Any]):
    """提案ジョブを pending で登録する。commit は呼び出し側。"""
    return jobs.enqueue(session, KIND, params)


def build_prompt(params: dict[str, Any]) -> str:
    template = PROMPT_PATH.read_text(encoding="utf-8")
    context = json.dumps(params, ensure_ascii=False, indent=2)
    return template.replace("{{context}}", context)


_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL)


def parse_output(text: str) -> Any:
    """AI の出力から JSON を取り出す。コードブロックや前後の文章があっても読む。"""
    candidates = [text.strip()]
    candidates += [m.group(1).strip() for m in _FENCE.finditer(text)]
    start, end = text.find("{"), text.rfind("}")
    if 0 <= start < end:
        candidates.append(text[start : end + 1])
    for candidate in candidates:
        try:
            return json.loads(candidate)
        except ValueError:
            continue
    raise ValueError("AI の出力を JSON として解釈できませんでした")


def _warning(message: str, task_id: Any = None) -> dict[str, Any]:
    return {"task_id": task_id if isinstance(task_id, int) else None, "message": message}


def validate_suggestions(
    output: Any, params: dict[str, Any], state: dict[str, Any] | None = None
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """AI の出力を検証し、(有効な提案, 警告) を返す。不正な項目は除外して警告に残す。

    過去日・過ぎた枠は state(現在の日付・枠。省略時は params の登録時点の値)で判定する。
    期間の終わりは登録時点の params で決まる(calendar・existing がその期間のため)。
    """
    state = state or params
    if isinstance(output, dict):
        items = output.get("suggestions")
    else:
        items = output
    if not isinstance(items, list):
        raise ValueError("AI の出力に suggestions の配列がありません")

    targets = {t["task_id"]: t for t in params["targets"]}
    today = date.fromisoformat(state["today"])
    last_day = date.fromisoformat(params["today"]) + timedelta(days=params["days"] - 1)
    day_types = {d["date"]: d["day_type"] for d in params["calendar"]}
    suggestions: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    seen: set[int] = set()

    for item in items:
        if not isinstance(item, dict):
            warnings.append(_warning(f"提案の形式が不正です: {item!r}"))
            continue
        task_id = item.get("task_id")
        if isinstance(task_id, bool) or not isinstance(task_id, int):
            warnings.append(_warning(f"task_id が不正です: {task_id!r}"))
            continue
        target = targets.get(task_id)
        if target is None:
            warnings.append(_warning(f"対象に無いタスクの提案です(task_id={task_id})", task_id))
            continue
        label = f"「{target['title']}」"
        if task_id in seen:
            warnings.append(_warning(f"{label}の提案が重複しています(最初の提案を採用)", task_id))
            continue
        try:
            day = date.fromisoformat(str(item.get("scheduled_date")))
        except ValueError:
            warnings.append(
                _warning(f"{label}の日付が不正です: {item.get('scheduled_date')!r}", task_id)
            )
            continue
        slot = item.get("time_slot")
        if slot not in TIME_SLOTS:
            warnings.append(_warning(f"{label}の枠が不正です: {slot!r}", task_id))
            continue
        if day < today:
            warnings.append(_warning(f"{label}の日付が過去です: {day.isoformat()}", task_id))
            continue
        if day > last_day:
            warnings.append(
                _warning(f"{label}の日付が提案の期間外です: {day.isoformat()}", task_id)
            )
            continue
        if not _slot_open(state, day, slot):
            warnings.append(
                _warning(f"{label}の枠({SLOT_LABELS[slot]})は今日すでに過ぎています", task_id)
            )
            continue
        if target["fixed_slot"] is not None and slot != target["fixed_slot"]:
            warnings.append(
                _warning(
                    f"{label}は予定時刻から枠が{SLOT_LABELS[target['fixed_slot']]}に決まるため、"
                    f"{SLOT_LABELS[slot]}にはできません",
                    task_id,
                )
            )
            continue
        if target["fixed_date"] is not None and day.isoformat() != target["fixed_date"]:
            warnings.append(
                _warning(
                    f"{label}の日付が予定時刻の日付({target['fixed_date']})と異なります", task_id
                )
            )
            continue
        if target["day_type"] is not None and day_types.get(day.isoformat()) != target["day_type"]:
            kind = "平日" if target["day_type"] == "weekday" else "休日"
            warnings.append(
                _warning(
                    f"{label}は{kind}のタスクですが、{day.isoformat()}は{kind}ではありません",
                    task_id,
                )
            )
            continue
        # すでに期限を過ぎたタスクと、日付が予定時刻で決まるタスクは、期限後の日付でも通す
        due = target.get("due_date")
        if due and target["fixed_date"] is None and today.isoformat() <= due < day.isoformat():
            warnings.append(
                _warning(
                    f"{label}の日付が対応期限({due})を過ぎています: {day.isoformat()}", task_id
                )
            )
            continue
        reason = item.get("reason")
        seen.add(task_id)
        suggestions.append(
            {
                "task_id": task_id,
                "title": target["title"],
                "scheduled_date": day.isoformat(),
                "time_slot": slot,
                "reason": reason if isinstance(reason, str) else "",
            }
        )
    return suggestions, warnings


def run(
    provider: AIProvider, params: dict[str, Any], now: datetime | None = None
) -> dict[str, Any]:
    """ジョブのハンドラ。提案と警告を返す(タスクは変更しない)。

    ジョブは登録後しばらく待つことがあるため、今日・現在の枠は実行時点の値で上書きして使う。
    """
    if not params.get("targets"):
        return {"suggestions": [], "warnings": [_warning("提案の対象になるタスクがありません")]}
    state = current_state(now or datetime.now(UTC), params["day_end_hour"])
    # ツールは許可しない(タスク DB を直接触らせない。必要なデータはプロンプトに埋め込む)
    prompt = build_prompt({**params, **state})
    result = provider.run(AIRequest(prompt=prompt, allowed_tools=()))
    suggestions, warnings = validate_suggestions(parse_output(result.text), params, state)
    return {"suggestions": suggestions, "warnings": warnings}


jobs.register_handler(KIND, run)
