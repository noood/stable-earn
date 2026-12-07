import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, test as base, webkit } from "@playwright/test";

const test = base.extend({
  motionEngine: ["chromium", { option: true }],
  page: async ({ browser, baseURL, motionEngine }, runFixture) => {
    const chosen = motionEngine === "webkit" ? await webkit.launch() : browser;
    const context = await chosen.newContext({ baseURL, reducedMotion: "no-preference",
      ...(motionEngine === "webkit" ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    });
    try { await runFixture(await context.newPage()); }
    finally { await context.close(); if (motionEngine === "webkit") await chosen.close(); }
  },
});

// Exercise the reusable renderer in a real browser with the application's font and tokens.
const renderer = ts.transpileModule(readFileSync(new URL("../app/components/metric-animation.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

async function harness(page) {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await page.addScriptTag({ type: "module", content: `${renderer}\nwindow.animateMetricValue = animateMetricValue;` });
  await page.evaluate(() => {
    const metric = document.createElement("div");
    metric.className = "metric-item";
    metric.innerHTML = '<p class="metric-value type-metric"><output aria-live="off"><span class="metric-value-display" aria-hidden="true"></span></output></p>';
    document.body.appendChild(metric);
    window.motionDisplay = metric.querySelector(".metric-value-display");
    window.playMotion = (from, to, kind = "wheel", percent = false, previous) => {
      const format = (amount) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount) + (percent ? "%" : "");
      const style = getComputedStyle(metric);
      const prefix = kind === "wheel" ? "--motion-value-roll" : "--motion-value-count";
      const time = style.getPropertyValue(prefix).trim();
      const duration = parseFloat(time) * (time.endsWith("ms") ? 1 : 1000);
      window.motionDisplay.parentElement.setAttribute("aria-label", format(to));
      window.motionHandle = window.animateMetricValue(window.motionDisplay, {
        from, to, kind, format, duration, easing: style.getPropertyValue(prefix + "-easing").trim(), previous,
      }, () => {});
      window.motionAnimations = window.motionDisplay.getAnimations({ subtree: true });
      window.motionAnimations.forEach((animation) => animation.pause());
    };
    window.readDigitPositions = () => Object.fromEntries([...window.motionDisplay.querySelectorAll(".metric-digit")].map((slot) => [
      slot.dataset.place, -new DOMMatrix(getComputedStyle(slot.firstElementChild).transform).m42 / slot.getBoundingClientRect().height,
    ]));
  });
}

for (const browserName of ["chromium", "webkit"]) {
  test.describe(`${browserName} reusable metric motions`, () => {
    test.use({ motionEngine: browserName });

    test("wheel preserves unchanged places and finishes without a width jump", async ({ page }) => {
      await harness(page);
      for (const [from, to, percent] of [[945.67, 945.89, false], [999.99, 1000, false], [1000, 999.99, false], [9.99, 10, true], [-12.34, -56.78, false]]) {
        const result = await page.evaluate(async ({ from, to, percent }) => {
          window.playMotion(from, to, "wheel", percent);
          const width = window.motionDisplay.getBoundingClientRect().width;
          const positions = window.readDigitPositions();
          const running = window.motionAnimations.length;
          window.motionAnimations.forEach((animation) => { animation.currentTime = 250; });
          const middle = window.readDigitPositions();
          window.motionAnimations.forEach((animation) => animation.finish());
          await Promise.resolve(); await Promise.resolve();
          return {
            widthDifference: window.motionDisplay.getBoundingClientRect().width - width,
            positions, middle, running,
            final: window.motionDisplay.textContent,
            expected: window.motionDisplay.parentElement.getAttribute("aria-label"),
            remaining: window.motionDisplay.getAnimations({ subtree: true }).length,
            children: window.motionDisplay.children.length,
          };
        }, { from, to, percent });
        expect(result.running).toBeGreaterThan(0);
        if (from === 945.67) expect(Object.keys(result.positions).sort()).toEqual(["0", "1"]);
        expect(result.middle).not.toEqual(result.positions);
        expect(result.final).toBe(result.expected);
        expect(Math.abs(result.widthDifference)).toBeLessThan(1);
        expect(result.remaining).toBe(0);
        expect(result.children).toBe(0);
      }
    });

    test("wheel interruption resumes from the currently visible digit positions", async ({ page }) => {
      await harness(page);
      const result = await page.evaluate(() => {
        window.playMotion(325, 770);
        window.motionAnimations.forEach((animation) => { animation.currentTime = 180; });
        const before = window.readDigitPositions();
        const previous = window.motionHandle.snapshot();
        window.motionHandle.cancel();
        window.playMotion(770, 325, "wheel", false, previous);
        const after = window.readDigitPositions();
        window.motionHandle.finish();
        return { before, after, final: window.motionDisplay.textContent, remaining: window.motionDisplay.getAnimations({ subtree: true }).length };
      });
      for (const place of Object.keys(result.before)) expect(result.after[place]).toBeCloseTo(result.before[place], 4);
      expect(result.final).toBe("325.00");
      expect(result.remaining).toBe(0);
    });

    test("count uses 480ms, about 30 text updates a second, and a gentler start", async ({ page }) => {
      await harness(page);
      const samples = await page.evaluate(async () => {
        window.playMotion(0, 100, "count");
        const clock = window.motionAnimations[0];
        const frames = [];
        for (let frame = 0; frame <= 29; frame++) {
          clock.currentTime = Math.min(480, frame * 1000 / 60);
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          frames.push({ at: Number(clock.currentTime), text: window.motionDisplay.textContent });
        }
        window.playMotion(0, 100, "count");
        const second = window.motionAnimations[0];
        second.currentTime = 80;
        const progressAt80 = second.effect.getComputedTiming().progress;
        window.motionHandle.finish();
        return { frames, progressAt80, duration: second.effect.getTiming().duration };
      });
      const changes = samples.frames.filter((sample, index, all) => index && sample.text !== all[index - 1].text);
      expect(samples.duration).toBe(480);
      expect(samples.progressAt80).toBeCloseTo(.49577, 4);
      expect(samples.frames[1].text).toBe("0.00");
      expect(changes.length).toBeGreaterThanOrEqual(14);
      expect(changes.length).toBeLessThanOrEqual(15);
      expect(samples.frames.at(-1).text).toBe("100.00");
      for (let i = 1; i < changes.length - 1; i++) expect(changes[i].at - changes[i - 1].at).toBeGreaterThanOrEqual(33);
    });

    test("count skips missed updates and reverses from the last displayed amount", async ({ page }) => {
      await harness(page);
      const result = await page.evaluate(async () => {
        window.playMotion(0, 100, "count");
        window.motionAnimations[0].currentTime = 240;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const visible = window.motionDisplay.textContent;
        const previous = window.motionHandle.snapshot();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const held = window.motionDisplay.textContent;
        window.motionHandle.cancel();
        window.playMotion(100, 0, "count", false, previous);
        const resumed = window.motionDisplay.textContent;
        window.motionAnimations[0].currentTime = 480;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { visible, held, resumed, final: window.motionDisplay.textContent, remaining: window.motionDisplay.getAnimations().length };
      });
      expect(Number(result.visible)).toBeGreaterThan(80);
      expect(result.held).toBe(result.visible);
      expect(result.resumed).toBe(result.visible);
      expect(result.final).toBe("0.00");
      expect(result.remaining).toBe(0);
    });
  });
}
