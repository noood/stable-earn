import { expect, test } from "@playwright/test";

// All addresses, balances and rates below are synthetic local test fixtures.
const productId = "preview-bgw-morph-usdc";
const address = "0x1111111111111111111111111111111111111111";
const previewAt = "2026-10-06T10:00:00.000Z";
const sourceAt = "2026-10-05T04:34:00.000Z";
test.beforeEach(async ({ page }) => {
  await page.route("**/private/api/wallet?accountId=coinbase-lending-base", (route) => route.fulfill({ json: { address: null } }));
});

const identityKey = "bitget-wallet-morph:2818:0x9131eb40bd0bdce73c72755f1bb2cf39a9453341";
const referenceApr = 6.73;
// Isolate dialog screenshots from dashboard content visible around rounded corners.
const sourceDialogScreenshotStyle = ".modal-backdrop { background: linear-gradient(var(--overlay), var(--overlay)), var(--surface); }";

function bgwProduct(patch = {}) {
  return {
    id: productId,
    accountId: "bitget-wallet-morph",
    exchange: "bitget-wallet",
    region: "morph",
    asset: "USDC",
    name: "Gauntlet USDC",
    holdingDataMode: "api",
    productDataMode: "manual",
    productType: "flexible",
    productTypeStatus: "known",
    rateCoverage: "unavailable",
    aprStatus: "unavailable",
    capacityStatus: "available",
    tierStructureStatus: "complete",
    tiers: [{ id: `${productId}-tier-0`, min: 0, max: null, maxStatus: "unlimited", apr: 0 }],
    source: { kind: "manual", label: "手动填写整体年化利率" },
    externalProductId: "2818:0x9131eb40bd0bdce73c72755f1bb2cf39a9453341",
    identityKey,
    ...patch,
  };
}

async function installLocalBgwPreview(page, { product = bgwProduct(), manualApr = 6.73, manualLimit = null, manualUnlimited = true, cached = false, holdingAmount = () => 123.45, onlyWallet = false, beforeProductFulfill, legacyType } = {}) {
  const requests = { products: 0, holdings: 0, productMethods: [], saves: [], failNextSave: false };
  let storedOverride = { apr: manualApr, firstTierLimit: manualLimit, firstTierUnlimited: manualUnlimited,
    termDays: null, purchaseDate: null, updatedAt: sourceAt, ...legacyType };
  await page.route("**/private/api/products**", async (route) => {
    const url = new URL(route.request().url());
    if (!["GET", "POST"].includes(route.request().method()) || url.searchParams.get("preview") !== "1") {
      return route.fulfill({ status: 403, json: { error: "BGW E2E allows local preview reads only" } });
    }
    // A UI refresh POST receives another GET-only local fixture; the browser
    // never forwards a mutation or asks an upstream provider for real data.
    const fixtureUrl = new URL(url);
    fixtureUrl.searchParams.delete("visit");
    fixtureUrl.searchParams.delete("refresh");
    const response = await route.fetch({ method: "GET", url: fixtureUrl.toString() });
    const payload = await response.json();
    if (onlyWallet) {
      payload.products = [];
      payload.holdingUpdates = {};
      payload.holdingSourceIds = [];
      payload.holdingSyncStates = {};
      payload.holdingFallbacks = {};
      payload.failures = [];
      payload.partial = false;
    }
    payload.products = [...payload.products.filter((item) => item.id !== productId), product];
    payload.holdingUpdates[productId] = holdingAmount();
    if (!payload.holdingSourceIds.includes(productId)) payload.holdingSourceIds.push(productId);
    payload.holdingSyncStates[productId] = cached ? "error" : "synced";
    if (cached) {
      payload.holdingFallbacks[productId] = sourceAt;
      payload.failures = [...(payload.failures ?? []), "Bitget Wallet · Morph（持仓接口读取失败）"];
      payload.configuredWalletChains = ["Morph"];
      payload.partial = true;
    }
    if (beforeProductFulfill) await beforeProductFulfill(payload, route.request());
    await route.fulfill({ response, json: payload });
    requests.products += 1;
    requests.productMethods.push(route.request().method());
  });
  await page.route("**/private/api/holdings**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("preview") !== "1") {
      return route.fulfill({ status: 403, json: { error: "BGW E2E only allows local preview" } });
    }
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      requests.saves.push(body);
      if (requests.failNextSave) {
        requests.failNextSave = false;
        return route.fulfill({ status: 503, json: { error: "synthetic save failure" } });
      }
      expect(body.holdings).toEqual({});
      expect(body.changedHoldingProductIds).toEqual([]);
      expect(body.changedOverrideProductIds).toEqual([productId]);
      storedOverride = { ...body.overrides[productId], updatedAt: previewAt };
      return route.fulfill({ json: { saved: 0, manualUpdated: 1, updatedAt: previewAt, preview: true } });
    }
    if (route.request().method() !== "GET") return route.fulfill({ status: 403 });
    const response = await route.fetch();
    const payload = await response.json();
    if (onlyWallet) { payload.holdings = {}; payload.overrides = {}; }
    payload.holdings[productId] = holdingAmount();
    payload.overrides[productId] = storedOverride;
    await route.fulfill({ response, json: payload });
    requests.holdings += 1;
  });
  await page.clock.setFixedTime(new Date(previewAt));
  return requests;
}

async function openBgwPreview(page) {
  await page.goto(`/private?asset=USDC&previewAt=${encodeURIComponent(previewAt)}`);
  // Match the main preview helper's budget for local compilation and fixture reads.
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false", { timeout: 10_000 });
  const row = page.locator("tr.product-row").filter({ hasText: "Bitget Wallet" });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".holding-summary")).toContainText("持仓 123.45");
  return row;
}

for (const width of [1280, 375]) {
  test(`BGW manual APR computes existing holdings using the shared unlimited tier at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installLocalBgwPreview(page);
    const row = await openBgwPreview(page);
    await expect(row.getByRole("cell").first().getByText("Bitget Wallet", { exact: true })).toHaveCSS("font-weight", "600");
    await expect(row.locator("td").first()).toContainText("活期理财");
    await expect(row.locator("td").first()).not.toContainText("Morph");
    await expect(row.locator("td").first()).not.toContainText("Gauntlet");
    await expect(row.locator(".product-rate-headline")).toContainText("额度 不限额");
    await expect(row.locator(".product-rate-headline")).toContainText("6.73%");
    await expect(row).not.toContainText("手动填写");
    await expect(row).not.toContainText("Dune");
    await expect(row).not.toContainText("额度未获取");
    await expect(row).not.toContainText("含奖励的整体年化利率，按日复利折算预估收益。");
    await expect(row.locator(".product-meta-danger").filter({ hasText: "额度" })).toHaveCount(0);
    await expect(row).not.toContainText("不参与收益计算");
    await expect(row.locator(".holding-summary")).toContainText("持仓 123.45 / 额度 不限额");
    await expect(row.getByText("持仓 123.45", { exact: true })).toHaveCSS("font-weight", "600");
    await expect(row.getByText("/ 额度 不限额", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(row.getByRole("progressbar")).toHaveCount(0);
    await expect(row.locator("td").nth(3)).toHaveText(`${referenceApr.toFixed(2)}%`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Align the end of the scrollable strip in these USDC screenshots.
    await page.locator(".asset-switch").evaluate(async (strip) => {
      await document.fonts.ready;
      strip.scrollLeft = strip.scrollWidth;
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    await expect(page).toHaveScreenshot(`bgw-reference-${width}.png`, { fullPage: true, animations: "disabled" });

    await expect(row.getByRole("button", { name: "年化利率说明", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "编辑持仓" }).click();
    await expect(row.getByText("活期理财", { exact: true })).toBeVisible();
    await expect(row.getByRole("combobox", { name: "产品类型", exact: true })).toHaveCount(0);
    await expect(row.locator(".holding-editor-readonly")).toContainText("123.45");
    await expect(row.getByText("持仓 123.45", { exact: true })).toHaveCSS("font-weight", "600");
    await expect(row.getByText("/ 额度 不限额", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(row.getByRole("textbox", { name: "USDC 产品持仓" })).toHaveCount(0);
    await expect(row.getByRole("textbox", { name: "APY", exact: true })).toHaveCount(0);
    await expect(row.getByRole("textbox", { name: "年化利率", exact: true })).toHaveValue("6.73");
    await expect(row.locator(".manual-field-label").getByText("年化利率", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(row.getByRole("textbox", { name: "年化利率", exact: true })).toHaveCSS("font-weight", "400");
    await expect(row.locator(".product-rate-headline").getByRole("button")).toHaveCount(0);
    const info = row.locator(".manual-field-label").getByRole("button", { name: "年化利率说明", exact: true });
    await expect(info).toHaveCount(1);
    await expect(row).not.toContainText("填写 BGW 显示的整体年化利率");
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page).toHaveScreenshot(`bgw-manual-edit-${width}.png`, { fullPage: true, animations: "disabled" });
    if (width === 375) {
      await row.getByRole("textbox", { name: "年化利率", exact: true }).scrollIntoViewIfNeeded();
      await expect(row.locator("td").nth(1)).toHaveScreenshot("bgw-manual-field-375.png", { animations: "disabled" });
    }
    await expect(row.getByRole("textbox", { name: "额度", exact: true })).toHaveValue("不限额");
    await info.scrollIntoViewIfNeeded();
    await expect(info).toBeVisible();
    // Open with a click alone so hover cannot mask a missing click handler.
    await info.dispatchEvent("click");
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("整体年化利率 包含基础收益和奖励利率");
    await expect(tooltip).toContainText("奖励每 8 小时结算一次，赎回时空投到钱包余额");
    await expect(tooltip).toHaveScreenshot(`bgw-apr-info-${width}.png`, { animations: "disabled" });
    await info.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(row.getByRole("button", { name: "年化利率说明", exact: true })).toHaveCount(0);
  });
}

test("BGW direct APR is consistent in the row, portfolio and daily estimate", async ({ page }) => {
  await installLocalBgwPreview(page, { manualApr: 6.72, holdingAmount: () => 10000, onlyWallet: true });
  await page.goto(`/private?asset=USDC&previewAt=${encodeURIComponent(previewAt)}`);
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const row = page.locator("tr.product-row").filter({ hasText: "Bitget Wallet" });
  await expect(row.locator("td").nth(3)).toHaveText("6.72%");
  const metric = (label) => page.locator(".metric-item").filter({ has: page.getByText(label, { exact: true }) }).locator(".metric-value");
  await expect(metric("总持仓 · USDC")).toHaveText("10,000.00");
  await expect(metric("组合有效利率")).toHaveText("6.72%");
  await expect(metric("预计每日收益 · USDC")).toHaveText("1.84");
  await expect(metric("最佳年化利率")).toHaveText("6.72%");
  await expect(page.locator(".metrics-panel .metric-value-detail")).toHaveText("Bitget Wallet");
  await expect(metric("剩余高息额度")).toHaveText("不限");
  await expect(page.locator(".metrics-panel")).not.toContainText("APY");
});

test("missing BGW APR keeps its known current holding and hides calculated yield", async ({ page }) => {
  await installLocalBgwPreview(page, {
    manualApr: null,
  });
  const row = await openBgwPreview(page);
  await expect(row.locator(".product-rate-headline")).toContainText("利率待填写");
  await expect(row.locator("td").nth(3)).toHaveText("—");
  await expect(row).not.toContainText("0.00%");
  await expect(row).toContainText("持仓 123.45");
});

test("failed RPC refresh retains the independent manual APR across page reloads", async ({ page }) => {
  await installLocalBgwPreview(page, {
    cached: true,
  });
  const row = await openBgwPreview(page);
  const notice = page.locator(".sync-notice-message");
  await expect(notice).toContainText("Bitget Wallet Gauntlet USDC 金库的持仓暂无法更新");
  await expect(row.locator(".product-meta").filter({ hasText: "手动填写" })).toHaveCount(0);
  await expect(row.locator("td").nth(3)).toHaveText(`${referenceApr.toFixed(2)}%`);
  await page.reload();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await expect(row.locator(".product-meta").filter({ hasText: "手动填写" })).toHaveCount(0);
  await expect(row).toContainText("持仓 123.45");
  await expect(row.locator(".product-meta").filter({ hasText: /APR.*沿用/ })).toHaveCount(0);
  await expect(row).toContainText("持仓沿用");
});

test("manual APR supports cancel, save, refresh persistence, zero and clearing without editing RPC holdings", async ({ page }) => {
  const requests = await installLocalBgwPreview(page, { manualApr: null });
  const row = await openBgwPreview(page);
  const headline = row.locator(".product-rate-headline");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  await row.getByRole("textbox", { name: "年化利率", exact: true }).fill("6.72");
  await expect(row.locator("td").nth(3)).toHaveText("6.72%");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(headline).toContainText("利率待填写");
  expect(requests.saves).toHaveLength(0);

  async function saveApr(value, expected) {
    await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
    await row.getByRole("textbox", { name: "年化利率", exact: true }).fill(value);
    await page.getByRole("button", { name: "保存持仓", exact: true }).click();
    await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
    await expect(headline).toContainText(expected);
    await expect(row.locator(".holding-summary")).toContainText("持仓 123.45");
  }
  await saveApr("6.72", "6.72%");
  expect(requests.saves.at(-1).overrides[productId].apr).toBe(6.72);
  await page.reload();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await expect(headline).toContainText("6.72%");
  await expect(row).not.toContainText("手动填写");
  await expect(row).not.toContainText("Dune");
  await saveApr("0", "0.00%");
  await expect(row.locator("td").nth(3)).toHaveText("0.00%");
  await saveApr("", "利率待填写");
  await expect(row.locator("td").nth(3)).toHaveText("—");
  expect(requests.saves.at(-1).overrides[productId].apr).toBeNull();
});

test("failed manual APR save keeps the draft for retry and cancel restores the saved value", async ({ page }) => {
  const requests = await installLocalBgwPreview(page);
  const row = await openBgwPreview(page);
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  await row.getByRole("textbox", { name: "年化利率", exact: true }).fill("7.25");
  requests.failNextSave = true;
  await page.getByRole("button", { name: "保存持仓", exact: true }).click();
  await expect(page.locator(".table-error-panel")).toContainText("保存失败");
  await expect(row.getByRole("textbox", { name: "年化利率", exact: true })).toHaveValue("7.25");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(row.locator(".product-rate-headline")).toContainText("6.73%");
  await expect(row.locator(".holding-summary")).toContainText("持仓 123.45");
});

test("the default local USDC preview includes BGW and saves manual APR without mocked product responses", async ({ page }) => {
  await page.goto("/private?asset=USDC");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const row = page.locator("tr.product-row").filter({ hasText: "Bitget Wallet" });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".holding-summary")).toContainText("持仓 123.45");
  await expect(row.locator(".product-rate-headline")).toContainText("6.72%");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  await row.getByRole("textbox", { name: "年化利率", exact: true }).fill("7.25");
  await page.getByRole("button", { name: "保存持仓", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
  await expect(row.locator(".product-rate-headline")).toContainText("7.25%");
  const manualNote = row.locator(".product-meta").filter({ hasText: "手动填写" });
  await expect(manualNote).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await expect(row.locator(".product-rate-headline")).toContainText("7.25%");
  await expect(manualNote).toHaveCount(0);
  await expect(row.locator(".holding-summary")).toContainText("持仓 123.45");
});

test("wallet settings validate the address, save locally and confirm removal before rereading holdings", async ({ page }) => {
  const reads = await installLocalBgwPreview(page);
  let storedAddress = null;
  const mutations = [];
  let firstSave = true;
  let walletReads = 0;
  await page.route("**/private/api/wallet", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      walletReads += 1;
      return route.fulfill({ json: { address: storedAddress } });
    }
    if (request.method() === "PUT") {
      if (firstSave) {
        firstSave = false;
        return route.fulfill({ json: {} });
      }
      const body = request.postDataJSON();
      mutations.push({ method: "PUT", body });
      storedAddress = body.address;
      return route.fulfill({ json: { address: storedAddress } });
    }
    if (request.method() === "DELETE") {
      mutations.push({ method: "DELETE" });
      storedAddress = null;
      return route.fulfill({ json: { address: null } });
    }
    return route.fulfill({ status: 405, json: { error: "Unexpected wallet operation" } });
  });
  await page.route("**/private/api/credentials", (route) => route.fulfill({ json: { sources: [], manualSources: [] } }));
  await openBgwPreview(page);
  await page.locator(".action-menu-trigger").click();
  await page.getByRole("button", { name: "数据源设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "钱包地址", exact: true })).toBeVisible();
  const walletRow = dialog.locator(".api-connection-row").filter({ hasText: "Bitget Wallet" });
  await walletRow.getByRole("button", { name: "添加", exact: true }).click();
  const input = dialog.getByRole("textbox", { name: "钱包地址" });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await input.fill("0x123");
  await expect(save).toBeDisabled();
  await expect(dialog).toContainText("40 位十六进制字符");
  await input.press("Enter");
  expect(mutations).toEqual([]);
  await input.fill(address);
  await expect(save).toBeEnabled();
  const beforeSaveReads = reads.holdings;
  await save.click();
  await expect(input).toHaveValue(address);
  await expect(dialog.locator("form").getByRole("alert")).toContainText("未能确认钱包地址已保存");
  await save.click();
  await expect(dialog).toContainText("钱包地址已保存");
  await expect.poll(() => reads.holdings).toBeGreaterThan(beforeSaveReads);
  expect(mutations).toEqual([{ method: "PUT", body: { address } }]);
  await expect(dialog.getByLabel("Bitget Wallet 更多操作")).toHaveAttribute("aria-disabled", "false");
  await expect(dialog).not.toContainText(address);
  expect(walletReads).toBeGreaterThanOrEqual(1);

  await dialog.getByLabel("Bitget Wallet 更多操作").click();
  await dialog.getByRole("button", { name: "移除钱包", exact: true }).click();
  let confirmation = page.getByRole("dialog", { name: "移除钱包地址", exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  expect(mutations).toHaveLength(1);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  expect(mutations).toHaveLength(1);

  await dialog.getByLabel("Bitget Wallet 更多操作").click();
  await dialog.getByRole("button", { name: "移除钱包", exact: true }).click();
  confirmation = page.getByRole("dialog", { name: "移除钱包地址", exact: true });
  const beforeRemoveReads = reads.holdings;
  await confirmation.getByRole("button", { name: "确认移除钱包", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(dialog).toContainText("钱包地址已移除");
  await expect.poll(() => reads.holdings).toBeGreaterThan(beforeRemoveReads);
  expect(mutations).toEqual([{ method: "PUT", body: { address } }, { method: "DELETE" }]);
  await expect(walletRow.getByRole("button", { name: "添加", exact: true })).toBeVisible();
  await expect(walletRow.getByRole("button", { name: "添加", exact: true })).toBeEnabled();
});

for (const width of [1280, 375]) {
  test(`wallet settings reuse the source row and keep a public-address save at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installLocalBgwPreview(page);
    let releaseWallet;
    const walletGate = new Promise((resolve) => { releaseWallet = resolve; });
    await page.route("**/private/api/wallet", async (route) => {
      await walletGate;
      await route.fulfill({ json: { address: null } });
    });
    await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
      sources: [{ id: "bitget-global", label: "Bitget", configured: false, requiresPassphrase: true, syncDescription: "产品、APR 与持仓自动同步" }], manualSources: [],
    } }));
    await openBgwPreview(page);
    await page.locator(".action-menu-trigger").click();
    await page.getByRole("button", { name: "数据源设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "数据源设置", exact: true });
    try {
      const walletLoading = dialog.getByRole("status", { name: "正在读取钱包配置" });
      await expect(walletLoading).toHaveAttribute("aria-busy", "true");
      await expect(walletLoading.locator(".api-settings-skeleton-badge")).toHaveCSS("width", "40px");
      await expect(walletLoading.locator(".api-settings-skeleton-action")).toHaveCSS("height", "40px");
    } finally {
      releaseWallet();
    }
    const walletRow = dialog.locator(".api-connection-row").filter({ hasText: "Bitget Wallet" });
    await expect(walletRow.locator(".account-badge")).toHaveAttribute("src", "/platforms/bitget-wallet.webp");
    const description = walletRow.getByText("自动同步 Morph 链上 Gauntlet 金库的 USDC 持仓", { exact: true });
    await expect(description).toBeVisible();
    await expect(description).toHaveCSS("margin-top", "4px");
    await expect(walletRow.getByText("未配置", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(walletRow).not.toContainText("整体年化利率");
    await expect(dialog).not.toContainText("无需私钥");
    await expect(dialog).toHaveCSS("transform", "none");
    await page.addStyleTag({ content: sourceDialogScreenshotStyle });
    await expect(dialog.locator("..")).toHaveCSS("opacity", "1");
    await expect(dialog).toHaveScreenshot(`bgw-wallet-settings-${width}.png`, { animations: "disabled" });
    await walletRow.getByRole("button", { name: "添加", exact: true }).click();
    const input = walletRow.getByRole("textbox", { name: "钱包地址", exact: true });
    await input.scrollIntoViewIfNeeded();
    await expect(input).toBeVisible();
    await expect(walletRow.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
    await expect(walletRow).not.toContainText("加密保存");
    await expect(walletRow).not.toContainText("填写持有该理财");
    await expect(walletRow).toHaveScreenshot(`bgw-wallet-editor-${width}.png`, { animations: "disabled" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test(`configured source menus stay clickable outside their cards at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installLocalBgwPreview(page);
    await page.route("**/private/api/wallet", (route) => route.fulfill({ json: { address } }));
    await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
      sources: [{ id: "bitget-global", label: "Bitget", configured: true, requiresPassphrase: true, syncDescription: "产品、APR 与持仓自动同步" }], manualSources: [],
    } }));
    await openBgwPreview(page);
    await page.locator(".action-menu-trigger").click();
    await page.getByRole("button", { name: "数据源设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "数据源设置", exact: true });
    const walletRow = dialog.locator(".api-connection-row").filter({ hasText: "Bitget Wallet" });
    await expect(walletRow.getByText("已配置", { exact: true })).toHaveCSS("font-weight", "400");
    await expect(walletRow).not.toContainText(address);

    await dialog.getByLabel("Bitget 更多操作", { exact: true }).click();
    const apiMenu = dialog.locator(".api-row-menu-popover").filter({ hasText: "更新 API 配置" });
    const apiMenuItem = apiMenu.getByRole("button", { name: "更新 API 配置", exact: true });
    await expect(apiMenu).toHaveCSS("border-radius", "8px");
    await expect(apiMenu).toHaveCSS("padding", "4px");
    await expect(apiMenuItem).toHaveCSS("border-radius", "4px");
    await expect(apiMenuItem).toHaveCSS("padding", "8px 12px");
    await expect(apiMenuItem).toHaveCSS("height", "32px");
    await dialog.getByRole("button", { name: "移除 API 配置", exact: true }).click();
    const apiRemoval = page.getByRole("dialog", { name: "移除 API 配置及产品", exact: true });
    await expect(apiRemoval).toBeVisible();
    await apiRemoval.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.getByLabel("Bitget 更多操作", { exact: true }).click();
    await dialog.getByRole("button", { name: "更新 API 配置", exact: true }).click();
    await expect(dialog.getByLabel("API Key", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog.locator(".api-source-editor")).toHaveCount(0);

    const walletMenuTrigger = dialog.getByLabel("Bitget Wallet 更多操作", { exact: true });
    await walletMenuTrigger.click();
    const walletMenu = walletRow.locator(".api-row-menu-popover");
    await expect(walletMenu).toHaveCSS("opacity", "1");
    await page.addStyleTag({ content: sourceDialogScreenshotStyle });
    const screenshot = await dialog.screenshot({ animations: "disabled" });
    expect(screenshot).toMatchSnapshot(`bgw-configured-source-menu-${width}.png`);
    const removeWallet = dialog.getByRole("button", { name: "移除钱包", exact: true });
    await removeWallet.focus();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(removeWallet).toBeHidden();
    await expect(walletMenuTrigger).toBeFocused();
    await walletMenuTrigger.press("Enter");
    await dialog.getByRole("button", { name: "移除钱包", exact: true }).click();
    const walletRemoval = page.getByRole("dialog", { name: "移除钱包地址", exact: true });
    await expect(walletRemoval).toBeVisible();
    await walletRemoval.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.getByLabel("Bitget Wallet 更多操作", { exact: true }).click();
    await dialog.getByRole("button", { name: "修改钱包", exact: true }).click();
    await expect(walletRow.getByRole("textbox", { name: "钱包地址", exact: true })).toHaveValue(address);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await page.route("**/private/api/diagnostics/platform-capabilities", (route) => route.fulfill({
      status: 429, headers: { "Retry-After": "60" }, body: "",
    }));
    await dialog.getByRole("button", { name: "检测", exact: true }).click();
    await expect(dialog.getByRole("button", { name: /等待 .* 后可检测/ })).toBeDisabled();
    const close = dialog.getByRole("button", { name: "关闭", exact: true });
    await close.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.locator(".api-connection-row").filter({ hasText: "Coinbase Lending" }).getByRole("button", { name: "添加", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.locator(".action-menu-trigger")).toBeFocused();
  });
}

test("a delayed settings read cannot restore the previous wallet after a save", async ({ page }) => {
  await installLocalBgwPreview(page);
  const replacementAddress = "0x2222222222222222222222222222222222222222";
  let storedAddress = address;
  let reads = 0;
  let delayedReadFinished = false;
  let releaseOldRead;
  const oldReadGate = new Promise((resolve) => { releaseOldRead = resolve; });
  await page.route("**/private/api/wallet", async (route) => {
    if (route.request().method() === "GET") {
      const snapshot = storedAddress;
      reads += 1;
      if (reads === 2) {
        await oldReadGate;
        await route.fulfill({ json: { address: snapshot } });
        delayedReadFinished = true;
        return;
      }
      return route.fulfill({ json: { address: snapshot } });
    }
    expect(route.request().method()).toBe("PUT");
    storedAddress = route.request().postDataJSON().address;
    return route.fulfill({ json: { address: storedAddress } });
  });
  await page.route("**/private/api/credentials", (route) => route.fulfill({ json: { sources: [], manualSources: [] } }));
  await openBgwPreview(page);
  async function openSettings() {
    await page.locator(".action-menu-trigger").click();
    await page.getByRole("button", { name: "数据源设置", exact: true }).click();
  }
  const dialog = page.getByRole("dialog", { name: "数据源设置", exact: true });
  await openSettings();
  await expect(dialog.getByLabel("Bitget Wallet 更多操作")).toBeVisible();
  await expect(dialog).not.toContainText(address);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await openSettings();
  await expect.poll(() => reads).toBe(2);
  try {
    await expect(dialog.getByRole("status", { name: "正在读取钱包配置" })).toBeVisible();
    await expect(dialog.getByLabel("Bitget Wallet 更多操作")).toHaveCount(0);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await openSettings();
    await expect.poll(() => reads).toBe(3);

    const walletMenu = dialog.getByLabel("Bitget Wallet 更多操作");
    const editWallet = dialog.getByRole("button", { name: "修改钱包", exact: true });
    const input = dialog.getByRole("textbox", { name: "钱包地址", exact: true });
    await walletMenu.click();
    await editWallet.click();
    await expect(input).toHaveValue(address);
    await input.fill(replacementAddress);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(walletMenu).toHaveAttribute("aria-disabled", "false");
    await expect(input).toHaveCount(0);

    const oldResponse = page.waitForResponse((response) => response.url().endsWith("/private/api/wallet") && response.request().method() === "GET");
    releaseOldRead();
    await (await oldResponse).finished();
    await expect.poll(() => delayedReadFinished).toBe(true);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // A response from the previous opening must not restore its old address.
    await expect(dialog).not.toContainText(address);
    await walletMenu.click();
    await editWallet.click();
    await expect(input).toHaveValue(replacementAddress);
  } finally {
    releaseOldRead();
  }
});

test("an old cache response cannot overwrite a replacement wallet or cancel its pending daily refresh", async ({ page }) => {
  await page.clock.install({ time: new Date(previewAt) });
  let walletChanged = false;
  let delayNextCache = false;
  let oldCacheCaptured = false;
  let dailyRequests = 0;
  let releaseOldCache;
  const oldCacheGate = new Promise((resolve) => { releaseOldCache = resolve; });
  const reads = await installLocalBgwPreview(page, {
    holdingAmount: () => walletChanged ? 789.12 : 123.45,
    beforeProductFulfill: async (payload, request) => {
      if (request.method() === "GET" && delayNextCache) {
        delayNextCache = false;
        oldCacheCaptured = true;
        // A response begun under the old configuration carries both the old
        // holding and its old "already done today" marker.
        payload.dailyRefresh = { day: "2026-10-06", completed: true };
        await oldCacheGate;
      } else if (walletChanged && request.method() === "POST") {
        dailyRequests += 1;
        payload.dailyRefreshPending = dailyRequests === 1;
        payload.dailyRefresh = { day: "2026-10-06", completed: dailyRequests > 1 };
        payload.cache.state = dailyRequests === 1 ? "syncing" : "fresh";
      } else if (walletChanged) {
        payload.dailyRefresh = { day: "2026-10-06", completed: false };
      }
    },
  });
  const replacementAddress = "0x2222222222222222222222222222222222222222";
  await page.route("**/private/api/wallet", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { address: walletChanged ? replacementAddress : address } });
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postDataJSON()).toEqual({ address: replacementAddress });
    walletChanged = true;
    return route.fulfill({ json: { address: replacementAddress } });
  });
  await page.route("**/private/api/credentials", (route) => route.fulfill({ json: { sources: [], manualSources: [] } }));
  const row = await openBgwPreview(page);
  await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeEnabled();
  await expect.poll(() => reads.products).toBe(1);
  const currentTime = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(currentTime + 1000));

  // Start the next ordinary cache poll and retain its full old payload.
  delayNextCache = true;
  await page.clock.runFor(60_000);
  await expect.poll(() => oldCacheCaptured).toBe(true);
  await page.locator(".action-menu-trigger").click();
  await page.getByRole("button", { name: "数据源设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  await dialog.getByLabel("Bitget Wallet 更多操作").click();
  await dialog.getByRole("button", { name: "修改钱包", exact: true }).click();
  await dialog.getByRole("textbox", { name: "钱包地址" }).fill(replacementAddress);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByLabel("Bitget Wallet 更多操作")).toHaveAttribute("aria-disabled", "false");
  await expect.poll(() => dailyRequests).toBe(1);
  await expect(row.locator(".holding-summary")).toContainText("持仓 789.12");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const finishedBeforeRelease = reads.products;
  releaseOldCache();
  await expect.poll(() => reads.products).toBe(finishedBeforeRelease + 1);
  await page.clock.runFor(1);
  await expect(row.locator(".holding-summary")).toContainText("持仓 789.12");

  // The pending daily attempt must remain pending. Clearing it from the stale
  // response would turn this follow-up into a GET and fail the POST assertion.
  await page.clock.runFor(60_001);
  await expect.poll(() => dailyRequests).toBe(2);
  await expect.poll(() => reads.productMethods.at(-1)).toBe("POST");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await expect(row.locator(".holding-summary")).toContainText("持仓 789.12");
});

for (const width of [1280, 375]) {
  test(`shared quota menu keeps focus on the whole field and persists distinct modes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const requests = await installLocalBgwPreview(page, { onlyWallet: true });
    const row = await openBgwPreview(page);
    const input = row.getByRole("textbox", { name: "额度", exact: true });
    const mode = row.getByRole("combobox", { name: "额度类型", exact: true });
    const field = row.locator(".manual-field").filter({ has: page.getByRole("textbox", { name: "额度", exact: true }) });
    const control = field.locator(".manual-field-control");
    const edit = () => page.getByRole("button", { name: "编辑持仓", exact: true }).click();
    const save = async () => {
      await page.getByRole("button", { name: "保存持仓", exact: true }).click();
      await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
    };
    const selectMode = async (label) => {
      await mode.click();
      await page.getByRole("option", { name: label, exact: true }).click();
    };
    await edit();
    await input.scrollIntoViewIfNeeded();
    await expect(input).toHaveValue("不限额");
    await expect(control).toHaveCSS("border-radius", "8px");
    await expect(control).toHaveCSS("column-gap", "8px");
    await input.focus();
    await expect(input).toHaveCSS("outline-style", "none");
    await expect(input).toHaveCSS("box-shadow", "none");
    const fieldFocus = "rgba(82, 125, 95, 0.36) 0px 0px 0px 3px";
    await expect(control).toHaveCSS("box-shadow", fieldFocus);
    await expect(field).toHaveScreenshot(`quota-whole-field-focus-${width}.png`, { animations: "disabled" });
    await input.press("Tab");
    await expect(mode).toBeFocused();
    await expect(mode).toHaveCSS("box-shadow", "none");
    await expect(mode).toHaveCSS("outline-style", "none");
    await expect(control).toHaveCSS("box-shadow", fieldFocus);
    await mode.press("Enter");
    const menu = page.getByRole("listbox", { name: "额度类型", exact: true });
    await expect(menu).toHaveCSS("border-radius", "8px");
    await expect(menu).toHaveCSS("padding", "4px");
    await expect(menu.getByRole("option")).toHaveCount(2);
    await expect(menu.getByRole("option", { name: "限额", exact: true })).toBeVisible();
    await expect(menu.getByRole("option", { name: "不限额", exact: true })).toBeVisible();
    await expect(menu.getByRole("option", { name: "不限额", exact: true })).toHaveCSS("border-radius", "4px");
    await expect(menu).toHaveScreenshot(`quota-mode-menu-${width}.png`, { animations: "disabled" });
    await mode.press("Home");
    await mode.press("Enter");
    await expect(input).toHaveValue("");
    await expect(mode).toBeFocused();
    await expect(control).toHaveCSS("box-shadow", fieldFocus);
    await expect(row).toContainText("额度待填写");
    await expect(row.locator("td").nth(3)).toHaveText("—");
    await input.fill("0.01");
    await expect(input).toHaveValue("0.01");
    await input.fill("500");
    await expect(row).not.toContainText("额度待填写");
    await expect(control).toHaveCSS("column-gap", "8px");
    await expect(control).not.toContainText("USDC");
    await expect(field).toHaveScreenshot(`quota-limited-field-${width}.png`, { animations: "disabled" });
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(row.locator(".product-rate-headline")).toContainText("额度 不限额");
    expect(requests.saves).toHaveLength(0);

    await edit();
    await selectMode("限额");
    await input.fill("500");
    await save();
    expect(requests.saves.at(-1).overrides[productId]).toMatchObject({ firstTierLimit: 500, firstTierUnlimited: false });
    await page.reload();
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await expect(row.locator(".product-rate-headline")).toContainText("额度 0–500");
    await edit();
    await selectMode("不限额");
    requests.failNextSave = true;
    await page.getByRole("button", { name: "保存持仓", exact: true }).click();
    await expect(page.locator(".table-error-panel")).toContainText("保存失败");
    await expect(input).toHaveValue("不限额");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(row.locator(".product-rate-headline")).toContainText("额度 0–500");

    await edit();
    await input.fill("");
    await save();
    expect(requests.saves.at(-1).overrides[productId]).toMatchObject({ firstTierLimit: null, firstTierUnlimited: false });
    await page.reload();
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await expect(row).toContainText("额度待填写");
    await expect(row.locator(".product-rate-headline")).not.toContainText("不限额");
    await edit();
    await selectMode("不限额");
    await save();
    expect(requests.saves.at(-1).overrides[productId]).toMatchObject({ firstTierLimit: null, firstTierUnlimited: true });
    await page.reload();
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await expect(row.locator(".holding-summary")).toContainText("持仓 123.45 / 额度 不限额");
    await expect(row.getByRole("textbox", { name: "USDC 产品持仓" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("BGW shows its preset type and saves APR over legacy type settings", async ({ page }) => {
  const requests = await installLocalBgwPreview(page, {
    cached: true,
    legacyType: { manualKind: "fixed", termDays: 7, purchaseDate: "2026-10-01" },
  });
  const row = await openBgwPreview(page);
  await expect(row.getByText("活期理财", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  await expect(row.getByText("活期理财", { exact: true })).toBeVisible();
  await expect(row.getByRole("combobox", { name: "产品类型", exact: true })).toHaveCount(0);
  await expect(row.getByRole("textbox", { name: /活动期限|锁定期限/ })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "买入日", exact: true })).toHaveCount(0);
  await expect(row.locator(".holding-editor-readonly")).toContainText("123.45");
  await row.getByRole("textbox", { name: "年化利率", exact: true }).fill("7.25");
  await page.getByRole("button", { name: "保存持仓", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
  expect(requests.saves.at(-1).overrides[productId]).toMatchObject({ apr: 7.25, manualKind: null, termDays: null, purchaseDate: null });
  await page.reload();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await expect(row.getByText("活期理财", { exact: true })).toBeVisible();
  await expect(row.locator("td").nth(3)).toHaveText("7.25%");
});

test("the purchase calendar is a complete keyboard grid and hands focus on after the last control", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date(previewAt));
  await page.goto(`/private?asset=USDC&previewAt=${encodeURIComponent(previewAt)}`);
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  const row = page.locator("tr.product-row").filter({ hasText: "OKX" });
  await row.getByRole("combobox", { name: "产品类型", exact: true }).click();
  await page.getByRole("option", { name: "限时活期", exact: true }).click();
  await row.getByRole("textbox", { name: "活动期限", exact: true }).fill("180");
  const date = row.getByRole("button", { name: "买入日", exact: true });
  await expect(date).toHaveAccessibleDescription("选择日期");
  await date.press("Enter");
  const calendar = page.getByRole("dialog", { name: "选择买入日", exact: true });
  const day = (label) => calendar.getByRole("gridcell", { name: label, exact: true });
  await expect(calendar.getByRole("grid")).toBeVisible();
  await expect(calendar.getByRole("row")).toHaveCount(6);
  await expect(calendar.locator('[aria-current="date"]')).toBeFocused();
  // One tab stop in the grid, arrow keys move within it.
  await expect(calendar.locator('[role="gridcell"][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(day("2026 年 10 月 7 日")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(day("2026 年 10 月 14 日")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(day("2026 年 10 月 12 日")).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(day("2026 年 11 月 12 日")).toBeFocused();
  await expect(calendar.getByText("2026 年 11 月", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(calendar).toBeHidden();
  await expect(date).toContainText("2026 / 11 / 12");
  await expect(date).toHaveAccessibleDescription("2026 / 11 / 12");

  // Tab past the last control continues after the trigger instead of leaving the page.
  await date.press("Enter");
  await expect(calendar).toBeVisible();
  await calendar.getByRole("button", { name: "今天", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(calendar).toBeHidden();
  await expect(date).not.toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
});

for (const width of [1280, 375]) {
  test(`purchase calendar stays open when its visible anchor scrolls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.setFixedTime(new Date(previewAt));
    await page.goto(`/private?asset=USDC&previewAt=${encodeURIComponent(previewAt)}`);
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    const row = page.locator("tr.product-row").filter({ hasText: "OKX" });
    await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
    await expect(row.getByRole("textbox", { name: "额度", exact: true })).toBeVisible();
    await row.getByRole("combobox", { name: "产品类型", exact: true }).click();
    await page.getByRole("option", { name: "定期理财", exact: true }).click();
    await expect(row.getByRole("textbox", { name: "额度", exact: true })).toBeVisible();
    await row.getByRole("textbox", { name: "锁定期限", exact: true }).fill("7");
    const trigger = row.getByRole("button", { name: "买入日", exact: true });
    await trigger.click();
    const calendar = page.getByRole("dialog", { name: "选择买入日", exact: true });
    await expect(calendar).toHaveCSS("opacity", "1");
    const scroll = await page.evaluate(() => {
      const before = scrollY;
      scrollBy(0, before < document.documentElement.scrollHeight - innerHeight - 8 ? 8 : -8);
      return before;
    });
    await expect.poll(() => page.evaluate(() => scrollY)).not.toBe(scroll);
    await expect(trigger).toBeInViewport();
    await expect(calendar).toBeVisible();
    await calendar.getByRole("button", { name: "今天", exact: true }).click();
    await expect(trigger).toContainText("2026 / 10 / 06");
    await expect(calendar).toHaveCount(0);
  });
}

test("existing OKX manual quota uses the same menu without adding it to API-owned products", async ({ page }) => {
  await page.goto("/private?asset=USDC");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  const okx = page.locator("tr.product-row").filter({ hasText: "OKX" });
  const quotaInput = okx.getByRole("textbox", { name: "额度", exact: true });
  const quotaControl = okx.locator(".manual-field-control").filter({ has: page.getByRole("textbox", { name: "额度", exact: true }) });
  await expect(quotaInput).toHaveValue("500");
  await expect(quotaControl).not.toContainText("USDC");
  await okx.getByRole("combobox", { name: "额度类型", exact: true }).click();
  await page.getByRole("option", { name: "不限额", exact: true }).click();
  await expect(quotaInput).toHaveValue("不限额");
  await expect(quotaControl).not.toContainText("USDC");
  const binance = page.locator("tr.product-row").filter({ hasText: "Binance" }).first();
  await expect(binance.getByRole("combobox", { name: "额度类型", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "保存持仓", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await expect(okx.locator(".product-rate-headline")).toContainText("不限额");
});

test("saving unchanged manual quotas does not rewrite legacy rows just to add a mode flag", async ({ page }) => {
  const requests = await installLocalBgwPreview(page);
  await openBgwPreview(page);
  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  await page.getByRole("button", { name: "保存持仓", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑持仓", exact: true })).toBeVisible();
  expect(requests.saves).toHaveLength(0);
});

for (const width of [1280, 375]) {
  test(`manual quota and calendar icons align and menu options use primary text at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.setFixedTime(new Date(previewAt));
    await page.goto(`/private?asset=USDC&previewAt=${encodeURIComponent(previewAt)}`);
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
    const row = page.locator("tr.product-row").filter({ hasText: "OKX" });
    await row.getByRole("combobox", { name: "产品类型", exact: true }).click();
    const typeMenu = page.getByRole("listbox", { name: "产品类型", exact: true });
    expect((await typeMenu.boundingBox()).width).toBeLessThan(150);
    await expect(typeMenu.getByRole("option")).toHaveCount(3);
    await page.getByRole("option", { name: "限时活期", exact: true }).click();
    await row.getByRole("combobox", { name: "产品类型", exact: true }).click();
    await expect(typeMenu.getByRole("option", { name: "限时活期", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(typeMenu).toHaveScreenshot(`product-kind-menu-${width}.png`, { animations: "disabled" });
    await row.getByRole("combobox", { name: "产品类型", exact: true }).press("Escape");
    await row.getByRole("textbox", { name: "活动期限", exact: true }).fill("180");
    const quota = row.locator(".manual-field-control").filter({ has: page.getByRole("combobox", { name: "额度类型", exact: true }) });
    const date = row.getByRole("button", { name: "买入日", exact: true });
    await date.scrollIntoViewIfNeeded();
    const geometry = async (control) => control.evaluate((element) => {
      const frame = element.getBoundingClientRect();
      const icon = element.querySelector("svg").getBoundingClientRect();
      return { width: icon.width, height: icon.height, right: frame.right - icon.right,
        center: (icon.top + icon.bottom - frame.top - frame.bottom) / 2 };
    });
    const dateIcon = await geometry(date);
    const quotaIcon = await geometry(quota);
    expect(quotaIcon.width).toBe(dateIcon.width);
    expect(quotaIcon.height).toBe(dateIcon.height);
    expect(quotaIcon.right).toBeCloseTo(dateIcon.right, 1);
    expect(quotaIcon.center).toBeCloseTo(dateIcon.center, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const fields = row.locator(".manual-fields");
    await expect(fields).toHaveScreenshot(`quota-calendar-alignment-${width}.png`, { animations: "disabled" });
    await date.press("Enter");
    const calendar = page.getByRole("dialog", { name: "选择买入日" });
    await expect(calendar).toHaveCSS("border-radius", "8px");
    await expect(calendar).toHaveCSS("transition-duration", "0.12s");
    await expect(calendar.locator('[aria-current="date"]')).toBeFocused();
    await expect(calendar).toHaveCSS("opacity", "1");
    const bounds = await calendar.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(12);
    expect(bounds.y).toBeGreaterThanOrEqual(12);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 12);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(900 - 12);
    await page.keyboard.press("Escape");
    await expect(calendar).toBeHidden();
    await expect(date).toBeFocused();
    await row.getByRole("combobox", { name: "额度类型", exact: true }).click();
    const menu = page.getByRole("listbox", { name: "额度类型", exact: true });
    const unselected = menu.getByRole("option", { name: "不限额", exact: true });
    await expect(unselected).toHaveAttribute("aria-selected", "false");
    await expect(unselected).toHaveCSS("color", "rgb(24, 32, 29)");
    await expect(unselected).toHaveCSS("font-weight", "400");
    await expect(menu.getByRole("option", { name: "限额", exact: true })).toHaveCSS("font-weight", "600");
    await expect(menu).toHaveScreenshot(`quota-unselected-text-${width}.png`, { animations: "disabled" });
    const separator = () => row.getByRole("combobox", { name: "额度类型", exact: true }).evaluate((element) => {
      const style = getComputedStyle(element, "::before");
      return { height: style.height, borderWidth: style.borderLeftWidth, borderStyle: style.borderLeftStyle };
    });
    const limitedSeparator = await separator();
    expect(limitedSeparator).toEqual({ height: "12px", borderWidth: "1px", borderStyle: "solid" });
    await unselected.click();
    await expect(row.getByRole("textbox", { name: "额度", exact: true })).toHaveValue("不限额");
    expect(await separator()).toEqual(limitedSeparator);
    const unlimitedIcon = await geometry(quota);
    expect(unlimitedIcon.right).toBeCloseTo(dateIcon.right, 1);
    await expect(fields).toHaveScreenshot(`quota-unlimited-separator-${width}.png`, { animations: "disabled" });
  });
}

test("Coinbase Lending wallet is configured independently of Bitget Wallet", async ({ page }) => {
  await installLocalBgwPreview(page);
  await page.route("**/private/api/wallet", (route) => route.fulfill({ json: { address } }));
  let baseAddress = null;
  let firstBaseRead = true;
  const writes = [];
  await page.route("**/private/api/wallet?accountId=coinbase-lending-base", (route) => {
    const method = route.request().method();
    if (method === "GET" && firstBaseRead) {
      firstBaseRead = false;
      return route.fulfill({ status: 500, json: { error: "模拟配置读取失败" } });
    }
    if (method === "PUT") {
      baseAddress = route.request().postDataJSON().address;
      writes.push([method, baseAddress]);
    } else if (method === "DELETE") {
      baseAddress = null;
      writes.push([method, baseAddress]);
    }
    return route.fulfill({ json: { address: baseAddress } });
  });
  await openBgwPreview(page);
  await page.locator(".action-menu-trigger").click();
  await page.getByRole("button", { name: "数据源设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  const morph = dialog.locator(".api-connection-row").filter({ hasText: "Bitget Wallet" });
  const base = dialog.locator(".api-connection-row").filter({ hasText: "Coinbase Lending" });
  await expect(morph).toContainText("自动同步 Morph 链上 Gauntlet 金库的 USDC 持仓");
  const loadError = dialog.getByRole("alert").filter({ hasText: "Coinbase Lending 钱包配置读取失败" });
  await expect(loadError).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await loadError.getByRole("button", { name: "重试读取钱包" }).click();
  await expect(loadError).toHaveCount(0);
  await expect(base).toContainText("自动同步 Base 链上 Core 和 High Yield 金库的 USDC 持仓");
  await expect(base.locator("img.account-badge")).toHaveAttribute("src", "/platforms/coinbase.webp");
  await base.getByRole("button", { name: "添加", exact: true }).click();
  const nextAddress = "0x" + "2".repeat(40);
  await base.getByRole("textbox", { name: "钱包地址" }).fill(nextAddress);
  await base.getByRole("button", { name: "保存", exact: true }).click();
  await expect(base).toContainText("已配置");
  const menu = base.getByLabel("Coinbase Lending 更多操作");
  await expect(menu).toHaveAttribute("aria-disabled", "false");
  await menu.click();
  await base.getByRole("button", { name: "移除钱包", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "移除钱包地址" });
  await expect(confirmation).toContainText("Coinbase Lending");
  await confirmation.getByRole("button", { name: "确认移除钱包" }).click();
  await expect(base).toContainText("未配置");
  await expect(base.getByRole("button", { name: "添加", exact: true })).toBeEnabled();
  await expect(morph).toContainText("已配置");
  expect(writes).toEqual([["PUT", nextAddress], ["DELETE", null]]);
});

test("Coinbase vault names and shared quota and Kraken calendar terms appear on held products", async ({ page }) => {
  const variants = ["Core", "High Yield"].map((variant, index) => bgwProduct({
    id: "coinbase-vault-" + index,
    identityKey: "coinbase-vault-" + index,
    accountId: "coinbase-lending-base", exchange: "coinbase-lending", region: "base",
    productVariant: variant,
  }));
  const fixed = bgwProduct({
    id: "kraken-fixed", identityKey: "kraken-fixed", accountId: "kraken",
    exchange: "kraken", region: "global", productType: "fixed", termMonths: 36,
    productDataMode: "api", apiAccess: "authenticated", holdingRateStatus: "unverified", rateUnit: "APY",
    rateCoverage: "complete", aprStatus: "available",
    tiers: [{ id: "kraken-fixed-tier", min: 0, max: null, maxStatus: "unlimited", apr: 6.02, apy: 6.2 }],
    source: { kind: "live", label: "Kraken APY", fetchedAt: previewAt },
  });
  await installLocalBgwPreview(page, {
    onlyWallet: true,
    beforeProductFulfill(payload) {
      for (const row of [...variants, fixed]) {
        payload.products.push(row);
        payload.holdingUpdates[row.id] = row.exchange === "coinbase-lending" ? 300_000_000_000 : 100;
        payload.holdingSourceIds.push(row.id);
        payload.holdingSyncStates[row.id] = "synced";
      }
    },
  });
  await openBgwPreview(page);
  for (const product of variants) {
    const row = page.locator(`[data-product-row-id="${product.id}"]`);
    await expect(row.getByText(`Coinbase ${product.productVariant}`, { exact: true })).toBeVisible();
    await expect(row.getByText("活期理财", { exact: true })).toBeVisible();
    await expect(row.getByText("额度 0–5,000,000", { exact: true })).toBeVisible();
  }
  await page.getByText("额度 0–5,000,000", { exact: true }).first().hover();
  await expect(page.getByRole("tooltip")).toHaveText("Coinbase Lending 共享 500 万 USDC 额度。");
  const row = page.locator('[data-product-row-id="kraken-fixed"]');
  await expect(row.getByText("36 个月", { exact: true })).toBeVisible();
  await expect(row.locator(".product-rate-headline")).toContainText("额度 不限额");
  await expect(row.locator(".holding-summary")).toContainText("持仓 100.00 / 额度 不限额");
  await expect(row.locator(".product-rate-headline .status-chip")).toHaveText("6.02%");
  await expect(row.getByText(/锁定利率未核实、到期日未核实，不参与收益计算/)).toBeVisible();
  await expect(row.locator("td").nth(3)).toHaveText("—");

  await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
  for (const product of variants) {
    const vaultRow = page.locator(`[data-product-row-id="${product.id}"]`);
    await expect(vaultRow.getByText(`Coinbase ${product.productVariant}`, { exact: true })).toBeVisible();
    await expect(vaultRow.getByText("额度", { exact: true })).toHaveCount(0);
    await expect(vaultRow.getByRole("textbox", { name: "年化利率", exact: true })).toBeVisible();
    const holding = vaultRow.locator(".holding-editor-readonly-compact");
    await expect(holding.getByText("300,000,000,000.00", { exact: true })).toBeVisible();
    await expect(holding.getByText("API 同步", { exact: true })).toHaveCSS("white-space", "nowrap");
  }
});
