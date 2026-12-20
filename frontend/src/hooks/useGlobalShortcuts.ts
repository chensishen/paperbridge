import React, { useEffect } from "react";
import { ReaderHandle } from "../components/Reader";
import { LeftTab, useAppStore } from "../store/appStore";

interface UseGlobalShortcutsParams {
  enabled?: boolean;
  readerRef: React.RefObject<ReaderHandle>;
  pageInputRef: React.RefObject<HTMLInputElement>;
  searchInputRef: React.RefObject<HTMLInputElement>;
  askInputRef: React.RefObject<HTMLTextAreaElement>;
  runWithDraftGuard: (action: () => void) => void;
  onReturnToOriginalPosition: () => void;
}

export function useGlobalShortcuts({
  enabled = true,
  readerRef,
  pageInputRef,
  searchInputRef,
  askInputRef,
  runWithDraftGuard,
  onReturnToOriginalPosition,
}: UseGlobalShortcutsParams): void {
  const {
    singleKeyEnabled,
    toggleLeftCollapsed,
    toggleRightCollapsed,
    setLeftTab,
    setRightCollapsed,
  } = useAppStore();

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      const inEditable = Boolean(
        tgt && (["INPUT", "TEXTAREA", "SELECT"].includes(tgt.tagName) || tgt.isContentEditable)
      );

      if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        singleKeyEnabled &&
        !inEditable
      ) {
        if (searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "g" || e.key === "G")) {
        if (pageInputRef.current) {
          e.preventDefault();
          pageInputRef.current.focus();
          pageInputRef.current.select();
        }
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.code === "BracketLeft" || e.key === "[") {
          e.preventDefault();
          toggleLeftCollapsed();
          return;
        }
        if (e.code === "BracketRight" || e.key === "]") {
          e.preventDefault();
          toggleRightCollapsed();
          return;
        }
        if (e.code === "Digit1" || e.key === "1") {
          e.preventDefault();
          runWithDraftGuard(() => setLeftTab("toc" as LeftTab));
          return;
        }
        if (e.code === "Digit2" || e.key === "2") {
          e.preventDefault();
          runWithDraftGuard(() => setLeftTab("search" as LeftTab));
          return;
        }
        if (e.code === "Digit3" || e.key === "3") {
          e.preventDefault();
          setLeftTab("notes" as LeftTab);
          return;
        }
        if (e.code === "KeyQ" || e.key === "q" || e.key === "Q") {
          e.preventDefault();
          setRightCollapsed(false);
          window.setTimeout(() => askInputRef.current?.focus(), 20);
          return;
        }
        if (e.code === "Equal" || e.key === "=" || e.key === "+") {
          e.preventDefault();
          if (readerRef.current) {
            const cur = readerRef.current.getEffectiveScale();
            readerRef.current.applyZoom(Math.min(3.0, Number((cur + 0.25).toFixed(2))));
          }
          return;
        }
        if (e.code === "Minus" || e.key === "-") {
          e.preventDefault();
          if (readerRef.current) {
            const cur = readerRef.current.getEffectiveScale();
            readerRef.current.applyZoom(Math.max(0.5, Number((cur - 0.25).toFixed(2))));
          }
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          onReturnToOriginalPosition();
          return;
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    enabled,
    singleKeyEnabled,
    toggleLeftCollapsed,
    toggleRightCollapsed,
    setLeftTab,
    setRightCollapsed,
    runWithDraftGuard,
    onReturnToOriginalPosition,
    readerRef,
    pageInputRef,
    searchInputRef,
    askInputRef,
  ]);
}
