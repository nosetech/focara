"""add tasks.source / tasks.ai_reviewed_at

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-07 12:00:00.000000
"""

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 登録元(user: 人が登録 / ai: AI が登録)。既存タスクはすべて user。
    # batch mode で tasks を再作成すると子テーブルが CASCADE / SET NULL の影響を受けるため、
    # 列単位の CHECK 付きで ALTER TABLE ADD COLUMN する
    op.execute(
        "ALTER TABLE tasks ADD COLUMN source VARCHAR NOT NULL DEFAULT 'user'"
        " CONSTRAINT ck_tasks_source CHECK (source IN ('user', 'ai'))"
    )
    # AI 登録タスクをユーザーが確認(承認)した時刻(UTC)。NULL は未確認
    op.execute("ALTER TABLE tasks ADD COLUMN ai_reviewed_at DATETIME")


def downgrade() -> None:
    op.execute("ALTER TABLE tasks DROP COLUMN ai_reviewed_at")
    op.execute("ALTER TABLE tasks DROP COLUMN source")
