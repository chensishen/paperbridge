import React, { useCallback, useEffect, useRef, useState } from "react";
import { deleteNoteApi, NoteItem, patchNoteApi } from "../api/client";
import { ConfirmDialog } from "./ConfirmDialog";
import { NoteCard } from "./NoteCard";

export const NOTE_DRAFT_PREFIX = "pb:draft:note:";

export function readNoteDraft(noteId: string): string | null {
  try {
    return localStorage.getItem(`${NOTE_DRAFT_PREFIX}${noteId}`);
  } catch {
    return null;
  }
}

export function writeNoteDraft(noteId: string, text: string): void {
  try {
    localStorage.setItem(`${NOTE_DRAFT_PREFIX}${noteId}`, text);
  } catch {
    // ignore storage quota errors
  }
}

export function clearNoteDraft(noteId: string): void {
  try {
    localStorage.removeItem(`${NOTE_DRAFT_PREFIX}${noteId}`);
  } catch {
    // ignore
  }
}

export interface NotesController {
  hasUnsavedDraft: () => boolean;
  saveActiveDraft: () => Promise<boolean>;
  discardActiveDraft: () => void;
  expandAndFocusNote: (noteId: string) => void;
}

interface NotesPanelProps {
  notes: NoteItem[];
  onNotesChanged: (notes: NoteItem[]) => void;
  onLocateNote: (note: NoteItem, triggerEl: HTMLElement) => void;
  onOpenExportPreview: () => void;
  onAnnounce: (msg: string) => void;
  onGuardAction: (action: () => void) => void;
  controllerRef: React.MutableRefObject<NotesController | null>;
}

export function NotesPanel({
  notes,
  onNotesChanged,
  onLocateNote,
  onOpenExportPreview,
  onAnnounce,
  onGuardAction,
  controllerRef,
}: NotesPanelProps): React.ReactElement {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [autoFocusId, setAutoFocusId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [restoredIds, setRestoredIds] = useState<Set<string>>(new Set());
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saveErrors, setSaveErrors] = useState<Record<string, string | null>>({});
  const [deleteTarget, setDeleteTarget] = useState<NoteItem | null>(null);

  const debounceTimersRef = useRef<Record<string, number>>({});

  // Restore localStorage drafts on notes load (§9.8, T-64)
  useEffect(() => {
    const nextDrafts: Record<string, string> = {};
    const nextRestored = new Set<string>();
    let firstRestoredId: string | null = null;
    for (const n of notes) {
      const saved = readNoteDraft(n.id);
      if (saved !== null && saved !== n.annotation) {
        nextDrafts[n.id] = saved;
        nextRestored.add(n.id);
        if (!firstRestoredId) firstRestoredId = n.id;
      }
    }
    if (Object.keys(nextDrafts).length > 0) {
      setDrafts((prev) => ({ ...nextDrafts, ...prev }));
      setRestoredIds((prev) => new Set([...prev, ...nextRestored]));
      if (firstRestoredId && !expandedId) {
        setExpandedId(firstRestoredId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes]);

  const getDraftFor = useCallback(
    (note: NoteItem) => (drafts[note.id] !== undefined ? drafts[note.id] : note.annotation),
    [drafts]
  );

  const isNoteDirty = useCallback(
    (note: NoteItem) => drafts[note.id] !== undefined && drafts[note.id] !== note.annotation,
    [drafts]
  );

  const activeDirtyNote = notes.find((n) => isNoteDirty(n)) ?? null;

  // Register beforeunload guard when any note has unsaved changes (§9.8, T-64)
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (activeDirtyNote) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [activeDirtyNote]);

  const handleDraftChange = useCallback((noteId: string, val: string) => {
    setDrafts((prev) => ({ ...prev, [noteId]: val }));
    setSaveErrors((prev) => ({ ...prev, [noteId]: null }));
    if (debounceTimersRef.current[noteId]) {
      window.clearTimeout(debounceTimersRef.current[noteId]);
    }
    // Write to localStorage debounced 300ms (§9.8)
    debounceTimersRef.current[noteId] = window.setTimeout(() => {
      writeNoteDraft(noteId, val);
    }, 300);
  }, []);

  const handleSaveNote = useCallback(
    async (note: NoteItem): Promise<boolean> => {
      const val = getDraftFor(note);
      setSavingId(note.id);
      setSaveErrors((prev) => ({ ...prev, [note.id]: null }));
      try {
        const updated = await patchNoteApi(note.id, val);
        if (debounceTimersRef.current[note.id]) {
          window.clearTimeout(debounceTimersRef.current[note.id]);
        }
        clearNoteDraft(note.id);
        setDrafts((prev) => {
          const copy = { ...prev };
          delete copy[note.id];
          return copy;
        });
        setRestoredIds((prev) => {
          const copy = new Set(prev);
          copy.delete(note.id);
          return copy;
        });
        onNotesChanged(notes.map((x) => (x.id === note.id ? updated : x)));
        onAnnounce("批注已保存");
        return true;
      } catch {
        // Keep draft in localStorage on failure (§9.6 I-4, §9.8)
        writeNoteDraft(note.id, val);
        setSaveErrors((prev) => ({
          ...prev,
          [note.id]: "保存失败，草稿已保留在本地，请重试。",
        }));
        return false;
      } finally {
        setSavingId(null);
      }
    },
    [getDraftFor, notes, onNotesChanged, onAnnounce]
  );

  const discardActiveDraft = useCallback(() => {
    for (const n of notes) {
      if (isNoteDirty(n)) {
        if (debounceTimersRef.current[n.id]) {
          window.clearTimeout(debounceTimersRef.current[n.id]);
        }
        clearNoteDraft(n.id);
      }
    }
    setDrafts({});
    setRestoredIds(new Set());
    setSaveErrors({});
  }, [notes, isNoteDirty]);

  // Expose controller to App for global navigation guard (tab switch, TOC jump, import, delete paper)
  controllerRef.current = {
    hasUnsavedDraft: () => Boolean(activeDirtyNote),
    saveActiveDraft: async () => {
      if (!activeDirtyNote) return true;
      return handleSaveNote(activeDirtyNote);
    },
    discardActiveDraft,
    expandAndFocusNote: (noteId: string) => {
      setExpandedId(noteId);
      setAutoFocusId(noteId);
    },
  };

  const handleConfirmDeleteNote = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const idx = notes.findIndex((n) => n.id === target.id);
    setDeleteTarget(null);
    try {
      await deleteNoteApi(target.id);
      if (debounceTimersRef.current[target.id]) {
        window.clearTimeout(debounceTimersRef.current[target.id]);
      }
      clearNoteDraft(target.id);
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[target.id];
        return copy;
      });
      const remaining = notes.filter((n) => n.id !== target.id);
      onNotesChanged(remaining);
      if (expandedId === target.id) setExpandedId(null);
      onAnnounce("已删除 1 条笔记");

      // Focus moves to adjacent note or back to "笔记" tab (§9.8, T-65)
      window.setTimeout(() => {
        if (remaining.length > 0) {
          const nextNote = remaining[Math.min(idx, remaining.length - 1)];
          const btn = document.querySelector<HTMLButtonElement>(
            `[data-testid="pb-note-toggle-${nextNote.id}"]`
          );
          btn?.focus();
        } else {
          const notesTab = document.querySelector<HTMLButtonElement>('button[role="tab"]:nth-child(3)');
          notesTab?.focus();
        }
      }, 30);
    } catch {
      onAnnounce("删除笔记失败，请重试");
    }
  };

  return (
    <div data-testid="pb-notes-panel" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <div>
          <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>阅读笔记（{notes.length}）</span>
          {notes.length > 0 && (
            <div style={{ fontSize: "0.72rem", color: "var(--pb-text-muted)", marginTop: "2px" }}>
              单击定位原文 · 双击编辑批注
            </div>
          )}
        </div>
        <button
          type="button"
          data-testid="pb-open-export-preview-btn"
          onClick={onOpenExportPreview}
          style={{
            minHeight: "30px",
            padding: "4px 12px",
            borderRadius: "999px",
            border: "none",
            background: "var(--pb-surface-subtle)",
            color: "var(--pb-accent)",
            fontWeight: 600,
            cursor: "pointer",
            fontSize: "0.78rem",
          }}
        >
          导出 Markdown
        </button>
      </div>

      {notes.length === 0 ? (
        <p data-testid="pb-notes-empty" style={{ color: "var(--pb-text-muted)", fontSize: "0.84rem", margin: "4px 0" }}>
          暂无笔记。选中论文原文后可点击下拉工具条中的“标记”创建高亮与笔记。
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {notes.map((n) => {
            const expanded = expandedId === n.id;
            const draftText = getDraftFor(n);
            const dirty = isNoteDirty(n);
            return (
              <NoteCard
                key={n.id}
                note={n}
                expanded={expanded}
                draftText={draftText}
                isDirty={dirty}
                restoredDraftHint={restoredIds.has(n.id)}
                saving={savingId === n.id}
                saveError={saveErrors[n.id] ?? null}
                autoFocusTextarea={autoFocusId === n.id}
                onToggleExpand={() => {
                  if (expanded) {
                    onGuardAction(() => {
                      setExpandedId(null);
                      setAutoFocusId(null);
                    });
                  } else {
                    onGuardAction(() => {
                      setExpandedId(n.id);
                      setAutoFocusId(null);
                    });
                  }
                }}
                onLocate={(triggerEl) => {
                  onGuardAction(() => onLocateNote(n, triggerEl));
                }}
                onDraftChange={(val) => handleDraftChange(n.id, val)}
                onSaveAnnotation={() => void handleSaveNote(n)}
                onRequestDelete={() => setDeleteTarget(n)}
              />
            );
          })}
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          testId="pb-delete-note-dialog"
          title="确认删除笔记"
          description={
            <div>
              <p style={{ margin: "0 0 8px" }}>
                第 {deleteTarget.page} 页：“{deleteTarget.quote.slice(0, 40)}
                {deleteTarget.quote.length > 40 ? "…" : ""}”
              </p>
              <p style={{ margin: "0 0 6px", color: "var(--pb-danger)", fontWeight: 600 }}>
                删除后无法恢复。
              </p>
              {isNoteDirty(deleteTarget) && (
                <p style={{ margin: 0, color: "var(--pb-warn)" }}>
                  该笔记存在未保存的批注草稿，确认删除后草稿也将一并清除。
                </p>
              )}
            </div>
          }
          onCancel={() => setDeleteTarget(null)}
          actions={[
            {
              id: "cancel",
              label: "取消",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setDeleteTarget(null),
            },
            {
              id: "delete",
              label: "删除",
              variant: "danger",
              onClick: () => void handleConfirmDeleteNote(),
            },
          ]}
        />
      )}
    </div>
  );
}
