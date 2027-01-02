import { expect, test as base, webkit } from "@playwright/test";

const test = base.extend({
  modalEngine: ["chromium", { option: true }],
  page: async ({ browser, baseURL, modalEngine }, runFixture) => {
    const chosen = modalEngine === "webkit" ? await webkit.launch() : browser;
    const context = await chosen.newContext({ baseURL, reducedMotion: "no-preference" });
    try { await runFixture(await context.newPage()); }
    finally { await context.close(); if (modalEngine === "webkit") await chosen.close(); }
  },
});

const dialogs = [
  { title: "数据源设置", kind: "settings" },
  { title: "新资金分配计算器", kind: "calculator" },
  { title: "请先完成编辑", kind: "editing" },
];

async function openDialog(page, kind) {
  if (kind === "settings") {
    await page.locator(".action-menu-trigger").press("Enter");
    await page.getByRole("button", { name: "数据源设置", exact: true }).press("Enter");
  } else if (kind === "calculator") {
    await page.getByRole("navigation").getByRole("button", { name: "收益试算", exact: true }).press("Enter");
  } else {
    if (await page.getByRole("button", { name: "编辑持仓", exact: true }).count()) {
      await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
    }
    await page.getByRole("button", { name: "USDC", exact: true }).press("Enter");
  }
}

async function finishExit(backdrop) {
  await backdrop.evaluate((element) => element.getAnimations({ subtree: true }).forEach((animation) => animation.finish()));
  await expect(backdrop).toHaveCount(0);
}

for (const engine of ["chromium", "webkit"]) {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 375, height: 812 }]) {
    test.describe(`${engine} shared modal motion at ${viewport.width}px`, () => {
      test.use({ modalEngine: engine });

      test("all three dialogs share entry, exit, interruption and reduced-motion behavior", async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await page.route((url) => url.pathname === "/private/api/wallet", (route) => route.fulfill({ json: { address: null } }));
        await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
          sources: [{ id: "binance-global", label: "Binance Global", configured: false,
            requiresPassphrase: false, syncDescription: "测试配置" }], manualSources: [],
        } }));
        await page.addInitScript(() => {
          window.modalTransitions = [];
          document.addEventListener("transitionrun", (event) => {
            const target = event.target;
            const backdrop = target.closest(".modal-backdrop-motion");
            if (!backdrop || (target !== backdrop && !target.matches(".modal-panel"))) return;
            const animation = target.getAnimations().find((item) => item.transitionProperty === event.propertyName);
            if (!animation) return;
            const { duration, easing } = animation.effect.getTiming();
            window.modalTransitions.push({ title: backdrop.querySelector(".modal-panel").getAttribute("aria-label"),
              open: backdrop.dataset.open, property: event.propertyName, duration, easing,
              frames: animation.effect.getKeyframes().map((frame) => frame[event.propertyName]) });
            if (backdrop.dataset.open === "false") animation.pause();
          });
        });
        await page.goto("/private?previewAt=2026-10-06T10%3A00%3A00.000Z");
        await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");

        for (const { title, kind } of dialogs) {
          await test.step(title, async () => {
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await page.evaluate(() => { window.modalTransitions = []; });
            if (viewport.width < 640) await page.evaluate(() => scrollTo(0, 120));
            await openDialog(page, kind);
            const dialog = page.getByRole("dialog", { name: title, exact: true });
            const backdrop = page.locator(".modal-backdrop-motion").filter({ has: dialog });
            const panel = backdrop.locator(".modal-panel");
            await expect(backdrop).toHaveCSS("opacity", "1");
            await expect(panel).toHaveCSS("transform", "none");
            const entries = await page.evaluate(() => window.modalTransitions.filter((item) => item.open === "true"));
            expect(entries).toEqual(expect.arrayContaining([
              expect.objectContaining({ title, property: "opacity", duration: 120, easing: "ease-out", frames: ["0", "1"] }),
              expect.objectContaining({ title, property: "transform", duration: 120, easing: "ease-out" }),
            ]));
            const movement = entries.find((item) => item.property === "transform");
            expect(movement.frames).toEqual(["translateY(4px)", "none"]);

            if (kind === "settings") {
              await dialog.locator(".api-connection-row").filter({ hasText: "Binance Global" }).getByRole("button", { name: "添加", exact: true }).click();
              await expect(dialog.locator(".api-credential-form")).toBeVisible();
              await dialog.locator(".api-credential-form input").first().fill("local-motion-test");
            }
            const bounds = await panel.boundingBox();
            const scroll = await page.evaluate(() => scrollY);
            if (viewport.width < 640) expect(scroll).toBeGreaterThan(0);
            await page.keyboard.press("Escape");
            // Locate by CSS while the dialog is inert and absent from the accessibility tree.
            const closing = page.locator('.modal-backdrop-motion[data-open="false"]');
            await expect(closing).toHaveAttribute("inert", "");
            await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
            await expect.poll(() => page.evaluate(() => window.modalTransitions.filter((item) => item.open === "false").length)).toBeGreaterThan(0);
            const exits = await page.evaluate(() => window.modalTransitions.filter((item) => item.open === "false"));
            expect(exits).toEqual(expect.arrayContaining([
              expect.objectContaining({ title, property: "opacity", duration: 120, easing: "ease-out" }),
            ]));
            if (viewport.width >= 640) expect(exits).toEqual(expect.arrayContaining([
              expect.objectContaining({ title, property: "transform", duration: 120, easing: "ease-out" }),
            ]));
            await closing.evaluate((element) => element.getAnimations({ subtree: true }).forEach((animation) => { animation.currentTime = 60; }));
            expect(await closing.evaluate((element) => Number(getComputedStyle(element).opacity))).toBeCloseTo(.3154, 3);
            await expect(closing.locator(".modal-panel")).toHaveCSS("opacity", "1");
            const middle = await closing.locator(".modal-panel").boundingBox();
            expect(middle.y).toBeCloseTo(bounds.y + (viewport.width >= 640 ? 2.739 : 0), 1);
            expect(middle.height).toBeCloseTo(bounds.height, 1);
            expect(await page.evaluate(() => scrollY)).toBe(scroll);
            if (kind === "settings") await expect(closing.locator(".api-credential-form input").first()).toHaveValue("local-motion-test");
            await page.screenshot({ path: testInfo.outputPath(`${kind}-exit-middle.png`) });

            await openDialog(page, kind);
            await expect(dialog).toBeVisible();
            await expect(backdrop).toHaveCSS("opacity", "1");
            await expect(panel).toHaveCSS("transform", "none");
            await page.keyboard.press("Escape");
            await expect(closing).toHaveAttribute("inert", "");
            await finishExit(closing);
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            expect(await page.evaluate(() => scrollY)).toBe(scroll);

            await page.emulateMedia({ reducedMotion: "reduce" });
            await openDialog(page, kind);
            await expect(dialog).toBeVisible();
            await expect(backdrop).toHaveCSS("transition-duration", "0s");
            await expect(panel).toHaveCSS("transform", "none");
            if (kind === "settings") await expect(dialog.locator(".api-credential-form")).toHaveCount(0);
            await page.keyboard.press("Escape");
            await expect(page.locator(".modal-backdrop-motion")).toHaveCount(0);
          });
        }
      });

      test("removal confirmations retain their content through exit and resume the source dialog", async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await page.route("**/private/api/wallet", (route) => route.fulfill({ json: { address: "0x1111111111111111111111111111111111111111" } }));
        await page.route("**/private/api/credentials", (route) => route.fulfill({ json: {
          sources: [{ id: "binance-global", label: "Binance Global", configured: true,
            requiresPassphrase: false, syncDescription: "测试配置" }], manualSources: [],
        } }));
        await page.addInitScript(() => {
          document.addEventListener("transitionrun", (event) => {
            const target = event.target;
            const backdrop = target.closest('.modal-backdrop[data-open="false"]');
            const title = backdrop?.querySelector(".modal-panel")?.getAttribute("aria-label");
            if (title?.startsWith("移除") && (target === backdrop || target.matches(".modal-panel"))) {
              target.getAnimations().forEach((animation) => animation.pause());
            }
          });
        });
        await page.goto("/private?previewAt=2026-10-06T10%3A00%3A00.000Z");
        await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
        await openDialog(page, "settings");
        const settings = page.getByRole("dialog", { name: "数据源设置", exact: true });
        const settingsLayer = page.locator(".modal-backdrop").filter({ has: page.locator(".api-settings-body") });

        for (const item of [
          { kind: "api", title: "移除 API 配置及产品", trigger: "Binance Global 更多操作", action: "移除 API 配置" },
          { kind: "wallet", title: "移除钱包地址", trigger: "Bitget Wallet 更多操作", action: "移除钱包" },
          { kind: "product", title: "移除产品" },
        ]) {
          if (item.kind === "product") {
            await settings.getByRole("button", { name: "关闭", exact: true }).click();
            await expect(page.locator(".modal-backdrop")).toHaveCount(0);
            await page.getByRole("button", { name: "编辑持仓", exact: true }).click();
          }
          const product = page.locator("tr.product-row").filter({ hasText: "Binance Global" }).filter({ hasText: "持仓 40.00" });
          const show = async () => {
            if (item.kind === "product") await product.getByRole("button", { name: "移除产品", exact: true }).click();
            else {
              await settings.getByLabel(item.trigger, { exact: true }).click();
              await settings.getByRole("button", { name: item.action, exact: true }).click();
            }
          };
          await show();
          const dialog = page.getByRole("dialog", { name: item.title, exact: true });
          const layer = page.locator(".modal-backdrop").filter({ has: page.locator(`.modal-panel[aria-label="${item.title}"]`) });
          await expect(layer).toHaveCSS("opacity", "1");
          await expect(layer).toHaveCSS("transition-duration", "0.12s");
          await expect(layer).toHaveCSS("transition-timing-function", "ease-out");
          await expect(page.getByRole("dialog")).toHaveCount(1);
          await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
          const scroll = item.kind === "product" ? null : await settingsLayer.locator(".api-settings-body").evaluate((body) => body.scrollTop);
          const copy = await dialog.locator(".modal-body").textContent();
          await page.keyboard.press("Escape");
          await expect(layer).toHaveAttribute("inert", "");
          if (item.kind !== "product") await expect(settingsLayer).toHaveAttribute("inert", "");
          await layer.evaluate((element) => element.getAnimations({ subtree: true }).forEach((animation) => { animation.currentTime = 60; }));
          expect(await layer.evaluate((element) => Number(getComputedStyle(element).opacity))).toBeCloseTo(.3154, 3);
          await expect(layer.locator(".modal-body")).toHaveText(copy);
          await page.screenshot({ path: testInfo.outputPath(`${item.kind}-removal-exit.png`) });
          await finishExit(layer);
          if (item.kind !== "product") {
            await expect(settings).toBeVisible();
            await expect(settings.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
            expect(await settings.locator(".api-settings-body").evaluate((body) => body.scrollTop)).toBe(scroll);
          } else await expect(product).toBeVisible();

          await page.emulateMedia({ reducedMotion: "reduce" });
          await show();
          await expect(dialog).toBeVisible();
          await expect(layer).toHaveCSS("transition-duration", "0s");
          await page.keyboard.press("Escape");
          await expect(layer).toHaveCount(0);
          if (item.kind !== "product") await expect(settings).toBeVisible();
          await page.emulateMedia({ reducedMotion: "no-preference" });

          if (item.kind === "product") {
            await show();
            await expect(layer).toHaveCSS("opacity", "1");
            await dialog.getByRole("button", { name: "移除产品", exact: true }).click();
            await expect(product).toHaveCount(0);
            await expect(layer).toHaveAttribute("inert", "");
            await expect(layer.locator("h2")).toHaveText("移除产品");
            await finishExit(layer);
          }
        }
      });
    });
  }
}
