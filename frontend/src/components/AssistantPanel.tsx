import {
  AlertTriangle,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  CircleStop,
  FlaskConical,
  Languages,
  LoaderCircle,
  MessageSquareText,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import { currentChapter, useAppStore } from "../store/useAppStore";
import type { Answer, Job, ScopeType, TranslationItem } from "../types";
import { Dialog } from "./Dialog";

const STAGE_LABELS: Record<string, string> = {
  retrieving: "检索原文",
  generating: "生成内容",
  validating: "校验证据",
  translating: "翻译段落",
};

const STATUS_LABELS = {
  supported: "已有证据",
  partial: "部分证据已隐藏",
  unsupported: "证据不足",
};

interface ConsentAction {
  run: () => Promise<void>;
}

export function AssistantPanel() {
  const paper = useAppStore((state) => state.paper);
  const reading = useAppStore((state) => state.reading);
  const flatChapters = useAppStore((state) => state.flatChapters);
  const provider = useAppStore((state) => state.provider);
  const scopes = useAppStore((state) => state.scopes);
  const selectionAnchor = useAppStore((state) => state.selectionAnchor);
  const answers = useAppStore((state) => state.answers);
  const activeJobs = useAppStore((state) => state.activeJobs);
  const assistantTab = useAppStore((state) => state.assistantTab);
  const translationItems = useAppStore((state) => state.translationItems);
  const translationLoading = useAppStore((state) => state.translationLoading);
  const glossary = useAppStore((state) => state.glossary);
  const runAsk = useAppStore((state) => state.runAsk);
  const watchJob = useAppStore((state) => state.watchJob);
  const cancelJob = useAppStore((state) => state.cancelJob);
  const retryJob = useAppStore((state) => state.retryJob);
  const saveAnswerNote = useAppStore((state) => state.saveAnswerNote);
  const saveTranslationNote = useAppStore((state) => state.saveTranslationNote);
  const jumpTo = useAppStore((state) => state.jumpTo);
  const setStatus = useAppStore((state) => state.setStatus);
  const setAssistantTab = useAppStore((state) => state.setAssistantTab);
  const loadTranslations = useAppStore((state) => state.loadTranslations);
  const runChapterTranslation = useAppStore((state) => state.runChapterTranslation);
  const runPaperTranslation = useAppStore((state) => state.runPaperTranslation);
  const loadGlossary = useAppStore((state) => state.loadGlossary);
  const prefs = useAiPrefs();
  const [question, setQuestion] = useState(() => localStorage.getItem("pb:draft:ask") ?? "");
  const [scopeType, setScopeType] = useState<ScopeType>("chapter");
  const [submitting, setSubmitting] = useState(false);
  const [consentAction, setConsentAction] = useState<ConsentAction | null>(null);
  const [fullPaperConfirm, setFullPaperConfirm] = useState(false);
  const [termEn, setTermEn] = useState("");
  const [termZh, setTermZh] = useState("");
  const chapter = currentChapter(flatChapters, reading.page);

  useEffect(() => {
    if (!scopes) return;
    const currentAvailable =
      scopeType === "selection"
        ? scopes.selection.available
        : scopeType === "chapter"
          ? scopes.chapter.available
          : scopes.paper.available;
    if (currentAvailable) return;
    if (scopes.selection.available) setScopeType("selection");
    else if (scopes.chapter.available) setScopeType("chapter");
    else if (scopes.paper.available) setScopeType("paper");
  }, [scopes, scopeType, selectionAnchor]);

  useEffect(() => {
    if (selectionAnchor && scopes?.selection.available) {
      setScopeType("selection");
    }
  }, [selectionAnchor?.paragraph_id, scopes?.selection.available]);

  useEffect(() => {
    window.localStorage.setItem("pb:draft:ask", question);
  }, [question]);

  useEffect(() => {
    if (assistantTab === "translation" && chapter) {
      void loadTranslations(chapter.id);
    }
  }, [assistantTab, chapter?.id, loadTranslations]);

  const jobs = useMemo(
    () =>
      Object.values(activeJobs)
        .filter((job): job is Job => Boolean(job.kind))
        .reverse()
        .slice(0, 4),
    [activeJobs],
  );

  if (!paper) return null;

  const providerReady = scopes?.provider.ready ?? provider?.configured ?? false;
  const providerReason = scopes?.provider.reason ?? (providerReady ? null : "尚未配置模型，见设置");

  const executeAsk = async () => {
    if (!question.trim() || !providerReady) return;
    setSubmitting(true);
    try {
      const jobId = await runAsk(question.trim(), scopeType, prefs.language);
      setQuestion("");
      localStorage.removeItem("pb:draft:ask");
      void watchJob(jobId);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "提问失败");
    } finally {
      setSubmitting(false);
    }
  };

  const submit = () => {
    if (!question.trim() || submitting) return;
    if (provider?.is_cloud && !provider.consent) {
      setConsentAction({ run: executeAsk });
      return;
    }
    void executeAsk();
  };

  const translatePaper = async () => {
    if (!chapter && !flatChapters.length) return;
    const jobId = await runPaperTranslation(false);
    const job = await watchJob(jobId);
    if (job.status === "succeeded" && chapter) await loadTranslations(chapter.id);
  };

  const translateChapter = async () => {
    if (!chapter) return;
    const jobId = await runChapterTranslation(chapter.id, false);
    const job = await watchJob(jobId);
    if (job.status === "succeeded") await loadTranslations(chapter.id);
  };

  return (
    <aside className="assistant" aria-label="阅读助手">
      <div className="panel-tabs" role="tablist" aria-label="助手功能">
        <button
          type="button"
          role="tab"
          aria-selected={assistantTab === "qa"}
          className={assistantTab === "qa" ? "active" : ""}
          onClick={() => setAssistantTab("qa")}
        >
          <MessageSquareText size={16} aria-hidden="true" />
          问答与解释
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={assistantTab === "translation"}
          className={assistantTab === "translation" ? "active" : ""}
          onClick={() => setAssistantTab("translation")}
        >
          <Languages size={16} aria-hidden="true" />
          译文
        </button>
      </div>

      {assistantTab === "qa" ? (
        <>
          <div className="assistant-controls">
            <div className="control-row">
              <fieldset>
                <legend>解释级别</legend>
                <div className="segmented" role="radiogroup" aria-label="解释级别">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={prefs.level === "intro"}
                    className={prefs.level === "intro" ? "active" : ""}
                    onClick={() => prefs.setLevel("intro")}
                  >
                    入门
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={prefs.level === "academic"}
                    className={prefs.level === "academic" ? "active" : ""}
                    onClick={() => prefs.setLevel("academic")}
                  >
                    学术
                  </button>
                </div>
              </fieldset>
              <label className="compact-select">
                <span>回答语言</span>
                <select
                  value={prefs.language}
                  onChange={(event) => prefs.setLanguage(event.target.value as "zh" | "en")}
                >
                  <option value="zh">简体中文</option>
                  <option value="en">English</option>
                </select>
              </label>
            </div>

            <fieldset className="scope-fieldset">
              <legend>问答范围</legend>
              <div className="scope-options" role="radiogroup" aria-label="问答范围">
                {(["selection", "chapter", "paper"] as ScopeType[]).map((type) => {
                  const item = scopes?.[type];
                  const available = item?.available ?? false;
                  return (
                    <label
                      key={type}
                      className={`scope-option ${scopeType === type ? "active" : ""} ${providerReady ? "" : "disabled"}`}
                      aria-disabled={!available || !providerReady}
                    >
                      <input
                        type="radio"
                        name="scope"
                        value={type}
                        checked={scopeType === type}
                        onChange={() => available && providerReady && setScopeType(type)}
                        aria-disabled={!available || !providerReady}
                        aria-describedby={`scope-reason-${type}`}
                      />
                      <span>{type === "selection" ? "选中文本" : type === "chapter" ? "当前章节" : "全文"}</span>
                      <small>{item?.paragraph_count ?? 0} 段</small>
                    </label>
                  );
                })}
              </div>
              <p className="scope-preview" aria-live="polite">
                {!providerReady
                  ? providerReason
                  : scopes?.[scopeType]?.available
                    ? scopes[scopeType].label
                    : scopes?.[scopeType]?.reason ?? "正在检查范围…"}
              </p>
              {(["selection", "chapter", "paper"] as ScopeType[]).map((type) =>
                scopes?.[type]?.reason ? (
                  <span key={type} id={`scope-reason-${type}`} className="sr-only">
                    {scopes[type].reason}
                  </span>
                ) : null,
              )}
            </fieldset>
          </div>

          <div className="job-stack" aria-live="polite">
            {jobs.map((job) => (
              <TaskStatus
                key={job.id}
                job={job}
                onCancel={() => void cancelJob(job.id)}
                onRetry={async () => {
                  const id = await retryJob(job.id);
                  void watchJob(id);
                }}
              />
            ))}
          </div>

          <div className="assistant-scroll">
            {!answers.length ? (
              <div className="assistant-empty">
                <span className="empty-illustration" aria-hidden="true">
                  <BookOpenCheck size={30} />
                </span>
                <h2>从可核验的问题开始</h2>
                <p>每条回答都会显示提交时的范围，并把引用回连到原文页码。</p>
                <dl>
                  <div>
                    <dt>当前范围</dt>
                    <dd>{scopes?.[scopeType]?.label ?? "等待选择"}</dd>
                  </div>
                  <div>
                    <dt>提供方</dt>
                    <dd>{provider?.name === "mock" ? "演示模式" : provider?.name ?? "未配置"}</dd>
                  </div>
                </dl>
              </div>
            ) : null}
            {answers.map((answer) => (
              <AnswerCard
                key={answer.id}
                answer={answer}
                onJump={(page, paragraphId, quote) =>
                  jumpTo(page, {
                    paragraphId,
                    quote,
                    trigger: document.activeElement as HTMLElement,
                  })
                }
                onSave={async () => {
                  try {
                    await saveAnswerNote(answer);
                    setStatus("回答已保存为笔记");
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : "保存笔记失败");
                  }
                }}
              />
            ))}
          </div>

          <form
            className="ask-composer"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <label htmlFor="ask-input">向论文提问</label>
            <textarea
              id="ask-input"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              rows={3}
              maxLength={2000}
              placeholder={
                providerReady
                  ? "例如：编码器为什么使用残差连接？"
                  : "尚未配置模型，见设置"
              }
              disabled={!providerReady}
            />
            <div className="composer-footer">
              <span>{question.length} / 2000</span>
              <button
                type="submit"
                className="button primary"
                disabled={!providerReady || !question.trim() || submitting || !scopes?.[scopeType]?.available}
              >
                {submitting ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
                提交问题
              </button>
            </div>
          </form>
        </>
      ) : (
        <TranslationPanel
          chapterTitle={chapter?.title ?? "当前章节"}
          chapterId={chapter?.id ?? null}
          items={translationItems}
          loading={translationLoading}
          jobs={jobs.filter((job) => job.kind === "translate")}
          glossary={glossary}
          termEn={termEn}
          termZh={termZh}
          onTermEn={setTermEn}
          onTermZh={setTermZh}
          onTranslateChapter={() => void translateChapter()}
          onTranslatePaper={() => setFullPaperConfirm(true)}
          onAddTerm={async () => {
            if (!paper || !termEn.trim() || !termZh.trim()) return;
            await api.addTerm(paper.id, termEn.trim(), termZh.trim());
            setTermEn("");
            setTermZh("");
            await loadGlossary();
          }}
          onJump={(page, paragraphId) =>
            jumpTo(page, {
              paragraphId,
              trigger: document.activeElement as HTMLElement,
            })
          }
          onCancel={(jobId) => void cancelJob(jobId)}
          onSaveTranslation={async (job) => {
            try {
              await saveTranslationNote(job);
              setStatus("译文已保存为笔记");
            } catch (error) {
              setStatus(error instanceof Error ? error.message : "保存译文失败");
            }
          }}
        />
      )}

      {consentAction ? (
        <Dialog
          title="允许发送到云端？"
          onClose={() => setConsentAction(null)}
          footer={
            <>
              <button
                className="button secondary"
                type="button"
                data-autofocus
                onClick={() => {
                  setConsentAction(null);
                  setStatus("需要授权后才能使用云端模型");
                }}
              >
                拒绝
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={async () => {
                  if (!provider) return;
                  await api.setConsent(provider.name, "session");
                  const action = consentAction;
                  setConsentAction(null);
                  await action.run();
                }}
              >
                允许本次会话
              </button>
              <button
                className="button primary"
                type="button"
                onClick={async () => {
                  if (!provider) return;
                  await api.setConsent(provider.name, "always");
                  const action = consentAction;
                  setConsentAction(null);
                  await action.run();
                }}
              >
                始终允许
              </button>
            </>
          }
        >
          <div className="consent-summary">
            <ShieldCheck size={28} aria-hidden="true" />
            <p>
              将使用 <strong>{provider?.model ?? provider?.name}</strong> 处理
              <strong>{scopes?.[scopeType]?.label ?? "当前范围"}</strong>，共
              <strong>{scopes?.[scopeType]?.paragraph_count ?? 0} 段</strong>。
            </p>
            <p>所选范围内的原文内容将发送到第三方服务，本机论文文件不会上传。</p>
          </div>
        </Dialog>
      ) : null}

      {fullPaperConfirm ? (
        <Dialog
          title="翻译全文？"
          onClose={() => setFullPaperConfirm(false)}
          footer={
            <>
              <button className="button secondary" type="button" data-autofocus onClick={() => setFullPaperConfirm(false)}>
                取消
              </button>
              <button
                className="button primary"
                type="button"
                onClick={async () => {
                  setFullPaperConfirm(false);
                  await translatePaper();
                }}
              >
                开始翻译
              </button>
            </>
          }
        >
          <p>
            将按章节顺序翻译 {scopes?.paper.paragraph_count ?? 0} 个正文段落，跳过参考文献。
            已完成译文会在重试时跳过。
          </p>
        </Dialog>
      ) : null}
    </aside>
  );
}

function TaskStatus({
  job,
  onCancel,
  onRetry,
  onSaveTranslation,
}: {
  job: Job;
  onCancel: () => void;
  onRetry: () => void;
  onSaveTranslation?: (job: Job) => void;
}) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!["queued", "running"].includes(job.status)) return;
    const timeout = window.setTimeout(() => setLong(true), 10_000);
    return () => window.clearTimeout(timeout);
  }, [job.status]);
  const active = job.status === "queued" || job.status === "running";
  return (
    <div className={`task-card status-${job.status}`}>
      <div className="task-icon">
        {active ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : null}
        {job.status === "failed" ? <AlertTriangle size={17} aria-hidden="true" /> : null}
        {job.status === "cancelled" || job.status === "superseded" ? <CircleStop size={17} aria-hidden="true" /> : null}
      </div>
      <div className="task-copy">
        <strong>{job.status === "superseded" ? "已被新请求取代" : jobStatusLabel(job)}</strong>
        <span>{job.error?.message ?? job.progress_text ?? STAGE_LABELS[job.stage ?? ""] ?? "等待处理"}</span>
        {active && long ? <span className="task-long">仍在处理，可以取消</span> : null}
        {active && job.progress_total ? (
          <div
            className="progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={job.progress_total}
            aria-valuenow={job.progress_current ?? 0}
            aria-label={job.progress_text ?? "任务进度"}
          >
            <span
              style={{
                width: `${Math.max(3, ((job.progress_current ?? 0) / job.progress_total) * 100)}%`,
              }}
            />
          </div>
        ) : null}
      </div>
      <div className="task-actions">
        {active ? (
          <button type="button" className="text-button" onClick={onCancel}>
            取消
          </button>
        ) : null}
        {job.status === "failed" || job.status === "cancelled" ? (
          <button type="button" className="text-button" onClick={onRetry}>
            <RefreshCw size={13} aria-hidden="true" />
            重试
          </button>
        ) : null}
      </div>
      {job.status === "succeeded" && job.kind === "translate" &&
      typeof (job.result as { text?: unknown } | null)?.text === "string" ? (
        <div className="selection-translation-result">
          <p>{(job.result as { text: string }).text}</p>
          <button
            type="button"
            className="button small secondary"
            onClick={() => onSaveTranslation?.(job)}
          >
            <Save size={14} aria-hidden="true" />
            保存译文
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AnswerCard({
  answer,
  onJump,
  onSave,
}: {
  answer: Answer;
  onJump: (page: number, paragraphId: string, quote: string) => void;
  onSave: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const StatusIcon =
    answer.support_status === "supported"
      ? CheckCircle2
      : answer.support_status === "partial"
        ? AlertTriangle
        : ShieldAlert;
  return (
    <article className={`answer-card support-${answer.support_status}`}>
      <header>
        <div className="answer-labels">
          <span className="scope-label">{answer.scope_label}</span>
          <span className="ai-label">
            <Sparkles size={13} aria-hidden="true" />
            AI 生成
          </span>
          {answer.provider === "mock" ? (
            <span className="demo-label">
              <FlaskConical size={13} aria-hidden="true" />
              演示模式
            </span>
          ) : null}
        </div>
        <p className="answer-question">{answer.question}</p>
      </header>
      {answer.support_status === "unsupported" ? (
        <div className="unsupported-banner">
          <ShieldAlert size={19} aria-hidden="true" />
          <div>
            <strong>证据不足</strong>
            <p>未能在所选范围内找到可核验的原文依据。</p>
          </div>
        </div>
      ) : null}
      <div className={`answer-text ${answer.support_status === "unsupported" ? "model-only" : ""}`}>
        {answer.support_status === "unsupported" ? (
          <details>
            <summary>未经证据支持的模型回答（仅供参考）</summary>
            <p>{answer.answer_text}</p>
          </details>
        ) : (
          <p>{answer.answer_text}</p>
        )}
      </div>
      <div className="answer-status">
        <span className={`support-badge ${answer.support_status}`}>
          <StatusIcon size={15} aria-hidden="true" />
          {STATUS_LABELS[answer.support_status]}
        </span>
        {answer.explain_level ? (
          <span className="meta-chip">{answer.explain_level === "intro" ? "入门解释" : "学术解释"}</span>
        ) : null}
        {answer.dropped_evidence ? (
          <span className="warning-text">有 {answer.dropped_evidence} 条引用未通过校验，已隐藏</span>
        ) : null}
      </div>
      {answer.evidence.length ? (
        <div className="evidence-list">
          {answer.evidence.map((evidence) => (
            <article key={evidence.id} className="evidence-card">
              <button type="button" className="page-link" onClick={() => onJump(evidence.page, evidence.paragraph_id, evidence.quote)}>
                p.{evidence.page}
              </button>
              <blockquote>{evidence.quote}</blockquote>
              <button type="button" className="text-button" onClick={() => onJump(evidence.page, evidence.paragraph_id, evidence.quote)}>
                在原文中查看
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </article>
          ))}
        </div>
      ) : null}
      <footer className="answer-footer">
        <button
          type="button"
          className="button small secondary"
          disabled={!answer.evidence.length || saving}
          onClick={async () => {
            setSaving(true);
            try {
              await onSave();
            } finally {
              setSaving(false);
            }
          }}
        >
          <Save size={14} aria-hidden="true" />
          保存为笔记
        </button>
      </footer>
    </article>
  );
}

function TranslationPanel({
  chapterTitle,
  chapterId,
  items,
  loading,
  jobs,
  glossary,
  termEn,
  termZh,
  onTermEn,
  onTermZh,
  onTranslateChapter,
  onTranslatePaper,
  onAddTerm,
  onJump,
  onCancel,
  onSaveTranslation,
}: {
  chapterTitle: string;
  chapterId: string | null;
  items: TranslationItem[];
  loading: boolean;
  jobs: Job[];
  glossary: Array<{ id: string; term_en: string; term_zh: string; note: string | null }>;
  termEn: string;
  termZh: string;
  onTermEn: (value: string) => void;
  onTermZh: (value: string) => void;
  onTranslateChapter: () => void;
  onTranslatePaper: () => void;
  onAddTerm: () => Promise<void>;
  onJump: (page: number, paragraphId: string) => void;
  onCancel: (jobId: string) => void;
  onSaveTranslation: (job: Job) => void;
}) {
  const [showGlossary, setShowGlossary] = useState(false);
  const completed = items.filter((item) => item.translation).length;
  return (
    <div className="translation-panel">
      <div className="translation-toolbar">
        <div>
          <span className="section-kicker">当前章节</span>
          <strong>{chapterTitle}</strong>
          <small>{completed} / {items.length} 段已有译文</small>
        </div>
        <div>
          <button type="button" className="button small secondary" disabled={!chapterId} onClick={onTranslateChapter}>
            <Languages size={14} aria-hidden="true" />
            翻译本章
          </button>
          <button type="button" className="button small primary" onClick={onTranslatePaper}>
            全文翻译
          </button>
        </div>
      </div>
      <div className="job-stack" aria-live="polite">
        {jobs.map((job) => (
          <TaskStatus
            key={job.id}
            job={job}
            onCancel={() => onCancel(job.id)}
            onRetry={() => undefined}
            onSaveTranslation={onSaveTranslation}
          />
        ))}
      </div>
      <div className="translation-scroll">
        {loading ? <p className="center-note">正在读取译文…</p> : null}
        {!loading && !items.length ? (
          <div className="assistant-empty">
            <Languages size={30} aria-hidden="true" />
            <h2>逐段对照原文</h2>
            <p>翻译当前章节或全文后，点击任一侧段落可联动词到原文对应位置。</p>
          </div>
        ) : null}
        {items.map((item) => (
          <article key={item.paragraph.id} className="translation-row">
            <button type="button" className="translation-cell source-cell" onClick={() => onJump(item.paragraph.page, item.paragraph.id)}>
              <span>
                p.{item.paragraph.page}
                {item.paragraph.has_formula ? (
                  <span className="formula-tag">
                    <AlertTriangle size={12} aria-hidden="true" />
                    含公式
                  </span>
                ) : null}
              </span>
              <p>{item.paragraph.text}</p>
            </button>
            <button type="button" className="translation-cell target-cell" onClick={() => onJump(item.paragraph.page, item.paragraph.id)}>
              <span>
                <span className="sr-only">第 {item.paragraph.page} 页译文</span>
              </span>
              {item.translation ? (
                <>
                  <p>{item.translation.text}</p>
                  {item.translation.warning ? (
                    <span className="term-warning">
                      <AlertTriangle size={13} aria-hidden="true" />
                      {item.translation.warning}
                    </span>
                  ) : null}
                </>
              ) : (
                <p className="missing-translation">尚未翻译</p>
              )}
            </button>
          </article>
        ))}
      </div>
      <section className="glossary-box">
        <button type="button" className="glossary-heading" onClick={() => setShowGlossary((open) => !open)} aria-expanded={showGlossary}>
          <span>术语表</span>
          <small>{glossary.length} 项</small>
        </button>
        {showGlossary ? (
          <div>
            <form
              className="glossary-form"
              onSubmit={(event) => {
                event.preventDefault();
                void onAddTerm();
              }}
            >
              <label>
                <span>英文</span>
                <input value={termEn} onChange={(event) => onTermEn(event.target.value)} placeholder="self-attention" />
              </label>
              <label>
                <span>中文</span>
                <input value={termZh} onChange={(event) => onTermZh(event.target.value)} placeholder="自注意力" />
              </label>
              <button className="button small secondary" type="submit" disabled={!termEn.trim() || !termZh.trim()}>
                添加
              </button>
            </form>
            <ul className="glossary-list">
              {glossary.map((term) => (
                <li key={term.id}>
                  <strong>{term.term_en}</strong>
                  <ArrowRight size={13} aria-hidden="true" />
                  <span>{term.term_zh}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function useAiPrefs() {
  const initial = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem("pb:ai-prefs") ?? "{}") as {
        level?: "intro" | "academic";
        language?: "zh" | "en";
      };
    } catch {
      return {};
    }
  }, []);
  const [level, setLevelState] = useState<"intro" | "academic">(initial.level ?? "intro");
  const [language, setLanguageState] = useState<"zh" | "en">(initial.language ?? "zh");
  const persist = (nextLevel: "intro" | "academic", nextLanguage: "zh" | "en") => {
    localStorage.setItem("pb:ai-prefs", JSON.stringify({ level: nextLevel, language: nextLanguage }));
  };
  return {
    level,
    language,
    setLevel: (value: "intro" | "academic") => {
      setLevelState(value);
      persist(value, language);
    },
    setLanguage: (value: "zh" | "en") => {
      setLanguageState(value);
      persist(level, value);
    },
  };
}

function jobStatusLabel(job: Job): string {
  if (job.status === "queued") return "排队中";
  if (job.status === "running") return STAGE_LABELS[job.stage ?? ""] ?? "处理中";
  if (job.status === "succeeded") return "已完成";
  if (job.status === "failed") return "任务失败";
  if (job.status === "cancelled") return "已取消";
  return "已结束";
}
