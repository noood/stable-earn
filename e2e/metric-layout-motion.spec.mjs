import { expect, test as base, webkit } from "@playwright/test";

const preview = "/private?syncScenario=value-refresh&previewAt=2026-10-06T10%3A00%3A00.000Z";
const bestTitle = ".metrics-panel .metric-item:nth-child(4) > :first-child";
const wrappedTitle = "最佳年化利率 · Binance Bahrain";
const test = base.extend({
  layoutEngine: ["chromium", { option: true }],
  page: async ({ browser, baseURL, layoutEngine }, runFixture) => {
    const chosen = layoutEngine === "webkit" ? await webkit.launch() : browser;
    const context = await chosen.newContext({ baseURL, viewport: { width: 1323, height: 814 }, reducedMotion: "no-preference" });
    try { await runFixture(await context.newPage()); }
    finally { await context.close(); if (layoutEngine === "webkit") await chosen.close(); }
  },
});

async function open(page) {
  await page.addInitScript(() => {
    window.metricLayouts = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".metrics-panel") && frames[0]?.gridTemplateRows) {
        animation.pause(); window.metricLayouts.push({ animation, frames, options });
      }
      return animation;
    };
  });
  await page.goto(preview);
  await expect(page.locator(".metric-item-highlight .metric-value")).toHaveText("325.00");
  await page.evaluate(() => document.fonts.ready);
  // Platform names now appear beside the rate. Simulate a longer title to
  // keep exercising the shared title-height transition.
  await page.locator(bestTitle).evaluate((element, text) => {
    element.textContent = text;
    return new Promise((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(element);
    });
  }, wrappedTitle);
  expect(await page.evaluate(() => window.metricLayouts.length)).toBe(0);
}

async function measure(page) {
  return page.locator(".metrics-panel").evaluate((panel) => {
    const items = [...panel.querySelectorAll(".metric-item")];
    return {
      height: panel.getBoundingClientRect().height,
      values: items.map((item) => item.querySelector(".metric-value").getBoundingClientRect().top),
      titleHeight: items[3].firstElementChild.getBoundingClientRect().height,
      tableTop: document.querySelector(".product-table-card").getBoundingClientRect().top,
    };
  });
}

async function refresh(page, target) {
  await page.getByRole("button", { name: "模拟刷新", exact: true }).evaluate((button, { selector, title }) => {
    document.querySelector(selector).textContent = title;
    button.click();
  }, { selector: bestTitle, title: target === "770.00" ? "最佳年化利率" : wrappedTitle });
  await expect(page.locator(".metric-item-highlight .metric-value")).toHaveText(target);
}

for (const engine of ["chromium", "webkit"]) {
  test.describe(`${engine} metric title layout`, () => {
    test.use({ layoutEngine: engine });

    test("one/two-line titles move the numbers, card and table together over 160ms", async ({ page }) => {
      await open(page);
      const before = await measure(page);
      expect(before.titleHeight).toBeCloseTo(32, 1);
      await refresh(page, "770.00");
      const recorded = await page.evaluate(() => window.metricLayouts.map(({ options }) => options));
      expect(recorded).toEqual([{ duration: 160, easing: "ease-out", fill: "both" }]);
      const atStart = await measure(page);
      expect(atStart.height).toBeCloseTo(before.height, 1);
      expect(atStart.tableTop).toBeCloseTo(before.tableTop, 1);
      await page.evaluate(() => { window.metricLayouts.at(-1).animation.currentTime = 80; });
      const middle = await measure(page);
      expect(middle.height).toBeGreaterThan(before.height - 16);
      expect(middle.height).toBeLessThan(before.height);
      expect(middle.tableTop - before.tableTop).toBeCloseTo(middle.height - before.height, 1);
      expect(Math.max(...middle.values) - Math.min(...middle.values)).toBeLessThan(.1);
      await page.evaluate(() => window.metricLayouts.at(-1).animation.finish());
      await expect(page.locator("[data-metric-layout-moving]")).toHaveCount(0);
      const short = await measure(page);
      expect(short.height).toBeCloseTo(before.height - 16, 1);

      await refresh(page, "325.00");
      const growing = await measure(page);
      expect(growing.height).toBeCloseTo(short.height, 1);
      expect(growing.titleHeight).toBeCloseTo(16, 1);
      await page.evaluate(() => { window.metricLayouts.at(-1).animation.currentTime = 80; });
      const expanding = await measure(page);
      expect(expanding.height).toBeGreaterThan(short.height);
      expect(expanding.height).toBeLessThan(before.height);
      expect(Math.max(...expanding.values) - Math.min(...expanding.values)).toBeLessThan(.1);
      await page.evaluate(() => window.metricLayouts.at(-1).animation.finish());
      await expect(page.locator("[data-metric-layout-moving]")).toHaveCount(0);
      expect((await measure(page)).titleHeight).toBeCloseTo(32, 1);
    });

    test("a second refresh resumes from the current row height", async ({ page }) => {
      await open(page);
      await refresh(page, "770.00");
      await page.evaluate(() => { window.metricLayouts.at(-1).animation.currentTime = 80; });
      const interrupted = await measure(page);
      await refresh(page, "325.00");
      const resumed = await measure(page);
      expect(await page.evaluate(() => window.metricLayouts.length)).toBe(2);
      expect(resumed.height).toBeCloseTo(interrupted.height, 1);
      expect(resumed.values[0]).toBeCloseTo(interrupted.values[0], 1);
      await page.evaluate(() => window.metricLayouts.at(-1).animation.finish());
      await expect(page.locator("[data-metric-layout-moving]")).toHaveCount(0);
    });

    test("reduced motion cancels layout movement and subsequent refreshes settle immediately", async ({ page }) => {
      await open(page);
      const before = await measure(page);
      await refresh(page, "770.00");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(page.locator("[data-metric-layout-moving]")).toHaveCount(0);
      expect((await measure(page)).height).toBeCloseTo(before.height - 16, 1);
      await refresh(page, "325.00");
      expect((await measure(page)).height).toBeCloseTo(before.height, 1);
      expect(await page.evaluate(() => window.metricLayouts.length)).toBe(1);
    });

    test("resizing into a different column count cancels the fixed tracks", async ({ page }) => {
      await open(page);
      await refresh(page, "770.00");
      await page.setViewportSize({ width: 375, height: 814 });
      await expect(page.locator("[data-metric-layout-moving]")).toHaveCount(0);
      const panel = page.locator(".metrics-panel");
      expect(await panel.evaluate((element) => element.getAnimations().length)).toBe(0);
      await refresh(page, "325.00");
      await expect(panel).not.toHaveAttribute("data-metric-layout-moving");
      expect(await page.evaluate(() => window.metricLayouts.length)).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  });
}
