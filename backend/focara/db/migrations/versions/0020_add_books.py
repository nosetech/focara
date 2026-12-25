"""add books and tasks.book_id / page_start / page_end / chapter_order

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-25 12:00:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


NEW_COLUMNS = ("book_id", "page_start", "page_end", "chapter_order")
BOOK_FK = (
    ", CONSTRAINT fk_tasks_book_id_books FOREIGN KEY(book_id)"
    " REFERENCES books (id) ON DELETE SET NULL"
)


def _rebuild_tasks(change) -> None:
    """tasks を、現在の定義の SQL を change で書き換えた定義で作り直す。

    外部キーの追加・削除には作り直しが必要だが、batch mode は列単位の CHECK を表単位に変え、
    0017 / 0018 の downgrade(DROP COLUMN)が失敗するようになるため、定義の SQL を流用する。
    DROP TABLE で task_properties は CASCADE で消え、task_logs.task_id は NULL になるので
    退避して戻す(トランザクション内では PRAGMA foreign_keys を切り替えられない)。
    """
    bind = op.get_bind()
    objects = bind.execute(
        sa.text("SELECT type, sql FROM sqlite_master WHERE tbl_name = 'tasks' AND sql IS NOT NULL")
    ).all()
    table_sql = next(sql for kind, sql in objects if kind == "table")
    body = table_sql[table_sql.index("(") :]
    children = ("task_properties", "task_logs")
    for child in children:
        op.execute(f"CREATE TABLE _bak_{child} AS SELECT * FROM {child}")
    op.execute("CREATE TABLE _new_tasks " + change(body))
    op.execute("INSERT INTO _new_tasks SELECT * FROM tasks")
    op.execute("DROP TABLE tasks")
    op.execute("ALTER TABLE _new_tasks RENAME TO tasks")
    for kind, sql in objects:
        if kind != "table":
            op.execute(sql)
    for child in children:
        op.execute(f"DELETE FROM {child}")
        op.execute(f"INSERT INTO {child} SELECT * FROM _bak_{child}")
        op.execute(f"DROP TABLE _bak_{child}")


def _begin() -> None:
    """途中で失敗しても元に戻り、再実行できるよう、トランザクションを明示的に始める。

    pysqlite は DDL の前にトランザクションを開始せず、そのままでは都度コミットされる。
    """
    if not op.get_bind().connection.dbapi_connection.in_transaction:
        op.execute("BEGIN")


def upgrade() -> None:
    _begin()
    op.create_table(
        "books",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("author", sa.String(), nullable=True),
        sa.Column("total_pages", sa.Integer(), nullable=True),
        sa.Column("minutes_per_page", sa.Integer(), server_default="2", nullable=False),
        sa.Column("project_id", sa.Integer(), nullable=True),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("summary_generated_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint(
            "minutes_per_page BETWEEN 1 AND 60", name=op.f("ck_books_minutes_per_page")
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_books_project_id_projects"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_books")),
        # 削除した本の id を再利用しない(後で登録した本に、古い参照が当たらないようにする)
        sqlite_autoincrement=True,
    )
    op.create_index(op.f("ix_books_project_id"), "books", ["project_id"])
    for column in NEW_COLUMNS:
        op.execute(f"ALTER TABLE tasks ADD COLUMN {column} INTEGER")
    # 定義の末尾(閉じ括弧の手前)に表制約として外部キーを足す
    _rebuild_tasks(lambda body: body[: body.rindex(")")] + BOOK_FK + ")")
    op.create_index(op.f("ix_tasks_book_id"), "tasks", ["book_id"])


def downgrade() -> None:
    _begin()
    op.drop_index(op.f("ix_tasks_book_id"), table_name="tasks")

    def remove_fk(body: str) -> str:
        if BOOK_FK not in body:
            raise RuntimeError("tasks の定義に books への外部キーが見つかりません")
        return body.replace(BOOK_FK, "")

    _rebuild_tasks(remove_fk)
    for column in reversed(NEW_COLUMNS):
        op.execute(f"ALTER TABLE tasks DROP COLUMN {column}")
    op.drop_index(op.f("ix_books_project_id"), table_name="books")
    op.drop_table("books")
