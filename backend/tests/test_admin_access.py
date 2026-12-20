from __future__ import annotations

import logging
import stat
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from app.main import create_app
from app.security import LlmAccessManager
from tests.helpers import make_test_settings, unlock_headers

ADMIN_PASSWORD = "test-only-admin-password"
SHARED_PASSWORD = "test-only-model-password"


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _no_store(response: Response, status: int) -> None:
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    if status == 204:
        assert not response.content


def _error(response: Response, status: int, code: str) -> None:
    _no_store(response, status)
    assert response.json()["error"]["code"] == code


def _login(client: TestClient, username: str = "admin") -> dict[str, str]:
    response = client.post(
        "/api/admin/login", json={"username": username, "password": ADMIN_PASSWORD}
    )
    _no_store(response, 200)
    data = response.json()
    assert set(data) == {"token", "expires_in", "username"}
    assert data["username"] == username
    assert data["expires_in"] > 0
    return _bearer(data["token"])


def _issue(client: TestClient, admin: dict[str, str], name: str = "协作", ttl: int = 60) -> str:
    response = client.post(
        "/api/admin/tokens", headers=admin, json={"name": name, "ttl_seconds": ttl}
    )
    _no_store(response, 200)
    data = response.json()
    assert set(data) == {"token", "expires_in"}
    assert data["token"].startswith("pbllm_")
    assert data["expires_in"] == ttl
    return data["token"]


def test_admin_permissions_and_token_metadata(tmp_path: Path, caplog: pytest.LogCaptureFixture):
    stamp = 1_800_000_000.0
    app = create_app(
        make_test_settings(
            tmp_path,
            llm_password=SHARED_PASSWORD,
            admin_username="operator",
            admin_password=ADMIN_PASSWORD,
            password_management=True,
        )
    )
    app.state.llm_access = LlmAccessManager(time_fn=lambda: stamp)
    caplog.set_level(logging.INFO, logger="paperbridge.security")
    with TestClient(app) as client:
        provider = client.get("/api/settings/provider").json()
        assert provider["admin_enabled"] is True
        assert provider["password_management"] is False
        assert ADMIN_PASSWORD not in str(provider)
        assert SHARED_PASSWORD not in str(provider)
        _error(
            client.post(
                "/api/admin/login", json={"username": "operator", "password": SHARED_PASSWORD}
            ),
            401,
            "ADMIN_AUTH_REQUIRED",
        )
        _error(
            client.post("/api/settings/unlock", json={"password": ADMIN_PASSWORD}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        admin = _login(client, "operator")
        session = unlock_headers(client, SHARED_PASSWORD)
        issued = _issue(client, admin, ttl=86400)
        for headers in ({}, session, _bearer(issued)):
            _error(client.get("/api/admin/tokens", headers=headers), 401, "ADMIN_AUTH_REQUIRED")
        assert client.get("/api/settings/models", headers=admin).status_code == 401
        assert client.get("/api/settings/models", headers=session).status_code == 200
        assert client.get("/api/settings/models", headers=_bearer(issued)).status_code == 200
        _error(
            client.post("/api/settings/unlock", json={"token": admin["Authorization"][7:]}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        _error(
            client.put(
                "/api/settings/password",
                headers=admin,
                json={"current_password": SHARED_PASSWORD, "new_password": "test-only-changed"},
            ),
            403,
            "PASSWORD_MANAGEMENT_DISABLED",
        )
        metadata = client.get("/api/admin/tokens", headers=admin)
        _no_store(metadata, 200)
        items = {item["kind"]: item for item in metadata.json()["items"]}
        assert set(items) == {"admin", "session", "issued"}
        assert len({item["id"] for item in items.values()}) == 3
        assert items["admin"]["name"] == "operator"
        assert items["issued"]["name"] == "协作"
        for kind, ttl in {"admin": 1800, "session": 1800, "issued": 86400}.items():
            item = items[kind]
            assert set(item) == {"id", "name", "kind", "issued_at", "expires_at", "current"}
            assert isinstance(item["id"], str) and item["id"]
            assert item["current"] is (kind == "admin")
            assert item["issued_at"] == stamp
            assert item["expires_at"] == stamp + ttl
        for value in (ADMIN_PASSWORD, SHARED_PASSWORD, admin["Authorization"][7:], issued):
            assert value not in metadata.text
            assert value not in caplog.text


def test_admin_revocation_lock_and_token_expiry(tmp_path: Path):
    stamp = [1_800_000_000.0]
    app = create_app(
        make_test_settings(
            tmp_path,
            llm_password=SHARED_PASSWORD,
            admin_password=ADMIN_PASSWORD,
            admin_token_ttl_sec=120,
        )
    )
    app.state.llm_access = LlmAccessManager(time_fn=lambda: stamp[0])
    with TestClient(app) as client:
        admin = _login(client)
        other_admin = _login(client)
        plain_session = unlock_headers(client, SHARED_PASSWORD)
        short = _issue(client, admin, "short")
        long = _issue(client, admin, "long", 3600)
        items = client.get("/api/admin/tokens", headers=admin).json()["items"]
        current = next(item for item in items if item["current"])
        other = next(item for item in items if item["kind"] == "admin" and not item["current"])
        _error(
            client.delete(f"/api/admin/tokens/{current['id']}", headers=admin), 400, "VALIDATION"
        )
        _no_store(client.delete(f"/api/admin/tokens/{other['id']}", headers=admin), 204)
        _error(client.get("/api/admin/tokens", headers=other_admin), 401, "ADMIN_AUTH_REQUIRED")

        stamp[0] += 11
        response = client.post("/api/settings/unlock", json={"token": short})
        _no_store(response, 200)
        assert response.json() == {"token": short, "expires_in": 49}
        _no_store(client.post("/api/settings/lock", headers=_bearer(long)), 204)
        _error(
            client.post("/api/settings/unlock", json={"token": long}), 401, "LLM_PASSWORD_REQUIRED"
        )
        assert client.get("/api/settings/models", headers=plain_session).status_code == 200
        stamp[0] += 49
        _error(
            client.post("/api/settings/unlock", json={"token": short}), 401, "LLM_PASSWORD_REQUIRED"
        )
        assert {
            item["kind"] for item in client.get("/api/admin/tokens", headers=admin).json()["items"]
        } == {"admin", "session"}

        other_admin = _login(client)
        third_admin = _login(client)
        retained = _issue(client, admin, "retained", 3600)
        revoked = _issue(client, admin, "revoked by ID", 3600)
        items = client.get("/api/admin/tokens", headers=admin).json()["items"]
        revoked_id = next(item["id"] for item in items if item["name"] == "revoked by ID")
        _no_store(client.delete(f"/api/admin/tokens/{revoked_id}", headers=admin), 204)
        _error(
            client.post("/api/settings/unlock", json={"token": revoked}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        assert client.get("/api/settings/models", headers=_bearer(retained)).status_code == 200
        _no_store(client.delete("/api/admin/tokens", headers=admin), 204)
        assert client.get("/api/admin/tokens", headers=admin).json()["items"] == [current]
        for headers in (other_admin, third_admin):
            _error(client.post("/api/admin/logout", headers=headers), 401, "ADMIN_AUTH_REQUIRED")
        for headers in (plain_session, _bearer(retained), _bearer(revoked), _bearer(long)):
            assert client.get("/api/settings/models", headers=headers).status_code == 401
        fresh_admin = _login(client)
        _no_store(client.post("/api/admin/logout", headers=fresh_admin), 204)
        _error(client.get("/api/admin/tokens", headers=fresh_admin), 401, "ADMIN_AUTH_REQUIRED")
        stamp[0] += 60
        _error(client.get("/api/admin/tokens", headers=admin), 401, "ADMIN_AUTH_REQUIRED")


def test_admin_reset_persists_and_old_tokens_stay_revoked(tmp_path: Path):
    settings = make_test_settings(
        tmp_path,
        llm_password=SHARED_PASSWORD,
        admin_password=ADMIN_PASSWORD,
        password_management=True,
    )
    reset_password = "00123456"
    with TestClient(create_app(settings)) as client:
        admin = _login(client)
        issued = _issue(client, admin)
        session = unlock_headers(client, SHARED_PASSWORD)
        _error(
            client.put(
                "/api/admin/password", headers=session, json={"new_password": reset_password}
            ),
            401,
            "ADMIN_AUTH_REQUIRED",
        )
        _error(
            client.put("/api/admin/password", headers=admin, json={"new_password": ADMIN_PASSWORD}),
            422,
            "VALIDATION",
        )
        _no_store(
            client.put("/api/admin/password", headers=admin, json={"new_password": reset_password}),
            204,
        )
        assert stat.S_IMODE(settings.llm_password_file.stat().st_mode) == 0o600
        assert reset_password not in settings.llm_password_file.read_text()
        assert client.get("/api/admin/tokens", headers=admin).json()["items"][0]["current"]
        _error(
            client.post("/api/settings/unlock", json={"password": SHARED_PASSWORD}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        assert client.get("/api/settings/models", headers=session).status_code == 401
        _error(
            client.post("/api/settings/unlock", json={"token": issued}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )

        _no_store(
            client.put(
                "/api/admin/password", headers=admin, json={"new_password": SHARED_PASSWORD}
            ),
            204,
        )
        assert client.get("/api/settings/models", headers=session).status_code == 401
        _error(
            client.post("/api/settings/unlock", json={"token": issued}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        _no_store(
            client.put("/api/admin/password", headers=admin, json={"new_password": reset_password}),
            204,
        )
        issued_after_reset = _issue(client, admin)
        session_after_reset = unlock_headers(client, reset_password)

    with TestClient(create_app(settings)) as client:
        _error(client.get("/api/admin/tokens", headers=admin), 401, "ADMIN_AUTH_REQUIRED")
        _error(
            client.post("/api/settings/unlock", json={"token": issued_after_reset}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        assert client.get("/api/settings/models", headers=session_after_reset).status_code == 401
        assert (
            client.get(
                "/api/settings/models", headers=unlock_headers(client, reset_password)
            ).status_code
            == 200
        )
        assert client.get("/api/admin/tokens", headers=_login(client)).status_code == 200

    with TestClient(create_app(replace(settings, admin_password=""))) as client:
        _error(client.get("/api/admin/tokens", headers=admin), 403, "ADMIN_DISABLED")
        assert client.get("/api/settings/provider").json()["password_management"] is True
        _no_store(
            client.put(
                "/api/settings/password",
                json={"current_password": reset_password, "new_password": "test-only-legacy"},
            ),
            204,
        )


@pytest.mark.parametrize(
    ("provider", "password", "mode", "status", "code"),
    [
        ("mock", "", "open", 400, "VALIDATION"),
        ("openai_compat", "", "disabled", 403, "LLM_DISABLED"),
    ],
)
def test_admin_cannot_issue_outside_password_mode(
    tmp_path: Path,
    provider: str,
    password: str,
    mode: str,
    status: int,
    code: str,
):
    settings = make_test_settings(
        tmp_path,
        provider=provider,
        llm_password=password,
        admin_password=ADMIN_PASSWORD,
    )
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/settings/provider").json()["llm_access"] == mode
        admin = _login(client)
        _error(
            client.post(
                "/api/admin/tokens", headers=admin, json={"name": "temp", "ttl_seconds": 60}
            ),
            status,
            code,
        )
        _error(
            client.put(
                "/api/admin/password", headers=admin, json={"new_password": SHARED_PASSWORD}
            ),
            403,
            "PASSWORD_MANAGEMENT_DISABLED",
        )
        assert client.get("/api/settings/models", headers=admin).status_code == (
            401 if mode == "open" else 403
        )


def test_admin_and_model_lockouts_are_independent(tmp_path: Path):
    stamp = [1_800_000_000.0]
    settings = make_test_settings(
        tmp_path,
        llm_password=SHARED_PASSWORD,
        admin_password=ADMIN_PASSWORD,
    )
    app = create_app(settings)
    app.state.llm_access = LlmAccessManager(time_fn=lambda: stamp[0])
    with TestClient(app) as client:
        for _ in range(5):
            _error(
                client.post(
                    "/api/admin/login", json={"username": "wrong", "password": ADMIN_PASSWORD}
                ),
                401,
                "ADMIN_AUTH_REQUIRED",
            )
        throttled = client.post(
            "/api/admin/login", json={"username": "admin", "password": ADMIN_PASSWORD}
        )
        _error(throttled, 429, "RATE_LIMITED")
        assert throttled.headers["retry-after"] == "60"
        assert ADMIN_PASSWORD not in throttled.text
        unlock_headers(client, SHARED_PASSWORD)
        for _ in range(5):
            _error(
                client.post("/api/settings/unlock", json={"token": "pbllm_test-only-invalid"}),
                401,
                "LLM_PASSWORD_REQUIRED",
            )
        _error(
            client.post("/api/settings/unlock", json={"password": SHARED_PASSWORD}),
            429,
            "RATE_LIMITED",
        )
        stamp[0] += 61
        _login(client)
        unlock_headers(client, SHARED_PASSWORD)


def test_admin_payload_validation_and_bounded_allowlist(tmp_path: Path):
    app = create_app(
        make_test_settings(tmp_path, llm_password=SHARED_PASSWORD, admin_password=ADMIN_PASSWORD)
    )
    app.state.llm_access = LlmAccessManager(max_active_tokens=2)
    with TestClient(app) as client:
        admin = _login(client)
        for name, ttl in (
            ("", 60),
            ("a" * 65, 60),
            ("a", 59),
            ("a", 86401),
            ("a", True),
            ("a", "60"),
        ):
            _error(
                client.post(
                    "/api/admin/tokens", headers=admin, json={"name": name, "ttl_seconds": ttl}
                ),
                422,
                "VALIDATION",
            )
        sent = "virtual-password-" * 40
        invalid = client.post("/api/admin/login", json={"username": "admin", "password": sent})
        _error(invalid, 422, "VALIDATION")
        assert sent not in invalid.text
        _error(
            client.post("/api/settings/unlock", json={"password": SHARED_PASSWORD, "token": ""}),
            422,
            "VALIDATION",
        )
        first = _issue(client, admin, "first")
        second = _issue(client, admin, "a" * 64)
        assert len(client.get("/api/admin/tokens", headers=admin).json()["items"]) == 2
        _error(
            client.post("/api/settings/unlock", json={"token": first}), 401, "LLM_PASSWORD_REQUIRED"
        )
        assert client.get("/api/settings/models", headers=_bearer(second)).status_code == 200


def test_admin_disabled_by_default_and_equal_credentials_fail_closed(tmp_path: Path):
    settings = make_test_settings(tmp_path, llm_password=SHARED_PASSWORD)
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/settings/provider").json()["admin_enabled"] is False
        _error(
            client.post(
                "/api/admin/login", json={"username": "admin", "password": SHARED_PASSWORD}
            ),
            403,
            "ADMIN_DISABLED",
        )
    with TestClient(create_app(replace(settings, admin_password=SHARED_PASSWORD))) as client:
        _error(
            client.post(
                "/api/admin/login", json={"username": "admin", "password": SHARED_PASSWORD}
            ),
            401,
            "ADMIN_AUTH_REQUIRED",
        )
        unlock_headers(client, SHARED_PASSWORD)


def test_disabled_tokens_stay_revoked_after_provider_settings_are_restored(tmp_path: Path):
    settings = make_test_settings(
        tmp_path,
        llm_password=SHARED_PASSWORD,
        admin_password=ADMIN_PASSWORD,
    )
    with TestClient(create_app(settings)) as client:
        admin = _login(client)
        issued = _issue(client, admin)
        session = unlock_headers(client, SHARED_PASSWORD)
        assert (
            client.post(
                "/api/_test/set-provider",
                json={"provider": "openai_compat", "llm_password": "", "admin_password": ""},
            ).status_code
            == 200
        )
        _error(client.get("/api/admin/tokens", headers=admin), 403, "ADMIN_DISABLED")
        _error(client.post("/api/settings/unlock", json={"token": issued}), 403, "LLM_DISABLED")

        assert (
            client.post(
                "/api/_test/set-provider",
                json={"llm_password": SHARED_PASSWORD, "admin_password": ADMIN_PASSWORD},
            ).status_code
            == 200
        )
        _error(client.get("/api/admin/tokens", headers=admin), 401, "ADMIN_AUTH_REQUIRED")
        _error(
            client.post("/api/settings/unlock", json={"token": issued}),
            401,
            "LLM_PASSWORD_REQUIRED",
        )
        assert client.get("/api/settings/models", headers=session).status_code == 401
        assert client.get("/api/admin/tokens", headers=_login(client)).status_code == 200
