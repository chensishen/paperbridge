import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  adminLoginApi,
  adminLogoutApi,
  AdminTokenItem,
  AdminTokenKind,
  createAdminTokenApi,
  CreateAdminTokenResponse,
  getAdminAuthSnapshot,
  listAdminTokensApi,
  ProviderSettingsWithAdmin,
  resetSharedPasswordApi,
  revokeAdminTokenApi,
  revokeAllAdminTokensApi,
  subscribeAdminAuth,
} from "../api/admin";
import { ApiRequestError } from "../api/client";
import { getLlmToken, lockLlmAccess } from "../api/llmAuth";
import { ConfirmDialog } from "./ConfirmDialog";
import "./AdminPage.css";

const LINEBREAK_RE = /[\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
const TTL_PRESETS: ReadonlyArray<{ label: string; seconds: number }> = [
  { label: "5 分钟", seconds: 300 },
  { label: "1 小时", seconds: 3600 },
  { label: "6 小时", seconds: 21600 },
  { label: "24 小时", seconds: 86400 },
];

export interface AdminPageProps {
  mode?: "admin" | "password-redirect";
  providerSettings: ProviderSettingsWithAdmin | null;
  onRefreshProvider: () => Promise<ProviderSettingsWithAdmin>;
  onTokensRevokedAll?: () => void;
  onSharedPasswordReset?: () => void;
  onNavigateToAdmin?: () => void;
  onBackToReader: () => void;
}

export function validateIssueTokenForm(
  name: string,
  ttlRaw: string
): { nameError: string | null; ttlError: string | null; parsedTtl: number; valid: boolean } {
  const trimmedName = name.trim();
  let nameError: string | null = null;
  if (trimmedName.length === 0) {
    nameError = "请输入令牌名称（1–64 个字符）。";
  } else if (Array.from(trimmedName).length > 64) {
    nameError = "令牌名称不能超过 64 个字符。";
  }

  const trimmedTtl = ttlRaw.trim();
  const parsedTtl = Number(trimmedTtl);
  let ttlError: string | null = null;
  if (!trimmedTtl || !Number.isInteger(parsedTtl) || parsedTtl < 60 || parsedTtl > 86400) {
    ttlError = "有效时长需为 60–86400 秒（1 分钟至 24 小时）之间的整数。";
  }

  return {
    nameError,
    ttlError,
    parsedTtl,
    valid: !nameError && !ttlError,
  };
}

export function validateAdminResetPasswordForm(
  newPassword: string,
  confirmPassword: string
): { newError: string | null; confirmError: string | null; valid: boolean } {
  let newError: string | null = null;
  let confirmError: string | null = null;

  if (newPassword.length === 0) {
    newError = "请输入新的共享访问密码。";
  } else if (LINEBREAK_RE.test(newPassword)) {
    newError = "新密码不能包含换行符。";
  } else if (/^\s|\s$/.test(newPassword)) {
    newError = "新密码首尾不能包含空白字符。";
  } else {
    const charLen = Array.from(newPassword).length;
    if (charLen < 6 || charLen > 128) {
      newError = "新密码长度需为 6–128 个字符。";
    }
  }

  if (confirmPassword.length === 0) {
    confirmError = "请再次输入新密码以确认。";
  } else if (confirmPassword !== newPassword) {
    confirmError = "两次输入的新密码不一致。";
  }

  return {
    newError,
    confirmError,
    valid: !newError && !confirmError,
  };
}

function formatUnixSeconds(unixSec: number): string {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "—";
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 秒";
  const total = Math.floor(seconds);
  if (total < 60) return `${total} 秒`;
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
  }
  return secs > 0 && mins < 5 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

function formatRemaining(expiresAtSec: number, nowMs: number): { text: string; urgent: boolean } {
  const diff = Math.floor(expiresAtSec - nowMs / 1000);
  if (diff <= 0) {
    return { text: "即将过期", urgent: true };
  }
  return {
    text: `剩余 ${formatDurationSeconds(diff)}`,
    urgent: diff < 300,
  };
}

function formatTokenKindLabel(kind: AdminTokenKind): string {
  switch (kind) {
    case "admin":
      return "管理员会话";
    case "issued":
      return "限时模型令牌";
    case "session":
      return "密码解锁会话";
    default:
      return kind;
  }
}

function formatAdminError(err: unknown, fallback: string): string {
  if (err instanceof ApiRequestError) {
    if (err.status === 429) {
      const retryAfter =
        typeof err.details?.retry_after === "number" && err.details.retry_after > 0
          ? Math.ceil(err.details.retry_after)
          : null;
      if (err.message) {
        return retryAfter && !err.message.includes(String(retryAfter))
          ? `${err.message}（约 ${retryAfter} 秒后可重试）`
          : err.message;
      }
      return retryAfter
        ? `请求过于频繁，请约 ${retryAfter} 秒后再试。`
        : "请求过于频繁，请稍后再试。";
    }
    return err.message || fallback;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return "与服务端通信失败，请检查网络连接后重试。";
}

type PendingConfirm =
  | { kind: "revoke-one"; item: AdminTokenItem }
  | { kind: "revoke-all" }
  | { kind: "reset-password" };

export function AdminPage({
  mode = "admin",
  providerSettings,
  onRefreshProvider,
  onTokensRevokedAll,
  onSharedPasswordReset,
  onNavigateToAdmin,
  onBackToReader,
}: AdminPageProps): React.ReactElement {
  const adminAuth = useSyncExternalStore(
    subscribeAdminAuth,
    getAdminAuthSnapshot,
    getAdminAuthSnapshot
  );

  // Provider config refresh state
  const [refreshingProvider, setRefreshingProvider] = useState(false);
  const [providerLoadError, setProviderLoadError] = useState<string | null>(null);

  // Login form state
  const [username, setUsername] = useState("admin");
  const [loginPassword, setLoginPassword] = useState("");
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  // Token list state
  const [tokenRecords, setTokens] = useState<AdminTokenItem[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [tokensError, setTokensError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const tokens = tokenRecords.filter((item) => item.expires_at * 1000 > nowMs);

  // Issue token state
  const [issueName, setIssueName] = useState("");
  const [issueTtlRaw, setIssueTtlRaw] = useState("3600");
  const [issueNameError, setIssueNameError] = useState<string | null>(null);
  const [issueTtlError, setIssueTtlError] = useState<string | null>(null);
  const [issueSubmitError, setIssueSubmitError] = useState<string | null>(null);
  const [issuingToken, setIssuingToken] = useState(false);
  const [issuedTokenResult, setIssuedTokenResult] = useState<
    (CreateAdminTokenResponse & { expiresAt: number }) | null
  >(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  // Shared password reset state
  const [resetNewPwd, setResetNewPwd] = useState("");
  const [resetConfirmPwd, setResetConfirmPwd] = useState("");
  const [showResetNew, setShowResetNew] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetNewError, setResetNewError] = useState<string | null>(null);
  const [resetConfirmError, setResetConfirmError] = useState<string | null>(null);
  const [resetSubmitError, setResetSubmitError] = useState<string | null>(null);
  const [resettingPassword, setResettingPassword] = useState(false);

  // Global workbench action state
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [workbenchNotice, setWorkbenchNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const loginPasswordInputRef = useRef<HTMLInputElement | null>(null);
  const issueNameInputRef = useRef<HTMLInputElement | null>(null);
  const issueTtlInputRef = useRef<HTMLInputElement | null>(null);
  const resetNewInputRef = useRef<HTMLInputElement | null>(null);
  const resetConfirmInputRef = useRef<HTMLInputElement | null>(null);

  const adminEnabled = Boolean(providerSettings?.admin_enabled);

  const refreshStatus = useCallback(async () => {
    setRefreshingProvider(true);
    setProviderLoadError(null);
    try {
      await onRefreshProvider();
    } catch {
      setProviderLoadError("无法获取服务端配置状态，请检查本地服务是否正在运行。");
    } finally {
      setRefreshingProvider(false);
    }
  }, [onRefreshProvider]);

  useEffect(() => {
    if (mode === "admin") {
      void refreshStatus();
    }
    return () => {
      // Never retain plaintext passwords or one-time issued tokens across unmounts.
      setLoginPassword("");
      setResetNewPwd("");
      setResetConfirmPwd("");
      setIssuedTokenResult(null);
    };
  }, [mode, refreshStatus]);

  const fetchTokens = useCallback(async () => {
    const session = getAdminAuthSnapshot();
    if (!session.authenticated) return;
    setLoadingTokens(true);
    setTokensError(null);
    try {
      const items = await listAdminTokensApi();
      if (getAdminAuthSnapshot() !== session) return;
      setTokens(items);
      setNowMs(Date.now());
    } catch (err) {
      if (getAdminAuthSnapshot() === session) {
        setTokensError(formatAdminError(err, "获取有效令牌列表失败，请稍后重试。"));
      }
    } finally {
      setLoadingTokens(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== "admin") return;
    if (adminAuth.authenticated && adminEnabled) {
      void fetchTokens();
    } else {
      setTokens([]);
      setTokensError(null);
      setPendingConfirm(null);
      setIssuedTokenResult(null);
      setResetNewPwd("");
      setResetConfirmPwd("");
      setShowResetNew(false);
      setShowResetConfirm(false);
      setWorkbenchNotice(null);
    }
  }, [mode, adminAuth.authenticated, adminEnabled, fetchTokens]);

  useEffect(() => {
    if (!issuedTokenResult) return;
    const timer = window.setTimeout(() => {
      setIssuedTokenResult(null);
    }, Math.max(0, issuedTokenResult.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [issuedTokenResult]);

  // Periodically update relative expiration labels while workbench is active.
  useEffect(() => {
    if (mode !== "admin" || !adminAuth.authenticated) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [mode, adminAuth.authenticated]);

  const handleBackClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onBackToReader();
  };

  const handleGotoAdminClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (onNavigateToAdmin) {
      e.preventDefault();
      onNavigateToAdmin();
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminEnabled || loggingIn) return;

    const trimmedUser = username.trim();
    if (!trimmedUser) {
      setLoginError("请输入管理员用户名。");
      usernameInputRef.current?.focus();
      return;
    }
    if (!loginPassword) {
      setLoginError("请输入管理员密码。");
      loginPasswordInputRef.current?.focus();
      return;
    }

    setLoggingIn(true);
    setLoginError(null);
    try {
      await adminLoginApi(trimmedUser, loginPassword);
      setLoginPassword("");
      setShowLoginPassword(false);
      setWorkbenchNotice(null);
    } catch (err) {
      setLoginError(formatAdminError(err, "管理员登录失败，请检查账号或密码。"));
      if (err instanceof ApiRequestError && err.status === 403) {
        void refreshStatus();
      }
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    setIssuedTokenResult(null);
    setActionBusy(true);
    try {
      await adminLogoutApi();
    } finally {
      setActionBusy(false);
      setTokens([]);
      setPendingConfirm(null);
      setWorkbenchNotice(null);
    }
  };

  const handleIssueSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (issuingToken || actionBusy) return;

    const validation = validateIssueTokenForm(issueName, issueTtlRaw);
    setIssueNameError(validation.nameError);
    setIssueTtlError(validation.ttlError);
    setIssueSubmitError(null);
    setWorkbenchNotice(null);

    if (!validation.valid) {
      if (validation.nameError) issueNameInputRef.current?.focus();
      else if (validation.ttlError) issueTtlInputRef.current?.focus();
      return;
    }

    const session = getAdminAuthSnapshot();
    const requestedAt = Date.now();
    setIssuedTokenResult(null);
    setIssuingToken(true);
    try {
      const created = await createAdminTokenApi({
        name: issueName.trim(),
        ttl_seconds: validation.parsedTtl,
      });
      if (getAdminAuthSnapshot() !== session) return;
      const expiresAt = requestedAt + created.expires_in * 1000;
      if (expiresAt > Date.now()) {
        setIssuedTokenResult({ ...created, expiresAt });
      }
      setCopyStatus("idle");
      setIssueName("");
      setIssueNameError(null);
      setIssueTtlError(null);
      await fetchTokens();
    } catch (err) {
      setIssueSubmitError(formatAdminError(err, "签发限时令牌失败，请稍后重试。"));
    } finally {
      setIssuingToken(false);
    }
  };

  const handleCopyIssuedToken = async () => {
    if (!issuedTokenResult || issuedTokenResult.expiresAt <= Date.now()) {
      setIssuedTokenResult(null);
      return;
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(issuedTokenResult.token);
      } else {
        const ta = document.createElement("textarea");
        ta.value = issuedTokenResult.token;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        try {
          ta.select();
          if (!document.execCommand("copy")) throw new Error("clipboard unavailable");
        } finally {
          ta.remove();
        }
      }
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  const handleResetPasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (resettingPassword || actionBusy || issuingToken) return;

    const validation = validateAdminResetPasswordForm(resetNewPwd, resetConfirmPwd);
    setResetNewError(validation.newError);
    setResetConfirmError(validation.confirmError);
    setResetSubmitError(null);
    setWorkbenchNotice(null);

    if (!validation.valid) {
      if (validation.newError) resetNewInputRef.current?.focus();
      else if (validation.confirmError) resetConfirmInputRef.current?.focus();
      return;
    }

    setPendingConfirm({ kind: "reset-password" });
  };

  const executeConfirmedAction = async () => {
    if (!pendingConfirm || actionBusy || issuingToken) return;
    const action = pendingConfirm;
    setPendingConfirm(null);
    setActionBusy(true);
    setWorkbenchNotice(null);

    try {
      if (action.kind === "revoke-one") {
        await revokeAdminTokenApi(action.item.id);
        if (action.item.kind === "issued") setIssuedTokenResult(null);
        setWorkbenchNotice({
          tone: "success",
          text: `已撤销令牌「${action.item.name}」。`,
        });
        await fetchTokens();
      } else if (action.kind === "revoke-all") {
        await revokeAllAdminTokensApi();
        setIssuedTokenResult(null);
        const hadLlmToken = Boolean(getLlmToken());
        lockLlmAccess(hadLlmToken ? "管理员已撤销全部模型访问令牌，请重新解锁。" : null);
        onTokensRevokedAll?.();
        setWorkbenchNotice({
          tone: "success",
          text: "已撤销除当前管理员会话外的所有令牌，本地模型解锁状态已同步清理。",
        });
        await fetchTokens();
      } else if (action.kind === "reset-password") {
        setResettingPassword(true);
        setResetSubmitError(null);
        await resetSharedPasswordApi(resetNewPwd);
        setIssuedTokenResult(null);
        setResetNewPwd("");
        setResetConfirmPwd("");
        setShowResetNew(false);
        setShowResetConfirm(false);
        setResetNewError(null);
        setResetConfirmError(null);
        lockLlmAccess("共享模型访问密码已重置，请使用新密码重新解锁。");
        onSharedPasswordReset?.();
        setWorkbenchNotice({
          tone: "success",
          text: "共享模型访问密码已重置，所有已签发及解锁的模型令牌均已失效。",
        });
        await Promise.all([fetchTokens(), refreshStatus()]);
      }
    } catch (err) {
      const msg = formatAdminError(err, "操作失败，请稍后重试。");
      if (action.kind === "reset-password") {
        setResetSubmitError(msg);
      } else {
        setWorkbenchNotice({ tone: "error", text: msg });
      }
    } finally {
      setActionBusy(false);
      setResettingPassword(false);
    }
  };

  const renderBrandHeader = () => (
    <header className="pb-admin-header">
      <div className="pb-admin-brand-wrap">
        <img
          src="/paperbridge.svg"
          alt=""
          aria-hidden="true"
          data-testid="pb-brand-logo"
          width={24}
          height={24}
          className="pb-admin-brand-icon"
        />
        <strong className="pb-admin-brand">PaperBridge</strong>
        <span className="pb-admin-brand-tag">管理员后台</span>
      </div>
      <div className="pb-admin-header-actions">
        {mode === "admin" && adminAuth.authenticated && (
          <>
            <span data-testid="pb-admin-session-user" className="pb-admin-user-pill">
              管理员：{adminAuth.username || "admin"}
            </span>
            <button
              type="button"
              data-testid="pb-admin-logout-btn"
              className="pb-admin-header-btn"
              disabled={actionBusy}
              onClick={() => void handleLogout()}
            >
              退出登录
            </button>
          </>
        )}
        <a
          href="#/"
          data-testid="pb-admin-back-link"
          className="pb-admin-back-link"
          onClick={handleBackClick}
        >
          ← 返回阅读器
        </a>
      </div>
    </header>
  );

  // Mode: Old #/password route when admin_enabled is true -> guide user to #/admin
  if (mode === "password-redirect") {
    return (
      <div data-testid="pb-admin-redirect-page" className="pb-admin-page">
        {renderBrandHeader()}
        <main aria-label="管理员后台迁移引导" className="pb-admin-main pb-admin-main--centered">
          <section className="pb-admin-card pb-admin-card--narrow">
            <div className="pb-admin-title-row">
              <h1 className="pb-admin-title">共享密码管理已迁移至管理员后台</h1>
              <span className="pb-admin-pill pb-admin-pill--accent">已启用管理员</span>
            </div>
            <p className="pb-admin-lead">
              当前实例已启用独立管理员账号。为保障共享密码与限时令牌的安全管理，旧版{" "}
              <code>#/password</code> 入口已停用，请前往管理员后台统一操作。
            </p>
            <div className="pb-admin-redirect-actions">
              <a
                href="#/admin"
                data-testid="pb-admin-goto-link"
                className="pb-admin-primary-btn"
                onClick={handleGotoAdminClick}
              >
                前往管理员后台
              </a>
              <a
                href="#/"
                data-testid="pb-admin-redirect-back-link"
                className="pb-admin-secondary-btn"
                onClick={handleBackClick}
              >
                返回阅读器
              </a>
            </div>
          </section>
        </main>
      </div>
    );
  }

  const renderStatusPill = () => {
    if (!providerSettings && refreshingProvider) {
      return (
        <span data-testid="pb-admin-status-pill" className="pb-admin-pill pb-admin-pill--muted">
          检查配置中…
        </span>
      );
    }
    if (!providerSettings) {
      return (
        <span data-testid="pb-admin-status-pill" className="pb-admin-pill pb-admin-pill--danger">
          状态未知
        </span>
      );
    }
    if (!adminEnabled) {
      return (
        <span data-testid="pb-admin-status-pill" className="pb-admin-pill pb-admin-pill--warn">
          未启用
        </span>
      );
    }
    return (
      <span data-testid="pb-admin-status-pill" className="pb-admin-pill pb-admin-pill--accent">
        已启用
      </span>
    );
  };

  // Login / Disabled / Loading view
  if (!adminAuth.authenticated || !adminEnabled) {
    const loginDisabled = !adminEnabled || loggingIn;

    return (
      <div data-testid="pb-admin-page" className="pb-admin-page">
        {renderBrandHeader()}
        <main aria-label="管理员登录" className="pb-admin-main pb-admin-main--centered">
          <div className="pb-admin-auth-shell">
            <aside className="pb-admin-auth-aside" aria-label="后台功能概览">
              <div className="pb-admin-auth-brand-block">
                <img
                  src="/paperbridge.svg"
                  alt=""
                  aria-hidden="true"
                  width={44}
                  height={44}
                  className="pb-admin-auth-logo"
                />
                <h2 className="pb-admin-auth-heading">PaperBridge 安全管理台</h2>
                <p className="pb-admin-auth-tagline">
                  集中管控模型访问权限、协作分发凭证与会话生命周期，保障本地论文阅读工作台安全可控。
                </p>
              </div>

              <ul className="pb-admin-auth-features">
                <li className="pb-admin-auth-feature">
                  <span className="pb-admin-auth-feature-dot" aria-hidden="true">1</span>
                  <div>
                    <div className="pb-admin-auth-feature-title">签发限时模型令牌</div>
                    <div className="pb-admin-auth-feature-desc">
                      生成 pbllm_ 短期凭证（1 分钟–24 小时），无需向协作者暴露共享主密码。
                    </div>
                  </div>
                </li>
                <li className="pb-admin-auth-feature">
                  <span className="pb-admin-auth-feature-dot" aria-hidden="true">2</span>
                  <div>
                    <div className="pb-admin-auth-feature-title">实时会话与吊销</div>
                    <div className="pb-admin-auth-feature-desc">
                      查看全部有效令牌及剩余时长，支持单条或一键全部撤销。
                    </div>
                  </div>
                </li>
                <li className="pb-admin-auth-feature">
                  <span className="pb-admin-auth-feature-dot" aria-hidden="true">3</span>
                  <div>
                    <div className="pb-admin-auth-feature-title">重置共享访问密码</div>
                    <div className="pb-admin-auth-feature-desc">
                      更新后立即作废旧的模型解锁会话与限时令牌，当前管理会话保持登录。
                    </div>
                  </div>
                </li>
              </ul>
            </aside>

            <section className="pb-admin-auth-form-pane">
              <div className="pb-admin-title-row">
                <h1 className="pb-admin-title">管理员登录</h1>
                {renderStatusPill()}
              </div>

              <p className="pb-admin-lead">
                使用独立管理员凭据登录；登录会话仅保存在内存中，退出或刷新页面后需重新验证。
              </p>

            {!providerSettings && refreshingProvider && (
              <div
                role="status"
                data-testid="pb-admin-loading"
                className="pb-admin-banner pb-admin-banner--muted"
              >
                正在检查当前实例的管理员后台配置…
              </div>
            )}

            {!providerSettings && !refreshingProvider && providerLoadError && (
              <div
                role="alert"
                data-testid="pb-admin-provider-error"
                className="pb-admin-banner pb-admin-banner--error"
              >
                <span>{providerLoadError}</span>
                <button
                  type="button"
                  data-testid="pb-admin-retry-status-btn"
                  className="pb-admin-banner-btn pb-admin-banner-btn--danger"
                  onClick={() => void refreshStatus()}
                >
                  重新检查
                </button>
              </div>
            )}

            {providerSettings && !adminEnabled && (
              <div
                role="status"
                data-testid="pb-admin-disabled-banner"
                className="pb-admin-banner pb-admin-banner--warn"
              >
                <div>
                  <div className="pb-admin-banner-title">当前实例未启用独立管理员后台</div>
                  <div>
                    需在服务端配置 <code>PB_ADMIN_PASSWORD</code> 后方可使用管理员登录与令牌管理。
                  </div>
                </div>
                <div className="pb-admin-banner-actions">
                  <button
                    type="button"
                    data-testid="pb-admin-refresh-status-btn"
                    className="pb-admin-banner-btn pb-admin-banner-btn--warn"
                    disabled={refreshingProvider}
                    onClick={() => void refreshStatus()}
                  >
                    {refreshingProvider ? "刷新中…" : "刷新状态"}
                  </button>
                  {providerSettings.password_management && (
                    <a
                      href="#/password"
                      data-testid="pb-admin-legacy-password-link"
                      className="pb-admin-banner-btn pb-admin-banner-btn--warn"
                    >
                      前往密码管理
                    </a>
                  )}
                </div>
              </div>
            )}

            {adminEnabled && adminAuth.notice && (
              <div
                role="status"
                data-testid="pb-admin-session-notice"
                className="pb-admin-banner pb-admin-banner--warn"
              >
                {adminAuth.notice}
              </div>
            )}

            <form
              noValidate
              aria-busy={loggingIn}
              className="pb-admin-form pb-admin-group"
              onSubmit={(e) => void handleLoginSubmit(e)}
            >
              <div className="pb-admin-field">
                <label htmlFor="pb-admin-username" className="pb-admin-label">
                  管理员账号
                </label>
                <input
                  id="pb-admin-username"
                  ref={usernameInputRef}
                  data-testid="pb-admin-username-input"
                  className="pb-admin-input"
                  type="text"
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={username}
                  disabled={loginDisabled}
                  placeholder="默认 admin"
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (loginError) setLoginError(null);
                  }}
                />
              </div>

              <div className="pb-admin-field">
                <label htmlFor="pb-admin-password" className="pb-admin-label">
                  管理员密码
                </label>
                <div className="pb-admin-input-row">
                  <input
                    id="pb-admin-password"
                    ref={loginPasswordInputRef}
                    data-testid="pb-admin-password-input"
                    className="pb-admin-input"
                    type={showLoginPassword ? "text" : "password"}
                    autoComplete="current-password"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={loginPassword}
                    disabled={loginDisabled}
                    placeholder="输入管理员密码"
                    onChange={(e) => {
                      setLoginPassword(e.target.value);
                      if (loginError) setLoginError(null);
                    }}
                  />
                  <button
                    type="button"
                    data-testid="pb-admin-password-toggle"
                    className="pb-admin-toggle-btn"
                    disabled={loginDisabled}
                    aria-pressed={showLoginPassword}
                    aria-label={showLoginPassword ? "隐藏管理员密码" : "显示管理员密码"}
                    onClick={() => setShowLoginPassword((v) => !v)}
                  >
                    {showLoginPassword ? "隐藏" : "显示"}
                  </button>
                </div>
              </div>

              {loginError && (
                <div
                  role="alert"
                  data-testid="pb-admin-login-error"
                  className="pb-admin-banner pb-admin-banner--error"
                >
                  {loginError}
                </div>
              )}

              <button
                type="submit"
                data-testid="pb-admin-login-btn"
                className="pb-admin-primary-btn pb-admin-primary-btn--full"
                disabled={loginDisabled}
              >
                {loggingIn ? "正在验证登录…" : "登录管理员后台"}
              </button>
            </form>
            </section>
          </div>
        </main>
      </div>
    );
  }

  // Authenticated Workbench View
  const modelTokenCount = tokens.filter((t) => t.kind !== "admin").length;
  const adminTokenCount = tokens.filter((t) => t.kind === "admin").length;
  const sessionExpiryText =
    adminAuth.expiresAt !== null
      ? formatUnixSeconds(Math.floor(adminAuth.expiresAt / 1000))
      : "—";

  const parsedPreviewTtl = Number(issueTtlRaw.trim());
  const ttlHumanPreview =
    Number.isInteger(parsedPreviewTtl) && parsedPreviewTtl >= 60 && parsedPreviewTtl <= 86400
      ? `约 ${formatDurationSeconds(parsedPreviewTtl)}`
      : "范围 60–86400 秒";

  return (
    <div data-testid="pb-admin-page" className="pb-admin-page">
      {renderBrandHeader()}

      <main aria-label="管理员令牌与密码工作台" className="pb-admin-main">
        <div className="pb-admin-workbench">
          {/* Top summary strip + KPI tiles */}
          <section className="pb-admin-summary" aria-label="会话概览">
            <div className="pb-admin-summary-top">
              <div className="pb-admin-summary-info">
                <h1 className="pb-admin-workbench-title">令牌与安全管理台</h1>
                <div className="pb-admin-summary-meta">
                  <span>当前管理会话有效期至 {sessionExpiryText}</span>
                </div>
              </div>
              <div className="pb-admin-summary-actions">
                <button
                  type="button"
                  data-testid="pb-admin-refresh-tokens-btn"
                  className="pb-admin-secondary-btn"
                  disabled={loadingTokens || actionBusy || issuingToken}
                  onClick={() => {
                    setIssuedTokenResult(null);
                    void fetchTokens();
                  }}
                >
                  {loadingTokens ? "刷新中…" : "刷新列表"}
                </button>
                <button
                  type="button"
                  data-testid="pb-admin-revoke-all-btn"
                  className="pb-admin-danger-outline-btn"
                  disabled={actionBusy || issuingToken}
                  onClick={() => setPendingConfirm({ kind: "revoke-all" })}
                >
                  全部撤销（除当前）
                </button>
              </div>
            </div>

            <div className="pb-admin-stats-grid" aria-label="令牌统计">
              <div className="pb-admin-stat-tile">
                <span className="pb-admin-stat-label">有效令牌总数</span>
                <span className="pb-admin-stat-value pb-admin-stat-value--accent">
                  {tokens.length}
                </span>
              </div>
              <div className="pb-admin-stat-tile">
                <span className="pb-admin-stat-label">模型访问令牌</span>
                <span className="pb-admin-stat-value">{modelTokenCount}</span>
              </div>
              <div className="pb-admin-stat-tile">
                <span className="pb-admin-stat-label">管理员会话</span>
                <span className="pb-admin-stat-value">{adminTokenCount}</span>
              </div>
            </div>
          </section>

          {workbenchNotice && (
            <div
              role={workbenchNotice.tone === "error" ? "alert" : "status"}
              aria-live="polite"
              data-testid="pb-admin-workbench-notice"
              className={`pb-admin-banner ${
                workbenchNotice.tone === "error"
                  ? "pb-admin-banner--error"
                  : "pb-admin-banner--success"
              }`}
            >
              <span>{workbenchNotice.text}</span>
            </div>
          )}

          <div className="pb-admin-grid">
            {/* Primary column: Active tokens table / mobile cards */}
            <section
              className="pb-admin-card pb-admin-tokens-section"
              aria-labelledby="pb-admin-tokens-heading"
            >
              <div className="pb-admin-section-head">
                <div>
                  <h2 id="pb-admin-tokens-heading" className="pb-admin-section-title">
                    有效令牌列表
                  </h2>
                  <p className="pb-admin-section-desc">
                    仅展示仍在有效期内的令牌元数据；出于安全要求，已签发令牌原文不在此处保存。当前管理员会话不可自撤销，如需结束请点击右上角退出登录。
                  </p>
                </div>
                <span className="pb-admin-count-badge" data-testid="pb-admin-token-count">
                  {tokens.length} 项
                </span>
              </div>

              {loadingTokens && tokens.length === 0 && (
                <div
                  role="status"
                  data-testid="pb-admin-tokens-loading"
                  className="pb-admin-banner pb-admin-banner--muted"
                >
                  正在加载有效令牌列表…
                </div>
              )}

              {tokensError && (
                <div
                  role="alert"
                  data-testid="pb-admin-tokens-error"
                  className="pb-admin-banner pb-admin-banner--error"
                >
                  <span>{tokensError}</span>
                  <button
                    type="button"
                    data-testid="pb-admin-tokens-retry-btn"
                    className="pb-admin-banner-btn pb-admin-banner-btn--danger"
                    disabled={actionBusy || issuingToken}
                    onClick={() => {
                      setIssuedTokenResult(null);
                      void fetchTokens();
                    }}
                  >
                    重试加载
                  </button>
                </div>
              )}

              {!loadingTokens && !tokensError && tokens.length === 0 && (
                <div data-testid="pb-admin-tokens-empty" className="pb-admin-empty">
                  <div className="pb-admin-empty-title">暂无有效令牌</div>
                  <p className="pb-admin-empty-desc">
                    目前没有处于有效期内的会话或签发令牌。您可以在右侧签发一个新的限时模型令牌。
                  </p>
                </div>
              )}

              {tokens.length > 0 && (
                <div className="pb-admin-table-wrap">
                  <table className="pb-admin-table" data-testid="pb-admin-tokens-table">
                    <thead>
                      <tr>
                        <th scope="col">名称</th>
                        <th scope="col">类型</th>
                        <th scope="col">签发时间</th>
                        <th scope="col">过期时间</th>
                        <th scope="col" className="pb-admin-th-action">
                          操作
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {tokens.map((item) => {
                        const remaining = formatRemaining(item.expires_at, nowMs);
                        const kindLabel = formatTokenKindLabel(item.kind);
                        return (
                          <tr
                            key={item.id}
                            data-testid={`pb-admin-token-row-${item.id}`}
                            className={item.current ? "is-current" : undefined}
                          >
                            <td className="pb-admin-cell-name">
                              <span className="pb-admin-cell-label">名称</span>
                              <div className="pb-admin-name-stack">
                                <span className="pb-admin-token-name">{item.name || item.id}</span>
                                {item.current && (
                                  <span
                                    data-testid="pb-admin-current-badge"
                                    className="pb-admin-current-badge"
                                  >
                                    当前会话
                                  </span>
                                )}
                              </div>
                            </td>
                            <td>
                              <span className="pb-admin-cell-label">类型</span>
                              <span className={`pb-admin-kind-pill pb-admin-kind-pill--${item.kind}`}>
                                {kindLabel}
                              </span>
                            </td>
                            <td className="pb-admin-cell-time">
                              <span className="pb-admin-cell-label">签发时间</span>
                              <time dateTime={new Date(item.issued_at * 1000).toISOString()}>
                                {formatUnixSeconds(item.issued_at)}
                              </time>
                            </td>
                            <td className="pb-admin-cell-time">
                              <span className="pb-admin-cell-label">过期时间</span>
                              <div className="pb-admin-expiry-stack">
                                <time dateTime={new Date(item.expires_at * 1000).toISOString()}>
                                  {formatUnixSeconds(item.expires_at)}
                                </time>
                                <span
                                  className={`pb-admin-remaining${
                                    remaining.urgent ? " is-urgent" : ""
                                  }`}
                                >
                                  {remaining.text}
                                </span>
                              </div>
                            </td>
                            <td className="pb-admin-cell-action">
                              <span className="pb-admin-cell-label">操作</span>
                              {item.current ? (
                                <button
                                  type="button"
                                  disabled
                                  data-testid={`pb-admin-self-protected-${item.id}`}
                                  className="pb-admin-self-protected-btn"
                                  title="当前管理员会话不可自撤销，请使用右上角退出登录"
                                >
                                  不可自撤销
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  data-testid={`pb-admin-revoke-btn-${item.id}`}
                                  className="pb-admin-row-revoke-btn"
                                disabled={actionBusy || issuingToken}
                                  onClick={() => setPendingConfirm({ kind: "revoke-one", item })}
                                >
                                  撤销
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Side column: Issue Token + Reset Shared Password */}
            <div className="pb-admin-side-stack">
              {/* Issue limited-time model token */}
              <section className="pb-admin-card" aria-labelledby="pb-admin-issue-heading">
                <h2 id="pb-admin-issue-heading" className="pb-admin-section-title">
                  签发限时模型令牌
                </h2>
                <p className="pb-admin-section-desc">
                  生成以 <code>pbllm_</code> 开头的限时凭证，分发给协作阅读者直接用于模型解锁。服务重启、重置共享密码或撤销时立即失效。
                </p>

                {issuedTokenResult && issuedTokenResult.expiresAt > Date.now() && (
                  <div
                    role="status"
                    aria-live="polite"
                    data-testid="pb-admin-issued-token-box"
                    className="pb-admin-once-box"
                  >
                    <div className="pb-admin-once-title">新令牌已签发（仅本次展示）</div>
                    <p className="pb-admin-once-warn">
                      请立即复制并妥善发送给使用方。关闭此卡片或退出后台后，系统将无法再次查看该令牌明文。
                    </p>
                    <code
                      data-testid="pb-admin-issued-token-value"
                      className="pb-admin-once-code"
                    >
                      {issuedTokenResult.token}
                    </code>
                    <div className="pb-admin-once-meta">
                      有效期：{formatDurationSeconds(issuedTokenResult.expires_in)}（
                      {issuedTokenResult.expires_in} 秒）
                    </div>
                    <div className="pb-admin-once-actions">
                      <button
                        type="button"
                        data-testid="pb-admin-copy-token-btn"
                        className="pb-admin-primary-btn pb-admin-btn-sm"
                        onClick={() => void handleCopyIssuedToken()}
                      >
                        {copyStatus === "copied"
                          ? "已复制令牌"
                          : copyStatus === "failed"
                            ? "复制失败，请手动复制"
                            : "复制令牌"}
                      </button>
                      <button
                        type="button"
                        data-testid="pb-admin-dismiss-token-btn"
                        className="pb-admin-secondary-btn pb-admin-btn-sm"
                        onClick={() => {
                          setIssuedTokenResult(null);
                          setCopyStatus("idle");
                        }}
                      >
                        我已保存，关闭
                      </button>
                    </div>
                  </div>
                )}

                <form
                  noValidate
                  aria-busy={issuingToken}
                  className="pb-admin-form pb-admin-group"
                  onSubmit={(e) => void handleIssueSubmit(e)}
                >
                  <div className="pb-admin-field">
                    <label htmlFor="pb-admin-issue-name" className="pb-admin-label">
                      令牌名称
                    </label>
                    <input
                      id="pb-admin-issue-name"
                      ref={issueNameInputRef}
                      data-testid="pb-admin-issue-name-input"
                      className={`pb-admin-input${issueNameError ? " pb-admin-input--invalid" : ""}`}
                      type="text"
                      maxLength={80}
                      value={issueName}
                      disabled={issuingToken}
                      placeholder="例如：组会演示 / 助教临时令牌"
                      aria-invalid={Boolean(issueNameError)}
                      aria-describedby={issueNameError ? "pb-admin-issue-name-err" : undefined}
                      onChange={(e) => {
                        setIssueName(e.target.value);
                        if (issueNameError) setIssueNameError(null);
                        if (issueSubmitError) setIssueSubmitError(null);
                      }}
                    />
                    {issueNameError && (
                      <div
                        id="pb-admin-issue-name-err"
                        role="alert"
                        data-testid="pb-admin-issue-name-error"
                        className="pb-admin-field-error"
                      >
                        {issueNameError}
                      </div>
                    )}
                  </div>

                  <div className="pb-admin-field">
                    <label htmlFor="pb-admin-issue-ttl" className="pb-admin-label">
                      有效时长（秒）
                    </label>
                    <div className="pb-admin-preset-row">
                      {TTL_PRESETS.map((preset) => {
                        const active = issueTtlRaw.trim() === String(preset.seconds);
                        return (
                          <button
                            key={preset.seconds}
                            type="button"
                            data-testid={`pb-admin-ttl-preset-${preset.seconds}`}
                            className={`pb-admin-preset-chip${active ? " is-active" : ""}`}
                            disabled={issuingToken}
                            onClick={() => {
                              setIssueTtlRaw(String(preset.seconds));
                              if (issueTtlError) setIssueTtlError(null);
                              if (issueSubmitError) setIssueSubmitError(null);
                            }}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      id="pb-admin-issue-ttl"
                      ref={issueTtlInputRef}
                      data-testid="pb-admin-issue-ttl-input"
                      className={`pb-admin-input${issueTtlError ? " pb-admin-input--invalid" : ""}`}
                      type="number"
                      min={60}
                      max={86400}
                      step={1}
                      value={issueTtlRaw}
                      disabled={issuingToken}
                      aria-invalid={Boolean(issueTtlError)}
                      aria-describedby={
                        issueTtlError ? "pb-admin-issue-ttl-err" : "pb-admin-issue-ttl-hint"
                      }
                      onChange={(e) => {
                        setIssueTtlRaw(e.target.value);
                        if (issueTtlError) setIssueTtlError(null);
                        if (issueSubmitError) setIssueSubmitError(null);
                      }}
                    />
                    <div id="pb-admin-issue-ttl-hint" className="pb-admin-hint">
                      {ttlHumanPreview}（允许 60–86400 秒）
                    </div>
                    {issueTtlError && (
                      <div
                        id="pb-admin-issue-ttl-err"
                        role="alert"
                        data-testid="pb-admin-issue-ttl-error"
                        className="pb-admin-field-error"
                      >
                        {issueTtlError}
                      </div>
                    )}
                  </div>

                  {issueSubmitError && (
                    <div
                      role="alert"
                      data-testid="pb-admin-issue-error"
                      className="pb-admin-banner pb-admin-banner--error"
                    >
                      {issueSubmitError}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="pb-admin-issue-submit-btn"
                    className="pb-admin-primary-btn pb-admin-primary-btn--full"
                    disabled={issuingToken || actionBusy}
                  >
                    {issuingToken ? "正在签发…" : "签发限时模型令牌"}
                  </button>
                </form>
              </section>

              {/* Reset shared model password */}
              <section className="pb-admin-card" aria-labelledby="pb-admin-reset-pwd-heading">
                <h2 id="pb-admin-reset-pwd-heading" className="pb-admin-section-title">
                  重置共享模型访问密码
                </h2>
                <p className="pb-admin-section-desc">
                  重置后服务端将立即撤销所有普通模型会话与已签发的限时令牌（需服务端开启{" "}
                  <code>PB_PASSWORD_MANAGEMENT=1</code>），当前管理员会话保持登录。
                </p>

                <form
                  noValidate
                  aria-busy={resettingPassword}
                  className="pb-admin-form pb-admin-group"
                  onSubmit={handleResetPasswordSubmit}
                >
                  <div className="pb-admin-field">
                    <label htmlFor="pb-admin-reset-new" className="pb-admin-label">
                      新共享密码
                    </label>
                    <div className="pb-admin-input-row">
                      <input
                        id="pb-admin-reset-new"
                        ref={resetNewInputRef}
                        data-testid="pb-admin-reset-new-input"
                        className={`pb-admin-input${resetNewError ? " pb-admin-input--invalid" : ""}`}
                        type={showResetNew ? "text" : "password"}
                        autoComplete="new-password"
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        value={resetNewPwd}
                        disabled={resettingPassword || actionBusy}
                        placeholder="输入 6–128 位新共享密码"
                        aria-invalid={Boolean(resetNewError)}
                        aria-describedby={
                          resetNewError ? "pb-admin-reset-new-err" : "pb-admin-reset-new-hint"
                        }
                        onChange={(e) => {
                          setResetNewPwd(e.target.value);
                          if (resetNewError) setResetNewError(null);
                          if (resetConfirmError) setResetConfirmError(null);
                          if (resetSubmitError) setResetSubmitError(null);
                        }}
                      />
                      <button
                        type="button"
                        data-testid="pb-admin-reset-new-toggle"
                        className="pb-admin-toggle-btn"
                        disabled={resettingPassword || actionBusy}
                        aria-pressed={showResetNew}
                        aria-label={showResetNew ? "隐藏新密码" : "显示新密码"}
                        onClick={() => setShowResetNew((v) => !v)}
                      >
                        {showResetNew ? "隐藏" : "显示"}
                      </button>
                    </div>
                    <div id="pb-admin-reset-new-hint" className="pb-admin-hint">
                      6–128 字符，不含首尾空白或换行，支持前导零。
                    </div>
                    {resetNewError && (
                      <div
                        id="pb-admin-reset-new-err"
                        role="alert"
                        data-testid="pb-admin-reset-new-error"
                        className="pb-admin-field-error"
                      >
                        {resetNewError}
                      </div>
                    )}
                  </div>

                  <div className="pb-admin-field">
                    <label htmlFor="pb-admin-reset-confirm" className="pb-admin-label">
                      确认新共享密码
                    </label>
                    <div className="pb-admin-input-row">
                      <input
                        id="pb-admin-reset-confirm"
                        ref={resetConfirmInputRef}
                        data-testid="pb-admin-reset-confirm-input"
                        className={`pb-admin-input${resetConfirmError ? " pb-admin-input--invalid" : ""}`}
                        type={showResetConfirm ? "text" : "password"}
                        autoComplete="new-password"
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        value={resetConfirmPwd}
                        disabled={resettingPassword || actionBusy}
                        placeholder="再次输入新共享密码"
                        aria-invalid={Boolean(resetConfirmError)}
                        aria-describedby={
                          resetConfirmError ? "pb-admin-reset-confirm-err" : undefined
                        }
                        onChange={(e) => {
                          setResetConfirmPwd(e.target.value);
                          if (resetConfirmError) setResetConfirmError(null);
                          if (resetSubmitError) setResetSubmitError(null);
                        }}
                      />
                      <button
                        type="button"
                        data-testid="pb-admin-reset-confirm-toggle"
                        className="pb-admin-toggle-btn"
                        disabled={resettingPassword || actionBusy}
                        aria-pressed={showResetConfirm}
                        aria-label={showResetConfirm ? "隐藏确认新密码" : "显示确认新密码"}
                        onClick={() => setShowResetConfirm((v) => !v)}
                      >
                        {showResetConfirm ? "隐藏" : "显示"}
                      </button>
                    </div>
                    {resetConfirmError && (
                      <div
                        id="pb-admin-reset-confirm-err"
                        role="alert"
                        data-testid="pb-admin-reset-confirm-error"
                        className="pb-admin-field-error"
                      >
                        {resetConfirmError}
                      </div>
                    )}
                  </div>

                  {resetSubmitError && (
                    <div
                      role="alert"
                      data-testid="pb-admin-reset-error"
                      className="pb-admin-banner pb-admin-banner--error"
                    >
                      {resetSubmitError}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="pb-admin-reset-submit-btn"
                    className="pb-admin-danger-btn pb-admin-primary-btn--full"
                    disabled={resettingPassword || actionBusy || issuingToken}
                  >
                    {resettingPassword ? "正在重置密码…" : "重置共享访问密码"}
                  </button>
                </form>
              </section>
            </div>
          </div>
        </div>
      </main>

      {pendingConfirm && (
        <ConfirmDialog
          testId="pb-admin-confirm-dialog"
          title={
            pendingConfirm.kind === "revoke-one"
              ? "确认撤销令牌"
              : pendingConfirm.kind === "revoke-all"
                ? "确认撤销其他全部令牌"
                : "确认重置共享模型访问密码"
          }
          description={
            pendingConfirm.kind === "revoke-one" ? (
              <p style={{ margin: 0 }}>
                确定要撤销令牌 <strong>{pendingConfirm.item.name || pendingConfirm.item.id}</strong>（
                {formatTokenKindLabel(pendingConfirm.item.kind)}）吗？撤销后该令牌将立即失效且不可恢复。
              </p>
            ) : pendingConfirm.kind === "revoke-all" ? (
              <p style={{ margin: 0 }}>
                将撤销除当前管理员会话之外的所有有效令牌（包含所有限时模型令牌、密码解锁会话及其他管理员会话），并清理本浏览器的普通模型解锁状态。确定继续吗？
              </p>
            ) : (
              <p style={{ margin: 0 }}>
                重置共享访问密码后，服务端将立即撤销全部普通模型会话及已签发的限时模型令牌（当前管理员会话保持有效），并清理本浏览器的普通模型解锁状态。确定重置吗？
              </p>
            )
          }
          onCancel={() => setPendingConfirm(null)}
          actions={[
            {
              id: "cancel",
              label: "取消",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setPendingConfirm(null),
            },
            {
              id: "confirm",
              label:
                pendingConfirm.kind === "revoke-one"
                  ? "确认撤销"
                  : pendingConfirm.kind === "revoke-all"
                    ? "确认全部撤销"
                    : "确认重置密码",
              variant: "danger",
              onClick: () => void executeConfirmedAction(),
            },
          ]}
        />
      )}
    </div>
  );
}
