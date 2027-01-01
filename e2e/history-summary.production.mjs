import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { moduleLoader } from "../tests/helpers/load-ts.mjs";

const { localPrivateProductsPreview, localPrivateHoldingsPreview } = moduleLoader()("@/lib/local-preview");
const productId = "bn-g-usdt";
const at = new Date("2026-10-20T10:00:00Z");
const startupAssets = JSON.parse(readFileSync(new URL("../.cloudflare/output/v1/workers/default/assets/startup-assets.json", import.meta.url), "utf8"));
const assetPath = (file) => new URL(file, "http://127.0.0.1:3001").pathname;
const dashboardPaths = new Set(startupAssets.scripts.dashboard.map(assetPath));
const shellPaths = new Set(startupAssets.scripts["private-dashboard-client"].map(assetPath));

async function fixture(page, { failFirst = false, failRead = false, delayHistory = false, failModule = false, dailyRefreshDue = false } = {}) {
  const products = localPrivateProductsPreview(at);
  delete products.changeEvents;
  const events = Array.from({ length: 60 }, (_, i) => ({
    id: `event-${i}`, productId, type: "rate", title: `记录 ${i}`,
    before: "8.00%", after: "5.00%", source: "手动刷新",
    observedAt: new Date(at.getTime() - i * 60_000).toISOString(),
    attention: i === 0 || i === 59,
  }));
  let pages = 0, writes = 0, productReads = 0;
  const refreshParts = [];
  const waitingForCompanion = new Map();
  let releaseHistory;
  const historyGate = new Promise((resolve) => { releaseHistory = resolve; });
  const summary = () => ({ productId, eventCount: events.length, unreadCount: events.filter((e) => e.attention && !e.readAt).length });
  // All account APIs are synthetic. Never forward a request to an authenticated service.
  await page.route("**/private/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/session")) return route.fulfill({ json: { email: "test@example.invalid" } });
    if (url.pathname.endsWith("/holdings") && request.method() === "GET") return route.fulfill({ json: localPrivateHoldingsPreview(at) });
    if (url.pathname.endsWith("/products")) {
      productReads++;
      const isRefresh = request.method() === "POST";
      if (isRefresh) {
        const runId = request.headers()["x-stable-earn-refresh-id"];
        const group = request.headers()["x-stable-earn-refresh-group"];
        const mode = url.searchParams.has("visit") ? "daily" : "manual";
        expect(runId).toBeTruthy();
        expect(["http", "background"]).toContain(group);
        if (group === "http" && !refreshParts.some((part) => part.runId === runId && part.group === "background")) {
          // A client that waits for the first response before starting the next cannot finish.
          await new Promise((resolve) => waitingForCompanion.set(runId, resolve));
        }
        refreshParts.push({ runId, group, mode });
        waitingForCompanion.get(runId)?.();
        waitingForCompanion.delete(runId);
        if (group === "http") return route.fulfill({ status: 204 });
      }
      return route.fulfill({
        headers: isRefresh ? { "x-stable-earn-refresh-result": "1" } : {},
        json: { ...products, historySummaries: [summary()], dailyRefresh: { day: "2026-10-20", completed: !dailyRefreshDue || isRefresh } },
      });
    }
    if (url.pathname.endsWith("/product-history")) {
      if (request.method() === "GET") {
        pages++;
        if (delayHistory) await historyGate;
        if (failFirst) { failFirst = false; return route.fulfill({ status: 503, json: { error: "test failure" } }); }
        const cursor = url.searchParams.get("cursor");
        const boundary = cursor === null ? null : JSON.parse(cursor);
        const ordered = [...events].sort((a, b) => a.observedAt === b.observedAt
          ? a.id === b.id ? 0 : a.id < b.id ? 1 : -1
          : a.observedAt < b.observedAt ? 1 : -1);
        const remaining = ordered.filter((item) => !boundary || item.observedAt < boundary.observedAt
          || (item.observedAt === boundary.observedAt && item.id < boundary.id));
        const items = remaining.slice(0, 50);
        const last = items.at(-1);
        return route.fulfill({ json: { events: items, nextCursor: remaining.length > items.length
          ? JSON.stringify({ observedAt: last.observedAt, id: last.id }) : null } });
      }
      writes++;
      if (failRead) return route.fulfill({ status: 503, json: { error: "test failure" } });
      const { eventIds, productId: requestedProduct } = request.postDataJSON();
      expect(requestedProduct).toBe(productId);
      expect(eventIds.length).toBeLessThanOrEqual(50);
      for (const item of events) if (eventIds.includes(item.id)) item.readAt = at.toISOString();
      return route.fulfill({ json: { eventIds, readAt: at.toISOString(), historySummary: summary() } });
    }
    return route.fulfill({ status: 403, json: { error: "unexpected account request blocked" } });
  });
  if (failModule) await page.route((url) => dashboardPaths.has(url.pathname), (route) => route.abort());
  await page.goto("/private?diagnostics=1");
  if (!failModule) await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const row = page.locator("tr.product-row").filter({ hasText: "Binance Global" }).filter({ hasText: "活期理财" }).first();
  const trigger = row.locator(".product-history-trigger");
  const dialog = page.getByRole("dialog", { name: "产品变更记录" });
  return { trigger, dialog, events, refreshParts, pages: () => pages, writes: () => writes, reads: () => productReads,
    releaseHistory, allowReads: () => { failRead = false; },
    async refresh() {
      const before = productReads;
      await page.getByRole("heading", { name: "USDT 持仓" }).click();
      await page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true }).click();
      await expect.poll(() => productReads).toBeGreaterThan(before);
      await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    },
  };
}

test("daily opening and one manual click each send two parallel HTTP requests without an extra cache poll", async ({ page }) => {
  const f = await fixture(page, { dailyRefreshDue: true });
  expect(f.reads()).toBe(3);
  await f.refresh();
  expect(f.reads()).toBe(5);
  for (const mode of ["daily", "manual"]) {
    const parts = f.refreshParts.filter((part) => part.mode === mode);
    expect(parts.map((part) => part.group).sort()).toEqual(["background", "http"]);
    expect(new Set(parts.map((part) => part.runId)).size).toBe(1);
  }
  expect(new Set(f.refreshParts.map((part) => part.runId)).size).toBe(2);
});

test("production HTML preloads dashboard resources before the shell finishes, without duplicate downloads", async ({ page }) => {
  await fixture(page);
  const html = await (await page.request.get("/private")).text();
  const preloadPaths = new Set([...html.matchAll(/<link\b[^>]*>/g)]
    .map(([tag]) => /\brel="modulepreload"/.test(tag) ? tag.match(/\bhref="([^"]+)"/)?.[1] : undefined)
    .filter(Boolean).map(assetPath));
  expect(dashboardPaths.size).toBeGreaterThan(0);
  for (const file of startupAssets.dashboardPreloads) expect(preloadPaths.has(assetPath(file))).toBe(true);
  for (const path of dashboardPaths) expect(preloadPaths.has(path)).toBe(true);
  const resources = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => ({
    name: entry.name, start: entry.startTime, end: entry.responseEnd, initiator: entry.initiatorType,
  })));
  const dashboard = resources.filter((entry) => dashboardPaths.has(assetPath(entry.name)));
  const shell = resources.filter((entry) => shellPaths.has(assetPath(entry.name)));
  expect(shell.length).toBeGreaterThan(0);
  // Chromium may classify modulepreload as "other"; request ordering and
  // a single resource entry, not that label, prove early fetching and reuse.
  for (const path of dashboardPaths) {
    const downloads = dashboard.filter((entry) => assetPath(entry.name) === path);
    expect(downloads).toHaveLength(1);
    expect(downloads[0].start).toBeLessThanOrEqual(Math.max(...shell.map((entry) => entry.end)));
  }
});

test("production diagnostics label generated scripts without exposing their URLs or fetching another map", async ({ page }) => {
  const publishedMap = await page.request.get("/startup-assets.json");
  expect(publishedMap.status()).toBe(200);
  expect(await publishedMap.json()).toEqual(startupAssets);
  const mappingRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/startup-assets.json")) mappingRequests.push(request.url());
  });
  await fixture(page);
  const diagnostics = page.getByRole("complementary", { name: "页面启动诊断" });
  await expect(diagnostics).toContainText("仪表盘脚本");
  await expect(diagnostics).toContainText("私人页外框脚本");
  await expect(diagnostics).not.toContainText("/_next/");
  await expect(diagnostics).not.toContainText("test@example.invalid");
  expect(mappingRequests).toEqual([]);
});

test("a production modulepreload/import failure retains the shell and never starts account reads", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const f = await fixture(page, { failModule: true });
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("页面加载失败，数据无法显示。请刷新页面。");
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  expect(f.reads()).toBe(0);
  expect(f.pages()).toBe(0);
  expect(errors).toEqual([]);
});

test("summary-only first screen does not request details; old unread alerts stay until their page is presented", async ({ page }) => {
  const f = await fixture(page, { delayHistory: true });
  expect(f.pages()).toBe(0);
  expect(f.reads()).toBe(1);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  await f.trigger.click();
  await expect(f.dialog.locator(".product-history-loading")).toBeVisible();
  expect(f.writes()).toBe(0);
  f.releaseHistory();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(50);
  await expect.poll(f.writes).toBe(1);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  expect(f.events.find((e) => e.id === "event-59").readAt).toBeUndefined();
  await f.dialog.getByRole("button", { name: "加载更早记录" }).click();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(60);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录");
  expect(f.writes()).toBe(2);
});

test("summary revision refreshes the latest page and retains loaded older pages, even for backdated inserts", async ({ page }) => {
  const f = await fixture(page);
  await f.trigger.click();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(50);
  await f.dialog.getByRole("button", { name: "加载更早记录" }).click();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(60);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录");
  f.events.unshift({ ...f.events[0], id: "new-head", title: "刷新后新记录", readAt: undefined });
  const pages = f.pages();
  await f.refresh();
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  await f.trigger.click();
  await expect(f.dialog.getByText("刷新后新记录", { exact: true })).toBeVisible();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(61);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录");
  // Both already-loaded pages must be reconciled before confirming this
  // revision, not just the newest 50 records.
  expect(f.pages()).toBe(pages + 2);
  await f.refresh();
  await f.trigger.click();
  expect(f.pages()).toBe(pages + 2); // read-state-only changes do not invalidate details
  f.events.push({ ...f.events[0], id: "backdated", title: "补记的更早记录", observedAt: "2020-01-01T00:00:00Z", readAt: undefined });
  await f.refresh();
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  await f.trigger.click();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(62);
  await expect(f.dialog.getByText("补记的更早记录", { exact: true })).toBeVisible();
  await expect(f.trigger).toHaveAccessibleName("查看变更记录");
  expect(f.pages()).toBe(pages + 4);
  expect(f.events.find((item) => item.id === "backdated").readAt).toBe(at.toISOString());
});

test("detail failures and failed read acknowledgements never clear the summary dot", async ({ page }) => {
  const f = await fixture(page, { failFirst: true, failRead: true });
  await f.trigger.click();
  await expect(f.dialog.getByRole("button", { name: "加载失败，点击重试" })).toBeVisible();
  expect(f.writes()).toBe(0);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  await f.dialog.getByRole("button", { name: "加载失败，点击重试" }).click();
  await expect(f.dialog.locator(".product-history-event")).toHaveCount(50);
  await expect.poll(f.writes).toBeGreaterThan(0);
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
  f.allowReads();
  await page.getByRole("heading", { name: "USDT 持仓" }).click();
  await f.trigger.click();
  await expect.poll(() => f.events[0].readAt).toBe(at.toISOString());
  await expect(f.trigger).toHaveAccessibleName("查看变更记录，有需要关注的变化");
});
