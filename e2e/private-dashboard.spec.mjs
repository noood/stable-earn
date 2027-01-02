import { expect, test } from "@playwright/test";

const visualPreviewAt = "2026-10-06T10:00:00.000Z";
const publicNoticeText = "以下均为演示数据，登录可同步私人数据。";
const dailyIncomeDescription = "各档计息金额乘以对应日利率后加总。日利率为 APR（年化利率）÷ 365，或由 APY 按日复利折算。";

test.beforeEach(async ({ page }) => {
  // Wallet settings are independent of local DB contents in these exchange/dashboard scenarios.
  await page.route("**/private/api/wallet**", (route) => route.fulfill({ json: { address: null } }));
});

async function waitForVisualAssets(page) {
  await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
  await page.evaluate(() => Promise.all([
    document.fonts.ready,
    ...Array.from(document.images, (image) => image.decode().catch(() => undefined)),
  ]));
}

async function openFixedPrivatePreview(page, viewport, asset = "USDT") {
  await page.clock.setFixedTime(new Date(visualPreviewAt));
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  const query = new URLSearchParams({ previewAt: visualPreviewAt, asset });
  await page.goto(`/private?${query}`);
  // Dev compilation/bootstrap has a separate budget from short interaction assertions.
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false", { timeout: 10_000 });
  await expect(page.locator("tr.product-row").first()).toBeVisible();
  await waitForVisualAssets(page);
}

async function interceptLocalPortfolioSave(page, savedPayloads) {
  await page.route("**/private/api/holdings**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("preview") !== "1") {
      await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "E2E blocked non-preview write" }) });
      return;
    }
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }

    savedPayloads.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ saved: 0, manualUpdated: 0, productUpdated: 0, productDeleted: 0, updatedAt: "2026-10-03T00:00:00.000Z", preview: true }),
    });
  });
}

test("private dashboard reaches a settled table state and switches assets", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const response = await page.goto("/private");

  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("Stable Earn");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(table.locator("tbody tr.product-row, tbody td[colspan='5']").first()).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "有效利率" })).toBeVisible();
  const kraken = table.getByRole("row").filter({ has: page.getByText("Kraken", { exact: true }) });
  await expect(kraken.locator(".product-rate-headline")).toContainText("4.16%");
  const bitget = table.locator('[data-product-row-id="bg-usdt-simple"] .product-rate-headline').getByText("8.06%", { exact: true });
  await expect(bitget).toHaveAttribute("aria-description", "平台返回 8.39% APY，按日复利\n折算为 8.06% APR");
  const usdt = page.getByRole("button", { name: "USDT", exact: true });
  const usdc = page.getByRole("button", { name: "USDC", exact: true });
  const brand = page.getByRole("navigation").locator(".brand-lockup");
  const slider = page.locator(".asset-switch-slider");
  const pill = { pseudo: "before" };
  const filled = "rgb(238, 241, 239)";
  const clear = "rgba(0, 0, 0, 0)";
  await expect(usdt).toHaveAttribute("aria-current", "page");
  await expect(slider).toBeVisible();
  await expect(slider).toHaveCSS("background-color", filled);
  await expect(usdt).toHaveCSS("background-color", clear, pill);
  await expect(usdc).toHaveCSS("background-color", clear, pill);
  await usdc.hover();
  await expect(usdc).toHaveCSS("background-color", clear, pill);
  await expect(usdt).toHaveAttribute("aria-current", "page");
  await usdc.click();
  await expect(page.getByRole("heading", { name: "USDC 持仓" })).toBeVisible();
  await expect(page).toHaveURL(/asset=USDC/);
  await expect(table.getByText("Coinbase Core", { exact: true })).toBeVisible();
  await expect(table.getByText("Coinbase High Yield", { exact: true })).toBeVisible();
  await expect(kraken).toContainText("36 个月");
  await brand.hover();
  await expect(usdc).toHaveAttribute("aria-current", "page");
  await expect(usdt).toHaveCSS("background-color", clear, pill);
  await expect(usdc).toHaveCSS("background-color", clear, pill);
  await expect(slider).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("navigation shares the canvas and aligns the brand and last dot with the dashboard cards", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const nav = page.getByRole("navigation", { name: "主导航" });
  const canvas = "rgb(248, 249, 248)";
  await expect(page.locator("body")).toHaveCSS("background-color", canvas);
  await expect(nav).toHaveCSS("background-color", canvas);
  await expect(nav).toHaveCSS("border-bottom-width", "0px");
  await expect(nav).toHaveCSS("padding-top", "4px");
  const brandLabel = nav.locator(".brand-lockup");
  await expect(brandLabel).toContainText("Stable Earn");
  await expect(brandLabel).toHaveCSS("height", "18px");
  const content = page.locator(".dashboard-content");
  const active = nav.getByRole("button", { name: "USDT", exact: true });
  await expect(active).toHaveCSS("font-size", "16px");
  const slider = nav.locator(".asset-switch-slider");
  for (const [width, gutter] of [
    [375, 20], [502, 20], [639, 20], [640, 20], [1024, 40],
    [1160, 79], [1220, 109], [1280, 139], [1322, 160], [1418, 160], [1920, 370],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const singleRow = width >= 640;
    await expect(nav).toHaveCSS("height", singleRow ? "76px" : "112px");
    await expect(active).toHaveCSS("height", singleRow ? "56px" : "44px");
    await expect(active).toHaveCSS("padding-inline", singleRow ? "12px" : "8px");
    await expect(slider).toHaveCSS("height", "40px");
    await expect(slider).toHaveCSS("border-radius", "10px");
    const navBox = await nav.boundingBox();
    const notice = await page.locator(".sync-notice").boundingBox();
    expect(notice.y - navBox.y - navBox.height).toBeCloseTo(4, 0);
    await expect(content).toHaveCSS("padding-block", "4px 0px");
    await expect(page.locator(".site-footer")).toHaveCSS("padding-bottom", "24px");
    const tab = await active.boundingBox();
    const brand = await brandLabel.boundingBox();
    if (singleRow) {
      expect(tab.y - navBox.y).toBeCloseTo(4 + (navBox.height - 4 - tab.height) / 2, 0);
      expect(tab.x - brand.x - brand.width).toBeCloseTo(32, 0);
    } else {
      expect(navBox.y + navBox.height - tab.y - tab.height).toBeCloseTo(8, 0);
    }
    const card = await page.locator(".metrics-panel").boundingBox();
    expect(width - card.x - card.width).toBeCloseTo(card.x, 0);
    expect(card.x, `${width}px viewport`).toBe(gutter);
    const lastDot = await nav.locator(".action-menu-trigger circle").last().boundingBox();
    expect(brand.x - card.x).toBeCloseTo(4, 0);
    expect(card.x + card.width - lastDot.x - lastDot.width).toBeCloseTo(4, 0);
  }
});

test("sticky navigation shows frosted content only after the page scrolls", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const nav = page.getByRole("navigation", { name: "主导航" });
  const slider = nav.locator(".asset-switch-slider");
  const atTop = () => page.evaluate(() => window.scrollTo(0, 0));
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await atTop();
    await expect(nav).toHaveCSS("background-color", "rgb(248, 249, 248)");
    await expect(nav).toHaveCSS("backdrop-filter", "none");
    await expect(slider).toHaveCSS("background-color", "rgb(238, 241, 239)");
    await page.evaluate(() => window.scrollTo(0, 160));
    await expect(nav).toHaveCSS("backdrop-filter", "blur(10px) saturate(1.35)");
    await expect(nav).toHaveCSS("background-color", width < 640 ? "rgba(248, 249, 248, 0.65)" : "rgba(248, 249, 248, 0.72)");
    await expect(slider).toHaveCSS("background-color", "rgb(235, 238, 235)");
    await expect(slider).toHaveCSS("transition-duration", "0s");
    expect((await nav.boundingBox()).y).toBe(0);
  }
  await atTop();
  await expect(nav).toHaveCSS("backdrop-filter", "none");
  await expect(slider).toHaveCSS("background-color", "rgb(238, 241, 239)");
});

test("metric values align with the longest title in each row and reclaim space when it fits", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFixedPrivatePreview(page, { width: 1280, height: 900 });
  const cards = page.locator(".metrics-panel .metric-item");
  await expect(cards.first()).toHaveCSS("padding-top", "20px");
  await expect(cards.first()).toHaveCSS("padding-bottom", "24px");
  await expect(cards.first().locator(".metric-value")).toHaveCSS("margin-top", "8px");
  const best = cards.nth(3).locator("p").first();
  await expect(best).toHaveText("最佳年化利率");
  await best.evaluate((title) => { title.textContent = "最佳年化利率 · Bybit Global"; });

  const measure = () => cards.evaluateAll((items) => items.map((item) => {
    const title = item.firstElementChild;
    const textRange = document.createRange();
    textRange.selectNodeContents(title);
    const lineHeight = parseFloat(getComputedStyle(title).lineHeight);
    const top = item.getBoundingClientRect().top;
    return {
      top,
      titleLines: Math.round(textRange.getBoundingClientRect().height / lineHeight),
      lineHeight,
      valueOffset: item.querySelector(".metric-value").getBoundingClientRect().top - top,
    };
  }));
  const expectAlignedRow = (row) => {
    expect(new Set(row.map((card) => card.top)).size).toBe(1);
    expect(new Set(row.map((card) => card.valueOffset)).size).toBe(1);
  };

  const wrapped = await measure();
  expect(wrapped[3].titleLines).toBe(2);
  expectAlignedRow(wrapped);

  await page.setViewportSize({ width: 1600, height: 900 });
  const wide = await measure();
  expect(wide[3].titleLines).toBe(1);
  expectAlignedRow(wide);
  expect(wrapped[0].valueOffset - wide[0].valueOffset).toBe(wide[0].lineHeight);

  await page.setViewportSize({ width: 768, height: 900 });
  // At this breakpoint genuine account names fit. Exercise a longer product label in the second row.
  await best.evaluate((title) => { title.textContent = "最佳年化利率 · Binance Bahrain · USDT 限时活期"; });
  const narrow = await measure();
  expect(narrow[3].titleLines).toBe(2);
  expectAlignedRow(narrow.slice(0, 3));
  expectAlignedRow(narrow.slice(3));
  expect(narrow[3].top).toBeGreaterThan(narrow[0].top);
  expect(narrow[0].valueOffset).toBe(wide[0].valueOffset);
  expect(narrow[3].valueOffset).toBe(wrapped[0].valueOffset);
});

test("metric titles show their explanations only on hover and do not pin them on click", async ({ page }) => {
  await page.goto("/private?asset=USDT");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const metrics = page.locator(".metrics-panel");
  const tooltip = page.getByRole("tooltip");
  const labelColor = "rgb(101, 112, 106)";
  await expect(metrics.locator(".metric-item").first()).toHaveCSS("padding-block", "20px 24px");
  await expect(metrics.getByRole("button")).toHaveCount(0);
  await expect(tooltip).toBeHidden();
  for (const [label, description] of [
    ["组合有效利率", "预计每日收益 × 365 ÷ 参与收益计算的本金，是已经按照持仓加权后的年化单利。"],
    ["预计每日收益 · USDT", dailyIncomeDescription],
    ["剩余高息额度", "年化利率 ≥ 6% 的各产品剩余额度"],
  ]) {
    const title = metrics.getByText(label, { exact: true });
    await expect(title).toHaveCSS("text-decoration-line", "underline");
    await expect(title).toHaveCSS("text-decoration-style", "dashed");
    await expect(title).toHaveCSS("text-decoration-thickness", "0.5px");
    await expect(title).toHaveCSS("color", labelColor);
    await expect(title).toHaveCSS("text-decoration-color", labelColor);
    await expect(title).toHaveJSProperty("tabIndex", -1);
    await expect(title).toHaveAccessibleDescription(description);
    await title.dispatchEvent("click");
    await expect(tooltip).toBeHidden();
    await title.hover();
    await expect(title).toHaveCSS("cursor", "default");
    await expect(tooltip).toHaveText(description);
    const titleBox = await title.boundingBox();
    const tooltipBox = await tooltip.boundingBox();
    expect(tooltipBox.y + tooltipBox.height).toBeLessThan(titleBox.y);
    await expect(title).toHaveAttribute("aria-describedby", await tooltip.getAttribute("id"));
    await expect(title).toHaveCSS("color", labelColor);
    await expect(title).toHaveCSS("text-decoration-color", labelColor);
    await title.click();
    await metrics.getByText("总持仓 · USDT", { exact: true }).hover();
    await expect(tooltip).toBeHidden();
  }
});

test("the best APR platform sits to the right of the number without wrapping the title", async ({ page }) => {
  await page.setViewportSize({ width: 710, height: 842 });
  await page.goto("/private?syncScenario=product-threshold");
  const card = page.locator(".metric-item").filter({ has: page.getByText("最佳年化利率", { exact: true }) });
  const rate = card.locator(".metric-value");
  const platform = card.locator(".metric-value-detail");
  await expect(card.locator(".metric-value-row")).toHaveCSS("margin-top", "8px");
  await expect(platform).toHaveText("Bybit Global");
  await expect(platform).toHaveAttribute("title", "Bybit Global");
  await expect(platform).toHaveCSS("font-size", "12px");
  await expect(card.locator(":scope > p")).toHaveCSS("height", "16px");
  await expect(rate).toHaveText("555.00%");
  const numberBox = await rate.boundingBox();
  const platformBox = await platform.boundingBox();
  expect(platformBox.x - numberBox.x - numberBox.width).toBeCloseTo(8, 0);
  expect(platformBox.y).toBeGreaterThan(numberBox.y);
  expect(platformBox.y + platformBox.height).toBeLessThanOrEqual(numberBox.y + numberBox.height + 1);
});

test("an APY quote shows the same converted rate and explanation in the table and overview", async ({ page }) => {
  await page.setViewportSize({ width: 769, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/private/api/holdings**", async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({ response, json: { ...payload, holdings: {}, manualProducts: [] } });
  });
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const product = payload.products.find(({ id }) => id === "bn-bh-usdt");
    const tier = { ...product.tiers[0], max: 10_000, apr: 4.162404788212664, apy: 4.25 };
    payload.products = [{ ...product, accountId: "kraken", exchange: "kraken", region: "global", tiers: [tier], rateUnit: "APY" }];
    payload.holdingUpdates = { [product.id]: 1000 };
    payload.productThreshold = 4.2;
    await route.fulfill({ response, json: payload });
  });
  // 保存的门槛要与数据一致，否则页面会自动刷新一次。
  await page.addInitScript(() => window.localStorage.setItem("stable-earn:local-preview:product-threshold", "4.2"));

  await page.goto("/private");
  const card = (name) => page.locator(".metric-item").filter({ has: page.getByText(name, { exact: true }) });
  const summaryRate = card("最佳年化利率").locator(".metric-value .text-tooltip-trigger");
  const rowRate = page.locator(".product-rate-headline .text-tooltip-trigger");
  const explanation = "平台返回 4.25% APY，按日复利\n折算为 4.16% APR";
  await expect(summaryRate).toHaveText("4.16%");
  await expect(rowRate).toHaveText("4.16%");
  await expect(card("组合有效利率").locator(".metric-value")).toHaveText("4.16%");
  await expect(card("预计每日收益 · USDT").locator(".metric-value")).toHaveText("0.11");
  await expect(card("剩余高息额度").locator(".metric-value")).toHaveText("0.00");
  const tooltip = page.getByRole("tooltip");
  for (const trigger of [summaryRate, rowRate]) {
    await trigger.hover();
    await expect(tooltip).toBeVisible();
    await expect.poll(() => tooltip.innerText()).toBe(explanation);
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();
  }
  await expect(rowRate).toHaveCSS("text-decoration-style", "dashed");
});

test("dashed explanations open sooner than history and manual refresh, with the same close delay", async ({ page }) => {
  await page.clock.install();
  await page.goto("/private?asset=USDT");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const refresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });
  await expect(refresh).toBeEnabled();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));

  const tooltip = page.getByRole("tooltip");
  for (const [trigger, bubble, openDelay] of [
    [page.getByText("组合有效利率", { exact: true }), tooltip, 60],
    [page.getByRole("heading", { name: "USDT 持仓" }).locator(".text-tooltip-trigger"),
      page.getByRole("dialog", { name: "USDT 持仓" }), 60],
    [refresh, tooltip, 200],
    [page.getByRole("button", { name: "查看变更记录", exact: true }).first(), page.getByRole("dialog", { name: "产品变更记录" }), 200],
  ]) {
    await trigger.hover();
    await page.clock.runFor(openDelay - 1);
    await expect(bubble).toHaveCount(0);
    await page.mouse.move(4, 4);
    await page.clock.runFor(openDelay);
    await expect(bubble).toHaveCount(0);

    await trigger.hover();
    await page.clock.runFor(openDelay - 1);
    await expect(bubble).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(bubble).toBeVisible();
    await expect(bubble).toHaveCSS("transition-duration", "0.12s");
    await page.mouse.move(4, 4);
    await page.clock.runFor(59);
    await expect(bubble).toBeVisible();
    await page.clock.runFor(1);
    await expect(bubble).toHaveCount(0);
  }

  await refresh.focus();
  await expect(tooltip).toBeVisible();
});

test("popup motion preserves immediate dismissal and respects reduced motion", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("button", { name: "编辑持仓" })).toBeEnabled();
  await page.evaluate(() => {
    window.popupTransitions = [];
    document.addEventListener("transitionrun", (event) => {
      const panel = event.target;
      if (!panel.matches(".popover-motion") || event.propertyName !== "opacity") return;
      const transition = panel.getAnimations().find((animation) => animation.transitionProperty === "opacity");
      window.popupTransitions.push({
        classes: [...panel.classList],
        duration: transition?.effect.getTiming().duration,
        interactive: getComputedStyle(panel).pointerEvents !== "none",
      });
    });
  });
  async function sawMotion(className, interactive) {
    await expect.poll(() => page.evaluate((className) => window.popupTransitions.filter((event) =>
      event.classes.includes(className)).map(({ duration, interactive }) => ({ duration, interactive })), className))
      .toContainEqual({ duration: 120, interactive });
  }

  const more = page.locator(".action-menu-trigger");
  await more.click();
  await sawMotion("action-menu-popover", true);
  await expect(page.locator(".action-menu-popover")).toHaveCSS("opacity", "1");
  await expect(page.getByRole("button", { name: "数据源设置" })).toBeVisible();
  await more.press("Escape");
  await sawMotion("action-menu-popover", false);
  await expect(more).toBeFocused();

  const refresh = page.getByRole("button", { name: "手动刷新", exact: true }).first();
  await refresh.focus();
  await sawMotion("info-tooltip", true);
  await expect(page.getByRole("tooltip")).toHaveCSS("opacity", "1");
  await refresh.press("Escape");
  await sawMotion("info-tooltip", false);
  await expect(page.locator(".info-tooltip")).toHaveCount(0);

  await page.getByRole("button", { name: "编辑持仓" }).click();
  const quota = page.getByRole("combobox", { name: "额度类型" }).first();
  await quota.click();
  await sawMotion("inline-select-menu", true);
  await expect(page.getByRole("listbox")).toHaveCSS("opacity", "1");
  await quota.press("Escape");
  await sawMotion("inline-select-menu", false);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.locator(".inline-select-menu")).toHaveCount(0);
  const field = quota.locator("..");
  await expect(field).toHaveCSS("transition-property", "box-shadow");
  await expect(field).toHaveCSS("transition-duration", "0.12s, 0.12s");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await quota.click();
  await expect(page.getByRole("listbox")).toHaveCSS("transition-duration", "0s");
  await expect(field).toHaveCSS("transition-duration", "0s");
  await quota.press("Escape");
  await expect(page.locator(".inline-select-menu")).toHaveCount(0);
});

test.describe("dashed explanations on touch screens", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });

  test("tapping metric and holdings titles toggles or dismisses their explanations", async ({ page }) => {
    await page.goto("/private?asset=USDC");
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    const metrics = page.locator(".metrics-panel");
    const dailyIncome = metrics.getByText("预计每日收益 · USDC", { exact: true });
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeHidden();
    await dailyIncome.tap();
    await expect(tooltip).toHaveText(dailyIncomeDescription);
    await expect(tooltip).toHaveCSS("opacity", "1");
    await dailyIncome.tap();
    await expect(tooltip).toBeHidden();

    await dailyIncome.tap();
    await expect(tooltip).toHaveText(dailyIncomeDescription);
    await metrics.getByText("组合有效利率", { exact: true }).tap();
    await expect(tooltip).toHaveText("预计每日收益 × 365 ÷ 参与收益计算的本金，是已经按照持仓加权后的年化单利。");
    await metrics.getByText("总持仓 · USDC", { exact: true }).tap();
    await expect(tooltip).toBeHidden();

    const holdingsTitle = page.getByRole("heading", { name: "USDC 持仓" }).locator(".text-tooltip-trigger");
    const holdingsExplanation = page.getByRole("dialog", { name: "USDC 持仓" });
    await holdingsTitle.tap();
    await expect(holdingsExplanation).toHaveText("仅展示高于门槛（6%）、手动添加或有持仓的产品，了解更多");
    await holdingsTitle.tap();
    await expect(holdingsExplanation).toBeHidden();
  });
});

test("same-platform products use APR order in view and edit mode", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  for (const editing of [false, true]) {
    if (editing) await page.getByRole("button", { name: "编辑持仓" }).click();
    const bitgetRates = await page.locator("tr.product-row")
      .filter({ has: page.locator("td:first-child").getByText("Bitget", { exact: true }) })
      .locator(".product-rate-headline").allTextContents();
    const high = bitgetRates.findIndex((text) => text.includes("10.00%"));
    const low = bitgetRates.findIndex((text) => text.includes("8.06%"));
    expect(high).toBeGreaterThanOrEqual(0);
    expect(low).toBeGreaterThan(high);
  }
  const rows = page.locator("tr.product-row");
  const limited = rows.filter({ hasText: "Binance Global" }).filter({ hasText: "限时活期" });
  const rowIndex = async (text) => (await rows.allTextContents()).findIndex((row) => row.includes(text));
  const before = await rowIndex("限时活期");
  expect(before).toBeLessThan(await rowIndex("650.00"));
  await limited.getByRole("textbox", { name: "年化利率", exact: true }).fill("1");
  await expect(limited.locator(".product-rate-headline")).toContainText("1.00%");
  expect(await rowIndex("限时活期")).toBe(before);
  expect(await rowIndex("限时活期")).toBeLessThan(await rowIndex("650.00"));
  await page.getByRole("button", { name: "取消", exact: true }).first().click();
});

test("BTC logo is served from the local SVG asset", async ({ page }) => {
  await page.goto("/");
  const btcTab = page.getByRole("button", { name: "BTC", exact: true });
  const icon = btcTab.locator("img.asset-icon-image");
  await expect(icon).toHaveAttribute("src", "/bitcoin.svg");
  await expect.poll(() => icon.evaluate((image) => image.naturalWidth)).toBe(64);
});

test("BTC logo falls back to a text symbol if the local asset cannot load", async ({ page }) => {
  await page.route("**/bitcoin.svg", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("button", { name: "BTC", exact: true }).locator(".bitcoin-icon-fallback")).toHaveText("₿");
});

test("returning to the tab does not reopen the manual refresh tooltip after the pointer left", async ({ page }) => {
  await page.route("**/private/api/session", (route) => route.fulfill({ json: { authenticated: true, email: "holder@example.test" } }));
  await page.goto("/private");
  const refresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });
  await expect(refresh).toBeEnabled();
  // Mouse-focus the button without activating it: press on it, release elsewhere.
  await refresh.hover();
  await page.mouse.down();
  await page.mouse.move(0, 400);
  await page.mouse.up();
  await expect(refresh).toBeFocused();
  await page.waitForTimeout(250);
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveCount(0);
  // A browser that becomes active again re-focuses the element: blur while still active, then focus.
  await refresh.evaluate((element) => {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
  await page.waitForTimeout(250);
  await expect(tooltip).toHaveCount(0);
});

test("returning to the tab does not reopen a history popover that was closed", async ({ page }) => {
  await page.goto("/private?asset=USDT");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  const trigger = page.locator("tr.product-row").filter({ hasText: "Binance Global" })
    .getByRole("button", { name: /查看变更记录/ }).first();
  const popover = page.getByRole("dialog", { name: "产品变更记录" });
  const tabReturn = () => trigger.evaluate((element) => {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });

  // Mouse-focused, then closed with Escape: coming back must not reopen it.
  await trigger.click();
  await expect(popover).toBeVisible();
  await page.mouse.move(0, 400);
  await trigger.focus();
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await tabReturn();
  await page.waitForTimeout(300);
  await expect(popover).toBeHidden();
});

test("header menu actions align with the account and match the navigation row height", async ({ page }) => {
  await page.route("**/private/api/session", (route) => route.fulfill({ json: { authenticated: true, email: "holder@example.test" } }));
  await page.goto("/private");
  const nav = page.getByRole("navigation");
  const refresh = nav.getByRole("button", { name: "手动刷新", exact: true });
  await expect(refresh).toBeEnabled();
  const calculator = nav.getByRole("button", { name: "收益试算", exact: true });
  const trigger = page.locator("summary.action-menu-trigger");
  const active = page.locator('.asset-tab[aria-current="page"]');
  const activeBackground = await nav.locator(".asset-switch-slider").evaluate((slider) => getComputedStyle(slider).backgroundColor);
  await expect(trigger).toHaveCSS("width", "40px");
  await expect(trigger).toHaveCSS("height", "40px");
  await expect(trigger).toHaveCSS("border-width", "0px");
  const icon = trigger.locator("svg");
  await expect(icon).toHaveCSS("width", "20px");
  await expect(icon).toHaveCSS("height", "20px");
  await expect(icon.locator("circle")).toHaveCount(3);
  await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await refresh.hover();
  const refreshTooltip = page.getByRole("tooltip");
  await expect(refreshTooltip).toHaveText("从各平台数据源同步最新产品、额度和持仓等信息");
  await expect(refreshTooltip).toHaveCSS("border-color", "rgb(221, 226, 222)");
  await expect(refreshTooltip).toHaveCSS("box-shadow", "rgba(16, 46, 37, 0.08) 0px 4px 12px 0px");
  const refreshBox = await refresh.boundingBox();
  const calculatorBox = await calculator.boundingBox();
  expect(calculatorBox.x - refreshBox.x - refreshBox.width).toBeCloseTo(4, 0);
  expect((await trigger.boundingBox()).x - calculatorBox.x - calculatorBox.width).toBeCloseTo(4, 0);
  await trigger.hover();
  await expect(refreshTooltip).toBeHidden();
  await expect(trigger).toHaveCSS("background-color", activeBackground);
  await trigger.click();
  const menu = page.locator(".action-menu-popover");
  const apiSettings = menu.getByRole("button", { name: "数据源设置" });
  await expect(apiSettings).toBeVisible();
  await expect(menu).toHaveCSS("border-radius", "12px");
  await expect(menu).toHaveCSS("padding", "6px");
  await expect(menu.getByText("holder@example.test")).toBeVisible();
  const menuBox = await menu.boundingBox();
  const triggerBox = await trigger.boundingBox();
  expect(menuBox.width).toBeLessThan(192);
  expect(menuBox.x + menuBox.width).toBeCloseTo(triggerBox.x + triggerBox.width, 0);

  const account = menu.locator(".menu-account");
  await expect(account).toHaveCSS("padding-inline", "12px 8px");
  await expect(account).toHaveCSS("left", "12px", { pseudo: "after" });
  await expect(account).toHaveCSS("right", "8px", { pseudo: "after" });
  const tabLineHeight = await active.evaluate((tab) => getComputedStyle(tab).lineHeight);
  await expect(menu.getByRole("button", { name: "手动刷新", exact: true })).toHaveCount(0);
  for (const label of ["数据源设置", "利率门槛设置", "退出登录"]) {
    const action = menu.getByRole("button", { name: label, exact: true });
    await expect(action).toHaveCSS("border-radius", "6px");
    await expect(action).toHaveCSS("padding-inline", "12px 8px");
    await expect(action).toHaveCSS("height", "40px");
    await expect(action).toHaveCSS("line-height", tabLineHeight);
  }
  await apiSettings.hover();
  await expect(apiSettings).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await trigger.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  await expect(trigger).toHaveCSS("background-color", activeBackground);
  await expect(apiSettings).toHaveCSS("display", "flex");
  await expect(apiSettings).toHaveCSS("align-items", "center");
  await trigger.press("Tab");
  await expect(apiSettings).toBeFocused();
  await expect(apiSettings).toHaveCSS("outline-offset", "0px");
});

test("the header menu stays the same width when a long account email arrives after opening", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 820 });
  const email = "long-account-name-for-navigation@example.test";
  let releaseSession;
  const pendingSession = new Promise((resolve) => { releaseSession = resolve; });
  await page.route("**/private/api/session", async (route) => {
    await pendingSession;
    await route.fulfill({ json: { authenticated: true, email } });
  });

  try {
    await page.goto("/private");
    const trigger = page.getByRole("navigation").getByLabel("更多操作", { exact: true });
    const menu = page.locator(".action-menu-popover");
    await trigger.click();
    await expect(menu).toBeVisible();
    const initialWidth = (await menu.boundingBox()).width;
    const sessionResponse = page.waitForResponse("**/private/api/session");
    releaseSession();
    await (await sessionResponse).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(menu.locator(".menu-account-value")).toHaveCount(0);
    expect((await menu.boundingBox()).width).toBe(initialWidth);

    await trigger.press("Escape");
    await trigger.press("Enter");
    const account = menu.locator(".menu-account-value");
    await expect(account).toHaveText(email);
    await expect(account).toHaveAttribute("title", email);
    await expect(account).toHaveCSS("text-overflow", "ellipsis");
    await expect(menu).toHaveCSS("width", "192px");
    expect(await account.evaluate((label) => label.scrollWidth > label.clientWidth)).toBe(true);
  } finally {
    releaseSession();
  }
});

test("signed-out navigation replaces the menu with a standard primary login button", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/?asset=USDC");
  const nav = page.getByRole("navigation");
  const login = nav.getByRole("button", { name: "登录", exact: true });
  await expect(nav.locator(".action-menu-trigger")).toHaveCount(0);
  await expect(login).toHaveClass(/button-primary/);
  await expect(login).toHaveCSS("font-size", "14px");
  await expect(login).toHaveCSS("line-height", "20px");
  await expect(login).toHaveCSS("height", "40px");
  await expect(login).toHaveCSS("text-decoration-line", "none");
  await login.click();
  await expect(page).toHaveURL(/\/private\?asset=USDC/);
  expect(pageErrors).toEqual([]);
});

test("the public notice opens the selected asset through its inline login button", async ({ page }) => {
  await page.goto("/?asset=USDT");
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("navigation").getByRole("button", { name: "USDC", exact: true }).click();
  await expect(page).toHaveURL(/\/\?asset=USDC$/);
  const notice = page.locator(".sync-notice");
  const message = notice.locator("p");
  await expect(message).toHaveText(publicNoticeText);
  await expect(notice.getByRole("button")).toHaveCount(1);
  const login = message.getByRole("button", { name: "登录", exact: true });
  await expect(login).toHaveClass(/\bbutton-text\b/);
  await login.click();
  await expect(page).toHaveURL(/\/private\?asset=USDC$/);
  await expect(page.getByRole("heading", { name: "USDC 持仓" })).toBeVisible();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
});

test("the public USDGO view presents a missing best tier without a supplementary note", async ({ page }) => {
  await page.setViewportSize({ width: 502, height: 906 });
  await page.goto("/?asset=USDGO");
  const bestTier = page.locator(".metric-item").filter({ has: page.getByText("最佳年化利率", { exact: true }) });
  await expect(bestTier.locator(".metric-value")).toHaveText("—");
  await expect(bestTier.locator(".metric-value-detail")).toHaveCount(0);
});

test("signed-out demo shows two synthetic product changes without requesting private history", async ({ page }) => {
  let privateHistoryRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/private/api/product-history")) privateHistoryRequests += 1;
  });
  // The dashboard removes the redundant default asset in its client effect.
  // Wait for that existing behavior so SSR markup is not clicked before hydration.
  await page.goto("/?asset=USDT");
  await expect(page).toHaveURL(/\/$/);
  const row = page.getByRole("row").filter({ hasText: "Binance Global" }).filter({ hasText: "6.20%" });
  await expect(row).not.toContainText("阶梯额度未获取");
  await expect(row).toContainText("5.35%");
  const historyButton = row.getByRole("button", { name: "查看变更记录" });
  await historyButton.click();
  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("首档年化利率下调")).toBeVisible();
  await expect(dialog.getByText("额度减少")).toBeVisible();
  await expect(dialog.locator(".product-history-event")).toHaveCount(2);
  expect(privateHistoryRequests).toBe(0);
});

test("APR badges use the displayed rate in view and edit modes", async ({ page }, testInfo) => {
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    for (const [id, apr] of [["bn-g-usdt", 5.8], ["bn-bh-usdt", 6], ["bg-usdt-simple", 9], ["bg-usdt-promo", 12]]) {
      const tier = payload.products.find((product) => product.id === id).tiers[0];
      tier.apr = apr;
      delete tier.apy;
    }
    const missingMaximum = payload.products.find((product) => product.id === "preview-unavailable-held");
    missingMaximum.rateCoverage = "max_only";
    missingMaximum.tiers = [];
    payload.holdingUpdates["bg-usdt-promo"] = 10;
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  for (const editing of [false, true]) {
    if (editing) {
      await page.getByRole("button", { name: "编辑持仓" }).click();
      const unavailable = page.locator(".holding-editor-readonly").getByText("未获取", { exact: true }).first();
      await expect(unavailable).toHaveCSS("font-weight", "600");
    }
    for (const [account, rate, expectedClass] of [
      ["Binance Global", "5.80%", "status-chip-apr-low"],
      ["Binance Bahrain", "6.00%", "status-chip-highlight"],
      ["Bitget", "9.00%", "status-chip-apr-medium"],
      ["Bitget", "12.00%", "status-chip-apr-high"],
    ]) {
      const row = page.locator("tr.product-row").filter({ hasText: account })
        .filter({ has: page.locator(".product-rate-headline").filter({ hasText: rate }) });
      const headline = row.locator(".product-rate-headline");
      await expect(row.getByText(account, { exact: true })).toHaveCSS("font-weight", "600");
      await expect(headline.getByText(/^额度/)).toHaveCSS("font-weight", "400");
      await expect(headline.locator(".status-chip")).toHaveClass(new RegExp(expectedClass));
      await expect(headline.locator(".status-chip")).toHaveCSS("border-radius", "8px");
      await expect(headline.locator(".status-chip")).toHaveCSS("font-weight", "600");
      if (expectedClass === "status-chip-apr-high") await expect(headline.locator(".status-chip")).toHaveCSS("color", "rgb(24, 32, 29)");
    }
    const maximums = page.getByRole("row").filter({ hasText: "Bybit Global" })
      .locator(".product-rate-headline").filter({ hasText: "官网最高" });
    const missingApr = maximums.getByText("利率未获取", { exact: true });
    await expect(missingApr).toBeVisible();
    await expect(missingApr).toHaveCSS("font-weight", "400");
    const maximum = maximums.filter({ hasText: "8.80%" });
    const badge = maximum.locator(".status-chip");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText("最高 8.80%", { useInnerText: true });
    await expect(badge.getByText("最高", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(maximum.locator(':text-is("8.80%")')).toHaveCSS("font-weight", "600");
    await expect(badge.getByText("8.80%", { exact: true })).toHaveAttribute("aria-description", "平台返回 9.20% APY，按日复利\n折算为 8.80% APR");
    if (!editing) await page.screenshot({ path: testInfo.outputPath("apr-colors.png"), fullPage: true, animations: "disabled" });
  }
});

test("an unknown API quota shows a red warning instead of unlimited capacity", async ({ page }) => {
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const product = payload.products.find((item) => item.id === "preview-apr-six");
    product.tiers[0].max = null;
    delete product.tiers[0].maxStatus;
    payload.apiFieldNotices = [
      { accountId: product.accountId, asset: product.asset, productName: product.name, fields: ["首档额度未获取"] },
      { accountId: "bybit-eu", asset: "BTC", productKind: "fixed", productName: "Fixed Saving · upstream-123", fields: ["年化利率未获取"] },
      { accountId: "bitget-global", asset: "USDGO", productName: "Legacy Product 456", fields: ["锁定期限未获取"] },
    ];
    await route.fulfill({ response, json: payload });
  });

  await page.goto("/private");
  const row = page.locator("tr.product-row").filter({ hasText: "额度未获取，不参与收益计算" });
  await expect(row).toBeVisible();
  await expect(row.locator(".product-meta-danger")).toContainText("额度未获取，不参与收益计算");
  await expect(row.locator(".product-meta-danger")).toHaveCSS("font-weight", "600");
  const notice = page.locator(".sync-notice-message");
  const missingQuota = notice.getByText(/Bybit Global USDT 定期理财阶梯年化利率未获取、额度未获取/);
  await expect(missingQuota).toBeVisible();
  await expect(missingQuota).toHaveCSS("font-weight", "600");
  expect((await notice.innerText()).match(/Bybit Global USDT 定期理财/g)).toHaveLength(1);
  await expect(notice).toContainText("Bybit EU BTC 定期理财年化利率未获取");
  await expect(notice).toContainText("Bitget USDGO 产品类型未知锁定期限未获取");
  await expect(notice).not.toContainText(/Fixed Saving|upstream-123|Legacy Product 456/);
  await expect(row).toContainText("额度未获取");
  await expect(row).not.toContainText("不限额");
});

test("missing API fields across products of the same type are summarized once", async ({ page }) => {
  let secondProductCoverage = "complete";
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.products.find((product) => product.id === "bg-usdt-simple").rateCoverage = "unavailable";
    payload.products.find((product) => product.id === "bg-usdt-promo").rateCoverage = secondProductCoverage;
    await route.fulfill({ response, json: payload });
  });

  const warnings = page.locator(".sync-notice-message .text-danger");
  for (const [coverage, expectedFields] of [
    ["complete", "年化利率未获取"],
    ["unavailable", "年化利率未获取"],
    ["base_only", "年化利率未获取、额度未获取"],
  ]) {
    secondProductCoverage = coverage;
    await page.goto("/private");
    await expect(warnings.filter({ hasText: "Bitget USDT 活期理财" })).toBeVisible();
    const warningText = (await warnings.allTextContents()).join("");
    expect(warningText).toContain("Bybit Global 定期产品 API 暂不可用，");
    expect(warningText).not.toContain("；");
    const matchingWarnings = warningText.split("，")
      .filter((warning) => warning.startsWith("Bitget USDT 活期理财"));
    expect(matchingWarnings).toEqual([`Bitget USDT 活期理财${expectedFields}`]);
  }
});

test("unknown product type keeps known APR, quota, and remaining capacity visible", async ({ page }) => {
  await page.route("**/private/api/holdings**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.overrides["okx-usdt"] = { ...payload.overrides["okx-usdt"], termDays: 180, purchaseDate: "2026-08-01", manualKind: null };
    await route.fulfill({ response, json: payload });
  });
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.holdingUpdates["okx-usdt"] = 0;
    payload.products.find((item) => item.id === "okx-usdt").manualFields = { termDays: true };
    await route.fulfill({ response, json: payload });
  });

  await page.goto("/private");
  const row = page.locator("tr.product-row").filter({ hasText: "OKX" }).filter({ hasText: "产品类型未知" });
  await expect(row.locator(".product-rate-headline")).toContainText("10.00%");
  await expect(row.locator(".product-rate-headline")).not.toContainText("产品类型");
  await expect(row.locator(".product-meta-danger")).toHaveCount(0);
  await expect(row.locator(".product-fact").filter({ hasText: /期限/ })).toHaveCount(0);
  await expect(row.locator(".holding-summary")).toContainText("持仓 0.00 / 额度 500");
  await expect(row.locator(".holding-summary-note")).toHaveText("剩余额度 500.00");
  await expect(row.getByRole("progressbar", { name: "OKX 额度使用进度" })).toBeVisible();
  await expect(row.locator("td").nth(3)).toHaveText("—");

  await page.getByRole("button", { name: "编辑持仓" }).click();
  await expect(row.getByRole("textbox", { name: "活动期限" })).toHaveCount(0);
  await expect(row.getByRole("textbox", { name: "锁定期限" })).toHaveCount(0);
  const typeSelect = row.getByRole("combobox", { name: "产品类型" });
  await expect(typeSelect).toHaveText("产品类型未知");
  await typeSelect.scrollIntoViewIfNeeded();
  const typeBox = await typeSelect.boundingBox();
  const removeButton = row.getByRole("button", { name: "移除产品" });
  const removeBox = await removeButton.boundingBox();
  expect(typeBox).not.toBeNull();
  expect(removeBox).not.toBeNull();
  expect(removeBox.y).toBeGreaterThanOrEqual(typeBox.y + typeBox.height);
  await typeSelect.click();
  const typeOptions = page.getByRole("listbox", { name: "产品类型" }).getByRole("option");
  await expect(typeOptions).toHaveCount(3);
  await expect(typeOptions).toHaveText(["活期理财", "定期理财", "限时活期"]);

  await typeSelect.focus();
  await page.keyboard.press("Escape");
  await expect(typeSelect).toHaveAttribute("aria-expanded", "false");
  await expect(typeSelect).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(typeSelect).toHaveAttribute("aria-expanded", "true");
  await expect(typeSelect).toHaveAttribute("aria-activedescendant", /option-0$/);
  await page.keyboard.press("End");
  await expect(typeSelect).toHaveAttribute("aria-activedescendant", /option-2$/);
  await page.keyboard.press("Enter");
  const selectedTypeSelect = page.locator("tr.product-row").filter({ hasText: "OKX" }).getByRole("combobox", { name: "产品类型" });
  await expect(selectedTypeSelect).toHaveAttribute("aria-expanded", "false");
  await expect(selectedTypeSelect).toHaveText("限时活期");
  await expect(selectedTypeSelect).toBeFocused();
  const limitedOkxRow = page.locator("tr.product-row").filter({ hasText: "OKX" }).filter({ hasText: "限时活期" });
  await expect(limitedOkxRow.locator(".product-fact").filter({ hasText: "活动期限" })).toHaveCount(0);
  await expect(limitedOkxRow.getByRole("textbox", { name: "活动期限" })).toBeVisible();
  await expect(limitedOkxRow.getByRole("textbox", { name: "活动期限" })).toHaveValue("180");

  await page.keyboard.press("Space");
  await expect(selectedTypeSelect).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(selectedTypeSelect).toHaveAttribute("aria-expanded", "false");
  await expect(selectedTypeSelect).toHaveText("限时活期");
  await expect(selectedTypeSelect).not.toBeFocused();

  await selectedTypeSelect.click();
  await page.getByRole("listbox", { name: "产品类型" }).getByRole("option", { name: "活期理财" }).click();
  const flexibleOkxRow = page.locator("tr.product-row").filter({ hasText: "OKX" }).filter({ hasText: "活期理财" });
  await expect(flexibleOkxRow.getByRole("textbox", { name: "活动期限" })).toHaveCount(0);
  await expect(flexibleOkxRow).not.toContainText("期限未获取");
});

test("keyboard focus on a table dropdown draws one ring like the other inputs", async ({ page }) => {
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.products.find((item) => item.id === "okx-usdt").manualFields = { termDays: true };
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/private");
  await page.getByRole("button", { name: "编辑持仓" }).click();
  const row = page.locator("tr.product-row").filter({ hasText: "OKX" }).filter({ hasText: "产品类型未知" });
  const typeSelect = row.getByRole("combobox", { name: "产品类型" });
  await typeSelect.scrollIntoViewIfNeeded();
  // A key press first, so the browser treats the focus as keyboard focus (:focus-visible).
  await page.keyboard.press("Shift");
  await typeSelect.focus();
  await expect(typeSelect).toBeFocused();
  await expect(typeSelect).toHaveCSS("box-shadow", /rgb/);
  const ring = await typeSelect.evaluate((element) => {
    const style = getComputedStyle(element);
    return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, shadow: style.boxShadow };
  });
  expect(ring.outlineStyle === "none" || ring.outlineWidth === "0px").toBe(true);
  expect(ring.shadow).not.toBe("none");
});


for (const fixture of [
  { name: "user-created", id: "manual-preview-fixed", account: "Binance Global", manualProduct: true },
  { name: "missing-API-type", id: "okx-usdt", account: "OKX", manualProduct: false },
]) {
  test(`${fixture.name} type switches keep draft values but clear hidden values on successful save`, async ({ page }) => {
    const savedPayloads = [];
    let savedOverride;
    let savedManualProduct;
    let failNextSave = true;
    await page.route("**/private/api/holdings**", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("preview") !== "1") {
        return route.fulfill({ status: 403, json: { error: "E2E blocked non-preview request" } });
      }
      if (route.request().method() === "PUT") {
        const payload = JSON.parse(route.request().postData() ?? "{}");
        savedPayloads.push(payload);
        if (failNextSave) {
          failNextSave = false;
          return route.fulfill({ status: 500, json: { error: "simulated save failure" } });
        }
        if (payload.overrides[fixture.id]) savedOverride = payload.overrides[fixture.id];
        const updated = payload.manualProducts.find((product) => product.id === fixture.id);
        if (updated) savedManualProduct = updated;
        return route.fulfill({ status: 200, json: { updatedAt: visualPreviewAt, preview: true } });
      }
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const payload = await response.json();
      payload.overrides[fixture.id] = {
        ...payload.overrides[fixture.id], apr: 9.87, termDays: 180, purchaseDate: "2026-08-01",
        ...(!fixture.manualProduct ? { manualKind: "fixed" } : {}), ...savedOverride,
      };
      if (fixture.manualProduct) {
        const product = payload.manualProducts.find((item) => item.id === fixture.id);
        Object.assign(product, { termDays: 180 }, savedManualProduct);
        product.productType = product.manualKind === "fixed" ? "fixed" : "flexible";
      }
      await route.fulfill({ response, json: payload });
    });

    await openFixedPrivatePreview(page, { width: 1280, height: 900 });
    const row = page.locator("tr.product-row").filter({ hasText: fixture.account })
      .filter({ has: page.locator(".product-rate-headline").filter({ hasText: "9.87%" }) });
    const selectType = async (label) => {
      const control = row.getByRole("combobox", { name: "产品类型" });
      // Scroll before opening: menus intentionally dismiss on page scrolling.
      await control.scrollIntoViewIfNeeded();
      await control.click();
      await expect(control).toHaveAttribute("aria-expanded", "true");
      await page.getByRole("listbox", { name: "产品类型" }).getByRole("option", { name: label, exact: true }).click();
    };
    const expectTerm = async (label) => {
      await expect(row.getByRole("textbox", { name: label })).toHaveValue("180");
      await expect(row.getByRole("button", { name: "买入日", exact: true })).toContainText(/2026\s*\/\s*08\s*\/\s*01/);
    };
    const expectHidden = async () => {
      await expect(row.getByRole("textbox", { name: /活动期限|锁定期限/ })).toHaveCount(0);
      await expect(row.getByRole("button", { name: "买入日", exact: true })).toHaveCount(0);
      await expect(row.locator(".product-fact").filter({ hasText: /期限|买入日期/ })).toHaveCount(0);
      await expect(row).not.toContainText(/期限待填写|期限未获取|买入日待填写|已于/);
      await expect(row.locator("td").nth(3)).not.toHaveText("—");
    };

    await page.getByRole("button", { name: "编辑持仓" }).click();
    await expectTerm("锁定期限");
    await selectType("限时活期");
    await expectTerm("活动期限");
    await row.getByRole("textbox", { name: "活动期限" }).fill("");
    await selectType("活期理财");
    await selectType("定期理财");
    await expect(row.getByRole("textbox", { name: "锁定期限" })).toHaveValue("");
    await row.getByRole("textbox", { name: "锁定期限" }).fill("180");
    await expectTerm("锁定期限");
    await selectType("活期理财");
    await expectHidden();
    await page.getByRole("button", { name: "保存持仓" }).click();
    await expect(page.getByText("保存失败，请检查网络后重试；表格中的修改仍然保留。")).toBeVisible();
    await selectType("定期理财");
    await expectTerm("锁定期限");
    await selectType("活期理财");
    await page.getByRole("button", { name: "保存持仓" }).click();
    await expect(page.getByRole("button", { name: "编辑持仓" })).toBeVisible();
    expect(savedPayloads).toHaveLength(2);
    const savedFields = fixture.manualProduct ? savedManualProduct : savedOverride;
    expect(savedFields).toMatchObject({ manualKind: "flexible", termDays: null });
    expect(savedOverride.purchaseDate).toBeNull();

    await page.reload();
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await expectHidden();
    await page.getByRole("button", { name: "编辑持仓" }).click();
    await expectHidden();
    await selectType("定期理财");
    await expect(row.getByRole("textbox", { name: "锁定期限" })).toHaveValue("");
    await row.getByRole("textbox", { name: "锁定期限" }).fill("180");
    await expect(row.getByRole("button", { name: "买入日", exact: true })).toContainText("选择日期");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expectHidden();
    await page.getByRole("button", { name: "编辑持仓" }).click();
    await selectType("限时活期");
    await expect(row.getByRole("textbox", { name: "活动期限" })).toHaveValue("");
  });
}

for (const viewport of [{ name: "desktop", width: 889, height: 1001 }, { name: "mobile", width: 375, height: 812 }]) {
  test(`read-only API product facts have no empty editor on ${viewport.name}`, async ({ page }) => {
    await openFixedPrivatePreview(page, viewport);
    await page.getByRole("button", { name: "编辑持仓" }).click();

    const apiFixedRows = page.locator("tr.product-row").filter({ hasText: "Binance Global" })
      .filter({ has: page.locator(".product-rate-headline").filter({ hasText: "20.00%" }) });
    await expect(apiFixedRows).toHaveCount(2);
    for (const row of await apiFixedRows.all()) {
      const productCell = row.locator("td").nth(1);
      await expect(productCell).toContainText("买入日期");
      await expect(productCell.getByText("买入日期", { exact: true })).toHaveCSS("font-weight", "400");
      await expect(productCell).toContainText("API 同步");
      await expect(productCell.getByText("API 同步", { exact: true })).toHaveCSS("font-weight", "400");
      await expect(productCell.locator(".manual-fields")).toHaveCount(0);
    }
    await expect(page.locator(".manual-fields:empty")).toHaveCount(0);

    const manualDateRow = page.locator("tr.product-row").filter({ hasText: "Bybit Global" })
      .filter({ has: page.locator(".product-rate-headline").filter({ hasText: "6.00%" }) });
    await expect(manualDateRow.locator(".manual-fields").getByRole("button", { name: "买入日", exact: true })).toBeVisible();
    await expect(manualDateRow.locator(".manual-fields")).toHaveCSS("border-top-width", "1px");
  });
}

test("a mixed-source product follows API holding rules when removed", async ({ page }) => {
  await page.goto("/private");
  await page.getByRole("button", { name: "编辑持仓" }).click();
  const heldOkx = page.locator("tr.product-row").filter({ hasText: "OKX" });
  await expect(heldOkx.getByRole("button", { name: "移除产品" })).toBeDisabled();
  await page.getByRole("button", { name: "取消" }).first().click();
  await page.getByRole("button", { name: "BTC", exact: true }).first().click();
  await page.getByRole("button", { name: "编辑持仓" }).click();
  const emptyOkx = page.locator("tr.product-row").filter({ hasText: "OKX" });
  await emptyOkx.getByRole("button", { name: "移除产品" }).click();
  await expect(page.getByRole("dialog", { name: "移除产品" })).toBeVisible();
});

test("opt-in API date preview shows missing and derived dates", async ({ page }) => {
  await page.clock.setFixedTime(new Date(visualPreviewAt));
  await page.goto(`/private?syncScenario=api-dates&previewAt=${encodeURIComponent(visualPreviewAt)}`);
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const rows = page.locator("tr.product-row");
  const missing = rows.filter({ hasText: "持仓 40.00 / 额度 100.00" });
  const derived = rows.filter({ hasText: "Binance Global" }).filter({ hasText: "持仓 80.00 / 额度 200.00" });
  await expect(missing).toContainText("Binance Global");
  await expect(missing).toContainText("持仓 40.00 / 额度 100.00");
  await expect(missing.locator(".product-meta-danger")).toHaveText("买入日未获取，不参与收益计算");
  await expect(missing.locator("td").nth(3)).toHaveText("—");
  await expect(derived).toContainText("持仓 80.00 / 额度 200.00");
  await expect(derived.getByText("持仓 80.00", { exact: true })).toHaveCSS("font-weight", "600");
  await expect(derived.getByText("/ 额度 200.00", { exact: true })).toHaveCSS("font-weight", "400");
  await expect(derived).toContainText("2026/10/03");
  await expect(derived).toContainText("10/10");
  await expect(derived).not.toContainText("买入日未获取");
  await expect(derived.locator("td").nth(3)).toHaveText("7.50%");
  await page.getByRole("button", { name: "编辑持仓" }).click();
  for (const row of [missing, derived]) {
    await expect(row.locator(".holding-editor-readonly")).toBeVisible();
    await expect(row.getByRole("button", { name: "买入日" })).toHaveCount(0);
    await expect(row.getByRole("textbox", { name: "锁定期限" })).toHaveCount(0);
  }
});

test("multiple API positions do not borrow one purchase date for the whole product", async ({ page }) => {
  let missingDate = true;
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const productId = "preview-binance-fixed-expired-held";
    payload.holdingPositions = payload.holdingPositions.filter((position) => position.productId !== productId);
    payload.holdingPositions.push(
      { productId, positionId: "one", amount: 100, source: "api", purchaseAt: "2026-10-01T00:00:00Z", updatedAt: visualPreviewAt },
      { productId, positionId: "two", amount: 200, source: "api", ...(missingDate ? {} : { purchaseAt: "2026-10-02T00:00:00Z" }), updatedAt: visualPreviewAt },
    );
    await route.fulfill({ response, json: payload });
  });

  await page.goto("/private");
  const row = page.locator("tr.product-row").filter({ hasText: "持仓 300.00 / 额度 300.00" });
  await expect(row).toContainText("买入日未获取，不参与收益计算");
  await expect(row.locator("td").nth(3)).toHaveText("—");
  missingDate = false;
  await page.reload();
  await expect(row).toContainText("多笔持仓");
  await expect(row).toContainText("各笔到期日请在交易所查看");
  await expect(row).not.toContainText("买入日未获取");
  await expect(row.locator("td").nth(3)).not.toHaveText("—");
});

test("cache notes stay field-specific and retain field times through a full product fallback", async ({ page }) => {
  await page.clock.setFixedTime(new Date(visualPreviewAt));
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    const product = payload.products.find((product) => product.id === "bn-g-usdt");
    Object.assign(product, {
      aprSource: "cache", aprFetchedAt: "2026-10-12T02:03:00+08:00",
      capacitySource: "cache", capacityFetchedAt: "2026-10-12T02:03:00+08:00",
    });
    payload.rateFallbacks = { ...payload.rateFallbacks, [product.id]: "2026-10-12T03:41:00+08:00" };
    payload.holdingFallbacks = { ...payload.holdingFallbacks, [product.id]: "2026-10-12T03:41:00+08:00" };
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/private");
  const row = page.locator("tr.product-row").filter({ hasText: "持仓 650.00 / 额度 300" });
  for (const editing of [false, true]) {
    if (editing) await page.getByRole("button", { name: "编辑持仓" }).click();
    const productCell = row.locator("td").nth(1);
    await expect(productCell).toContainText("年化利率、额度沿用 10/12 02:03 的缓存数据");
    await expect(productCell).not.toContainText("产品信息沿用");
    await expect(productCell).not.toContainText("03:41");
    await expect(row.locator("td").nth(2)).toContainText("持仓沿用 10/12 03:41 的缓存数据");
  }
});

test("a known first tier stays visible without claiming an unknown later rate", async ({ page }) => {
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    payload.products.find((product) => product.id === "bn-g-usdt").rateCoverage = "partial";
    await route.fulfill({ response, json: payload });
  });

  await page.goto("/private");
  const row = page.locator("tr.product-row").filter({ hasText: "阶梯结构未获取" });
  await expect(row.locator(".holding-summary")).toContainText("持仓 650.00 / 额度 300");
  await expect(row.locator(".holding-summary").getByText("超出额度，后续档位待确认", { exact: true })).toBeVisible();
  await expect(row.locator("td").nth(3)).toHaveText("—");
});

test("complete empty sync preview shows an ordinary empty directory without an API error", async ({ page }) => {
  await page.goto("/private?syncScenario=empty");
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(table.getByText("高息理财尚未出现", { exact: true })).toBeVisible();
  await expect(table.locator(".empty-product-state .brand-illustration:not(.brand-illustration-failure)")).toBeVisible();
  await expect(page.getByText(/当前数据截至 .*，每日首次打开自动更新。/)).toBeVisible();
  await expect(page.locator(".error-panel")).toHaveCount(0);
});

test("a sync failure offers an inline brand-colored manual refresh action", async ({ page }) => {
  for (const viewport of [{ width: 1063, height: 950 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/private?syncScenario=error");
    const notice = page.locator(".sync-notice-copy");
    const refreshButton = notice.getByRole("button", { name: "请手动刷新", exact: true });
    await expect(refreshButton).toBeVisible();
    await expect(refreshButton).toHaveClass(/button-text-inline-action/);
    await expect(refreshButton).toHaveCSS("font-size", "12px");
    await expect(refreshButton).toHaveCSS("font-weight", "600");
    await expect(refreshButton).toHaveCSS("padding-left", "0px");
    await expect(refreshButton).toHaveCSS("border-radius", "8px");
    await expect(refreshButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(notice).toContainText(/当前数据截至 .*，/);
    await expect(notice).not.toContainText("每日首次打开自动更新");
    await expect(notice).toContainText("本次产品和持仓数据更新失败");
    await expect(notice).toContainText("请手动刷新");
    await expect(notice).not.toContainText("下次更新将重试");
    const message = notice.locator(".sync-notice-message");
    await expect(message).toHaveCSS("font-size", "12px");
    await expect(message).toHaveCSS("line-height", "16px");
    const icon = notice.locator(".sync-notice-icon");
    await expect(icon).toHaveCSS("width", "16px");
    await expect(icon).toHaveCSS("height", "16px");
    await expect.poll(() => notice.locator("..").evaluate((panel) => panel.getAnimations().length)).toBe(0);
    const bounds = await page.evaluate(() => {
      const notice = document.querySelector(".sync-notice");
      const copy = document.querySelector(".sync-notice-copy");
      const icon = document.querySelector(".sync-notice-icon");
      const message = document.querySelector(".sync-notice-message");
      const rect = (node) => node.getBoundingClientRect();
      const style = getComputedStyle(notice);
      const contentTop = rect(notice).top + parseFloat(style.paddingTop);
      const contentBottom = rect(notice).bottom - parseFloat(style.paddingBottom);
      return { viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth,
        notice: rect(notice), copy: rect(copy), icon: rect(icon), message: rect(message),
        contentCenter: (contentTop + contentBottom) / 2 };
    });
    expect(bounds.documentWidth).toBeLessThanOrEqual(bounds.viewportWidth);
    expect(bounds.copy.y + bounds.copy.height / 2).toBeCloseTo(bounds.contentCenter, 0);
    expect(bounds.icon.y).toBeCloseTo(bounds.message.y, 0);
    expect(bounds.message.left - bounds.icon.right).toBeCloseTo(4, 0);
    expect(bounds.icon.left - bounds.notice.left).toBeCloseTo(4, 0);
    const refreshRequestPromise = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname === "/private/api/products" && url.searchParams.get("refresh") === "1";
    });
    await refreshButton.click();
    const refreshRequest = await refreshRequestPromise;
    expect(refreshRequest.method()).toBe("POST");
    expect((await refreshRequest.allHeaders()).origin).toBe(new URL(refreshRequest.url()).origin);
    await expect(refreshButton).toBeVisible();
  }
});

test("a failed account read can be retried from the notice and the navigation", async ({ page }) => {
  const notice = page.locator(".sync-notice");
  const topRefresh = notice.getByRole("button", { name: "请手动刷新", exact: true });
  const navRefresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新" });

  await page.goto("/private?syncScenario=personal-error");
  await expect(notice).toContainText("服务器读取失败，请手动刷新。");
  const emptyState = page.getByRole("table").locator(".empty-product-state");
  await expect(emptyState.locator("p")).toHaveText("服务器读取失败，请手动刷新。");
  await expect(emptyState.getByRole("button", { name: "请手动刷新", exact: true })).toBeEnabled();
  await expect(emptyState.locator(".brand-illustration-failure")).toBeVisible();
  await expect(topRefresh).toBeEnabled();
  await expect(navRefresh).toBeEnabled();
  await navRefresh.hover();
  await expect(page.getByRole("tooltip")).toHaveText("重新读取已保存的持仓和产品缓存");
  const holdingsRead = page.waitForRequest((request) => new URL(request.url()).pathname === "/private/api/holdings" && request.method() === "GET");
  await topRefresh.click();
  await holdingsRead;
});

test("top notice keeps success, partial failure, total failure, read failure and refresh states distinct", async ({ page }) => {
  const notice = page.locator(".sync-notice");
  const expectNoticeCopy = async (message, weight = "400") => {
    const copy = notice.getByText(message);
    await expect(copy).toBeVisible();
    await expect(copy).toHaveCSS("font-weight", weight);
  };

  await page.goto("/private?syncScenario=success");
  await expectNoticeCopy(/当前数据截至 .*，每日首次打开自动更新。/);
  const card = page.locator(".metrics-panel");
  await expect(notice).toHaveCSS("border-width", "0px");
  await expect(notice).toHaveCSS("padding", "8px 4px");
  await expect(notice.locator('[data-icon="clock"]')).toBeVisible();
  await expect(page.locator(".site-footer")).toHaveCSS("padding-inline", "4px");
  await expect(card).toHaveCSS("box-shadow", "none");
  await expect(notice).toHaveCSS("box-shadow", "none");
  await expect(notice).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.locator(".card").filter({ has: page.getByRole("table") })).toHaveCSS("box-shadow", "none");
  await expect(notice.locator(".sync-notice-copy")).toHaveCSS("column-gap", "4px");
  await expect(notice.getByRole("button", { name: "手动刷新" })).toHaveCount(0);

  await page.goto("/private?syncScenario=partial");
  await expectNoticeCopy(/当前数据截至 .*，/);
  await expectNoticeCopy("Bitget 持仓数据未完整返回", "600");
  await expect(notice).not.toContainText("每日首次打开自动更新");
  const partialRefresh = notice.getByRole("button", { name: "手动刷新" });
  await expect(partialRefresh).toBeVisible();
  await expect(notice.locator(".sync-notice-message")).toContainText("请手动刷新");
  await expect(partialRefresh).toHaveClass(/button-text-inline-action/);

  await page.goto("/private?syncScenario=error");
  await expectNoticeCopy("本次产品和持仓数据更新失败", "600");
  await expect(notice).not.toContainText("每日首次打开自动更新");

  await page.goto("/private?syncScenario=initial-error");
  await expectNoticeCopy("本次产品和持仓数据更新失败", "600");
  await expect(notice).not.toContainText("暂无成功测试数据");
  await expect(page.getByRole("table").locator(".empty-product-state > p")).toHaveText("数据更新失败，请手动刷新。");
  await expect(page.getByRole("table").locator(".brand-illustration-failure")).toBeVisible();
  await expect(notice).not.toContainText("当前数据截至");
  const noCacheRefresh = notice.getByRole("button", { name: "手动刷新" });
  await expect(noCacheRefresh).toBeVisible();
  await expect(noCacheRefresh).toHaveClass(/button-text-inline-action/);
  await expect(notice.locator(".sync-notice-message")).toContainText("请手动刷新");

  await page.goto("/private?syncScenario=product-read-error");
  await expectNoticeCopy("服务器读取失败，", "600");
  await expect(notice).not.toContainText("当前数据截至");
  await page.getByRole("navigation").getByRole("button", { name: "手动刷新" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("重新读取已保存的持仓和产品缓存");
  const retry = notice.getByRole("button", { name: "手动刷新" });
  const retryRead = page.waitForRequest((request) => new URL(request.url()).pathname === "/private/api/holdings" && request.method() === "GET");
  await retry.click();
  await retryRead;
  await expect(page).toHaveURL(/syncScenario=product-read-error/);

  await page.goto("/private?syncScenario=syncing");
  await expectNoticeCopy("今日数据正在更新中...");
  await expect(notice.locator('[data-icon="loading"]')).toHaveCSS("animation-name", "loading-spin");
  await expect(notice).not.toContainText("当前数据截至");
  await expect(notice.getByRole("button", { name: "手动刷新" })).toHaveCount(0);
});

test("top notice preserves exchange and wallet failure scopes on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await page.route("**/private/api/products**", async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({ response, json: { ...payload, failures: [
      "Binance Global 活期产品API 请求失败、Binance Global 活期持仓API 请求失败、Binance Global 定期产品API 请求失败、Binance Global 定期持仓API 请求失败",
      "Kraken 持仓获取失败", "Bitget Wallet · Morph（持仓接口读取失败）", "Coinbase Lending · Base 持仓",
    ] } });
  });
  await page.goto("/private?syncScenario=partial");
  const notice = page.locator(".sync-notice");
  const failure = notice.locator(".sync-notice-message .text-danger");
  await expect(failure).toHaveText("Kraken 持仓获取失败，Binance Global 活期和定期的产品及持仓 API 暂不可用，Bitget Wallet Gauntlet USDC 金库的持仓暂无法更新，Coinbase Core 和 High Yield 金库的 USDC 持仓暂无法更新");
  await expect(notice.getByRole("button", { name: "手动刷新" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test("notice demo changes copy immediately and carries the dashboard through a height change", async ({ page }) => {
  await page.setViewportSize({ width: 758, height: 843 });
  await page.addInitScript(() => {
    window.noticeAnimations = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      if (this.matches(".sync-notice, .sync-notice-copy")) {
        window.noticeAnimations.push(animation);
        if (this.matches(".sync-notice")) animation.pause();
      }
      return animation;
    };
  });
  await page.goto("/private?syncScenario=notice-motion");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const notice = page.locator(".sync-notice");
  const topOfMetrics = () => page.locator(".metrics-panel").evaluate((panel) => panel.getBoundingClientRect().top);
  const oneLineTop = await topOfMetrics();
  const recordedDurations = () => page.evaluate(() => window.noticeAnimations.map((animation) => animation.effect.getTiming().duration));

  await page.getByRole("button", { name: "单行长文案" }).click();
  await expect(notice).toContainText("当前数据截至 10:30，产品和持仓已更新。");
  expect(await recordedDurations()).toEqual([]);
  expect(await topOfMetrics()).toBe(oneLineTop);

  await page.getByRole("button", { name: "两行文案" }).click();
  await expect.poll(recordedDurations).toEqual([160]);
  await page.evaluate(() => { window.noticeAnimations.at(-1).currentTime = 80; });
  expect(await topOfMetrics()).toBeGreaterThan(oneLineTop);
  expect(await topOfMetrics()).toBeLessThan(oneLineTop + 16);
  await page.evaluate(() => window.noticeAnimations.at(-1).finish());
  await expect.poll(topOfMetrics).toBe(oneLineTop + 16);

  await page.getByRole("button", { name: "单行短文案" }).click();
  await expect.poll(recordedDurations).toEqual([160, 160]);
  await page.evaluate(() => { window.noticeAnimations.at(-1).currentTime = 80; });
  expect(await topOfMetrics()).toBeGreaterThan(oneLineTop);
  expect(await topOfMetrics()).toBeLessThan(oneLineTop + 16);
  await page.evaluate(() => window.noticeAnimations.at(-1).finish());
  await expect.poll(topOfMetrics).toBe(oneLineTop);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "两行文案" }).click();
  await expect.poll(topOfMetrics).toBe(oneLineTop + 16);
  expect(await recordedDurations()).toEqual([160, 160]);
});

test("API settings modal keeps its three sections, truthful account copy, and report feedback", async ({ page }) => {
  await page.route("**/private/api/credentials", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const sources = data.sources.map((source) => ({ ...source, configured: source.id === "kraken" }));
    await route.fulfill({ response, json: { ...data, sources } });
  });

  let releaseReport;
  let checkStarted = false;
  const reportGate = new Promise((resolve) => { releaseReport = resolve; });
  await page.route("**/private/api/diagnostics/platform-capabilities", async (route) => {
    checkStarted = true;
    await reportGate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: "2026-10-04T00:00:00.000Z",
        dataChangesCommitted: false,
        includesHoldingAmounts: false,
        checkedScopeCount: 56,
        checkedItemCount: 112,
        requestSafety: { requestsStarted: 38, requestLimit: 40, concurrencyLimit: 3, stopReason: null },
        checks: [],
      }),
    });
  });

  try {
    await page.goto("/private?settings=api");
    const dialog = page.getByRole("dialog", { name: "数据源设置" });
    await expect(dialog).toBeVisible();
    const sectionHeadings = dialog.getByRole("heading", { level: 3 });
    await expect(sectionHeadings).toHaveText(["配置 API", "钱包地址", "API 检测"]);
    for (const heading of await sectionHeadings.all()) {
      await expect(heading).toHaveCSS("font-size", "14px");
    }
    const modalBody = dialog.locator(".api-settings-body");
    const modalBodyBox = await modalBody.boundingBox();
    expect(modalBodyBox).not.toBeNull();
    const pageScrollBeforeModalWheel = await page.evaluate(() => window.scrollY);
    await modalBody.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await page.mouse.move(modalBodyBox.x + modalBodyBox.width / 2, modalBodyBox.y + modalBodyBox.height - 16);
    await page.mouse.wheel(0, 500);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(pageScrollBeforeModalWheel);
    await expect(dialog).toBeVisible();
    await modalBody.evaluate((element) => { element.scrollTop = 0; });
    const closeButton = dialog.getByRole("button", { name: "关闭" });
    await expect(closeButton).toHaveCSS("width", "32px");
    await expect(closeButton).toHaveCSS("height", "32px");
    await expect(closeButton.locator("svg")).toHaveCSS("width", "20px");
    await expect.poll(() => closeButton.locator("svg path").evaluate((path) => path.getBBox().width)).toBe(12);
    await expect(closeButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await closeButton.hover();
    await expect(closeButton).toHaveCSS("background-color", "rgb(238, 241, 239)");
    await expect(dialog.getByRole("heading", { name: "手动刷新频率" })).toHaveCount(0);

    await expect(dialog.getByRole("heading", { name: "配置 API" })).toBeVisible();
    await expect(dialog.locator(".api-settings-body > section").first()).toHaveCSS("margin-block-end", "32px");
    await expect(dialog.getByText("Key 和 Secret 由服务器加密保存；完整密钥不会返回浏览器。")).toBeVisible();
    const connectionList = dialog.locator(".api-connection-list").first();
    await expect(connectionList).toBeVisible();
    await expect(connectionList).toHaveCSS("padding-inline-start", "16px");
    await expect(connectionList).toHaveCSS("padding-inline-end", "16px");
    const sourceRows = connectionList.locator(":scope > .api-connection-row");
    await expect(sourceRows.locator("span.type-body.font-semibold")).toHaveText([
      "Binance Bahrain", "Binance Global", "Bitget", "Bybit Global", "Kraken", "OKX",
      "Bybit EU", "MEXC PH", "MEXC UK",
    ]);
    await expect(sourceRows.nth(4).getByText("已配置", { exact: true })).toBeVisible();
    await expect(sourceRows.first()).toHaveCSS("padding-block-start", "20px");
    await expect(sourceRows.first()).toHaveCSS("padding-block-end", "20px");
    await expect(sourceRows.first()).toHaveCSS("border-top-width", "0px");
    await expect(sourceRows.nth(1)).not.toHaveCSS("border-top-width", "0px");
    await expect(sourceRows.first().locator(":scope > div")).toHaveCSS("column-gap", "24px");
    const euRow = connectionList.locator(".api-connection-row").filter({ hasText: "Bybit EU" });
    await expect(euRow.getByText("手动维护", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(euRow).toContainText("产品年化利率由公开 API 提供（活期包括 USDT、USDC 和 BTC；定期包括四种资产）");
    await expect(euRow).toContainText("持仓需手动维护");
    await expect(euRow.getByRole("button", { name: "添加" })).toHaveCount(0);
    const bybitRow = connectionList.locator(".api-connection-row").filter({ hasText: "Bybit Global" });
    await expect(bybitRow).toContainText("自动同步持仓；产品年化利率由公开 API 提供（活期包括 USDT、USDC 和 BTC；定期包括四种资产）");
    const krakenRow = connectionList.locator(".api-connection-row").filter({ hasText: "Kraken" });
    await expect(krakenRow).toContainText("定期包括 USDT 和 USDC");
    await expect(krakenRow.locator("img.account-badge")).toHaveAttribute("src", "/platforms/kraken.webp");
    const okxRow = connectionList.locator(".api-connection-row").filter({ hasText: "OKX" });
    await expect(okxRow).toContainText("自动同步 USDT、USDC 和 BTC 的活期持仓；产品类型、年化利率与额度手动维护");

    await expect(dialog.getByRole("heading", { name: "API 检测" })).toBeVisible();
    const checkButton = dialog.getByRole("button", { name: "检测", exact: true });
    const addButton = connectionList.getByRole("button", { name: "添加" }).first();
    const addWalletButton = dialog.locator(".api-connection-row").filter({ hasText: "Bitget Wallet" }).getByRole("button", { name: "添加" });
    const editHoldingsButton = page.getByRole("button", { name: "编辑持仓" });
    const addButtonWidth = await addButton.evaluate((button) => getComputedStyle(button).width);
    const rightEdge = (button) => button.evaluate((element) => element.getBoundingClientRect().right);
    const expectRightEdgesAligned = async (button) => {
      const edge = await rightEdge(addButton);
      expect(await rightEdge(addWalletButton)).toBeCloseTo(edge, 1);
      expect(await rightEdge(button)).toBeCloseTo(edge, 1);
    };
    for (const button of [addButton, addWalletButton, checkButton]) {
      await expect(button).toHaveCSS("height", "40px");
      await expect(button).toHaveCSS("width", addButtonWidth);
      await expect(button).toHaveCSS("border-radius", "10px");
      await expect(button).toHaveClass(/button-secondary/);
    }
    await expect(addButton).toHaveCSS("padding-inline", "16px");
    await expect(addWalletButton).toHaveCSS("padding-inline", "16px");
    await expectRightEdgesAligned(checkButton);
    await expect(editHoldingsButton).toHaveCSS("height", "40px");
    await expect(checkButton).toHaveText("检测");
    await expect(dialog.getByText("检查交易所接口是否可用、能获取哪些数据，并生成检测报告。")).toBeVisible();
    await checkButton.click();
    await expect.poll(() => checkStarted).toBe(true);
    const loadingButton = dialog.getByRole("button", { name: "正在检测 API" });
    await expect(loadingButton).toBeDisabled();
    await expect(loadingButton).toHaveText("");
    await expect(loadingButton).toHaveCSS("width", addButtonWidth);
    await expect(loadingButton).toHaveCSS("height", "40px");
    await expectRightEdgesAligned(loadingButton);
    const spinner = loadingButton.locator("svg");
    await expect(spinner).toBeVisible();
    await expect(spinner).toHaveCSS("animation-name", "loading-spin");

    releaseReport();
    const completeCheckButton = dialog.getByRole("button", { name: "检测完成" });
    await expect(completeCheckButton).toBeVisible();
    await expect(completeCheckButton).toHaveCSS("width", addButtonWidth);
    await expect(completeCheckButton).toHaveCSS("height", "40px");
    const downloadButton = dialog.getByRole("button", { name: "下载 JSON", exact: true });
    await expect(downloadButton).toBeVisible();
    await expectRightEdgesAligned(completeCheckButton);
    const result = dialog.getByRole("status").filter({ hasText: "下载 JSON" });
    await expect(result).toHaveText("检测完成。 下载 JSON");
    await expect(result).toHaveClass(/muted-panel/);
    await expect(result.locator("span")).toHaveClass(/text-muted/);
    await expect(dialog.getByText(/本次共发起|只读请求同时进行/)).toHaveCount(0);
    await downloadButton.hover();
    await expect(downloadButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(completeCheckButton.locator(".api-check-success-icon")).toBeVisible();
    await expect(dialog.getByText(/最近检查 · .* · 112 项/)).toHaveCount(0);
    await expect(checkButton).toBeVisible({ timeout: 5_000 });
    await expect(downloadButton).toBeVisible();

    for (const width of [698, 536, 375]) {
      await page.setViewportSize({ width, height: 832 });
      await expectRightEdgesAligned(checkButton);
      const pageWidths = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
      expect(pageWidths.document).toBeLessThanOrEqual(pageWidths.viewport);
      expect(pageWidths.body).toBeLessThanOrEqual(pageWidths.viewport);
      for (const rowIndex of [0]) {
        const row = dialog.locator(".api-settings-split-row").nth(rowIndex);
        await expect(row).toHaveCSS("column-gap", width <= 639 ? "16px" : "32px");
        await row.scrollIntoViewIfNeeded();
        const left = await row.locator(":scope > :first-child").boundingBox();
        const right = await row.locator(":scope > :last-child").boundingBox();
        expect(left).not.toBeNull();
        expect(right).not.toBeNull();
        expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
      }
    }

    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);
    await page.locator(".action-menu-trigger").click();
    await page.getByRole("button", { name: "数据源设置" }).click();
    const reopenedDialog = page.getByRole("dialog", { name: "数据源设置" });
    await expect(reopenedDialog.getByRole("button", { name: "下载 JSON", exact: true })).toBeVisible();
    await reopenedDialog.getByRole("button", { name: "关闭" }).click();
    await page.getByRole("button", { name: "编辑持仓" }).click();
    const inlineRefresh = page.locator(".sync-notice-message").getByRole("button", { name: "请手动刷新", exact: true });
    await expect(inlineRefresh).toBeVisible();
    await inlineRefresh.hover();
    await expect(inlineRefresh).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  } finally {
    releaseReport();
  }
});

test("configured Bitget uses only the shared API check and downloads Cash+ with Savings", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 832 });
  await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
    sources: [
      { id: "bitget-global", label: "Bitget", configured: true, requiresPassphrase: true, syncDescription: "同步产品与持仓" },
      { id: "binance-global", label: "Binance Global", configured: true, requiresPassphrase: false, syncDescription: "同步产品与持仓" },
    ],
    manualSources: [],
  } }));
  const requests = [];
  const report = {
    generatedAt: visualPreviewAt, dataChangesCommitted: false, includesHoldingAmounts: false,
    checkedScopeCount: 56, checkedItemCount: 112,
    checks: [{ accountId: "bitget-global", asset: "USDGO", result: { status: "empty" } }],
    additionalChecks: [{ accountId: "bitget-global", productType: "cashplus",
      result: { status: "not_applicable", label: "当前账户模式不适用", apiCode: "40084" } }],
    requestSafety: { requestsStarted: 39, requestLimit: 40, concurrencyLimit: 3, stopReason: null },
  };
  await page.route("**/private/api/diagnostics/**", async (route) => {
    const url = new URL(route.request().url());
    requests.push([url.pathname + url.search, route.request().method()]);
    await route.fulfill({ json: report });
  });

  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const bitgetRow = dialog.locator(".api-connection-row").filter({ has: page.getByText("Bitget", { exact: true }) });
  await bitgetRow.getByLabel("Bitget 更多操作", { exact: true }).click();
  await expect(bitgetRow.locator(".api-row-menu-popover button")).toHaveText(["更新 API 配置", "移除 API 配置"]);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /下载 JSON/ }).click();
  const stream = await (await download).createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual(report);
  expect(requests).toEqual([["/private/api/diagnostics/platform-capabilities", "POST"]]);
});

test("scrolling the product history popover at its boundary does not scroll the page or close it", async ({ page }) => {
  await page.goto("/private?asset=USDT");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const row = page.locator("tr.product-row").filter({ hasText: "Binance Global" })
    .filter({ hasText: "持仓 650.00 / 额度 300" });
  await row.getByRole("button", { name: /查看变更记录/ }).click();
  const popover = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(popover).toBeVisible();
  await expect.poll(() => popover.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  const pageScrollBeforePopoverWheel = await page.evaluate(() => window.scrollY);
  const popoverBox = await popover.boundingBox();
  expect(popoverBox).not.toBeNull();
  await popover.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.mouse.move(popoverBox.x + popoverBox.width / 2, popoverBox.y + popoverBox.height - 12);
  await page.mouse.wheel(0, 500);

  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(pageScrollBeforePopoverWheel);
  await expect(popover).toBeVisible();
});

test("hover- and click-open history both close when their trigger leaves view", async ({ page }) => {
  await page.goto("/private?asset=USDT");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const trigger = page.locator("tr.product-row").filter({ hasText: "Binance Bahrain" }).first()
    .getByRole("button", { name: /查看变更记录/ });
  await trigger.hover();
  const popover = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(popover).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(popover).toHaveCount(0);

  await trigger.click();
  await expect(popover).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(popover).toHaveCount(0);
});

test("clicking an open history bubble does not pin or toggle it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/private?asset=USDT");
  const trigger = page.locator("tr.product-row").filter({ hasText: "Binance Global" }).first()
    .getByRole("button", { name: "查看变更记录" });
  await trigger.hover();
  const history = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(history).toBeVisible();
  await trigger.click();
  await expect(history).toBeVisible();
  await trigger.click();
  await expect(history).toBeVisible();
  await page.mouse.move(10, 10);
  await expect(history).toHaveCount(0);

  const otherTrigger = page.locator("tr.product-row").filter({ hasText: "Binance Bahrain" }).first()
    .getByRole("button", { name: /查看变更记录/ });
  await trigger.click();
  await expect(history).toBeVisible();
  await otherTrigger.hover();
  await expect(history).toHaveCount(1);
  await expect.poll(() => page.getByRole("dialog", { name: "产品变更记录" }).count()).toBe(1);
  await expect(history).toBeVisible();
});

test("leaving one history bubble cancels its pending reopen before hovering another", async ({ page }) => {
  await page.goto("/private?asset=USDT");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const firstTrigger = page.locator("tr.product-row").filter({ hasText: "Binance Global" }).filter({ hasText: "5.80%" }).first()
    .getByRole("button", { name: /查看变更记录/ });
  const secondTrigger = page.locator("tr.product-row").filter({ hasText: "Binance Bahrain" }).first()
    .getByRole("button", { name: /查看变更记录/ });
  const dialogs = page.getByRole("dialog", { name: "产品变更记录" });

  await firstTrigger.hover();
  await expect(dialogs).toHaveCount(1);
  await dialogs.hover();
  await firstTrigger.hover();
  await secondTrigger.hover();

  await expect.poll(() => dialogs.count()).toBe(1);
  await expect(firstTrigger).toHaveAttribute("aria-expanded", "false");
  await expect(secondTrigger).toHaveAttribute("aria-expanded", "true");
});

test("data source forms push down the rows below and become inert while closing", async ({ page }) => {
  await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
    sources: [
      { id: "binance-global", label: "Binance Global", configured: false, requiresPassphrase: false, syncDescription: "同步持仓" },
      { id: "bitget-global", label: "Bitget", configured: false, requiresPassphrase: true, syncDescription: "同步持仓" },
    ],
    manualSources: [],
  } }));
  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const apiRow = dialog.locator(".api-connection-row").filter({ hasText: "Binance Global" });
  const nextRow = dialog.locator(".api-connection-row").filter({ has: page.getByText("Bitget", { exact: true }) });
  const walletRow = dialog.locator(".api-connection-row").filter({ hasText: "Bitget Wallet" });
  const addApi = apiRow.getByRole("button", { name: "添加", exact: true });
  await expect(addApi).toBeVisible();
  await expect(dialog).toHaveCSS("transform", "none");
  await page.evaluate(() => {
    window.sourceEditorTransitions = [];
    document.addEventListener("transitionrun", (event) => {
      const editor = event.target;
      if (!editor.matches(".api-source-editor")) return;
      const transition = editor.getAnimations().find((animation) => animation.transitionProperty === event.propertyName);
      window.sourceEditorTransitions.push({
        property: event.propertyName,
        duration: transition?.effect.getTiming().duration,
        inert: editor.inert,
        cleared: Array.from(editor.querySelectorAll("input[type=password]")).every((input) => input.value === ""),
      });
    });
  });
  const expectTransition = (transition) => expect.poll(() => page.evaluate(() => window.sourceEditorTransitions))
    .toContainEqual(transition);
  const topInDialog = (locator) => locator.evaluate((element) =>
    element.getBoundingClientRect().top + element.closest(".modal-body").scrollTop);

  const addTop = await topInDialog(addApi);
  const nextTop = await topInDialog(nextRow);
  await addApi.click();
  const editor = apiRow.locator(".api-source-editor");
  await expectTransition({ property: "grid-template-rows", duration: 200, inert: false, cleared: true });
  await expectTransition({ property: "opacity", duration: 120, inert: false, cleared: true });
  await expect.poll(() => editor.evaluate((element) => element.getAnimations().length)).toBe(0);
  const expandedHeight = await editor.evaluate((element) => element.getBoundingClientRect().height);
  expect(expandedHeight).toBeGreaterThan(0);
  expect(await topInDialog(addApi)).toBeCloseTo(addTop, 0);
  expect(await topInDialog(nextRow)).toBeCloseTo(nextTop + expandedHeight, 0);
  await editor.getByLabel("API Key", { exact: true }).fill("preview-key");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await expectTransition({ property: "grid-template-rows", duration: 160, inert: true, cleared: true });
  await expect(editor).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await walletRow.getByRole("button", { name: "添加", exact: true }).click();
  const walletEditor = walletRow.locator(".api-source-editor");
  await expect(walletEditor).toHaveCSS("transition-duration", "0s");
  await expect(walletEditor.getByRole("textbox", { name: "钱包地址" })).toBeVisible();
  await walletEditor.getByRole("button", { name: "取消", exact: true }).click();
  await expect(walletEditor).toHaveCount(0);
});

test("API credential save shows unreadable responses beside the form and keeps the draft for retry", async ({ page }) => {
  const saveResponses = [
    { status: 502, body: "" },
    { status: 200, body: "" },
    { json: { saved: true, accountId: "bitget-global" } },
    { json: { saved: true, accountId: "binance-global" } },
  ];
  let saveAttempts = 0;
  await page.route("**/private/api/credentials", (route) => {
    if (route.request().method() === "PUT") return route.fulfill(saveResponses[saveAttempts++]);
    return route.fulfill({ json: {
      sources: [{ id: "binance-global", label: "Binance Global", configured: saveAttempts === saveResponses.length, requiresPassphrase: false, syncDescription: "同步活期与定期持仓" }],
      manualSources: [],
    } });
  });

  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const credentials = dialog.locator("section").filter({ has: page.getByRole("heading", { name: "配置 API", exact: true }) });
  await credentials.getByRole("button", { name: "添加", exact: true }).click();
  const form = credentials.locator("form");
  const key = form.getByLabel("API Key", { exact: true });
  await key.fill("preview-key");
  await form.getByLabel("API Secret", { exact: true }).fill("preview-secret");
  const save = form.getByRole("button", { name: "加密保存", exact: true });
  const error = form.getByRole("alert");
  for (const copy of ["保存 API 配置失败，请稍后重试。", "未能确认 API 配置已保存，请稍后重试。", "未能确认 API 配置已保存，请稍后重试。"]) {
    await save.click();
    await expect(error).toHaveText(copy);
    await expect(error).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(error).toHaveCSS("color", "rgb(147, 64, 64)");
    await expect(error).toHaveCSS("font-weight", "600");
    await expect(key).toHaveValue("preview-key");
    await expect(dialog).not.toContainText("Unexpected end of JSON input");
  }
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(credentials.getByText("Binance Global 已加密保存到当前邮箱。")).toHaveCount(0);
  await expect(credentials.getByText("已配置", { exact: true })).toBeVisible();
});

test("credential removal requires server confirmation and distinguishes a later dashboard read failure", async ({ page }) => {
  let deletes = 0;
  await page.route("**/private/api/credentials**", (route) => {
    if (route.request().method() === "DELETE") {
      deletes++;
      return route.fulfill(deletes === 1
        ? { status: 200, contentType: "text/html", body: "<html></html>" }
        : { json: { deleted: true, accountId: "binance-global" } });
    }
    return route.fulfill({ json: {
      sources: [{ id: "binance-global", label: "Binance Global", configured: deletes < 2, requiresPassphrase: false, syncDescription: "同步活期与定期持仓" }],
      manualSources: [],
    } });
  });
  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  await dialog.getByLabel("Binance Global 更多操作").click();
  await dialog.getByRole("button", { name: "移除 API 配置", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "移除 API 配置及产品" });
  const remove = confirm.getByRole("button", { name: "移除配置及产品", exact: true });
  await remove.click();
  await expect(confirm.getByRole("alert")).toHaveText("未能确认 API 配置已移除，请稍后重试。");
  await page.route("**/private/api/holdings**", (route) => route.fulfill({ status: 503, body: "" }));
  await remove.click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toContainText(/已移除.*页面数据读取失败/);
  await expect(dialog.getByText("未配置", { exact: true }).first()).toBeVisible();
  expect(deletes).toBe(2);
});

test("an unreadable detection report stays unavailable and can be retried", async ({ page }) => {
  await page.route("**/private/api/diagnostics/platform-capabilities", (route) => route.fulfill({ json: {} }));
  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const check = dialog.getByRole("button", { name: "检测", exact: true });
  await check.click();
  await expect(dialog.getByRole("alert").filter({ hasText: "未能读取检测报告" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /下载 JSON/ })).toHaveCount(0);
  await expect(check).toBeEnabled();
});

test("a request cap stops the API check without a download or a success icon", async ({ page }) => {
  await page.route("**/private/api/diagnostics/platform-capabilities", (route) => route.fulfill({ json: {
    generatedAt: visualPreviewAt, dataChangesCommitted: false, includesHoldingAmounts: false,
    checkedScopeCount: 56, checkedItemCount: 112, checks: [],
    requestSafety: { requestsStarted: 40, requestLimit: 40, concurrencyLimit: 3, stopReason: "request_limit" },
  } }));
  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const check = dialog.getByRole("button", { name: "检测", exact: true });
  await check.click();
  await expect(dialog.getByRole("alert")).toHaveText("已达到单次请求上限，检测已停止。");
  await expect(dialog.getByRole("button", { name: /下载 JSON|检测完成/ })).toHaveCount(0);
  await expect(check).toBeEnabled();
});

test("rate-limited API report explains partial results and shows a retry countdown", async ({ page }) => {
  await page.route("**/private/api/credentials", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sources: [], manualSources: [] }) });
  });
  await page.route("**/private/api/diagnostics/platform-capabilities", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: "2026-10-04T00:00:00.000Z",
        dataChangesCommitted: false,
        includesHoldingAmounts: false,
        checkedScopeCount: 56,
        checkedItemCount: 112,
        requestSafety: { requestsStarted: 8, requestLimit: 40, concurrencyLimit: 3, stopReason: "rate_limited", retryAfterSeconds: 292 },
        checks: [],
      }),
    });
  });

  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const checkButton = dialog.getByRole("button", { name: "检测", exact: true });
  await checkButton.click();

  const status = dialog.getByRole("status").filter({ hasText: "平台限制了请求" });
  await expect(status).toHaveText("平台限制了请求，请在倒计时结束后重试。");
  await expect(status).toHaveClass(/muted-panel/);
  await expect(status.locator("span")).toHaveClass(/text-danger/);
  await expect(dialog.getByRole("button", { name: /下载 JSON/ })).toHaveCount(0);
  const waitingButton = dialog.getByRole("button", { name: "等待 04:52 后可检测" });
  await expect(waitingButton).toBeDisabled();
  await expect(waitingButton).toHaveCSS("height", "40px");
  await expect(waitingButton).toHaveCSS("width", "62px");
  await expect(waitingButton).toHaveText("04:52");

  if (process.env.API_RATE_LIMIT_PREVIEW_PATH) {
    await dialog.locator(".api-settings-body > section").last().screenshot({ path: process.env.API_RATE_LIMIT_PREVIEW_PATH });
  }
});

test("a rate-limited check removes a JSON download from the previous complete report", async ({ page }) => {
  await page.route("**/private/api/credentials", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ sources: [], manualSources: [] }) });
  });

  let probeCount = 0;
  await page.route("**/private/api/diagnostics/platform-capabilities", async (route) => {
    probeCount += 1;
    const limited = probeCount === 2;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: "2026-10-04T00:00:00.000Z",
        dataChangesCommitted: false,
        includesHoldingAmounts: false,
        checkedScopeCount: 56,
        checkedItemCount: limited ? 56 : 112,
        requestSafety: {
          requestsStarted: limited ? 8 : 38,
          requestLimit: 40,
          concurrencyLimit: 3,
          stopReason: limited ? "rate_limited" : null,
          ...(limited ? { retryAfterSeconds: 292 } : {}),
        },
        checks: [],
      }),
    });
  });

  await page.goto("/private?settings=api");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const checkButton = dialog.getByRole("button", { name: "检测", exact: true });
  await checkButton.click();
  const downloadButton = dialog.getByRole("button", { name: /下载 JSON/ });
  await expect(downloadButton).toBeVisible();

  await expect(checkButton).toBeVisible({ timeout: 5_000 });
  await checkButton.click();
  await expect(dialog.getByRole("status").filter({ hasText: "平台限制了请求" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /下载 JSON/ })).toHaveCount(0);
});

test("localhost rate-limit demo uses mock data without calling the diagnostics API", async ({ page }) => {
  let diagnosticsRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/private/api/diagnostics/platform-capabilities")) diagnosticsRequests += 1;
  });

  await page.goto("/private?settings=api&apiCheckScenario=rate-limited");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  await expect(dialog.getByText("本地演示模式：点击后显示模拟限流结果，不会连接交易所或修改数据。")).toHaveCount(0);
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "请在倒计时结束后重试" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "等待 04:52 后可检测" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: /下载 JSON/ })).toHaveCount(0);
  expect(diagnosticsRequests).toBe(0);
});

test("table skeleton stays visible while the initial holdings read is pending", async ({ page }, testInfo) => {
  let releaseHoldings;
  let holdingsIntercepted = false;
  const holdingsGate = new Promise((resolve) => { releaseHoldings = resolve; });

  await page.route("**/private/api/holdings**", async (route) => {
    holdingsIntercepted = true;
    await holdingsGate;
    await route.continue();
  });

  try {
    await page.goto("/private", { waitUntil: "domcontentloaded" });
    await expect.poll(() => holdingsIntercepted).toBe(true);

    const table = page.getByRole("table");
    await expect(table).toHaveAttribute("aria-busy", "true");
    await expect(table.locator(".skeleton-table-line").first()).toBeVisible();
    const aprSkeleton = table.locator("tbody tr").first().locator("td").nth(3);
    const aprAlignment = await aprSkeleton.evaluate((cell) => ({
      contentRight: cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight),
      placeholderRight: cell.querySelector(".skeleton-table-line").getBoundingClientRect().right,
    }));
    expect(aprAlignment.placeholderRight).toBeCloseTo(aprAlignment.contentRight, 0);
    const historyCell = table.locator("tbody tr").first().locator("td").last();
    const historySkeleton = historyCell.locator(".skeleton-block");
    const aprHeight = await aprSkeleton.locator(".skeleton-table-line").evaluate((line) => getComputedStyle(line).height);
    await expect(historySkeleton).toHaveCSS("width", aprHeight);
    await expect(historySkeleton).toHaveCSS("height", aprHeight);
    const historyBounds = await historyCell.boundingBox();
    const skeletonBounds = await historySkeleton.boundingBox();
    expect(skeletonBounds.x + skeletonBounds.width / 2).toBeCloseTo(historyBounds.x + historyBounds.width / 2, 0);
    const navRefresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });
    await expect(navRefresh).toBeVisible();
    await expect(navRefresh).toBeDisabled();
    await expect(navRefresh).not.toHaveAttribute("aria-busy", "true");
    await page.screenshot({ path: testInfo.outputPath("initial-navigation.png"), animations: "disabled" });

    releaseHoldings();
    await expect(table).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
    await expect(table.locator(".skeleton-table-line")).toHaveCount(0);
  } finally {
    releaseHoldings();
  }
});

test("the navigation refresh button shows the busy icon only during a manual refresh", async ({ page }, testInfo) => {
  let releaseRefresh;
  let refreshStarted = false;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  await page.route("**/private/api/products**", async (route) => {
    if (route.request().method() === "POST" && new URL(route.request().url()).searchParams.get("refresh") === "1") {
      refreshStarted = true;
      await refreshGate;
    }
    await route.continue();
  });
  try {
    await page.goto("/private");
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    const refresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });
    const icon = refresh.locator("svg");
    const idlePath = await icon.locator("path").getAttribute("d");
    const iconStyles = { width: "20px", height: "20px", "stroke-width": "1.7px", "stroke-linecap": "round" };
    for (const [property, value] of Object.entries(iconStyles)) await expect(icon).toHaveCSS(property, value);
    await expect(icon).toHaveCSS("animation-name", "none");
    await refresh.click();
    await expect.poll(() => refreshStarted).toBe(true);
    await expect(refresh).toBeDisabled();
    await expect(refresh).toHaveAttribute("aria-busy", "true");
    const noticeArc = page.locator('.sync-notice [data-icon="loading"] path');
    await expect(icon).toBeVisible();
    await expect(icon.locator("path")).toHaveAttribute("d", await noticeArc.getAttribute("d"));
    for (const [property, value] of Object.entries(iconStyles)) await expect(icon).toHaveCSS(property, value);
    await expect(icon).toHaveCSS("animation-name", "loading-spin");
    await expect(icon).toHaveCSS("animation-duration", "0.75s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(icon).toHaveCSS("animation-name", "none");
    await page.screenshot({ path: testInfo.outputPath("manual-refresh.png"), animations: "disabled" });
    releaseRefresh();
    await expect(refresh).toBeEnabled();
    await expect(icon.locator("path")).toHaveAttribute("d", idlePath);
  } finally {
    releaseRefresh();
  }
});

test("editing guards asset switching with an accessible, keyboard-dismissible dialog", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const editButton = page.getByRole("button", { name: "编辑持仓" });
  await expect(editButton).toBeEnabled();
  await editButton.focus();
  await page.keyboard.down("Enter");
  const saveButton = page.getByRole("button", { name: "保存持仓" });
  await expect(saveButton).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(saveButton).toBeFocused();

  await page.evaluate(() => {
    window.editDialogTransitions = [];
    document.addEventListener("transitionrun", (event) => {
      const target = event.target;
      const backdrop = target.closest(".modal-backdrop-motion");
      if (!backdrop?.querySelector(".modal-panel-compact")) return;
      const property = event.propertyName;
      if (target !== backdrop || property !== "opacity") return;
      const transition = target.getAnimations().find((animation) => animation.transitionProperty === property);
      window.editDialogTransitions.push({ property, duration: transition?.effect.getTiming().duration, inert: backdrop.inert });
    });
  });
  const transitions = () => page.evaluate(() => window.editDialogTransitions);
  const fades = (inert) => [{ property: "opacity", duration: 120, inert }];
  const assetButton = page.getByRole("button", { name: "USDC", exact: true });
  await assetButton.click();

  const dialog = page.getByRole("dialog", { name: "请先完成编辑" });
  await expect(dialog).toBeVisible();
  await expect.poll(transitions).toEqual(expect.arrayContaining(fades(false)));
  await expect(page.locator(".modal-backdrop-motion")).toHaveCSS("opacity", "1");
  await expect(dialog).toHaveCSS("opacity", "1");
  const closeButton = dialog.getByRole("button", { name: "关闭" });
  await expect(closeButton).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "保存并离开" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(assetButton).toBeFocused();
  await expect.poll(transitions).toEqual(expect.arrayContaining(fades(true)));
  await expect(page.locator(".modal-backdrop-motion")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await assetButton.click();
  await expect(dialog).toHaveCSS("transition-duration", "0s");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".modal-backdrop-motion")).toHaveCount(0);
  expect(await transitions()).toHaveLength(2);

  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑持仓" })).toBeVisible();
});

test("a very small holding keeps plain decimal text after the field loses focus", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  // The row text changes while typing, so tag the field once instead of re-filtering by its value.
  await page.locator("tr.product-row").filter({ hasText: "Binance Global" })
    .filter({ hasText: "持仓 40.00" }).getByLabel("USDT 产品持仓").evaluate((element) => { element.dataset.probe = "small-holding"; });
  const input = page.locator('[data-probe="small-holding"]');
  await input.fill("0.0000005");
  await input.blur();
  await expect(input).toHaveValue("0.0000005");
  await input.fill("0.00000001");
  await input.blur();
  await expect(input).toHaveValue("0.00000001");
});

test("a background poll that was already in flight does not overwrite holdings saved meanwhile", async ({ page }) => {
  let holdNext = false;
  let release;
  await page.clock.install();
  await page.route("**/private/api/holdings**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    if (new URL(route.request().url()).searchParams.get("preview") !== "1") return route.fulfill({ status: 403 });
    await route.fulfill({ json: { updatedAt: visualPreviewAt } });
  });
  await page.route("**/private/api/products**", async (route) => {
    if (route.request().method() !== "GET" || !holdNext) return route.continue();
    holdNext = false;
    const response = await route.fetch();
    await new Promise((resolve) => { release = resolve; });
    await route.fulfill({ response });
  });
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const manualRows = page.locator("tr.product-row").filter({ hasText: "Binance Global" });
  await expect(manualRows.filter({ hasText: "持仓 40.00" })).toHaveCount(1);

  // Let the 60 s background poll start and keep its response in flight.
  holdNext = true;
  await page.clock.runFor(61_000);
  await expect.poll(() => release !== undefined).toBe(true);

  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  await manualRows.filter({ hasText: "持仓 40.00" }).getByLabel("USDT 产品持仓").fill("41.25");
  await page.getByRole("button", { name: "保存持仓", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
  await expect(manualRows.filter({ hasText: "持仓 41.25" })).toHaveCount(1);

  release();
  await page.waitForTimeout(500);
  await expect(manualRows.filter({ hasText: "持仓 41.25" })).toHaveCount(1);
  await expect(manualRows.filter({ hasText: "持仓 40.00" })).toHaveCount(0);
});

test("both manual refresh entries confirm editing and only refresh after a successful save", async ({ page }) => {
  const requests = [];
  let releaseSave;
  const saveGate = new Promise((resolve) => { releaseSave = resolve; });
  const savedPayloads = [];

  await page.route("**/private/api/holdings**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    const preview = new URL(route.request().url()).searchParams.get("preview");
    if (preview !== "1") return route.fulfill({ status: 403 });
    savedPayloads.push(route.request().postDataJSON());
    requests.push("save");
    if (savedPayloads.length === 1) {
      await saveGate;
      return route.fulfill({ status: 503, json: { error: "模拟保存失败" } });
    }
    await route.fulfill({ json: { updatedAt: visualPreviewAt } });
  });
  await page.route("**/private/api/products**", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const params = new URL(route.request().url()).searchParams;
    if (params.get("preview") !== "1" || params.get("refresh") !== "1") return route.fulfill({ status: 403 });
    requests.push("refresh");
    await route.continue();
  });

  await page.goto("/private");
  const refresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });
  const inlineRefresh = page.locator(".sync-notice").getByRole("button", { name: "请手动刷新", exact: true });
  const dialog = page.getByRole("dialog", { name: "请先完成编辑" });
  const confirm = dialog.getByRole("button", { name: "保存并刷新", exact: true });
  const edit = page.getByRole("button", { name: "编辑持仓", exact: true });
  const manualRows = page.locator("tr.product-row").filter({ hasText: "Binance Global" });
  await edit.click();
  await manualRows.filter({ hasText: "持仓 40.00" }).getByLabel("USDT 产品持仓").fill("41.25");

  await expect(refresh).toBeEnabled();
  await expect(inlineRefresh).toBeEnabled();
  await refresh.click();
  await expect(dialog).toContainText("请先完成当前编辑，再手动刷新。");
  await expect(confirm).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(refresh).toBeFocused();
  // Focus handed back by the closing dialog is not a new interaction, and the pointer has not moved.
  await page.waitForTimeout(300);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  expect(requests).toEqual([]);

  try {
    await inlineRefresh.click();
    await expect(dialog).toContainText("请先完成当前编辑，再手动刷新。");
    await confirm.click();
    await expect(dialog.getByRole("button", { name: "保存中…" })).toBeDisabled();
    await expect.poll(() => requests).toEqual(["save"]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    releaseSave();
    await expect(dialog.getByRole("alert")).toContainText("保存失败");
    expect(requests).toEqual(["save"]);
    await confirm.click();
    await expect.poll(() => requests).toEqual(["save", "save", "refresh"]);
    await expect(dialog).toBeHidden();
    await expect(refresh).toBeEnabled();
    await expect(manualRows.filter({ hasText: "持仓 41.25" })).toHaveCount(1);
    for (const payload of savedPayloads) {
      expect(payload.holdings).toMatchObject({ "manual-preview-fixed": 41.25 });
    }

    await edit.click();
    await refresh.click();
    await confirm.click();
    await expect.poll(() => requests).toEqual(["save", "save", "refresh", "refresh"]);
    await expect(dialog).toBeHidden();
    await expect(edit).toBeVisible();
  } finally {
    releaseSave();
  }
});

test("local product history displays recorded events and clears the attention dot without writing remotely", async ({ page }) => {
  let historyWrites = 0;
  page.on("request", (request) => {
    if (request.url().includes("/private/api/product-history") && request.method() === "POST") historyWrites += 1;
  });

  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const productRow = page.getByRole("row").filter({ hasText: "Binance Global" }).filter({ hasText: "5.80%" });
  const historyButton = productRow.locator(".product-history-trigger");
  await expect(historyButton).toBeVisible();
  await expect(historyButton).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  await historyButton.click();

  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(dialog.getByText("首档年化利率下调")).toBeVisible();
  await expect(dialog.getByText("额度减少")).toBeVisible();
  await expect(historyButton).toHaveAccessibleName("查看变更记录");
  expect(historyWrites).toBe(0);
});

test("empty local product history opens directly in its stable empty state", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");

  const productRow = page.getByRole("row").filter({ hasText: "Binance Bahrain" });
  const historyButton = productRow.getByRole("button", { name: "查看变更记录" });
  // Keep the button clear of the sticky navigation during the initial layout transition.
  await historyButton.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await historyButton.click();

  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(dialog.getByText("暂无变更记录")).toBeVisible();
  await expect(dialog).toHaveCSS("width", "300px");
  await expect(dialog).toHaveCSS("border-color", "rgb(221, 226, 222)");
  await expect(dialog.getByRole("status")).toHaveCount(0);
  const emptyAlignment = await dialog.evaluate((popover) => {
    const state = popover.querySelector(".product-history-state");
    const empty = popover.querySelector(".product-history-empty");
    if (!state || !empty) throw new Error("History popover content missing");
    const stateRect = state.getBoundingClientRect();
    const emptyRect = empty.getBoundingClientRect();
    const headerRect = popover.querySelector(".product-history-header").getBoundingClientRect();
    return {
      stateHeight: stateRect.height,
      minimumHeight: Number.parseFloat(getComputedStyle(state).minHeight),
      centerOffset: Math.abs((stateRect.top + stateRect.height / 2) - (emptyRect.top + emptyRect.height / 2)),
      centerFromHeader: emptyRect.top + emptyRect.height / 2 - headerRect.bottom,
    };
  });
  expect(emptyAlignment.stateHeight).toBe(emptyAlignment.minimumHeight);
  expect(emptyAlignment.centerOffset).toBeCloseTo(2, 0);

  await dialog.getByText("暂无变更记录").click();
  await expect(dialog).toBeVisible();

  const singleEventRow = page.getByRole("row").filter({ hasText: "Bitget" }).filter({ hasText: "持仓 300.00" });
  await singleEventRow.getByRole("button", { name: /查看变更记录/ }).click();
  const singleEventDialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(singleEventDialog.getByText("持仓变化")).toBeVisible();
  await expect(singleEventDialog).toHaveCSS("width", "300px");
  const singleEventCenterFromHeader = await singleEventDialog.evaluate((popover) => {
    const header = popover.querySelector(".product-history-header");
    const copy = popover.querySelector(".product-history-event-copy");
    if (!header || !copy) throw new Error("Single history event missing");
    const headerRect = header.getBoundingClientRect();
    const copyRect = copy.getBoundingClientRect();
    return copyRect.top + copyRect.height / 2 - headerRect.bottom;
  });
  expect(Math.abs(singleEventCenterFromHeader - emptyAlignment.centerFromHeader)).toBeLessThan(1);

  await singleEventDialog.locator(".product-history-event-copy").click();
  // Clicking non-focusable content must not close after the shared hover-leave delay.
  await page.waitForTimeout(220);
  await expect(singleEventDialog).toBeVisible();
  await page.mouse.move(4, 4);
  await expect(singleEventDialog).toHaveCount(0);
});

test("history request starts during the hover-intent delay", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const productRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "8.80%" });
  const historyButton = productRow.getByRole("button", { name: "查看变更记录" });
  // Measure the hover response, not waiting for the initial product read or scrolling.
  await historyButton.scrollIntoViewIfNeeded();
  await expect(historyButton).toBeVisible();
  // Browser timestamps exclude locator preparation and assertion polling latency.
  await historyButton.evaluate((button) => {
    const timing = { startedAt: null, finishedAt: null };
    window.__historyHoverTiming = timing;
    button.addEventListener("mouseover", () => { timing.startedAt = performance.now(); }, { once: true });
    const observer = new MutationObserver(() => {
      if (timing.startedAt !== null && document.querySelector('[role="dialog"] .product-history-error')) {
        timing.finishedAt = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  });
  await historyButton.hover();

  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".product-history-loading")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "加载失败，点击重试" })).toBeVisible();
  // The preview loader takes 450ms. If it were started only when the dialog
  // opened (after the 200ms hover delay), the error would arrive around 650ms.
  const timing = await page.evaluate(() => window.__historyHoverTiming);
  expect(timing.startedAt).not.toBeNull();
  expect(timing.finishedAt).not.toBeNull();
  expect(timing.finishedAt - timing.startedAt).toBeLessThan(600);
});

test("history keyboard focus reaches retry, returns with Escape, and does not reopen", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  const productRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "8.80%" });
  const historyButton = productRow.getByRole("button", { name: "查看变更记录" });
  await historyButton.focus();

  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  const retry = dialog.getByRole("button", { name: "加载失败，点击重试" });
  await expect(dialog.getByRole("status")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(dialog).toBeFocused();
  await expect(retry).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(historyButton).toBeFocused();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(retry).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(dialog.locator(".product-history-event")).toHaveCount(3);
  await expect(dialog).toBeFocused();
  await page.mouse.move(4, 4);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(historyButton).toBeFocused();
  // Moving focus after Escape must not reopen the dismissed bubble.
  await page.keyboard.press("Tab");
  await expect(historyButton).not.toBeFocused();
  await expect(historyButton).toHaveAttribute("aria-expanded", "false");
});

test("history keyboard pagination stays usable and Tab leaves in page order", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  const productRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "6.00%" });
  const historyButton = productRow.getByRole("button", { name: "查看变更记录" });
  const nextPageControl = await historyButton.evaluate((button) => {
    const controls = [...document.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")]
      .filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
    const next = controls[controls.indexOf(button) + 1];
    if (!next) throw new Error("Expected a page control after the history trigger");
    next.setAttribute("data-keyboard-history-next", "true");
    return "[data-keyboard-history-next]";
  });
  await historyButton.focus();

  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  const more = dialog.getByRole("button", { name: "加载更早记录" });
  await expect(more).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(more).toBeFocused();
  await more.hover();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "加载中…" })).toBeDisabled();
  await page.mouse.move(4, 4);
  await expect(dialog.locator(".product-history-event")).toHaveCount(6);
  await expect(dialog).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator(nextPageControl)).toBeFocused();
  await expect(historyButton).toHaveAttribute("aria-expanded", "false");
});

test("mouse history remains transient when the pointer leaves during loading", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  const productRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "6.00%" });
  const historyButton = productRow.getByRole("button", { name: "查看变更记录" });
  await historyButton.hover();
  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  await dialog.getByRole("button", { name: "加载更早记录" }).click();
  await expect(dialog.getByRole("button", { name: "加载中…" })).toBeDisabled();
  await page.mouse.move(4, 4);
  await expect(historyButton).toHaveAttribute("aria-expanded", "false");
  await expect(dialog).toHaveCount(0);
});

test("three local Bybit USDT products separately preview history failure, pagination, and more-page failure", async ({ page }) => {
  await openFixedPrivatePreview(page, { width: 1280, height: 900 });
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();

  const initialFailureRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "8.80%" });
  await initialFailureRow.getByRole("button", { name: "查看变更记录" }).hover();
  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(dialog.locator(".product-history-loading")).toBeVisible();
  const loadingState = await dialog.locator(".product-history-state").boundingBox();
  expect(loadingState).not.toBeNull();

  const retry = dialog.getByRole("button", { name: "加载失败，点击重试" });
  await expect(retry).toBeVisible();
  const errorStyle = await retry.evaluate((button) => ({
    color: getComputedStyle(button).color,
    danger: getComputedStyle(document.documentElement).getPropertyValue("--danger-text").trim(),
    alignment: getComputedStyle(button).textAlign,
  }));
  const dangerRgb = errorStyle.danger.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  expect(dangerRgb).not.toBeNull();
  expect(errorStyle.color).toBe(`rgb(${parseInt(dangerRgb[1], 16)}, ${parseInt(dangerRgb[2], 16)}, ${parseInt(dangerRgb[3], 16)})`);
  expect(errorStyle.alignment).toBe("center");
  expect(await retry.evaluate((button) => getComputedStyle(button).marginTop)).toBe("4px");
  const errorAlignment = await dialog.evaluate((popover) => {
    const state = popover.querySelector(".product-history-state");
    const action = state?.querySelector(".product-history-state-action");
    if (!state || !action) throw new Error("Centered history error state missing");
    const stateRect = state.getBoundingClientRect();
    const actionRect = action.getBoundingClientRect();
    return {
      stateHeight: stateRect.height,
      centerOffset: Math.abs((stateRect.top + stateRect.height / 2) - (actionRect.top + actionRect.height / 2)),
    };
  });
  expect(errorAlignment.stateHeight).toBe(loadingState.height);
  expect(errorAlignment.centerOffset).toBeCloseTo(2, 0);
  await retry.click();
  const retryLoading = dialog.getByRole("button", { name: "加载中…" });
  await expect(retryLoading).toBeDisabled();
  // Read the transient loading style atomically before the 450ms preview settles.
  const retryStyle = await retryLoading.evaluate((button) => {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--danger-text").trim();
    const rgb = value.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
    if (!rgb) throw new Error("Unexpected danger color token");
    return {
      error: button.classList.contains("product-history-error"),
      loading: button.classList.contains("product-history-loading-state"),
      color: getComputedStyle(button).color,
      danger: `rgb(${parseInt(rgb[1], 16)}, ${parseInt(rgb[2], 16)}, ${parseInt(rgb[3], 16)})`,
    };
  });
  expect(retryStyle.error).toBe(false);
  expect(retryStyle.loading).toBe(true);
  expect(retryStyle.color).not.toBe(retryStyle.danger);
  await expect(dialog.locator(".product-history-loading")).toHaveCount(0);
  await expect(dialog.locator(".product-history-event")).toHaveCount(3);
  await expect(dialog.getByRole("button", { name: "加载更早记录" })).toHaveCount(0);

  // Keep each local fixture isolated: a hover bubble intentionally stays open
  // while the pointer is over its contents so its paging controls remain usable.
  await openFixedPrivatePreview(page, { width: 1280, height: 900 });
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  const paginationRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "6.00%" });
  await paginationRow.getByRole("button", { name: "查看变更记录" }).hover();
  const paginationDialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(paginationDialog.locator(".product-history-loading")).toBeVisible();
  await expect(paginationDialog.locator(".product-history-event")).toHaveCount(3);
  const more = paginationDialog.getByRole("button", { name: "加载更早记录" });
  expect(await more.evaluate((button) => getComputedStyle(button).textAlign)).toBe("center");
  expect(await more.evaluate((button) => getComputedStyle(button).marginTop)).toBe("12px");
  await more.click();
  const paginationLoading = paginationDialog.getByRole("button", { name: "加载中…" });
  await expect(paginationLoading).toBeDisabled();
  await expect(paginationDialog.locator(".product-history-loading")).toHaveCount(0);
  await expect(paginationDialog.locator(".product-history-event")).toHaveCount(6);
  await paginationRow.getByRole("button", { name: "查看变更记录" }).hover();
  await expect(paginationDialog.locator(".product-history-loading")).toHaveCount(0);
  await expect(paginationDialog.locator(".product-history-event")).toHaveCount(6);

  await openFixedPrivatePreview(page, { width: 1280, height: 900 });
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  const moreErrorRow = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "5.90%" });
  await moreErrorRow.getByRole("button", { name: "查看变更记录" }).hover();
  const moreErrorDialog = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(moreErrorDialog.locator(".product-history-event")).toHaveCount(3);
  await moreErrorDialog.getByRole("button", { name: "加载更早记录" }).click();
  await expect(moreErrorDialog.getByRole("button", { name: "加载中…" })).toBeDisabled();
  await expect(moreErrorDialog.locator(".product-history-loading")).toHaveCount(0);
  await expect(moreErrorDialog.getByRole("button", { name: "加载失败，点击重试" })).toBeVisible();
  await expect(moreErrorDialog.locator(".product-history-event")).toHaveCount(3);
  await moreErrorDialog.getByRole("button", { name: "加载失败，点击重试" }).click();
  await expect(moreErrorDialog.getByRole("button", { name: "加载中…" })).toBeDisabled();
  await expect(moreErrorDialog.locator(".product-history-loading")).toHaveCount(0);
  await expect(moreErrorDialog.locator(".product-history-event")).toHaveCount(6);
});

test("saving an edited holding submits only the local preview payload", async ({ page }) => {
  const savedPayloads = [];
  await interceptLocalPortfolioSave(page, savedPayloads);
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");

  await page.getByRole("button", { name: "编辑持仓" }).click();
  const productRow = page.locator("tr.product-row").filter({ hasText: "Binance Global" }).filter({ hasText: "持仓 40.00" });
  await expect(productRow.getByRole("combobox", { name: "平台", exact: true })).toHaveCSS("font-weight", "600");
  await productRow.getByLabel("USDT 产品持仓").fill("41.25");
  await page.getByRole("button", { name: "保存持仓" }).click();

  await expect(page.getByRole("button", { name: "编辑持仓" })).toBeVisible();
  expect(savedPayloads).toHaveLength(1);
  expect(savedPayloads[0].changedHoldingProductIds).toContain("manual-preview-fixed");
  expect(savedPayloads[0].holdings).toMatchObject({ "manual-preview-fixed": 41.25 });
});

test("removing a manual product confirms the copy and submits a local preview deletion", async ({ page }) => {
  const savedPayloads = [];
  await interceptLocalPortfolioSave(page, savedPayloads);
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "编辑持仓" }).click();

  const productRow = page.locator("tr.product-row").filter({ hasText: "Binance Global" }).filter({ hasText: "持仓 40.00" });
  await productRow.getByRole("button", { name: "移除产品" }).click();
  const dialog = page.getByRole("dialog", { name: "移除产品", exact: true });
  await expect(dialog).toHaveCSS("max-width", "480px");
  await expect(page.locator(".modal-backdrop")).toHaveCSS("background-color", "rgba(0, 0, 0, 0.44)");
  await expect(dialog).toContainText("移除该产品及其已保存的持仓和人工设置；产品变更记录仍会保留。");
  await dialog.getByRole("button", { name: "移除产品", exact: true }).click();
  await expect(productRow).toHaveCount(0);

  await page.getByRole("button", { name: "保存持仓" }).click();
  await expect(page.getByRole("button", { name: "编辑持仓" })).toBeVisible();
  expect(savedPayloads).toHaveLength(1);
  expect(savedPayloads[0].deletedManualProductIds).toContain("manual-preview-fixed");
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`settled signed-out page matches the ${viewport.name} visual baseline`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "主导航" });
    const calculator = await nav.getByRole("button", { name: "收益试算", exact: true }).boundingBox();
    const login = await nav.getByRole("button", { name: "登录", exact: true }).boundingBox();
    expect(login.x - calculator.x - calculator.width).toBeCloseTo(8, 0);
    const notice = page.locator(".sync-notice");
    await expect(notice.locator("p")).toHaveText(publicNoticeText);
    await expect(notice.locator('[data-icon="bell"]')).toBeVisible();
    await expect(notice).toHaveCSS("padding", "8px 4px");
    await expect(page.locator(".dashboard-content")).toHaveCSS("padding-block", "4px 0px");
    await waitForVisualAssets(page);
    await expect(page).toHaveScreenshot(`public-settled-${viewport.name}.png`, {
      fullPage: true,
      animations: "disabled",
      caret: "hide",
    });
  });

  test(`settled private page and editing match the ${viewport.name} full-page baselines`, async ({ page }) => {
    if (viewport.name === "mobile") await page.emulateMedia({ reducedMotion: "reduce" });
    for (const asset of ["USDT", "USDC", "USDGO", "BTC"]) {
      await openFixedPrivatePreview(page, viewport, asset);
      await expect(page.getByRole("heading", { name: `${asset} 持仓` })).toBeVisible();
      if (viewport.name === "mobile") {
        // Chromium's full-page capture can briefly resize to 1px and scroll the tab strip.
        // Set the full height explicitly while keeping the mobile width for the screenshot.
        const height = await page.locator("html").evaluate((element) => element.scrollHeight);
        await page.setViewportSize({ width: viewport.width, height });
        const strip = page.locator(".asset-switch");
        await expect(strip).toHaveAttribute("data-slider-ready", "true");
        await strip.evaluate(async (strip, atEnd) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          strip.scrollLeft = atEnd ? strip.scrollWidth : 0;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, asset === "BTC");
      }
      await expect(page).toHaveScreenshot(`private-settled-${asset.toLowerCase()}-${viewport.name}.png`, {
        fullPage: viewport.name !== "mobile", animations: "disabled", caret: "hide",
      });
    }
    if (viewport.name === "mobile") {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }

    await page.getByRole("button", { name: "USDT", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
    const holdingsCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "USDT 持仓" }) });
    await expect(holdingsCard).toHaveCSS("border-radius", "20px");
    await expect(page.locator(".metrics-panel")).toHaveCSS("border-radius", "20px");
    await expect(holdingsCard).toHaveCSS("box-shadow", "none");
    const editButton = page.getByRole("button", { name: "编辑持仓" });
    await expect(editButton).toHaveClass(/button-secondary/);
    const buttonRight = await editButton.evaluate((button) => button.getBoundingClientRect().right);
    await holdingsCard.evaluate((card) => {
      window.editTransitions = {};
      card.addEventListener("transitionstart", (event) => {
        const target = event.target;
        const property = event.propertyName;
        if (!card.classList.contains("card-editing")) return;
        const relevant = (target === card && property === "box-shadow")
          || (target.matches(".table-toolbar-actions > .button-primary") && property === "background-color")
          || (target.matches(".table-toolbar-actions > .button-secondary") && property === "opacity");
        if (!relevant) return;
        const transition = target.getAnimations().find((animation) => animation.transitionProperty === property);
        window.editTransitions[target === card ? "card" : target.textContent] = {
          duration: transition?.effect.getTiming().duration,
          start: event.timeStamp,
        };
      });
    });
    await editButton.click();
    const saveButton = page.getByRole("button", { name: "保存持仓" });
    const duration = { duration: 160 };
    await expect.poll(() => page.evaluate(() => window.editTransitions)).toMatchObject({
      card: duration, 保存持仓: duration, 取消: duration, 添加产品: duration,
    });
    const transitionStarts = await page.evaluate(() => Object.values(window.editTransitions).map(({ start }) => start));
    expect(Math.max(...transitionStarts) - Math.min(...transitionStarts)).toBeLessThan(17);
    expect(await saveButton.evaluate((button) => button.getBoundingClientRect().right)).toBeCloseTo(buttonRight, 1);
    await expect(page.getByRole("button", { name: "取消" }).first()).toBeVisible();
    await expect(holdingsCard).toHaveCSS("box-shadow", "rgba(16, 46, 37, 0.12) 0px 2px 16px 0px");
    await expect(holdingsCard).toHaveCSS("transition-duration", "0.16s");
    await expect(holdingsCard.locator(".table-toolbar-actions")).toHaveCSS("animation-name", "none");
    await expect(page.locator(".metrics-panel")).toHaveCSS("box-shadow", "none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page).toHaveScreenshot(`private-editing-${viewport.name}.png`, {
      fullPage: true, animations: "disabled", caret: "hide",
    });
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(holdingsCard).toHaveCSS("box-shadow", "none");
    await expect(holdingsCard).toHaveCSS("transition-duration", "0.16s");
    await page.getByRole("button", { name: "BTC", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "BTC 持仓" })).toBeVisible();
    await page.getByRole("button", { name: "编辑持仓" }).click();
    const title = page.getByRole("heading", { name: "BTC 持仓" }).locator(".text-tooltip-trigger");
    const titleColor = "rgb(24, 32, 29)";
    await expect(title).toHaveCSS("text-decoration-style", "dashed");
    await expect(title).toHaveCSS("color", titleColor);
    await expect(title).toHaveCSS("text-decoration-color", titleColor);
    await title.hover();
    await expect(page.getByRole("dialog", { name: "BTC 持仓" })).toHaveText("仅展示高于门槛（6%）、手动添加或有持仓的产品，了解更多");
    await expect(title).toHaveCSS("color", titleColor);
    await expect(title).toHaveCSS("text-decoration-color", titleColor);
    await expect(holdingsCard.getByRole("button", { name: "配置数据源" })).toHaveCount(0);
  });

  test(`private empty and sync-status pages match the ${viewport.name} full-page baselines`, async ({ page }) => {
    for (const scenario of ["empty", "partial", "error", "syncing"]) {
      await page.clock.setFixedTime(new Date(visualPreviewAt));
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/private?previewAt=${encodeURIComponent(visualPreviewAt)}&syncScenario=${scenario}`);
      await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
      await waitForVisualAssets(page);
      await expect(page).toHaveScreenshot(`private-${scenario}-${viewport.name}.png`, {
        fullPage: true, animations: "disabled", caret: "hide",
      });
    }
  });

  test(`private settings and history match the ${viewport.name} visual baselines`, async ({ page }) => {
    await page.route("**/private/api/credentials", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      const sources = data.sources.map((source) => ({ ...source, configured: false }));
      await route.fulfill({ response, json: { ...data, sources } });
    });
    await openFixedPrivatePreview(page, viewport);
    await page.locator(".action-menu-trigger").click();
    await page.getByRole("button", { name: "数据源设置" }).click();
    const dialog = page.getByRole("dialog", { name: "数据源设置" });
    await expect(dialog).toHaveCSS("transition-duration", "0.12s");
    await expect(dialog).toHaveCSS("box-shadow", "rgba(16, 46, 37, 0.08) 0px 4px 12px 0px");
    await expect(dialog).toHaveCSS("border-top-left-radius", "16px");
    await expect(dialog).toHaveCSS("border-top-right-radius", "16px");
    await expect(dialog).toHaveCSS("border-bottom-left-radius", viewport.name === "mobile" ? "0px" : "16px");
    await expect(dialog.locator(".api-connection-list").first()).toHaveCSS("border-radius", "16px");
    await expect(dialog.locator(".api-connection-list").first().locator(".api-connection-row")).toHaveCount(9);
    await waitForVisualAssets(page);
    const platformLogos = dialog.locator("img.account-badge");
    await expect(dialog).toHaveCSS("width", viewport.name === "desktop" ? "672px" : "375px");
    await expect(dialog).toHaveCSS("transform", "none");
    if (viewport.name === "mobile") {
      const bounds = await dialog.boundingBox();
      expect(bounds.y).toBeGreaterThanOrEqual(16);
      expect(bounds.y + bounds.height).toBeCloseTo(viewport.height, 0);
    }
    await expect(dialog.getByText("Binance Global", { exact: true })).toHaveCSS("font-size", "14px");
    await expect(dialog.getByText("Bitget Wallet", { exact: true })).toHaveCSS("font-size", "14px");
    await expect(dialog.locator(".api-connection-row").first()).toHaveCSS("padding-block", "20px");
    await expect(platformLogos.first()).toHaveCSS("width", "40px");
    await expect(platformLogos).toHaveCount(11);
    await expect(platformLogos.first()).toHaveCSS("border-radius", "12px");
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator(".modal-backdrop")).toHaveCSS("background-color", "rgba(0, 0, 0, 0.44)");
    expect(await platformLogos.evaluateAll((images) => images.every((image) => image.complete
      && image.naturalWidth === 132 && image.naturalHeight === 132
      && new URL(image.currentSrc).origin === location.origin
      && image.getBoundingClientRect().width === 40 && image.getBoundingClientRect().height === 40))).toBe(true);
    await expect(dialog.locator(".api-connection-row").filter({ hasText: "Bybit EU" }).locator(".account-badge")).toHaveAttribute("src", "/platforms/bybit-eu.webp");
    await expect.soft(page).toHaveScreenshot(`private-settings-top-${viewport.name}.png`, {
      animations: "disabled", caret: "hide",
    });
    await dialog.locator(".api-settings-body").evaluate((body) => { body.scrollTop = body.scrollHeight; });
    await expect.soft(page).toHaveScreenshot(`private-settings-bottom-${viewport.name}.png`, {
      animations: "disabled", caret: "hide",
    });
    await dialog.getByRole("button", { name: "关闭" }).click();

    const historyRow = page.locator("tr.product-row").filter({ hasText: "Binance Global" })
      .filter({ hasText: "持仓 650.00 / 额度 300" });
    const historyTrigger = historyRow.getByRole("button", { name: "查看变更记录" });
    await expect(historyTrigger).toHaveCSS("border-radius", "8px");
    await historyTrigger.click();
    await expect(page.getByRole("dialog", { name: "产品变更记录" })).toBeVisible();
    await expect.soft(page).toHaveScreenshot(`private-history-${viewport.name}.png`, {
      animations: "disabled", caret: "hide",
    });
  });

  test(`initial loading layout matches the ${viewport.name} visual baseline`, async ({ page }) => {
    let releaseRequests;
    let holdingsIntercepted = false;
    let productsIntercepted = false;
    const requestGate = new Promise((resolve) => { releaseRequests = resolve; });

    await page.route("**/private/api/holdings**", async (route) => {
      if (route.request().method() === "GET") {
        holdingsIntercepted = true;
        await requestGate;
      }
      await route.continue();
    });
    await page.route("**/private/api/products**", async (route) => {
      if (route.request().method() === "GET") {
        productsIntercepted = true;
        await requestGate;
      }
      await route.continue();
    });

    try {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/private", { waitUntil: "domcontentloaded" });
      await expect.poll(() => holdingsIntercepted && productsIntercepted).toBe(true);
      await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "true");
      await expect(page.locator(".metrics-panel .skeleton-value").first()).toHaveCSS("margin-top", "8px");
      await waitForVisualAssets(page);
      await expect(page).toHaveScreenshot(`private-loading-${viewport.name}.png`, {
        animations: "disabled",
        caret: "hide",
      });
    } finally {
      releaseRequests();
    }
  });
}

test("mobile layout keeps BTC fully visible on direct and history navigation without page-level overflow", async ({ page }) => {
  await page.setViewportSize({ width: 603, height: 812 });
  await page.goto("/private");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  await expect(page.getByRole("button", { name: "USDT", exact: true })).toBeVisible();

  const strip = page.locator(".asset-switch");
  const firstTab = strip.getByRole("button", { name: "USDT", exact: true });
  const btcTab = strip.getByRole("button", { name: "BTC", exact: true });
  const brand = page.getByRole("navigation").locator(".brand-lockup");
  for (const width of [603, 418, 375, 360, 320]) {
    await page.setViewportSize({ width, height: 812 });
    expect(await strip.boundingBox()).toMatchObject({ x: 0, width });
    expect((await firstTab.boundingBox()).x).toBeCloseTo((await brand.boundingBox()).x, 0);
    if (width >= 418) await expect(btcTab).toBeInViewport({ ratio: 0.99 });
    else {
      await strip.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
      const last = await btcTab.boundingBox();
      expect(width - last.x - last.width).toBeCloseTo(24, 0);
      expect((await firstTab.boundingBox()).x).toBeLessThan(24);
      await strip.evaluate((element) => { element.scrollLeft = 0; });
    }
  }

  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));

  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body).toBeLessThanOrEqual(widths.viewport);

  const expectBtcTab = async () => {
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await expect(btcTab).toHaveAttribute("aria-current", "page");
    // Scroll offsets round to CSS pixels while the tab width can be fractional.
    await expect.poll(() => btcTab.evaluate((tab) => {
      const bounds = tab.parentElement.getBoundingClientRect();
      const button = tab.getBoundingClientRect();
      return bounds.right - button.right;
    })).toBeCloseTo(24, 0);
  };
  const hideEndOfStrip = async () => {
    await strip.evaluate((element) => { element.scrollLeft = 0; });
    await expect(btcTab).not.toBeInViewport({ ratio: 0.99 });
  };
  await page.goto("/private?asset=BTC");
  await expectBtcTab();
  await hideEndOfStrip();
  await page.goto("/");
  await page.goBack();
  await expectBtcTab();
  await hideEndOfStrip();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  await page.goForward();
  await expectBtcTab();
});

test("table fits the effective APR and keeps uniform spacing at desktop and mobile widths", async ({ page }) => {
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("preview") !== "1") return route.continue();
    const response = await route.fetch();
    const payload = await response.json();
    for (const [id, apr] of [["bn-g-usdt", 99.99], ["bn-bh-usdt", 12345.67]]) {
      for (const tier of payload.products.find((product) => product.id === id).tiers) tier.apr = apr;
    }
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/private");
  const table = page.getByRole("table");
  await expect(table).toHaveAttribute("aria-busy", "false", { timeout: 10_000 });
  await expect(table.locator("thead")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(table.locator(".product-cell").first()).toHaveCSS("padding-block", "32px");
  await expect(table.locator(".account-badge").first()).toHaveCSS("width", "40px");
  await expect(table.locator(".account-badge").first()).toHaveCSS("border-radius", "12px");
  for (const value of ["99.99%", "12345.67%"]) {
    await expect(table.locator("td:nth-child(4)").filter({ hasText: value })).toHaveText(value);
  }
  await waitForVisualAssets(page);
  for (const width of [375, 864, 1023, 1024, 1063, 1081, 1082, 1220, 1280, 1418, 1740]) {
    await page.setViewportSize({ width, height: 842 });
    const layout = await page.locator(".product-table").evaluate((table) => {
      const headers = Array.from(table.querySelectorAll("thead th"));
      const rows = table.querySelectorAll("tbody tr.product-row");
      const cells = Array.from(rows[0].cells);
      const divider = getComputedStyle(rows[0]);
      const button = cells[4].querySelector(".product-history-trigger").getBoundingClientRect();
      const effectiveCells = [headers[3], ...Array.from(rows, (row) => row.cells[3])];
      const effectiveTextFits = effectiveCells.every((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const text = range.getBoundingClientRect();
        const box = cell.getBoundingClientRect();
        const style = getComputedStyle(cell);
        return text.height <= parseFloat(style.lineHeight) + 1
          && text.left >= box.left + parseFloat(style.paddingLeft) - 0.5
          && text.right <= box.right - parseFloat(style.paddingRight) + 0.5;
      });
      return {
        tableWidth: table.getBoundingClientRect().width,
        availableWidth: table.parentElement.clientWidth,
        widths: headers.map((header) => header.getBoundingClientRect().width),
        headerPadding: headers.map((header) => getComputedStyle(header).paddingBlock),
        padding: [...headers, ...cells].map((cell) => [getComputedStyle(cell).paddingLeft, getComputedStyle(cell).paddingRight]),
        dividerSize: divider.backgroundSize,
        dividerPosition: divider.backgroundPosition,
        lastDivider: getComputedStyle(rows[rows.length - 1]).backgroundImage,
        button: [button.width, button.height],
        effectiveTextFits,
        scrolls: table.parentElement.scrollWidth > table.parentElement.clientWidth,
      };
    });
    if (width >= 1024) {
      expect(layout.widths[0]).toBeCloseTo(Math.max(220, layout.tableWidth * 0.21), 0);
      expect(layout.widths[1]).toBeCloseTo(layout.widths[2], 0);
    } else {
      expect(layout.widths[0]).toBeCloseTo(layout.tableWidth * 0.22, 0);
      expect(layout.widths[1]).toBeCloseTo(layout.tableWidth * 0.285, 0);
    }
    expect(layout.widths[3]).toBeGreaterThan(124);
    expect(layout.widths[4]).toBeCloseTo(104, 0);
    expect(layout.headerPadding).toEqual(Array(5).fill("16px 8px"));
    expect(layout.padding.every(([left, right]) => left === "32px" && right === "32px")).toBe(true);
    expect(layout.dividerSize).toBe("calc(100% - 64px) 0.5px");
    expect(layout.dividerPosition).toBe("50% 100%");
    expect(layout.lastDivider).toBe("none");
    expect(layout.button).toEqual([32, 32]);
    expect(layout.effectiveTextFits).toBe(true);
    expect(layout.tableWidth).toBeCloseTo(Math.max(layout.availableWidth, 1000), 0);
    expect(layout.scrolls).toBe(layout.availableWidth < 1000);
    if (width === 1081 || width === 1082) expect(layout.scrolls).toBe(width === 1081);
  }
  await page.getByRole("button", { name: "USDGO", exact: true }).click();
  await expect(page.getByRole("heading", { name: "USDGO 持仓" })).toBeVisible();
  const header = table.getByRole("columnheader", { name: "有效利率" });
  expect((await header.boundingBox()).width).toBeCloseTo(120, 0);
});

test("purchase dates keep the field label on one line and wrap the maturity note when needed", async ({ page }) => {
  await page.setViewportSize({ width: 1001, height: 950 });
  await page.goto("/");
  await waitForVisualAssets(page);
  const fact = page.getByRole("row").filter({ hasText: "Bybit Global" }).locator(".product-fact").filter({ hasText: "买入日期" });
  const label = fact.getByText("买入日期", { exact: true });
  const value = fact.locator(".product-fact-value");
  const date = value.locator(".product-fact-dates > span").first();
  const note = value.locator(".product-fact-note");
  for (const width of [1001, 1500]) {
    await page.setViewportSize({ width, height: 950 });
    const [labelBox, dateBox, noteBox, valueBox] = await Promise.all([label, date, note, value].map((part) => part.boundingBox()));
    expect(labelBox.height).toBe(16);
    expect(noteBox.height).toBe(16);
    expect(valueBox.x - labelBox.x - labelBox.width).toBeGreaterThanOrEqual(11.5);
    if (width === 1001) expect(noteBox.y).toBeGreaterThan(dateBox.y + 8);
    else expect(Math.abs(noteBox.y - dateBox.y)).toBeLessThanOrEqual(2);
  }
});

test("platform, product, and holding content fit at desktop and mobile widths", async ({ page }) => {
  for (const width of [375, 980, 1220, 1280, 1418]) {
    await page.setViewportSize({ width, height: 842 });
    await page.goto("/private");
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    for (const editing of [false, true]) {
      if (editing) await page.getByRole("button", { name: "编辑持仓" }).click();
      if (width === 1418) {
        const platform = page.getByRole("table").getByText("Binance Bahrain", { exact: true }).first();
        await expect(platform).toHaveCSS("height", "20px");
      }
      const overlaps = await page.locator(".product-cell:first-child > .flex, .product-rate-headline, .product-fact, .manual-field").evaluateAll((rows) => rows.flatMap((row) => {
        const items = Array.from(row.children).filter((item) => {
          const style = getComputedStyle(item);
          return style.display !== "none" && item.getBoundingClientRect().width > 0;
        });
        if (items.length < 2) return [];
        const first = items[0].getBoundingClientRect();
        const last = items[1].getBoundingClientRect();
        const cell = row.closest("td").getBoundingClientRect();
        return first.right > last.left + 1 || last.right > cell.right + 1
          ? [{ label: row.textContent.trim(), firstRight: first.right, lastLeft: last.left, lastRight: last.right, cellRight: cell.right }]
          : [];
      }));
      expect(overlaps, `${width}px ${editing ? "editing" : "view"}`).toEqual([]);
      const holdingOverflow = await page.locator(".holding-column").evaluateAll((columns) => columns.flatMap((column) => {
        const cell = column.closest("td");
        const contentRight = cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight);
        const items = [column, ...column.querySelectorAll(".holding-summary-head, .holding-summary-note, .holding-editor")];
        return items.flatMap((item) => item.getBoundingClientRect().right > contentRight + 1 || item.scrollWidth > item.clientWidth + 1
          ? [{ text: item.textContent.trim(), className: item.className }]
          : []);
      }));
      expect(holdingOverflow, `${width}px ${editing ? "editing" : "view"}`).toEqual([]);
    }
  }
});

test("logout submits a same-origin POST from the menu and returns to the public page", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.locator(".action-menu-trigger").click();
  const requestPromise = page.waitForRequest((request) => new URL(request.url()).pathname === "/logout"
    && request.method() === "POST");
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  const request = await requestPromise;
  const headers = await request.allHeaders();
  expect(headers.origin).toBe("http://localhost:3000");
  await expect(page).toHaveURL("http://localhost:3000/");
  await expect(page.locator(".sync-notice p")).toHaveText(publicNoticeText);
});

test("a failed logout keeps the private page available and permits retry", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.route("**/logout", (route) => route.fulfill({ status: 503, body: "Synthetic logout failure" }));
  await page.locator(".action-menu-trigger").click();
  const logout = page.getByRole("button", { name: "退出登录", exact: true });
  await logout.click();
  await expect(page.getByRole("status").filter({ hasText: "退出失败，请重试。" })).toBeVisible();
  await expect(logout).toBeEnabled();
  await expect(page).toHaveURL("http://localhost:3000/private");
  await page.unroute("**/logout");
  await logout.click();
  await expect(page).toHaveURL("http://localhost:3000/");
  await expect(page.locator(".sync-notice p")).toHaveText(publicNoticeText);
});

test("product threshold is available through the holdings hint and applies after saving", async ({ page }) => {
  await page.goto("/private?syncScenario=product-threshold");
  const title = page.getByRole("button", { name: "USDT 持仓", exact: true });
  const boundary = page.locator('[data-product-row-id="preview-apr-five"]');
  await expect(page.locator('[data-product-row-id="preview-apr-six"]')).toBeVisible();
  await expect(boundary).toHaveCount(0);
  await title.hover();
  await expect(title).toHaveCSS("cursor", "default");
  const hint = page.getByRole("dialog", { name: "USDT 持仓" });
  await expect(hint).toHaveText("仅展示高于门槛（6%）、手动添加或有持仓的产品，了解更多");
  const learnMore = hint.getByRole("button", { name: "了解更多" });
  await expect(learnMore).toHaveCSS("cursor", "pointer");
  await learnMore.click();

  const settings = page.getByRole("dialog", { name: "利率门槛设置" });
  const threshold = settings.getByRole("spinbutton", { name: "最低年化利率（APR）", exact: true });
  await expect(threshold).toHaveValue("6");
  await expect(threshold).toHaveAccessibleDescription("%");
  const heading = settings.getByRole("heading", { name: "最低年化利率（APR）", exact: true });
  await expect(heading).toHaveCSS("font-size", "14px");
  await expect(heading).toHaveCSS("font-weight", "600");
  await heading.getByText("最低年化利率（APR）").click();
  await expect(threshold).toBeFocused();
  await expect(threshold).toHaveCSS("outline-style", "none");
  await expect(settings.locator(".settings-input")).toHaveCSS("box-shadow", "rgba(82, 125, 95, 0.36) 0px 0px 0px 3px");
  const description = settings.getByText("此门槛用于持仓表格的产品展示、变更历史提醒、计算剩余高息额度、以及新资金分配计算器的默认筛选等。平台默认显示 APR，APY 会被换算成 APR 显示。", { exact: true });
  await expect(description).toHaveCSS("font-size", "12px");
  await expect(settings.getByText("只有高于门槛的 API 活期或定期产品才会出现在持仓表格中；手动添加的产品不受该限制，有持仓的产品（USDC/USDT/USDGO>0.01，BTC 不限最小持仓）不受该限制。", { exact: true })).toBeVisible();
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  await page.route((url) => url.pathname === "/private/api/products"
    && url.searchParams.get("refresh") === "1" && url.searchParams.get("productThreshold") === "5", async (route) => {
    await refreshGate;
    return route.continue();
  }, { times: 1 });
  await threshold.fill("5");
  const notice = page.locator(".sync-notice");
  try {
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(notice).toHaveText("新的利率门槛正在生效，数据即将更新...");
    await expect(notice.locator('[data-icon="loading"]')).toBeVisible();
    await expect(page.getByText(/今日数据正在更新中|正在刷新，更新后应用/)).toHaveCount(0);
  } finally {
    releaseRefresh();
  }
  await expect(settings).toBeHidden();
  await expect(boundary).toBeVisible();
  await expect(notice).toContainText("当前数据截至");
  await expect(boundary.locator(".status-chip-highlight")).toHaveText("5.00%");
  await expect(boundary.locator(".product-history-dot")).toHaveCount(0);
  await title.hover();
  await expect(hint).toHaveText("仅展示高于门槛（5%）、手动添加或有持仓的产品，了解更多");
  await page.getByText("剩余高息额度", { exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("年化利率 ≥ 5% 的各产品剩余额度");
  await page.getByRole("button", { name: "收益试算", exact: true }).click();
  const calculator = page.getByRole("dialog", { name: "新资金分配计算器" });
  await expect(calculator.getByRole("checkbox", { name: "年化利率 ≥ 5%" })).toBeChecked();

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(boundary).toBeVisible();
  await page.getByLabel("更多操作").click();
  await page.getByRole("button", { name: "利率门槛设置" }).click();
  await expect(threshold).toHaveValue("5");
  await threshold.fill("6");
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(boundary).toHaveCount(0);
  await expect(page.locator('[data-product-row-id="preview-below-threshold-held"]')).toBeVisible();
});

test("a saved threshold the data does not use is applied once and then reported until it takes effect", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("stable-earn:local-preview:product-threshold", "5"));
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshRequests = 0;
  const isProductsRequest = (url) => url.pathname === "/private/api/products";
  // 服务器一直返回按 6% 筛选的数据。
  await page.route(isProductsRequest, async (route) => {
    if (new URL(route.request().url()).searchParams.get("refresh") === "1") {
      refreshRequests += 1;
      await refreshGate;
    }
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), productThreshold: 6 } });
  });
  await page.goto("/private?syncScenario=product-threshold");
  const notice = page.locator(".sync-notice");
  const settings = page.getByRole("dialog", { name: "利率门槛设置" });
  const threshold = settings.getByRole("spinbutton", { name: "最低年化利率（APR）", exact: true });
  const status = settings.getByRole("status");
  const openSettings = async () => {
    await page.getByLabel("更多操作").click();
    await page.getByRole("button", { name: "利率门槛设置", exact: true }).click();
  };
  try {
    await expect(notice).toHaveText("新的利率门槛正在生效，数据即将更新...");
    await openSettings();
    await expect(status).toHaveText("新的利率门槛正在生效，目前仍使用 6%。");
    await expect(threshold).toBeDisabled();
    await expect(threshold).toHaveValue("5");
    await expect(settings.getByRole("button", { name: "关闭", exact: true }).last()).toBeVisible();
    await expect(settings.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
  } finally {
    releaseRefresh();
  }
  await expect(status).toHaveText("新的利率门槛未生效，目前仍使用 6%。请手动刷新。");
  await expect(status.locator(".text-danger")).toHaveCSS("font-weight", "600");
  await expect(threshold).toBeEnabled();
  await settings.getByRole("button", { name: "取消", exact: true }).click();
  // 这个样例本身还带平台失败，平台提示与“未生效”并列保留。
  await expect(notice).toContainText("新的利率门槛未生效，Bybit Global 定期产品 API 暂不可用");
  await expect(notice.getByRole("button", { name: "请手动刷新", exact: true })).toBeVisible();
  await expect(notice.locator('[data-icon="bell"]')).toBeVisible();
  expect(refreshRequests).toBe(1);

  await page.unroute(isProductsRequest);
  await notice.getByRole("button", { name: "请手动刷新", exact: true }).click();
  await expect(notice).not.toContainText("利率门槛");
  await openSettings();
  await expect(status).toHaveCount(0);
  await expect(threshold).toHaveValue("5");
});

test("both product threshold entrances protect the holdings draft before opening settings", async ({ page }) => {
  const savedHoldings = [];
  await page.route("**/private/api/holdings**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    savedHoldings.push(route.request().postDataJSON().holdings);
    if (savedHoldings.length === 1) return route.fulfill({ status: 503, json: { error: "模拟保存失败" } });
    return route.fulfill({ json: { updatedAt: visualPreviewAt } });
  });
  await page.goto("/private?syncScenario=product-threshold");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  const row = page.locator('[data-product-row-id="manual-preview-fixed"]');
  const holding = row.getByLabel("USDT 产品持仓");
  await holding.fill("41.25");

  const confirmation = page.getByRole("dialog", { name: "请先完成编辑" });
  const settings = page.getByRole("dialog", { name: "利率门槛设置" });
  const saveAndContinue = confirmation.getByRole("button", { name: "保存并继续", exact: true });
  const holdingsTitle = page.getByRole("button", { name: "USDT 持仓", exact: true });
  await holdingsTitle.click();
  await page.getByRole("button", { name: "了解更多", exact: true }).click();
  await expect(confirmation).toContainText("请先完成当前编辑，再修改利率门槛。");
  await expect(settings).toHaveCount(0);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(holdingsTitle).toBeFocused();
  await expect(holding).toHaveValue("41.25");
  expect(savedHoldings).toEqual([]);

  const menu = page.getByLabel("更多操作");
  await menu.click();
  await page.getByRole("button", { name: "利率门槛设置", exact: true }).click();
  await expect(confirmation).toBeVisible();
  await saveAndContinue.click();
  await expect(confirmation.getByRole("alert")).toContainText("保存失败");
  await expect(settings).toHaveCount(0);
  await expect(holding).toHaveValue("41.25");
  await saveAndContinue.click();
  await expect(settings.getByRole("spinbutton", { name: "最低年化利率（APR）", exact: true })).toBeEnabled();
  await expect(confirmation).toHaveCount(0);
  await expect(row).toContainText("持仓 41.25");
  expect(savedHoldings).toEqual([{ "manual-preview-fixed": 41.25 }, { "manual-preview-fixed": 41.25 }]);
  await settings.getByRole("button", { name: "取消", exact: true }).click();
  await expect(menu).toBeFocused();
});

test("the keyboard can reach the holdings hint action and return from settings", async ({ page }) => {
  await page.goto("/private?syncScenario=product-threshold");
  const title = page.getByRole("button", { name: "USDT 持仓", exact: true });
  await title.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "了解更多" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "利率门槛设置" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(title).toBeFocused();
  await expect(page.getByRole("dialog", { name: "USDT 持仓" })).toBeHidden();
});
