import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

function loadProbe({ malformedNumbers = false } = {}) {
  let onchainCalls = 0;
  const accountId = (region) => region === "global" ? "binance-global" : "binance-bahrain";
  const load = moduleLoader({
    "@/lib/integrations/binance": {
      fetchBinanceFlexibleSnapshot: async (_credential, region, assets) => {
        const account = accountId(region);
        const rates = assets.map((asset) => ({
          externalProductId: `bn-flex-${region}-${asset}`,
          apr: 6.4,
          baseApr: 2.4,
          bonusTiers: [{ min: 0, max: 300, apr: 4 }],
          rateShape: "tiered_rate",
          tiers: [{ min: 0, max: 300, apr: 6.4 }, { min: 300, max: null, apr: 3.1 }],
          minimumAmount: 1,
          productType: "flexible",
          catalog: { asset, exchange: "binance" },
        }));
        const holdings = Object.fromEntries(rates.map((rate) => [`api:${account}:${rate.catalog.asset}:flexible:${rate.externalProductId}`, 123.456]));
        return { rates, holdings, productListsComplete: true, positionListsComplete: true, productApiStatus: "complete", positionApiStatus: "complete" };
      },
      fetchBinanceLockedSnapshot: async (_credential, region) => {
        const account = accountId(region);
        const rates = ["USDT"].map((asset) => ({
          externalProductId: `bn-fixed-${region}-${asset}`,
          apr: 3.2,
          rateShape: "single_rate",
          tiers: [{ min: 0, max: 5000, apr: 3.2 }],
          minimumAmount: 10,
          subscriptionMaximum: 5000,
          subscriptionMaximumStatus: "limited",
          subscriptionMaximumSource: "api",
          catalog: { asset },
        }));
        const positions = rates.map((rate) => ({
          asset: rate.catalog.asset,
          sourceProductId: `api:${account}:${rate.catalog.asset}:${rate.externalProductId}`,
          amount: 99.99,
        }));
        return { rates, positions, productListComplete: true, positionListComplete: true, productApiStatus: "complete", positionApiStatus: "complete" };
      },
    },
    "@/lib/integrations/bitget": {
      probeBitgetCashPlusProduct: async () => ({ status: "returned", aprPercent: 4.5, coins: ["USDT", "USDC"] }),
      probeBitgetAssets: async (_credential, assets) => assets.map((asset) => {
        const malformed = malformedNumbers && asset === "USDT";
        return {
          asset,
          productApi: {
            status: "returned",
            rowCount: 2,
            eligibleFlexibleCount: 1,
            rows: [
              {
                productId: `bg-flex-${asset}`,
                periodType: "flexible",
                eligibleForMonitoring: true,
                ...(malformed ? { apy: "7.79%", minAmount: "2%", maxAmount: "1000abc", productPoolRemainingAmount: "1,2" } : {}),
                tiers: malformed
                  ? [{ min: "0", max: "1,00", currentApy: "7.79%" }]
                  : [{ min: 0, max: 300, apr: 7.79 }, { min: 300, max: null, apr: 3.13 }],
              },
              { productId: `bg-fixed-${asset}`, periodType: "fixed", period: "7d", eligibleForMonitoring: false, tiers: [{ min: 0, max: 5000, apr: 2.5 }] },
            ],
          },
          holdingsApi: {
            status: "complete",
            complete: true,
            pageCount: 1,
            rowCount: 1,
            rows: [{ productId: `bg-flex-${asset}`, periodType: "flexible", hasPositiveHolding: true, tiers: [] }],
          },
          fixedHoldingsApi: {
            status: "complete",
            complete: true,
            pageCount: 1,
            rowCount: 1,
            rows: [{ productId: `bg-fixed-${asset}`, periodType: "fixed", period: "7d", hasPositiveHolding: true, tiers: [] }],
          },
        };
      }),
    },
    "@/lib/integrations/bybit": {
      bybitGlobalApiBases: ["https://api.bybit.com"],
      scanBybitFlexibleProducts: async (accountId, asset) => asset === "USDGO"
        ? { rows: [], rowCount: 0, complete: true }
        : { rows: [{
          productId: `by-flex-${accountId}-${asset}`,
          status: "Available",
          tierCount: accountId === "bybit-eu" && asset === "USDC" ? 0 : 1,
          rateShape: accountId === "bybit-eu" && asset === "USDC" ? "single_rate" : accountId === "bybit-eu" && asset === "BTC" ? "no_rate" : "tiered_rate",
          ...(accountId === "bybit-eu" && asset === "BTC" ? {} : { apr: 1.4 }),
          tiers: accountId === "bybit-eu" && asset === "USDC" ? [] : [{ min: 0, max: 1000, apr: 1.4 }],
        }], rowCount: 1, complete: true },
      scanBybitFixedProducts: async (accountId) => ({
        rows: accountId === "bybit-eu"
          ? [{ externalProductId: "eu-fixed-1@90d", coin: "USDC", duration: "90d", status: "Available", tierCount: 1, apy: 4.1, rateShape: "tiered_rate", tiers: [{ min: 0, max: 10000, apy: 4.1 }], isVip: false, specialUserGroupRequired: false }]
          : [{ externalProductId: "by-fixed-USDT@7d", coin: "USDT", duration: "7d", status: "Available", tierCount: 0, apy: 3.4, rateShape: "single_rate", tiers: [], isVip: false, specialUserGroupRequired: false }],
        rowCount: 1,
        complete: true,
      }),
      fetchBybitFlexibleHoldings: async (_credential, account, assets) => {
        const accountId = account === "eu" ? "bybit-eu" : "bybit-global";
        return {
          holdings: Object.fromEntries(assets.map((asset) => [`${accountId}:${asset}:flexible:by-flex-${asset}`, 45.67])),
          sync: { successfulAssets: assets, failedAssets: [], partialAssets: [] },
        };
      },
      scanBybitFixedHoldings: async () => ({ rows: [], complete: true }),
    },
    "@/lib/integrations/okx": {
      fetchOkxSavingsHoldings: async () => ({ holdings: {}, observedAssets: ["USDT", "USDGO"], invalidAssets: ["USDT"], snapshotComplete: false }),
      fetchOkxOnchainOffers: async () => { onchainCalls += 1; return { byAsset: {} }; },
    },
    "@/lib/live-rates": {
      fetchPublicRateSnapshot: async () => ({
        rates: ["USDT", "USDC", "USDT"].map((asset, index) => ({
          externalProductId: `by-public-${index}`,
          productType: "flexible",
          catalog: { accountId: index === 2 ? "bybit-eu" : "bybit-global", asset },
        })),
        failures: [],
      }),
    },
  });
  return { ...load("@/lib/platform-capability-probe"), getOnchainCalls: () => onchainCalls };
}

test("capability probe returns all scopes without exposing holding amounts or credentials", async () => {
  const { probePlatformCapabilities: probe, getOnchainCalls } = loadProbe();
  const credentials = Object.fromEntries([
    "binance-global", "binance-bahrain", "bybit-global", "bitget-global", "okx-global",
  ].map((accountId) => [accountId, { apiKey: "secret-key", apiSecret: "secret-value", passphrase: "secret-pass" }]));

  const result = await probe(credentials);
  const json = JSON.stringify(result);
  assert.equal(result.dataChangesCommitted, false);
  assert.equal(result.cooldownRecorded, false);
  assert.equal(result.includesHoldingAmounts, false);
  assert.equal(result.checkedScopeCount, 56);
  assert.equal(result.checkedItemCount, 112);
  assert.equal(result.checks.length, 112);
  assert.deepEqual(result.requestSafety, { requestsStarted: 0, requestLimit: 40, concurrencyLimit: 3, stopReason: null });
  assert.equal(result.checks.every((entry) => entry.platform && entry.region && entry.asset && entry.productType && entry.item && entry.apiSupport && entry.result && entry.api), true);
  assert.equal(json.includes("secret-key"), false);
  assert.equal(json.includes("secret-value"), false);
  assert.equal(json.includes("123.456"), false);
  assert.equal(json.includes("99.99"), false);
  assert.equal(json.includes("45.67"), false);
  assert.equal(json.includes("hasPositiveHolding"), false);
  assert.equal(json.includes("identityComparison"), false);
  assert.equal(json.includes("onchain_earn"), false);
  assert.equal(result.additionalChecks.length, 1);
  assert.equal(result.additionalChecks[0].productType, "cashplus");
  assert.equal(result.additionalChecks[0].dailySyncStatus, "仅探测");
  assert.deepEqual(result.additionalChecks[0].result.coins, ["USDT", "USDC"]);
  assert.equal(getOnchainCalls(), 0);

  const check = (accountId, asset, productType, item) => result.checks.find((entry) => (
    entry.accountId === accountId && entry.asset === asset && entry.productType === productType && entry.item === item
  ));
  const scope = (accountId, asset, productType) => {
    const product = check(accountId, asset, productType, "product_apr");
    const holding = check(accountId, asset, productType, "holding");
    return {
      productApi: product.result,
      holdingApi: holding.result,
    };
  };
  assert.equal(scope("binance-global", "USDT", "flexible").holdingApi.status, "checked");
  assert.equal(scope("binance-global", "USDT", "flexible").holdingApi.label, "接口调用成功；账户结果不公开");
  assert.equal(scope("binance-global", "USDT", "flexible").holdingApi.rowCount, null);
  assert.deepEqual(scope("binance-global", "USDT", "flexible").holdingApi.rows, []);
  assert.equal(scope("binance-global", "BTC", "flexible").productApi.status, "returned");
  assert.equal(check("binance-global", "BTC", "flexible", "product_apr").apiSupport, "支持");
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].rateShape, "tiered_rate");
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].tierCount, 2);
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].apr, 6.4);
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].tiers[0].apr, 6.4);
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].rateCalculation, "base_plus_bonus");
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].baseApr, 2.4);
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rows[0].bonusTiers[0].apr, 4);
  assert.equal("subscriptionMaximum" in scope("binance-global", "USDT", "flexible").productApi.rows[0], false);
  assert.equal(scope("binance-global", "USDT", "flexible").productApi.rateSummary.tieredRateRows, 1);
  assert.equal(scope("binance-global", "USDT", "fixed").productApi.rows[0].rateShape, "single_rate");
  assert.equal(scope("binance-global", "USDT", "fixed").productApi.rows[0].subscriptionMaximum, 5000);
  assert.equal(scope("binance-global", "USDT", "fixed").productApi.rows[0].subscriptionMaximumStatus, "limited");
  assert.equal(scope("binance-global", "BTC", "fixed").productApi.status, "empty");
  assert.equal(scope("binance-global", "BTC", "fixed").productApi.label, "没有返回该币种产品");
  assert.equal(scope("bybit-global", "USDGO", "flexible").productApi.status, "unsupported");
  assert.equal(scope("bybit-global", "USDGO", "flexible").holdingApi.status, "unsupported");
  assert.equal(check("bybit-global", "USDGO", "flexible", "product_apr").apiSupport, "不支持");
  assert.equal(scope("bybit-eu", "USDC", "flexible").productApi.status, "returned");
  assert.equal(scope("bybit-eu", "USDC", "flexible").productApi.rows[0].tierCount, 0);
  assert.equal(scope("bybit-eu", "USDC", "flexible").productApi.rows[0].rateShape, "single_rate");
  assert.equal(scope("bybit-eu", "USDC", "flexible").productApi.rateSummary.singleRateRows, 1);
  assert.equal(scope("bybit-eu", "BTC", "flexible").productApi.status, "returned");
  assert.equal(scope("bybit-eu", "BTC", "flexible").productApi.rows[0].rateShape, "no_rate");
  assert.equal(scope("bybit-eu", "BTC", "flexible").productApi.rateSummary.noRateRows, 1);
  assert.equal(scope("bybit-eu", "USDC", "flexible").holdingApi.status, "unsupported");
  assert.equal(scope("bybit-eu", "USDC", "fixed").productApi.status, "returned");
  assert.equal(scope("bybit-eu", "USDC", "fixed").productApi.rows[0].rateShape, "tiered_rate");
  assert.equal(scope("bybit-global", "USDT", "fixed").productApi.rows[0].rateShape, "single_rate");
  assert.equal(scope("bybit-eu", "USDC", "fixed").holdingApi.status, "unsupported");
  assert.equal(scope("bitget-global", "BTC", "flexible").productApi.status, "returned");
  assert.equal(scope("bitget-global", "BTC", "flexible").holdingApi.status, "checked");
  assert.equal(scope("bitget-global", "USDT", "fixed").productApi.status, "returned");
  assert.equal(scope("bitget-global", "USDT", "flexible").productApi.rows[0].rateShape, "tiered_rate");
  assert.equal(scope("bitget-global", "USDT", "flexible").productApi.rows[0].tierCount, 2);
  assert.equal("apy" in scope("bitget-global", "USDT", "flexible").productApi.rows[0], false);
  assert.equal(scope("bitget-global", "USDT", "flexible").productApi.rows[0].tiers[0].apy, 7.79);
  assert.equal(scope("bitget-global", "USDT", "fixed").holdingApi.status, "checked");
  assert.equal(scope("bitget-global", "USDT", "fixed").holdingApi.rowCount, null);
  assert.deepEqual(scope("bitget-global", "USDT", "fixed").holdingApi.rows, []);
  assert.equal(scope("okx-global", "USDGO", "flexible").holdingApi.status, "unsupported");
  assert.equal(scope("okx-global", "USDT", "flexible").productApi.status, "unsupported");
  assert.equal(scope("okx-global", "USDT", "flexible").holdingApi.status, "partial");
  assert.equal(scope("okx-global", "USDC", "flexible").holdingApi.status, "partial");
  assert.equal(check("binance-global", "USDT", "flexible", "product_apr").api.path, "/sapi/v1/simple-earn/flexible/list");
  assert.equal(check("binance-global", "USDT", "flexible", "holding").holdingEmptyMeansZero, "yes");
  assert.equal(check("okx-global", "USDT", "flexible", "holding").holdingEmptyMeansZero, "yes");
  assert.equal(check("bybit-eu", "USDT", "flexible", "holding").api.path, null);
  assert.equal(scope("mexc-ph", "USDT", "flexible").productApi.status, "unsupported");
  const mexc = check("mexc-ph", "USDT", "flexible", "product_apr");
  assert.equal(mexc.platform, "MEXC");
  assert.equal(mexc.region, "PH/UK");
  assert.deepEqual(mexc.regionalEvidence.map((entry) => entry.region), ["PH", "UK"]);
  assert.equal(mexc.regionalEvidence.every((entry) => entry.apiSupport === "不支持"), true);

  const withoutCredentials = await probe({});
  assert.equal(withoutCredentials.additionalChecks[0].result.status, "not_configured");
  assert.equal(withoutCredentials.additionalChecks[0].result.checkedAt, null);
  const euFlexibleHolding = withoutCredentials.checks.find((entry) => entry.accountId === "bybit-eu" && entry.asset === "USDC" && entry.productType === "flexible" && entry.item === "holding");
  const euFixedHolding = withoutCredentials.checks.find((entry) => entry.accountId === "bybit-eu" && entry.asset === "USDC" && entry.productType === "fixed" && entry.item === "holding");
  assert.equal(euFlexibleHolding.result.status, "unsupported");
  assert.equal(euFixedHolding.result.status, "unsupported");
  const unconfiguredBinanceHolding = withoutCredentials.checks.find((entry) => entry.accountId === "binance-global" && entry.asset === "USDT" && entry.productType === "flexible" && entry.item === "holding");
  assert.equal(unconfiguredBinanceHolding.result.status, "not_configured");
  assert.equal(unconfiguredBinanceHolding.apiSupport, "支持");
});

test("capability report accepts a trailing percent on APY but rejects malformed amounts", async () => {
  const { probePlatformCapabilities: probe } = loadProbe({ malformedNumbers: true });
  const credentials = Object.fromEntries([
    "binance-global", "binance-bahrain", "bybit-global", "bitget-global", "okx-global",
  ].map((accountId) => [accountId, { apiKey: "key", apiSecret: "secret", passphrase: "pass" }]));
  const result = await probe(credentials);
  const row = result.checks.find((entry) => (
    entry.accountId === "bitget-global" && entry.asset === "USDT" && entry.productType === "flexible" && entry.item === "product_apr"
  )).result.rows[0];

  assert.equal(row.apy, 7.79);
  assert.equal(row.tiers[0].apy, 7.79);
  assert.equal(row.tiers[0].max, null);
  assert.equal("subscriptionMinimum" in row, false);
  assert.equal(row.subscriptionMaximum, null);
  assert.equal(row.subscriptionMaximumStatus, "unreadable");
  assert.equal("productPoolRemaining" in row, false);
});

test("API support follows reviewed endpoint capability, not account response contents", () => {
  const { apiSupportForMode } = loadProbe();
  assert.equal(apiSupportForMode("public"), "支持");
  assert.equal(apiSupportForMode("authenticated"), "支持");
  assert.equal(apiSupportForMode("unsupported"), "不支持");
});

test("capability report groups safe upstream failure details without exposing response text", () => {
  const { summarizePlatformApiFailures } = loadProbe();
  const failures = summarizePlatformApiFailures([
    {
      event: "exchange_http",
      requestId: "request-1",
      platform: "binance-global",
      host: "api.binance.com",
      endpoint: "/sapi/v1/simple-earn/flexible/list",
      asset: "USDT",
      requestAttempt: 1,
      httpStatus: 403,
      apiKey: "do-not-include-this",
    },
    {
      event: "exchange_payload",
      requestId: "request-1",
      httpStatus: 403,
      apiCode: "-2015",
      accessReason: "ip_not_allowed",
      rawResponse: "private upstream response",
    },
    {
      event: "exchange_http",
      requestId: "request-2",
      host: "api.bybit.eu",
      endpoint: "/v5/earn/product",
      asset: "USDC",
      outcome: "timeout_or_abort",
    },
    {
      event: "exchange_http",
      requestId: "successful-request",
      platform: "bitget-global",
      host: "api.bitget.com",
      endpoint: "/api/v2/earn/savings/product",
      httpStatus: 200,
    },
  ]);

  assert.deepEqual(failures, [
    {
      accountId: "binance-global",
      host: "api.binance.com",
      endpoint: "/sapi/v1/simple-earn/flexible/list",
      asset: "USDT",
      reason: "ip_not_allowed",
      httpStatus: 403,
      apiCode: "-2015",
      accessReason: "ip_not_allowed",
      requestCount: 1,
    },
    {
      accountId: "bybit-eu",
      host: "api.bybit.eu",
      endpoint: "/v5/earn/product",
      asset: "USDC",
      reason: "timeout_or_abort",
      requestCount: 1,
    },
  ]);
  const json = JSON.stringify(failures);
  assert.equal(json.includes("do-not-include-this"), false);
  assert.equal(json.includes("private upstream response"), false);
  assert.equal(json.includes("request-1"), false);
});

test("a failed public request stops the queue and reports the original platform without leaking the payload", async () => {
  for (const [response, reason] of [
    [() => Response.json({ retCode: 10001, retMsg: "sensitive error" }), "公开接口请求失败"],
    [() => new Response("sensitive error", { status: 403 }), "公开接口拒绝访问"],
    [() => new Response("sensitive error"), "返回的数据无法读取"],
    [() => { const error = new Error("sensitive error"); error.name = "TimeoutError"; throw error; }, "请求超时"],
  ]) {
    let requests = 0;
    const load = moduleLoader({}, { fetch: async () => {
      requests++;
      if (requests === 1) return response();
      await new Promise((resolve) => setTimeout(resolve, 10));
      return Response.json({ retCode: 0, result: { list: [] } });
    } });
    const result = await load("@/lib/platform-capability-probe").probePlatformCapabilities({});
    assert.equal(result.status, 502);
    assert.match(result.error, new RegExp("Bybit Global " + reason + "，本次检测已停止。"));
    assert.doesNotMatch(result.error, /sensitive/);
    assert.equal("checks" in result, false);
    assert.ok(requests > 0 && requests <= 4, "only in-flight calls and one freed slot before body parsing");
  }
});

test("the first throttled exchange remains identified and cooldown information survives", async () => {
  let requests = 0;
  const load = moduleLoader({}, { fetch: async () => {
    requests++;
    return new Response("{}", { status: 429, headers: { "Retry-After": "90" } });
  } });
  const result = await load("@/lib/platform-capability-probe").probePlatformCapabilities({});
  assert.equal(requests, 3);
  assert.equal(result.requestSafety.stopReason, "rate_limited");
  assert.equal(result.requestSafety.rateLimitedPlatform, "Bybit Global");
  assert.equal(result.requestSafety.retryAfterSeconds, 90);
});

test("an adapter error without an HTTP response still stops the settings check", async () => {
  const load = moduleLoader({
    "@/lib/integrations/bybit": {
      scanBybitFlexibleProducts: async () => ({ rows: [], rowCount: 0, complete: true }),
      scanBybitFixedProducts: async () => ({ rows: [], complete: true }),
    },
    "@/lib/integrations/bitget": { probeBitgetAssets: async () => { throw new Error("sensitive"); } },
  });
  const result = await load("@/lib/platform-capability-probe").probePlatformCapabilities({
    "bitget-global": { apiKey: "test", apiSecret: "test", passphrase: "test" },
  });
  assert.deepEqual(result, { status: 502, error: "Bitget 接口检查失败，本次检测已停止。请稍后重试。" });
});

test("authenticated failures identify the exchange even when the adapter catches the error", async () => {
  for (const [account, payload, reason] of [
    ["bybit-global", { retCode: 10005 }, "Bybit Global API 权限不足"],
    ["bybit-global", { retCode: 10003 }, "Bybit Global API 凭证无效"],
    ["binance-bahrain", { code: -2015 }, "Binance Bahrain 拒绝访问"],
    ["bitget-global", { code: "40037" }, "Bitget API 凭证无效"],
    ["okx-global", { code: "50111" }, "OKX API 凭证无效"],
  ]) {
    const load = moduleLoader({}, { fetch: async (input) => {
      if (new URL(input).pathname.endsWith("/product") && new URL(input).pathname.startsWith("/v5/earn/")) {
        return Response.json({ retCode: 0, result: { list: [] } });
      }
      return Response.json({ ...payload, msg: "upstream sensitive details" });
    } });
    const result = await load("@/lib/platform-capability-probe").probePlatformCapabilities({
      [account]: { apiKey: "test", apiSecret: "test", passphrase: "test" },
    });
    assert.equal(result.status, 502, account);
    assert.ok(result.error.startsWith(reason + "，本次检测已停止。"), result.error);
    assert.doesNotMatch(result.error, /sensitive/);
  }
});

test("an exchange rate limit in an HTTP 200 response also triggers cooldown", async () => {
  const load = moduleLoader({}, { fetch: async () => Response.json({ retCode: 10006 }) });
  const result = await load("@/lib/platform-capability-probe").probePlatformCapabilities({});
  assert.equal(result.requestSafety.stopReason, "rate_limited");
  assert.equal(result.requestSafety.rateLimitedPlatform, "Bybit Global");
});

const bitgetTarget = { accountId: "bitget-global" };
const cashPlusPath = "/api/v3/earn/cashplus/subscribe-info";
const bitgetCredentials = { "bitget-global": { apiKey: "private-key", apiSecret: "private-secret", passphrase: "private-pass" } };

function bitgetProbe({ cashPlus, savings, assetPages = 1 } = {}) {
  const requests = [];
  const load = moduleLoader({}, { fetch: async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (url.pathname.startsWith("/v5/earn/")) return Response.json({ retCode: 0, result: { list: [] } });
    if (url.pathname === cashPlusPath) return cashPlus();
    if (url.pathname === "/api/v2/earn/savings/product") {
      return savings ? savings() : Response.json({ code: "00000", data: [] });
    }
    if (url.pathname === "/api/v2/earn/savings/assets") {
      const page = Number(url.searchParams.get("idLessThan") ?? 0) + 1;
      const periodType = url.searchParams.get("periodType");
      const row = { productCoin: "USDGO", productId: "private-product", holdAmount: "123.45", periodType, period: "7d" };
      return Response.json({ code: "00000", data: { resultList: Array(page < assetPages ? 100 : 1).fill(row), endId: String(page) } });
    }
    throw new Error("unexpected request");
  } });
  return { requests, run: load("@/lib/platform-capability-probe").probePlatformCapabilities };
}

test("Cash+ 40084 is scoped to the last quote and leaves the whole report downloadable", async () => {
  for (const status of [400, 200]) {
    const { run, requests } = bitgetProbe({
      cashPlus: () => Response.json({ code: "40084", msg: "private-upstream" }, { status }),
    });
    const report = await run(bitgetCredentials);
    assert.equal(report.checkedItemCount, 112);
    assert.equal(report.requestSafety.stopReason, null);
    assert.equal(report.requestSafety.requestsStarted, requests.length);
    assert.deepEqual(report.apiFailureSummary, []);
    assert.equal(requests.filter((url) => url.pathname === cashPlusPath).length, 1);
    assert.equal(requests.at(-1).pathname, cashPlusPath);
    assert.equal(requests.filter((url) => url.pathname.endsWith("/savings/product")).length, 4);
    assert.equal(requests.filter((url) => url.pathname.endsWith("/savings/assets")).length, 2);
    assert.equal(requests.some((url) => url.pathname.endsWith("/savings/subscribe-info")), false);
    const [quote] = report.additionalChecks;
    assert.equal(quote.api.path, cashPlusPath);
    assert.equal(quote.result.checkedAt, report.generatedAt);
    assert.equal(quote.result.status, "not_applicable");
    assert.equal(quote.result.label, "当前账户模式不适用");
    assert.equal(quote.result.httpStatus, status);
    assert.equal(quote.result.apiCode, "40084");
    assert.doesNotMatch(JSON.stringify(report), /private-|123\.45|hasPositiveHolding/);
  }
});

test("a narrow Bitget coin scan only queries its product list and the shared holding pages", async () => {
  for (const asset of ["USDT", "USDC", "USDGO", "BTC"]) {
    const { run, requests } = bitgetProbe();
    const report = await run({ ...bitgetCredentials, "binance-global": bitgetCredentials["bitget-global"] }, { ...bitgetTarget, asset });
    assert.equal(report.checkedItemCount, 4);
    assert.equal(report.checkedScopeCount, 2);
    assert.equal(report.requestSafety.requestsStarted, 3);
    assert.deepEqual(report.additionalChecks, []);
    assert.ok(report.checks.every((check) => check.accountId === "bitget-global" && check.asset === asset));
    assert.ok(report.checks.every((check) => check.result.status === (check.item === "holding" ? "checked" : "empty")));
    assert.equal(requests.length, 3);
    assert.ok(requests.every((url) => url.host === "api.bitget.com"));
    assert.equal(requests.find((url) => url.pathname.endsWith("/product")).searchParams.get("coin"), asset);
    assert.doesNotMatch(JSON.stringify(report), /private-|123\.45|hasPositiveHolding/);
  }
});

test("Cash+ only uses a single request and exposes subscription coins, never balances or the profit source", async () => {
  for (const [data, status] of [
    [{ cashPlusApr: "0.045", subscribeCoinList: [{ coin: "USDT", balance: "private" }, { coin: "USDC" }] }, "returned"],
    [{ subscribeCoinList: [] }, "empty"],
    [{ subscribeCoinList: [{ coin: "USDT" }] }, "partial"],
    [{ cashPlusApr: "0.045" }, "partial"],
  ]) {
    const { run, requests } = bitgetProbe({
      cashPlus: () => Response.json({ code: "00000", data: { ...data, profitSourceCoin: "USDGO" } }),
    });
    const report = await run(bitgetCredentials, { ...bitgetTarget, productType: "cashplus" });
    assert.deepEqual(requests.map((url) => url.pathname), [cashPlusPath]);
    assert.deepEqual(report.checks, []);
    const { result } = report.additionalChecks[0];
    assert.equal(result.status, status);
    assert.equal(result.complete, status !== "partial");
    if (status === "returned") {
      assert.equal(result.aprPercent, 4.5);
      assert.deepEqual(result.coins, ["USDT", "USDC"]);
    }
    assert.doesNotMatch(JSON.stringify(report), /private|USDGO/);
  }
});

test("Cash+ does not bypass real errors, rate limits or the common request budget", async () => {
  for (const [response, expected] of [
    [() => Response.json({ code: "40014", msg: "private" }, { status: 400 }), /权限不足/],
    [() => Response.json({ code: "40084" }, { status: 403 }), /拒绝访问/],
    [() => { throw new TypeError("private"); }, /连接失败/],
    [() => new Response("private", { status: 200 }), /返回的数据无法读取/],
  ]) {
    const { run } = bitgetProbe({ cashPlus: response });
    const result = await run(bitgetCredentials, bitgetTarget);
    assert.equal(result.status, 502);
    assert.match(result.error, expected);
    assert.doesNotMatch(result.error, /private/);
  }
  const failed = bitgetProbe({ savings: () => Response.json({ code: "40084" }, { status: 400 }) });
  assert.equal((await failed.run(bitgetCredentials, bitgetTarget)).status, 502);
  assert.equal(failed.requests.some((url) => url.pathname === cashPlusPath), false);
  const limited = bitgetProbe({ cashPlus: () => Response.json({ code: "429" }, { status: 429, headers: { "Retry-After": "88" } }) });
  const report = await limited.run(bitgetCredentials, bitgetTarget);
  assert.equal(report.requestSafety.stopReason, "rate_limited");
  assert.equal(report.requestSafety.retryAfterSeconds, 88);
  assert.equal(report.requestSafety.rateLimitedPlatform, "Bitget");
  const budget = bitgetProbe({ assetPages: 18 });
  const stopped = await budget.run(bitgetCredentials, bitgetTarget);
  assert.equal(budget.requests.length, 40);
  assert.equal(stopped.requestSafety.stopReason, "request_limit");
  assert.equal(stopped.additionalChecks[0].result.status, "not_checked");
  assert.equal(budget.requests.some((url) => url.pathname === cashPlusPath), false);
});

test("Bitget product fields distinguish missing rates from an actual zero in the shared report", async () => {
  const { run } = bitgetProbe({ savings: () => Response.json({ code: "00000", data: [null, "0"].map((currentApy, index) => ({
    coin: "USDGO", periodType: "flexible", productId: String(index + 1), apyType: "single",
    apyList: [{ minStepVal: "0", maxStepVal: "300", currentApy }],
  })) }) });
  const report = await run(bitgetCredentials, { ...bitgetTarget, asset: "USDGO" });
  const product = report.checks.find((entry) => entry.productType === "flexible" && entry.item === "product_apr");
  assert.equal(product.result.status, "returned");
  const [missing, zero] = product.result.rows;
  assert.equal(missing.rateShape, "no_rate");
  assert.equal(missing.aprStatus, "unavailable");
  assert.equal(missing.tiers[0].apy, undefined);
  assert.equal(missing.tiers[0].max, 300);
  assert.equal(zero.aprStatus, "available");
  assert.equal(zero.tiers[0].apy, 0);
});

test("one unreadable Bitget tier preserves the other observed rates in their sorted ranges", async () => {
  const { run } = bitgetProbe({ savings: () => Response.json({ code: "00000", data: [{
    coin: "USDC", periodType: "flexible", productId: "123", apyType: "ladder",
    apyList: [
      { minStepVal: "300", maxStepVal: "-1", currentApy: null },
      { minStepVal: "0", maxStepVal: "300", currentApy: "6.66" },
    ],
  }] }) });
  const report = await run(bitgetCredentials, { ...bitgetTarget, asset: "USDC" });
  const { result } = report.checks.find((entry) => entry.productType === "flexible" && entry.item === "product_apr");
  assert.equal(result.rows[0].aprStatus, "unavailable");
  assert.deepEqual(result.rows[0].tiers, [
    { min: 0, max: 300, apy: 6.66 },
    { min: 300, max: null, maxStatus: "unlimited" },
  ]);
});
