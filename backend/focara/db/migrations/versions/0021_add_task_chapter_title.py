"""add tasks.chapter_title

Revision ID: 0021
Revises: 0020
Create Date: 2027-01-02 00:00:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("chapter_title", sa.String(), nullable=True))


def downgrade() -> None:
    op.execute("ALTER TABLE tasks DROP COLUMN chapter_title")
