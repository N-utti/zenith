"""문서 순서 (README "설계와 어긋나는 것" 84)

03 에 없는 칸. `documents.sort` — 폴더 안에서 문서가 놓이는 순서(`folders.sort` 와 같은 뜻). 0 은 「손대지 않음」 이라
이름순으로 맨 위에 온다.

Revision ID: d2e3f4a5b6c7
Revises: c1d2e3f4a5b6
Create Date: 2026-12-02 21:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d2e3f4a5b6c7"
down_revision: str | None = "c1d2e3f4a5b6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("documents", sa.Column("sort", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("documents", "sort")
