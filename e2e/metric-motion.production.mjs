import { expect, test } from "@playwright/test";

for (const width of [1280, 375]) {
  test(`production metrics keep the 400ms wheel after CSS compression at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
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
    await page.goto("/?motionLab=1");
    const total = page.locator(".metric-item-highlight");
    await expect(total).toHaveAttribute("data-value-rolling", "0");
    await expect(total.locator("output")).toHaveAttribute("aria-label", "930.00");
    const timings = await page.evaluate(() => window.productionMetricClocks.map((animation) => {
      const { duration, easing } = animation.effect.getTiming();
      return { duration, easing };
    }));
    expect(timings.length).toBeGreaterThan(0);
    expect(timings.every(({ duration, easing }) => duration === 400 && easing === "cubic-bezier(0.1, 0.6, 0.4, 0.1)")).toBe(true);
    await expect(page.locator(".metric-lab")).toHaveCount(0);
    await page.evaluate(() => window.productionMetricClocks.forEach((animation) => animation.finish()));
    await expect(total.locator(".metric-value")).toHaveText("930.00");
    await expect(page.locator("[data-value-rolling], .metric-digit")).toHaveCount(0);
  });
}
