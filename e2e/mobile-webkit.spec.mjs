import { expect, test } from "@playwright/test";
import { checkTouchCalculator, mobileWebkit } from "./mobile-webkit.mjs";

test.use(mobileWebkit);

test("mobile WebKit scrolls the currency strip and toggles explanations by touch", async ({ page }) => {
  await page.setViewportSize({ width: 339, height: 812 });
  await page.goto("/private?asset=BTC");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const strip = page.locator(".asset-switch");
  await expect.poll(() => strip.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect(strip).toHaveAttribute("data-fade-start", "");
  await expect(strip).not.toHaveAttribute("data-fade-end");
  await expect(strip).toHaveCSS("mask-image", /linear-gradient/);
  const first = strip.getByRole("button", { name: "USDT", exact: true });
  // Tap the visible portion so Playwright won't scroll the tab into view first.
  const box = await first.boundingBox();
  await page.touchscreen.tap((Math.max(0, box.x) + box.x + box.width) / 2, box.y + box.height / 2);
  await expect(first).toHaveAttribute("aria-current", "page");
  await expect.poll(() => strip.evaluate((element) => element.scrollLeft)).toBe(0);
  await expect(strip).not.toHaveAttribute("data-fade-start");
  await expect(strip).toHaveAttribute("data-fade-end", "");
  const title = page.locator(".metrics-panel").getByText("预计每日收益 · USDT", { exact: true });
  await title.tap();
  await expect(page.getByRole("tooltip")).toHaveCSS("opacity", "1");
  await title.tap();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await checkTouchCalculator(page);
});

test("mobile WebKit opens history on tap, not on a cancelled touch, and dismisses outside", async ({ page }) => {
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  // This dev fixture loads history locally, with one failed first page followed by a successful retry.
  const row = page.getByRole("row").filter({ hasText: "Bybit Global" }).filter({ hasText: "8.80%" });
  const trigger = row.locator(".product-history-trigger");
  await trigger.scrollIntoViewIfNeeded();
  for (const type of ["pointerover", "pointerdown", "pointercancel", "pointerout"]) {
    await trigger.dispatchEvent(type, { pointerType: "touch", bubbles: true });
  }
  await page.waitForTimeout(250);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.tap();
  const history = page.getByRole("dialog", { name: "产品变更记录" });
  await expect(history).toHaveCSS("opacity", "1");
  await history.getByRole("button", { name: "加载失败，点击重试" }).tap();
  await expect(history.locator(".product-history-event")).toHaveCount(3);
  await history.getByText("变更记录", { exact: true }).tap();
  await page.waitForTimeout(200);
  await expect(history).toBeVisible();
  await page.touchscreen.tap(10, 15);
  await expect(history).toHaveCount(0);
  await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("mobile WebKit keeps menu selection and calendar navigation usable with touch", async ({ page }) => {
  await page.goto("/private?asset=USDC");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).tap();
  const row = page.locator("tr.product-row").filter({ hasText: "OKX" });
  const type = row.getByRole("combobox", { name: "产品类型" });
  await type.tap();
  await page.getByRole("option", { name: "限时活期", exact: true }).tap();
  await type.tap();
  await expect(page.getByRole("option", { name: "限时活期" })).toHaveAttribute("aria-selected", "true");
  await type.tap();
  await row.getByRole("textbox", { name: "活动期限" }).fill("180");
  const date = row.getByRole("button", { name: "买入日" });
  await date.tap();
  const calendar = page.getByRole("dialog", { name: "选择买入日" });
  const next = calendar.getByRole("button", { name: "下个月" });
  const month = calendar.locator(".calendar-header p");
  const initial = await month.textContent();
  await next.tap();
  await expect(month).not.toHaveText(initial);
  await expect(next).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await calendar.getByRole("button", { name: "今天" }).tap();
  await expect(calendar).toHaveCount(0);
  await expect(date).toBeFocused();
});

test("mobile WebKit opens settings, collapses an editor and retries stopped API checks", async ({ page }) => {
  await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
    sources: [{ id: "bitget-global", label: "Bitget", configured: false, requiresPassphrase: true, syncDescription: "只读接口" }],
    manualSources: [],
  } }));
  await page.route((url) => url.pathname === "/private/api/wallet", (route) => route.fulfill({ json: { address: null } }));
  const errors = ["Bitget 凭证无法读取，API 检测未开始。请检查 API 配置。", "Bybit Global 请求超时，本次检测已停止。请稍后重试。"];
  let attempts = 0;
  await page.route("**/private/api/diagnostics/platform-capabilities", (route) => {
    if (attempts++ === 0) return route.fulfill({ json: {
      generatedAt: "2026-10-04T00:00:00.000Z", dataChangesCommitted: false, includesHoldingAmounts: false,
      checkedScopeCount: 56, checkedItemCount: 112, checks: [],
    } });
    return route.fulfill({ status: attempts === 2 ? 409 : 502, json: { error: errors[attempts - 2] } });
  });
  await page.goto("/private");
  const more = page.locator(".action-menu-trigger");
  await more.tap();
  await page.getByRole("button", { name: "数据源设置", exact: true }).tap();
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const row = dialog.locator(".api-connection-row").filter({ hasText: "Bitget" }).first();
  await row.getByRole("button", { name: "添加" }).tap();
  const form = row.locator("form");
  await expect(form).toBeVisible();
  await form.getByRole("button", { name: "取消" }).tap();
  await expect(form).toHaveCount(0);
  await dialog.getByRole("button", { name: "检测", exact: true }).tap();
  await expect(dialog.getByRole("button", { name: /下载 JSON/ })).toBeVisible();
  for (const error of errors) {
    await dialog.getByRole("button", { name: "检测", exact: true }).tap();
    await expect(dialog.getByRole("alert")).toHaveText(error);
    await expect(dialog.getByRole("button", { name: /下载 JSON|检测完成/ })).toHaveCount(0);
  }
  await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await expect(more).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("mobile WebKit opens product threshold settings from the holdings hint", async ({ page }) => {
  await page.goto("/private?syncScenario=product-threshold");
  await page.getByRole("button", { name: "USDT 持仓", exact: true }).tap();
  await page.getByRole("button", { name: "了解更多" }).tap();
  const settings = page.getByRole("dialog", { name: "利率门槛设置" });
  const threshold = settings.getByRole("spinbutton", { name: "最低年化利率（APR）", exact: true });
  await expect(threshold).toHaveValue("6");
  await expect(settings.getByRole("button", { name: "保存", exact: true })).toBeInViewport();
  await threshold.tap();
  await expect(threshold).toBeFocused();
  await expect(threshold).toHaveCSS("outline-style", "none");
});
