import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";

const FIXTURES_DIR = path.resolve(process.cwd(), "../backend/tests/fixtures");

interface StubController {
  baseUrl: string;
  setDelayMs: (ms: number) => void;
  setFailTermOnce: (v: boolean) => void;
  close: () => Promise<void>;
}

async function startLocalStubServer(): Promise<StubController> {
  let delayMs = 0;
  let failTermOnce = false;

  const server = http.createServer((req, res) => {
    let bodyStr = "";
    req.on("data", (chunk) => {
      bodyStr += chunk.toString("utf-8");
    });
    req.on("end", () => {
      const parsed = JSON.parse(bodyStr || "{}") as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userMsg = parsed.messages?.find((m) => m.role === "user")?.content ?? "";

      const send = () => {
        let reply: string;
        if (userMsg.includes("h(x) =")) {
          reply = "公式译文：h(x) = ((u + v) ^ 2 - (w + z) ^ 2) >= ((a + b) - (c + d)) ~= |x - y| + |p - q| = 0";
        } else if (failTermOnce && userMsg.toLowerCase().includes("self-attention")) {
          failTermOnce = false;
          reply = "该编码器层使用多头内部注意机制与残差前馈网络处理上下文特征。";
        } else if (userMsg.toLowerCase().includes("self-attention")) {
          reply = "该编码器层采用多头自注意力机制并结合前馈网络提取局部与全局语义关联。";
        } else if (userMsg.includes("Figure 1:")) {
          reply = "图 1：BridgeNet 双流编码器与解码器及残差归一化流程概览。";
        } else if (userMsg.includes("twelve identical layers")) {
          reply = "编码器按顺序堆叠了十二个相同结构层以细化上下文词元表示。";
        } else if (userMsg.includes("2.1 Encoder")) {
          reply = "2.1 编码器";
        } else if (userMsg.includes("2 Method")) {
          reply = "2 方法";
        } else if (userMsg.includes("2.2 Decoder")) {
          reply = "2.2 解码器";
        } else {
          reply = `中文译文：${userMsg.slice(0, 48)}`;
        }

        const out = JSON.stringify({
          id: "chatcmpl_e2e_stub",
          choices: [{ index: 0, message: { role: "assistant", content: reply } }],
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(out);
      };

      if (delayMs > 0) {
        setTimeout(send, delayMs);
      } else {
        send();
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    setDelayMs: (ms: number) => {
      delayMs = ms;
    },
    setFailTermOnce: (v: boolean) => {
      failTermOnce = v;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function importFixture(
  request: import("@playwright/test").APIRequestContext,
  filename: string
): Promise<string> {
  const buf = fs.readFileSync(path.join(FIXTURES_DIR, filename));
  const res = await request.post("/api/papers/import", {
    multipart: {
      file: { name: filename, mimeType: "application/pdf", buffer: buf },
    },
  });
  const { job_id } = (await res.json()) as { job_id: string };
  for (let i = 0; i < 120; i++) {
    const j = await (await request.get(`/api/jobs/${job_id}`)).json();
    if (j.status === "succeeded") return j.result.paper_id as string;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Import timeout for ${filename}`);
}

test("T-P1-03, T-P1-04, T-P1-07, T-P1-08, T-P1-10 (S3): chapter & full-paper translation, bilingual sync, glossary consistency & S3 baseline", async ({
  page,
  request,
}) => {
  const stub = await startLocalStubServer();
  try {
    await request.post("/api/_test/reset-db");
    await request.post("/api/_test/set-clock", { data: { now: "2026-11-24T10:00:00Z" } });
    await request.post("/api/_test/set-provider", {
      data: {
        provider: "openai_compat",
        api_format: "chat_completions",
        openai_base_url: stub.baseUrl,
        openai_api_key: "e2e-local-stub-key",
        openai_model: "stub-model-v1",
        confirm_chars: 500,
        llm_password: "e2e-m6-password",
      },
    });
    await request.post("/api/settings/consent", {
      data: { provider: "openai_compat", mode: "always" },
    });

    const paperId = await importFixture(request, "paper_outline.pdf");

    await page.clock.setFixedTime("2026-11-24T10:00:00Z");
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "light");
      return document.fonts.ready;
    });

    // Jump to 2 Method (p4-p8, includes 2.1 Encoder p5-p6 with formula & self-attention)
    const curData = await (await request.get("/api/papers/current")).json();
    const methodChapter = curData.chapters.find((c: { title: string }) =>
      c.title.includes("2 Method")
    );
    await page.getByRole("tabpanel", { name: "目录面板" }).getByRole("button", { name: /2 Method/ }).click();
    await expect(page.getByTestId("pb-page-input")).toHaveValue("4");

    // Open independent side-by-side Translated Chinese PDF pane next to original PDF
    await page.getByTestId("pb-toggle-translated-pdf-btn").click();
    await expect(page.getByTestId("pb-translated-pdf-pane")).toBeVisible();
    await expect(page.getByTestId("pb-translated-pdf-page-4")).toBeVisible({ timeout: 10000 });

    // Verify original PDF page 4 and translated PDF page 4 are pixel-aligned vertically!
    await page.waitForTimeout(150);
    const origBox = await page.getByTestId("pb-pdf-page-4").boundingBox();
    const trBox = await page.getByTestId("pb-translated-pdf-page-4").boundingBox();
    expect(origBox).toBeTruthy();
    expect(trBox).toBeTruthy();
    expect(Math.abs((origBox?.y ?? 0) - (trBox?.y ?? 0))).toBeLessThanOrEqual(2);

    // Open dropdown menu: add glossary term `self-attention -> 自注意力`
    await page.getByTestId("pb-translated-pdf-menu-btn").click();
    await expect(page.getByTestId("pb-translated-pdf-menu")).toBeVisible();
    await page.getByTestId("pb-toggle-glossary-btn").click();
    await page.getByTestId("pb-glossary-en-input").fill("self-attention");
    await page.getByTestId("pb-glossary-zh-input").fill("自注意力");
    await page.getByTestId("pb-glossary-save-btn").click();
    await expect(page.getByTestId("pb-glossary-panel")).toContainText("self-attention");
    await expect(page.getByTestId("pb-glossary-panel")).toContainText("自注意力");
    await page.getByTestId("pb-toggle-glossary-btn").click();

    // Select AI translation engine and 2 Method chapter & translate with 1 intentional terminology mismatch!
    await page.getByTestId("pb-tr-engine-select").selectOption("ai");
    await page.getByTestId("pb-tr-chapter-select").selectOption(methodChapter.id);
    stub.setFailTermOnce(true);
    await page.getByTestId("pb-translate-chapter-btn").click();

    // Unlock AI model via real UI dialog
    const unlockDlg = page.getByTestId("pb-unlock-dialog");
    await expect(unlockDlg).toBeVisible();
    await page.getByTestId("pb-unlock-password-input").fill("wrong-m6-password");
    await page.getByTestId("pb-unlock-submit-btn").click();
    await expect(page.getByTestId("pb-unlock-error")).toBeVisible();
    await page.getByTestId("pb-unlock-password-input").fill("e2e-m6-password");
    await page.getByTestId("pb-unlock-submit-btn").click();
    await expect(unlockDlg).toHaveCount(0);

    await expect(page.getByTestId("pb-batch-translate-job")).toHaveAttribute(
      "data-job-status",
      "succeeded",
      { timeout: 15000 }
    );

    // Verify translated items, formula flag, and term mismatch via API + jump to p.5
    const items = (await (
      await request.get(
        `/api/papers/${paperId}/translations?chapter_id=${methodChapter.id}&engine=ai`
      )
    ).json()).items as Array<{
      paragraph_id: string;
      page: number;
      has_formula: boolean;
      translation: { term_issues: unknown[] } | null;
    }>;
    const mismatchItem = items.find((i) => i.translation && i.translation.term_issues.length > 0)!;
    const formulaItem = items.find((i) => i.has_formula)!;
    expect(mismatchItem).toBeTruthy();
    expect(formulaItem).toBeTruthy();

    // Jump to 2.1 Encoder (p.5) — original PDF & translated PDF scroll in sync & stay aligned!
    await page.getByRole("tabpanel", { name: "目录面板" }).getByRole("button", { name: /2\.1 Encoder/ }).click();
    await expect(page.getByTestId("pb-page-input")).toHaveValue("5");
    await expect(page.getByTestId("pb-translated-pdf-page-5")).toBeVisible();
    await page.waitForTimeout(250);

    const origBox5 = await page.getByTestId("pb-pdf-page-5").boundingBox();
    const trBox5 = await page.getByTestId("pb-translated-pdf-page-5").boundingBox();
    expect(origBox5).toBeTruthy();
    expect(trBox5).toBeTruthy();
    expect(Math.abs((origBox5?.y ?? 0) - (trBox5?.y ?? 0))).toBeLessThanOrEqual(2);

    // T-P1-10: S3 Aligned Side-by-Side Original + Translated Chinese PDF Screenshot Baseline!
    await expect(page).toHaveScreenshot("s3-bilingual-compare.png", {
      maxDiffPixelRatio: 0.01,
    });

    // Click the mismatched paragraph directly on the Translated PDF -> shows term warning & "按术语表重译该段"
    const mismatchHit = page.getByTestId(`pb-translated-para-hit-${mismatchItem.paragraph_id}`).first();
    await expect(mismatchHit).toHaveAttribute("data-term-warning", "true");
    await mismatchHit.click();
    await expect(page.getByTestId("pb-edit-translation-dialog")).toBeVisible();
    await expect(page.getByTestId(`pb-term-warning-${mismatchItem.paragraph_id}`)).toContainText(
      "术语未统一：self-attention → 自注意力"
    );

    // Click "按术语表重译该段" -> warning disappears!
    await page.getByTestId(`pb-retranslate-para-${mismatchItem.paragraph_id}`).click();
    await expect(page.getByTestId("pb-batch-translate-job")).toHaveAttribute(
      "data-job-status",
      "succeeded",
      { timeout: 10000 }
    );
    await expect(page.getByTestId(`pb-term-warning-${mismatchItem.paragraph_id}`)).toHaveCount(0);

    // Manually edit Chinese translation right inside the dialog & save to update PDF!
    await page
      .getByTestId("pb-pdf-edit-translation-input")
      .fill("手动编辑后的中文译文：多头自注意力机制处理上下文。");
    await page.getByTestId("pb-pdf-save-translation-btn").click();
    await expect(page.getByTestId("pb-edit-translation-dialog")).toHaveCount(0);

    // Verify generated translated PDF endpoint returns a valid PDF after edit
    const pdfResp = await request.get(`/api/papers/${paperId}/translated-pdf?engine=ai`);
    expect(pdfResp.status()).toBe(200);
    expect(pdfResp.headers()["content-type"]).toContain("application/pdf");
    const pdfBytes = await pdfResp.body();
    expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Open dropdown menu: verify download link & full-paper 2-step confirmation + cancel flow
    stub.setDelayMs(150);
    await page.getByTestId("pb-translated-pdf-menu-btn").click();
    await expect(page.getByTestId("pb-download-translated-pdf")).toBeVisible();
    await page.getByTestId("pb-translate-paper-btn").click();
    const step1 = page.getByTestId("pb-translate-confirm-dialog");
    await expect(step1).toBeVisible();
    await expect(step1).toContainText("段");
    await expect(step1).toContainText("字符");
    await page.getByTestId("pb-dialog-action-start-paper-translate").click();

    const step2 = page.getByTestId("pb-translate-extra-confirm-dialog");
    await expect(step2).toBeVisible();
    await expect(step2).toContainText("500");
    await page.getByTestId("pb-dialog-action-confirm-extra-cloud-translate").click();

    await expect(page.getByTestId("pb-cancel-translate-job-btn")).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(220);
    await page.getByTestId("pb-cancel-translate-job-btn").click();
    await expect(page.getByTestId("pb-batch-translate-job")).toHaveAttribute(
      "data-job-status",
      "cancelled",
      { timeout: 5000 }
    );
    await expect(page.getByTestId("pb-batch-translate-job")).toContainText("已保留");
  } finally {
    await stub.close();
  }
});
