"""협업 공간 — 프로젝트·업무 (README 40 · /api/projects). 실 Postgres 위에서 정상 경로·권한 거부(403+감사)·422·404."""

from collections.abc import Callable

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditEvent, ProjectTask, Team, User
from tests.conftest import PW_HASH, Users, csrf, login

API = "/api"


async def _as(client: AsyncClient, email: str) -> dict[str, str]:
    r = await login(client, email)
    assert r.status_code == 204, r.text
    return csrf(client)


async def _project(client: AsyncClient, h: dict, name: str = "제니스 파일럿 도입", **kw) -> dict:
    r = await client.post(f"{API}/projects", json={"name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _task(
    client: AsyncClient, h: dict, project_id: str, title: str = "계정 발급", **kw
) -> dict:
    r = await client.post(
        f"{API}/projects/{project_id}/tasks", json={"title": title, **kw}, headers=h
    )
    assert r.status_code == 201, r.text
    return r.json()


async def test_requires_login(client: AsyncClient, users: Users) -> None:
    r = await client.get(f"{API}/projects")
    assert r.status_code == 401
    assert r.json()["code"] == "AUTH_REQUIRED"


async def test_project_crud_and_counts(
    client: AsyncClient, make_client: Callable[[], AsyncClient], users: Users, app_db
) -> None:
    """만들기(다듬기·기본값)·목록 순서·업무 수·can_delete·고치기·null 거부·없는 것 404."""
    h = await _as(client, "sujin@zenith.co.kr")
    first = await _project(client, h, "  사무실 이전  ", description=" 견적부터 입주까지 ")
    assert first["name"] == "사무실 이전"
    assert first["description"] == "견적부터 입주까지"
    assert first["created_by"] == {"id": str(users.member.id), "name": "김수진"}
    assert first["task_count"] == 0 and first["done_count"] == 0
    assert first["can_delete"] is True

    second = await _project(client, h)
    await _task(client, h, second["id"], stage="done")
    await _task(client, h, second["id"], title="교육 일정", stage="doing")

    r = await client.get(f"{API}/projects", headers=h)
    assert r.status_code == 200
    items = r.json()["items"]
    assert [p["id"] for p in items] == [second["id"], first["id"]]  # 최근 것부터
    assert items[0]["task_count"] == 2 and items[0]["done_count"] == 1

    # 다른 사원은 보지만 지우진 못한다. 임원은 지운다.
    async with make_client() as lead, make_client() as boss:
        h_lead = await _as(lead, "donghyun@zenith.co.kr")
        r = await lead.get(f"{API}/projects/{first['id']}", headers=h_lead)
        assert r.status_code == 200 and r.json()["can_delete"] is False
        h_exec = await _as(boss, "jaeho@zenith.co.kr")
        r = await boss.get(f"{API}/projects/{first['id']}", headers=h_exec)
        assert r.json()["can_delete"] is True
        r = await lead.patch(
            f"{API}/projects/{first['id']}", json={"description": ""}, headers=h_lead
        )
        assert r.status_code == 200 and r.json()["description"] == ""

    r = await client.patch(f"{API}/projects/{first['id']}", json={"name": None}, headers=h)
    assert r.status_code == 422
    r = await client.patch(f"{API}/projects/{first['id']}", json={"name": "   "}, headers=h)
    assert r.status_code == 422
    r = await client.post(f"{API}/projects", json={"name": "x" * 81}, headers=h)
    assert r.status_code == 422

    missing = "00000000-0000-0000-0000-000000000000"
    for call in (
        client.get(f"{API}/projects/{missing}", headers=h),
        client.patch(f"{API}/projects/{missing}", json={"name": "a"}, headers=h),
        client.delete(f"{API}/projects/{missing}", headers=h),
        client.get(f"{API}/projects/{missing}/tasks", headers=h),
        client.post(f"{API}/projects/{missing}/tasks", json={"title": "a"}, headers=h),
    ):
        r = await call
        assert r.status_code == 404, r.text
        assert r.json()["code"] == "NOT_FOUND"


async def test_delete_project_permission_and_cascade(
    client: AsyncClient, make_client: Callable[[], AsyncClient], users: Users, app_db: AsyncSession
) -> None:
    """만든 사람·임원만. 남이 지우면 403 + acl.denied. 지우면 업무가 같이 사라지고 감사 projects.deleted."""
    h = await _as(client, "sujin@zenith.co.kr")
    project = await _project(client, h)
    task = await _task(client, h, project["id"])

    async with make_client() as lead:
        h_lead = await _as(lead, "donghyun@zenith.co.kr")
        r = await lead.delete(f"{API}/projects/{project['id']}", headers=h_lead)
    assert r.status_code == 403
    assert r.json()["code"] == "FORBIDDEN"
    denied = (
        (await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "acl.denied")))
        .scalars()
        .all()
    )
    assert len(denied) == 1
    assert denied[0].actor_id == users.lead.id
    assert str(denied[0].target_id) == project["id"]
    assert denied[0].detail["reason"] == "delete"

    async with make_client() as boss:
        h_exec = await _as(boss, "jaeho@zenith.co.kr")
        r = await boss.delete(f"{API}/projects/{project['id']}", headers=h_exec)
    assert r.status_code == 204
    assert (await app_db.get(ProjectTask, task["id"])) is None
    r = await client.get(f"{API}/projects/{project['id']}", headers=h)
    assert r.status_code == 404
    r = await client.get(f"{API}/project-tasks/{task['id']}", headers=h)
    assert r.status_code == 405  # 업무 하나 읽기는 없다
    r = await client.delete(f"{API}/project-tasks/{task['id']}", headers=h)
    assert r.status_code == 404
    logged = (
        (await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "projects.deleted")))
        .scalars()
        .all()
    )
    assert len(logged) == 1
    assert logged[0].actor_id == users.exec.id
    assert logged[0].detail == {"name": "제니스 파일럿 도입", "tasks": 1}

    # 만든 사람 본인은 지운다
    mine = await _project(client, h, "내 것")
    r = await client.delete(f"{API}/projects/{mine['id']}", headers=h)
    assert r.status_code == 204


async def test_task_crud_and_validation(
    client: AsyncClient, users: Users, app_db: AsyncSession
) -> None:
    """기본값·담당자 이름·단계 옮기기·null 비우기·검증 422(단계·중요도·날짜·비활성 담당자)·지우기."""
    h = await _as(client, "sujin@zenith.co.kr")
    project = await _project(client, h)

    task = await _task(client, h, project["id"], title=" 계정 발급 ")
    assert task["title"] == "계정 발급"
    assert task["stage"] == "todo" and task["priority"] == "normal"
    assert task["assignee"] is None and task["due_date"] is None and task["note"] == ""
    assert task["project_id"] == project["id"]

    full = await _task(
        client,
        h,
        project["id"],
        title="교육 일정",
        stage="doing",
        assignee_id=str(users.lead.id),
        due_date="2026-10-20",
        priority="high",
        note=" 팀별로 ",
    )
    assert full["assignee"] == {"id": str(users.lead.id), "name": "박동현"}
    assert full["due_date"] == "2026-10-20" and full["note"] == "팀별로"

    r = await client.get(f"{API}/projects/{project['id']}/tasks", headers=h)
    assert [t["id"] for t in r.json()["items"]] == [task["id"], full["id"]]  # 만든 순

    other = await _project(client, h, "다른 프로젝트")
    await _task(client, h, other["id"], title="남의 업무")
    r = await client.get(f"{API}/projects/{project['id']}/tasks", headers=h)
    assert len(r.json()["items"]) == 2  # 다른 프로젝트 업무는 섞이지 않는다

    # 단계만 옮긴다 — 나머지는 그대로, 프로젝트의 done_count 가 따라온다
    r = await client.patch(f"{API}/project-tasks/{full['id']}", json={"stage": "done"}, headers=h)
    assert r.status_code == 200
    assert r.json()["stage"] == "done" and r.json()["assignee"]["name"] == "박동현"
    r = await client.get(f"{API}/projects/{project['id']}", headers=h)
    assert r.json()["task_count"] == 2 and r.json()["done_count"] == 1
    # 담당자·마감은 null 로 비운다, 제목은 못 비운다
    r = await client.patch(
        f"{API}/project-tasks/{full['id']}", json={"assignee_id": None, "due_date": None}, headers=h
    )
    assert r.status_code == 200
    assert r.json()["assignee"] is None and r.json()["due_date"] is None
    r = await client.patch(f"{API}/project-tasks/{full['id']}", json={"title": None}, headers=h)
    assert r.status_code == 422

    for bad in (
        {"stage": "archived"},
        {"priority": "urgent"},
        {"due_date": "2026-13-01"},
        {"title": "x" * 121},
        {"note": "x" * 2001},
        {"assignee_id": "00000000-0000-0000-0000-000000000000"},
    ):
        r = await client.patch(f"{API}/project-tasks/{task['id']}", json=bad, headers=h)
        assert r.status_code == 422, (bad, r.text)
        assert r.json()["code"] == "VALIDATION"

    # 비활성(퇴사) 사용자는 담당자가 못 된다
    gone = User(
        name="퇴사자", email="gone@zenith.co.kr", pw_hash=PW_HASH, role="member", active=False
    )
    app_db.add(gone)
    await app_db.flush()
    r = await client.post(
        f"{API}/projects/{project['id']}/tasks",
        json={"title": "a", "assignee_id": str(gone.id)},
        headers=h,
    )
    assert r.status_code == 422
    assert "담당자" in r.json()["detail"]
    r = await client.patch(
        f"{API}/project-tasks/{task['id']}", json={"assignee_id": str(gone.id)}, headers=h
    )
    assert r.status_code == 422

    r = await client.delete(f"{API}/project-tasks/{task['id']}", headers=h)
    assert r.status_code == 204
    r = await client.get(f"{API}/projects/{project['id']}", headers=h)
    assert r.json()["task_count"] == 1 and r.json()["done_count"] == 1


async def test_task_start_date(client: AsyncClient, users: Users) -> None:
    """#520: 시작일은 마감일과 같은 꼴 — 기본 null, 같은 날 허용, 시작 > 마감은 만들 때도 고칠 때도(한쪽만 보내도) 422."""
    h = await _as(client, "sujin@zenith.co.kr")
    project = await _project(client, h)

    task = await _task(client, h, project["id"])
    assert task["start_date"] is None
    same = await _task(client, h, project["id"], start_date="2026-11-02", due_date="2026-11-02")
    assert same["start_date"] == same["due_date"] == "2026-11-02"
    r = await client.post(
        f"{API}/projects/{project['id']}/tasks",
        json={"title": "a", "start_date": "2026-11-03", "due_date": "2026-11-02"},
        headers=h,
    )
    assert (r.status_code, r.json()["code"]) == (422, "VALIDATION")
    assert r.json()["detail"] == "시작일이 마감일보다 늦습니다."

    # 고치기: 저장된 마감(11-02)보다 늦은 시작만 보내도, 저장된 시작보다 이른 마감만 보내도 422
    for bad in ({"start_date": "2026-11-03"}, {"due_date": "2026-11-01"}):
        r = await client.patch(f"{API}/project-tasks/{same['id']}", json=bad, headers=h)
        assert r.status_code == 422, (bad, r.text)
    # 둘을 같이 옮기면 되고, 시작일은 null 로 비울 수 있다
    r = await client.patch(
        f"{API}/project-tasks/{same['id']}",
        json={"start_date": "2026-11-10", "due_date": "2026-11-12"},
        headers=h,
    )
    assert r.status_code == 200 and r.json()["start_date"] == "2026-11-10"
    r = await client.patch(
        f"{API}/project-tasks/{same['id']}", json={"start_date": None}, headers=h
    )
    assert r.status_code == 200 and r.json()["start_date"] is None
    # 시작일만 있는 업무에서 마감을 비워도 된다
    r = await client.patch(
        f"{API}/project-tasks/{same['id']}",
        json={"start_date": "2026-11-20", "due_date": None},
        headers=h,
    )
    assert r.status_code == 200 and r.json()["due_date"] is None


async def test_project_access(
    client: AsyncClient, make_client: Callable[[], AsyncClient], users: Users, app_db: AsyncSession
) -> None:
    """열람 범위(README 85) — 등급·지정한 사람·지정한 팀·만든 사람만 본다. 못 보면 목록에서 빠지고 전부 404 + 감사.
    범위는 만든 사람·임원만 바꾼다(403 + 감사, 같이 보낸 이름도 안 바뀐다)."""
    sales = Team(name="영업팀")
    app_db.add(sales)
    await app_db.flush()
    minji = User(
        name="이민지",
        email="minji@zenith.co.kr",
        pw_hash=PW_HASH,
        role="member",
        team_id=sales.id,
        active=True,
    )
    loner = User(name="한솔", email="sol@zenith.co.kr", pw_hash=PW_HASH, role="member", active=True)
    app_db.add_all([minji, loner])
    await app_db.flush()

    h = await _as(client, "sujin@zenith.co.kr")  # 만든 사람은 평사원
    open_ = await _project(client, h, "전원 공개")
    assert (open_["min_role"], open_["allowed_users"], open_["allowed_teams"]) == ("member", [], [])
    secret = await _project(client, h, "영업 전략", min_role="exec", allowed_teams=[str(sales.id)])
    assert secret["min_role"] == "exec" and secret["allowed_teams"] == [str(sales.id)]
    task = await _task(client, h, secret["id"])
    url = f"{API}/projects/{secret['id']}"

    async def names(c: AsyncClient, hh: dict) -> set[str]:
        return {p["name"] for p in (await c.get(f"{API}/projects", headers=hh)).json()["items"]}

    assert await names(client, h) == {"전원 공개", "영업 전략"}  # 만든 사람은 등급이 모자라도 본다

    async with make_client() as lead, make_client() as other, make_client() as boss:
        h_lead = await _as(lead, "donghyun@zenith.co.kr")  # 팀장, 개발팀 — 못 본다
        h_minji = await _as(other, "minji@zenith.co.kr")  # 평사원, 영업팀 — 팀 지정으로 본다
        h_boss = await _as(boss, "jaeho@zenith.co.kr")  # 임원 — 전부 본다

        assert await names(lead, h_lead) == {"전원 공개"}
        for method, path, body in (
            ("get", url, None),
            ("patch", url, {"name": "뚫림"}),
            ("patch", url, {"min_role": "member"}),
            ("delete", url, None),
            ("get", f"{url}/tasks", None),
            ("post", f"{url}/tasks", {"title": "끼워 넣기"}),
            ("patch", f"{API}/project-tasks/{task['id']}", {"title": "뚫림"}),
            ("delete", f"{API}/project-tasks/{task['id']}", None),
        ):
            r = await lead.request(method, path, json=body, headers=h_lead)
            assert (r.status_code, r.json()["code"]) == (404, "NOT_FOUND"), (method, path)
        denied = (
            (await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "acl.denied")))
            .scalars()
            .all()
        )
        assert len(denied) == 8
        assert {(d.actor_id, str(d.target_id), d.detail["reason"]) for d in denied} == {
            (users.lead.id, secret["id"], "view")
        }
        # 없는 것은 같은 404 지만 감사에 남지 않는다
        nowhere = "00000000-0000-0000-0000-000000000000"
        for path in (f"{API}/projects/{nowhere}", f"{API}/projects/{nowhere}/tasks"):
            assert (await lead.get(path, headers=h_lead)).status_code == 404
        r = await lead.delete(f"{API}/project-tasks/{nowhere}", headers=h_lead)
        assert r.status_code == 404
        count = await app_db.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.kind == "acl.denied")
        )
        assert count == 8

        # 팀 지정 — 보고, 업무를 만들고, 이름을 고친다. 범위는 못 바꾼다(같이 보낸 이름도 그대로)
        assert await names(other, h_minji) == {"전원 공개", "영업 전략"}
        r = await other.get(url, headers=h_minji)
        assert r.status_code == 200 and r.json()["can_delete"] is False
        assert (
            await other.post(f"{url}/tasks", json={"title": "견적"}, headers=h_minji)
        ).status_code == 201
        r = await other.patch(url, json={"description": "3분기"}, headers=h_minji)
        assert r.status_code == 200 and r.json()["description"] == "3분기"
        r = await other.patch(url, json={"name": "내 것", "min_role": "member"}, headers=h_minji)
        assert (r.status_code, r.json()["code"]) == (403, "FORBIDDEN")
        r = await other.patch(url, json={"allowed_users": []}, headers=h_minji)
        assert r.status_code == 403
        r = await client.get(url, headers=h)
        assert (r.json()["name"], r.json()["min_role"]) == ("영업 전략", "exec")
        access_denied = (
            (
                await app_db.execute(
                    select(AuditEvent).where(
                        AuditEvent.kind == "acl.denied", AuditEvent.actor_id == minji.id
                    )
                )
            )
            .scalars()
            .all()
        )
        assert [d.detail["reason"] for d in access_denied] == ["access", "access"]

        # 임원은 만든 사람이 아니어도 보고, 범위를 바꾼다
        assert await names(boss, h_boss) == {"전원 공개", "영업 전략"}
        r = await boss.patch(
            url, json={"allowed_users": [str(users.lead.id)], "allowed_teams": []}, headers=h_boss
        )
        assert r.status_code == 200
        assert r.json()["allowed_users"] == [str(users.lead.id)] and r.json()["allowed_teams"] == []
        # 사람 지정으로 팀장이 보고, 팀 지정이 빠진 영업팀은 못 본다
        assert await names(lead, h_lead) == {"전원 공개", "영업 전략"}
        assert await names(other, h_minji) == {"전원 공개"}
        assert (await other.get(f"{url}/tasks", headers=h_minji)).status_code == 404

        # 등급 — 팀장 이상으로 낮추면 지정 없이도 팀장이 본다. 평사원은 여전히 못 본다
        r = await client.patch(
            url, json={"min_role": "lead", "allowed_users": []}, headers=h
        )  # 만든 사람
        assert r.status_code == 200 and r.json()["min_role"] == "lead"
        assert await names(lead, h_lead) == {"전원 공개", "영업 전략"}
        assert await names(other, h_minji) == {"전원 공개"}

    logged = (
        (await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "projects.access")))
        .scalars()
        .all()
    )
    # 누구에게 열었는지 id 로 남는다. 범위를 걸어 만든 것도 남고, 기본값으로 만든 「전원 공개」 는 안 남는다
    assert [(e.actor_id, e.detail) for e in logged] == [
        (
            users.member.id,
            {"min_role": "exec", "allowed_users": [], "allowed_teams": [str(sales.id)]},
        ),
        (
            users.exec.id,
            {"min_role": "exec", "allowed_users": [str(users.lead.id)], "allowed_teams": []},
        ),
        (users.member.id, {"min_role": "lead", "allowed_users": []}),
    ]

    # 팀이 없는 사람은 팀 지정으로 못 본다(팀 지정이 비어 있지 않아도)
    await client.patch(url, json={"min_role": "exec", "allowed_teams": [str(sales.id)]}, headers=h)
    async with make_client() as alone:
        h_alone = await _as(alone, "sol@zenith.co.kr")
        assert await names(alone, h_alone) == {"전원 공개"}

    # 검증 — 없는 사람·팀, null, 모르는 등급, 너무 긴 목록
    for bad in (
        {"allowed_users": [nowhere]},
        {"allowed_teams": [nowhere]},
        {"allowed_users": None},
        {"min_role": None},
        {"min_role": "boss"},
        {"allowed_users": [nowhere] * 201},
    ):
        r = await client.patch(url, json=bad, headers=h)
        assert (r.status_code, r.json()["code"]) == (422, "VALIDATION"), bad
        r = await client.post(f"{API}/projects", json={"name": "x", **bad}, headers=h)
        assert r.status_code == 422, bad
    r = await client.get(url, headers=h)
    assert (r.json()["min_role"], r.json()["allowed_teams"]) == ("exec", [str(sales.id)])

    # 사람은 맞고 팀이 틀린 요청 — 422 면 같이 보낸 이름·등급·사람 지정도 하나도 안 바뀐다. 만들기도 프로젝트가 안 생긴다
    half = {"min_role": "lead", "allowed_users": [str(users.lead.id)], "allowed_teams": [nowhere]}
    r = await client.patch(url, json={"name": "반쯤", **half}, headers=h)
    assert r.status_code == 422
    r = await client.post(f"{API}/projects", json={"name": "반쯤", **half}, headers=h)
    assert r.status_code == 422
    r = await client.get(url, headers=h)
    assert (r.json()["name"], r.json()["min_role"], r.json()["allowed_users"]) == (
        "영업 전략",
        "exec",
        [],
    )
    assert "반쯤" not in await names(client, h)
    # 겹쳐 적은 사람은 한 번만 들어간다
    r = await client.patch(url, json={"allowed_users": [str(users.lead.id)] * 3}, headers=h)
    assert r.status_code == 200 and r.json()["allowed_users"] == [str(users.lead.id)]
