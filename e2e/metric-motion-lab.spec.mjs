import { expect, test } from "@playwright/test";

const labUrl = "/?motionLab=1";

async function pauseMetrics(page) {
  await page.addInitScript(() => {
    window.labAnimations = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".metric-digit-strip, .metric-value-display")) {
        animation.pause(); window.labAnimations.push(animation);
      }
      return animation;
    };
  });
}

test("the simulator is opt-in, previews real metric components and never saves holdings", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const writes = [];
  page.on("request", (request) => { if (["POST", "PUT", "DELETE", "PATCH"].includes(request.method())) writes.push(new URL(request.url()).pathname); });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "USDT 持仓" })).toBeVisible();
  await expect(page.getByRole("region", { name: "数字动效模拟器" })).toHaveCount(0);
  await page.goto(labUrl);
  const lab = page.getByRole("region", { name: "数字动效模拟器" });
  await expect(lab).toBeVisible();
  const total = page.locator(".metric-item-highlight .metric-value");
  await expect(total).toHaveText("930.00");
  const table = await page.getByRole("table").innerText();
  await lab.getByRole("button", { name: "播放", exact: true }).click();
  await expect(total).toHaveText("945.67");
  await expect(lab).toContainText("正在显示模拟金额");
  await expect(lab).toContainText("系统已开启减少动态效果");
  await lab.getByRole("button", { name: "反向播放" }).click();
  await expect(total).toHaveText("823.45");
  expect(await page.getByRole("table").innerText()).toBe(table);
  await lab.getByLabel("金额场景").selectOption("opening");
  await expect(lab.getByLabel("金额场景")).toHaveValue("opening");
  await lab.getByRole("button", { name: "还原页面" }).click();
  await expect(total).toHaveText("930.00");
  await expect(lab).toContainText("页面实际金额");
  await page.getByRole("button", { name: "USDC", exact: true }).click();
  await expect(lab).toContainText("页面实际金额");
  expect(writes).toEqual([]);
});

test("duration, easing and count frequency reach the real animation renderer", async ({ page }) => {
  await pauseMetrics(page);
  await page.goto(labUrl);
  const lab = page.getByRole("region", { name: "数字动效模拟器" });
  await expect(lab).toBeVisible();
  await page.evaluate(() => { window.labAnimations.forEach((animation) => animation.finish()); window.labAnimations = []; });
  await expect(lab.getByRole("slider", { name: "总时长" })).toHaveValue("400");
  await lab.getByRole("button", { name: "播放", exact: true }).click();
  const defaults = await page.evaluate(() => window.labAnimations.map((animation) => {
    const { duration, easing } = animation.effect.getTiming(); return { duration, easing };
  }));
  expect(defaults.length).toBeGreaterThan(0);
  expect(defaults.every((timing) => timing.duration === 400 && timing.easing === "cubic-bezier(0.1, 0.6, 0.4, 0.1)")).toBe(true);
  await page.evaluate(() => { window.labAnimations.forEach((animation) => animation.finish()); window.labAnimations = []; });
  await lab.getByRole("slider", { name: "总时长" }).press("End");
  await lab.getByLabel("缓动节奏").selectOption("1");
  await lab.getByRole("button", { name: "播放", exact: true }).click();
  const wheel = await page.evaluate(() => window.labAnimations.map((animation) => animation.effect.getTiming()));
  expect(wheel.length).toBeGreaterThan(0);
  expect(wheel.every((timing) => timing.duration === 1600 && timing.easing.includes("0.22"))).toBe(true);
  await page.evaluate(() => window.labAnimations.forEach((animation) => animation.finish()));
  await lab.getByLabel("数字效果").selectOption("count");
  await expect(lab.getByRole("slider", { name: "总时长" })).toHaveValue("480");
  await lab.getByRole("slider", { name: "换字频率" }).press("Home");
  await lab.getByRole("button", { name: "自定义缓动" }).click();
  await lab.getByLabel("X1", { exact: true }).fill("0.3");
  await lab.getByLabel("X1", { exact: true }).press("Tab");
  await page.evaluate(() => { window.labAnimations = []; });
  await lab.getByRole("button", { name: "播放", exact: true }).click();
  const count = await page.evaluate(async () => {
    const clock = window.labAnimations.find((animation) => animation.effect.target.closest(".metric-item-highlight"));
    const display = document.querySelector(".metric-item-highlight .metric-value-display");
    const timing = clock.effect.getTiming();
    clock.currentTime = 80;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const held = display.textContent;
    clock.currentTime = 110;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { timing, held, updated: display.textContent };
  });
  expect(count.timing.duration).toBe(480);
  expect(count.timing.easing).toContain("0.3");
  expect(count.held).toBe("823.45");
  expect(count.updated).not.toBe(count.held);
  await lab.getByRole("button", { name: "恢复默认参数" }).click();
  await expect(lab.getByRole("slider", { name: "换字频率" })).toHaveValue("30");
  await expect(lab.getByLabel("X1", { exact: true })).toHaveValue("0.22");
  await expect(page.locator(".metric-item-highlight .metric-value")).toHaveText("930.00");
});

for (const width of [1280, 375]) {
  test(`the ${width}px simulator fits, collapses, and validates custom amounts`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    await page.goto(labUrl);
    const lab = page.getByRole("region", { name: "数字动效模拟器" });
    await expect(lab).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("[data-value-rolling]")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width < 640) await expect(lab.getByLabel("起始金额")).toHaveCSS("font-size", "16px");
    await expect(lab).toHaveScreenshot(`metric-motion-lab-${width}.png`, { animations: "disabled", caret: "hide" });
    await lab.getByLabel("目标金额").fill("");
    await expect(lab.getByRole("button", { name: "播放", exact: true })).toBeDisabled();
    await lab.getByLabel("目标金额").fill("1000.01");
    await expect(lab.getByRole("button", { name: "播放", exact: true })).toBeEnabled();
    await lab.getByRole("button", { name: "自定义缓动" }).click();
    await lab.getByRole("button", { name: "播放", exact: true }).click();
    expect(await page.locator(".metric-item-highlight").evaluate((metric) => {
      const box = metric.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    const toggle = lab.getByRole("button", { name: "数字动效模拟器" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(lab.locator(":scope > .metric-lab-body")).toHaveCSS("visibility", "hidden");
    await expect(lab.getByRole("button", { name: "播放", exact: true })).toHaveCount(0);
    await toggle.click();
    await expect(lab.getByRole("button", { name: "播放", exact: true })).toBeVisible();
  });
}
