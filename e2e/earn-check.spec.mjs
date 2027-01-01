import { expect, test } from "@playwright/test";

for (const width of [1280, 375]) {
  test(`local Earn check only configures and probes Kraken and Coinbase at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 810 });
    const saved = new Set();
    const requests = [];
    const probeRequests = [];
    await page.route("**/private/api/credentials**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === "GET") {
        expect(url.search).toBe("?scope=earn");
        const result = await route.fetch();
        const body = await result.json();
        expect(body.sources.map((row) => row.id)).toEqual(["kraken", "coinbase"]);
        for (const row of body.sources) row.configured = saved.has(row.id);
        return route.fulfill({ json: body });
      }
      if (req.method() === "DELETE") {
        const id = url.searchParams.get("accountId");
        saved.delete(id);
        return route.fulfill({ json: { accountId: id, deleted: true } });
      }
      const input = req.postDataJSON();
      requests.push(input);
      saved.add(input.accountId);
      return route.fulfill({ json: { accountId: input.accountId, saved: true } });
    });
    await page.route("**/private/api/diagnostics/**", async (route) => {
      probeRequests.push(new URL(route.request().url()).search);
      return route.fulfill({ json: {
        generatedAt: new Date().toISOString(), dataChangesCommitted: false, includesHoldingAmounts: false,
        checkedScopeCount: 2, checkedItemCount: 1, checks: [{ platform: "Kraken", item: "holding", result: { status: "partial" } }],
        requestSafety: { requestsStarted: 7, requestLimit: 40, concurrencyLimit: 3, stopReason: null },
      } });
    });
    await page.goto("/private?settings=api&earnChecks=1");
    const dialog = page.getByRole("dialog", { name: "数据源设置" });
    const detect = dialog.getByRole("button", { name: "检测", exact: true });
    const row = (name) => dialog.locator(".api-connection-row").filter({ hasText: name });
    await expect(dialog.locator(".api-connection-row")).toHaveCount(2);
    await expect(detect).toBeDisabled();
    await row("Kraken").getByText("添加").click();
    await row("Kraken").getByLabel("API Key").fill("test-key");
    await row("Kraken").getByLabel("Private Key").fill("synthetic");
    await row("Kraken").getByText("加密保存", { exact: true }).click();
    await expect(row("Kraken").getByText("已配置")).toBeVisible();
    await row("Coinbase").getByText("添加").click();
    const name = row("Coinbase").getByLabel("API Key Name");
    const secret = row("Coinbase").getByLabel("Private Key");
    await expect(secret).toHaveAttribute("type", "password");
    await name.evaluate((field) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", JSON.stringify({ name: "organizations/demo/apiKeys/mock", privateKey: "synthetic\nsecret" }));
      field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    });
    await expect(name).toHaveValue("organizations/demo/apiKeys/mock");
    await expect(detect).toBeDisabled();
    await row("Coinbase").getByText("加密保存", { exact: true }).click();
    await expect(detect).toBeEnabled();
    await expect(row("Coinbase").getByText("已配置", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Coinbase 已加密保存在本机。")).toHaveCount(0);
    expect(requests[1].apiSecret).toBe("synthetic\nsecret");
    expect(probeRequests).toEqual([]);
    await detect.click();
    const download = dialog.getByRole("button", { name: "下载 JSON", exact: true });
    await expect(download).toBeVisible();
    const result = dialog.getByRole("status").filter({ hasText: "下载 JSON" });
    await expect(result).toHaveText("Kraken 持仓数据未通过完整性校验。 下载 JSON");
    await expect(result).toHaveClass(/muted-panel/);
    await expect(result.locator("span")).toHaveClass(/text-danger/);
    await expect(detect).toBeEnabled();
    await expect(dialog.getByText(/共发起|只读请求同时进行|下载 JSON ·/)).toHaveCount(0);
    const header = dialog.locator(".api-settings-split-row");
    const box = await header.boundingBox();
    const resultBox = await result.boundingBox();
    expect(resultBox.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(Math.abs(resultBox.x - box.x)).toBeLessThan(1);
    expect(await result.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(probeRequests).toEqual(["?scope=earn"]);
    const ready = page.waitForEvent("download");
    await download.click();
    expect((await ready).suggestedFilename()).toMatch(/^platform-api-check-.*\.json$/);
    await dialog.getByLabel("Coinbase 更多操作").click();
    await row("Coinbase").getByText("移除 API 配置", { exact: true }).click();
    await page.getByRole("button", { name: "确认移除" }).click();
    await expect(row("Coinbase").getByText("未配置")).toBeVisible();
    await expect(download).toHaveCount(0);
    expect(saved.has("kraken")).toBe(true);
  });
}

test("the Kraken-only page sends a single-platform check and shows the result before download", async ({ page }) => {
  await page.route("**/private/api/credentials?scope=earn", async (route) => {
    const body = await (await route.fetch()).json();
    for (const source of body.sources) source.configured = true;
    await route.fulfill({ json: body });
  });
  const checks = [];
  await page.route("**/private/api/diagnostics/**", async (route) => {
    checks.push(new URL(route.request().url()).search);
    await route.fulfill({ json: {
      generatedAt: new Date().toISOString(), dataChangesCommitted: false, includesHoldingAmounts: false,
      checkedScopeCount: 1, checkedItemCount: 1, checks: [{ platform: "Kraken", item: "holding", result: { status: "checked" } }],
    } });
  });
  await page.goto("/private?settings=api&earnChecks=kraken");
  const dialog = page.getByRole("dialog", { name: "数据源设置" });
  await expect(dialog.locator(".api-connection-row")).toHaveCount(1);
  await expect(dialog.getByText("Coinbase", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "检测", exact: true }).click();
  const result = dialog.getByRole("status").filter({ hasText: "下载 JSON" });
  await expect(result).toHaveText("检测完成。 下载 JSON");
  expect(checks).toEqual(["?scope=earn&accountId=kraken"]);
});
