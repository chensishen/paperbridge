import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";

describe("PaperBridge M0 Smoke", () => {
  it("renders initial PDF import area", async () => {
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
    vi.restoreAllMocks();
  });
});
