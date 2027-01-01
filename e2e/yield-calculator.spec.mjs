import { expect, test } from "@playwright/test";

const previewAt = "2026-10-06T10:00:00.000Z";
const calculatorButton = (page) => page.getByRole("navigation").getByRole("button", { name: "收益试算", exact: true });
const calculatorTitle = "新资金分配计算器";
const calculator = (page) => page.getByRole("dialog", { name: calculatorTitle, exact: true });
const calculatorBackdrop = (page) => page.locator(".modal-backdrop").filter({ has: page.locator(".yield-calculator") });
const amountInput = (dialog) => dialog.getByRole("textbox", { name: /金额/ });
const allocationRows = (dialog) => dialog.getByRole("table", { name: "分配明细" }).locator("tbody tr");
const resultSummary = (dialog) => dialog.locator(".yield-result-summary");

const textLeft = (locator) => locator.evaluate((element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().left;
});

async function pauseCalculatorExit(page) {
  // Pause the real backdrop transition so assertions do not race the short exit.
  await page.addInitScript(() => {
    document.addEventListener("transitionrun", (event) => {
      const backdrop = event.target;
      if (event.propertyName !== "opacity" || !backdrop.matches('.modal-backdrop[data-open="false"]')
        || !backdrop.querySelector(".yield-calculator")) return;
      backdrop.getAnimations().forEach((animation) => animation.pause());
    });
  });
}

test("calculator eases out, resets on reopen and keeps the tooltip closed on focus return", async ({ page }) => {
  await pauseCalculatorExit(page);
  await page.goto("/");
  const button = calculatorButton(page);
  const dialog = calculator(page);
  const backdrop = calculatorBackdrop(page);
  const tooltip = page.getByRole("tooltip");
  await button.hover();
  await expect(tooltip).toHaveText("根据剩余额度规划新资金分配");
  await button.click();
  await expect(backdrop).toHaveCSS("transition-duration", "0.12s");
  await expect(backdrop).toHaveCSS("opacity", "1");
  await expect(tooltip).toHaveCount(0);
  await amountInput(dialog).fill("100");
  await page.keyboard.press("Escape");
  await expect(backdrop).toHaveAttribute("inert", "");
  await expect(backdrop).toHaveCSS("transition-timing-function", "ease-out");
  const exitDuration = await backdrop.evaluate((element) => element.getAnimations()[0]?.effect.getTiming().duration);
  expect(exitDuration).toBe(120);
  await expect(button).toBeFocused();
  await expect(tooltip).toHaveCount(0);
  await button.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(amountInput(dialog)).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "关闭" })).toBeFocused();
  await expect(backdrop).toHaveCSS("opacity", "1");

  await page.keyboard.press("Escape");
  await expect(backdrop).toHaveAttribute("inert", "");
  await backdrop.evaluate((element) => element.getAnimations().forEach((animation) => animation.finish()));
  await expect(backdrop).toHaveCount(0);
  await expect(button).toBeFocused();
  // Leave the pointer over the trigger long enough to catch a delayed hover reopen.
  await page.waitForTimeout(250);
  await expect(tooltip).toHaveCount(0);
  await page.mouse.move(0, 0);
  await button.hover();
  await expect(tooltip).toHaveText("根据剩余额度规划新资金分配");
  // Switch back to mouse interaction before checking that mouse focus does not pin it.
  await button.click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await backdrop.evaluate((element) => element.getAnimations().forEach((animation) => animation.finish()));
  await expect(backdrop).toHaveCount(0);
  await page.mouse.move(0, 0);
  await button.hover();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await button.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(button).toBeFocused();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200);
  await expect(tooltip).toBeVisible();
});

// A browser that becomes active again re-focuses the element that held focus: blur while it is still
// document.activeElement, then focus. Replay that pair without moving the real pointer or focus.
const simulateTabReturn = (locator) => locator.evaluate((element) => {
  element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
});

test("returning to the tab does not reopen the tooltip of a mouse-focused trigger", async ({ page }) => {
  await pauseCalculatorExit(page);
  await page.goto("/");
  const button = calculatorButton(page);
  const backdrop = calculatorBackdrop(page);
  const tooltip = page.getByRole("tooltip");
  await button.click();
  await calculator(page).getByRole("button", { name: "关闭", exact: true }).click();
  await backdrop.evaluate((element) => element.getAnimations().forEach((animation) => animation.finish()));
  await expect(backdrop).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.mouse.move(0, 0);
  await simulateTabReturn(button);
  await page.waitForTimeout(250);
  await expect(tooltip).toHaveCount(0);
  // A second return, and a return after a plain click, stay quiet too.
  await simulateTabReturn(button);
  await page.waitForTimeout(250);
  await expect(tooltip).toHaveCount(0);
});

test("returning to the tab restores a tooltip that keyboard focus was showing", async ({ page }) => {
  await page.goto("/");
  const button = calculatorButton(page);
  const tooltip = page.getByRole("tooltip");
  await page.keyboard.press("Tab");
  await button.focus();
  await expect(tooltip).toHaveText("根据剩余额度规划新资金分配");
  await simulateTabReturn(button);
  await expect(tooltip).toBeVisible();
});

test("a stale tab-return note expires instead of swallowing a later real focus", async ({ page }) => {
  await page.goto("/");
  const button = calculatorButton(page);
  const tooltip = page.getByRole("tooltip");
  await button.click();
  await calculator(page).getByRole("button", { name: "关闭", exact: true }).click();
  await expect(button).toBeFocused();
  await page.mouse.move(0, 0);
  // The tab went away (blur noted) but the browser never re-fired focus on this element.
  await button.evaluate((element) => element.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(200);
  await button.evaluate((element) => element.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
  await expect(tooltip).toHaveText("根据剩余额度规划新资金分配");
});

test("mobile calculator fades as one layer without moving the panel or page", async ({ page }) => {
  await page.setViewportSize({ width: 418, height: 843 });
  await pauseCalculatorExit(page);
  await page.goto("/private");
  await expect(calculatorButton(page)).toBeEnabled();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => window.scrollTo(0, 280));
  await calculatorButton(page).click();
  const backdrop = calculatorBackdrop(page);
  await expect(backdrop).toHaveCSS("opacity", "1");
  const panel = backdrop.locator(".modal-panel");
  await expect(panel).toHaveCSS("transform", "none");
  const bounds = await panel.boundingBox();
  const scrollBeforeClose = await page.evaluate(() => window.scrollY);
  expect(scrollBeforeClose).toBeGreaterThan(0);
  await calculator(page).getByRole("button", { name: "关闭", exact: true }).click();
  await expect(backdrop).toHaveAttribute("inert", "");
  await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
  await backdrop.evaluate((element) => { element.getAnimations()[0].currentTime = 60; });
  expect(await backdrop.evaluate((element) => Number(getComputedStyle(element).opacity))).toBeCloseTo(.3154, 3);
  await expect(panel).toHaveCSS("opacity", "1");
  expect(await panel.boundingBox()).toEqual(bounds);
  await backdrop.evaluate((element) => element.getAnimations()[0].finish());
  await expect(backdrop).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeClose);
});

test("public calculator allocates the demo overflow locally and recalculates both filters", async ({ page }) => {
  const accountRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/private/api/")) accountRequests.push(request.method());
  });
  await page.goto("/");
  const button = calculatorButton(page);
  await expect(button).toHaveCSS("width", "40px");
  await expect(button).toHaveCSS("height", "40px");
  await expect(button.locator("svg")).toHaveCSS("width", "20px");
  await button.hover();
  await expect(page.getByRole("tooltip")).toHaveText("根据剩余额度规划新资金分配");
  await button.click();
  const dialog = calculator(page);
  const amount = amountInput(dialog);
  const results = dialog.getByRole("region", { name: "试算结果", exact: true });
  const filters = results.getByRole("group", { name: "筛选条件" });
  const fixed = filters.getByRole("checkbox", { name: "包含定期" });
  const highYield = filters.getByRole("checkbox", { name: "年化利率 ≥ 6%" });
  await expect(amount).toHaveValue("");
  const table = results.getByRole("table", { name: "分配明细" });
  await expect(table.getByRole("columnheader")).toHaveText(["平台与产品类型", "产品信息", "分配金额"]);
  const emptyCell = table.getByRole("cell", { name: "输入金额后，按照年化利率从高到低分配金额。" });
  await expect(emptyCell).toHaveAttribute("colspan", "3");
  await expect(emptyCell).toHaveCSS("text-align", "center");
  await expect(emptyCell).toHaveCSS("font-size", "14px");
  await expect(emptyCell).toHaveCSS("font-weight", "600");
  await expect(amount).toHaveAccessibleDescription("剩余高息额度 120.00");
  await expect(results).not.toContainText("剩余高息额度");
  await expect(resultSummary(dialog)).toHaveCount(0);
  await expect(dialog.getByText("筛选条件", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("heading", { name: "待投入金额" })).toHaveCSS("font-size", "14px");
  await expect(results.getByRole("heading", { name: "试算结果" })).toHaveCSS("font-size", "14px");
  await expect(dialog.getByRole("combobox", { name: "试算币种" })).toHaveCSS("font-size", "14px");
  await expect(amount).toHaveCSS("font-size", "14px");
  await expect(amount).toHaveCSS("font-weight", "600");
  await expect(filters).toHaveCSS("color", "rgb(101, 112, 106)");
  await expect(fixed).toBeChecked();
  await expect(fixed).toHaveCSS("width", "14px");
  await expect(fixed).toHaveCSS("height", "14px");
  await expect(fixed).toHaveCSS("border-radius", "4px");
  await expect(filters.getByText("包含定期", { exact: true })).toHaveCSS("column-gap", "4px");
  await expect(highYield).toBeChecked();

  await amount.fill("100");
  await expect(allocationRows(dialog).first().getByRole("cell").nth(2).getByText("100.00", { exact: true })).toBeVisible();
  await expect(resultSummary(results)).toHaveCount(0);
  await expect(dialog.getByText("目前超出额度 150.00，")).toHaveCSS("color", "rgb(101, 112, 106)");
  await dialog.getByRole("button", { name: "填入", exact: true }).click();
  await expect(amount).toHaveValue("150");
  await expect(allocationRows(dialog)).toHaveCount(1);
  await expect(allocationRows(dialog)).toContainText("Bitget");
  const placed = allocationRows(dialog).first().getByRole("cell").nth(2);
  await expect(placed.getByText("120.00", { exact: true })).toBeVisible();
  await expect(placed).toContainText("USDT 120.00");
  await expect(resultSummary(results)).toHaveText("分配 120.00，剩余 30.00 暂无符合条件的额度");
  await expect(resultSummary(results)).toHaveCSS("background-color", "rgb(255, 250, 237)");
  expect(await textLeft(resultSummary(results))).toBeCloseTo(await textLeft(table.getByRole("columnheader").first()), 0);
  await expect(results.locator(".yield-table-frame")).not.toContainText("分配 120.00");
  await expect(results).not.toContainText("多赚");
  await expect(dialog.getByText("加权 APR")).toHaveCount(0);

  await amount.fill("1500.01");
  await amount.fill("1500.011");
  await expect(amount).toHaveValue("1500.01");
  await amount.fill("-10");
  await expect(amount).toHaveValue("1500.01");
  await expect(resultSummary(results)).toHaveText("分配 120.00，剩余 1,380.01 暂无符合条件的额度");
  await highYield.uncheck();
  await expect(amount).toHaveAccessibleDescription("剩余可分配额度 2,020.00");
  await expect(allocationRows(dialog)).toHaveCount(3);
  await expect(resultSummary(results)).toHaveCount(0);
  const fixedRow = allocationRows(dialog).filter({ hasText: "定期理财" });
  const settledFixedRow = page.locator("tr.product-row").filter({ hasText: "定期理财" });
  const fixedInfo = fixedRow.getByRole("cell").nth(1);
  await expect(fixedInfo).toContainText("锁定期限");
  await expect(fixedInfo).toHaveText(await settledFixedRow.locator("td").nth(1).textContent());
  await fixed.press("Space");
  await expect(fixed).not.toBeChecked();
  await expect(allocationRows(dialog)).toHaveCount(2);
  await expect(resultSummary(results)).toHaveText("分配 1,120.00，剩余 380.01 暂无符合条件的额度");

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await button.click();
  await expect(amount).toHaveValue("");
  await expect(highYield).toBeChecked();
  await expect(fixed).toBeChecked();
  expect(accountRequests).toEqual([]);
});

test("private calculator uses unsaved edits and restores keyboard focus on close", async ({ page }) => {
  const saves = [];
  await page.route("**/private/api/holdings**", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    saves.push(route.request().postDataJSON());
    return route.fulfill({ json: { updatedAt: previewAt } });
  });
  await page.goto("/private");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  const platformRows = page.locator("tr.product-row").filter({ hasText: "Binance Global" });
  const manualRow = platformRows.filter({ hasText: "持仓 40.00" });
  await manualRow.getByRole("textbox", { name: "年化利率", exact: true }).fill("600");
  await manualRow.getByRole("textbox", { name: "USDT 产品持仓" }).fill("41.25");
  const button = calculatorButton(page);
  await expect(button).toBeEnabled();
  await button.hover();
  await expect(page.getByRole("tooltip")).toHaveText("收益试算 · 使用当前草稿");
  await button.press("Enter");

  const dialog = calculator(page);
  await expect(page.getByRole("dialog", { name: "请先完成编辑" })).toHaveCount(0);
  const close = dialog.getByRole("button", { name: "关闭" });
  const highYield = dialog.getByRole("checkbox", { name: "年化利率 ≥ 6%" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(highYield).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("combobox", { name: "试算币种" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(amountInput(dialog)).toBeFocused();
  await amountInput(dialog).fill("100");
  const draftAllocation = allocationRows(dialog).first();
  await expect(draftAllocation).toContainText("Binance Global");
  await expect(draftAllocation.getByText("600.00%", { exact: true })).toHaveCSS("white-space", "nowrap");
  await expect(draftAllocation.getByRole("cell").nth(2).getByText("58.75", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(page.getByRole("button", { name: "保存持仓" })).toBeVisible();
  const draftRow = platformRows.filter({ hasText: "持仓 41.25" });
  await expect(draftRow.getByRole("textbox", { name: "USDT 产品持仓" })).toHaveValue("41.25");
  await expect(draftRow.getByRole("textbox", { name: "年化利率", exact: true })).toHaveValue("600");
  expect(saves).toHaveLength(0);
});

test("calculator explains initial loading and failed reads, and uses the active asset when available", async ({ page }) => {
  await page.goto("/private?syncScenario=initial-syncing");
  const button = calculatorButton(page);
  await expect(page.locator(".sync-notice")).toContainText("今日数据正在更新中...");
  await expect(button).toBeDisabled();
  await button.hover();
  await expect(page.getByRole("tooltip")).toHaveText("收益试算 · 数据首次加载中");

  await page.goto("/private?syncScenario=personal-error");
  await expect(page.locator(".sync-notice")).toContainText("服务器读取失败");
  await expect(button).toBeDisabled();
  await button.hover();
  await expect(page.getByRole("tooltip")).toHaveText("收益试算 · 服务器读取失败");
  await button.press("Enter");
  await expect(calculator(page)).toHaveCount(0);

  await page.goto("/private?asset=USDGO");
  await button.click();
  const dialog = calculator(page);
  const amount = amountInput(dialog);
  const emptyCell = dialog.getByRole("cell", { name: "USDGO 没有符合条件的高息额度" });
  await expect(dialog.getByRole("heading", { name: calculatorTitle, exact: true })).toBeVisible();
  await expect(emptyCell).toBeVisible();
  await expect(amount).toHaveAccessibleName("待投入金额（USDGO）");
  await expect(amount).toHaveAccessibleDescription("剩余高息额度 0.00");
  await amount.fill("12222");
  await expect(resultSummary(dialog)).toHaveCount(0);
  await expect(emptyCell).toBeVisible();
  await dialog.getByRole("checkbox", { name: "年化利率 ≥ 6%" }).uncheck();
  await expect(resultSummary(dialog)).toHaveText("分配 800.00，剩余 11,422.00 暂无符合条件的额度");
});

test("empty allocation names the selected asset with either APR filter", async ({ page }) => {
  await page.goto("/private?syncScenario=empty");
  await calculatorButton(page).click();
  const dialog = calculator(page);
  const select = dialog.getByRole("combobox", { name: "试算币种" });
  const emptyCell = dialog.locator(".yield-table-empty");
  await expect(emptyCell).toHaveText("USDT 没有符合条件的高息额度");
  await dialog.getByRole("checkbox", { name: "年化利率 ≥ 6%" }).uncheck();
  await expect(emptyCell).toHaveText("USDT 没有符合条件的可分配额度");
  await select.click();
  await page.getByRole("option", { name: "BTC", exact: true }).click();
  await expect(emptyCell).toHaveText("BTC 没有符合条件的可分配额度");
  await dialog.getByRole("checkbox", { name: "年化利率 ≥ 6%" }).check();
  await expect(emptyCell).toHaveText("BTC 没有符合条件的高息额度");
});

test("Coinbase shared quota includes a hidden zero vault and waits for both balances after a failure", async ({ page }) => {
  const response = await page.request.get("/private/api/products?preview=1&syncScenario=coinbase-lending");
  expect(response.ok()).toBe(true);
  const preview = await response.json();
  const core = preview.products.find((product) => product.productVariant === "Core");
  const highYield = preview.products.find((product) => product.productVariant === "High Yield");
  expect(core).toBeDefined();
  expect(highYield).toBeDefined();

  let cached = false;
  await page.route("**/private/api/products**", (route) => route.fulfill({ json: {
    ...preview,
    products: [core, highYield],
    holdingUpdates: { [core.id]: 1_000_000, [highYield.id]: 0 },
    holdingSourceIds: [core.id, highYield.id],
    holdingSyncStates: { [core.id]: "synced", [highYield.id]: cached ? "error" : "synced" },
    holdingFallbacks: cached ? { [highYield.id]: previewAt } : {},
  } }));
  await page.route("**/private/api/holdings**", (route) => route.fulfill({ json: {
    holdings: { [core.id]: 1_000_000 },
    overrides: { [core.id]: { apr: 8 } },
    manualProducts: [],
    hiddenProductIds: [highYield.id],
    found: true,
  } }));

  for (const useCache of [false, true]) {
    cached = useCache;
    await page.goto("/private?asset=USDC");
    const table = page.getByRole("table");
    await expect(table.getByText("Coinbase Core", { exact: true })).toBeVisible();
    await expect(table.getByText("Coinbase High Yield", { exact: true })).toHaveCount(0);
    await calculatorButton(page).click();
    const dialog = calculator(page);
    await expect(amountInput(dialog)).toHaveAccessibleDescription(
      useCache ? "剩余高息额度 0.00" : "剩余高息额度 4,000,000.00",
    );
    await amountInput(dialog).fill("5000000");
    if (useCache) {
      await expect(dialog.getByRole("cell", { name: "USDC 没有符合条件的高息额度" })).toBeVisible();
    } else {
      await expect(allocationRows(dialog).first()).toContainText("Coinbase Core");
      await expect(resultSummary(dialog)).toContainText("分配 4,000,000.00，剩余 1,000,000.00");
    }
  }
});

test("calculator switches coins independently and scrolls the whole dialog body on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/private");
  await expect(calculatorButton(page)).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, 120));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(120);
  await calculatorButton(page).click();
  const dialog = calculator(page);
  const root = page.locator("html");
  await expect(root).toHaveCSS("overflow-y", "hidden");
  const select = dialog.getByRole("combobox", { name: "试算币种" });
  const input = amountInput(dialog);
  const original = await dialog.boundingBox();
  const resultsTitle = dialog.getByRole("heading", { name: "试算结果" });
  const resultsY = (await resultsTitle.boundingBox()).y;
  await expect(dialog.getByRole("button", { name: "填入", exact: true })).toBeVisible();
  expect((await select.boundingBox()).x).toBeLessThan((await input.boundingBox()).x);
  await input.fill("999999999");
  await expect(resultSummary(dialog)).toContainText("暂无符合条件的额度");
  const scroll = dialog.locator(".modal-body");
  const disclaimer = scroll.getByText(/^未计入转账手续费/);
  const table = dialog.getByRole("table", { name: "分配明细" });
  await expect(table).toHaveCSS("overflow-y", "visible");
  await expect.poll(() => scroll.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
  expect(await scroll.evaluate((element) => element.scrollWidth)).toBe(await scroll.evaluate((element) => element.clientWidth));
  await expect(disclaimer).not.toBeInViewport();
  await table.getByRole("columnheader", { name: "产品信息" }).hover();
  await page.mouse.wheel(0, 2000);
  await expect(disclaimer).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(120);
  await page.mouse.move(12, 32);
  await page.mouse.wheel(0, 2000);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => window.scrollY)).toBe(120);
  expect(await dialog.boundingBox()).toEqual(original);
  await expect(input).not.toBeInViewport();
  await expect(dialog.getByRole("button", { name: "关闭" })).toBeInViewport();
  await scroll.evaluate((element) => { element.scrollTop = 0; });
  await expect(input).toBeInViewport();

  await select.press("ArrowDown");
  const menu = page.getByRole("listbox", { name: "试算币种" });
  await expect(menu).toBeVisible();
  await expect(select.locator(".asset-icon")).toBeVisible();
  await expect(menu.locator(".asset-icon")).toHaveCount(5);
  expect((await menu.boundingBox()).width).toBeGreaterThanOrEqual(128);
  expect((await menu.boundingBox()).x).toBeCloseTo((await dialog.locator(".holding-editor").boundingBox()).x, 1);
  await select.press("Escape");
  await expect(page.getByRole("listbox", { name: "试算币种" })).toBeHidden();
  await expect(dialog).toBeVisible();
  await select.click();
  await page.getByRole("option", { name: "USDC", exact: true }).click();
  await expect(select).toBeFocused();
  await expect(dialog.getByRole("heading", { name: calculatorTitle, exact: true })).toBeVisible();
  await expect(input).toHaveAccessibleName("待投入金额（USDC）");
  await expect(input).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "填入", exact: true })).toHaveCount(0);
  expect((await resultsTitle.boundingBox()).y).toBe(resultsY);
  await input.fill("100");
  await expect(allocationRows(dialog).first().getByRole("cell").nth(2).getByText("100.00", { exact: true })).toBeVisible();
  await expect(resultSummary(dialog)).toHaveCount(0);
  await expect(page.getByRole("navigation").getByRole("button", { name: "USDT", exact: true })).toHaveAttribute("aria-current", "page");
  expect(await dialog.boundingBox()).toEqual(original);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(root).toHaveCSS("overflow-y", "visible");
  await page.mouse.move(12, 150);
  await page.mouse.wheel(0, 250);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(120);
});

test("USD calculator explains the stablecoin scope and separates USD totals from the allocated coin", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await calculatorButton(page).click();
  const dialog = calculator(page);
  const select = dialog.getByRole("combobox", { name: "试算币种" });
  await select.click();
  const usd = page.getByRole("option", { name: "USD", exact: true });
  await expect(usd.locator("img.asset-icon")).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect.poll(() => usd.locator("img.asset-icon").evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(usd).toHaveAccessibleDescription("包含 USDT、USDC 和 USDGO，按每单位等于 1 USD 计算。");
  const scope = usd.getByText("USD", { exact: true });
  await scope.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveText("包含 USDT、USDC 和 USDGO，按每单位等于 1 USD 计算。");
  await expect.poll(() => tooltip.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await scope.click();
  await expect(tooltip).toBeHidden();
  await expect(select.locator("img.asset-icon")).toHaveAttribute("src", /^data:image\/png;base64,/);
  const amount = amountInput(dialog);
  await expect(amount).toHaveAccessibleName("待投入金额（USD）");
  await expect(amount).toHaveAccessibleDescription("剩余高息额度 USD 120.00");
  const overflow = dialog.locator(".yield-overflow");
  await expect(overflow).toHaveText("目前合计超出额度 150.00，填入");
  const total = overflow.getByText("150.00", { exact: true });
  await expect(total).toHaveCSS("text-decoration-style", "dashed");
  await total.hover();
  await expect(tooltip).toHaveText("包括 USDT 150.00，USDC 0.00，USDGO 0.00");
  await dialog.getByRole("button", { name: "填入", exact: true }).click();
  await expect(tooltip).toBeHidden();
  await expect(amount).toHaveValue("150");
  await expect(allocationRows(dialog).first().getByRole("cell").nth(2)).toContainText("USDT 120.00");
  await expect(resultSummary(dialog)).toHaveText("分配 USD 120.00，剩余 USD 30.00 暂无符合条件的额度");
  const scroll = dialog.locator(".modal-body");
  expect(await scroll.evaluate((element) => element.scrollWidth)).toBe(await scroll.evaluate((element) => element.clientWidth));
});

test.describe("USD option on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

  test("tapping the underlined label explains the scope and tapping the flag selects USD", async ({ page }) => {
    await page.goto("/");
    await calculatorButton(page).tap();
    const dialog = calculator(page);
    const select = dialog.getByRole("combobox", { name: "试算币种" });
    await select.tap();
    const usd = page.getByRole("option", { name: "USD", exact: true });
    await usd.getByText("USD", { exact: true }).tap();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("包含 USDT、USDC 和 USDGO");
    await expect(select).toHaveAttribute("aria-expanded", "true");
    await usd.locator("img.asset-icon").tap();
    await expect(tooltip).toBeHidden();
    await expect(amountInput(dialog)).toHaveAccessibleName("待投入金额（USD）");
    const total = dialog.locator(".yield-overflow").getByText("150.00", { exact: true });
    await total.tap();
    await expect(tooltip).toHaveText("包括 USDT 150.00，USDC 0.00，USDGO 0.00");
    await total.tap();
    await expect(tooltip).toBeHidden();
  });
});

for (const { name, width, height } of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`yield calculator matches the ${name} visual baseline`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height });
    await page.clock.setFixedTime(new Date(previewAt));
    await page.goto("/");
    await calculatorButton(page).click();
    const dialog = calculator(page);
    const table = dialog.getByRole("table", { name: "分配明细" });
    await page.evaluate(() => document.fonts.ready);
    const emptyCell = table.getByRole("cell", { name: "输入金额后，按照年化利率从高到低分配金额。" });
    await expect(emptyCell).toHaveCSS("height", "160px");
    await expect(emptyCell).toHaveCSS("font-size", "14px");
    await expect(emptyCell).toHaveCSS("vertical-align", "middle");
    if (name === "mobile") {
      await dialog.getByRole("button", { name: "填入", exact: true }).click();
      await expect(dialog).toHaveCSS("width", "375px");
      await expect(dialog).toHaveCSS("border-bottom-left-radius", "0px");
      const bounds = await dialog.boundingBox();
      expect(bounds.y + bounds.height).toBeCloseTo(height, 0);
    } else {
      await expect(page).toHaveScreenshot("yield-calculator-empty-desktop.png", { animations: "disabled", caret: "hide" });
      await amountInput(dialog).fill("1500");
      await dialog.getByRole("checkbox", { name: "年化利率 ≥ 6%" }).uncheck();
      await expect(allocationRows(dialog)).toHaveCount(3);
      await expect(dialog).toHaveCSS("width", "672px");
      await expect(dialog).toHaveCSS("border-bottom-left-radius", "16px");
    }
    const row = allocationRows(dialog).first();
    const narrow = name === "mobile";
    const headers = table.getByRole("columnheader");
    if (narrow) {
      await expect(resultSummary(dialog)).toHaveCSS("background-color", "rgb(255, 250, 237)");
      expect(await textLeft(resultSummary(dialog))).toBeCloseTo(await textLeft(headers.first()), 0);
    } else {
      await expect(resultSummary(dialog)).toHaveCount(0);
    }
    await expect(headers.first()).toHaveCSS("left", narrow ? "12px" : "20px", { pseudo: "after" });
    await expect(headers.first()).toHaveCSS("border-bottom-color", "rgb(221, 226, 222)", { pseudo: "after" });
    const columnWidths = await headers.evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
    expect(columnWidths[1]).toBeGreaterThan(Math.max(columnWidths[0], columnWidths[2]));
    expect(columnWidths.reduce((sum, width) => sum + width, 0)).toBeCloseTo((await table.boundingBox()).width, 0);
    await expect(row.locator("img.account-badge")).toHaveCSS("width", narrow ? "24px" : "32px");
    await expect(table.getByRole("columnheader").first()).toHaveCSS("padding-inline-start", narrow ? "12px" : "20px");
    await expect(row.getByRole("cell").nth(1)).toHaveCSS("padding-block-start", narrow ? "16px" : "20px");
    if (!narrow) {
      await expect(row.getByRole("cell").first()).toHaveCSS("left", "20px", { pseudo: "after" });
      await expect(allocationRows(dialog).last().getByRole("cell").first()).toHaveCSS("content", "none", { pseudo: "after" });
    }
    await page.evaluate(() => Promise.all([
      document.fonts.ready,
      ...Array.from(document.images, (image) => image.decode().catch(() => undefined)),
    ]));
    await expect(page).toHaveScreenshot(`yield-calculator-${name}.png`, { animations: "disabled", caret: "hide" });
  });
}
