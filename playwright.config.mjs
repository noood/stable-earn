import { defineConfig } from "@playwright/test";

const baseURL = "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.mjs",
  // The local preview server is resource-bound; serial UI checks are more reliable.
  workers: 1,
  reporter: "list",
  timeout: 20_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL,
    browserName: "chromium",
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    viewport: { width: 1280, height: 900 },
    // Times render in the browser's own zone; pin it so screenshots and text checks do not depend on the host.
    timezoneId: "Asia/Shanghai",
  },
  webServer: {
    command: "npm run dev",
    url: `${baseURL}/private`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
