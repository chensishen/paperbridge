import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

describe("PaperBridge M0 Smoke", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders initial PDF import area with responsive container, brand logo, and vector upload graphic", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ paper: null, papers: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("导入英文论文 PDF")).toBeInTheDocument();
    });
    expect(screen.getByText("选择 PDF 文件")).toBeInTheDocument();
    expect(screen.getByTestId("pb-home-container")).toHaveClass("pb-home-container");
    expect(screen.getByTestId("pb-brand-logo")).toHaveAttribute("src", "/paperbridge.svg");
    const card = screen.getByTestId("pb-import-inline-card");
    expect(card.textContent).not.toContain("📄");
    expect(card.querySelector(".pb-import-icon-badge svg")).toBeTruthy();
  });
});
