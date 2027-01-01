import { expect, test } from "@playwright/test";
import { moduleLoader } from "../tests/helpers/load-ts.mjs";

const load = moduleLoader();
const { localSyncScenarioPreview } = load("@/lib/local-preview");
const { browserRefreshGroupHeader, browserRefreshResultHeader } = load("@/lib/browser-refresh");

async function pauseMetricRolls(page) {
  await page.addInitScript(() => {
    window.productionMetricClocks = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".metric-digit-strip")) {
        animation.pause();
        window.productionMetricClocks.push(animation);
      }
      return animation;
    };
  });
}

for (const width of [1280, 375]) {
  test(`production metrics keep the 400ms wheel after CSS compression at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await pauseMetricRolls(page);
    await page.goto("/?motionLab=1");
    const total = page.locator(".metric-item-highlight");
    await expect(total).toHaveAttribute("data-value-rolling", "0");
    await expect(total.locator("output")).toHaveAttribute("aria-label", "930.00");
    const timings = await page.evaluate(() => window.productionMetricClocks.map((animation) => {
      const { duration, easing } = animation.effect.getTiming();
      return { duration, easing };
    }));
    expect(timings.length).toBeGreaterThan(0);
    expect(timings.every(({ duration, easing }) => duration === 400 && easing === "cubic-bezier(0.1, 0.6, 0.4, 1)")).toBe(true);
    await expect(page.locator(".metric-lab")).toHaveCount(0);
    await page.evaluate(() => window.productionMetricClocks.forEach((animation) => animation.finish()));
    await expect(total.locator(".metric-value")).toHaveText("930.00");
    await expect(page.locator("[data-value-rolling], .metric-digit")).toHaveCount(0);
  });
}

test("daily refresh displays the saved total statically, then rolls to the committed total once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await pauseMetricRolls(page);
  const at = new Date("2026-10-06T10:00:00Z");
  const saved = localSyncScenarioPreview("value-refresh", at);
  const refreshed = localSyncScenarioPreview("value-refresh", at, 1);
  let dailyRequests = 0;
  let completed = false;
  let releaseDaily;
  const dailyGate = new Promise((resolve) => { releaseDaily = resolve; });
  await page.route("**/private/api/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith("/session")) return route.fulfill({ json: { email: "test@example.invalid" } });
    if (pathname.endsWith("/holdings")) return route.fulfill({ json: { holdings: {}, found: true } });
    if (pathname.endsWith("/products")) {
      if (searchParams.get("visit") === "1" && route.request().method() === "POST") {
        dailyRequests += 1;
        const group = route.request().headers()[browserRefreshGroupHeader];
        if (group === "http") return route.fulfill({ status: 204 });
        expect(group).toBe("background");
        await dailyGate;
        completed = true;
        return route.fulfill({ headers: { [browserRefreshResultHeader]: "1" }, json: refreshed });
      }
      return route.fulfill({ json: { ...(completed ? refreshed : saved), dailyRefresh: { day: "2026-10-06", completed } } });
    }
    return route.fulfill({ status: 403, json: { error: "unexpected account request blocked" } });
  });

  try {
    await page.goto("/private");
    const metric = page.locator(".metric-item-highlight");
    const total = metric.locator(".metric-value");
    await expect.poll(() => dailyRequests).toBe(2);
    await expect(total).toHaveText("325.00");
    await expect(page.locator(".sync-notice-message")).toContainText("今日数据正在更新中");
    expect(await page.evaluate(() => window.productionMetricClocks.length)).toBe(0);

    releaseDaily();
    await expect(metric).toHaveAttribute("data-value-rolling", "1");
    await expect(total.locator("output")).toHaveAttribute("aria-label", "770.00");
    await page.evaluate(() => window.productionMetricClocks.forEach((animation) => animation.finish()));
    await expect(total).toHaveText("770.00");

    await page.reload();
    await expect(metric).toHaveAttribute("data-value-rolling", "0");
    await expect(total.locator("output")).toHaveAttribute("aria-label", "770.00");
    expect(dailyRequests).toBe(2);
  } finally {
    releaseDaily();
  }
});
