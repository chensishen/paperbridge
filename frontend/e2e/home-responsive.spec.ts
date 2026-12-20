import path from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, "../../backend/tests/fixtures");

async function measureHomeLayout(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const main = document.getElementById("pb-reader-scroll")!;
    const header = document.querySelector("header")!;
    const container = document.querySelector('[data-testid="pb-home-container"]')!;
    const card = document.querySelector('[data-testid="pb-import-inline-card"]')!;
    const featureCards = Array.from(document.querySelectorAll('[data-testid="pb-home-features"] > div'));
    const orderBox = document.querySelector(".pb-import-order-box")!;
    const orderBtns = Array.from(document.querySelectorAll<HTMLButtonElement>(".pb-import-order-btn"));
    const diagrams = Array.from(document.querySelectorAll<SVGElement>(".pb-import-order-diagram"));
    const title = document.querySelector(".pb-import-title")!;
    const desc = document.querySelector(".pb-import-desc")!;
    const primaryBtn = document.querySelector(".pb-import-primary-btn")!;

    const mainRect = main.getBoundingClientRect();
    const contRect = container.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const lastFeatureRect = featureCards[featureCards.length - 1].getBoundingClientRect();
    const orderRect = orderBox.getBoundingClientRect();

    const availH = main.clientHeight;
    const span = lastFeatureRect.bottom - cardRect.top;
    const topGap = cardRect.top - mainRect.top;
    const bottomGap = mainRect.bottom - lastFeatureRect.bottom;

    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      availH,
      contWidth: contRect.width,
      contWidthRatio: contRect.width / window.innerWidth,
      span,
      spanRatio: span / availH,
      topGap,
      topGapVhRatio: topGap / window.innerHeight,
      bottomGap,
      headerBottom: header.getBoundingClientRect().bottom,
      cardTop: cardRect.top,
      orderBoxRatio: orderRect.width / cardRect.width,
      orderBtnWidths: orderBtns.map((b) => b.getBoundingClientRect().width),
      diagramsVisible: diagrams.length === 3 && diagrams.every((d) => d.getBoundingClientRect().height > 0),
      titleFontPx: parseFloat(getComputedStyle(title).fontSize),
      descFontPx: parseFloat(getComputedStyle(desc).fontSize),
      primaryBtnHeight: primaryBtn.getBoundingClientRect().height,
      featureRects: featureCards.map((c) => {
        const r = c.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width };
      }),
      mainScrollable: main.scrollHeight > main.clientHeight + 1,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
}

test("Home responsive layout across viewports, zero mobile overflow, brand SVG & upload icon, and reader/modal isolation", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");

  // 1. Desktop 1920x1080: ~86-90vw capped, 82-91% vertical span, balanced top/bottom, diagrams visible, no scroll
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await expect(page.getByText("导入英文论文 PDF")).toBeVisible();

  // Favicon & SVG asset check
  const faviconHref = await page.locator('link[rel="icon"]').getAttribute("href");
  expect(faviconHref).toBe("/paperbridge.svg");
  const svgResp = await request.get("/paperbridge.svg");
  expect(svgResp.ok()).toBe(true);
  expect(svgResp.headers()["content-type"]).toContain("svg");
  const svgBody = await svgResp.text();
  expect(svgBody).toContain("<svg");

  // Brand logo in homepage TopBar
  const homeLogo = page.getByTestId("pb-brand-logo");
  await expect(homeLogo).toBeVisible();
  const logoLoaded = await homeLogo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
  expect(logoLoaded).toBe(true);

  // Import zone uses SVG upload graphic instead of emoji
  const inlineCard = page.getByTestId("pb-import-inline-card");
  await expect(inlineCard).not.toContainText("📄");
  await expect(inlineCard.locator(".pb-import-icon-badge svg")).toBeVisible();

  const m1920 = await measureHomeLayout(page);
  expect(m1920.contWidthRatio).toBeGreaterThanOrEqual(0.85);
  expect(m1920.contWidthRatio).toBeLessThanOrEqual(0.905);
  expect(m1920.spanRatio).toBeGreaterThanOrEqual(0.82);
  expect(m1920.spanRatio).toBeLessThanOrEqual(0.91);
  expect(m1920.topGapVhRatio).toBeGreaterThanOrEqual(0.038);
  expect(m1920.topGapVhRatio).toBeLessThanOrEqual(0.085);
  expect(Math.abs(m1920.topGap - m1920.bottomGap)).toBeLessThanOrEqual(8);
  expect(m1920.mainScrollable).toBe(false);
  expect(m1920.docOverflow).toBe(false);
  expect(m1920.orderBoxRatio).toBeGreaterThanOrEqual(0.7);
  expect(m1920.orderBoxRatio).toBeLessThanOrEqual(0.8);
  expect(m1920.diagramsVisible).toBe(true);
  expect(Math.abs(m1920.orderBtnWidths[0] - m1920.orderBtnWidths[1])).toBeLessThanOrEqual(2);
  expect(Math.abs(m1920.orderBtnWidths[1] - m1920.orderBtnWidths[2])).toBeLessThanOrEqual(2);
  expect(m1920.titleFontPx).toBeGreaterThanOrEqual(32);
  expect(m1920.titleFontPx).toBeLessThanOrEqual(39);
  expect(m1920.descFontPx).toBeGreaterThanOrEqual(17);
  expect(m1920.descFontPx).toBeLessThanOrEqual(19.5);
  expect(m1920.primaryBtnHeight).toBeGreaterThanOrEqual(48);
  expect(m1920.featureRects).toHaveLength(3);
  expect(Math.abs(m1920.featureRects[0].y - m1920.featureRects[1].y)).toBeLessThanOrEqual(2);
  expect(Math.abs(m1920.featureRects[1].y - m1920.featureRects[2].y)).toBeLessThanOrEqual(2);

  // 2. Same-page resize to 1280x1296 (user screenshot equivalent CSS viewport): 86-90vw, >=82% span, balanced, no scroll
  await page.setViewportSize({ width: 1280, height: 1296 });
  await page.waitForTimeout(80);
  const m1280x1296 = await measureHomeLayout(page);
  expect(m1280x1296.contWidthRatio).toBeGreaterThanOrEqual(0.86);
  expect(m1280x1296.contWidthRatio).toBeLessThanOrEqual(0.905);
  expect(m1280x1296.spanRatio).toBeGreaterThanOrEqual(0.82);
  expect(m1280x1296.spanRatio).toBeLessThanOrEqual(0.91);
  expect(m1280x1296.topGapVhRatio).toBeGreaterThanOrEqual(0.038);
  expect(m1280x1296.topGapVhRatio).toBeLessThanOrEqual(0.085);
  expect(Math.abs(m1280x1296.topGap - m1280x1296.bottomGap)).toBeLessThanOrEqual(8);
  expect(m1280x1296.mainScrollable).toBe(false);
  expect(m1280x1296.docOverflow).toBe(false);
  expect(m1280x1296.orderBoxRatio).toBeGreaterThanOrEqual(0.7);
  expect(m1280x1296.orderBoxRatio).toBeLessThanOrEqual(0.8);
  expect(m1280x1296.diagramsVisible).toBe(true);
  expect(m1280x1296.titleFontPx).toBeGreaterThanOrEqual(32);
  expect(m1280x1296.titleFontPx).toBeLessThanOrEqual(39);
  expect(m1280x1296.descFontPx).toBeGreaterThanOrEqual(17);
  expect(m1280x1296.descFontPx).toBeLessThanOrEqual(19.5);

  // 3. Same-page resize to 1700x1734: >=80% (82-91%) span, balanced, no scroll
  await page.setViewportSize({ width: 1700, height: 1734 });
  await page.waitForTimeout(80);
  const m1700 = await measureHomeLayout(page);
  expect(m1700.contWidthRatio).toBeGreaterThanOrEqual(0.86);
  expect(m1700.contWidthRatio).toBeLessThanOrEqual(0.905);
  expect(m1700.spanRatio).toBeGreaterThanOrEqual(0.8);
  expect(m1700.spanRatio).toBeLessThanOrEqual(0.91);
  expect(m1700.topGapVhRatio).toBeGreaterThanOrEqual(0.038);
  expect(m1700.topGapVhRatio).toBeLessThanOrEqual(0.085);
  expect(Math.abs(m1700.topGap - m1700.bottomGap)).toBeLessThanOrEqual(8);
  expect(m1700.mainScrollable).toBe(false);
  expect(m1700.docOverflow).toBe(false);
  expect(m1700.orderBoxRatio).toBeGreaterThanOrEqual(0.7);
  expect(m1700.orderBoxRatio).toBeLessThanOrEqual(0.8);
  expect(m1700.diagramsVisible).toBe(true);

  // 4. Same-page resize to 1440x900: 86-90vw, 82-91% span, balanced, no scroll
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(80);
  const m1440 = await measureHomeLayout(page);
  expect(m1440.contWidthRatio).toBeGreaterThanOrEqual(0.86);
  expect(m1440.contWidthRatio).toBeLessThanOrEqual(0.905);
  expect(m1440.spanRatio).toBeGreaterThanOrEqual(0.82);
  expect(m1440.spanRatio).toBeLessThanOrEqual(0.91);
  expect(m1440.topGapVhRatio).toBeGreaterThanOrEqual(0.038);
  expect(m1440.topGapVhRatio).toBeLessThanOrEqual(0.085);
  expect(Math.abs(m1440.topGap - m1440.bottomGap)).toBeLessThanOrEqual(8);
  expect(m1440.mainScrollable).toBe(false);
  expect(m1440.docOverflow).toBe(false);
  expect(m1440.orderBoxRatio).toBeGreaterThanOrEqual(0.7);
  expect(m1440.orderBoxRatio).toBeLessThanOrEqual(0.8);
  expect(m1440.diagramsVisible).toBe(true);
  expect(m1440.titleFontPx).toBeGreaterThanOrEqual(32);
  expect(m1440.titleFontPx).toBeLessThanOrEqual(39);
  expect(m1440.descFontPx).toBeGreaterThanOrEqual(17);
  expect(m1440.descFontPx).toBeLessThanOrEqual(19.5);

  // Light & Dark theme axe accessibility check on homepage
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    const axe = await new AxeBuilder({ page }).analyze();
    const severe = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(severe, `axe violations in ${theme} home: ${JSON.stringify(severe)}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  // 5. Same-page resize to 1280x720 (horizontal laptop): compact, fits without scroll
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(80);
  const mLaptop = await measureHomeLayout(page);
  expect(mLaptop.mainScrollable).toBe(false);
  expect(mLaptop.docOverflow).toBe(false);
  expect(mLaptop.diagramsVisible).toBe(false);

  // 6. Same-page resize to 768x1024 (tablet): 3 columns, no horizontal overflow, no unnecessary scroll
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForTimeout(80);
  const m768 = await measureHomeLayout(page);
  expect(m768.contWidthRatio).toBeGreaterThanOrEqual(0.85);
  expect(m768.contWidthRatio).toBeLessThanOrEqual(0.905);
  expect(m768.docOverflow).toBe(false);
  expect(m768.mainScrollable).toBe(false);
  expect(Math.abs(m768.featureRects[0].y - m768.featureRects[1].y)).toBeLessThanOrEqual(2);
  expect(Math.abs(m768.featureRects[1].y - m768.featureRects[2].y)).toBeLessThanOrEqual(2);

  // 7. Same-page resize to 390x844 (phone): single column, zero horizontal overflow, equal-width order buttons
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const m390 = await measureHomeLayout(page);
  expect(m390.docOverflow).toBe(false);
  expect(m390.diagramsVisible).toBe(false);
  expect(m390.featureRects[0].y).toBeLessThan(m390.featureRects[1].y);
  expect(m390.featureRects[1].y).toBeLessThan(m390.featureRects[2].y);
  expect(Math.abs(m390.orderBtnWidths[0] - m390.orderBtnWidths[1])).toBeLessThanOrEqual(2);
  expect(Math.abs(m390.orderBtnWidths[1] - m390.orderBtnWidths[2])).toBeLessThanOrEqual(2);

  // 8. Same-page resize to 320x568 (small mobile): single column, scrollable from top, zero internal overflow, no truncated order buttons
  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForTimeout(80);
  const metrics320 = await page.evaluate(() => {
    const header = document.querySelector("header")!;
    const main = document.getElementById("pb-reader-scroll")!;
    const container = document.querySelector('[data-testid="pb-home-container"]')!;
    const card = document.querySelector('[data-testid="pb-import-inline-card"]')!;
    const orderBox = document.querySelector(".pb-import-order-box")!;
    const orderGroup = document.querySelector(".pb-import-order-group")!;
    const orderBtns = Array.from(document.querySelectorAll<HTMLButtonElement>(".pb-import-order-btn"));
    const featureCards = Array.from(document.querySelectorAll('[data-testid="pb-home-features"] > div'));

    return {
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      mainInternalOverflow: main.scrollWidth > main.clientWidth + 1,
      contInternalOverflow: container.scrollWidth > container.clientWidth + 1,
      cardInternalOverflow: card.scrollWidth > card.clientWidth + 1,
      orderBoxOverflow: orderBox.scrollWidth > orderBox.clientWidth + 1,
      headerBottom: header.getBoundingClientRect().bottom,
      cardTop: card.getBoundingClientRect().top,
      mainScrollable: main.scrollHeight > main.clientHeight,
      orderGroupRect: orderGroup.getBoundingClientRect(),
      orderBtns: orderBtns.map((b) => {
        const r = b.getBoundingClientRect();
        return {
          text: b.textContent?.trim(),
          scrollW: b.scrollWidth,
          clientW: b.clientWidth,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
        };
      }),
      featureRects: featureCards.map((c) => {
        const r = c.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width };
      }),
    };
  });
  expect(metrics320.docOverflow).toBe(false);
  expect(metrics320.mainInternalOverflow).toBe(false);
  expect(metrics320.contInternalOverflow).toBe(false);
  expect(metrics320.cardInternalOverflow).toBe(false);
  expect(metrics320.orderBoxOverflow).toBe(false);
  expect(metrics320.cardTop).toBeGreaterThanOrEqual(metrics320.headerBottom - 1);
  expect(metrics320.mainScrollable).toBe(true);

  // Single column feature cards on mobile
  expect(metrics320.featureRects[0].y).toBeLessThan(metrics320.featureRects[1].y);
  expect(metrics320.featureRects[1].y).toBeLessThan(metrics320.featureRects[2].y);
  expect(Math.abs(metrics320.featureRects[0].x - metrics320.featureRects[1].x)).toBeLessThanOrEqual(1);
  expect(Math.abs(metrics320.featureRects[1].x - metrics320.featureRects[2].x)).toBeLessThanOrEqual(1);

  // Reading order buttons are clickable & not truncated
  expect(metrics320.orderBtns).toHaveLength(3);
  for (const btn of metrics320.orderBtns) {
    expect(btn.scrollW, `Button "${btn.text}" truncated`).toBeLessThanOrEqual(btn.clientW + 1);
    expect(btn.left).toBeGreaterThanOrEqual(metrics320.orderGroupRect.left - 1);
    expect(btn.right).toBeLessThanOrEqual(metrics320.orderGroupRect.right + 1);
    expect(btn.right).toBeLessThanOrEqual(320);
    expect(btn.height).toBeGreaterThanOrEqual(24);
  }

  // Test interactive reading-order toggle + scrolling to bottom on 320x568
  await page.getByTestId("pb-import-order-left_to_right").click();
  await expect(page.getByTestId("pb-import-order-left_to_right")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pb-import-order-auto")).toHaveAttribute("aria-pressed", "false");
  await page.getByTestId("pb-import-order-auto").click();

  await page.evaluate(() => {
    const main = document.getElementById("pb-reader-scroll")!;
    main.scrollTop = main.scrollHeight;
  });
  const scrollCheck320 = await page.evaluate(() => {
    const main = document.getElementById("pb-reader-scroll")!;
    const lastCard = document.querySelectorAll('[data-testid="pb-home-features"] > div')[2];
    const r = lastCard.getBoundingClientRect();
    return { scrollTop: main.scrollTop, lastCardBottom: r.bottom, viewportH: window.innerHeight };
  });
  expect(scrollCheck320.scrollTop).toBeGreaterThan(0);
  expect(scrollCheck320.lastCardBottom).toBeLessThanOrEqual(scrollCheck320.viewportH + 1);

  // 9. Same-page resize to short window 1280x500: starts cleanly below TopBar and scrolls vertically
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.evaluate(() => {
    document.getElementById("pb-reader-scroll")!.scrollTop = 0;
  });
  await page.waitForTimeout(80);
  const metricsShort = await page.evaluate(() => {
    const header = document.querySelector("header")!;
    const main = document.getElementById("pb-reader-scroll")!;
    const card = document.querySelector('[data-testid="pb-import-inline-card"]')!;
    return {
      headerBottom: header.getBoundingClientRect().bottom,
      cardTop: card.getBoundingClientRect().top,
      mainScrollable: main.scrollHeight > main.clientHeight,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  expect(metricsShort.cardTop).toBeGreaterThanOrEqual(metricsShort.headerBottom - 1);
  expect(metricsShort.mainScrollable).toBe(true);
  expect(metricsShort.docOverflow).toBe(false);

  // 10. Password page brand icon & mobile layout
  await page.goto("/#/password");
  const pwdLogo = page.getByTestId("pb-password-page").getByTestId("pb-brand-logo");
  await expect(pwdLogo).toBeVisible();
  expect(await pwdLogo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

  // 11. Return home, import a real fixture PDF -> reader TopBar unchanged & ImportDialog modal unaffected
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByTestId("pb-file-input").setInputFiles(path.join(fixturesDir, "paper_outline.pdf"));
  await expect(page.getByTestId("pb-current-paper-title")).toContainText("BridgeNet");

  // Reader TopBar should NOT add brand icon next to title (zero extra width, single line)
  await expect(page.getByTestId("pb-reader-shell").getByTestId("pb-brand-logo")).toHaveCount(0);
  const readerHeaderHeight1440 = await page.locator("header").evaluate((el) => el.getBoundingClientRect().height);
  expect(readerHeaderHeight1440).toBeLessThanOrEqual(60);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(80);
  const readerHeaderHeight1280 = await page.locator("header").evaluate((el) => el.getBoundingClientRect().height);
  expect(readerHeaderHeight1280).toBeLessThanOrEqual(60);

  // Open non-home ImportDialog modal -> retains 540px dialog width & closes cleanly without inline diagrams
  await page.getByTestId("pb-topbar-import-btn").click();
  const modalCard = page.getByTestId("pb-import-modal-card");
  await expect(modalCard).toBeVisible();
  await expect(modalCard.locator(".pb-import-icon-badge svg")).toBeVisible();
  await expect(modalCard.locator(".pb-import-order-diagram")).toHaveCount(0);
  const modalWidth = await modalCard.evaluate((el) => el.getBoundingClientRect().width);
  expect(modalWidth).toBeLessThanOrEqual(544);
  await modalCard.getByRole("button", { name: "关闭" }).click();
  await expect(modalCard).toHaveCount(0);
});
