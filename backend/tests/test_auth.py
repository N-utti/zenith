"""04-API §1 · 11 §4.3·§7.5 · 07 TC-AUTH-01~03 · TC-SEC-02~03 — 실제 Postgres 위에서 돈다."""

import uuid
from datetime import UTC, datetime, timedelta

import jwt
from httpx import AsyncClient

from app import audit
from app.config import settings
from app.models import AuditEvent
from app.security import create_token

from .conftest import PASSWORD, Users, csrf, login


def _cookie_names(response) -> list[str]:
    return sorted(c.split("=", 1)[0] for c in response.headers.get_list("set-cookie"))


def _session_id(client: AsyncClient) -> uuid.UUID:
    payload = jwt.decode(client.cookies["access"], options={"verify_signature": False})
    return uuid.UUID(payload["sid"])


def _cookies(**values: str) -> dict[str, str]:
    """쿠키 항아리를 우회해 원하는 쿠키만 보낸다 — 위조·만료·옛 토큰을 심을 때."""
    return {"Cookie": "; ".join(f"{k}={v}" for k, v in values.items())}


async def test_login_sets_three_cookies_then_me(client: AsyncClient, users: Users) -> None:
    r = await login(client, "Sujin@zenith.co.kr ")
    assert r.status_code == 204
    assert r.content == b""
    assert _cookie_names(r) == ["access", "csrf", "refresh"]
    for c in r.headers.get_list("set-cookie"):
        assert "SameSite=lax" in c and "Path=/" in c
        assert ("Secure" in c) == settings.cookie_secure  # 로컬 http 개발은 false
        assert ("HttpOnly" in c) == (not c.startswith("csrf="))  # csrf 만 JS 가 읽는다

    r = await client.get("/api/me")
    assert r.status_code == 200
    assert r.json() == {
        "id": str(users.member.id),
        "name": "김수진",
        "email": "sujin@zenith.co.kr",
        "role": "member",
        "avatar": None,
        "team": {"id": str(users.team.id), "name": "개발팀"},
        "must_change_password": False,
    }


async def test_me_requires_login(client: AsyncClient, users: Users) -> None:
    r = await client.get("/api/me")
    assert r.status_code == 401
    assert r.json() == {"detail": "로그인이 필요합니다.", "code": "AUTH_REQUIRED"}


async def test_wrong_password_and_unknown_email_are_indistinguishable(
    client: AsyncClient, users: Users, app_db
) -> None:
    a = await login(client, "sujin@zenith.co.kr", "nope")
    b = await login(client, "nobody@zenith.co.kr", "nope")
    assert a.status_code == b.status_code == 401
    assert (
        a.json()
        == b.json()
        == {
            "detail": "이메일 또는 비밀번호가 올바르지 않습니다.",
            "code": "AUTH_INVALID",
        }
    )
    assert _cookie_names(a) == []
    since = datetime.now(UTC) - timedelta(minutes=1)
    assert await audit.count_since(app_db, "auth.login_fail", since) == 2


async def test_disabled_account_gets_notice_only_with_right_password(
    client: AsyncClient, users: Users, app_db
) -> None:
    """TC-AUTH-03: 비활성 계정 로그인 → 401 + 안내. 비밀번호가 틀리면 안내도 없다."""
    users.member.active = False
    await app_db.flush()
    r = await login(client, "sujin@zenith.co.kr")
    assert r.status_code == 401
    assert r.json()["code"] == "AUTH_DISABLED"
    r = await login(client, "sujin@zenith.co.kr", "nope")
    assert r.json()["code"] == "AUTH_INVALID"


async def test_repeated_failures_are_throttled(client: AsyncClient, users: Users, app_db) -> None:
    for _ in range(settings.login_max_failures):
        app_db.add(
            AuditEvent(
                kind="auth.login_fail", ip="127.0.0.1", detail={"email": "sujin@zenith.co.kr"}
            )
        )
    await app_db.flush()
    r = await login(client, "sujin@zenith.co.kr")
    assert r.status_code == 429
    assert r.json()["code"] == "AUTH_THROTTLED"
    assert r.headers["Retry-After"] == str(settings.login_failure_window_minutes * 60)
    # 다른 계정은 영향이 없다
    assert (await login(client, "donghyun@zenith.co.kr")).status_code == 204


async def test_expired_access_then_refresh(client: AsyncClient, users: Users) -> None:
    """TC-AUTH-02: 만료된 access + 유효한 refresh → 재발급."""
    await login(client, "sujin@zenith.co.kr")
    expired = create_token(
        user_id=users.member.id,
        session_id=_session_id(client),
        kind="access",
        ttl=timedelta(seconds=-1),
    )
    r = await client.get("/api/me", headers=_cookies(access=expired))
    assert (r.status_code, r.json()["code"]) == (401, "AUTH_EXPIRED")
    r = await client.post("/api/auth/refresh", headers=csrf(client))
    assert r.status_code == 204
    assert _cookie_names(r) == ["access", "csrf", "refresh"]
    assert (await client.get("/api/me")).status_code == 200


async def test_refresh_rotates_and_reuse_kills_the_session(
    client: AsyncClient, users: Users, monkeypatch
) -> None:
    """NFR-02 회전: 옛 refresh 가 다시 오면 탈취로 보고 세션을 통째로 닫는다(유예 창 밖)."""
    from app.routers import auth as mod

    monkeypatch.setattr(mod, "REFRESH_GRACE", timedelta(0))
    await login(client, "sujin@zenith.co.kr")
    old_refresh = client.cookies["refresh"]
    assert (await client.post("/api/auth/refresh", headers=csrf(client))).status_code == 204
    assert client.cookies["refresh"] != old_refresh
    assert (await client.get("/api/me")).status_code == 200

    r = await client.post(
        "/api/auth/refresh",
        headers={**csrf(client), **_cookies(refresh=old_refresh, csrf=client.cookies["csrf"])},
    )
    assert (r.status_code, r.json()["code"]) == (401, "AUTH_INVALID")
    assert (await client.get("/api/me")).status_code == 401  # access 도 같이 죽는다


async def test_concurrent_refresh_within_grace_is_not_theft(
    client: AsyncClient, users: Users, monkeypatch
) -> None:
    """#340: 회전 직후(유예 안) 같은 옛 토큰이 또 오면 동시 refresh 로 본다 — 평문 주소엔 navigator.locks 가 없어
    탭마다 부른다. 회수하지 않고 현재 쿠키를 다시 내준다. 유예가 지나면 재사용 → 회수."""
    from app.routers import auth as mod

    await login(client, "sujin@zenith.co.kr")
    old_refresh = client.cookies["refresh"]
    assert (await client.post("/api/auth/refresh", headers=csrf(client))).status_code == 204
    from app.security import decode_token as _dt

    rotated_jti = _dt(client.cookies["refresh"], "refresh").jti
    r = await client.post(
        "/api/auth/refresh",
        headers={**csrf(client), **_cookies(refresh=old_refresh, csrf=client.cookies["csrf"])},
    )
    assert r.status_code == 204  # 유예 안 — 세션은 살아 있고 쿠키는 현재(회전된) jti 로 다시 내준다
    assert _dt(client.cookies["refresh"], "refresh").jti == rotated_jti
    assert (await client.get("/api/me")).status_code == 200
    monkeypatch.setattr(mod, "REFRESH_GRACE", timedelta(0))
    r = await client.post(
        "/api/auth/refresh",
        headers={**csrf(client), **_cookies(refresh=old_refresh, csrf=client.cookies["csrf"])},
    )
    assert (r.status_code, r.json()["code"]) == (401, "AUTH_INVALID")


async def test_refresh_keeps_the_absolute_expiry_and_rejects_deactivated_user(
    client: AsyncClient, users: Users, app_db
) -> None:
    from app.models import AuthSession

    await login(client, "sujin@zenith.co.kr")
    session = await app_db.get(AuthSession, _session_id(client))
    assert session is not None
    expires_at = session.expires_at
    assert (await client.post("/api/auth/refresh", headers=csrf(client))).status_code == 204
    await app_db.refresh(session)
    assert session.expires_at == expires_at  # 슬라이딩 없음 — 로그인 후 14일에 끝난다

    # 관리 API 를 거치지 않고 DB 에서 바로 비활성화돼도(세션은 아직 살아 있음) refresh 는 막히고 세션이 닫힌다
    users.member.active = False
    await app_db.flush()
    r = await client.post("/api/auth/refresh", headers=csrf(client))
    assert (r.status_code, r.json()["code"]) == (401, "AUTH_DISABLED")
    await app_db.refresh(session)
    assert session.revoked_at is not None


async def test_logout_with_only_a_refresh_cookie_still_revokes(
    client: AsyncClient, users: Users, app_db
) -> None:
    from app.models import AuthSession

    await login(client, "sujin@zenith.co.kr")
    sid = _session_id(client)
    r = await client.post(
        "/api/auth/logout",
        headers={**csrf(client), **_cookies(refresh=client.cookies["refresh"])},
    )
    assert r.status_code == 204
    session = await app_db.get(AuthSession, sid)
    assert session is not None and session.revoked_at is not None


async def test_logout_revokes_immediately_and_is_idempotent(
    client: AsyncClient, users: Users
) -> None:
    await login(client, "sujin@zenith.co.kr")
    access = client.cookies["access"]
    r = await client.post("/api/auth/logout", headers=csrf(client))
    assert r.status_code == 204
    assert all("Max-Age=0" in c for c in r.headers.get_list("set-cookie"))
    assert _cookie_names(r) == ["access", "csrf", "refresh"]
    assert r.headers["clear-site-data"] == '"cache"'  # 공용 PC 의 캐시 비우기(#328)

    # 아직 15분이 안 지난 access 를 다시 보내도 세션이 죽었으니 401
    r = await client.get("/api/me", headers=_cookies(access=access))
    assert (r.status_code, r.json()["code"]) == (401, "AUTH_INVALID")
    assert (await client.post("/api/auth/logout")).status_code == 204  # 쿠키 없이도 204


async def test_forged_session_id_is_rejected(client: AsyncClient, users: Users) -> None:
    """TC-SEC-02: 서명은 맞아도 없는 세션이면 401."""
    forged = create_token(
        user_id=users.member.id,
        session_id=uuid.uuid4(),
        kind="access",
        ttl=timedelta(minutes=15),
    )
    r = await client.get("/api/me", headers=_cookies(access=forged))
    assert (r.status_code, r.json()["code"]) == (401, "AUTH_INVALID")


async def test_csrf_double_submit_and_origin(client: AsyncClient, users: Users) -> None:
    """11 §4.3 — 쿠키 세션의 상태 변경 요청은 헤더가 쿠키와 같아야 하고 Origin 은 우리 것이어야 한다."""
    await login(client, "sujin@zenith.co.kr")
    r = await client.post("/api/auth/refresh")
    assert (r.status_code, r.json()["code"]) == (403, "CSRF_TOKEN")
    r = await client.post("/api/auth/refresh", headers={"X-CSRF-Token": "bogus"})
    assert r.json()["code"] == "CSRF_TOKEN"
    r = await client.post(
        "/api/auth/refresh", headers={**csrf(client), "Origin": "https://evil.example"}
    )
    assert (r.status_code, r.json()["code"]) == (403, "CSRF_ORIGIN")
    r = await client.post("/api/auth/refresh", headers={**csrf(client), "Origin": "https://test"})
    assert r.status_code == 204
    # 로그인도 교차 출처면 막는다 (로그인 CSRF)
    r = await client.post(
        "/api/auth/login",
        json={"email": "sujin@zenith.co.kr", "password": PASSWORD},
        headers={"Origin": "https://evil.example"},
    )
    assert r.json()["code"] == "CSRF_ORIGIN"
    # 조회는 검사하지 않는다
    assert (
        await client.get("/api/me", headers={"Origin": "https://evil.example"})
    ).status_code == 200


async def test_csrf_header_must_match_the_session_hmac(client: AsyncClient, users: Users) -> None:
    """쿠키를 심을 수 있는 공격자가 cookie=header 로 맞춰 보내도, 세션 id 로 다시 계산한 값과 달라 403."""
    await login(client, "sujin@zenith.co.kr")
    r = await client.post(
        "/api/auth/refresh",
        headers={
            "X-CSRF-Token": "attacker-chosen",
            **_cookies(
                access=client.cookies["access"],
                refresh=client.cookies["refresh"],
                csrf="attacker-chosen",
            ),
        },
    )
    assert (r.status_code, r.json()["code"]) == (403, "CSRF_TOKEN")


async def test_fetch_metadata_blocks_cross_site_even_without_origin(
    client: AsyncClient, users: Users
) -> None:
    await login(client, "sujin@zenith.co.kr")
    for site in ("cross-site", "same-site"):
        r = await client.post("/api/auth/refresh", headers={**csrf(client), "Sec-Fetch-Site": site})
        assert (r.status_code, r.json()["code"]) == (403, "CSRF_ORIGIN"), site
    r = await client.post(
        "/api/auth/refresh", headers={**csrf(client), "Sec-Fetch-Site": "same-origin"}
    )
    assert r.status_code == 204
    r = await client.post(
        "/api/auth/login",
        json={"email": "sujin@zenith.co.kr", "password": PASSWORD},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert r.json()["code"] == "CSRF_ORIGIN"


async def test_non_browser_clients_and_allowed_shells_pass_the_origin_check(
    client: AsyncClient, users: Users, monkeypatch
) -> None:
    """Origin·Sec-Fetch-Site 가 둘 다 없는 요청(curl)은 쿠키를 자동으로 싣지 않으니 통과. 등록된 셸 오리진도 통과."""
    await login(client, "sujin@zenith.co.kr")
    assert (await client.post("/api/auth/refresh", headers=csrf(client))).status_code == 204
    monkeypatch.setattr(settings, "cors_origins", ["tauri://localhost"])
    r = await client.post(
        "/api/auth/refresh",
        headers={**csrf(client), "Origin": "tauri://localhost", "Sec-Fetch-Site": "cross-site"},
    )
    assert r.status_code == 204


async def test_shell_origin_gets_samesite_none_cookies_only_over_https(
    client: AsyncClient, users: Users, monkeypatch
) -> None:
    """네이티브 셸(CORS_ORIGINS)은 서버와 교차 사이트라 SameSite=None·Secure 로 발급한다(11 I6).
    None 은 Secure 가 필수이므로 평문 사이트에서는 조용히 깨지는 대신 400. 웹(같은 오리진)은 그대로 Lax."""
    monkeypatch.setattr(settings, "cors_origins", ["http://tauri.localhost"])
    monkeypatch.setattr(
        settings, "cookie_secure", False
    )  # 사내망 평문 사이트(ZENITH_COOKIE_SECURE=false)
    shell = {"Origin": "http://tauri.localhost", "Sec-Fetch-Site": "cross-site"}
    body = {"email": "sujin@zenith.co.kr", "password": PASSWORD}

    r = await client.post(  # 사내망 평문 사이트 — caddy 가 X-Forwarded-Proto: http 를 붙인다
        "/api/auth/login", json=body, headers={**shell, "X-Forwarded-Proto": "http"}
    )
    assert (r.status_code, r.json()["code"]) == (400, "SHELL_NEEDS_HTTPS")
    assert _cookie_names(r) == []

    r = await client.post(
        "/api/auth/login", json=body, headers={**shell, "X-Forwarded-Proto": "https"}
    )
    assert r.status_code == 204
    assert _cookie_names(r) == ["access", "csrf", "refresh"]
    for c in r.headers.get_list("set-cookie"):
        assert "SameSite=none" in c and "Secure" in c
    # 셸 페이지는 서버 도메인의 csrf 쿠키를 document.cookie 로 못 읽는다 — 같은 값을 헤더로 받는다
    assert r.headers["X-CSRF-Token"] == client.cookies["csrf"]

    https_shell = {**shell, "X-Forwarded-Proto": "https"}
    r = await client.post("/api/auth/refresh", headers={**https_shell, **csrf(client)})
    assert r.status_code == 204
    assert all("SameSite=none" in c for c in r.headers.get_list("set-cookie"))
    assert r.headers["X-CSRF-Token"] == client.cookies["csrf"]

    # 앱을 다시 켜면 메모리의 토큰이 없다 — 로그인 판정자인 /me 가 같은 값을 헤더로 되살린다
    r = await client.get("/api/me", headers=https_shell)
    assert r.status_code == 200
    assert r.headers["X-CSRF-Token"] == client.cookies["csrf"]

    # 평문으로 온 셸 로그아웃은 400 대신 Lax 로 삭제하고 204 — 세션 회수는 이미 commit 됐다
    r = await client.post(
        "/api/auth/logout", headers={**shell, "X-Forwarded-Proto": "http", **csrf(client)}
    )
    assert r.status_code == 204
    assert _cookie_names(r) == ["access", "csrf", "refresh"]

    r = await login(client, "sujin@zenith.co.kr")  # 같은 오리진(Origin 없음)은 Lax 그대로
    assert r.status_code == 204
    assert all("SameSite=lax" in c for c in r.headers.get_list("set-cookie"))


async def test_lockout_needs_the_same_ip_as_the_failures(
    client: AsyncClient, users: Users, app_db
) -> None:
    """남의 주소로 실패를 쌓아도 그 사람은 다른 IP 에서 로그인할 수 있다."""
    for _ in range(settings.login_max_failures):
        app_db.add(
            AuditEvent(
                kind="auth.login_fail", ip="10.0.0.99", detail={"email": "sujin@zenith.co.kr"}
            )
        )
    await app_db.flush()
    assert (
        await login(client, "sujin@zenith.co.kr")
    ).status_code == 204  # 테스트 클라이언트는 127.0.0.1


async def test_failures_from_one_ip_are_throttled_across_emails(
    client: AsyncClient, users: Users, app_db, monkeypatch
) -> None:
    cap = settings.login_max_failures_per_ip
    assert cap == 30  # 기본은 켜져 있다. 사내 서버만 compose 에서 0 으로 끈다

    def fail(i: int) -> AuditEvent:
        return AuditEvent(
            kind="auth.login_fail", ip="127.0.0.1", detail={"email": f"x{i}@zenith.co.kr"}
        )

    app_db.add_all([fail(i) for i in range(cap - 1)])
    await app_db.flush()
    assert (await login(client, "sujin@zenith.co.kr")).status_code == 204  # 한도 바로 아래
    await client.post("/api/auth/logout", headers=csrf(client))
    app_db.add(fail(cap))
    await app_db.flush()
    r = await login(client, "sujin@zenith.co.kr")
    assert (r.status_code, r.json()["code"]) == (429, "AUTH_THROTTLED")  # 한도에 닿으면
    # 0 이하로 끄면(모든 접속이 주소 하나로 보이는 배포) 같은 기록에도 잠기지 않는다
    for off in (0, -1):
        monkeypatch.setattr(settings, "login_max_failures_per_ip", off)
        assert (await login(client, "sujin@zenith.co.kr")).status_code == 204
        await client.post("/api/auth/logout", headers=csrf(client))


async def test_login_runs_a_few_at_a_time(client: AsyncClient, users: Users, monkeypatch) -> None:
    """로그인은 몇 건씩만 돈다 — 한꺼번에 몰린 요청이 서로의 실패 기록을 못 보고 한도를 넘기지 못하게(리뷰)."""
    import asyncio

    from app.routers import auth as mod

    running = peak = 0
    real = mod._login

    async def counted(*args, **kwargs):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.01)
        try:
            return await real(*args, **kwargs)
        finally:
            running -= 1

    monkeypatch.setattr(mod, "_login", counted)
    monkeypatch.setattr(mod, "_login_slots", asyncio.Semaphore(1))
    # 같은 테스트 세션을 나눠 쓰므로 실제 로그인은 한 번에 하나만 돌아야 서로 안 밟는다 — 세마포어가 그걸 지킨다
    results = await asyncio.gather(
        *[
            client.post(
                "/api/auth/login", json={"email": "sujin@zenith.co.kr", "password": "wrong-pass"}
            )
            for _ in range(5)
        ]
    )
    assert [r.status_code for r in results] == [401] * 5 and peak == 1


async def test_yjs_check_for_forward_auth(client: AsyncClient, users: Users) -> None:
    """TC-SEC-03: 쿠키 없이 → 거부. 있으면 204 + 사용자 헤더."""
    assert (await client.get("/api/auth/yjs-check")).status_code == 401
    await login(client, "sujin@zenith.co.kr")
    r = await client.get("/api/auth/yjs-check")
    assert r.status_code == 204
    assert r.headers["X-User-Id"] == str(users.member.id)
    assert r.headers["X-User-Role"] == "member"


async def test_password_change_keeps_this_session_and_kills_others(
    client: AsyncClient, make_client, users: Users
) -> None:
    await login(client, "sujin@zenith.co.kr")
    async with make_client() as other:
        await login(other, "sujin@zenith.co.kr")
        r = await client.post(
            "/api/me/password",
            json={"current_password": "nope", "new_password": "new-password-1"},
            headers=csrf(client),
        )
        assert (r.status_code, r.json()["code"]) == (400, "PASSWORD_MISMATCH")
        r = await client.post(
            "/api/me/password",
            json={"current_password": PASSWORD, "new_password": "new-password-1"},
            headers=csrf(client),
        )
        assert r.status_code == 204
        assert (await client.get("/api/me")).status_code == 200
        assert (await other.get("/api/me")).status_code == 401
    assert (await login(client, "sujin@zenith.co.kr")).status_code == 401
    assert (await login(client, "sujin@zenith.co.kr", "new-password-1")).status_code == 204


async def test_given_password_must_be_changed_before_anything_else(
    client: AsyncClient, make_client, users: Users, app_db
) -> None:
    """README 66: 임원이 만든 계정·임시 비밀번호는 `/me`·`/me/password` 밖이 전부 403 이다. 본인이 바꾸면 풀린다."""
    await login(client, "jaeho@zenith.co.kr")
    body = {"name": "이신입", "email": "new@zenith.co.kr", "password": "welcome-123"}
    created = (await client.post("/api/admin/users", json=body, headers=csrf(client))).json()
    assert created["must_change_password"] is True

    async with make_client() as new:
        assert (await login(new, "new@zenith.co.kr", "welcome-123")).status_code == 204
        me = await new.get("/api/me")
        assert (me.status_code, me.json()["must_change_password"]) == (200, True)
        for method, path in (
            ("GET", "/api/channels"),
            ("GET", "/api/me/preferences"),
            ("GET", "/api/auth/yjs-check"),
            ("POST", "/api/me/todos"),
        ):
            r = await new.request(method, path, json={}, headers=csrf(new))
            assert (r.status_code, r.json()["code"]) == (403, "PASSWORD_CHANGE_REQUIRED"), path
        assert (await new.post("/api/auth/refresh", headers=csrf(new))).status_code == 204

        # 등급·활성만 바꾸는 수정은 표시를 건드리지 않는다
        r = await client.patch(
            f"/api/admin/users/{created['id']}", json={"role": "lead"}, headers=csrf(client)
        )
        assert r.json()["must_change_password"] is True

        # 현재 비밀번호가 틀리면 그대로 잠겨 있다
        wrong = {"current_password": "nope", "new_password": "my-own-password"}
        r = await new.post("/api/me/password", json=wrong, headers=csrf(new))
        assert (r.status_code, r.json()["code"]) == (400, "PASSWORD_MISMATCH")
        assert (await new.get("/api/me/todos")).status_code == 403

        # 같은 값으로는 못 넘긴다
        same = {"current_password": "welcome-123", "new_password": "welcome-123"}
        r = await new.post("/api/me/password", json=same, headers=csrf(new))
        assert (r.status_code, r.json()["code"]) == (400, "PASSWORD_UNCHANGED")
        assert (await new.get("/api/me/todos")).status_code == 403

        mine = {"current_password": "welcome-123", "new_password": "my-own-password"}
        assert (await new.post("/api/me/password", json=mine, headers=csrf(new))).status_code == 204
        assert (await new.get("/api/me")).json()["must_change_password"] is False
        assert (await new.get("/api/me/todos")).status_code == 200

        # 임원이 임시 비밀번호로 재설정 → 세션이 닫히고 다시 강제 변경
        r = await client.patch(
            f"/api/admin/users/{created['id']}",
            json={"password": "temp-password-9"},
            headers=csrf(client),
        )
        assert r.json()["must_change_password"] is True
        assert (await new.get("/api/me")).status_code == 401
        await login(new, "new@zenith.co.kr", "temp-password-9")
        assert (await new.get("/api/me/todos")).json()["code"] == "PASSWORD_CHANGE_REQUIRED"
        # 안 바꾸고 나갈 수는 있다
        assert (await new.post("/api/auth/logout", headers=csrf(new))).status_code == 204

    # 임원이 관리자 화면에서 자기 비밀번호를 바꾼 건 본인이 정한 값이다 — 강제하지 않는다
    r = await client.patch(
        f"/api/admin/users/{users.exec.id}",
        json={"password": "exec-own-password"},
        headers=csrf(client),
    )
    assert r.json()["must_change_password"] is False
