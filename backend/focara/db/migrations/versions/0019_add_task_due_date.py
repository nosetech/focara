"""add tasks.due_date

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-11 12:00:00.000000
"""

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 対応期限(YYYY-MM-DD / NULL: 期限なし)。既存タスクはすべて期限なし。
    # batch mode で tasks を再作成すると子テーブルが CASCADE / SET NULL の影響を受けるため、
    # ALTER TABLE ADD COLUMN する
    op.execute("ALTER TABLE tasks ADD COLUMN due_date VARCHAR(10)")


def downgrade() -> None:
    op.execute("ALTER TABLE tasks DROP COLUMN due_date")
