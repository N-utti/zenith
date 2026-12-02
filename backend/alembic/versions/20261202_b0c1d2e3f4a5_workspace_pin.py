"""워크스페이스 상단 고정 (README "설계와 어긋나는 것" 81)

03 에 없는 칸. `folders.pinned_at`·`documents.pinned_at` — 임원이 고정한 시각. 값이 있으면 사이드바 맨 위에도 보인다.

Revision ID: b0c1d2e3f4a5
Revises: a9b0c1d2e3f4
Create Date: 2026-12-02 16:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b0c1d2e3f4a5"
down_revision: str | None = "a9b0c1d2e3f4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("folders", sa.Column("pinned_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("documents", sa.Column("pinned_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "pinned_at")
    op.drop_column("folders", "pinned_at")
