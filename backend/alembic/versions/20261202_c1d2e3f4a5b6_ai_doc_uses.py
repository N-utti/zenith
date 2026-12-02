"""문서 안 AI 사용 기록 (README "설계와 어긋나는 것" 82)

03 에 없는 표. `ai_doc_uses` — 누가 언제 어느 문서에서 어떤 AI 기능을 썼는지와 그 결과 글.

Revision ID: c1d2e3f4a5b6
Revises: b0c1d2e3f4a5
Create Date: 2026-12-02 17:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c1d2e3f4a5b6"
down_revision: str | None = "b0c1d2e3f4a5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ai_doc_uses",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column("doc_id", sa.Uuid(), sa.ForeignKey("documents.id"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("question", sa.Text(), nullable=True),
        sa.Column("result", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )
    op.create_index("idx_ai_doc_uses_doc", "ai_doc_uses", ["doc_id", "created_at"])


def downgrade() -> None:
    op.drop_index("idx_ai_doc_uses_doc", table_name="ai_doc_uses")
    op.drop_table("ai_doc_uses")
