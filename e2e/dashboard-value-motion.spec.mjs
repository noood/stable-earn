import { expect, test } from "@playwright/test";

const previewAt = "2026-10-06T10:00:00.000Z";
const refreshPreview = `/private?syncScenario=value-refresh&previewAt=${encodeURIComponent(previewAt)}`;
const openingPreview = `/private?syncScenario=metric-roll&previewAt=${encodeURIComponent(previewAt)}`;

async function pauseMetricRolls(page) {
  await page.addInitScript(() => {
    window.metricClocks = [];
    window.valueFlashes = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".metric-digit-strip, .metric-value-display")) {
        animation.pause();
        window.metricClocks.push(animation);
      } else if (this.matches("[data-attention-highlight]") && frames[0]?.backgroundColor) {
        animation.pause();
        window.valueFlashes.push({ target: this.tagName, duration: options.duration, color: frames[0].backgroundColor });
      }
      return animation;
    };
  });
}

test("polling and manual refresh highlight all USDT rows with an unread red dot", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(previewAt) });
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/private/api/products") requests.push([request.method(), url.searchParams.get("motionStep")]);
  });
  await page.goto(refreshPreview);
  const total = page.locator(".metric-item-highlight .metric-value");
  const rows = page.locator("tr.product-row");
  const changedRow = rows.filter({ hasText: "Binance Bahrain" });
  const cachedRow = rows.filter({ hasText: "Binance Global" });
  const ordinaryRow = rows.filter({ hasText: "Bitget" });
  await expect(total).toHaveText("325.00");
  await expect(ordinaryRow.locator(".product-history-dot")).toBeVisible();
  await expect(ordinaryRow).toContainText("持仓 145.00");
  await expect(cachedRow).toContainText("5.40%");
  await expect(page.locator("[data-attention-highlight], [data-value-rolling]")).toHaveCount(0);

  await page.clock.runFor(60_010);
  await expect(total).toHaveText("770.00");
  expect(requests).toEqual([["GET", null], ["GET", "1"]]);
  await expect(changedRow.locator("td").nth(1)).toContainText("额度 0–400");
  await expect(changedRow.locator("td").nth(1)).toContainText("9.40%");
  await expect(changedRow.locator("td").nth(2)).toContainText("持仓 620.00");
  await expect(changedRow.locator("td").nth(3)).toHaveText("6.95%");
  await expect(changedRow).toHaveAttribute("data-attention-highlight", "1");
  await expect(changedRow.locator("td")).toHaveCount(5);
  await expect(changedRow.locator(".product-history-dot")).toBeVisible();
  await expect(ordinaryRow).toContainText("持仓 150.00");
  await expect(ordinaryRow.locator(".product-history-dot")).toBeVisible();
  await expect(cachedRow).toContainText("5.95%");
  await expect(ordinaryRow).toHaveAttribute("data-attention-highlight", "1");
  await expect(cachedRow).not.toHaveAttribute("data-attention-highlight");
  await expect(page.locator("[data-attention-highlight]")).toHaveCount(2);
  await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
  await page.evaluate(() => Promise.all([
    document.fonts.ready,
    ...Array.from(document.images, (image) => image.decode().catch(() => undefined)),
  ]));
  await expect(page).toHaveScreenshot("value-refresh-usdt.png", { animations: "disabled", caret: "hide" });

  await page.getByRole("button", { name: "模拟刷新" }).click();
  await expect(total).toHaveText("325.00");
  expect(requests.at(-1)).toEqual(["POST", "2"]);
  await expect(changedRow).toHaveAttribute("data-attention-highlight", "2");
  await expect(ordinaryRow).toHaveAttribute("data-attention-highlight", "2");
  const ordinaryHistory = ordinaryRow.getByRole("button", { name: /查看变更记录/ });
  await ordinaryHistory.click();
  await expect(ordinaryRow.locator(".product-history-dot")).toHaveCount(0);
  await ordinaryHistory.press("Escape");

  await page.getByRole("button", { name: "模拟刷新" }).click();
  await expect(total).toHaveText("770.00");
  await expect(changedRow).toHaveAttribute("data-attention-highlight", "3");
  await expect(ordinaryRow).not.toHaveAttribute("data-attention-highlight");
  await page.getByRole("button", { name: "USDC", exact: true }).click();
  await expect(page.locator("[data-attention-highlight], [data-value-rolling]")).toHaveCount(0);
  await page.getByRole("button", { name: "USDT", exact: true }).click();
  await expect(total).toHaveText("770.00");
  await expect(ordinaryRow.locator(".product-history-dot")).toHaveCount(0);
  await expect(page.locator("[data-attention-highlight], [data-value-rolling]")).toHaveCount(0);
});

test("polling rolls to a newly committed snapshot and keeps repeated reads static", async ({ page }) => {
  await pauseMetricRolls(page);
  await page.clock.install({ time: new Date(previewAt) });
  await page.route("**/private/api/products?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("motionStep") !== "2") return route.continue();
    url.searchParams.set("motionStep", "1");
    await route.fulfill({ response: await route.fetch({ url: url.href }) });
  });
  await page.goto(refreshPreview);
  const metric = page.locator(".metric-item-highlight");
  const total = metric.locator(".metric-value");
  await expect(metric).toHaveAttribute("data-value-rolling", "0");
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("325.00");

  await page.clock.runFor(60_010);
  await expect(metric).toHaveAttribute("data-value-rolling", "1");
  await expect(total.locator("output")).toHaveAttribute("aria-label", "770.00");
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("770.00");
  const rollCount = await page.evaluate(() => window.metricClocks.length);

  const repeated = page.waitForResponse((response) => new URL(response.url()).searchParams.get("motionStep") === "2");
  await page.clock.runFor(60_010);
  await (await repeated).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(metric).not.toHaveAttribute("data-value-rolling");
  expect(await page.evaluate(() => window.metricClocks.length)).toBe(rollCount);
});

test("a queued refresh keeps the old total until one rolled result and scoped failure arrive", async ({ page }) => {
  await pauseMetricRolls(page);
  await page.clock.install({ time: new Date(previewAt) });
  let posts = 0;
  let polls = 0;
  let committed = false;
  await page.route("**/private/api/products?**", async (route) => {
    const url = new URL(route.request().url());
    const manual = route.request().method() === "POST";
    if (manual) posts++;
    else if (posts) polls++;
    url.searchParams.set("motionStep", committed ? "1" : "0");
    const response = await route.fetch({ url: url.href });
    const data = await response.json();
    if (posts && !committed) data.cache.state = "syncing";
    if (committed) {
      data.partial = true;
      data.failures = ["Kraken 持仓获取失败"];
    }
    await route.fulfill({ response, json: { ...data, refreshQueued: manual } });
  });
  await page.goto(refreshPreview);
  const metric = page.locator(".metric-item-highlight");
  const total = metric.locator(".metric-value");
  const notice = page.locator(".sync-notice");
  await expect(metric).toHaveAttribute("data-value-rolling", "0");
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("325.00");

  const refresh = page.getByRole("button", { name: "模拟刷新" });
  await refresh.click();
  await expect(notice).toContainText("今日数据正在更新中");
  await expect(refresh).toBeDisabled();
  await page.clock.runFor(3_010);
  await expect.poll(() => polls).toBe(1);
  await expect(total).toHaveText("325.00");
  await expect(metric).not.toHaveAttribute("data-value-rolling");

  committed = true;
  await page.clock.runFor(3_010);
  await expect(metric).toHaveAttribute("data-value-rolling", "1");
  await expect(notice).toContainText("Kraken 持仓获取失败");
  await expect(refresh).toBeEnabled();
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("770.00");
  expect(posts).toBe(1);
});

test("normal refresh uses the displayed red dot from history summaries in USDC", async ({ page }) => {
  const productId = "preview-bgw-morph-usdc";
  let unreadCount = 1;
  let refreshFailed = false;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/private/api/products?**", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (refreshFailed) data.cache.state = "stale";
    await route.fulfill({ response, json: {
      ...data,
      changeEvents: [],
      historySummaries: [{ productId, eventCount: 1, unreadCount }],
    } });
  });
  await page.goto(`/private?asset=USDC&previewAt=${encodeURIComponent(previewAt)}`);
  const row = page.getByRole("row").filter({ hasText: "Bitget Wallet" });
  const dot = row.locator(".product-history-dot");
  const refresh = page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });
  await expect(dot).toBeVisible();
  await expect(row).not.toHaveAttribute("data-attention-highlight");

  await refresh.click();
  await expect(row).toHaveAttribute("data-attention-highlight", "1");
  await refresh.click();
  await expect(row).toHaveAttribute("data-attention-highlight", "2");

  refreshFailed = true;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(dot).toBeVisible();
  await expect(row).not.toHaveAttribute("data-attention-highlight");

  refreshFailed = false;
  unreadCount = 0;
  await refresh.click();
  await expect(dot).toHaveCount(0);
  await expect(row).not.toHaveAttribute("data-attention-highlight");
});

for (const preview of [
  {
    pageName: "private",
    path: openingPreview,
    finalTotal: "2,760.00",
  },
  {
    pageName: "signed-out",
    path: "/",
    finalTotal: "930.00",
  },
]) {
  test(`${preview.pageName} opening metrics display final values directly with reduced motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(preview.path);
    const total = page.locator(".metric-item-highlight .metric-value");
    await expect(total).toHaveText(preview.finalTotal);
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    await expect(total.locator("output")).toHaveAttribute("aria-label", preview.finalTotal);
  });

  test(`${preview.pageName} opening metrics roll changed digits once and expose the final value`, async ({ page }) => {
    await pauseMetricRolls(page);
    await page.goto(preview.path);
    const metric = page.locator(".metric-item-highlight");
    const total = metric.locator(".metric-value");
    await expect(metric).toHaveAttribute("data-value-rolling", "0");
    await expect(total.locator(".metric-digit")).not.toHaveCount(0);
    await expect(total.locator("output")).toHaveAttribute("aria-label", preview.finalTotal);
    const timings = await page.evaluate(() => window.metricClocks.map((clock) => {
      const { duration, easing } = clock.effect.getTiming(); return { duration, easing };
    }));
    const durations = timings.map((timing) => timing.duration);
    expect(durations.length).toBeGreaterThan(0);
    expect(timings.every((timing) => timing.duration === 400 && timing.easing === "cubic-bezier(0.1, 0.6, 0.4, 1)")).toBe(true);
    const samples = await total.evaluate((element) => {
      const strips = [...element.querySelectorAll(".metric-digit-strip")];
      const initial = strips.map((strip) => new DOMMatrix(getComputedStyle(strip).transform).m42);
      const width = element.querySelector("output").getBoundingClientRect().width;
      window.metricClocks.forEach((clock) => { clock.currentTime = 300; });
      return { initial, middle: strips.map((strip) => new DOMMatrix(getComputedStyle(strip).transform).m42), width };
    });
    expect(samples.initial.every((y) => y === 0)).toBe(true);
    expect(samples.middle).not.toEqual(samples.initial);
    await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
    await expect(total).toHaveText(preview.finalTotal);
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    await expect(total.locator(".metric-digit")).toHaveCount(0);
    const finalWidth = await total.locator("output").evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.abs(finalWidth - samples.width)).toBeLessThan(1);
    await page.getByRole("button", { name: "USDC", exact: true }).click();
    await expect(metric).toContainText("总持仓 · USDC");
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    expect(await page.evaluate(() => window.metricClocks.length)).toBe(durations.length);
  });
}

test("manual refresh rolls only changed digits and flashes the entire attention row in pale red", async ({ page }) => {
  await pauseMetricRolls(page);
  await page.goto(refreshPreview);
  const metric = page.locator(".metric-item-highlight");
  const total = metric.locator(".metric-value");
  await expect(metric).toHaveAttribute("data-value-rolling", "0");
  await page.evaluate(() => {
    window.metricClocks.forEach((clock) => clock.finish());
    window.metricClocks.length = 0;
  });
  await expect(total).toHaveText("325.00");
  await page.getByRole("button", { name: "模拟刷新" }).click();
  await expect(metric).toHaveAttribute("data-value-rolling", "1");
  await expect(total.locator("output")).toHaveAttribute("aria-label", "770.00");
  await expect(page.locator("[data-value-rolling]")).toHaveCount(6);
  expect(await total.locator(".metric-digit").evaluateAll((slots) => slots.map((slot) => slot.dataset.place))).toEqual(["4", "3", "2"]);
  const durations = await page.evaluate(() => window.metricClocks.map((clock) => clock.effect.getTiming().duration));
  expect(durations.length).toBeGreaterThan(6);
  expect(durations.every((duration) => duration === 400)).toBe(true);
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("770.00");
  await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
  await expect(total.locator(".metric-digit")).toHaveCount(0);
  const flash = {
    target: "TR", duration: 1200, color: "color-mix(in srgb, var(--danger-surface) 25%, var(--surface))",
  };
  await expect.poll(() => page.evaluate(() => window.valueFlashes)).toEqual([flash, flash]);
  const changedRow = page.locator("tr[data-attention-highlight]").filter({ hasText: "Binance Bahrain" });
  const paintedColor = await changedRow.evaluate((row) => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    context.fillStyle = getComputedStyle(row).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
  expect(paintedColor).toEqual([254, 251, 251, 255]);
});

test("manual refresh skips unchanged values and totals affected by a holding fallback", async ({ page }) => {
  let refreshCount = 0;
  await page.route("**/private/api/products?**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const url = new URL(request.url());
    url.searchParams.set("motionStep", String(refreshCount++));
    const response = await route.fetch({ url: url.href });
    const data = await response.json();
    if (refreshCount === 2) data.holdingFallbacks = { "bn-bh-usdt": previewAt };
    await route.fulfill({ response, json: data });
  });
  await pauseMetricRolls(page);
  await page.goto(refreshPreview);
  const metric = page.locator(".metric-item-highlight");
  const total = metric.locator(".metric-value");
  await expect(metric).toHaveAttribute("data-value-rolling", "0");
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("325.00");
  const refresh = page.getByRole("button", { name: "模拟刷新" });

  await refresh.click();
  await expect.poll(() => refreshCount).toBe(1);
  await expect(refresh).toBeEnabled();
  await expect(total).toHaveText("325.00");
  await expect(page.locator("[data-value-rolling]")).toHaveCount(0);

  await refresh.click();
  await expect(total).toHaveText("770.00");
  await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
});

test("changing the motion preference stops the active wheel and restores readable text", async ({ page }) => {
  await pauseMetricRolls(page);
  await page.goto(openingPreview);
  const metric = page.locator(".metric-item-highlight");
  await expect(metric).toHaveAttribute("data-value-rolling", "0");
  await expect(metric.locator(".metric-digit")).not.toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(metric.locator(".metric-value")).toHaveText("2,760.00");
  await expect(page.locator("[data-value-rolling], .metric-digit")).toHaveCount(0);
});

test("a second manual refresh continues the wheel from its current position", async ({ page }) => {
  await pauseMetricRolls(page);
  await page.goto(refreshPreview);
  await expect(page.locator(".metric-item-highlight")).toHaveAttribute("data-value-rolling", "0");
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  const total = page.locator(".metric-item-highlight .metric-value");
  await expect(total).toHaveText("325.00");
  const refresh = page.getByRole("button", { name: "模拟刷新" });
  await refresh.click();
  await expect(total.locator("output")).toHaveAttribute("aria-label", "770.00");
  const before = await total.evaluate((element) => {
    window.metricClocks.forEach((clock) => { if (clock.playState === "paused") clock.currentTime = 180; });
    return [...element.querySelectorAll(".metric-digit-strip")].map((strip) => new DOMMatrix(getComputedStyle(strip).transform).m42);
  });
  await refresh.click();
  await expect(total.locator("output")).toHaveAttribute("aria-label", "325.00");
  const after = await total.locator(".metric-digit-strip").evaluateAll((strips) => strips.map((strip) => new DOMMatrix(getComputedStyle(strip).transform).m42));
  expect(after).toHaveLength(before.length);
  after.forEach((position, index) => expect(position).toBeCloseTo(before[index], 3));
  await page.evaluate(() => window.metricClocks.forEach((clock) => { if (clock.playState === "paused") clock.finish(); }));
  await expect(total).toHaveText("325.00");
  await expect(page.locator("[data-value-rolling], .metric-digit")).toHaveCount(0);
});
