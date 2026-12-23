import { test } from "@playwright/test";
import { checkTouchCalculator, mobileWebkit } from "./mobile-webkit.mjs";

test.use(mobileWebkit);

test("mobile WebKit production calculator supports touch selection and dismissal", async ({ page }) => {
  await page.route("**/private/api/session", (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto("/");
  await checkTouchCalculator(page);
});
