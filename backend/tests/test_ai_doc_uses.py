"""문서 안 AI 사용 기록 (README 82) — 요약·AI 질문·팩트체크가 그 문서의 기록에 남고, 결과 글은 쓴 사람만 본다."""

import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, update

from app.ai.provider import get_provider
from app.models import AiDocUse, Folder
from app.routers import ai

from .conftest import Users, csrf, login
from .test_ai import BrokenProvider, EchoProvider, _chat, _doc_with_text, share_scope
from .test_ai_check import Checking
from .test_ai_rules import Answering, _reset


async def _uses(client: AsyncClient, doc_id: str) -> list[dict]:
    r = await client.get(f"/api/docs/{doc_id}/ai-uses")
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def test_doc_ai_uses_are_listed_and_results_stay_with_the_author(
    app: FastAPI, client: AsyncClient, users: Users, app_db, monkeypatch
) -> None:
    share_scope(monkeypatch, app_db)
    # id 는 먼저 꺼내 둔다 — doc-action 의 rollback 이 공유 세션의 ORM 객체를 만료시킨다
    doc_id = str((await _doc_with_text(app_db, "연차는 15일이다. 배포는 금요일.")).id)
    await login(client, "sujin@zenith.co.kr")
    assert await _uses(client, doc_id) == []

    # 1) 문서 안 AI(요약)
    app.dependency_overrides[get_provider] = EchoProvider
    r = await client.post(
        "/api/ai/doc-action", json={"doc_id": doc_id, "action": "summarize"}, headers=csrf(client)
    )
    assert r.status_code == 200, r.text
    # 2) AI 질문 — 문서 범위로 물은 대화
    _reset(app, Answering)
    await _chat(client, "배포 언제야?", scope=f"doc:{doc_id}")
    # 3) 팩트체크 — 문서에서 부른 것만 남는다(doc_id 없이 글만 보낸 검사는 안 남는다)
    _reset(app, Checking)
    for body in ({"doc_id": doc_id}, {"text": "연차는 15일"}):
        r = await client.post("/api/ai/check", json=body, headers=csrf(client))
        assert r.status_code == 200, r.text

    mine = await _uses(client, doc_id)
    assert [u["kind"] for u in mine] == ["check", "ask", "summarize"]  # 최근 것부터
    assert all(u["mine"] and u["user"]["name"] == "김수진" for u in mine)
    assert mine[2]["result"] == EchoProvider.reply and mine[2]["question"] is None
    assert mine[1]["question"] == "배포 언제야?"
    assert (
        mine[0]["result"].startswith("[") and "] " in mine[0]["result"]
    )  # 「[불일치] 주장 (설명)」 줄

    # 다른 사람은 누가·언제·무엇을 만 본다 — 결과 글은 쓴 사람의 권한으로 찾은 자료가 섞일 수 있다
    await login(client, "donghyun@zenith.co.kr")
    theirs = await _uses(client, doc_id)
    assert [(u["kind"], u["user"]["name"], u["mine"]) for u in theirs] == [
        ("check", "김수진", False),
        ("ask", "김수진", False),
        ("summarize", "김수진", False),
    ]
    assert all(u["result"] is None and u["question"] is None for u in theirs)
    # 없는 문서는 문서와 같은 404
    assert (await client.get(f"/api/docs/{uuid.uuid4()}/ai-uses")).status_code == 404
    # 공급자가 실패한 요청은 남지 않는다
    app.dependency_overrides[get_provider] = BrokenProvider
    r = await client.post(
        "/api/ai/doc-action", json={"doc_id": doc_id, "action": "summarize"}, headers=csrf(client)
    )
    assert r.status_code == 503
    assert len((await app_db.execute(select(AiDocUse))).all()) == 3
    # 각주 표식은 벗겨서 남는다(근거 카드를 저장하지 않는다)
    assert "[[" not in mine[1]["result"] and "[[" in Answering.answer

    # 기록을 못 남겨도 AI 답은 나간다
    app.dependency_overrides[get_provider] = EchoProvider

    @asynccontextmanager
    async def broken():
        raise RuntimeError("db down")
        yield

    monkeypatch.setattr(ai, "session_scope", broken)
    r = await client.post(
        "/api/ai/doc-action", json={"doc_id": doc_id, "action": "polish"}, headers=csrf(client)
    )
    assert r.status_code == 200 and r.json()["draft"] == EchoProvider.reply


async def test_doc_ai_uses_follow_the_documents_folder_permission(
    app: FastAPI, client: AsyncClient, users: Users, app_db
) -> None:
    """목록은 문서를 볼 수 있는 사람만 — 등급 폴더의 문서는 403(문서와 같다), 휴지통에 있으면 404."""
    doc = await _doc_with_text(app_db, "임원 회의록")
    doc_id, folder_id = str(doc.id), doc.folder_id
    app_db.add(AiDocUse(doc_id=doc.id, user_id=users.exec.id, kind="summarize", result="요약"))
    await app_db.execute(update(Folder).where(Folder.id == folder_id).values(min_role="exec"))
    await app_db.commit()
    await login(client, "sujin@zenith.co.kr")
    r = await client.get(f"/api/docs/{doc_id}/ai-uses")
    assert (r.status_code, r.json()["code"]) == (403, "FORBIDDEN")
    await login(client, "jaeho@zenith.co.kr")
    assert [u["result"] for u in await _uses(client, doc_id)] == ["요약"]
    assert (await client.delete(f"/api/docs/{doc_id}", headers=csrf(client))).status_code == 204
    assert (await client.get(f"/api/docs/{doc_id}/ai-uses")).status_code == 404
