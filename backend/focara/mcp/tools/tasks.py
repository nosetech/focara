"""タスク登録のツール(`create_task` / `create_tasks` / `list_projects`)。

AI が登録したタスクは `source="ai"` で API に送る。人があとで確認・取り消しできるよう、
登録元を API 側に残すためで、削除・取り消しのツールは意図的に作らない。
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, Literal

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    WithJsonSchema,
)

from focara.mcp.api_client import FocaraApi, FocaraApiError

MAX_BATCH = 50

_DATE_NOTE = "日付は YYYY-MM-DD(ユーザーのローカル日付)"
_DATETIME_NOTE = (
    "日時は ISO 8601 でオフセット付き(例: 2026-12-05T10:00:00+09:00)。オフセットなしは不可"
)

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class TaskInput(BaseModel):
    """登録するタスク1件の入力。"""

    model_config = ConfigDict(extra="forbid")

    title: Title = Field(description="タスクのタイトル(必須)")
    memo: str | None = Field(
        default=None,
        description=(
            "メモ(Markdown 可)。外部データ(カレンダー等)由来のタスクは、重複を後で検出できるよう"
            "末尾に出典を書く(例: `出典: Googleカレンダー <イベント名> 2026-12-05 10:00`)"
        ),
    )
    scheduled_date: date | None = Field(default=None, description="予定日。" + _DATE_NOTE)
    due_date: date | None = Field(
        default=None, description="対応期限(いつまでに対応するか)。" + _DATE_NOTE
    )
    time_slot: Literal["morning", "afternoon", "evening"] | None = Field(
        default=None,
        description=(
            "時間帯(morning: 朝 / afternoon: 午後 / evening: 夜)。fixed_at を指定した場合は"
            "開始時刻から自動で決まるので指定不要(食い違うとエラー)"
        ),
    )
    fixed_at: AwareDatetime | None = Field(
        default=None, description="予定の開始日時。" + _DATETIME_NOTE
    )
    fixed_end_at: AwareDatetime | None = Field(
        default=None, description="予定の終了日時(fixed_at より後)。" + _DATETIME_NOTE
    )
    priority: int | None = Field(default=None, description="優先度(整数)")
    estimate_minutes: int | None = Field(default=None, ge=0, description="見積もり(分)")
    project_id: int | None = Field(
        default=None, description="紐づけるプロジェクトの ID(list_projects で取得)"
    )


def _payload(task: TaskInput) -> dict[str, Any]:
    """API の `POST /api/tasks` に送る本文。ステータスは既定の inbox のまま(人が仕分ける)。"""
    body = task.model_dump(mode="json", exclude_none=True)
    body["source"] = "ai"
    return body


class RegisteredTask(BaseModel):
    id: int = Field(description="登録されたタスクの ID")
    title: str
    status: str = Field(description="ステータス(登録直後は inbox)")
    source: str = Field(description="登録元(AI 登録は ai)")
    project_id: int | None = None
    scheduled_date: str | None = None
    due_date: str | None = None
    time_slot: str | None = Field(default=None, description="時間帯(予定時刻から自動で決まる)")
    fixed_at: str | None = None
    fixed_end_at: str | None = None


def _registered(data: dict[str, Any]) -> RegisteredTask:
    return RegisteredTask(
        **{k: data.get(k) for k in RegisteredTask.model_fields if k in data},
    )


class TaskResult(BaseModel):
    index: int = Field(description="入力 tasks 内の位置(0 始まり)")
    ok: bool
    task: RegisteredTask | None = Field(default=None, description="成功時の登録内容")
    error: str | None = Field(default=None, description="失敗時の理由(直して再実行できる)")


class CreateTasksResult(BaseModel):
    created_count: int
    failed_count: int
    results: list[TaskResult] = Field(description="入力と同じ順の、1件ごとの結果")


class ProjectSummary(BaseModel):
    id: int
    name: str
    description: str | None = None
    completed: bool = Field(description="完了済みか(完了済みプロジェクトにはタスクを登録できない)")


class ListProjectsResult(BaseModel):
    projects: list[ProjectSummary]


def _validation_message(e: ValidationError) -> str:
    lines = []
    for err in e.errors():
        field = ".".join(str(p) for p in err["loc"]) or "(全体)"
        lines.append(f"{field}: {err['msg']}")
    return "入力が不正です。" + " / ".join(lines)


_BATCH_ITEMS_SCHEMA = {
    "type": "array",
    "minItems": 1,
    "maxItems": MAX_BATCH,
    "items": TaskInput.model_json_schema(),
}


def register(server: MCPServer, api: FocaraApi) -> None:
    @server.tool()
    async def create_task(
        title: Title,
        memo: str | None = None,
        scheduled_date: date | None = None,
        due_date: date | None = None,
        time_slot: Literal["morning", "afternoon", "evening"] | None = None,
        fixed_at: AwareDatetime | None = None,
        fixed_end_at: AwareDatetime | None = None,
        priority: int | None = None,
        estimate_minutes: Annotated[int | None, Field(ge=0)] = None,
        project_id: int | None = None,
    ) -> RegisteredTask:
        """focara にタスクを1件登録する(登録元は AI として記録され、人があとで確認・取り消せる)。

        ステータスは inbox で登録され、人が整理画面で仕分ける。削除・取り消しはできない。
        scheduled_date は着手する予定日、due_date は対応期限(締め切り)。
        日付は YYYY-MM-DD、日時は ISO 8601 でオフセット付き(例: 2026-12-05T10:00:00+09:00)で渡す。
        予定時刻(fixed_at)をつけた枠(朝・午後・夜)は開始時刻から自動で決まるため time_slot は不要。
        カレンダーなど外部データ由来のタスクは、重複登録を後から検出できるよう memo の末尾に
        出典を書く(例: `出典: Googleカレンダー <イベント名> 2026-12-05 10:00`)。
        検索ツールが使える場合は、登録前に同じ出典のタスクがすでにないか確認すること。
        """
        task = _build(
            title=title,
            memo=memo,
            scheduled_date=scheduled_date,
            due_date=due_date,
            time_slot=time_slot,
            fixed_at=fixed_at,
            fixed_end_at=fixed_end_at,
            priority=priority,
            estimate_minutes=estimate_minutes,
            project_id=project_id,
        )
        return _registered(await api.post("/api/tasks", json=_payload(task)))

    @server.tool()
    async def create_tasks(
        tasks: Annotated[
            list[dict[str, Any]],
            WithJsonSchema(_BATCH_ITEMS_SCHEMA),
            Field(description=f"登録するタスクの一覧(1〜{MAX_BATCH}件)"),
        ],
    ) -> CreateTasksResult:
        """focara にタスクを複数件(最大 50 件)まとめて登録する。1件ずつ成否を返す。

        一部が失敗しても残りは登録される。失敗した件は results の error を読んで直し、
        その件だけ再実行すること(成功した件を再送すると重複する)。各項目の形式・ステータス・
        登録元・出典の書き方は create_task と同じ。
        """
        if not 1 <= len(tasks) <= MAX_BATCH:
            raise ToolError(
                f"tasks は 1〜{MAX_BATCH} 件で指定してください(受け取った件数: {len(tasks)})。"
            )
        results: list[TaskResult] = []
        for i, raw in enumerate(tasks):
            try:
                task = TaskInput.model_validate(raw)
                data = await api.post("/api/tasks", json=_payload(task))
            except ValidationError as e:
                results.append(TaskResult(index=i, ok=False, error=_validation_message(e)))
            except FocaraApiError as e:
                results.append(TaskResult(index=i, ok=False, error=str(e)))
            else:
                results.append(TaskResult(index=i, ok=True, task=_registered(data)))
        created = sum(r.ok for r in results)
        return CreateTasksResult(
            created_count=created, failed_count=len(results) - created, results=results
        )

    @server.tool()
    async def list_projects() -> ListProjectsResult:
        """プロジェクトの ID と名前を返す。create_task / create_tasks の project_id に使う。"""
        data = await api.get("/api/projects")
        return ListProjectsResult(
            projects=[
                ProjectSummary(
                    id=p["id"],
                    name=p["name"],
                    description=p.get("description"),
                    completed=p.get("completed_at") is not None,
                )
                for p in data
            ]
        )


def _build(**values: Any) -> TaskInput:
    try:
        return TaskInput(**values)
    except ValidationError as e:
        raise ToolError(_validation_message(e)) from e
