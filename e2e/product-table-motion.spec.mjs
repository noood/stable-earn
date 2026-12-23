import { expect, test } from "@playwright/test";

const preview = "/private?syncScenario=value-refresh&previewAt=2026-10-06T10%3A00%3A00.000Z";
const originalId = "bg-usdt-simple";
const newId = "bitget-new-8-percent";
const rowSelector = "[data-product-row-id]";
const productRow = (page, id) => page.locator(`[data-product-row-id="${id}"]`);
const refreshButton = (page) => page.getByRole("navigation").getByRole("button", { name: "手动刷新", exact: true });

async function mockProducts(page) {
  await page.addInitScript(() => {
    window.productRowMotions = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, timing) {
      const animation = animate.call(this, frames, timing);
      if (this.dataset.productRowId && frames[0]?.height) {
        window.productRowMotions.push({ id: this.dataset.productRowId, frames, timing, animation });
      }
      return animation;
    };
  });
  let change;
  await page.route("**/private/api/products?**", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const original = data.products.find((product) => product.id === originalId);
    const atApr = (id, apr) => ({
      ...original, id, identityKey: id, externalProductId: id,
      tiers: original.tiers.map((tier, index) => ({ ...tier, id: `${id}-${index}`, apr: index === 0 ? apr : tier.apr })),
    });
    const products = [atApr("bitget-top", 10), atApr(originalId, 6), atApr("bitget-lower", 5), atApr("bitget-last", 4)];
    if (change === "insert") products.push(atApr(newId, 8));
    data.products = products;
    if (change === "notice") data.holdingFallbacks[originalId] = data.fetchedAt;
    await route.fulfill({ response, json: data });
  });
  await page.goto(preview);
  await expect(page.locator(rowSelector)).toHaveCount(4);
  await expect(refreshButton(page)).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  return (next) => { change = next; };
}

test("new rows fade in at their sorted position and the following row moves with the height", async ({ page }) => {
  const setChange = await mockProducts(page);
  const previousTop = (await productRow(page, originalId).boundingBox()).y;
  expect(await page.evaluate(() => window.productRowMotions.length)).toBe(0);

  setChange("insert");
  await refreshButton(page).click();
  await expect(page.locator(rowSelector)).toHaveCount(5);
  expect(await page.locator(rowSelector).evaluateAll((rows) => rows.map((row) => row.dataset.productRowId))).toEqual([
    "bitget-top", newId, originalId, "bitget-lower", "bitget-last",
  ]);
  const motion = await page.evaluate(({ id, followingId }) => {
    const { frames, timing, animation } = window.productRowMotions.find((motion) => motion.id === id);
    const following = document.querySelector(`[data-product-row-id="${followingId}"]`);
    animation.pause();
    animation.currentTime = timing.duration / 2;
    const middleTop = following.getBoundingClientRect().top;
    animation.finish();
    return { frames, timing, middleTop, finalTop: following.getBoundingClientRect().top };
  }, { id: newId, followingId: originalId });
  expect(motion.frames[0]).toMatchObject({ height: "0px", opacity: 0 });
  expect(motion.timing).toMatchObject({ duration: 160, easing: "ease-out" });
  expect(motion.middleTop).toBeGreaterThan(previousTop + 5);
  expect(motion.middleTop).toBeLessThan(motion.finalTop - 5);
});

test("row-height changes from a cache notice ease in both directions", async ({ page }) => {
  const setChange = await mockProducts(page);
  const row = productRow(page, originalId);
  const initialHeight = (await row.boundingBox()).height;
  setChange("notice");
  await refreshButton(page).click();
  await expect(row).toContainText("持仓沿用");
  await expect.poll(async () => (await row.boundingBox()).height).toBeGreaterThan(initialHeight);
  await row.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  setChange(undefined);
  await refreshButton(page).click();
  await expect(row).not.toContainText("持仓沿用");
  await expect.poll(async () => (await row.boundingBox()).height).toBeCloseTo(initialHeight, 0);
  const heights = await page.evaluate((id) => window.productRowMotions.filter((motion) => motion.id === id)
    .map(({ frames }) => frames.map((frame) => parseFloat(frame.height))), originalId);
  expect(heights.some(([from, to]) => to > from)).toBe(true);
  expect(heights.some(([from, to]) => to < from)).toBe(true);
});

test("a visible new row takes its final position immediately with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const setChange = await mockProducts(page);
  setChange("insert");
  await refreshButton(page).click();
  await expect(page.locator(rowSelector).nth(1)).toHaveAttribute("data-product-row-id", newId);
  expect(await page.evaluate(() => window.productRowMotions.length)).toBe(0);
});

for (const nativeAnchoring of [true, false]) {
  const mode = nativeAnchoring ? "with browser anchoring" : "without browser anchoring";
  test(`inserting above the viewport keeps the reading position ${mode}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 500 });
    const setChange = await mockProducts(page);
    if (!nativeAnchoring) await page.addStyleTag({ content: "html { overflow-anchor: none; }" });
    const row = productRow(page, originalId);
    await row.evaluate((element) => {
      const navBottom = document.querySelector(".top-nav").getBoundingClientRect().bottom;
      window.scrollBy({ top: element.getBoundingClientRect().top - navBottom + 24, behavior: "instant" });
    });
    const previousTop = (await row.boundingBox()).y;
    expect(previousTop).toBeLessThan((await page.locator(".top-nav").boundingBox()).height);

    setChange("insert");
    await refreshButton(page).click();
    await expect(page.locator(rowSelector)).toHaveCount(5);
    await expect(refreshButton(page)).toBeEnabled();
    await expect.poll(async () => (await row.boundingBox()).y).toBeCloseTo(previousTop, 0);
    expect(await page.evaluate(() => window.productRowMotions.length)).toBe(0);
  });
}

test("manual additions animate at the top and view changes don't animate their rows", async ({ page }) => {
  await mockProducts(page);
  await page.getByRole("button", { name: "编辑持仓" }).click();
  expect(await page.evaluate(() => window.productRowMotions.length)).toBe(0);

  await page.getByRole("button", { name: "添加产品" }).click();
  const first = page.locator(rowSelector).first();
  await expect(first).toHaveAttribute("data-product-row-id", /^manual-/);
  expect(await page.evaluate(() => window.productRowMotions.map((motion) => motion.id))).toContain(await first.getAttribute("data-product-row-id"));
  const count = await page.evaluate(() => window.productRowMotions.length);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(rowSelector)).toHaveCount(4);
  await page.getByRole("button", { name: "USDC", exact: true }).click();
  await expect(page.getByRole("heading", { name: "USDC 持仓" })).toBeVisible();
  expect(await page.evaluate(() => window.productRowMotions.length)).toBe(count);
});
