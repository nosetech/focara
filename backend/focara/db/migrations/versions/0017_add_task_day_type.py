"""add tasks.day_type

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-01 12:00:00.000000
"""

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 曜日種別(weekday: 平日 / holiday: 休日 / NULL: 未分類)。既存タスクはすべて未分類。
    # batch mode で tasks を再作成すると子テーブルが CASCADE / SET NULL の影響を受けるため、
    # 列単位の CHECK 付きで ALTER TABLE ADD COLUMN する
    op.execute(
        "ALTER TABLE tasks ADD COLUMN day_type VARCHAR"
        " CONSTRAINT ck_tasks_day_type"
        " CHECK (day_type IS NULL OR day_type IN ('weekday', 'holiday'))"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE tasks DROP COLUMN day_type")
