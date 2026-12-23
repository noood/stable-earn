import { devices, expect } from "@playwright/test";

export const mobileWebkit = { ...devices["iPhone 13"], browserName: "webkit" };

// Exercise the same touch path on both the dev server and the packaged public page.
export async function checkTouchCalculator(page) {
  const trigger = page.getByRole("navigation").getByRole("button", { name: "收益试算", exact: true });
  await expect(trigger).toHaveAttribute("aria-disabled", "false");
  await expect(trigger).toHaveCSS("-webkit-tap-highlight-color", "rgba(0, 0, 0, 0)");
  const originalColor = await trigger.evaluate((element) => getComputedStyle(element).backgroundColor);
  await trigger.tap();
  const dialog = page.getByRole("dialog", { name: "新资金分配计算器" });
  await expect(dialog).toBeVisible();
  const select = dialog.getByRole("combobox", { name: "试算币种" });
  await select.tap();
  await page.getByRole("option", { name: "BTC", exact: true }).tap();
  await expect(select).toContainText("BTC");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  await expect(trigger).toHaveCSS("background-color", originalColor);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
}
