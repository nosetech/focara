"""タスクの検索・詳細取得・更新・ステータス変更のツール。

(`search_tasks` / `get_task` / `update_task` / `transition_task`)

削除のツールは意図的に作らない(誤操作の影響を抑えるため)。
人が作ったタスク(`source=user`)も AI は更新できる(`updated_at` で追える)。
習慣から生成された子タスク(`habit_id` あり)のタイトル・予定日は、習慣の定義側で管理するため
AI からは更新できない。
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, Literal

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import AwareDatetime, BaseModel, Field

from focara.mcp.api_client import FocaraApi

DEFAULT_LIMIT = 50
MAX_LIMIT = 200

Status = Literal["inbox", "next", "someday", "waiting", "done", "cancelled"]
TransitionStatus = Literal["done", "cancelled", "next", "someday", "waiting"]
TimeSlot = Literal["morning", "afternoon", "evening"]
Source = Literal["user", "ai"]
# update_task で null に戻せる項目
ClearableField = Literal[
    "memo",
    "priority",
    "estimate_minutes",
    "scheduled_date",
    "due_date",
    "time_slot",
    "fixed_at",
    "fixed_end_at",
    "project_id",
]

# 習慣の子タスクで AI が更新できない項目
HABIT_LOCKED_FIELDS = ("title", "scheduled_date")


class TaskSummary(BaseModel):
    id: int
    title: str
    status: str
    scheduled_date: str | None = None
    due_date: str | None = Field(default=None, description="対応期限(YYYY-MM-DD)")
    time_slot: str | None = Field(default=None, description="morning / afternoon / evening")
    fixed_at: str | None = Field(default=None, description="予定時刻(開始)")
    project_id: int | None = None
    project_name: str | None = None
    priority: int | None = None
    estimate_minutes: int | None = None
    source: str = Field(description="登録元(user: 人 / ai: AI)")


class TaskDetail(TaskSummary):
    memo: str | None = None
    fixed_end_at: str | None = None
    wait_condition: str | None = None
    wait_until: str | None = None
    habit_id: int | None = Field(
        default=None,
        description="習慣から生成された子タスクなら習慣の ID(タイトル・予定日は更新不可)",
    )
    ai_reviewed_at: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class SearchTasksResult(BaseModel):
    tasks: list[TaskSummary]
    count: int
    truncated: bool = Field(description="件数の上限を超えて、残りが省かれているか")


async def _project_names(api: FocaraApi) -> dict[int, str]:
    return {p["id"]: p["name"] for p in await api.get("/api/projects")}


def _summary(data: dict[str, Any], names: dict[int, str]) -> dict[str, Any]:
    values = {k: data.get(k) for k in TaskSummary.model_fields if k in data}
    values["project_name"] = names.get(data.get("project_id"))
    return values


def _detail(data: dict[str, Any], names: dict[int, str]) -> TaskDetail:
    values = _summary(data, names)
    for k in TaskDetail.model_fields:
        if k not in values and k in data:
            values[k] = data[k]
    return TaskDetail(**values)


def register(server: MCPServer, api: FocaraApi) -> None:
    @server.tool()
    async def search_tasks(
        keyword: Annotated[
            str | None, Field(description="タイトル・メモの部分一致(重複登録の確認に使う)")
        ] = None,
        status: Status | None = None,
        project_id: int | None = None,
        scheduled_from: Annotated[
            date | None, Field(description="予定日の範囲の開始(YYYY-MM-DD)")
        ] = None,
        scheduled_to: Annotated[
            date | None, Field(description="予定日の範囲の終了(YYYY-MM-DD)")
        ] = None,
        source: Source | None = None,
        limit: Annotated[
            int, Field(ge=1, le=MAX_LIMIT, description=f"最大件数(既定 {DEFAULT_LIMIT})")
        ] = DEFAULT_LIMIT,
    ) -> SearchTasksResult:
        """タスクを絞り込んで検索する。登録前に既存タスクを調べて重複を避けるのにも使う。

        条件は AND で結合される。件数が limit を超えると truncated が true になる(条件を絞ること)。
        詳細(メモ全文など)は get_task で取得する。
        """
        params: dict[str, Any] = {"limit": limit + 1}
        for key, value in (
            ("q", keyword),
            ("status", status),
            ("project_id", project_id),
            ("scheduled_from", scheduled_from.isoformat() if scheduled_from else None),
            ("scheduled_to", scheduled_to.isoformat() if scheduled_to else None),
            ("source", source),
        ):
            if value is not None:
                params[key] = value
        rows = await api.get("/api/tasks", params=params)
        names = await _project_names(api)
        truncated = len(rows) > limit
        tasks = [TaskSummary(**_summary(r, names)) for r in rows[:limit]]
        return SearchTasksResult(tasks=tasks, count=len(tasks), truncated=truncated)

    @server.tool()
    async def get_task(task_id: int) -> TaskDetail:
        """タスクの詳細(メモ全文・待ち条件・更新日時など)を返す。"""
        data = await api.get(f"/api/tasks/{task_id}")
        return _detail(data, await _project_names(api))

    @server.tool()
    async def update_task(
        task_id: int,
        title: str | None = None,
        memo: str | None = None,
        priority: int | None = None,
        estimate_minutes: Annotated[int | None, Field(ge=0)] = None,
        scheduled_date: Annotated[date | None, Field(description="予定日(YYYY-MM-DD)")] = None,
        due_date: Annotated[date | None, Field(description="対応期限(YYYY-MM-DD)")] = None,
        time_slot: TimeSlot | None = None,
        fixed_at: Annotated[
            AwareDatetime | None, Field(description="予定時刻(ISO 8601、オフセット付き)")
        ] = None,
        fixed_end_at: AwareDatetime | None = None,
        project_id: int | None = None,
        clear_fields: Annotated[
            list[ClearableField] | None,
            Field(description="空(null)に戻す項目。指定しなかった項目は変更されない"),
        ] = None,
    ) -> TaskDetail:
        """タスクを部分更新する。指定した項目だけが変わる(未指定は変更なし)。

        ステータスの変更は transition_task を使う。削除はできない。
        人が作ったタスク(source=user)も更新できる(updated_at で追える)。
        習慣から生成された子タスク(habit_id あり)のタイトル・予定日は更新できない。
        予定時刻(fixed_at)をつけたタスクの枠は開始時刻から自動で決まる。
        """
        values: dict[str, Any] = {
            "title": title,
            "memo": memo,
            "priority": priority,
            "estimate_minutes": estimate_minutes,
            "scheduled_date": scheduled_date.isoformat() if scheduled_date else None,
            "due_date": due_date.isoformat() if due_date else None,
            "time_slot": time_slot,
            "fixed_at": fixed_at.isoformat() if fixed_at else None,
            "fixed_end_at": fixed_end_at.isoformat() if fixed_end_at else None,
            "project_id": project_id,
        }
        body = {k: v for k, v in values.items() if v is not None}
        clear = set(clear_fields or [])
        conflict = clear & set(body)
        if conflict:
            raise ToolError(
                f"同じ項目を更新と clear_fields の両方に指定できません: {sorted(conflict)}"
            )
        for key in clear:
            body[key] = None
        if not body:
            raise ToolError("更新する項目を1つ以上指定してください。")
        current = await api.get(f"/api/tasks/{task_id}")
        if current.get("habit_id") is not None:
            locked = [k for k in HABIT_LOCKED_FIELDS if k in body]
            if locked:
                raise ToolError(
                    f"習慣から生成されたタスクの {', '.join(locked)} は更新できません"
                    "(習慣の定義側で管理されます)。"
                )
        data = await api.patch(f"/api/tasks/{task_id}", json=body)
        return _detail(data, await _project_names(api))

    @server.tool()
    async def transition_task(
        task_id: int,
        status: TransitionStatus,
        wait_condition: Annotated[
            str | None,
            Field(description="待ちの条件(status=waiting のとき、待ち日時とどちらか必須)"),
        ] = None,
        wait_until: Annotated[
            AwareDatetime | None,
            Field(description="待ちの期限日時(ISO 8601、オフセット付き。waiting のとき)"),
        ] = None,
    ) -> TaskDetail:
        """タスクのステータスを変える(done / cancelled / next / someday / waiting)。

        waiting にするときは wait_condition か wait_until のどちらかが必須。
        許されない遷移(例: すでに完了のタスク)はエラーになる。
        """
        if status == "waiting":
            if wait_condition is None and wait_until is None:
                raise ToolError("waiting にするには wait_condition か wait_until が必要です。")
        elif wait_condition is not None or wait_until is not None:
            raise ToolError(
                "wait_condition / wait_until は status=waiting のときだけ指定できます。"
            )
        body: dict[str, Any] = {"status": status}
        if wait_condition is not None:
            body["wait_condition"] = wait_condition
        if wait_until is not None:
            body["wait_until"] = wait_until.isoformat()
        data = await api.post(f"/api/tasks/{task_id}/transition", json=body)
        return _detail(data, await _project_names(api))
