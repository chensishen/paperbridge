import {
  AlertTriangle,
  BookMarked,
  ChevronRight,
  Download,
  FileSearch,
  ListTree,
  LocateFixed,
  Lock,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { currentChapter, useAppStore } from "../store/useAppStore";
import type { Chapter, Note, SearchHit } from "../types";
import { Dialog } from "./Dialog";
import { NotePreview } from "./NotePreview";

const SOURCE_LABELS = {
  outline: "PDF 目录",
  heuristic: "按标题识别",
  pagerange: "按页范围划分",
};

const SOURCE_HELP = {
  outline: "",
  heuristic: "未找到 PDF 目录，已按章节标题生成，章节边界可能不准确",
  pagerange: "未找到 PDF 目录或章节标题，已按页范围生成章节",
};

export function Sidebar() {
  const paper = useAppStore((state) => state.paper);
  const chapters = useAppStore((state) => state.chapters);
  const flatChapters = useAppStore((state) => state.flatChapters);
  const reading = useAppStore((state) => state.reading);
  const notes = useAppStore((state) => state.notes);
  const selectedNoteId = useAppStore((state) => state.selectedNoteId);
  const searchResults = useAppStore((state) => state.searchResults);
  const searchState = useAppStore((state) => state.searchState);
  const searchError = useAppStore((state) => state.searchError);
  const sidebarTab = useAppStore((state) => state.sidebarTab);
  const setSidebarTab = useAppStore((state) => state.setSidebarTab);
  const setSelection = useAppStore((state) => state.setSelection);
  const jumpTo = useAppStore((state) => state.jumpTo);
  const search = useAppStore((state) => state.search);
  const selectNote = useAppStore((state) => state.selectNote);
  const updateNote = useAppStore((state) => state.updateNote);
  const deleteNote = useAppStore((state) => state.deleteNote);
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<null | (() => void)>(null);
  const [deleting, setDeleting] = useState<Note | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const current = currentChapter(flatChapters, reading.page);
  const source = chapters[0]?.source ?? "outline";
  const dirtyId = notes.find(
    (note) => (drafts[note.id] ?? note.annotation) !== note.annotation,
  )?.id;

  useEffect(() => {
    for (const [noteId, value] of Object.entries(drafts)) {
      const note = notes.find((item) => item.id === noteId);
      if (!note || value === note.annotation) continue;
      const timeout = window.setTimeout(() => {
        localStorage.setItem(`pb:draft:note:${noteId}`, value);
      }, 300);
      return () => window.clearTimeout(timeout);
    }
  }, [drafts, notes]);

  const dirtyDraft = dirtyId ? drafts[dirtyId] ?? "" : "";
  const request = (action: () => void) => {
    if (dirtyId) {
      setPending(() => action);
    } else {
      action();
    }
  };

  const tabs = [
    { id: "toc" as const, label: "目录", icon: ListTree },
    { id: "search" as const, label: "搜索结果", icon: FileSearch },
    { id: "notes" as const, label: "笔记", icon: BookMarked },
  ];

  return (
    <aside className="sidebar" aria-label="论文导航与笔记">
      <div className="panel-tabs" role="tablist" aria-label="左侧栏">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={sidebarTab === tab.id}
            className={sidebarTab === tab.id ? "active" : ""}
            onClick={() => request(() => setSidebarTab(tab.id))}
          >
            <tab.icon size={16} aria-hidden="true" />
            {tab.label}
            {tab.id === "notes" && notes.length ? <span className="count">{notes.length}</span> : null}
          </button>
        ))}
      </div>

      {sidebarTab === "toc" ? (
        <div className="panel-scroll">
          <div className="panel-heading">
            <div>
              <span className="section-kicker">章节来源</span>
              <strong>{SOURCE_LABELS[source]}</strong>
            </div>
            <span className="status-chip quiet">{current ? `p.${current.page_start}` : `p.${reading.page}`}</span>
          </div>
          {SOURCE_HELP[source] ? <p className="source-help">{SOURCE_HELP[source]}</p> : null}
          <nav className="chapter-list" aria-label="论文目录">
            {renderTree(chapters, current?.id, (chapter) => {
              request(() =>
                jumpTo(chapter.page_start, {
                  trigger: document.activeElement as HTMLElement,
                }),
              );
            })}
          </nav>
        </div>
      ) : null}

      {sidebarTab === "search" ? (
        <div className="panel-scroll">
          <form
            className="sidebar-search"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              void search(query);
            }}
          >
            <Search size={16} aria-hidden="true" />
            <label className="sr-only" htmlFor="sidebar-search">
              搜索论文原文
            </label>
            <input
              id="sidebar-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="输入英文词或短语"
            />
            <button className="button small primary" type="submit">
              搜索
            </button>
          </form>
          <div aria-live="polite" className="result-status">
            {searchState === "loading" ? "正在搜索…" : null}
            {searchState === "ready"
              ? searchResults.length
                ? `找到 ${searchResults.length} 个段落`
                : "没有找到相关内容"
              : null}
            {searchState === "error" ? (
              <span className="inline-error">
                {searchError}
                <button className="text-button" type="button" onClick={() => void search(query)}>
                  重试
                </button>
              </span>
            ) : null}
          </div>
          <div className="search-results">
            {searchResults.map((hit) => (
              <SearchResult
                key={hit.paragraph_id}
                hit={hit}
                onClick={() =>
                  request(() => {
                    setSelection(null);
                    jumpTo(hit.page, {
                      paragraphId: hit.paragraph_id,
                      quote: "",
                      trigger: document.activeElement as HTMLElement,
                    });
                  })
                }
              />
            ))}
          </div>
        </div>
      ) : null}

      {sidebarTab === "notes" ? (
        <div className="panel-scroll notes-panel">
          <div className="panel-heading">
            <div>
              <span className="section-kicker">阅读笔记</span>
              <strong>{notes.length ? `${notes.length} 条，按页码排序` : "尚未保存笔记"}</strong>
            </div>
            <button
              className="button small secondary"
              type="button"
              onClick={() => setPreviewOpen(true)}
              disabled={!paper}
            >
              <Download size={14} aria-hidden="true" />
              导出
            </button>
          </div>
          {!notes.length ? (
            <div className="panel-empty">
              <BookMarked size={28} aria-hidden="true" />
              <p>在原文中选择文本，或从回答卡保存一条带出处的笔记。</p>
            </div>
          ) : null}
          {notes.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              expanded={selectedNoteId === note.id}
              value={drafts[note.id] ?? note.annotation}
              restored={Boolean(localStorage.getItem(`pb:draft:note:${note.id}`))}
              onChange={(value) => setDrafts((current) => ({ ...current, [note.id]: value }))}
              onOpen={() =>
                request(() => {
                  selectNote(note.id);
                  if (note.anchor_valid) {
                    setSelection(null);
                    jumpTo(note.page, {
                      paragraphId: note.paragraph_id ?? undefined,
                      quote: note.quote,
                      trigger: document.activeElement as HTMLElement,
                    });
                  }
                })
              }
              onSave={async () => {
                await updateNote(note.id, drafts[note.id] ?? note.annotation);
                setDrafts((current) => {
                  const next = { ...current };
                  delete next[note.id];
                  return next;
                });
              }}
              onDelete={() => setDeleting(note)}
            />
          ))}
        </div>
      ) : null}

      {pending ? (
        <Dialog
          title="还有未保存的批注"
          onClose={() => setPending(null)}
          footer={
            <>
              <button className="button secondary" type="button" data-autofocus onClick={() => setPending(null)}>
                继续编辑
              </button>
              <button
                className="button quiet"
                type="button"
                onClick={() => {
                  if (dirtyId) {
                    localStorage.removeItem(`pb:draft:note:${dirtyId}`);
                    setDrafts((current) => {
                      const next = { ...current };
                      delete next[dirtyId];
                      return next;
                    });
                  }
                  const action = pending;
                  setPending(null);
                  action();
                }}
              >
                放弃修改
              </button>
              <button
                className="button primary"
                type="button"
                onClick={async () => {
                  if (dirtyId) await updateNote(dirtyId, dirtyDraft);
                  const action = pending;
                  setPending(null);
                  action();
                }}
              >
                保存并离开
              </button>
            </>
          }
        >
          <p>切换到其他内容前，请选择如何处理当前批注草稿。</p>
        </Dialog>
      ) : null}

      {deleting ? (
        <Dialog
          title="删除这条笔记？"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <button className="button secondary" type="button" data-autofocus onClick={() => setDeleting(null)}>
                取消
              </button>
              <button
                className="button danger"
                type="button"
                onClick={async () => {
                  await deleteNote(deleting.id);
                  setDeleting(null);
                }}
              >
                删除
              </button>
            </>
          }
        >
          <p>
            第 {deleting.page} 页 · {deleting.quote.slice(0, 40)}
          </p>
          <p>删除后无法恢复。</p>
          {drafts[deleting.id] !== undefined ? <p className="warning-text">未保存的批注草稿也会一并清除。</p> : null}
        </Dialog>
      ) : null}

      {previewOpen ? <NotePreview onClose={() => setPreviewOpen(false)} /> : null}

      {!paper ? <div className="sidebar-empty">导入论文后显示目录、搜索与笔记。</div> : null}
    </aside>
  );
}

function renderTree(
  chapters: Chapter[],
  activeId: string | undefined,
  onJump: (chapter: Chapter) => void,
) {
  return chapters.map((chapter) => (
    <div key={chapter.id}>
      <button
        type="button"
        className={`chapter-link level-${chapter.level} ${activeId === chapter.id ? "active" : ""}`}
        onClick={() => onJump(chapter)}
        style={{ paddingLeft: `${12 + (chapter.level - 1) * 15}px` }}
      >
        <ChevronRight size={13} aria-hidden="true" />
        <span>{chapter.title}</span>
        {chapter.source === "heuristic" ? <small className="source-tag">识别</small> : null}
        <small>p.{chapter.page_start}</small>
      </button>
      {chapter.children.length ? (
        <div>{renderTree(chapter.children, activeId, onJump)}</div>
      ) : null}
    </div>
  ));
}

function SearchResult({ hit, onClick }: { hit: SearchHit; onClick: () => void }) {
  const before = hit.snippet.slice(0, hit.highlight_start);
  const match = hit.snippet.slice(hit.highlight_start, hit.highlight_end);
  const after = hit.snippet.slice(hit.highlight_end);
  return (
    <button type="button" className="search-result" onClick={onClick}>
      <span className="result-page">p.{hit.page}</span>
      <span>
        {before}
        <mark>{match}</mark>
        {after}
      </span>
    </button>
  );
}

interface NoteCardProps {
  note: Note;
  expanded: boolean;
  value: string;
  restored: boolean;
  onChange: (value: string) => void;
  onOpen: () => void;
  onSave: () => Promise<void>;
  onDelete: () => void;
}

function NoteCard({
  note,
  expanded,
  value,
  restored,
  onChange,
  onOpen,
  onSave,
  onDelete,
}: NoteCardProps) {
  const dirty = value !== note.annotation;
  const usage = useMemo(() => {
    if (!note.assist_text) return null;
    return [
      note.assist_scope_label ? `使用范围：${note.assist_scope_label}` : null,
      note.assist_level ? `级别：${note.assist_level === "intro" ? "入门" : "学术"}` : null,
      note.assist_language ? `回答语言：${note.assist_language === "en" ? "English" : "简体中文"}` : null,
      note.assist_provider ? `提供方：${note.assist_demo ? "演示模式" : note.assist_provider}` : null,
    ].filter(Boolean);
  }, [note]);

  return (
    <article className={`note-card ${expanded ? "expanded" : ""}`}>
      <button type="button" className="note-summary" onClick={onOpen}>
        <span className="note-page">p.{note.page}</span>
        <span className="note-quote">{note.quote.slice(0, 90)}</span>
        {!note.anchor_valid ? (
          <span className="status-chip warning">
            <AlertTriangle size={13} aria-hidden="true" />
            锚点失效
          </span>
        ) : null}
        <LocateFixed size={15} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="note-body">
          <div className="readonly-field">
            <span className="field-label">
              <Lock size={13} aria-hidden="true" />
              原文引文，不可编辑
            </span>
            <blockquote>{note.quote}</blockquote>
          </div>
          {note.assist_text ? (
            <div className="readonly-field assist-field">
              <span className="field-label">
                AI 生成 · {note.assist_kind === "answer" ? "问答" : note.assist_kind === "explain" ? "解释" : "翻译"}
              </span>
              {usage?.length ? <p className="usage-line">{usage.join(" ｜ ")}</p> : null}
              <p>{note.assist_text}</p>
            </div>
          ) : null}
          <label className="field-label" htmlFor={`note-${note.id}`}>
            我的批注
          </label>
          <textarea
            id={`note-${note.id}`}
            value={value}
            maxLength={5000}
            onChange={(event) => onChange(event.target.value)}
            rows={4}
            placeholder="记录判断、疑问或与前后文的联系"
          />
          {restored && dirty ? <p className="draft-note">已恢复上次未保存的批注</p> : null}
          <div className="note-actions">
            <button type="button" className="button small danger-quiet" onClick={onDelete}>
              <Trash2 size={14} aria-hidden="true" />
              删除
            </button>
            <button
              type="button"
              className="button small primary"
              disabled={!dirty}
              onClick={() => void onSave()}
            >
              保存批注
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}
