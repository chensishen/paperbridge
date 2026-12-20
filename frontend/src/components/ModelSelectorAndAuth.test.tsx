import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaperSummary } from "../api/client";
import { lockLlmAccess } from "../api/llmAuth";
import { TopBar } from "./TopBar";

function renderTopBarForBugRepro(overrides?: {
  onRelockLlm?: () => void;
  onOpenUnlock?: () => void;
  llmUnlocked?: boolean;
  llmAccess?: "open" | "password" | "disabled";
  model?: string | null;
  currentPaper?: PaperSummary;
}) {
  const onRelockLlm = overrides?.onRelockLlm ?? vi.fn();
  const onOpenUnlock = overrides?.onOpenUnlock ?? vi.fn();

  render(
    <TopBar
      currentPaper={overrides?.currentPaper ?? null}
      papersList={[]}
      providerSettings={{
        name: "openai_compat",
        api_format: "chat_completions",
        is_cloud: true,
        model: overrides?.model === undefined ? "group/auto-dfmodel" : overrides.model,
        configured: true,
        consent: null,
        confirm_chars: 50000,
        llm_access: overrides?.llmAccess ?? "password",
        admin_enabled: true,
      }}
      llmAccess={overrides?.llmAccess ?? "password"}
      llmUnlocked={overrides?.llmUnlocked ?? true}
      authStatus={overrides?.llmUnlocked === false ? "locked" : "unlocked"}
      breakpoint="wide"
      leftCollapsed={false}
      rightCollapsed={false}
      showPapersMenu={false}
      showSettingsModal={false}
      showTranslatedPdf={false}
      showTranslateMenu={false}
      collapsedBadgeText={null}
      assistantUnseen="none"
      pageInput="1"
      pageInputRef={React.createRef<HTMLInputElement>()}
      searchInputRef={React.createRef<HTMLInputElement>()}
      readerRef={React.createRef()}
      onToggleLeftCollapsed={vi.fn()}
      onToggleRightCollapsed={vi.fn()}
      onSetRightCollapsed={vi.fn()}
      onSetShowPapersMenu={vi.fn()}
      onOpenPaper={vi.fn(async () => undefined)}
      onOpenImport={vi.fn()}
      onOpenSettings={vi.fn()}
      onOpenUnlock={onOpenUnlock}
      onRelockLlm={onRelockLlm}
      onPageInputChange={vi.fn()}
      onPageJumpSubmit={vi.fn()}
      onExecuteSearch={vi.fn()}
      onReturnToOriginalPosition={vi.fn()}
      onSetShowTranslatedPdf={vi.fn()}
      onSetShowTranslateMenu={vi.fn()}
    />
  );

  return { onRelockLlm, onOpenUnlock };
}

describe("TopBar model badge regression reproduction", () => {
  beforeEach(() => {
    lockLlmAccess(null);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      models: ["group/auto-dfmodel"],
      current: "group/auto-dfmodel",
    })));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    lockLlmAccess(null);
  });

  it("does not truncate group/auto-dfmodel to 96px and clicking badge does not relock", async () => {
    const onRelockLlm = vi.fn();
    renderTopBarForBugRepro({ onRelockLlm, model: "group/auto-dfmodel" });

    const badge = screen.getByTestId("pb-topbar-model-badge");
    expect(badge).toHaveTextContent("group/auto-dfmodel");

    // Check neither badge nor its interactive button restricts maxWidth to 96px or clips with ellipsis
    const badgeStyle = window.getComputedStyle(badge);
    const parentBtn = badge.closest("button");
    const parentStyle = parentBtn ? window.getComputedStyle(parentBtn) : badgeStyle;

    expect(badgeStyle.maxWidth).not.toBe("96px");
    expect(parentStyle.maxWidth).not.toBe("96px");
    expect(parentStyle.textOverflow).not.toBe("ellipsis");

    // Clicking the model badge must NOT lock LLM access
    fireEvent.click(badge);
    expect(onRelockLlm).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "选择当前标签页模型" })).toBeVisible();
    await screen.findByRole("option", { selected: true });
    fireEvent.click(screen.getByTestId("pb-topbar-lock-btn"));
    expect(onRelockLlm).toHaveBeenCalledTimes(1);
  });

  it("keeps the lock action inside the reader model menu", async () => {
    const { onRelockLlm } = renderTopBarForBugRepro({
      currentPaper: {
        id: "paper-1",
        title: "Reader fixture",
        file_sha256: "fixture",
        page_count: 2,
        size_bytes: 10,
        is_current: true,
        file_missing: false,
        created_at: "2026-12-19",
      },
    });

    expect(screen.queryByTestId("pb-topbar-lock-btn")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("pb-topbar-model-badge"));
    expect(onRelockLlm).not.toHaveBeenCalled();
    await screen.findByRole("option", { selected: true });
    fireEvent.click(screen.getByTestId("pb-topbar-lock-btn"));
    expect(onRelockLlm).toHaveBeenCalledTimes(1);
  });
});
