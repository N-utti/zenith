"""협업 공간 열람 범위 — `projects.min_role` + `project_members` + `project_teams` (README "설계와 어긋나는 것" 85)

프로젝트마다 최소 등급(member·lead·exec, 기본 member)과 지정한 사람·팀. 기존 프로젝트는 전부 member(지금과 같은
「전원 열람」). 프로젝트·사람·팀이 지워지면 지정도 같이 지워진다.

Revision ID: e3f4a5b6c7d8
Revises: d2e3f4a5b6c7
Create Date: 2026-12-02 22:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e3f4a5b6c7d8"
down_revision: str | None = "d2e3f4a5b6c7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _link(table: str, other: str, target: str) -> None:
    op.create_table(
        table,
        sa.Column(
            "project_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            other,
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey(target, ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )


def upgrade() -> None:
    op.add_column(
        "projects", sa.Column("min_role", sa.Text(), nullable=False, server_default="member")
    )
    # 오타 값이 들어가면 아무 등급도 못 넘어 만든 사람·지정한 사람만 보게 된다 — DB 에서 막는다(폴더 57 과 같다)
    op.create_check_constraint(
        "ck_projects_min_role", "projects", "min_role IN ('member', 'lead', 'exec')"
    )
    _link("project_members", "user_id", "users.id")
    _link("project_teams", "team_id", "teams.id")


def downgrade() -> None:
    op.drop_table("project_teams")
    op.drop_table("project_members")
    op.drop_constraint("ck_projects_min_role", "projects", type_="check")
    op.drop_column("projects", "min_role")
