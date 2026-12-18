"""Independent password-gate access module for LLM endpoints with signed tokens,
token invalidation, and failure rate throttling.

Credentials (passwords, raw tokens, and ephemeral signing keys) are kept strictly
in process memory and are never persisted to SQLite or logged.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import math
import secrets
import threading
import time
from typing import Any, Callable, Literal

from fastapi import Request

from app.config import Settings
from app.errors import AppError

logger = logging.getLogger("paperbridge.security")

LlmAccessMode = Literal["open", "password", "disabled"]

_MAX_TRACKED_CLIENTS = 4096
_MAX_REVOKED_JTIS = 4096
_CLOCK_SKEW_SEC = 30.0


def resolve_llm_access_mode(settings: Settings) -> LlmAccessMode:
    """Compute effective LLM access mode:
    - mock without PB_LLM_PASSWORD -> 'open'
    - mock or non-mock with PB_LLM_PASSWORD -> 'password'
    - non-mock without PB_LLM_PASSWORD -> 'disabled'
    """
    provider = settings.provider.strip().lower()
    has_password = bool(settings.llm_password)
    if provider == "mock":
        return "password" if has_password else "open"
    return "password" if has_password else "disabled"


def ensure_llm_enabled(settings: Settings) -> LlmAccessMode:
    """Raise 403 LLM_DISABLED when a non-mock provider is active without PB_LLM_PASSWORD."""
    mode = resolve_llm_access_mode(settings)
    if mode == "disabled":
        raise AppError(
            "LLM_DISABLED",
            "服务端未配置访问密码，当前模型功能已禁用。",
            status_code=403,
        )
    return mode


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


class LlmAccessManager:
    """Manages password unlock, HMAC-SHA256 short-lived tokens, invalidation, and throttling."""

    def __init__(
        self,
        *,
        token_ttl_sec: int = 1800,
        max_failures: int = 5,
        window_sec: float = 60.0,
        lockout_sec: float = 60.0,
        time_fn: Callable[[], float] = time.time,
        trust_proxy: bool = False,
    ) -> None:
        self._signing_key: bytes = secrets.token_bytes(32)
        self._token_ttl_sec = max(1, int(token_ttl_sec))
        self._max_failures = max(1, int(max_failures))
        self._window_sec = max(1.0, float(window_sec))
        self._lockout_sec = max(1.0, float(lockout_sec))
        self._time_fn = time_fn
        self._trust_proxy = trust_proxy

        self._lock = threading.Lock()
        self._epoch = 0
        self._revoked_jtis: dict[str, float] = {}
        self._failures: dict[str, list[float]] = {}
        self._lockouts: dict[str, float] = {}

    def _password_tag(self, password: str) -> str:
        """Return a keyed truncated digest binding tokens to the current server password."""
        return hmac.new(
            self._signing_key,
            b"pb-pwd-tag:" + password.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()[:24]

    @staticmethod
    def _verify_password(submitted: str, expected: str) -> bool:
        if not submitted or not expected:
            return False
        # Compare SHA-256 digests in constant time so password length is not leaked.
        sub_digest = hashlib.sha256(submitted.encode("utf-8")).digest()
        exp_digest = hashlib.sha256(expected.encode("utf-8")).digest()
        return hmac.compare_digest(sub_digest, exp_digest)

    def _prune_locked(self, now_ts: float) -> None:
        expired_jtis = [jti for jti, exp in self._revoked_jtis.items() if exp <= now_ts]
        for jti in expired_jtis:
            self._revoked_jtis.pop(jti, None)

        expired_locks = [k for k, until in self._lockouts.items() if until <= now_ts]
        for k in expired_locks:
            self._lockouts.pop(k, None)

        cutoff = now_ts - self._window_sec
        stale_clients: list[str] = []
        for client_key, stamps in self._failures.items():
            fresh = [t for t in stamps if t > cutoff]
            if fresh:
                self._failures[client_key] = fresh
            else:
                stale_clients.append(client_key)
        for k in stale_clients:
            self._failures.pop(k, None)

        if len(self._failures) > _MAX_TRACKED_CLIENTS:
            excess = len(self._failures) - _MAX_TRACKED_CLIENTS
            for k in list(self._failures.keys())[:excess]:
                self._failures.pop(k, None)
        if len(self._lockouts) > _MAX_TRACKED_CLIENTS:
            excess = len(self._lockouts) - _MAX_TRACKED_CLIENTS
            for k in list(self._lockouts.keys())[:excess]:
                self._lockouts.pop(k, None)
        if len(self._revoked_jtis) > _MAX_REVOKED_JTIS:
            excess = len(self._revoked_jtis) - _MAX_REVOKED_JTIS
            for k in list(self._revoked_jtis.keys())[:excess]:
                self._revoked_jtis.pop(k, None)

    def client_key_from_request(self, request: Request) -> str:
        if self._trust_proxy:
            xff = request.headers.get("x-forwarded-for", "")
            first_ip = xff.split(",")[0].strip() if xff else ""
            if first_ip:
                return first_ip[:64]
        if request.client and request.client.host:
            return request.client.host[:64]
        return "unknown"

    def _sign_payload(self, payload: dict[str, Any]) -> str:
        raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        body_b64 = _b64url_encode(raw)
        sig = hmac.new(self._signing_key, body_b64.encode("ascii"), hashlib.sha256).digest()
        return f"{body_b64}.{_b64url_encode(sig)}"

    def _decode_and_verify_signature(self, token: str) -> dict[str, Any] | None:
        if not token or "." not in token:
            return None
        parts = token.split(".")
        if len(parts) != 2:
            return None
        body_b64, sig_b64 = parts
        if not body_b64 or not sig_b64:
            return None
        try:
            provided_sig = _b64url_decode(sig_b64)
            expected_sig = hmac.new(
                self._signing_key, body_b64.encode("ascii"), hashlib.sha256
            ).digest()
            if not hmac.compare_digest(provided_sig, expected_sig):
                return None
            payload = json.loads(_b64url_decode(body_b64).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return None
        if not isinstance(payload, dict):
            return None
        return payload

    def unlock(self, password: str, settings: Settings, client_key: str) -> tuple[str, int]:
        """Validate password with rate limiting and return (signed_token, expires_in_sec)."""
        mode = ensure_llm_enabled(settings)
        if mode == "open":
            raise AppError(
                "VALIDATION",
                "当前处于免密演示模式，无需解锁。",
                status_code=400,
            )

        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)

            locked_until = self._lockouts.get(client_key)
            if locked_until is not None and locked_until > now_ts:
                retry_after = max(1, math.ceil(locked_until - now_ts))
                raise AppError(
                    "RATE_LIMITED",
                    "密码尝试过于频繁，请稍后再试。",
                    status_code=429,
                    details={"retry_after": retry_after},
                    headers={"Retry-After": str(retry_after)},
                )

            if not self._verify_password(password, settings.llm_password):
                stamps = self._failures.setdefault(client_key, [])
                stamps = [t for t in stamps if (now_ts - t) < self._window_sec]
                stamps.append(now_ts)
                self._failures[client_key] = stamps
                if len(stamps) >= self._max_failures:
                    self._lockouts[client_key] = now_ts + self._lockout_sec
                    self._failures.pop(client_key, None)
                    logger.warning("event=llm_unlock_throttled client=%s", client_key)
                else:
                    logger.info("event=llm_unlock_failed client=%s", client_key)
                raise AppError(
                    "LLM_PASSWORD_REQUIRED",
                    "访问密码错误，请重新输入。",
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )

            self._failures.pop(client_key, None)
            self._lockouts.pop(client_key, None)

            ttl = max(1, int(settings.llm_token_ttl_sec or self._token_ttl_sec))
            payload = {
                "v": 1,
                "iat": int(now_ts),
                "exp": round(now_ts + ttl, 3),
                "jti": secrets.token_urlsafe(12),
                "ep": self._epoch,
                "pt": self._password_tag(settings.llm_password),
            }
            token = self._sign_payload(payload)
            logger.info("event=llm_unlock_succeeded client=%s ttl=%d", client_key, ttl)
            return token, ttl

    def verify_token(self, token: str, settings: Settings) -> dict[str, Any]:
        """Verify a Bearer token against signature, expiry, epoch, password tag, and revocations."""
        payload = self._decode_and_verify_signature(token)
        if payload is None:
            raise AppError(
                "LLM_PASSWORD_REQUIRED",
                "访问令牌无效或已过期，请重新输入密码。",
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )

        version = payload.get("v")
        iat = payload.get("iat")
        exp = payload.get("exp")
        jti = payload.get("jti")
        ep = payload.get("ep")
        pt = payload.get("pt")

        now_ts = self._time_fn()
        valid_claims = (
            version == 1
            and isinstance(iat, (int, float))
            and isinstance(exp, (int, float))
            and isinstance(jti, str)
            and bool(jti)
            and isinstance(ep, int)
            and isinstance(pt, str)
            and exp > now_ts
            and iat <= now_ts + _CLOCK_SKEW_SEC
        )
        if not valid_claims:
            raise AppError(
                "LLM_PASSWORD_REQUIRED",
                "访问令牌无效或已过期，请重新输入密码。",
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )

        with self._lock:
            self._prune_locked(now_ts)
            expected_tag = self._password_tag(settings.llm_password)
            if (
                ep != self._epoch
                or jti in self._revoked_jtis
                or not hmac.compare_digest(pt, expected_tag)
            ):
                raise AppError(
                    "LLM_PASSWORD_REQUIRED",
                    "访问令牌已失效，请重新输入密码解锁。",
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )

        return payload

    def authorize_request(self, request: Request, settings: Settings) -> None:
        """Enforce LLM access policy on an incoming HTTP request."""
        mode = ensure_llm_enabled(settings)
        if mode == "open":
            return

        auth_header = request.headers.get("authorization", "").strip()
        scheme, _, token = auth_header.partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            raise AppError(
                "LLM_PASSWORD_REQUIRED",
                "需要输入访问密码解锁模型功能。",
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )
        self.verify_token(token.strip(), settings)

    def revoke_token(self, token: str) -> bool:
        """Explicitly invalidate a specific signed token before its natural expiration."""
        payload = self._decode_and_verify_signature(token)
        if payload is None:
            return False
        jti = payload.get("jti")
        exp = payload.get("exp")
        if not isinstance(jti, str) or not jti or not isinstance(exp, (int, float)):
            return False
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            if exp > now_ts:
                self._revoked_jtis[jti] = float(exp)
        return True

    def invalidate_all(self) -> None:
        """Immediately invalidate all previously issued tokens across the process."""
        with self._lock:
            self._epoch += 1
            self._revoked_jtis.clear()

    def reset(self) -> None:
        """Invalidate all tokens and clear failure throttling buckets (for test resets)."""
        with self._lock:
            self._epoch += 1
            self._revoked_jtis.clear()
            self._failures.clear()
            self._lockouts.clear()
