"""Independent password-gate and admin access module for LLM endpoints.

Supports shared-password sessions, admin-issued short-lived `pbllm_` tokens,
independent admin sessions, bounded in-memory active token allowlist,
token revocation, failure rate throttling, and optional persisted password hash.

Raw passwords, raw tokens, and ephemeral signing keys are never persisted to SQLite
or logged; persisted password changes store only a salted scrypt hash in PB_DATA_DIR.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import math
import os
import secrets
import stat
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Literal, NoReturn

from fastapi import Request

from app.clock import now
from app.config import Settings
from app.errors import AppError

logger = logging.getLogger("paperbridge.security")

LlmAccessMode = Literal["open", "password", "disabled"]
TokenKind = Literal["session", "issued", "admin"]

ISSUED_TOKEN_PREFIX = "pbllm_"
ADMIN_TOKEN_PREFIX = "pbadm_"

_MAX_TRACKED_CLIENTS = 4096
_MAX_ACTIVE_TOKENS = 4096
_CLOCK_SKEW_SEC = 30.0
_MIN_NEW_PASSWORD_LEN = 6
_MAX_NEW_PASSWORD_LEN = 128
_MIN_ISSUED_TTL_SEC = 60
_MAX_ISSUED_TTL_SEC = 86400
_MIN_TOKEN_NAME_LEN = 1
_MAX_TOKEN_NAME_LEN = 64
_LINEBREAK_CHARS = frozenset("\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029")
_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SCRYPT_MAXMEM = 32 * 1024 * 1024
_SALT_BYTES = 16
_MAX_PASSWORD_FILE_BYTES = 16 * 1024


@dataclass(frozen=True)
class ActiveTokenRecord:
    token_id: str
    name: str
    kind: TokenKind
    issued_at: float
    expires_at: float
    epoch: int
    state_tag: str


@dataclass(frozen=True)
class _PersistedPasswordRecord:
    n: int
    r: int
    p: int
    salt: bytes
    digest: bytes

    def tag_material(self) -> bytes:
        return (
            f"file:v1:scrypt:{self.n}:{self.r}:{self.p}:".encode("ascii")
            + self.salt
            + b":"
            + self.digest
        )


@dataclass(frozen=True)
class _PasswordState:
    source: Literal["none", "env", "file", "corrupted"]
    env_password: str = ""
    record: _PersistedPasswordRecord | None = None


def _constant_time_str_eq(submitted: str, expected: str) -> bool:
    try:
        sub_digest = hashlib.sha256(submitted.encode("utf-8")).digest()
        exp_digest = hashlib.sha256(expected.encode("utf-8")).digest()
    except UnicodeEncodeError:
        return False
    return hmac.compare_digest(sub_digest, exp_digest)


def _load_password_state(settings: Settings) -> _PasswordState:
    """Load effective password state from PB_DATA_DIR/llm_password.json or env fallback.

    If the persisted password file exists and is unreadable or invalid, return
    source='corrupted' and NEVER fall back to PB_LLM_PASSWORD or open mode.
    """
    path = settings.llm_password_file
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        if settings.llm_password:
            return _PasswordState(source="env", env_password=settings.llm_password)
        return _PasswordState(source="none")
    except OSError as exc:
        logger.error("event=llm_password_file_stat_failed errno=%s", exc.errno)
        return _PasswordState(source="corrupted")

    if not stat.S_ISREG(st.st_mode):
        logger.error("event=llm_password_file_corrupted reason=not_regular_file")
        return _PasswordState(source="corrupted")

    try:
        with open(path, "rb") as fp:
            raw = fp.read(_MAX_PASSWORD_FILE_BYTES + 1)
    except OSError as exc:
        logger.error("event=llm_password_file_read_failed errno=%s", exc.errno)
        return _PasswordState(source="corrupted")

    if len(raw) > _MAX_PASSWORD_FILE_BYTES:
        logger.error("event=llm_password_file_corrupted reason=file_too_large")
        return _PasswordState(source="corrupted")

    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        logger.error("event=llm_password_file_corrupted reason=invalid_json")
        return _PasswordState(source="corrupted")

    if not isinstance(data, dict):
        logger.error("event=llm_password_file_corrupted reason=invalid_root")
        return _PasswordState(source="corrupted")

    version = data.get("version")
    algorithm = data.get("algorithm")
    n = data.get("n")
    r = data.get("r")
    p = data.get("p")
    salt_b64 = data.get("salt")
    hash_b64 = data.get("hash")

    if (
        type(version) is not int
        or version != 1
        or algorithm != "scrypt"
        or type(n) is not int
        or type(r) is not int
        or type(p) is not int
        or not isinstance(salt_b64, str)
        or not isinstance(hash_b64, str)
    ):
        logger.error("event=llm_password_file_corrupted reason=invalid_schema")
        return _PasswordState(source="corrupted")

    if (
        n < 1024
        or n > 1048576
        or (n & (n - 1)) != 0
        or r < 1
        or r > 32
        or p < 1
        or p > 16
        or (128 * n * r * p) > _SCRYPT_MAXMEM
    ):
        logger.error("event=llm_password_file_corrupted reason=invalid_params")
        return _PasswordState(source="corrupted")

    try:
        salt = base64.b64decode(salt_b64.encode("ascii"), validate=True)
        digest = base64.b64decode(hash_b64.encode("ascii"), validate=True)
    except (ValueError, UnicodeEncodeError):
        logger.error("event=llm_password_file_corrupted reason=invalid_encoding")
        return _PasswordState(source="corrupted")

    if len(salt) < 16 or len(salt) > 128 or len(digest) != _SCRYPT_DKLEN:
        logger.error("event=llm_password_file_corrupted reason=invalid_lengths")
        return _PasswordState(source="corrupted")

    return _PasswordState(
        source="file",
        record=_PersistedPasswordRecord(n=n, r=r, p=p, salt=salt, digest=digest),
    )


def _verify_password_against_state(submitted: str, state: _PasswordState) -> bool:
    if not submitted:
        return False
    if state.source == "env":
        if not state.env_password:
            return False
        return _constant_time_str_eq(submitted, state.env_password)
    if state.source == "file" and state.record is not None:
        try:
            submitted_bytes = submitted.encode("utf-8")
        except UnicodeEncodeError:
            return False
        rec = state.record
        derived = hashlib.scrypt(
            submitted_bytes,
            salt=rec.salt,
            n=rec.n,
            r=rec.r,
            p=rec.p,
            maxmem=_SCRYPT_MAXMEM,
            dklen=len(rec.digest),
        )
        return hmac.compare_digest(derived, rec.digest)
    return False


def validate_new_password(new_password: str) -> None:
    """Validate new shared password policy without echoing raw input."""
    if not isinstance(new_password, str):
        raise AppError("VALIDATION", "新密码格式不合法。", status_code=422)
    if any(ch in _LINEBREAK_CHARS for ch in new_password):
        raise AppError("VALIDATION", "新密码不能包含换行符。", status_code=422)
    if new_password != new_password.strip():
        raise AppError("VALIDATION", "新密码首尾不能包含空白字符。", status_code=422)
    if len(new_password) < _MIN_NEW_PASSWORD_LEN or len(new_password) > _MAX_NEW_PASSWORD_LEN:
        raise AppError("VALIDATION", "新密码长度须为 6 到 128 个字符。", status_code=422)
    try:
        new_password.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise AppError("VALIDATION", "新密码包含不支持的字符。", status_code=422) from exc


def validate_token_name(name: str) -> str:
    """Validate issued token display name (1..64 chars after trim, no control/linebreaks)."""
    if not isinstance(name, str):
        raise AppError("VALIDATION", "令牌名称格式不合法。", status_code=422)
    if any(ch in _LINEBREAK_CHARS or ord(ch) < 32 for ch in name):
        raise AppError("VALIDATION", "令牌名称不能包含换行或控制字符。", status_code=422)
    cleaned = name.strip()
    if len(cleaned) < _MIN_TOKEN_NAME_LEN or len(cleaned) > _MAX_TOKEN_NAME_LEN:
        raise AppError("VALIDATION", "令牌名称长度须为 1 到 64 个字符。", status_code=422)
    try:
        cleaned.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise AppError("VALIDATION", "令牌名称包含不支持的字符。", status_code=422) from exc
    return cleaned


def validate_issued_ttl(ttl_seconds: Any) -> int:
    """Validate issued token TTL in seconds (60..86400)."""
    if type(ttl_seconds) is not int:
        raise AppError("VALIDATION", "令牌有效期须为整数秒。", status_code=422)
    if ttl_seconds < _MIN_ISSUED_TTL_SEC or ttl_seconds > _MAX_ISSUED_TTL_SEC:
        raise AppError("VALIDATION", "令牌有效期须在 60 到 86400 秒之间。", status_code=422)
    return ttl_seconds


def _build_persisted_password_bytes(new_password: str) -> bytes:
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = hashlib.scrypt(
        new_password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        maxmem=_SCRYPT_MAXMEM,
        dklen=_SCRYPT_DKLEN,
    )
    payload = {
        "version": 1,
        "algorithm": "scrypt",
        "n": _SCRYPT_N,
        "r": _SCRYPT_R,
        "p": _SCRYPT_P,
        "salt": base64.b64encode(salt).decode("ascii"),
        "hash": base64.b64encode(digest).decode("ascii"),
        "updated_at": now(),
    }
    return (json.dumps(payload, indent=2) + "\n").encode("utf-8")


def _write_password_file_atomic(target_path: Path, raw_bytes: bytes) -> None:
    """Persist salted password hash with 0600 permissions via temp file + os.replace."""
    parent = target_path.parent
    parent.mkdir(parents=True, exist_ok=True)
    tmp_path = parent / f".{target_path.name}.{secrets.token_hex(8)}.tmp"
    fd: int | None = None
    try:
        fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        if hasattr(os, "fchmod"):
            os.fchmod(fd, 0o600)
        view = memoryview(raw_bytes)
        written = 0
        while written < len(raw_bytes):
            n = os.write(fd, view[written:])
            if n <= 0:
                raise OSError("Short write while persisting password file")
            written += n
        os.fsync(fd)
        os.close(fd)
        fd = None
        os.replace(tmp_path, target_path)
        if hasattr(os, "O_RDONLY"):
            try:
                dir_fd = os.open(parent, os.O_RDONLY)
                try:
                    os.fsync(dir_fd)
                finally:
                    os.close(dir_fd)
            except OSError:
                pass
    except BaseException:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def is_admin_enabled(settings: Settings) -> bool:
    """Return True only when PB_ADMIN_PASSWORD is explicitly configured."""
    return bool(settings.admin_password)


def ensure_admin_enabled(settings: Settings) -> None:
    """Raise 403 ADMIN_DISABLED when PB_ADMIN_PASSWORD is not configured."""
    if not is_admin_enabled(settings):
        raise AppError(
            "ADMIN_DISABLED",
            "服务端未启用独立管理员后台（需配置 PB_ADMIN_PASSWORD）。",
            status_code=403,
        )


def is_password_store_corrupted(settings: Settings) -> bool:
    """Return True when PB_DATA_DIR/llm_password.json exists but is unreadable or invalid."""
    return _load_password_state(settings).source == "corrupted"


def resolve_llm_access_mode(settings: Settings) -> LlmAccessMode:
    """Compute effective LLM access mode:
    - corrupted persisted password file -> 'disabled' (never falls back)
    - mock without configured password -> 'open'
    - mock or non-mock with configured password -> 'password'
    - non-mock without configured password -> 'disabled'
    """
    state = _load_password_state(settings)
    if state.source == "corrupted":
        return "disabled"
    has_password = state.source in ("env", "file")
    provider = settings.provider.strip().lower()
    if provider == "mock":
        return "password" if has_password else "open"
    return "password" if has_password else "disabled"


def can_manage_password(settings: Settings) -> bool:
    """Return True only when legacy self-service password management is enabled.

    When PB_ADMIN_PASSWORD is configured, legacy password management is disabled
    so shared password changes happen exclusively through the admin endpoint.
    """
    if is_admin_enabled(settings):
        return False
    if not settings.password_management:
        return False
    state = _load_password_state(settings)
    return state.source in ("env", "file")


def ensure_llm_enabled(settings: Settings) -> LlmAccessMode:
    """Raise 403 LLM_DISABLED when LLM access is disabled (missing password or corrupted store)."""
    state = _load_password_state(settings)
    if state.source == "corrupted":
        raise AppError(
            "LLM_DISABLED",
            "访问密码存储文件已损坏，当前模型功能已禁用，请联系管理员按恢复指引处理。",
            status_code=403,
        )
    provider = settings.provider.strip().lower()
    has_password = state.source in ("env", "file")
    if provider != "mock" and not has_password:
        raise AppError(
            "LLM_DISABLED",
            "服务端未配置访问密码，当前模型功能已禁用。",
            status_code=403,
        )
    return "password" if has_password else "open"


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "").strip()
    scheme, _, token = auth_header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def _admin_auth_error() -> AppError:
    return AppError(
        "ADMIN_AUTH_REQUIRED",
        "管理员会话无效或已过期，请重新登录。",
        status_code=401,
        headers={"WWW-Authenticate": "Bearer"},
    )


class _ClientRateLimiter:
    """Bounded per-client sliding-window failure throttle (invoked under parent lock)."""

    def __init__(self, *, max_failures: int, window_sec: float, lockout_sec: float) -> None:
        self._max_failures = max(1, int(max_failures))
        self._window_sec = max(1.0, float(window_sec))
        self._lockout_sec = max(1.0, float(lockout_sec))
        self._failures: dict[str, list[float]] = {}
        self._lockouts: dict[str, float] = {}

    def check_locked_out(self, client_key: str, now_ts: float) -> None:
        locked_until = self._lockouts.get(client_key)
        if locked_until is not None and locked_until > now_ts:
            retry_after = max(1, math.ceil(locked_until - now_ts))
            raise AppError(
                "RATE_LIMITED",
                "尝试过于频繁，请稍后再试。",
                status_code=429,
                details={"retry_after": retry_after},
                headers={"Retry-After": str(retry_after)},
            )

    def record_failure(
        self,
        client_key: str,
        now_ts: float,
        *,
        event_prefix: str,
        error_code: str,
        message: str,
    ) -> NoReturn:
        stamps = self._failures.setdefault(client_key, [])
        stamps = [t for t in stamps if (now_ts - t) < self._window_sec]
        stamps.append(now_ts)
        self._failures[client_key] = stamps
        if len(stamps) >= self._max_failures:
            self._lockouts[client_key] = now_ts + self._lockout_sec
            self._failures.pop(client_key, None)
            logger.warning("event=%s_throttled", event_prefix)
        else:
            logger.info("event=%s_failed", event_prefix)
        raise AppError(
            error_code,
            message,
            status_code=401,
            headers={"WWW-Authenticate": "Bearer"},
        )

    def clear_client(self, client_key: str) -> None:
        self._failures.pop(client_key, None)
        self._lockouts.pop(client_key, None)

    def prune(self, now_ts: float) -> None:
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

    def reset(self) -> None:
        self._failures.clear()
        self._lockouts.clear()


class LlmAccessManager:
    """Manages LLM access tokens, admin sessions, bounded allowlist, revocation, and throttling."""

    def __init__(
        self,
        *,
        token_ttl_sec: int = 1800,
        admin_token_ttl_sec: int = 1800,
        max_failures: int = 5,
        window_sec: float = 60.0,
        lockout_sec: float = 60.0,
        max_active_tokens: int = _MAX_ACTIVE_TOKENS,
        time_fn: Callable[[], float] = time.time,
        trust_proxy: bool = False,
    ) -> None:
        self._signing_key: bytes = secrets.token_bytes(32)
        self._token_ttl_sec = max(1, int(token_ttl_sec))
        self._admin_token_ttl_sec = max(1, int(admin_token_ttl_sec))
        self._max_active_tokens = max(1, int(max_active_tokens))
        self._time_fn = time_fn
        self._trust_proxy = trust_proxy

        self._lock = threading.Lock()
        self._llm_epoch = 0
        self._admin_epoch = 0
        self._active_tokens: dict[str, ActiveTokenRecord] = {}
        self._llm_limiter = _ClientRateLimiter(
            max_failures=max_failures,
            window_sec=window_sec,
            lockout_sec=lockout_sec,
        )
        self._admin_limiter = _ClientRateLimiter(
            max_failures=max_failures,
            window_sec=window_sec,
            lockout_sec=lockout_sec,
        )

    def _state_tag(self, state: _PasswordState) -> str:
        """Return a keyed truncated digest binding model tokens to the active password state."""
        if state.source == "env":
            material = b"env:" + state.env_password.encode("utf-8")
        elif state.source == "file" and state.record is not None:
            material = state.record.tag_material()
        else:
            material = b"none"
        return hmac.new(
            self._signing_key,
            b"pb-pwd-tag:" + material,
            hashlib.sha256,
        ).hexdigest()[:24]

    def _admin_state_tag(self, settings: Settings) -> str:
        """Return a keyed truncated digest binding admin tokens to active admin credentials."""
        if not settings.admin_password:
            material = b"disabled"
        else:
            material = (
                settings.admin_username.encode("utf-8")
                + b"\x00"
                + settings.admin_password.encode("utf-8")
            )
        return hmac.new(
            self._signing_key,
            b"pb-admin-tag:" + material,
            hashlib.sha256,
        ).hexdigest()[:24]

    def _prune_locked(self, now_ts: float) -> None:
        expired_ids = [
            tid for tid, entry in self._active_tokens.items() if entry.expires_at <= now_ts
        ]
        for tid in expired_ids:
            self._active_tokens.pop(tid, None)
        self._llm_limiter.prune(now_ts)
        self._admin_limiter.prune(now_ts)

    def _register_token_locked(
        self,
        entry: ActiveTokenRecord,
        now_ts: float,
        *,
        protected_id: str | None = None,
    ) -> None:
        self._prune_locked(now_ts)
        while len(self._active_tokens) >= self._max_active_tokens:
            victim_id: str | None = None
            for tid, existing in self._active_tokens.items():
                if tid != protected_id and existing.kind != "admin":
                    victim_id = tid
                    break
            if victim_id is None:
                for tid in self._active_tokens:
                    if tid != protected_id:
                        victim_id = tid
                        break
            if victim_id is None:
                raise AppError(
                    "TOKEN_CAPACITY_EXCEEDED",
                    "当前有效令牌数量已达上限，请先撤销部分旧令牌后再试。",
                    status_code=429,
                )
            self._active_tokens.pop(victim_id, None)
        self._active_tokens[entry.token_id] = entry

    def _invalidate_llm_tokens_locked(self) -> None:
        self._llm_epoch += 1
        model_ids = [
            tid
            for tid, entry in self._active_tokens.items()
            if entry.kind in ("session", "issued")
        ]
        for tid in model_ids:
            self._active_tokens.pop(tid, None)

    def _invalidate_admin_tokens_locked(self) -> None:
        self._admin_epoch += 1
        admin_ids = [
            tid for tid, entry in self._active_tokens.items() if entry.kind == "admin"
        ]
        for tid in admin_ids:
            self._active_tokens.pop(tid, None)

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

    def _sign_token(self, payload: dict[str, Any], kind: TokenKind) -> str:
        signed = self._sign_payload(payload)
        if kind == "issued":
            return f"{ISSUED_TOKEN_PREFIX}{signed}"
        if kind == "admin":
            return f"{ADMIN_TOKEN_PREFIX}{signed}"
        return signed

    def _decode_and_verify_signature(self, raw_token: str) -> dict[str, Any] | None:
        if not raw_token or "." not in raw_token:
            return None
        parts = raw_token.split(".")
        if len(parts) != 2:
            return None
        body_b64, sig_b64 = parts
        if not body_b64 or not sig_b64:
            return None
        try:
            expected_sig = hmac.new(
                self._signing_key, body_b64.encode("ascii"), hashlib.sha256
            ).digest()
            if not hmac.compare_digest(sig_b64, _b64url_encode(expected_sig)):
                return None
            payload = json.loads(_b64url_decode(body_b64).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return None
        if not isinstance(payload, dict):
            return None
        return payload

    def _decode_typed_token(
        self,
        token: str,
        *,
        expected_kinds: tuple[TokenKind, ...],
        now_ts: float,
    ) -> tuple[TokenKind, dict[str, Any]] | None:
        if not token:
            return None
        if token.startswith(ISSUED_TOKEN_PREFIX):
            prefix_kind: TokenKind = "issued"
            raw_token = token[len(ISSUED_TOKEN_PREFIX) :]
        elif token.startswith(ADMIN_TOKEN_PREFIX):
            prefix_kind = "admin"
            raw_token = token[len(ADMIN_TOKEN_PREFIX) :]
        else:
            prefix_kind = "session"
            raw_token = token

        if prefix_kind not in expected_kinds:
            return None

        payload = self._decode_and_verify_signature(raw_token)
        if payload is None:
            return None

        version = payload.get("v")
        kind = payload.get("k")
        iat = payload.get("iat")
        exp = payload.get("exp")
        jti = payload.get("jti")
        ep = payload.get("ep")
        pt = payload.get("pt")

        valid_claims = (
            version == 1
            and kind == prefix_kind
            and isinstance(iat, (int, float))
            and isinstance(exp, (int, float))
            and isinstance(jti, str)
            and bool(jti)
            and type(ep) is int
            and isinstance(pt, str)
            and exp > now_ts
            and iat <= now_ts + _CLOCK_SKEW_SEC
        )
        if not valid_claims:
            return None
        return prefix_kind, payload

    def _issue_model_token_locked(
        self,
        *,
        kind: Literal["session", "issued"],
        name: str,
        ttl: int,
        state: _PasswordState,
        now_ts: float,
        protected_id: str | None = None,
    ) -> str:
        jti = secrets.token_urlsafe(12)
        exp = round(now_ts + ttl, 3)
        tag = self._state_tag(state)
        payload = {
            "v": 1,
            "k": kind,
            "iat": int(now_ts),
            "exp": exp,
            "jti": jti,
            "ep": self._llm_epoch,
            "pt": tag,
        }
        entry = ActiveTokenRecord(
            token_id=jti,
            name=name,
            kind=kind,
            issued_at=float(now_ts),
            expires_at=exp,
            epoch=self._llm_epoch,
            state_tag=tag,
        )
        self._register_token_locked(entry, now_ts, protected_id=protected_id)
        return self._sign_token(payload, kind)

    def _verify_model_token_locked(
        self,
        token: str,
        settings: Settings,
        *,
        allowed_kinds: tuple[TokenKind, ...],
        now_ts: float,
    ) -> tuple[ActiveTokenRecord, dict[str, Any]] | None:
        decoded = self._decode_typed_token(token, expected_kinds=allowed_kinds, now_ts=now_ts)
        if decoded is None:
            return None
        kind, payload = decoded

        state = _load_password_state(settings)
        if state.source not in ("env", "file"):
            return None

        jti = payload["jti"]
        ep = payload["ep"]
        pt = payload["pt"]
        entry = self._active_tokens.get(jti)
        expected_tag = self._state_tag(state)
        if (
            entry is None
            or entry.kind != kind
            or entry.expires_at <= now_ts
            or ep != self._llm_epoch
            or entry.epoch != self._llm_epoch
            or not hmac.compare_digest(pt, expected_tag)
            or not hmac.compare_digest(entry.state_tag, expected_tag)
        ):
            return None
        return entry, payload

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
            state = _load_password_state(settings)
            if state.source == "corrupted":
                raise AppError(
                    "LLM_DISABLED",
                    "访问密码存储文件已损坏，当前模型功能已禁用，请联系管理员按恢复指引处理。",
                    status_code=403,
                )
            if state.source == "none":
                raise AppError(
                    "VALIDATION",
                    "当前处于免密演示模式，无需解锁。",
                    status_code=400,
                )

            self._llm_limiter.check_locked_out(client_key, now_ts)

            if not _verify_password_against_state(password, state):
                self._llm_limiter.record_failure(
                    client_key,
                    now_ts,
                    event_prefix="llm_unlock",
                    error_code="LLM_PASSWORD_REQUIRED",
                    message="访问密码错误，请重新输入。",
                )

            self._llm_limiter.clear_client(client_key)
            ttl = max(1, int(settings.llm_token_ttl_sec or self._token_ttl_sec))
            token = self._issue_model_token_locked(
                kind="session",
                name="密码解锁会话",
                ttl=ttl,
                state=state,
                now_ts=now_ts,
            )
            logger.info("event=llm_unlock_succeeded ttl=%d", ttl)
            return token, ttl

    def unlock_with_token(
        self, submitted_token: str, settings: Settings, client_key: str
    ) -> tuple[str, int]:
        """Validate an admin-issued pbllm_ token and return (same_token, remaining_expires_in)."""
        mode = ensure_llm_enabled(settings)
        if mode == "open":
            raise AppError(
                "VALIDATION",
                "当前处于免密演示模式，无需解锁。",
                status_code=400,
            )

        cleaned_token = submitted_token.strip() if isinstance(submitted_token, str) else ""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            state = _load_password_state(settings)
            if state.source == "corrupted":
                raise AppError(
                    "LLM_DISABLED",
                    "访问密码存储文件已损坏，当前模型功能已禁用，请联系管理员按恢复指引处理。",
                    status_code=403,
                )
            if state.source == "none":
                raise AppError(
                    "VALIDATION",
                    "当前处于免密演示模式，无需解锁。",
                    status_code=400,
                )

            self._llm_limiter.check_locked_out(client_key, now_ts)
            verified = self._verify_model_token_locked(
                cleaned_token,
                settings,
                allowed_kinds=("issued",),
                now_ts=now_ts,
            )
            if verified is None:
                self._llm_limiter.record_failure(
                    client_key,
                    now_ts,
                    event_prefix="llm_token_unlock",
                    error_code="LLM_PASSWORD_REQUIRED",
                    message="访问令牌无效或已过期，请重新输入。",
                )

            entry, _ = verified
            self._llm_limiter.clear_client(client_key)
            remaining = max(1, math.ceil(entry.expires_at - now_ts))
            logger.info("event=llm_token_unlock_succeeded ttl=%d", remaining)
            return cleaned_token, remaining

    def lock_request(self, request: Request, settings: Settings) -> None:
        """Revoke the caller's single model Bearer token on the server."""
        mode = ensure_llm_enabled(settings)
        if mode == "open":
            raise AppError(
                "VALIDATION",
                "当前处于免密演示模式，无需锁定。",
                status_code=400,
            )

        token = _extract_bearer_token(request)
        if token is None:
            raise AppError(
                "LLM_PASSWORD_REQUIRED",
                "需要提供有效的模型访问令牌。",
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )

        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            verified = self._verify_model_token_locked(
                token,
                settings,
                allowed_kinds=("session", "issued"),
                now_ts=now_ts,
            )
            if verified is None:
                raise AppError(
                    "LLM_PASSWORD_REQUIRED",
                    "访问令牌无效或已过期，请重新输入密码或令牌。",
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
            entry, _ = verified
            self._active_tokens.pop(entry.token_id, None)
            logger.info("event=llm_token_locked kind=%s", entry.kind)

    def change_password(
        self,
        current_password: str,
        new_password: str,
        settings: Settings,
        client_key: str,
    ) -> None:
        """Verify current password with shared throttling, persist new hash, and revoke model tokens."""
        if is_admin_enabled(settings):
            raise AppError(
                "PASSWORD_MANAGEMENT_DISABLED",
                "已启用独立管理员后台，请通过管理员后台修改共享密码。",
                status_code=403,
            )
        if not settings.password_management:
            raise AppError(
                "PASSWORD_MANAGEMENT_DISABLED",
                "服务端未启用页面修改密码功能（需设置 PB_PASSWORD_MANAGEMENT=1）。",
                status_code=403,
            )

        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            state = _load_password_state(settings)
            if state.source == "corrupted":
                raise AppError(
                    "LLM_DISABLED",
                    "访问密码存储文件已损坏，禁止通过接口修改密码，请联系管理员按恢复指引处理。",
                    status_code=403,
                )
            if state.source == "none":
                raise AppError(
                    "PASSWORD_MANAGEMENT_DISABLED",
                    "服务端尚未配置初始访问密码，不允许通过页面设置密码。",
                    status_code=403,
                )

            self._llm_limiter.check_locked_out(client_key, now_ts)
            validate_new_password(new_password)

            if not _verify_password_against_state(current_password, state):
                self._llm_limiter.record_failure(
                    client_key,
                    now_ts,
                    event_prefix="llm_password_change",
                    error_code="LLM_PASSWORD_REQUIRED",
                    message="当前访问密码错误，请重新输入。",
                )

            if new_password == current_password:
                raise AppError(
                    "VALIDATION",
                    "新密码不能与当前密码相同。",
                    status_code=422,
                )

            raw_bytes = _build_persisted_password_bytes(new_password)
            try:
                _write_password_file_atomic(settings.llm_password_file, raw_bytes)
            except OSError as exc:
                logger.error("event=llm_password_persist_failed errno=%s", exc.errno)
                raise AppError(
                    "PASSWORD_PERSIST_FAILED",
                    "保存新密码失败，请检查数据目录权限或磁盘空间。",
                    status_code=500,
                ) from exc

            self._llm_limiter.clear_client(client_key)
            self._invalidate_llm_tokens_locked()
            logger.info("event=llm_password_changed epoch=%d", self._llm_epoch)

    def verify_token(self, token: str, settings: Settings) -> dict[str, Any]:
        """Verify a model Bearer token against signature, expiry, allowlist, epoch, and password tag."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            verified = self._verify_model_token_locked(
                token,
                settings,
                allowed_kinds=("session", "issued"),
                now_ts=now_ts,
            )
            if verified is None:
                raise AppError(
                    "LLM_PASSWORD_REQUIRED",
                    "访问令牌无效或已过期，请重新输入密码。",
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
            _, payload = verified
            return payload

    def authorize_request(self, request: Request, settings: Settings) -> None:
        """Enforce LLM access policy on an incoming HTTP request."""
        mode = ensure_llm_enabled(settings)
        token = _extract_bearer_token(request)
        if mode == "open" and (token is None or not token.startswith(ADMIN_TOKEN_PREFIX)):
            return
        if token is None:
            raise AppError(
                "LLM_PASSWORD_REQUIRED",
                "需要输入访问密码解锁模型功能。",
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )
        self.verify_token(token, settings)

    def revoke_token(self, token: str) -> bool:
        """Explicitly invalidate a specific signed token before its natural expiration."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            decoded = self._decode_typed_token(
                token,
                expected_kinds=("session", "issued", "admin"),
                now_ts=now_ts,
            )
            if decoded is None:
                return False
            _, payload = decoded
            return self._active_tokens.pop(payload["jti"], None) is not None

    # --- Admin operations ---

    def admin_login(
        self,
        username: str,
        password: str,
        settings: Settings,
        client_key: str,
    ) -> tuple[str, int, str]:
        """Authenticate independent admin credentials with throttling and return (token, expires_in, username)."""
        ensure_admin_enabled(settings)

        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            self._admin_limiter.check_locked_out(client_key, now_ts)

            user_ok = isinstance(username, str) and bool(username) and _constant_time_str_eq(
                username, settings.admin_username
            )
            pw_ok = isinstance(password, str) and bool(password) and _constant_time_str_eq(
                password, settings.admin_password
            )
            if not (user_ok and pw_ok) or _verify_password_against_state(
                password, _load_password_state(settings)
            ):
                self._admin_limiter.record_failure(
                    client_key,
                    now_ts,
                    event_prefix="admin_login",
                    error_code="ADMIN_AUTH_REQUIRED",
                    message="管理员用户名或密码错误。",
                )

            self._admin_limiter.clear_client(client_key)
            ttl = max(1, int(settings.admin_token_ttl_sec or self._admin_token_ttl_sec))
            jti = secrets.token_urlsafe(12)
            exp = round(now_ts + ttl, 3)
            tag = self._admin_state_tag(settings)
            payload = {
                "v": 1,
                "k": "admin",
                "iat": int(now_ts),
                "exp": exp,
                "jti": jti,
                "ep": self._admin_epoch,
                "pt": tag,
            }
            entry = ActiveTokenRecord(
                token_id=jti,
                name=settings.admin_username,
                kind="admin",
                issued_at=float(now_ts),
                expires_at=exp,
                epoch=self._admin_epoch,
                state_tag=tag,
            )
            self._register_token_locked(entry, now_ts)
            token = self._sign_token(payload, "admin")
            logger.info("event=admin_login_succeeded ttl=%d", ttl)
            return token, ttl, settings.admin_username

    def _authorize_admin_locked(
        self, request: Request, settings: Settings, now_ts: float
    ) -> ActiveTokenRecord:
        """Authenticate the admin under the same lock as the requested operation."""
        ensure_admin_enabled(settings)

        token = _extract_bearer_token(request)
        if token is None:
            raise _admin_auth_error()

        decoded = self._decode_typed_token(token, expected_kinds=("admin",), now_ts=now_ts)
        if decoded is None:
            raise _admin_auth_error()
        _, payload = decoded
        entry = self._active_tokens.get(payload["jti"])
        expected_tag = self._admin_state_tag(settings)
        if (
            entry is None
            or entry.kind != "admin"
            or entry.expires_at <= now_ts
            or payload["ep"] != self._admin_epoch
            or entry.epoch != self._admin_epoch
            or not hmac.compare_digest(payload["pt"], expected_tag)
            or not hmac.compare_digest(entry.state_tag, expected_tag)
        ):
            raise _admin_auth_error()
        return entry

    def admin_logout(self, request: Request, settings: Settings) -> None:
        """Revoke the current admin session token."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            entry = self._authorize_admin_locked(request, settings, now_ts)
            del self._active_tokens[entry.token_id]
            logger.info("event=admin_logout")

    def list_active_tokens(
        self,
        request: Request,
        settings: Settings,
    ) -> list[dict[str, Any]]:
        """Return metadata for all currently valid tokens in the bounded allowlist."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            current = self._authorize_admin_locked(request, settings, now_ts)
            llm_state = _load_password_state(settings)
            llm_valid = llm_state.source in ("env", "file")
            llm_tag = self._state_tag(llm_state) if llm_valid else ""
            admin_valid = is_admin_enabled(settings)
            admin_tag = self._admin_state_tag(settings) if admin_valid else ""

            items: list[dict[str, Any]] = []
            for entry in sorted(
                self._active_tokens.values(),
                key=lambda rec: rec.issued_at,
                reverse=True,
            ):
                if entry.expires_at <= now_ts:
                    continue
                if entry.kind in ("session", "issued"):
                    if (
                        not llm_valid
                        or entry.epoch != self._llm_epoch
                        or not hmac.compare_digest(entry.state_tag, llm_tag)
                    ):
                        continue
                elif entry.kind == "admin":
                    if (
                        not admin_valid
                        or entry.epoch != self._admin_epoch
                        or not hmac.compare_digest(entry.state_tag, admin_tag)
                    ):
                        continue
                items.append(
                    {
                        "id": entry.token_id,
                        "name": entry.name,
                        "kind": entry.kind,
                        "issued_at": int(entry.issued_at),
                        "expires_at": int(entry.expires_at),
                        "current": entry.token_id == current.token_id,
                    }
                )
            return items

    def issue_llm_token(
        self,
        name: str,
        ttl_seconds: Any,
        request: Request,
        settings: Settings,
    ) -> tuple[str, int]:
        """Issue a one-time-display limited-duration pbllm_ token (password mode only)."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            current = self._authorize_admin_locked(request, settings, now_ts)
            ensure_llm_enabled(settings)
            state = _load_password_state(settings)
            if state.source == "corrupted":
                raise AppError(
                    "LLM_DISABLED",
                    "访问密码存储文件已损坏，当前模型功能已禁用，请联系管理员按恢复指引处理。",
                    status_code=403,
                )
            if state.source not in ("env", "file"):
                raise AppError(
                    "VALIDATION",
                    "仅在口令模式下支持签发模型访问令牌。",
                    status_code=400,
                )

            cleaned_name = validate_token_name(name)
            ttl = validate_issued_ttl(ttl_seconds)
            token = self._issue_model_token_locked(
                kind="issued",
                name=cleaned_name,
                ttl=ttl,
                state=state,
                now_ts=now_ts,
                protected_id=current.token_id,
            )
            logger.info("event=admin_token_issued ttl=%d", ttl)
            return token, ttl

    def revoke_token_by_id(self, token_id: str, request: Request, settings: Settings) -> None:
        """Revoke a single active token by ID (rejecting self-revocation of current admin)."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            current = self._authorize_admin_locked(request, settings, now_ts)
            if token_id == current.token_id:
                raise AppError(
                    "VALIDATION",
                    "不能在此撤销当前管理员会话，请使用退出登录。",
                    status_code=400,
                )
            removed = self._active_tokens.pop(token_id, None)
            if removed is not None:
                logger.info("event=admin_token_revoked kind=%s", removed.kind)

    def revoke_all_except(self, request: Request, settings: Settings) -> None:
        """Revoke all active tokens across sessions, issued tokens, and other admins."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            kept = self._authorize_admin_locked(request, settings, now_ts)
            self._active_tokens.clear()
            self._active_tokens[kept.token_id] = kept
            self._llm_epoch += 1
            logger.info("event=admin_all_tokens_revoked")

    def admin_reset_password(self, new_password: str, request: Request, settings: Settings) -> None:
        """Reset shared model password as admin and revoke all model access tokens."""
        with self._lock:
            now_ts = self._time_fn()
            self._prune_locked(now_ts)
            self._authorize_admin_locked(request, settings, now_ts)
            if not settings.password_management:
                raise AppError(
                    "PASSWORD_MANAGEMENT_DISABLED",
                    "服务端未启用修改密码功能（需设置 PB_PASSWORD_MANAGEMENT=1）。",
                    status_code=403,
                )
            state = _load_password_state(settings)
            if state.source == "corrupted":
                raise AppError(
                    "LLM_DISABLED",
                    "访问密码存储文件已损坏，禁止通过接口修改密码，请联系管理员按恢复指引处理。",
                    status_code=403,
                )

            validate_new_password(new_password)
            if _constant_time_str_eq(new_password, settings.admin_password):
                raise AppError("VALIDATION", "共享密码须与管理员密码不同。", status_code=422)

            raw_bytes = _build_persisted_password_bytes(new_password)
            try:
                _write_password_file_atomic(settings.llm_password_file, raw_bytes)
            except OSError as exc:
                logger.error("event=llm_password_persist_failed errno=%s", exc.errno)
                raise AppError(
                    "PASSWORD_PERSIST_FAILED",
                    "保存新密码失败，请检查数据目录权限或磁盘空间。",
                    status_code=500,
                ) from exc

            self._invalidate_llm_tokens_locked()
            logger.info("event=admin_shared_password_reset epoch=%d", self._llm_epoch)

    def invalidate_llm_tokens(self) -> None:
        """Immediately invalidate all model access tokens (preserving admin sessions)."""
        with self._lock:
            self._invalidate_llm_tokens_locked()

    def invalidate_admin_tokens(self) -> None:
        """Immediately invalidate all admin session tokens (preserving model tokens)."""
        with self._lock:
            self._invalidate_admin_tokens_locked()

    def invalidate_all(self) -> None:
        """Immediately invalidate all previously issued tokens (model + admin) across the process."""
        with self._lock:
            self._invalidate_llm_tokens_locked()
            self._invalidate_admin_tokens_locked()

    def reset(self) -> None:
        """Invalidate all tokens and clear failure throttling buckets (for test resets)."""
        with self._lock:
            self._invalidate_llm_tokens_locked()
            self._invalidate_admin_tokens_locked()
            self._llm_limiter.reset()
            self._admin_limiter.reset()
