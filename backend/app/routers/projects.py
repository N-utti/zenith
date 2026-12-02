"""협업 공간 — 프로젝트 칸반보드 (README "설계와 어긋나는 것" 40 · 프론트 #359 — 04·01 밖).

프론트 목(`mocks/projectsDb.ts`·`handlers.ts` 의 `/api/projects`·`/api/project-tasks`)을 역설계한 계약 그대로.
- 권한: 볼 수 있는 사람이면 누구나 고친다(업무 포함). 프로젝트 지우기·열람 범위 바꾸기만 만든 사람·exec
  (아니면 403 + 감사 `acl.denied`).
- 열람 범위(README 85): 프로젝트마다 등급 `min_role` + 지정한 사람 + 지정한 팀. 본다 = 내 등급이 기준 이상이거나,
  내가 만들었거나, 지정한 사람이거나, 내 팀이 지정됐다. 못 보는 프로젝트는 목록에서 빠지고 나머지는 전부 404
  (없는 것과 같은 응답 — 존재를 새게 하지 않는다. 있는데 못 본 것만 감사 `acl.denied` reason `view`).
  판정은 `_visible()` 하나 — 이 파일의 모든 경로가 `_project()`·`_task()` 로 그 조건을 거친다.
- 프로젝트는 행째 지운다(되살리기 없음). 딸린 업무는 DB 가 같이 지운다(ON DELETE CASCADE). 감사 `projects.deleted`.
- 단계·중요도는 프론트 상수(`features/projects/types.ts`)와 같은 네 칸·세 칸. 담당자는 활성 사용자만(아니면 422).
- 검증 실패는 전부 422 `VALIDATION`, 없는 것은 404.

ponytail: 페이징 없음 — 사내 프로젝트가 1000개를 넘으면 그때 커서를 단다(할 일과 같은 천장).
"""

import uuid
from datetime import UTC, date, datetime
from typing import Annotated, Literal, NoReturn

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import audit
from app.db import get_db
from app.deps import current_user
from app.errors import ApiError
from app.models import ROLE_RANK, Project, ProjectMember, ProjectTask, ProjectTeam, Team, User

router = APIRouter(tags=["projects"], dependencies=[Depends(current_user)])

Stage = Literal["todo", "doing", "review", "done"]
Priority = Literal["high", "normal", "low"]
MinRole = Literal["member", "lead", "exec"]
Ids = Annotated[list[uuid.UUID], Field(max_length=200)]
ACCESS = ("min_role", "allowed_users", "allowed_teams")  # 열람 범위 칸 — 만든 사람·임원만 바꾼다
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


# ── 모양 ─────────────────────────────────────────────────────────────────────


class Person(BaseModel):
    id: uuid.UUID
    name: str


class Items[T](BaseModel):
    items: list[T]


class ProjectOut(BaseModel):
    id: uuid.UUID
    name: str
    description: str
    created_by: Person
    created_at: datetime
    task_count: int
    done_count: int
    # 만든 사람·exec — 서버가 판정, 화면은 이 값으로만 버튼을 그린다. 열람 범위 바꾸기도 같은 사람이다(README 85)
    can_delete: bool
    # 열람 범위(README 85) — 등급이 기준 이상이거나 지정한 사람·팀이면 본다. 보는 사람 누구나 이 칸을 본다
    min_role: MinRole
    allowed_users: list[uuid.UUID]
    allowed_teams: list[uuid.UUID]


class ProjectIn(BaseModel):
    name: Name
    description: Description = ""
    min_role: MinRole = "member"
    allowed_users: Ids = Field(default_factory=list)
    allowed_teams: Ids = Field(default_factory=list)


class ProjectPatch(BaseModel):
    name: Name | None = None
    description: Description | None = None
    # 열람 범위 — 만든 사람·임원만(403). 목록 둘은 전체 교체
    min_role: MinRole | None = None
    allowed_users: Ids | None = None
    allowed_teams: Ids | None = None


class TaskOut(BaseModel):
    id: uuid.UUID
    project_id: uuid.UUID
    title: str
    stage: Stage
    assignee: Person | None
    start_date: date | None  # 일정 탭 간트 막대 (#520) — 2026-10-26 이전 업무는 null
    due_date: date | None
    priority: Priority
    note: str
    created_at: datetime


class TaskIn(BaseModel):
    title: Title
    stage: Stage = "todo"
    assignee_id: uuid.UUID | None = None
    start_date: date | None = None
    due_date: date | None = None
    priority: Priority = "normal"
    note: Note = ""


class TaskPatch(BaseModel):
    title: Title | None = None
    stage: Stage | None = None
    assignee_id: uuid.UUID | None = None
    start_date: date | None = None
    due_date: date | None = None
    priority: Priority | None = None
    note: Note | None = None


# ── 도우미 ───────────────────────────────────────────────────────────────────


def _invalid(detail: str) -> NoReturn:
    raise ApiError(422, "VALIDATION", detail)


def _check_dates(start: date | None, due: date | None) -> None:
    """둘 다 있을 때만 비교한다 — 같은 날은 하루짜리 업무라 허용 (#520)."""
    if start and due and start > due:
        _invalid("시작일이 마감일보다 늦습니다.")


def _record_denied(
    db: AsyncSession, request: Request, user: User, target_id: uuid.UUID, reason: str
) -> None:
    audit.record(
        db,
        "acl.denied",
        request=request,
        actor_id=user.id,
        target_id=target_id,
        detail={"path": request.url.path, "reason": reason, "role": user.role},
    )


async def _require_owner(
    db: AsyncSession, request: Request, user: User, project: Project, reason: str, what: str
) -> None:
    """지우기·열람 범위 바꾸기는 만든 사람·임원만(403 + 감사). 세션에 다른 변경을 올리기 전에 부른다 — 여기의 commit 이
    그 변경을 같이 내보내지 않게."""
    if project.created_by != user.id and user.role != "exec":
        _record_denied(db, request, user, project.id, reason)
        await db.commit()
        raise ApiError(403, "FORBIDDEN", f"만든 사람과 임원만 {what} 수 있습니다.")


def _visible(user: User):
    """이 사람이 보는 프로젝트의 조건(SQL, README 85) — 등급이 기준 이상이거나, 만든 사람이거나, 지정한 사람이거나,
    내 팀이 지정됐다. 임원은 등급이 가장 높아 전부 본다. 모르는 등급은 아무 등급도 못 넘는다(폴더·게시판과 같다)."""
    rank = ROLE_RANK.get(user.role, 0)
    return or_(
        Project.min_role.in_([r for r, k in ROLE_RANK.items() if k <= rank]),
        Project.created_by == user.id,
        exists().where(ProjectMember.project_id == Project.id, ProjectMember.user_id == user.id),
        # 팀이 없는 사람은 팀 지정으로는 못 본다 — `== None` 은 IS NULL 로 풀리므로 조건째 뺀다
        *(
            [
                exists().where(
                    ProjectTeam.project_id == Project.id, ProjectTeam.team_id == user.team_id
                )
            ]
            if user.team_id is not None
            else []
        ),
    )


async def _not_found(
    db: AsyncSession, request: Request, user: User, project_id, what: str
) -> NoReturn:
    """없는 것과 못 보는 것은 같은 404 다(존재를 새게 하지 않는다). 있는데 못 본 것만 감사에 남긴다.
    `project_id` 는 id 값이거나 그 id 를 고르는 스칼라 SELECT(업무 → 프로젝트)."""
    hidden = await db.scalar(select(Project.id).where(Project.id == project_id))
    if hidden is not None:
        _record_denied(db, request, user, hidden, "view")
        await db.commit()
    raise ApiError(404, "NOT_FOUND", f"{what}를 찾을 수 없습니다.")


async def _project(
    db: AsyncSession,
    request: Request,
    user: User,
    project_id: uuid.UUID,
    *,
    lock: Literal["share", "update"] | None = None,
) -> Project:
    """내가 볼 수 있는 프로젝트 하나. `lock` — 업무 만들기는 share, 프로젝트 지우기·열람 범위 바꾸기는 update:
    존재 확인과 INSERT 사이에 지워지면 FK 위반 500 이 났고, 열람 범위는 지우고 다시 넣어서 둘이 겹치면 PK 가 부딪힌다."""
    stmt = select(Project).where(Project.id == project_id, _visible(user))
    if lock:
        stmt = stmt.with_for_update(read=lock == "share", of=Project)
    project = await db.scalar(stmt)
    if project is None:
        await _not_found(db, request, user, project_id, "프로젝트")
    return project


async def _task(db: AsyncSession, request: Request, user: User, task_id: uuid.UUID) -> ProjectTask:
    """내가 볼 수 있는 프로젝트의 업무 하나."""
    task = await db.scalar(
        select(ProjectTask)
        .join(Project, Project.id == ProjectTask.project_id)
        .where(ProjectTask.id == task_id, _visible(user))
    )
    if task is None:
        of_task = select(ProjectTask.project_id).where(ProjectTask.id == task_id).scalar_subquery()
        await _not_found(db, request, user, of_task, "업무")
    return task


def _record_access(
    db: AsyncSession, request: Request, user: User, project: Project, lists: dict
) -> None:
    """열람 범위를 누가 누구에게 열었는지 남긴다 — 개수가 아니라 대상 id(보안 리뷰: 나중에 추적할 수 있게)."""
    audit.record(
        db,
        "projects.access",
        request=request,
        actor_id=user.id,
        target_id=project.id,
        detail={
            "min_role": project.min_role,
            **{key: sorted(str(i) for i in set(ids)) for key, ids in lists.items()},
        },
    )


async def _check_access(
    db: AsyncSession, users: list[uuid.UUID] | None, teams: list[uuid.UUID] | None
) -> None:
    """지정한 사람·팀이 전부 있는지(없으면 422). 세션에 아무것도 올리기 전에 부른다 — 사람은 맞고 팀이 틀린
    요청이 사람 지정만 반쯤 바꿔 놓지 않게(리뷰)."""
    for wanted, source, missing in (
        (users, User.id, "없는 사용자가 있습니다."),
        (teams, Team.id, "없는 팀이 있습니다."),
    ):
        ids = set(wanted or ())
        if ids and set(await db.scalars(select(source).where(source.in_(ids)))) != ids:
            _invalid(missing)


async def _set_access(
    db: AsyncSession,
    project: Project,
    users: list[uuid.UUID] | None,
    teams: list[uuid.UUID] | None,
) -> None:
    """지정한 사람·팀을 통째로 바꾼다(None 은 그대로). 검증은 `_check_access` 가 먼저 끝냈다."""
    for wanted, table, key in ((users, ProjectMember, "user_id"), (teams, ProjectTeam, "team_id")):
        if wanted is None:
            continue
        await db.execute(delete(table).where(table.project_id == project.id))
        db.add_all([table(project_id=project.id, **{key: i}) for i in set(wanted)])


async def _check_assignee(db: AsyncSession, user_id: uuid.UUID | None) -> None:
    if user_id is None:
        return
    active = await db.scalar(select(User.active).where(User.id == user_id))
    if active is not True:
        _invalid("담당자로 지정할 수 없는 사람입니다.")


async def _names(db: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    rows = await db.execute(select(User.id, User.name).where(User.id.in_(ids)))
    return dict(rows.tuples().all())


async def _projects_out(db: AsyncSession, projects: list[Project], user: User) -> list[ProjectOut]:
    if not projects:
        return []
    counts = await db.execute(
        select(
            ProjectTask.project_id,
            func.count(),
            func.count().filter(ProjectTask.stage == "done"),
        )
        .where(ProjectTask.project_id.in_([p.id for p in projects]))
        .group_by(ProjectTask.project_id)
    )
    by_project = {pid: (total, done) for pid, total, done in counts.tuples()}
    ids = [p.id for p in projects]
    people: dict[uuid.UUID, list[uuid.UUID]] = {}
    teams: dict[uuid.UUID, list[uuid.UUID]] = {}
    for into, table, column in (
        (people, ProjectMember, ProjectMember.user_id),
        (teams, ProjectTeam, ProjectTeam.team_id),
    ):
        rows = await db.execute(select(table.project_id, column).where(table.project_id.in_(ids)))
        for pid, one in rows.tuples():
            into.setdefault(pid, []).append(one)
    names = await _names(db, {p.created_by for p in projects})
    return [
        ProjectOut(
            id=p.id,
            name=p.name,
            description=p.description,
            created_by=Person(id=p.created_by, name=names.get(p.created_by, "")),
            created_at=p.created_at,
            task_count=by_project.get(p.id, (0, 0))[0],
            done_count=by_project.get(p.id, (0, 0))[1],
            can_delete=p.created_by == user.id or user.role == "exec",
            min_role=p.min_role,
            allowed_users=sorted(people.get(p.id, []), key=str),  # 응답 순서를 일정하게
            allowed_teams=sorted(teams.get(p.id, []), key=str),
        )
        for p in projects
    ]


async def _project_out(db: AsyncSession, project: Project, user: User) -> ProjectOut:
    return (await _projects_out(db, [project], user))[0]


async def _tasks_out(db: AsyncSession, tasks: list[ProjectTask]) -> list[TaskOut]:
    names = await _names(db, {t.assignee_id for t in tasks if t.assignee_id})
    return [
        TaskOut(
            id=t.id,
            project_id=t.project_id,
            title=t.title,
            stage=t.stage,
            assignee=Person(id=t.assignee_id, name=names.get(t.assignee_id, ""))
            if t.assignee_id
            else None,
            start_date=t.start_date,
            due_date=t.due_date,
            priority=t.priority,
            note=t.note,
            created_at=t.created_at,
        )
        for t in tasks
    ]


# ── 프로젝트 ─────────────────────────────────────────────────────────────────


@router.get(
    "/projects",
    response_model=Items[ProjectOut],
    summary="프로젝트 목록 — 내가 볼 수 있는 것만(README 85), 최근에 만든 것부터 (04 밖, README 40)",
)
async def list_projects(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_db)
) -> Items[ProjectOut]:
    rows = await db.execute(
        select(Project)
        .where(_visible(user))
        .order_by(Project.created_at.desc(), Project.id)
        .limit(1000)
    )
    return Items(items=await _projects_out(db, list(rows.scalars()), user))


@router.post(
    "/projects",
    status_code=201,
    response_model=ProjectOut,
    summary="프로젝트 만들기 {name, description?, min_role?, allowed_users?, allowed_teams?}",
)
async def create_project(
    body: ProjectIn,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> ProjectOut:
    await _check_access(db, body.allowed_users, body.allowed_teams)
    project = Project(
        name=body.name,
        description=body.description,
        min_role=body.min_role,
        created_by=user.id,
        created_at=datetime.now(
            UTC
        ),  # now() 은 트랜잭션 시각 — 목록 순서가 단위시간 안에서 같아진다
    )
    db.add(project)
    await db.flush()
    await _set_access(db, project, body.allowed_users, body.allowed_teams)
    if body.min_role != "member" or body.allowed_users or body.allowed_teams:
        # 처음부터 범위를 걸어 만든 것도 남긴다 — 그 뒤 PATCH 가 없으면 기록이 하나도 없게 된다(리뷰)
        _record_access(
            db,
            request,
            user,
            project,
            {"allowed_users": body.allowed_users, "allowed_teams": body.allowed_teams},
        )
    await db.commit()
    await db.refresh(project)
    return await _project_out(db, project, user)


@router.get("/projects/{id}", response_model=ProjectOut, summary="프로젝트 하나")
async def get_project(
    id: uuid.UUID,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> ProjectOut:
    return await _project_out(db, await _project(db, request, user, id), user)


@router.patch(
    "/projects/{id}",
    response_model=ProjectOut,
    summary="프로젝트 고치기 {name?, description?} · 열람 범위 {min_role?, allowed_users?, allowed_teams?} 는 만든 사람·임원만(403)",
)
async def update_project(
    id: uuid.UUID,
    body: ProjectPatch,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> ProjectOut:
    changes = body.model_dump(exclude_unset=True)
    access = {key: changes.pop(key) for key in ACCESS if key in changes}
    project = await _project(db, request, user, id, lock="update" if access else None)
    if access:  # 다른 칸을 세션에 올리기 전에 — 거절이면 이름 변경도 같이 거절된다
        await _require_owner(db, request, user, project, "access", "열람 범위를 바꿀")
    for key, value in (changes | access).items():
        if value is None:
            _invalid(f"{key} 는 null 일 수 없습니다.")
    await _check_access(db, access.get("allowed_users"), access.get("allowed_teams"))
    # 여기부터 세션에 올린다 — 위의 거절(404·403·422)은 전부 아무것도 바꾸기 전이다
    for key, value in changes.items():
        setattr(project, key, value)
    if access:
        if "min_role" in access:
            project.min_role = access["min_role"]
        await _set_access(db, project, access.get("allowed_users"), access.get("allowed_teams"))
        _record_access(
            db, request, user, project, {key: access[key] for key in ACCESS[1:] if key in access}
        )
    await db.commit()
    await db.refresh(project)
    return await _project_out(db, project, user)


@router.delete(
    "/projects/{id}",
    status_code=204,
    summary="프로젝트 지우기 — 만든 사람·임원만(403), 딸린 업무도 같이, 되살리기 없음",
)
async def delete_project(
    id: uuid.UUID,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    project = await _project(db, request, user, id, lock="update")
    await _require_owner(db, request, user, project, "delete", "지울")
    tasks = await db.scalar(
        select(func.count()).select_from(ProjectTask).where(ProjectTask.project_id == project.id)
    )
    audit.record(
        db,
        "projects.deleted",
        request=request,
        actor_id=user.id,
        target_id=project.id,
        detail={"name": project.name, "tasks": tasks},
    )
    await db.delete(project)
    await db.commit()
    return Response(status_code=204)


# ── 업무 ─────────────────────────────────────────────────────────────────────


@router.get(
    "/projects/{id}/tasks",
    response_model=Items[TaskOut],
    summary="프로젝트의 업무 전부 — 만든 순",
)
async def list_tasks(
    id: uuid.UUID,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> Items[TaskOut]:
    await _project(db, request, user, id)
    rows = await db.execute(
        select(ProjectTask)
        .where(ProjectTask.project_id == id)
        .order_by(ProjectTask.created_at, ProjectTask.id)
        .limit(5000)
    )
    return Items(items=await _tasks_out(db, list(rows.scalars())))


@router.post(
    "/projects/{id}/tasks",
    status_code=201,
    response_model=TaskOut,
    summary="업무 만들기 {title, stage?, assignee_id?, start_date?, due_date?, priority?, note?} — 담당자는 활성 사용자만, 시작일 > 마감일이면 422",
)
async def create_task(
    id: uuid.UUID,
    body: TaskIn,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskOut:
    await _project(db, request, user, id, lock="share")
    await _check_assignee(db, body.assignee_id)
    _check_dates(body.start_date, body.due_date)
    task = ProjectTask(project_id=id, created_at=datetime.now(UTC), **body.model_dump())
    db.add(task)
    await db.commit()
    await db.refresh(task)
    return (await _tasks_out(db, [task]))[0]


@router.patch(
    "/project-tasks/{id}",
    response_model=TaskOut,
    summary="업무 고치기·단계 옮기기 — 바뀐 칸만 보낸다. assignee_id·start_date·due_date 만 null 로 비울 수 있다. 한쪽 날짜만 보내도 저장된 다른 쪽과 비교(422)",
)
async def update_task(
    id: uuid.UUID,
    body: TaskPatch,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskOut:
    task = await _task(db, request, user, id)
    changes = body.model_dump(exclude_unset=True)
    for key, value in changes.items():
        if value is None and key not in ("assignee_id", "start_date", "due_date"):
            _invalid(f"{key} 는 null 일 수 없습니다.")
    if "assignee_id" in changes:
        await _check_assignee(db, changes["assignee_id"])
    _check_dates(changes.get("start_date", task.start_date), changes.get("due_date", task.due_date))
    for key, value in changes.items():
        setattr(task, key, value)
    await db.commit()
    await db.refresh(task)
    return (await _tasks_out(db, [task]))[0]


@router.delete("/project-tasks/{id}", status_code=204, summary="업무 지우기")
async def delete_task(
    id: uuid.UUID,
    request: Request,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await db.delete(await _task(db, request, user, id))
    await db.commit()
    return Response(status_code=204)
