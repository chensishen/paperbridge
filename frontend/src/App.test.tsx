import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("PaperBridge M0 Smoke", () => {
  it("renders initial PDF import area", () => {
    render(<App />);
    expect(screen.getByText("导入英文论文 PDF")).toBeInTheDocument();
    expect(screen.getByText("选择 PDF 文件")).toBeInTheDocument();
  });
});
