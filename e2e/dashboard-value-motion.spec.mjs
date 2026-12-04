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
      if (this.matches(".metric-value output > span")) {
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
  await expect(changedRow.locator("td").nth(1)).toContainText("0.00–400.00");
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
    finalTotal: "2,660.00",
    samples: ["0.00", "332.50", "332.50", "665.00", "997.50", "1,330.00", "1,995.00", "2,327.50", "2,327.50"],
  },
  {
    pageName: "signed-out",
    path: "/",
    finalTotal: "930.00",
    samples: ["0.00", "116.25", "116.25", "232.50", "348.75", "465.00", "697.50", "813.75", "813.75"],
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

  test(`${preview.pageName} opening metrics roll once and expose the final value while counting`, async ({ page }) => {
    await pauseMetricRolls(page);
    await page.goto(preview.path);
    const metric = page.locator(".metric-item-highlight");
    const total = metric.locator(".metric-value");
    await expect(metric).toHaveAttribute("data-value-rolling", "0");
    await expect(total).toHaveText("0.00");
    await expect(total.locator("output")).toHaveAttribute("aria-label", preview.finalTotal);
    const durations = await page.evaluate(() => window.metricClocks.map((clock) => clock.effect.getTiming().duration));
    expect(durations.length).toBeGreaterThan(0);
    expect(durations.every((duration) => duration === 400)).toBe(true);
    const samples = await total.evaluate(async (element) => {
      const displayed = [];
      for (const time of [49, 51, 99, 101, 199, 201, 349, 351, 399]) {
        window.metricClocks.forEach((clock) => { clock.currentTime = time; });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        displayed.push(element.textContent);
      }
      return displayed;
    });
    expect(samples).toEqual(preview.samples);
    await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
    await expect(total).toHaveText(preview.finalTotal);
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    await page.getByRole("button", { name: "USDC", exact: true }).click();
    await expect(metric).toContainText("总持仓 · USDC");
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    expect(await page.evaluate(() => window.metricClocks.length)).toBe(durations.length);
  });
}

test("manual refresh rolls changed metrics steadily and flashes the entire attention row in pale red", async ({ page }) => {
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
  await expect(total).toHaveText("325.00");
  await expect(total.locator("output")).toHaveAttribute("aria-label", "770.00");
  await expect(page.locator("[data-value-rolling]")).toHaveCount(6);
  expect(await page.evaluate(() => window.metricClocks.map((clock) => clock.effect.getTiming().duration))).toEqual(Array(6).fill(400));
  await page.evaluate(() => window.metricClocks.forEach((clock) => { clock.currentTime = 201; }));
  await expect(total).toHaveText("547.50");
  await page.evaluate(() => window.metricClocks.forEach((clock) => clock.finish()));
  await expect(total).toHaveText("770.00");
  await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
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
