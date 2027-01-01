import { expect, test } from "@playwright/test";

async function recordSliderTransitions(page) {
  await page.addInitScript(() => {
    window.sliderTransitions = [];
    document.addEventListener("transitionrun", (event) => {
      if (!event.target.matches(".asset-switch-slider")) return;
      const transition = event.target.getAnimations().find((animation) => animation.transitionProperty === event.propertyName);
      const style = getComputedStyle(event.target);
      const propertyIndex = style.transitionProperty.split(", ").indexOf(event.propertyName);
      const easings = style.transitionTimingFunction.split(", ");
      window.sliderTransitions.push({
        property: event.propertyName,
        duration: transition?.effect.getTiming().duration,
        easing: easings[propertyIndex % easings.length],
      });
    });
  });
  return () => page.evaluate(() => window.sliderTransitions);
}

async function sliderAlignment(slider) {
  return slider.evaluate((element) => {
    const current = element.parentElement.querySelector('[aria-current="page"]').getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    return Math.max(
      Math.abs(bounds.left - current.left),
      Math.abs(bounds.width - current.width),
      Math.abs(bounds.top + bounds.height / 2 - (current.top + current.height / 2)),
    );
  });
}

test("currency selection slides and resizes the shared background", async ({ page }) => {
  const transitions = await recordSliderTransitions(page);
  await page.goto("/private?asset=BTC");
  const strip = page.locator(".asset-switch");
  const slider = strip.locator(".asset-switch-slider");
  const usdt = strip.getByRole("button", { name: "USDT", exact: true });
  await expect(usdt).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  await expect(slider).toBeVisible();
  await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);
  expect(await transitions()).toEqual([]);

  await expect(usdt).toHaveCSS("color", "rgb(49, 92, 80)");
  await usdt.hover();
  await expect(usdt).toHaveCSS("background-color", "rgba(0, 0, 0, 0)", { pseudo: "before" });
  await expect(usdt).toHaveCSS("color", "rgb(15, 52, 43)");
  await usdt.press("Enter");
  await expect(usdt).toHaveAttribute("aria-current", "page");
  await expect(usdt).toHaveCSS("color", "rgb(23, 63, 53)");
  await expect(usdt).toHaveCSS("outline-style", "solid");
  await expect.poll(transitions).toEqual(expect.arrayContaining(["transform", "width"].map((property) => ({
    property,
    duration: 160,
    easing: "ease-out",
  }))));
  await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);
});

test("currency background eases into and out of frosted navigation", async ({ page }) => {
  const transitions = await recordSliderTransitions(page);
  await page.goto("/private?syncScenario=metric-roll");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  const nav = page.getByRole("navigation", { name: "主导航" });
  const slider = nav.locator(".asset-switch-slider");
  const colorTransition = { property: "background-color", duration: 120, easing: "ease-out" };
  await expect(slider).toBeVisible();
  await expect(slider).toHaveCSS("background-color", "rgb(238, 241, 239)");
  await page.evaluate(() => window.scrollTo(0, 160));
  await expect(nav).toHaveAttribute("data-scrolled", "");
  await expect(slider).toHaveCSS("background-color", "rgb(235, 238, 235)");
  await expect.poll(() => slider.evaluate((element) => element.getAnimations().length)).toBe(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(slider).toHaveCSS("background-color", "rgb(238, 241, 239)");
  expect(await transitions()).toEqual([colorTransition, colorTransition]);
});

test("currency background stays in the scroll strip and snaps on resize or reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  const transitions = await recordSliderTransitions(page);
  await page.goto("/private?asset=BTC");
  const strip = page.locator(".asset-switch");
  const slider = strip.locator(".asset-switch-slider");
  const btc = strip.getByRole("button", { name: "BTC", exact: true });
  await expect(btc).toBeEnabled();
  await expect.poll(() => strip.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);

  const beforeScroll = (await slider.boundingBox()).x;
  await strip.evaluate((element) => { element.scrollLeft = 0; });
  expect((await slider.boundingBox()).x).toBeGreaterThan(beforeScroll);
  await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);

  await page.setViewportSize({ width: 700, height: 812 });
  await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);
  expect(await transitions()).toEqual([]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const usdt = strip.getByRole("button", { name: "USDT", exact: true });
  await usdt.click();
  await expect(usdt).toHaveAttribute("aria-current", "page");
  await expect(slider).toHaveCSS("transition-duration", "0s");
  await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);
  expect(await transitions()).toEqual([]);
});

test("the currency strip fades only where tabs are clipped", async ({ page }) => {
  await page.setViewportSize({ width: 710, height: 844 });
  await page.goto("/private");
  const strip = page.locator(".asset-switch");
  await expect(strip).toHaveAttribute("data-fade-end", "");
  await expect(strip).not.toHaveAttribute("data-fade-start");
  await expect(strip).toHaveCSS("mask-image", /linear-gradient/);

  await strip.evaluate((element) => { element.scrollLeft = element.scrollWidth - element.clientWidth; });
  await expect(strip).toHaveAttribute("data-fade-start", "");
  await expect(strip).not.toHaveAttribute("data-fade-end");

  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(strip).not.toHaveAttribute("data-fade-start");
  await expect(strip).not.toHaveAttribute("data-fade-end");
  await expect(strip).toHaveCSS("mask-image", "none");
});

test.describe("touch navigation", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 339, height: 843 } });

  test("tapping a clipped currency eases the horizontal scroll and respects reduced motion", async ({ page }) => {
    const transitions = await recordSliderTransitions(page);
    await page.goto("/private?asset=BTC");
    await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
    await page.evaluate(() => document.fonts.ready);
    const strip = page.locator(".asset-switch");
    const slider = strip.locator(".asset-switch-slider");
    const offset = () => strip.evaluate((element) => element.scrollLeft);
    await expect.poll(offset).toBeGreaterThan(50);
    const endOffset = await offset();
    await strip.evaluate((element) => {
      window.assetScrollOffsets = [];
      element.addEventListener("scroll", () => window.assetScrollOffsets.push(element.scrollLeft));
    });
    const samples = () => page.evaluate(() => window.assetScrollOffsets);
    const tapCurrency = async (name) => {
      const tab = strip.getByRole("button", { name, exact: true });
      const bounds = await tab.boundingBox();
      // Tap the visible portion without Playwright scrolling the tab into view first.
      const x = (Math.max(0, bounds.x) + Math.min(339, bounds.x + bounds.width)) / 2;
      await page.touchscreen.tap(x, bounds.y + bounds.height / 2);
      await expect(tab).toHaveAttribute("aria-current", "page");
    };

    await tapCurrency("USDT");
    await expect.poll(offset).toBe(0);
    await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);
    expect((await samples()).some((value) => value > 0 && value < endOffset)).toBe(true);
    expect(await transitions()).toContainEqual({ property: "transform", duration: 160, easing: "ease-out" });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => { window.assetScrollOffsets = []; });
    await tapCurrency("BTC");
    await expect.poll(offset).toBe(endOffset);
    await expect.poll(() => sliderAlignment(slider)).toBeLessThan(0.5);
    expect((await samples()).every((value) => value === 0 || value === endOffset)).toBe(true);
  });
});
