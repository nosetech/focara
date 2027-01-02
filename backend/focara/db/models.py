from datetime import UTC, datetime
from datetime import date as date_type

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
)
from sqlalchemy import false as sa_false
from sqlalchemy import true as sa_true
from sqlalchemy.orm import Mapped, mapped_column, relationship

from focara.db.base import Base

TASK_STATUSES = ("inbox", "next", "someday", "waiting", "done", "cancelled")
TIME_SLOTS = ("morning", "afternoon", "evening")
# タスクの曜日種別(NULL は未分類)
DAY_TYPES = ("weekday", "holiday")
TASK_SOURCES = ("user", "ai")
TASK_LOG_ACTIONS = ("completed", "postponed")
RECURRENCE_TYPES = ("weekly", "monthly", "yearly")
RECURRENCE_END_TYPES = ("none", "date", "count")
PROPERTY_TYPES = ("string", "number", "date", "duration")
AI_JOB_STATUSES = ("pending", "running", "succeeded", "failed", "cancelled")
HOLIDAY_KINDS = ("national", "custom")


class UTCDateTime(TypeDecorator):
    """日時を UTC で保存する。timezone なしの値は拒否し、取り出し時は UTC の aware にする。"""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("timezone 付きの datetime を指定してください")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value, dialect):
        return None if value is None else value.replace(tzinfo=UTC)


def _now() -> datetime:
    return datetime.now(UTC)


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    # 完了日時。NULL なら未完了
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=_now, onupdate=_now, nullable=False
    )

    tasks: Mapped[list["Task"]] = relationship(back_populates="project")
    tags: Mapped[list["ProjectTag"]] = relationship(
        back_populates="project", cascade="all, delete-orphan", order_by="ProjectTag.id"
    )


class ProjectTag(Base):
    """プロジェクトに付けるタグ。同一プロジェクト内で名前は一意。"""

    __tablename__ = "project_tags"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_project_tags_project_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String, nullable=False)

    project: Mapped["Project"] = relationship(back_populates="tags")


class Habit(Base):
    """習慣(親)。繰り返しルールと子タスクの既定値を持ち、子は定期処理で先行生成する。"""

    __tablename__ = "habits"
    __table_args__ = (
        CheckConstraint(
            "time_slot IS NULL OR " + _in("time_slot", TIME_SLOTS),
            name="time_slot",
        ),
        CheckConstraint(
            _in("recurrence_type", RECURRENCE_TYPES),
            name="recurrence_type",
        ),
        CheckConstraint(
            _in("recurrence_end_type", RECURRENCE_END_TYPES), name="recurrence_end_type"
        ),
        CheckConstraint(
            "COALESCE((fixed_start_time IS NULL AND fixed_end_time IS NULL)"
            " OR ((fixed_start_time GLOB '[01][0-9]:[0-5][0-9]'"
            " OR fixed_start_time GLOB '2[0-3]:[0-5][0-9]')"
            " AND (fixed_end_time IS NULL"
            " OR ((fixed_end_time GLOB '[01][0-9]:[0-5][0-9]'"
            " OR fixed_end_time GLOB '2[0-3]:[0-5][0-9]')"
            " AND fixed_end_time > fixed_start_time))), 0)",
            name="fixed_time",
        ),
        # 週次は曜日ビットマスク必須、月次は日にち必須、年次は月日必須。他タイプの項目は NULL
        CheckConstraint(
            "COALESCE((recurrence_type = 'weekly' AND recurrence_weekdays BETWEEN 1 AND 127"
            " AND recurrence_month_day IS NULL AND recurrence_month IS NULL"
            " AND recurrence_day IS NULL)"
            " OR (recurrence_type = 'monthly' AND recurrence_weekdays IS NULL"
            " AND (recurrence_month_day BETWEEN 1 AND 31 OR recurrence_month_day = -1)"
            " AND recurrence_month IS NULL AND recurrence_day IS NULL)"
            " OR (recurrence_type = 'yearly' AND recurrence_weekdays IS NULL"
            " AND recurrence_month_day IS NULL AND recurrence_month BETWEEN 1 AND 12"
            " AND recurrence_day BETWEEN 1 AND 31), 0)",
            name="recurrence_fields",
        ),
        # 終了条件: 日付なら終了日、回数なら1以上の回数が必須。他は NULL
        CheckConstraint(
            "COALESCE((recurrence_end_type = 'none' AND recurrence_end_date IS NULL"
            " AND recurrence_end_count IS NULL)"
            " OR (recurrence_end_type = 'date' AND recurrence_end_date IS NOT NULL"
            " AND recurrence_end_count IS NULL)"
            " OR (recurrence_end_type = 'count' AND recurrence_end_date IS NULL"
            " AND recurrence_end_count >= 1), 0)",
            name="recurrence_end_fields",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True
    )
    priority: Mapped[int | None] = mapped_column(Integer)
    estimate_minutes: Mapped[int | None] = mapped_column(Integer)
    memo: Mapped[str | None] = mapped_column(Text)
    # True なら、予定日を過ぎても未完了の子を毎日の定期処理で cancelled にする(False は繰り越す)
    auto_cancel_overdue: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=sa_false()
    )
    # 子タスクの既定の時間帯(子ごとに変更可能)
    time_slot: Mapped[str | None] = mapped_column(String)
    # 予定時刻(HH:MM のローカル時刻)。開始があると time_slot は開始から決まる。終了だけの指定は不可
    fixed_start_time: Mapped[str | None] = mapped_column(String(5))
    fixed_end_time: Mapped[str | None] = mapped_column(String(5))
    # 繰り返しルール。weekdays はビットマスク(bit0=日 ... bit6=土。毎日=127)
    recurrence_type: Mapped[str] = mapped_column(String, nullable=False)
    recurrence_weekdays: Mapped[int | None] = mapped_column(Integer)
    # 月次: 1〜31 の日にち、-1 は月末。その日がない月は月末に実行する
    recurrence_month_day: Mapped[int | None] = mapped_column(Integer)
    recurrence_month: Mapped[int | None] = mapped_column(Integer)
    recurrence_day: Mapped[int | None] = mapped_column(Integer)
    # 終了条件: none=設定なし / date=終了日 / count=生成する子の累計回数
    recurrence_end_type: Mapped[str] = mapped_column(
        String, nullable=False, default="none", server_default="none"
    )
    recurrence_end_date: Mapped[str | None] = mapped_column(String(10))
    recurrence_end_count: Mapped[int | None] = mapped_column(Integer)
    start_date: Mapped[str] = mapped_column(String(10), nullable=False)
    # 一時停止中は False(子を生成しない)
    active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=sa_true()
    )
    # 終了条件に達し、生成した子が全て完了したら True(不可逆。編集・再開不可)。active とは直交
    ended: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=sa_false()
    )
    # 子を生成済みの最終日(YYYY-MM-DD)
    generated_until: Mapped[str | None] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=_now, onupdate=_now, nullable=False
    )

    properties: Mapped[list["HabitProperty"]] = relationship(
        back_populates="habit", cascade="all, delete-orphan", order_by="HabitProperty.id"
    )
    logs: Mapped[list["TaskLog"]] = relationship(
        back_populates="habit", cascade="all, delete-orphan"
    )


class HabitProperty(Base):
    """子タスクに引き継ぐプロパティ名(値は子ごとに入力する)。"""

    __tablename__ = "habit_properties"
    __table_args__ = (
        CheckConstraint(_in("value_type", PROPERTY_TYPES), name="value_type"),
        CheckConstraint("unit IS NULL OR value_type = 'number'", name="unit"),
        Index("uq_habit_properties_habit_id_key", "habit_id", "key", unique=True),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    habit_id: Mapped[int] = mapped_column(
        ForeignKey("habits.id", ondelete="CASCADE"), nullable=False
    )
    key: Mapped[str] = mapped_column(String, nullable=False)
    # 子へ引き継ぐ種別と単位(単位は number のみ)。値は子ごとに入力する
    value_type: Mapped[str] = mapped_column(
        String, nullable=False, default="string", server_default="string"
    )
    unit: Mapped[str | None] = mapped_column(String)

    habit: Mapped[Habit] = relationship(back_populates="properties")


class Book(Base):
    """読書の本(親)。章ごとの子は通常のタスクとして tasks に持つ。"""

    __tablename__ = "books"
    __table_args__ = (
        CheckConstraint("minutes_per_page BETWEEN 1 AND 60", name="minutes_per_page"),
        # 削除した本の id は再利用しない
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    author: Mapped[str | None] = mapped_column(String)
    total_pages: Mapped[int | None] = mapped_column(Integer)
    minutes_per_page: Mapped[int] = mapped_column(
        Integer, nullable=False, default=2, server_default="2"
    )
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True
    )
    # 章のメモをまとめた要約(Markdown)と生成日時(UTC)
    summary: Mapped[str | None] = mapped_column(Text)
    summary_generated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=_now, onupdate=_now, nullable=False
    )

    tasks: Mapped[list["Task"]] = relationship(back_populates="book", passive_deletes=True)


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint(_in("status", TASK_STATUSES), name="status"),
        CheckConstraint(
            "time_slot IS NULL OR " + _in("time_slot", TIME_SLOTS),
            name="time_slot",
        ),
        CheckConstraint("day_type IS NULL OR " + _in("day_type", DAY_TYPES), name="day_type"),
        CheckConstraint(_in("source", TASK_SOURCES), name="source"),
        Index(
            "ix_tasks_scheduled_date_time_slot_run_order",
            "scheduled_date",
            "time_slot",
            "run_order",
        ),
        Index("ix_tasks_status", "status"),
        Index(
            "uq_tasks_habit_id_occurrence_date",
            "habit_id",
            "occurrence_date",
            unique=True,
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False, default="inbox")
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True
    )
    # プロジェクト内の並び順(小さいほど先頭。NULL は末尾)
    project_order: Mapped[int | None] = mapped_column(Integer)
    priority: Mapped[int | None] = mapped_column(Integer)
    estimate_minutes: Mapped[int | None] = mapped_column(Integer)
    # 予定日(日付 YYYY-MM-DD。ユーザーのローカル日付)と時間帯・実行順
    scheduled_date: Mapped[str | None] = mapped_column(String(10))
    due_date: Mapped[str | None] = mapped_column(String(10))
    time_slot: Mapped[str | None] = mapped_column(String)
    run_order: Mapped[int | None] = mapped_column(Integer)
    # 日時が決まっている予定(UTC)
    fixed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    fixed_end_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # 条件待ち: 待ち条件(相手の名前・メモ)と、待ち日時(UTC。経過すると next に戻る)
    wait_condition: Mapped[str | None] = mapped_column(Text)
    wait_until: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # 習慣(親)から生成された子タスクの場合の親と、その実施日(YYYY-MM-DD)
    habit_id: Mapped[int | None] = mapped_column(ForeignKey("habits.id", ondelete="SET NULL"))
    occurrence_date: Mapped[str | None] = mapped_column(String(10))
    # 読書の章の子タスクの場合の本と、読むページ範囲・章の並び順
    book_id: Mapped[int | None] = mapped_column(
        ForeignKey("books.id", ondelete="SET NULL"), index=True
    )
    page_start: Mapped[int | None] = mapped_column(Integer)
    page_end: Mapped[int | None] = mapped_column(Integer)
    chapter_order: Mapped[int | None] = mapped_column(Integer)
    # 節の単位で登録した子タスクが属する章の名前。章の単位のタスクは NULL
    chapter_title: Mapped[str | None] = mapped_column(String)
    memo: Mapped[str | None] = mapped_column(Text)
    # 曜日種別: weekday(平日)/ holiday(休日)/ NULL(未分類)。3枠割り当ての候補の絞り込みに使う
    day_type: Mapped[str | None] = mapped_column(String)
    # 登録元: user(人)/ ai(MCP 経由の AI)。ai_reviewed_at は AI 登録タスクを人が確認した時刻(UTC)。
    # NULL は未確認
    source: Mapped[str] = mapped_column(
        String, nullable=False, default="user", server_default="user"
    )
    ai_reviewed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=_now, onupdate=_now, nullable=False
    )

    project: Mapped[Project | None] = relationship(back_populates="tasks")
    book: Mapped[Book | None] = relationship(back_populates="tasks")
    properties: Mapped[list["TaskProperty"]] = relationship(
        back_populates="task", cascade="all, delete-orphan"
    )
    logs: Mapped[list["TaskLog"]] = relationship(back_populates="task", passive_deletes=True)


class TaskProperty(Base):
    __tablename__ = "task_properties"
    __table_args__ = (
        CheckConstraint(_in("value_type", PROPERTY_TYPES), name="value_type"),
        # 単位を持てるのは数値プロパティのみ
        CheckConstraint("unit IS NULL OR value_type = 'number'", name="unit"),
        Index("uq_task_properties_task_id_key", "task_id", "key", unique=True),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False)
    key: Mapped[str] = mapped_column(String, nullable=False)
    value: Mapped[str | None] = mapped_column(Text)
    # 種別。value は常に文字列で保存し、number は数値、date は YYYY-MM-DD として検証済み
    value_type: Mapped[str] = mapped_column(
        String, nullable=False, default="string", server_default="string"
    )
    unit: Mapped[str | None] = mapped_column(String)

    task: Mapped[Task] = relationship(back_populates="properties")


class TaskLog(Base):
    """完了・後回しの記録。"""

    __tablename__ = "task_logs"
    __table_args__ = (
        CheckConstraint(_in("action", TASK_LOG_ACTIONS), name="action"),
        Index("ix_task_logs_task_id_created_at", "task_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # 子タスクを削除しても履歴が残るよう、習慣由来の記録は task_id を NULL にして habit_id で辿る
    task_id: Mapped[int | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    habit_id: Mapped[int | None] = mapped_column(ForeignKey("habits.id", ondelete="CASCADE"))
    # 削除後も表示できるようタイトルを記録時点で保持する
    task_title: Mapped[str] = mapped_column(String, nullable=False)
    action: Mapped[str] = mapped_column(String, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)

    task: Mapped[Task | None] = relationship(back_populates="logs")
    habit: Mapped[Habit | None] = relationship(back_populates="logs")


class AIJob(Base):
    """AI 実行のジョブ。

    状態は pending → running → succeeded | failed と遷移する。
    pending のうちにキャンセルすると cancelled になる。
    """

    __tablename__ = "ai_jobs"
    __table_args__ = (CheckConstraint(_in("status", AI_JOB_STATUSES), name="status"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    # 用途(例: schedule_suggestion)。用途ごとに登録したハンドラで実行する
    kind: Mapped[str] = mapped_column(String, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String, nullable=False, default="pending", index=True)
    params: Mapped[dict | None] = mapped_column(JSON)
    result: Mapped[dict | None] = mapped_column(JSON)
    error: Mapped[str | None] = mapped_column(Text)
    log_path: Mapped[str | None] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class Holiday(Base):
    """休日。祝日(内閣府CSV由来の national)とユーザー独自の休日(custom)を持つ。

    同じ日付に national と custom が両方あってもよい(どちらも休日として扱う)。
    """

    __tablename__ = "holidays"
    __table_args__ = (
        CheckConstraint(_in("kind", HOLIDAY_KINDS), name="kind"),
        UniqueConstraint("date", "kind"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date_type] = mapped_column(Date, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=_now, onupdate=_now, nullable=False
    )
