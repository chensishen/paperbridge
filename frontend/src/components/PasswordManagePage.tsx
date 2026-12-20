import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiRequestError,
  LlmAccessMode,
  ProviderSettings,
  updateLlmPasswordApi,
} from "../api/client";
import "./PasswordManagePage.css";

interface PasswordManagePageProps {
  providerSettings: ProviderSettings | null;
  llmAccess: LlmAccessMode;
  onRefreshProvider: () => Promise<ProviderSettings>;
  onPasswordChanged: () => void;
  onBackToReader: () => void;
}

interface FieldValidationResult {
  currentError: string | null;
  newError: string | null;
  confirmError: string | null;
  valid: boolean;
}

export function validatePasswordForm(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string
): FieldValidationResult {
  let currentError: string | null = null;
  let newError: string | null = null;
  let confirmError: string | null = null;

  if (currentPassword.length === 0) {
    currentError = "请输入当前密码。";
  }

  if (newPassword.length === 0) {
    newError = "请输入新密码。";
  } else if (/[\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029]/.test(newPassword)) {
    newError = "新密码不能包含换行符。";
  } else if (/^\s|\s$/.test(newPassword)) {
    newError = "新密码首尾不能包含空白字符。";
  } else {
    const charLen = Array.from(newPassword).length;
    if (charLen < 6 || charLen > 128) {
      newError = "新密码长度需为 6–128 个字符。";
    } else if (currentPassword.length > 0 && newPassword === currentPassword) {
      newError = "新密码不能与当前密码相同。";
    }
  }

  if (confirmPassword.length === 0) {
    confirmError = "请再次输入新密码以确认。";
  } else if (confirmPassword !== newPassword) {
    confirmError = "两次输入的新密码不一致。";
  }

  return {
    currentError,
    newError,
    confirmError,
    valid: !currentError && !newError && !confirmError,
  };
}

function formatPasswordUpdateError(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.status === 401) {
      return err.message || "当前密码不正确，请核对后重试。";
    }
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
        ? `修改尝试过于频繁，请约 ${retryAfter} 秒后再试。`
        : "修改尝试过于频繁，请稍后再试。";
    }
    if (err.status === 403) {
      return err.message || "当前实例未开启网页改密或未配置共享访问密码。";
    }
    if (err.status === 422) {
      return (
        err.message ||
        "新密码格式不符合要求（需为 6–128 个字符，不含首尾空白或换行，且不能与当前密码相同）。"
      );
    }
    return err.message || "修改密码失败，请稍后重试。";
  }
  return "与服务端通信失败，请检查网络连接后重试。";
}

interface PasswordFieldRowProps {
  id: string;
  label: string;
  value: string;
  visible: boolean;
  disabled: boolean;
  placeholder: string;
  hint?: string;
  error: string | null;
  inputRef: React.RefObject<HTMLInputElement>;
  inputTestId: string;
  toggleTestId: string;
  errorTestId: string;
  showLabel: string;
  hideLabel: string;
  onChange: (value: string) => void;
  onToggleVisible: () => void;
}

function PasswordFieldRow({
  id,
  label,
  value,
  visible,
  disabled,
  placeholder,
  hint,
  error,
  inputRef,
  inputTestId,
  toggleTestId,
  errorTestId,
  showLabel,
  hideLabel,
  onChange,
  onToggleVisible,
}: PasswordFieldRowProps): React.ReactElement {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = `${id}-error`;
  const describedBy = [hintId, error ? errorId : undefined].filter(Boolean).join(" ") || undefined;

  return (
    <div className="pb-pwd-field">
      <label htmlFor={id} className="pb-pwd-label">
        {label}
      </label>
      <div className="pb-pwd-input-row">
        <input
          id={id}
          ref={inputRef}
          data-testid={inputTestId}
          className={`pb-pwd-input${error ? " pb-pwd-input--invalid" : ""}`}
          type={visible ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          data-testid={toggleTestId}
          className="pb-pwd-toggle"
          disabled={disabled}
          aria-pressed={visible}
          aria-label={visible ? hideLabel : showLabel}
          onClick={onToggleVisible}
        >
          {visible ? "隐藏" : "显示"}
        </button>
      </div>
      {hint && (
        <div id={hintId} className="pb-pwd-hint">
          {hint}
        </div>
      )}
      {error && (
        <div id={errorId} role="alert" data-testid={errorTestId} className="pb-pwd-field-error">
          {error}
        </div>
      )}
    </div>
  );
}

export function PasswordManagePage({
  providerSettings,
  llmAccess,
  onRefreshProvider,
  onPasswordChanged,
  onBackToReader,
}: PasswordManagePageProps): React.ReactElement {
  const currentRef = useRef<HTMLInputElement | null>(null);
  const newRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLInputElement | null>(null);
  const feedbackRef = useRef<HTMLDivElement | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [currentError, setCurrentError] = useState<string | null>(null);
  const [newError, setNewError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [refreshingProvider, setRefreshingProvider] = useState(false);
  const [providerLoadError, setProviderLoadError] = useState<string | null>(null);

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
    void refreshStatus();
    return () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    };
  }, [refreshStatus]);

  useEffect(() => {
    if ((submitError || successMessage) && feedbackRef.current?.scrollIntoView) {
      feedbackRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [submitError, successMessage]);

  const passwordStoreCorrupted = Boolean(providerSettings?.password_store_corrupted);
  const canManagePassword = Boolean(providerSettings?.password_management) && !passwordStoreCorrupted;
  const formDisabled = !canManagePassword || submitting;

  const handleBackClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onBackToReader();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formDisabled) return;

    const validation = validatePasswordForm(currentPassword, newPassword, confirmPassword);
    setCurrentError(validation.currentError);
    setNewError(validation.newError);
    setConfirmError(validation.confirmError);
    setSubmitError(null);

    if (!validation.valid) {
      if (validation.currentError) currentRef.current?.focus();
      else if (validation.newError) newRef.current?.focus();
      else if (validation.confirmError) confirmRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setSuccessMessage(null);
    try {
      await updateLlmPasswordApi({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setShowCurrent(false);
      setShowNew(false);
      setShowConfirm(false);
      setCurrentError(null);
      setNewError(null);
      setConfirmError(null);
      setSubmitError(null);
      onPasswordChanged();
      setSuccessMessage("密码已修改，所有人需使用新密码重新解锁。");
    } catch (err) {
      setSubmitError(formatPasswordUpdateError(err));
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          currentRef.current?.focus();
        } else if (err.status === 403) {
          void refreshStatus();
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderNonEnabledPill = () => {
    if (!providerSettings && refreshingProvider) {
      return (
        <span data-testid="pb-password-status-pill" className="pb-pwd-pill pb-pwd-pill--muted">
          检查配置中…
        </span>
      );
    }
    if (!providerSettings) {
      return (
        <span data-testid="pb-password-status-pill" className="pb-pwd-pill pb-pwd-pill--danger">
          状态未知
        </span>
      );
    }
    if (passwordStoreCorrupted) {
      return (
        <span data-testid="pb-password-status-pill" className="pb-pwd-pill pb-pwd-pill--danger">
          密码存储损坏
        </span>
      );
    }
    if (!canManagePassword) {
      return (
        <span data-testid="pb-password-status-pill" className="pb-pwd-pill pb-pwd-pill--warn">
          当前已禁用
        </span>
      );
    }
    return null;
  };

  return (
    <div data-testid="pb-password-page" className="pb-pwd-page">
      <header className="pb-pwd-header">
        <div className="pb-pwd-brand-wrap">
          <img
            src="/paperbridge.svg"
            alt=""
            aria-hidden="true"
            data-testid="pb-brand-logo"
            width={24}
            height={24}
            className="pb-pwd-brand-icon"
          />
          <strong className="pb-pwd-brand">PaperBridge</strong>
        </div>
        <a
          href="#/"
          data-testid="pb-password-back-link"
          className="pb-pwd-back-link"
          onClick={handleBackClick}
        >
          ← 返回阅读器
        </a>
      </header>

      <main aria-label="修改模型访问密码" className="pb-pwd-main">
        <div className="pb-pwd-card">
          <div className="pb-pwd-title-row">
            <h1 className="pb-pwd-title">修改模型访问密码</h1>
            {renderNonEnabledPill()}
          </div>

          <p data-testid="pb-password-scope-notice" className="pb-pwd-notice">
            此密码供所有人共享。修改后，所有人都需要重新解锁，模型 API 密钥不受影响。
          </p>

          {!providerSettings && refreshingProvider && (
            <div role="status" data-testid="pb-password-loading" className="pb-pwd-banner pb-pwd-banner--loading">
              正在检查当前实例的密码管理配置…
            </div>
          )}

          {!providerSettings && !refreshingProvider && providerLoadError && (
            <div role="alert" data-testid="pb-password-provider-error" className="pb-pwd-banner pb-pwd-banner--error">
              <span>{providerLoadError}</span>
              <button
                type="button"
                data-testid="pb-password-retry-status-btn"
                className="pb-pwd-banner-btn pb-pwd-banner-btn--danger"
                onClick={() => void refreshStatus()}
              >
                重新检查
              </button>
            </div>
          )}

          {providerSettings && passwordStoreCorrupted && (
            <div role="alert" data-testid="pb-password-corrupted-banner" className="pb-pwd-banner pb-pwd-banner--error">
              <div>
                <div className="pb-pwd-banner-title">
                  访问密码存储文件已损坏，模型功能已禁用
                </div>
                <div>
                  服务端持久化密码文件 <code>llm_password.json</code> 已损坏或不可读，系统已安全禁用模型且不会回退至初始密码。请管理员停机后删除数据目录下的 <code>llm_password.json</code> 并重启服务恢复。
                </div>
              </div>
              <button
                type="button"
                data-testid="pb-password-refresh-btn"
                className="pb-pwd-banner-btn pb-pwd-banner-btn--danger"
                disabled={refreshingProvider}
                onClick={() => void refreshStatus()}
              >
                {refreshingProvider ? "刷新中…" : "刷新状态"}
              </button>
            </div>
          )}

          {providerSettings && !passwordStoreCorrupted && !canManagePassword && (
            <div role="status" data-testid="pb-password-disabled-banner" className="pb-pwd-banner pb-pwd-banner--warn">
              <div>
                <div className="pb-pwd-banner-title">
                  {llmAccess === "password"
                    ? "当前实例未开启网页改密功能"
                    : "当前实例尚未设置共享模型访问密码"}
                </div>
                <div>
                  {llmAccess === "password"
                    ? "网页改密默认关闭（需服务端开启 PB_PASSWORD_MANAGEMENT=1），下面表单已禁用。"
                    : "仅当服务端已配置共享密码（PB_LLM_PASSWORD）且开启 PB_PASSWORD_MANAGEMENT=1 时可修改。"}
                </div>
              </div>
              <button
                type="button"
                data-testid="pb-password-refresh-btn"
                className="pb-pwd-banner-btn pb-pwd-banner-btn--warn"
                disabled={refreshingProvider}
                onClick={() => void refreshStatus()}
              >
                {refreshingProvider ? "刷新中…" : "刷新状态"}
              </button>
            </div>
          )}

          <form
            noValidate
            aria-busy={submitting}
            className="pb-pwd-form"
            onSubmit={(e) => void handleSubmit(e)}
          >
            <PasswordFieldRow
              id="pb-current-password"
              label="当前密码"
              value={currentPassword}
              visible={showCurrent}
              disabled={formDisabled}
              placeholder="输入当前共享访问密码"
              error={currentError}
              inputRef={currentRef}
              inputTestId="pb-current-password-input"
              toggleTestId="pb-current-password-toggle"
              errorTestId="pb-current-password-error"
              showLabel="显示当前密码"
              hideLabel="隐藏当前密码"
              onChange={(val) => {
                setCurrentPassword(val);
                if (currentError) setCurrentError(null);
                if (submitError) setSubmitError(null);
                if (successMessage) setSuccessMessage(null);
              }}
              onToggleVisible={() => setShowCurrent((v) => !v)}
            />

            <PasswordFieldRow
              id="pb-new-password"
              label="新密码"
              value={newPassword}
              visible={showNew}
              disabled={formDisabled}
              placeholder="输入 6–128 位新密码"
              hint="6–128 字符，不含首尾空白或换行，不能与当前相同，支持前导零。"
              error={newError}
              inputRef={newRef}
              inputTestId="pb-new-password-input"
              toggleTestId="pb-new-password-toggle"
              errorTestId="pb-new-password-error"
              showLabel="显示新密码"
              hideLabel="隐藏新密码"
              onChange={(val) => {
                setNewPassword(val);
                if (newError) setNewError(null);
                if (confirmError) setConfirmError(null);
                if (submitError) setSubmitError(null);
                if (successMessage) setSuccessMessage(null);
              }}
              onToggleVisible={() => setShowNew((v) => !v)}
            />

            <PasswordFieldRow
              id="pb-confirm-password"
              label="确认新密码"
              value={confirmPassword}
              visible={showConfirm}
              disabled={formDisabled}
              placeholder="再次输入新密码"
              error={confirmError}
              inputRef={confirmRef}
              inputTestId="pb-confirm-password-input"
              toggleTestId="pb-confirm-password-toggle"
              errorTestId="pb-confirm-password-error"
              showLabel="显示确认新密码"
              hideLabel="隐藏确认新密码"
              onChange={(val) => {
                setConfirmPassword(val);
                if (confirmError) setConfirmError(null);
                if (submitError) setSubmitError(null);
                if (successMessage) setSuccessMessage(null);
              }}
              onToggleVisible={() => setShowConfirm((v) => !v)}
            />

            {submitError && (
              <div
                ref={feedbackRef}
                role="alert"
                data-testid="pb-password-submit-error"
                className="pb-pwd-banner pb-pwd-banner--error"
              >
                {submitError}
              </div>
            )}

            {successMessage && (
              <div
                ref={feedbackRef}
                role="status"
                aria-live="polite"
                data-testid="pb-password-success"
                className="pb-pwd-banner pb-pwd-banner--success"
              >
                <div>{successMessage}</div>
                <a
                  href="#/"
                  data-testid="pb-password-success-back-link"
                  className="pb-pwd-banner-btn pb-pwd-banner-btn--success"
                  onClick={handleBackClick}
                >
                  返回阅读器重新解锁
                </a>
              </div>
            )}

            <div className="pb-pwd-actions">
              <button
                type="submit"
                data-testid="pb-password-submit-btn"
                className="pb-pwd-submit-btn"
                data-submitting={submitting ? "true" : "false"}
                disabled={formDisabled}
              >
                {submitting ? "正在提交修改…" : "确认修改密码"}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
