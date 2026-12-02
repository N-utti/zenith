"""04-API §3 문서 트리·문서 — FR-DOC-03~05 · TC-DOC-05·06·07 · TC-AUTH-04. 전부 실 Postgres."""

import base64
import re
import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import event, func, select, update
from sqlalchemy.engine import Engine

from app import audit
from app.models import (
    AiDocUse,
    AuditEvent,
    Channel,
    DocChunk,
    DocComment,
    Document,
    DocVersion,
    Folder,
    Message,
    Notification,
    StoredFile,
    User,
    Workspace,
)
from app.routers.docs import purge_trash

from .conftest import Users, csrf, login

SNAP = base64.b64encode(b"\x00\x01yjs-snapshot").decode()


async def _root(app_db) -> Folder:
    ws = Workspace(name="제니스")
    app_db.add(ws)
    await app_db.flush()
    root = Folder(ws_id=ws.id, parent_id=None, title="회사 위키")
    app_db.add(root)
    await app_db.flush()
    return root


async def _doc(client: AsyncClient, folder_id, title: str = "기획서") -> dict:
    r = await client.post(
        "/api/docs", json={"folder_id": str(folder_id), "title": title}, headers=csrf(client)
    )
    assert r.status_code == 201, r.text
    return r.json()


async def test_doc_ai_source_flag(client: AsyncClient, users: Users, app_db) -> None:
    """「AI 근거로 쓰기」 — 기본 true, 만들 때 false(AI 답변 저장), PATCH 로 토글, null 은 422 (README 43)."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    plain = await _doc(client, root.id)
    assert plain["ai_source"] is True
    r = await client.post(
        "/api/docs",
        json={"folder_id": str(root.id), "title": "AI 답변", "ai_source": False},
        headers=csrf(client),
    )
    assert r.status_code == 201 and r.json()["ai_source"] is False
    saved, made_at, made_by = r.json()["id"], r.json()["updated_at"], r.json()["updated_by"]
    await login(client, "donghyun@zenith.co.kr")
    r = await client.patch(f"/api/docs/{saved}", json={"ai_source": True}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["ai_source"] is True
    # 스위치만 바꾼 건 내용 변경이 아니다 — 「이어서 작업」 순서·마지막 편집자가 안 바뀐다. 대신 감사에 남는다
    assert r.json()["updated_at"] == made_at and r.json()["updated_by"] == made_by
    logged = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.ai_source"))
    ).scalar_one()
    assert logged.actor_id == users.lead.id and logged.detail == {"ai_source": True}
    assert str(logged.target_id) == saved
    r = await client.get(f"/api/docs/{saved}", headers=csrf(client))
    assert r.json()["ai_source"] is True
    r = await client.patch(f"/api/docs/{saved}", json={"ai_source": None}, headers=csrf(client))
    assert r.status_code == 422


async def test_docs_require_login(client: AsyncClient) -> None:
    assert (await client.get("/api/tree")).status_code == 401
    assert (await client.get("/api/trash")).status_code == 401


async def test_folders_and_tree(client: AsyncClient, users: Users, app_db) -> None:
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")

    r = await client.post(
        "/api/folders",
        json={"title": " 브랜드 ", "parent_id": str(root.id), "sort": 2},
        headers=csrf(client),
    )
    assert r.status_code == 201
    brand = r.json()
    assert (brand["title"], brand["parent_id"], brand["sort"]) == ("브랜드", str(root.id), 2)
    r = await client.post(
        "/api/folders", json={"title": "하위", "parent_id": brand["id"]}, headers=csrf(client)
    )
    sub = r.json()

    # 없는 부모는 500(외래키)이 아니라 422
    r = await client.post(
        "/api/folders",
        json={"title": "x", "parent_id": "00000000-0000-0000-0000-000000000000"},
        headers=csrf(client),
    )
    assert (r.status_code, r.json()["code"]) == (422, "VALIDATION")
    # 순환: 브랜드를 자기 하위로
    r = await client.patch(
        f"/api/folders/{brand['id']}", json={"parent_id": sub["id"]}, headers=csrf(client)
    )
    assert (r.status_code, r.json()["code"]) == (422, "VALIDATION")
    r = await client.patch(
        f"/api/folders/{brand['id']}", json={"parent_id": brand["id"]}, headers=csrf(client)
    )
    assert r.status_code == 422
    # 정상 이동·이름
    r = await client.patch(
        f"/api/folders/{sub['id']}",
        json={"parent_id": str(root.id), "title": "이동됨"},
        headers=csrf(client),
    )
    assert r.status_code == 200
    assert (r.json()["parent_id"], r.json()["title"]) == (str(root.id), "이동됨")
    assert (
        await client.patch(
            "/api/folders/00000000-0000-0000-0000-000000000000",
            json={"title": "x"},
            headers=csrf(client),
        )
    ).status_code == 404

    doc = await _doc(client, root.id, "회사 소개")
    await _doc(client, brand["id"], "브랜드 가이드")
    r = await client.get("/api/tree")
    assert r.status_code == 200
    tree = r.json()
    # 같은 부모 안에서는 sort 순 — 이동됨(0) 이 브랜드(2) 보다 앞
    assert [f["title"] for f in tree["folders"]] == ["회사 위키", "이동됨", "브랜드"]
    assert [d["title"] for d in tree["docs"]] == ["브랜드 가이드", "회사 소개"]  # 제목순
    assert tree["docs"][0]["updated_by"] == {"id": str(users.member.id), "name": "김수진"}
    assert set(doc) == {
        "id",
        "folder_id",
        "title",
        "updated_at",
        "updated_by",
        "deleted_at",
        "ai_source",
        "locked",
        "pinned_at",
        "sort",
    }


async def test_doc_create_read_update(client: AsyncClient, users: Users, app_db) -> None:
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    r = await client.post(
        "/api/docs", json={"folder_id": str(root.id), "title": " "}, headers=csrf(client)
    )
    assert r.status_code == 422
    r = await client.post(
        "/api/docs",
        json={"folder_id": "00000000-0000-0000-0000-000000000000", "title": "x"},
        headers=csrf(client),
    )
    assert (r.status_code, r.json()["code"]) == (422, "VALIDATION")

    doc = await _doc(client, root.id, " 기획서 ")
    assert doc["title"] == "기획서"
    r = await client.get(f"/api/docs/{doc['id']}")
    assert r.status_code == 200
    assert r.json()["ydoc"] is None  # /yjs 릴레이가 붙기 전
    assert r.json()["updated_by"]["name"] == "김수진"

    # 다른 사람이 제목을 고치면 updated_by 가 바뀌고 updated_at 이 앞으로 간다
    before = datetime.fromisoformat(doc["updated_at"])
    await login(client, "donghyun@zenith.co.kr")
    r = await client.patch(
        f"/api/docs/{doc['id']}", json={"title": "기획서 v2"}, headers=csrf(client)
    )
    assert r.status_code == 200
    assert r.json()["title"] == "기획서 v2"
    assert r.json()["updated_by"]["name"] == "박동현"
    assert datetime.fromisoformat(r.json()["updated_at"]) >= before
    assert (
        await client.patch(f"/api/docs/{doc['id']}", json={"title": ""}, headers=csrf(client))
    ).status_code == 422
    assert (await client.get("/api/docs/00000000-0000-0000-0000-000000000000")).status_code == 404


async def test_trash_untrash_and_hard_delete(client: AsyncClient, users: Users, app_db) -> None:
    """TC-DOC-05 휴지통 복구 · TC-AUTH-04 권한 밖 영구 삭제 403 + 감사."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)
    await client.post(
        f"/api/docs/{doc['id']}/comments", json={"body": "남는 댓글"}, headers=csrf(client)
    )

    r = await client.delete(f"/api/docs/{doc['id']}", headers=csrf(client))
    assert r.status_code == 204
    assert (await client.get("/api/tree")).json()["docs"] == []
    r = await client.get(f"/api/docs/{doc['id']}")  # 휴지통에 있어도 열린다
    assert r.status_code == 200 and r.json()["deleted_at"] is not None
    # 휴지통 문서는 고칠 수 없다
    assert (
        await client.patch(f"/api/docs/{doc['id']}", json={"title": "x"}, headers=csrf(client))
    ).status_code == 404

    r = await client.post(f"/api/docs/{doc['id']}/untrash", headers=csrf(client))
    assert r.status_code == 200 and r.json()["deleted_at"] is None
    assert [d["id"] for d in (await client.get("/api/tree")).json()["docs"]] == [doc["id"]]
    assert len((await client.get(f"/api/docs/{doc['id']}/comments")).json()["items"]) == 1

    # member 의 영구 삭제는 403 + acl.denied
    r = await client.delete(f"/api/docs/{doc['id']}", params={"hard": 1}, headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (403, "FORBIDDEN")
    # 등급 이름은 화면 표기대로 — 프론트가 서버 문구를 그대로 띄운다
    assert "임원" in r.json()["detail"]
    since = datetime.now(UTC) - timedelta(minutes=1)
    assert await audit.count_since(app_db, "acl.denied", since, min_role="exec") == 1
    assert (await client.get(f"/api/docs/{doc['id']}")).status_code == 200

    await login(client, "jaeho@zenith.co.kr")
    # 살아 있는 문서는 임원이라도 409 — 휴지통에 든 것만(#278)
    r = await client.delete(f"/api/docs/{doc['id']}", params={"hard": 1}, headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (409, "NOT_TRASHED")
    assert (await client.get(f"/api/docs/{doc['id']}")).status_code == 200
    assert (await client.delete(f"/api/docs/{doc['id']}", headers=csrf(client))).status_code == 204
    r = await client.delete(f"/api/docs/{doc['id']}", params={"hard": 1}, headers=csrf(client))
    assert r.status_code == 204
    assert (await client.get(f"/api/docs/{doc['id']}")).status_code == 404
    assert await audit.count_since(app_db, "docs.hard_deleted", since) == 1


async def test_trash_list(client: AsyncClient, users: Users, app_db) -> None:
    """휴지통 목록 — 지운 지 최근 순, 되돌리면 빠진다. 트리와 정확히 반대집합."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    keep = await _doc(client, root.id, "남는 문서")
    first = await _doc(client, root.id, "먼저 지운 문서")
    second = await _doc(client, root.id, "나중에 지운 문서")

    assert (await client.get("/api/trash")).json()["items"] == []  # 지운 게 없으면 빈 목록
    assert (
        await client.delete(f"/api/docs/{first['id']}", headers=csrf(client))
    ).status_code == 204
    await login(client, "donghyun@zenith.co.kr")  # 만든 사람과 지운 사람을 갈라 둔다
    assert (
        await client.delete(f"/api/docs/{second['id']}", headers=csrf(client))
    ).status_code == 204

    items = (await client.get("/api/trash")).json()["items"]
    assert [d["title"] for d in items] == ["나중에 지운 문서", "먼저 지운 문서"]  # 최근 삭제 순
    assert items[0]["deleted_at"] is not None
    assert items[0]["updated_by"]["name"] == "박동현"  # 만든 사람이 아니라 지운 사람
    assert items[1]["updated_by"]["name"] == "김수진"
    assert [d["id"] for d in (await client.get("/api/tree")).json()["docs"]] == [keep["id"]]

    assert len((await client.get("/api/trash", params={"limit": 1})).json()["items"]) == 1
    for bad in (0, 501):
        assert (await client.get("/api/trash", params={"limit": bad})).status_code == 422

    await client.post(f"/api/docs/{second['id']}/untrash", headers=csrf(client))
    assert [d["id"] for d in (await client.get("/api/trash")).json()["items"]] == [first["id"]]


async def test_missing_doc_paths_are_404(client: AsyncClient, users: Users, app_db) -> None:
    await login(client, "sujin@zenith.co.kr")
    ghost = "/api/docs/00000000-0000-0000-0000-000000000000"
    assert (await client.get(f"{ghost}/versions")).status_code == 404
    assert (await client.get(f"{ghost}/comments")).status_code == 404
    r = await client.post(f"{ghost}/versions", json={"snapshot": SNAP}, headers=csrf(client))
    assert r.status_code == 404
    assert (await client.post(f"{ghost}/untrash", headers=csrf(client))).status_code == 404
    assert (await client.delete(ghost, headers=csrf(client))).status_code == 404


async def test_hard_delete_cascades(client: AsyncClient, users: Users, app_db) -> None:
    """버전·댓글·색인은 지워지고, 채팅의 문서 카드는 본문을 남긴 채 참조만 풀린다."""
    root = await _root(app_db)
    await login(client, "jaeho@zenith.co.kr")
    doc = await _doc(client, root.id)
    await client.post(
        f"/api/docs/{doc['id']}/versions", json={"snapshot": SNAP}, headers=csrf(client)
    )
    await client.post(f"/api/docs/{doc['id']}/comments", json={"body": "c"}, headers=csrf(client))
    ch = Channel(ws_id=root.ws_id, name="일반")
    app_db.add(ch)
    await app_db.flush()
    msg = Message(channel_id=ch.id, author_id=users.exec.id, body="문서 카드", doc_ref=doc["id"])
    f = StoredFile(
        name="a.pdf",
        size=1,
        content_type="application/octet-stream",
        uploader_id=users.exec.id,
        doc_id=doc["id"],
    )
    app_db.add_all(
        [
            msg,
            f,
            DocChunk(doc_id=doc["id"], chunk_no=0, chunk_text="t", acl_role="member"),
            AiDocUse(doc_id=doc["id"], user_id=users.exec.id, kind="summarize", result="요약"),
        ]
    )
    await app_db.flush()

    assert (await client.delete(f"/api/docs/{doc['id']}", headers=csrf(client))).status_code == 204
    r = await client.delete(f"/api/docs/{doc['id']}", params={"hard": 1}, headers=csrf(client))
    assert r.status_code == 204
    for model in (DocVersion, DocComment, DocChunk, AiDocUse):
        rows = (await app_db.execute(select(model).where(model.doc_id == doc["id"]))).all()
        assert rows == [], model.__tablename__
    await app_db.refresh(msg)
    assert (msg.doc_ref, msg.body) == (None, "문서 카드")
    await app_db.refresh(f)
    assert (f.doc_id, f.name) == (None, "a.pdf")  # 파일 기록부는 출처만 풀린다(FK 에 막히지 않는다)


async def test_empty_patch_is_a_noop(client: AsyncClient, users: Users, app_db) -> None:
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)
    await login(client, "donghyun@zenith.co.kr")
    r = await client.patch(f"/api/docs/{doc['id']}", json={}, headers=csrf(client))
    assert r.status_code == 200
    assert (r.json()["updated_at"], r.json()["updated_by"]["name"]) == (doc["updated_at"], "김수진")


async def test_review_followups(client: AsyncClient, users: Users, app_db) -> None:
    """리뷰 후속 — 휴지통 문서에 쓰기 404 · null 은 422 · 길이 상한 422 · 동명이인 멘션."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)

    # PATCH 의 null 은 DB 409 가 아니라 422 (parent_id 의 null 은 루트 이동이라 허용)
    r = await client.patch(f"/api/docs/{doc['id']}", json={"title": None}, headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (422, "VALIDATION")
    r = await client.post(
        "/api/folders", json={"title": "f", "parent_id": str(root.id)}, headers=csrf(client)
    )
    folder = r.json()
    for body in ({"title": None}, {"sort": None}):
        r = await client.patch(f"/api/folders/{folder['id']}", json=body, headers=csrf(client))
        assert r.status_code == 422, body
    r = await client.patch(
        f"/api/folders/{folder['id']}", json={"parent_id": None}, headers=csrf(client)
    )
    assert r.status_code == 200 and r.json()["parent_id"] is None

    # 길이 상한
    assert (
        await client.post(
            "/api/docs", json={"folder_id": str(root.id), "title": "x" * 201}, headers=csrf(client)
        )
    ).status_code == 422
    url = f"/api/docs/{doc['id']}/comments"
    r = await client.post(url, json={"body": "y" * 10_001, "block_id": "b"}, headers=csrf(client))
    assert r.status_code == 422
    r = await client.post(url, json={"body": "ok", "block_id": "b" * 101}, headers=csrf(client))
    assert r.status_code == 422

    # 휴지통 문서에는 댓글·버전을 남길 수 없다. 누가 넣었는지는 updated_by 에 남는다
    await login(client, "donghyun@zenith.co.kr")
    assert (await client.delete(f"/api/docs/{doc['id']}", headers=csrf(client))).status_code == 204
    assert (await client.get(f"/api/docs/{doc['id']}")).json()["updated_by"]["name"] == "박동현"
    assert (await client.post(url, json={"body": "x"}, headers=csrf(client))).status_code == 404
    r = await client.post(
        f"/api/docs/{doc['id']}/versions", json={"snapshot": SNAP}, headers=csrf(client)
    )
    assert r.status_code == 404

    # 동명이인: 글쓴이와 같은 이름의 다른 사용자도 알림을 받는다
    await login(client, "sujin@zenith.co.kr")
    twin = User(name="김수진", email="twin@zenith.co.kr", pw_hash="", role="member", active=True)
    app_db.add(twin)
    await app_db.flush()
    other = await _doc(client, root.id, "둘째")
    r = await client.post(
        f"/api/docs/{other['id']}/comments", json={"body": "@김수진 보세요"}, headers=csrf(client)
    )
    assert r.status_code == 201
    notes = list((await app_db.execute(select(Notification))).scalars())
    assert [n.user_id for n in notes] == [twin.id]


async def test_versions_coalesce_label_and_restore(
    client: AsyncClient, users: Users, app_db
) -> None:
    """TC-DOC-07. 같은 사람의 무명 스냅샷은 3분 안에 하나로 접히고, 라벨이 붙으면 접히지 않는다."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)
    url = f"/api/docs/{doc['id']}/versions"

    r = await client.post(url, json={"snapshot": "not base64!!"}, headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (422, "VALIDATION")

    r = await client.post(url, json={"snapshot": SNAP}, headers=csrf(client))
    assert r.status_code == 201
    v1 = r.json()
    assert set(v1) == {"id", "created_at", "author", "label", "snapshot"}
    assert (v1["author"]["name"], v1["label"], v1["snapshot"]) == ("김수진", None, SNAP)

    snap2 = base64.b64encode(b"second").decode()
    r = await client.post(url, json={"snapshot": snap2}, headers=csrf(client))
    assert r.status_code == 201
    assert r.json()["id"] == v1["id"]  # 접혔다
    assert r.json()["snapshot"] == snap2

    r = await client.post(
        url, json={"snapshot": SNAP, "label": "되돌리기 전"}, headers=csrf(client)
    )
    labeled = r.json()
    assert labeled["id"] != v1["id"] and labeled["label"] == "되돌리기 전"
    # 라벨 뒤의 무명 스냅샷은 라벨 버전에 접히지 않는다
    r = await client.post(url, json={"snapshot": snap2}, headers=csrf(client))
    v3 = r.json()
    assert v3["id"] not in (v1["id"], labeled["id"])

    # 다른 사람의 스냅샷은 접히지 않는다
    await login(client, "donghyun@zenith.co.kr")
    r = await client.post(url, json={"snapshot": SNAP}, headers=csrf(client))
    v4 = r.json()
    assert v4["id"] != v3["id"] and v4["author"]["name"] == "박동현"

    # 3분이 지난 무명 스냅샷도 접히지 않는다
    row = await app_db.get(DocVersion, v4["id"])
    row.created_at = datetime.now(UTC) - timedelta(minutes=4)
    await app_db.flush()
    r = await client.post(url, json={"snapshot": snap2}, headers=csrf(client))
    v5 = r.json()
    assert v5["id"] != v4["id"]

    r = await client.get(url)
    assert set(r.json()["items"][0]) == {
        "id",
        "created_at",
        "author",
        "label",
    }  # 스냅샷은 목록에 없다
    ids = [v["id"] for v in r.json()["items"]]
    # 최신순. v4 는 위에서 4분 전으로 되돌렸으니 맨 뒤, v1 은 접힐 때 시각이 갱신돼 라벨 버전보다 앞이다
    assert ids == [v5["id"], v3["id"], labeled["id"], v1["id"], v4["id"]]

    r = await client.post(
        f"/api/docs/{doc['id']}/restore", json={"version_id": labeled["id"]}, headers=csrf(client)
    )
    assert r.status_code == 200
    assert (r.json()["id"], r.json()["snapshot"]) == (labeled["id"], SNAP)
    other = await _doc(client, root.id, "다른 문서")
    r = await client.post(
        f"/api/docs/{other['id']}/restore", json={"version_id": labeled["id"]}, headers=csrf(client)
    )
    assert r.status_code == 404  # 남의 문서 버전은 복구할 수 없다
    r = await client.post(
        f"/api/docs/{doc['id']}/restore",
        json={"version_id": "00000000-0000-0000-0000-000000000000"},
        headers=csrf(client),
    )
    assert r.status_code == 404
    assert len(await select_versions(app_db, doc["id"])) == 5


async def select_versions(app_db, doc_id: str) -> list[DocVersion]:
    return list(
        (await app_db.execute(select(DocVersion).where(DocVersion.doc_id == doc_id))).scalars()
    )


async def test_comments_and_mentions(client: AsyncClient, users: Users, app_db) -> None:
    """TC-DOC-06: @이름 멘션 → 대상자 notifications 행. 자기 멘션은 알림 없음."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)
    url = f"/api/docs/{doc['id']}/comments"

    assert (await client.post(url, json={"body": "  "}, headers=csrf(client))).status_code == 422
    r = await client.post(
        url,
        json={"block_id": "b-1", "body": "@박동현 @김수진 @없는사람 확인 부탁해요."},
        headers=csrf(client),
    )
    assert r.status_code == 201
    c = r.json()
    assert set(c) == {"id", "block_id", "author", "body", "created_at", "edited_at"}
    assert (c["block_id"], c["author"]["name"]) == ("b-1", "김수진")
    await client.post(url, json={"body": "두 번째"}, headers=csrf(client))

    r = await client.get(url)
    assert [x["body"] for x in r.json()["items"]][1] == "두 번째"  # 오래된 순

    notes = list((await app_db.execute(select(Notification))).scalars())
    assert [(n.user_id, n.kind) for n in notes] == [(users.lead.id, "mention")]
    assert notes[0].payload["doc_id"] == doc["id"]
    assert notes[0].payload["comment_id"] == c["id"]
    assert notes[0].payload["from"]["name"] == "김수진"
    assert notes[0].read_at is None

    assert (
        await client.post(
            "/api/docs/00000000-0000-0000-0000-000000000000/comments",
            json={"body": "x"},
            headers=csrf(client),
        )
    ).status_code == 404


async def test_delete_folder_only_when_empty(client: AsyncClient, users: Users, app_db) -> None:
    """이슈 #271: 하위 폴더·살아 있는 문서·휴지통 문서가 하나라도 있으면 409 FOLDER_NOT_EMPTY. 비면 204 + 감사."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    h = csrf(client)
    r = await client.post(
        "/api/folders", json={"title": "부모", "parent_id": str(root.id)}, headers=h
    )
    parent = r.json()
    r = await client.post(
        "/api/folders", json={"title": "자식", "parent_id": parent["id"]}, headers=h
    )
    child = r.json()
    doc = await _doc(client, child["id"])

    r = await client.delete(f"/api/folders/{parent['id']}", headers=h)
    assert (r.status_code, r.json()["code"]) == (409, "FOLDER_NOT_EMPTY")
    assert "하위 폴더" in r.json()["detail"]
    r = await client.delete(f"/api/folders/{child['id']}", headers=h)
    assert (r.status_code, r.json()["code"]) == (409, "FOLDER_NOT_EMPTY")
    assert "문서가 있어" in r.json()["detail"]
    assert (await client.delete(f"/api/docs/{doc['id']}", headers=h)).status_code == 204  # 휴지통
    # 살아 있는 문서와 휴지통 문서가 같이 있으면 살아 있는 쪽 문구가 먼저
    live = await _doc(client, child["id"], "살아 있는 것")
    r = await client.delete(f"/api/folders/{child['id']}", headers=h)
    assert r.status_code == 409 and "문서가 있어" in r.json()["detail"]
    await client.delete(f"/api/docs/{live['id']}", headers=h)
    r = await client.delete(f"/api/folders/{child['id']}", headers=h)
    assert r.status_code == 409 and "휴지통" in r.json()["detail"]
    assert (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.folder_deleted"))
    ).first() is None  # 거부에는 감사가 없다
    await login(client, "jaeho@zenith.co.kr")
    for d in (doc, live):
        assert (
            await client.delete(f"/api/docs/{d['id']}", params={"hard": 1}, headers=csrf(client))
        ).status_code == 204
    await login(client, "sujin@zenith.co.kr")
    h = csrf(client)
    r = await client.delete(f"/api/folders/{child['id']}", headers=h)
    assert (r.status_code, r.content) == (204, b"")
    assert (await client.delete(f"/api/folders/{parent['id']}", headers=h)).status_code == 204
    assert [f["id"] for f in (await client.get("/api/tree")).json()["folders"]] == [str(root.id)]
    assert (await client.delete(f"/api/folders/{parent['id']}", headers=h)).status_code == 404
    gone = (
        (await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.folder_deleted")))
        .scalars()
        .all()
    )
    assert sorted(e.detail["title"] for e in gone) == ["부모", "자식"]
    assert {e.detail["parent_id"] for e in gone} == {str(root.id), parent["id"]}
    assert all(e.actor_id == users.member.id for e in gone)
    # 루트도 비어 있으면 지워진다
    assert (await client.delete(f"/api/folders/{root.id}", headers=h)).status_code == 204
    assert (await client.get("/api/tree")).json()["folders"] == []


async def test_delete_comment_author_only(client: AsyncClient, users: Users, app_db) -> None:
    """이슈 #253: 쓴 사람만 지운다(남의 것 403 + acl.denied). 멘션 알림도 같이 사라지고, 휴지통 문서는 404."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)
    url = f"/api/docs/{doc['id']}/comments"
    mine = (await client.post(url, json={"body": "@박동현 내 댓글"}, headers=csrf(client))).json()
    keep = (await client.post(url, json={"body": "@박동현 남는 댓글"}, headers=csrf(client))).json()
    assert len(list((await app_db.execute(select(Notification))).scalars())) == 2

    await login(client, "donghyun@zenith.co.kr")
    r = await client.delete(f"{url}/{mine['id']}", headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (403, "FORBIDDEN")
    denied = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "acl.denied"))
    ).scalar_one()
    assert (denied.actor_id, denied.detail["comment_id"]) == (users.lead.id, mine["id"])

    assert len((await client.get(url)).json()["items"]) == 2  # 거부됐으니 그대로

    await login(client, "sujin@zenith.co.kr")
    r = await client.delete(f"{url}/{mine['id']}", headers=csrf(client))
    assert (r.status_code, r.content) == (204, b"")
    assert [c["id"] for c in (await client.get(url)).json()["items"]] == [keep["id"]]
    left = list((await app_db.execute(select(Notification))).scalars())  # 그 댓글의 알림만 사라진다
    assert [n.payload["comment_id"] for n in left] == [keep["id"]]
    done = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.comment_deleted"))
    ).scalar_one()
    assert (done.actor_id, done.detail["preview"]) == (users.member.id, "@박동현 내 댓글")
    # 두 번째는 404 — 처음 보는 id·다른 문서 id 아래의 댓글 id 도 404
    assert (await client.delete(f"{url}/{mine['id']}", headers=csrf(client))).status_code == 404
    assert (await client.delete(f"{url}/{uuid.uuid4()}", headers=csrf(client))).status_code == 404
    other = await _doc(client, root.id, "다른 문서")
    r = await client.delete(f"/api/docs/{other['id']}/comments/{keep['id']}", headers=csrf(client))
    assert r.status_code == 404
    await client.delete(f"/api/docs/{doc['id']}", headers=csrf(client))  # 휴지통
    assert (await client.delete(f"{url}/{keep['id']}", headers=csrf(client))).status_code == 404


async def test_edit_comment_author_only(client: AsyncClient, users: Users, app_db) -> None:
    """이슈 #274: 쓴 사람만 고친다(남의 것 403 + acl.denied). 그대로면 edited_at 없음, 고치면 edited_at·알림 미리보기·감사."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id)
    url = f"/api/docs/{doc['id']}/comments"
    mine = (await client.post(url, json={"body": "@박동현 처음"}, headers=csrf(client))).json()
    assert mine["edited_at"] is None

    await login(client, "donghyun@zenith.co.kr")
    r = await client.patch(f"{url}/{mine['id']}", json={"body": "남이"}, headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (403, "FORBIDDEN")
    denied = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "acl.denied"))
    ).scalar_one()
    assert (denied.detail["comment_id"], denied.detail["method"]) == (mine["id"], "PATCH")
    assert (await client.get(url)).json()["items"][0]["body"] == "@박동현 처음"  # 거부됐으니 그대로

    await login(client, "sujin@zenith.co.kr")
    h = csrf(client)
    other = await _doc(client, root.id, "다른 문서")
    r = await client.patch(
        f"/api/docs/{other['id']}/comments/{mine['id']}", json={"body": "x"}, headers=h
    )
    assert r.status_code == 404  # 다른 문서 아래의 댓글 id
    r = await client.patch(f"{url}/{mine['id']}", json={"body": " @박동현 처음 "}, headers=h)
    assert r.status_code == 200 and r.json()["edited_at"] is None  # 그대로면 고친 것이 아니다
    assert (
        await client.patch(f"{url}/{mine['id']}", json={"body": "  "}, headers=h)
    ).status_code == 422
    r = await client.patch(f"{url}/{mine['id']}", json={"body": "x", "block_id": "b"}, headers=h)
    assert r.status_code == 422  # block_id 는 못 바꾼다
    r = await client.patch(f"{url}/{mine['id']}", json={"body": " 고침 @최재호 "}, headers=h)
    assert r.status_code == 200, r.text
    assert (r.json()["body"], r.json()["block_id"]) == ("고침 @최재호", None)
    assert r.json()["edited_at"] is not None and r.json()["created_at"] == mine["created_at"]
    listed = (await client.get(url)).json()["items"]
    assert (listed[0]["body"], listed[0]["edited_at"]) == ("고침 @최재호", r.json()["edited_at"])
    notes = list((await app_db.execute(select(Notification))).scalars())
    assert [(n.user_id, n.payload["preview"]) for n in notes] == [(users.lead.id, "고침 @최재호")]
    # || 합치기라 나머지 키는 그대로
    assert (notes[0].payload["comment_id"], notes[0].payload["doc_id"]) == (mine["id"], doc["id"])
    assert notes[0].payload["from"]["name"] == "김수진"
    edited = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.comment_edited"))
    ).scalar_one()
    assert (edited.actor_id, edited.detail["before"]) == (users.member.id, "@박동현 처음")
    assert (
        await client.patch(f"{url}/{uuid.uuid4()}", json={"body": "x"}, headers=h)
    ).status_code == 404
    await client.delete(f"/api/docs/{doc['id']}", headers=h)  # 휴지통
    assert (
        await client.patch(f"{url}/{mine['id']}", json={"body": "x"}, headers=h)
    ).status_code == 404


async def test_purge_trash_after_30_days(client: AsyncClient, users: Users, app_db) -> None:
    """04 §3 DELETE — 휴지통 30일. 기한 지난 문서만 캐스케이드로 지우고 감사 `docs.purged` 를 남긴다."""
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    old = await _doc(client, root.id, "오래된 것")
    fresh = await _doc(client, root.id, "며칠 된 것")
    live = await _doc(client, root.id, "살아 있는 것")
    await client.post(f"/api/docs/{old['id']}/comments", json={"body": "c"}, headers=csrf(client))
    for d in (old, fresh):
        assert (
            await client.delete(f"/api/docs/{d['id']}", headers=csrf(client))
        ).status_code == 204
    now = datetime.now(UTC)
    old_row = await app_db.get(Document, uuid.UUID(old["id"]))
    old_row.deleted_at = now - timedelta(days=31)
    (await app_db.get(Document, uuid.UUID(fresh["id"]))).deleted_at = now - timedelta(days=29)
    await app_db.flush()

    assert await purge_trash(app_db, now=now) == 1
    assert (await client.get(f"/api/docs/{old['id']}")).status_code == 404
    rows = (await app_db.execute(select(DocComment).where(DocComment.doc_id == old["id"]))).all()
    assert rows == []
    assert (await client.get(f"/api/docs/{fresh['id']}")).status_code == 200
    assert (await client.get(f"/api/docs/{live['id']}")).status_code == 200
    ev = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.purged"))
    ).scalar_one()
    assert (ev.actor_id, str(ev.target_id)) == (None, old["id"])
    assert await purge_trash(app_db, now=now) == 0  # 두 번 돌려도 더 지울 게 없다
    trash = (await client.get("/api/trash")).json()["items"]  # 지워진 것은 목록에서도 사라진다
    assert [d["id"] for d in trash] == [fresh["id"]]


async def test_lists_do_not_load_doc_bodies(client: AsyncClient, users: Users, app_db) -> None:
    """목록 경로(트리·휴지통·홈·검색·버전 목록)는 본문 원본·평문·스냅샷을 DB 에서 읽지 않는다.

    문서 수·버전 수에 비례해 커지는 칸이다(models.DOC_LIST_OPTS). 목록을 읽은 뒤에도 상세는 본문을 준다.
    """
    root = await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    doc = await _doc(client, root.id, "로드맵 문서")
    trashed = await _doc(client, root.id, "지울 문서")
    await client.delete(f"/api/docs/{trashed['id']}", headers=csrf(client))
    await client.post(
        f"/api/docs/{doc['id']}/versions", json={"snapshot": SNAP}, headers=csrf(client)
    )

    selected: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany) -> None:
        if statement.lstrip().upper().startswith("SELECT"):
            selected.append(
                statement.split("FROM")[0]
            )  # 뽑는 칸만. WHERE 의 tsv·text_cache 식은 괜찮다

    event.listen(Engine, "before_cursor_execute", record)
    try:
        for path in (
            "/api/tree",
            "/api/trash",
            "/api/me/home",
            "/api/search?q=로드맵",
            f"/api/docs/{doc['id']}/versions",
        ):
            r = await client.get(path)
            assert r.status_code == 200, path
            if "search" in path:  # 토큰이 안 잡히면 문서 SELECT 가 아예 안 나가 검사가 비어 버린다
                assert [h["type"] for h in r.json()] == ["doc"]
    finally:
        event.remove(Engine, "before_cursor_execute", record)

    # 뽑는 칸으로 나온 것만 잡는다(SELECT 바로 뒤거나 콤마 뒤). 검색의 ts_rank(coalesce(documents.tsv, …))·
    # ts_headline(… text_cache …) 은 DB 안에서 계산되고 행으로 오지 않는다.
    heavy = re.compile(
        r"(?:SELECT|,)\s+documents\.(?:ydoc_snapshot|text_cache|tsv)\b|doc_versions\.snapshot"
    )
    offenders = [cols for cols in selected if heavy.search(cols)]
    assert not offenders, " | ".join(offenders)

    detail = (await client.get(f"/api/docs/{doc['id']}")).json()  # 같은 세션에서도 상세는 멀쩡하다
    assert "ydoc" in detail
    # 목록이 스냅샷 없이 읽어 둔 버전을 접어 저장해도 응답은 새 스냅샷을 싣는다(리뷰 M2)
    r = await client.post(
        f"/api/docs/{doc['id']}/versions", json={"snapshot": SNAP}, headers=csrf(client)
    )
    assert (r.status_code, r.json()["snapshot"]) == (201, SNAP)


async def test_workspace_pin(client: AsyncClient, users: Users, app_db) -> None:
    """상단 고정(README 81) — 임원만 걸고 푼다(403 + 감사). 트리에 고정 시각이 실리고, 내용 변경이 아니라
    「이어서 작업」 순서·마지막 편집자는 그대로다. 잠긴 문서도 고정된다."""
    root = await _root(app_db)
    await login(client, "donghyun@zenith.co.kr")
    doc = await _doc(client, root.id, "취업규칙")
    doc_url, folder_url = f"/api/docs/{doc['id']}", f"/api/folders/{root.id}"
    assert doc["pinned_at"] is None

    for url in (doc_url, folder_url):
        r = await client.patch(url, json={"pinned": True}, headers=csrf(client))
        assert r.status_code == 403 and r.json()["code"] == "FORBIDDEN", url
    denied = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "acl.denied"))
    ).scalars()
    assert {str(d.target_id) for d in denied} == {doc["id"], str(root.id)}

    # 수정 시각을 과거로 심어 둔다 — 테스트는 한 트랜잭션이라 now() 가 고정이어서, 그대로 두면 시각이 올라가도 못 본다
    long_ago = datetime(2026, 1, 1, tzinfo=UTC)
    await app_db.execute(
        update(Document).where(Document.id == uuid.UUID(doc["id"])).values(updated_at=long_ago)
    )
    await app_db.flush()
    await login(client, "jaeho@zenith.co.kr")
    r = await client.patch(doc_url, json={"pinned": True}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["pinned_at"] is not None
    at = r.json()["pinned_at"]
    assert (
        datetime.fromisoformat(r.json()["updated_at"]) == long_ago
    )  # 고정은 수정 시각을 안 올린다
    # 스위치(잠금·AI 근거)도 같다. 제목을 바꾸면 올라간다
    for body in ({"ai_source": False}, {"ai_source": True, "pinned": True}):
        r = await client.patch(doc_url, json=body, headers=csrf(client))
        assert datetime.fromisoformat(r.json()["updated_at"]) == long_ago, body
    r = await client.patch(doc_url, json={"title": "취업규칙"}, headers=csrf(client))
    assert datetime.fromisoformat(r.json()["updated_at"]) > long_ago
    await app_db.execute(
        update(Document)
        .where(Document.id == uuid.UUID(doc["id"]))
        .values(updated_at=long_ago, updated_by=users.lead.id)
    )
    await app_db.flush()
    # 또 고정해도 시각은 그대로(순서가 안 흔들린다), 감사도 한 줄
    r = await client.patch(doc_url, json={"pinned": True}, headers=csrf(client))
    assert r.json()["pinned_at"] == at
    r = await client.patch(folder_url, json={"pinned": True}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["pinned_at"] is not None
    logged = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.pinned"))
    ).scalars()
    assert sorted(((str(e.target_id), e.detail) for e in logged), key=lambda x: x[1]["kind"]) == [
        (doc["id"], {"kind": "doc", "pinned": True}),
        (str(root.id), {"kind": "folder", "pinned": True}),
    ]
    # 트리 — 사원도 고정된 것을 본다
    await login(client, "sujin@zenith.co.kr")
    tree = (await client.get("/api/tree")).json()
    assert [f["pinned_at"] is not None for f in tree["folders"] if f["id"] == str(root.id)] == [
        True
    ]
    assert [d["pinned_at"] for d in tree["docs"] if d["id"] == doc["id"]] == [at]

    # 잠긴 문서도 고정을 푼다(내용 변경이 아니다). 다른 칸과 같이 보내면 그 칸은 423 그대로
    await login(client, "jaeho@zenith.co.kr")
    await client.patch(doc_url, json={"locked": True}, headers=csrf(client))
    r = await client.patch(doc_url, json={"pinned": False, "title": "x"}, headers=csrf(client))
    assert r.status_code == 423
    assert (await client.get(doc_url)).json()["pinned_at"] == at  # 거절된 요청은 고정도 안 바꾼다
    r = await client.patch(doc_url, json={"pinned": False}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["pinned_at"] is None and r.json()["locked"] is True
    unpinned = await app_db.scalar(
        select(func.count())
        .select_from(AuditEvent)
        .where(
            AuditEvent.kind == "docs.pinned", AuditEvent.detail["pinned"].as_boolean().is_(False)
        )
    )
    assert unpinned == 1
    r = await client.patch(
        folder_url, json={"pinned": False, "title": "새 이름"}, headers=csrf(client)
    )
    assert r.status_code == 200 and r.json()["pinned_at"] is None and r.json()["title"] == "새 이름"


async def test_doc_lock(client: AsyncClient, users: Users, app_db) -> None:
    """문서 잠금(README 70) — 임원만 켜고 끈다(403 + 감사). 잠긴 문서는 임원도 내용을 못 바꾼다(423), 읽기·댓글은 된다."""
    root = await _root(app_db)
    other = Folder(ws_id=root.ws_id, parent_id=None, title="다른 폴더")
    app_db.add(other)
    await app_db.flush()
    await login(client, "donghyun@zenith.co.kr")
    doc = await _doc(client, root.id, "취업규칙")
    url = f"/api/docs/{doc['id']}"
    assert doc["locked"] is False

    r = await client.patch(url, json={"locked": True}, headers=csrf(client))
    assert r.status_code == 403 and r.json()["code"] == "FORBIDDEN"
    denied = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "acl.denied"))
    ).scalar_one()
    assert denied.actor_id == users.lead.id and str(denied.target_id) == doc["id"]

    await login(client, "jaeho@zenith.co.kr")
    r = await client.patch(url, json={"locked": True}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["locked"] is True
    # 잠금은 내용 변경이 아니다 — 「이어서 작업」 순서·마지막 편집자는 그대로, 감사에 남는다
    assert r.json()["updated_at"] == doc["updated_at"]
    assert r.json()["updated_by"]["id"] == str(users.lead.id)
    logged = (
        await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.locked"))
    ).scalar_one()
    assert logged.actor_id == users.exec.id and logged.detail == {"locked": True}

    # 잠근 임원 본인도, 다른 사람도 못 고친다
    for who in ("jaeho@zenith.co.kr", "donghyun@zenith.co.kr"):
        await login(client, who)
        attempts = [
            await client.patch(url, json={"title": "바꾼 제목"}, headers=csrf(client)),
            await client.patch(url, json={"folder_id": str(other.id)}, headers=csrf(client)),
            await client.patch(url, json={"ai_source": False}, headers=csrf(client)),
            await client.delete(url, headers=csrf(client)),
            await client.post(f"{url}/versions", json={"snapshot": SNAP}, headers=csrf(client)),
            await client.post(
                "/api/files",
                data={"doc_id": doc["id"]},
                files={"file": ("a.txt", b"hello", "text/plain")},
                headers=csrf(client),
            ),
        ]
        assert [(a.status_code, a.json()["code"]) for a in attempts] == [(423, "DOC_LOCKED")] * 6
    # 풀면서 같이 고치는 것도 안 된다 — 풀고 나서 고친다
    await login(client, "jaeho@zenith.co.kr")
    r = await client.patch(url, json={"locked": False, "title": "바꾼 제목"}, headers=csrf(client))
    assert r.status_code == 423

    r = await client.get(url)
    assert r.status_code == 200 and r.json()["locked"] is True and r.json()["title"] == "취업규칙"
    tree = (await client.get("/api/tree")).json()
    assert [d["locked"] for d in tree["docs"] if d["id"] == doc["id"]] == [True]
    r = await client.post(f"{url}/comments", json={"body": "3조 확인 부탁"}, headers=csrf(client))
    assert r.status_code == 201
    # 옛 판 보기(복원 스냅샷 받기)는 읽기라 막지 않는다 — 적용은 yjs 편집이라 거기서 막힌다
    r = await client.post(
        f"{url}/restore", json={"version_id": str(uuid.uuid4())}, headers=csrf(client)
    )
    assert r.status_code == 404

    r = await client.patch(url, json={"locked": False}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["locked"] is False
    r = await client.patch(url, json={"title": "바꾼 제목"}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["title"] == "바꾼 제목"
    r = await client.patch(url, json={"locked": None}, headers=csrf(client))
    assert r.status_code == 422


async def test_pin_is_not_committed_by_a_later_denial(
    client: AsyncClient, users: Users, app_db
) -> None:
    """고정과 같이 보낸 다른 칸이 403 으로 거절되면 고정도 남지 않는다(리뷰) — 개인 폴더 문서의 잠금은 주인만이라,
    볼 사람으로 지정된 임원이 `{pinned, locked}` 를 보내면 잠금 거부가 감사를 commit 한다."""
    await _root(app_db)
    await login(client, "sujin@zenith.co.kr")
    r = await client.post(
        "/api/folders",
        json={"title": "내 것", "private": True, "allowed_users": [str(users.exec.id)]},
        headers=csrf(client),
    )
    assert r.status_code == 201, r.text
    doc = await _doc(client, r.json()["id"], "내 메모")
    url = f"/api/docs/{doc['id']}"
    await login(client, "jaeho@zenith.co.kr")
    r = await client.patch(url, json={"pinned": True, "locked": True}, headers=csrf(client))
    assert r.status_code == 403
    assert (await client.get(url)).json()["pinned_at"] is None
    assert (
        await app_db.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.kind == "docs.pinned")
        )
        == 0
    )
    # 고정만 보내면 된다 — 볼 수 있는 임원이다(README 81 d)
    r = await client.patch(url, json={"pinned": True}, headers=csrf(client))
    assert r.status_code == 200 and r.json()["pinned_at"] is not None


async def test_tree_order(client: AsyncClient, users: Users, app_db) -> None:
    """순서(README 84) — 한 폴더 아래를 적힌 순서대로 매긴다. 누구나 바꾸고, 수정 시각은 그대로고, 잠긴 문서도 된다.
    새로 만든 것·옮긴 것은 맨 위(0)로 온다."""
    root = await _root(app_db)
    await login(client, "jaeho@zenith.co.kr")
    ga, na, da = [await _doc(client, root.id, t) for t in ("가", "나", "다")]
    r = await client.patch(f"/api/docs/{na['id']}", json={"locked": True}, headers=csrf(client))
    assert r.status_code == 200
    a, b = [
        (
            await client.post(
                "/api/folders", json={"title": t, "parent_id": str(root.id)}, headers=csrf(client)
            )
        ).json()
        for t in ("A", "B")
    ]
    secret = (
        await client.post(
            "/api/folders",
            json={"title": "임원", "parent_id": str(root.id), "min_role": "exec"},
            headers=csrf(client),
        )
    ).json()
    mine = (
        await client.post(
            "/api/folders",
            json={"title": "내 것", "private": True, "allowed_users": [str(users.member.id)]},
            headers=csrf(client),
        )
    ).json()
    inner = await _doc(client, a["id"], "안")
    long_ago = datetime(2026, 1, 1, tzinfo=UTC)
    await app_db.execute(update(Document).values(updated_at=long_ago))
    await app_db.flush()

    async def order(**body) -> int:
        r = await client.put("/api/tree/order", json=body, headers=csrf(client))
        return r.status_code

    async def tree() -> tuple[list[str], list[str]]:
        t = (await client.get("/api/tree")).json()
        return (
            [f["title"] for f in t["folders"] if f["parent_id"] == str(root.id)],
            [d["title"] for d in t["docs"] if d["folder_id"] == str(root.id)],
        )

    await login(client, "sujin@zenith.co.kr")  # 임원이 아니어도 바꾼다
    assert await tree() == (["A", "B"], ["가", "나", "다"])
    here = str(root.id)
    assert (
        await order(parent_id=here, folders=[b["id"], a["id"]], docs=[da["id"], ga["id"], na["id"]])
        == 204
    )
    assert await tree() == (["B", "A"], ["다", "가", "나"])
    t = (await client.get("/api/tree")).json()
    assert {d["title"]: d["sort"] for d in t["docs"]} == {"다": 1, "가": 2, "나": 3, "안": 0}
    assert all(datetime.fromisoformat(d["updated_at"]) == long_ago for d in t["docs"])
    audits = list(
        (
            await app_db.execute(select(AuditEvent).where(AuditEvent.kind == "docs.reordered"))
        ).scalars()
    )
    assert [(e.target_id, e.detail) for e in audits] == [(root.id, {"folders": 2, "docs": 3})]

    # 일부만 적으면 적힌 것만 매긴다(「가」 는 2 그대로라 「다」 와 같은 번호 — 같으면 이름순).
    # 새 문서와 옮겨 온 문서는 0 이라 맨 위에 이름순
    assert await order(parent_id=here, docs=[na["id"], da["id"]]) == 204
    await _doc(client, root.id, "라")
    r = await client.patch(
        f"/api/docs/{inner['id']}", json={"folder_id": here}, headers=csrf(client)
    )
    assert r.json()["sort"] == 0
    assert (await tree())[1] == ["라", "안", "나", "가", "다"]
    # 순서를 매긴 문서를 다른 폴더로 옮기면 0 으로 돌아간다. 폴더도 같다
    r = await client.patch(
        f"/api/docs/{da['id']}", json={"folder_id": a["id"]}, headers=csrf(client)
    )
    assert r.json()["sort"] == 0
    r = await client.patch(
        f"/api/folders/{b['id']}", json={"parent_id": a["id"]}, headers=csrf(client)
    )
    assert r.json()["sort"] == 0

    # 거절 — 다른 폴더의 것, 겹쳐 적은 것, 휴지통 문서, 최상위의 문서, 못 보는 폴더(안·밖), 없는 부모.
    # 하나라도 틀리면 아무것도 안 바뀐다(문서도 폴더도)
    gone = await _doc(client, root.id, "버릴 것")
    r = await client.delete(f"/api/docs/{gone['id']}", headers=csrf(client))
    assert r.status_code == 204
    nowhere = "00000000-0000-0000-0000-000000000000"
    for bad in (
        {"parent_id": here, "docs": [ga["id"], gone["id"]]},
        {"parent_id": here, "folders": [a["id"]], "docs": [ga["id"], da["id"]]},
        {"parent_id": here, "docs": [ga["id"], da["id"]]},
        {"parent_id": here, "docs": [ga["id"], ga["id"]]},
        {"parent_id": here, "folders": [b["id"]]},
        {"parent_id": here, "folders": [a["id"], secret["id"]]},
        {"parent_id": None, "docs": [ga["id"]]},
        {"parent_id": secret["id"], "docs": []},
        {"parent_id": nowhere, "docs": []},
        {"parent_id": None, "folders": [a["id"]]},
    ):
        assert await order(**bad) == 422, bad
    assert (await tree())[1] == ["라", "안", "나", "가"]
    t = (await client.get("/api/tree")).json()
    assert {f["title"]: f["sort"] for f in t["folders"] if f["id"] == a["id"]} == {"A": 2}
    # 빈 요청은 204 지만 감사에 남지 않는다
    assert await order(parent_id=here) == 204 and await order(parent_id=None) == 204
    count = await app_db.scalar(
        select(func.count()).select_from(AuditEvent).where(AuditEvent.kind == "docs.reordered")
    )
    assert count == 2

    # 최상위 — 볼 사람으로 지정받은 남의 개인 폴더는 적어도 자리를 안 바꾼다
    assert await order(parent_id=None, folders=[mine["id"], here]) == 204
    t = (await client.get("/api/tree")).json()
    assert {f["title"]: f["sort"] for f in t["folders"] if f["parent_id"] is None} == {
        "내 것": 0,
        "회사 위키": 2,
    }
    # 주인은 자기 개인 폴더의 자리를 바꾼다
    await login(client, "jaeho@zenith.co.kr")
    assert await order(parent_id=None, folders=[here, mine["id"]]) == 204
    t = (await client.get("/api/tree")).json()
    assert {f["title"]: f["sort"] for f in t["folders"] if f["parent_id"] is None} == {
        "회사 위키": 1,
        "내 것": 2,
    }
