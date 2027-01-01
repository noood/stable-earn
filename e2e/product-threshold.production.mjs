import { expect, test } from "@playwright/test";
import { moduleLoader } from "../tests/helpers/load-ts.mjs";

const { localPrivateProductsPreview, localPrivateHoldingsPreview } = moduleLoader()("@/lib/local-preview");
const at = new Date("2026-10-20T10:00:00Z");

async function openSettings(page, savedProductThreshold, replyWithThreshold) {
  await page.route("**/private/api/**", async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/private/api/session":
        return route.fulfill({ json: { email: "test@example.invalid" } });
      case "/private/api/holdings":
        return route.fulfill({ json: { ...localPrivateHoldingsPreview(at), savedProductThreshold } });
      case "/private/api/products":
        return route.fulfill({ json: {
          ...localPrivateProductsPreview(at), productThreshold: 6,
          dailyRefresh: { day: "2026-10-20", completed: true },
        } });
      case "/private/api/product-threshold":
        return replyWithThreshold(route);
      default:
        return route.fulfill({ status: 403 });
    }
  });
  await page.goto("/private");
  await expect(page.getByRole("table")).toHaveAttribute("aria-busy", "false");
  await page.getByLabel("更多操作").click();
  await page.getByRole("button", { name: "利率门槛设置", exact: true }).click();
  return page.getByRole("dialog", { name: "利率门槛设置" });
}

test("threshold settings open with the saved value and background reads leave a draft intact", async ({ page }) => {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  try {
    const settings = await openSettings(page, 5, async (route) => {
      await wait;
      return route.fulfill({ json: { productThreshold: 4.5 } });
    });
    const field = settings.getByRole("spinbutton", { name: "最低年化利率（APR）", exact: true });
    await expect(field).toHaveValue("5");
    await expect(field).toBeEnabled();
    await expect(settings.locator(".skeleton-block")).toHaveCount(0);

    await field.fill("5.25");
    release();
    await expect(settings.getByRole("status")).toContainText("已保存 4.5%");
    await expect(field).toHaveValue("5.25");
  } finally {
    release();
  }
});

test("only the threshold field shows a skeleton while its value is unknown", async ({ page }) => {
  let reads = 0;
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  try {
    const settings = await openSettings(page, undefined, async (route) => {
      reads += 1;
      if (reads === 1) {
        await wait;
        return route.fulfill({ status: 503 });
      }
      return route.fulfill({ json: { productThreshold: 5 } });
    });
    const field = settings.getByRole("spinbutton", { name: "最低年化利率（APR）", exact: true });
    await expect(field).toBeDisabled();
    await expect(settings.locator(".settings-input .skeleton-block")).toBeVisible();
    await expect(settings.getByText(/此门槛用于持仓表格/)).toBeVisible();
    release();
    await expect(settings.getByRole("alert")).toHaveText("暂时无法读取产品门槛。");
    await settings.getByRole("button", { name: "重试", exact: true }).click();
    await expect(field).toHaveValue("5");
    await expect(field).toBeEnabled();
    await expect(settings.locator(".skeleton-block")).toHaveCount(0);
  } finally {
    release();
  }
});
