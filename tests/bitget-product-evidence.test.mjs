import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

function routeWithMocks({ identity = { userId: "owner" }, credential = { apiKey: "secret-key", apiSecret: "secret", passphrase: "pass" }, traceProbe } = {}) {
  const calls = { credentials: [], probes: [], targetedProbes: [], traces: [], cashPlus: [] };
  const probe = {
    scope: "Bitget Savings product APR and subscription capacity fields",
    dataChangesCommitted: false,
    includesHoldingAmounts: false,
    requestLimit: 8,
    requestsStarted: 6,
    products: [],
    subscriptionDetails: [],
  };
  const load = moduleLoader({
    "next/server": {
      NextResponse: {
        json: (body, init = {}) => new Response(JSON.stringify(body), {
          status: init.status ?? 200,
          headers: { "Content-Type": "application/json", ...init.headers },
        }),
      },
    },
    "@/lib/db": {
      getDatabase: async () => ({ readOnlyProbeDb: true }),
      getUserIdentity: async () => identity,
    },
    "@/lib/credentials": {
      loadCredential: async (...args) => { calls.credentials.push(args); return credential; },
    },
    "@/lib/integrations/bitget": {
      probeBitgetCashPlusProduct: async (...args) => {
        calls.cashPlus.push(args);
        return { status: "returned", aprPercent: 4.5, coins: ["USDT", "USDC"] };
      },
      probeBitgetProductEvidence: async (...args) => {
        calls.probes.push(args);
        return probe;
      },
      probeBitgetProductCapacity: async (...args) => {
        calls.targetedProbes.push(args);
        return { ...probe, scope: "Single Bitget product remaining amount evidence" };
      },
      probeBitgetUsdcProductTrace: async (...args) => {
        calls.traces.push(args);
        return traceProbe ? traceProbe(...args) : { status: "product_not_in_response" };
      },
    },
  });
  return { post: load("@/app/private/api/diagnostics/bitget-products/route").POST,
    get: load("@/app/private/api/diagnostics/bitget-products/route").GET, calls, probe };
}

function request(method = "GET", origin = undefined, query = "") {
  return new Request(`https://app.example/private/api/diagnostics/bitget-products${query}`, {
    method,
    headers: origin ? { origin } : { "sec-fetch-site": "same-origin" },
  });
}

test("Cash+ mode uses only the saved Bitget credential and shares the diagnostic cooldown", async () => {
  const query = "?mode=cashplus";
  const run = (route) => route.post(request("POST", "https://app.example", query));
  const anonymous = routeWithMocks({ identity: null });
  assert.equal((await run(anonymous)).status, 401);
  assert.equal(anonymous.calls.credentials.length, 0);
  const unconfigured = routeWithMocks({ credential: null });
  assert.equal((await run(unconfigured)).status, 409);
  assert.equal(unconfigured.calls.cashPlus.length, 0);

  const route = routeWithMocks();
  assert.equal((await route.post(request("POST", "https://other.example", query))).status, 403);
  assert.equal((await route.post(request("POST", "https://app.example", `${query}&asset=USDC`))).status, 400);
  assert.equal(route.calls.credentials.length, 0);
  const response = await run(route);
  assert.deepEqual(await response.json(), { status: "returned", aprPercent: 4.5, coins: ["USDT", "USDC"] });
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(route.calls.credentials[0].slice(1), ["owner", "bitget-global"]);
  assert.equal(route.calls.cashPlus.length, 1);
  assert.equal(route.calls.probes.length, 0);
  assert.equal((await route.get(request())).status, 429);
});

test("Cash+ reads one signed v3 product endpoint and keeps only APR and coin symbols", async () => {
  const calls = [];
  let reply = { code: "00000", data: {
    cashPlusApr: "0.045", subscribeCoinList: [{ coin: "USDT", balance: "private" }, { coin: "USDC" }],
    profitSourceCoin: "USDGO", balance: "private", other: "private",
  } };
  let httpStatus = 200;
  let networkError;
  const load = moduleLoader({
    "@/lib/exchange-fetch": {
      exchangeFetch: async (url, init, options) => {
        calls.push({ url, method: init?.method ?? "GET", options });
        assert.equal(init.headers["ACCESS-KEY"], "key");
        assert.ok(init.headers["ACCESS-SIGN"]);
        if (networkError) throw networkError;
        return new Response(JSON.stringify(reply), { status: httpStatus });
      },
      readExchangeText: async (response) => response.text(),
      logExchangePayload: () => {},
    },
    "@/lib/sync-diagnostics": { syncDiagnostic: () => {} },
    "@/lib/platform-capabilities": { apiAssetsFor: () => [] },
  });
  const { probeBitgetCashPlusProduct } = load("@/lib/integrations/bitget");
  const probe = () => probeBitgetCashPlusProduct({ apiKey: "key", apiSecret: "secret", passphrase: "pass" });
  assert.deepEqual(await probe(), {
    status: "returned", aprPercent: 4.5, coins: ["USDT", "USDC"],
    dataChangesCommitted: false, includesHoldingAmounts: false,
  });
  assert.equal(calls.length, 1);

  reply = { code: "00000", data: { subscribeCoinList: [] } };
  assert.equal((await probe()).status, "empty");
  reply = { code: "00000", data: { cashPlusApr: "0", subscribeCoinList: [{ coin: "USDC" }] } };
  assert.equal((await probe()).aprPercent, 0);
  reply = { code: "00000", data: { cashPlusApr: "0.045", subscribeCoinList: [{ coin: "USDC" }, null] } };
  assert.deepEqual(await probe(), {
    status: "partial", aprPercent: 4.5, coins: ["USDC"],
    dataChangesCommitted: false, includesHoldingAmounts: false,
  });
  reply = { code: "00000", data: { subscribeCoinList: [{ coin: "USDC" }] } };
  assert.equal((await probe()).status, "partial");

  httpStatus = 400;
  reply = { code: "40006", msg: "upstream message should stay private" };
  assert.deepEqual(await probe(), {
    status: "request_failed", errorKind: "upstream_response", httpStatus: 400, apiCode: "40006",
    dataChangesCommitted: false, includesHoldingAmounts: false,
  });
  networkError = new TypeError("private error");
  assert.equal((await probe()).errorKind, "network_or_type_error");
  assert.ok(calls.every(({ url, method, options }) => url === "https://api.bitget.com/api/v3/earn/cashplus/subscribe-info"
    && method === "GET" && options.retry === false));
});

test("Bitget product diagnostic is authenticated, same-origin, and does not expose credentials", async () => {
  const unauthorized = routeWithMocks({ identity: null });
  assert.equal((await unauthorized.get(request())).status, 401);
  assert.equal(unauthorized.calls.credentials.length, 0);

  const crossOrigin = routeWithMocks();
  assert.equal((await crossOrigin.post(request("POST", "https://attacker.example"))).status, 403);
  assert.equal(crossOrigin.calls.credentials.length, 0);
  assert.equal(crossOrigin.calls.probes.length, 0);

  const valid = routeWithMocks();
  const response = await valid.get(request());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(valid.calls.credentials[0].slice(1), ["owner", "bitget-global"]);
  assert.equal(valid.calls.probes[0][0].apiKey, "secret-key");
  assert.equal(body.includesHoldingAmounts, false);
  assert.equal(body.dataChangesCommitted, false);
  assert.equal(JSON.stringify(body).includes("secret-key"), false);
  assert.equal(JSON.stringify(body).includes("secret"), false);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
});

test("product trace is restricted to one authenticated USDC product", async () => {
  const invalid = routeWithMocks();
  assert.equal((await invalid.get(request("GET", undefined, "?mode=trace&asset=USDT&productId=123"))).status, 400);
  assert.equal(invalid.calls.credentials.length, 0);
  const valid = routeWithMocks();
  const response = await valid.get(request("GET", undefined, "?mode=trace&asset=USDC&productId=123"));
  assert.equal(response.status, 200);
  assert.deepEqual(valid.calls.traces[0].slice(1), ["123"]);
  assert.equal(valid.calls.targetedProbes.length, 0);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
});

test("concurrent diagnostics do not return another product's result", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const route = routeWithMocks({ traceProbe: () => pending });
  const first = route.get(request("GET", undefined, "?mode=trace&asset=USDC&productId=123"));
  await new Promise((resolve) => setImmediate(resolve));
  const other = await route.get(request("GET", undefined, "?mode=trace&asset=USDC&productId=456"));
  assert.equal(other.status, 429);
  finish({ status: "product_not_in_response", productId: "123" });
  assert.equal((await (await first).json()).productId, "123");
});

test("USDC product trace distinguishes absent, filtered, available and failed responses without disclosing private data", async () => {
  const target = "1489779095214833664";
  let responseData = [];
  let failure;
  const calls = [];
  const load = moduleLoader({
    "@/lib/exchange-fetch": {
      exchangeFetch: async (url, _init, options) => {
        calls.push({ url: new URL(url), options });
        if (failure) throw failure;
        return new Response(JSON.stringify({ code: "00000", data: responseData }), { status: 200 });
      },
      readExchangeText: async (response) => response.text(),
      logExchangePayload: () => {},
    },
    "@/lib/sync-diagnostics": { syncDiagnostic: () => {} },
    "@/lib/platform-capabilities": { apiAssetsFor: () => [] },
  });
  const { probeBitgetUsdcProductTrace } = load("@/lib/integrations/bitget");
  const probe = () => probeBitgetUsdcProductTrace({ apiKey: "key", apiSecret: "secret", passphrase: "pass" }, target);
  assert.equal((await probe()).status, "product_not_in_response");
  responseData = [{ productId: target, coin: "USDC", periodType: "flexible", status: "off_line", holdAmount: "private" }];
  const filtered = await probe();
  assert.equal(filtered.status, "product_in_response");
  assert.equal(filtered.matchingOffline, true);
  assert.equal(filtered.selectedWithoutHoldings, false);
  responseData[0] = { ...responseData[0], status: "in_progress", apyType: "ladder", apyList: [{ minStepVal: "0", maxStepVal: "300000", currentApy: "11" }] };
  const available = await probe();
  assert.equal(available.selectedWithoutHoldings, true);
  assert.equal(available.aprStatus, "available");
  assert.equal(available.capacityStatus, "available");
  assert.equal(JSON.stringify(available).includes("private"), false);
  responseData = { unexpected: "shape" };
  assert.equal((await probe()).status, "invalid_product_list");
  failure = new Error("Bitget read-only API failed (429/40010)");
  const limited = await probe();
  assert.equal(limited.errorKind, "upstream_response");
  assert.equal(limited.httpStatus, 429);
  assert.equal(limited.apiCode, "40010");
  failure = new TypeError("secret should not leak");
  const failed = await probe();
  assert.equal(failed.status, "request_failed");
  assert.equal(failed.errorKind, "network_or_type_error");
  assert.equal(JSON.stringify(failed).includes("secret"), false);
  assert.equal(calls.every(({ url, options }) => url.pathname === "/api/v2/earn/savings/product"
    && url.search === "?coin=USDC&filter=available_and_held" && options?.retry === false), true);
});

test("Bitget product diagnostic requires an existing complete read-only credential", async () => {
  const unconfigured = routeWithMocks({ credential: null });
  const response = await unconfigured.get(request());
  assert.equal(response.status, 409);
  assert.equal(unconfigured.calls.probes.length, 0);
});

test("single-product diagnostic validates and scopes the requested asset and product ID", async () => {
  const invalid = routeWithMocks();
  const invalidResponse = await invalid.get(request("GET", undefined, "?asset=USDC&productId=not-a-number"));
  assert.equal(invalidResponse.status, 400);
  assert.equal(invalid.calls.credentials.length, 0);

  const valid = routeWithMocks();
  const response = await valid.get(request("GET", undefined, "?asset=USDC&productId=984594834441801728"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(valid.calls.probes.length, 0);
  assert.equal(valid.calls.targetedProbes.length, 1);
  assert.deepEqual(valid.calls.targetedProbes[0].slice(1), ["USDC", "984594834441801728"]);
  assert.equal(body.scope, "Single Bitget product remaining amount evidence");
  assert.equal(body.dataChangesCommitted, false);
});

test("Bitget product evidence reads product and subscription endpoints only, then strips unrelated fields", async () => {
  const calls = [];
  const load = moduleLoader({
    "@/lib/exchange-fetch": {
      exchangeFetch: async (url, init) => {
        const parsed = new URL(url);
        calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams.entries()), method: init?.method ?? "GET" });
        if (parsed.pathname.endsWith("/savings/product")) {
          const coin = parsed.searchParams.get("coin");
          const data = coin === "USDT" ? [
            { productId: "flex-ladder", coin, periodType: "flexible", period: "", apyType: "ladder", status: "in_progress", productLevel: "normal", holdAmount: "123", apyList: [{ rateLevel: "0", minStepVal: "0", maxStepVal: "200", currentApy: "6.00", orderId: "private" }] },
            { productId: "fixed-single", coin, periodType: "fixed", period: "7d", apyType: "single", status: "in_progress", productLevel: "normal", apyList: [{ rateLevel: "0", minStepVal: "0", maxStepVal: "-1", currentApy: "3.00" }] },
          ] : [];
          return new Response(JSON.stringify({ code: "00000", msg: "success", data }), { status: 200 });
        }
        return new Response(JSON.stringify({ code: "00000", msg: "success", data: {
          singleMinAmount: "10", singleMaxAmount: "2000", remainingAmount: "4899",
          apyList: [{ rateLevel: "0", minStepVal: "0", maxStepVal: "200", currentApy: "6.00" }],
          holdAmount: "123", orderId: "private", secret: "private",
        } }), { status: 200 });
      },
      readExchangeText: async (response) => response.text(),
      logExchangePayload: () => {},
    },
    "@/lib/sync-diagnostics": { syncDiagnostic: () => {} },
    "@/lib/platform-capabilities": { apiAssetsFor: () => [] },
  });
  const { probeBitgetProductEvidence } = load("@/lib/integrations/bitget");
  const result = await probeBitgetProductEvidence({ apiKey: "key", apiSecret: "secret", passphrase: "pass" });

  assert.equal(result.requestsStarted, 6);
  assert.equal(result.requestLimit, 8);
  assert.deepEqual(result.products.map((entry) => entry.asset), ["USDT", "USDC", "BTC", "USDGO"]);
  assert.equal(result.products[0].rows[0].apyType, "ladder");
  assert.equal("holdAmount" in result.products[0].rows[0], false);
  assert.deepEqual(calls.map((call) => call.path), [
    "/api/v2/earn/savings/product", "/api/v2/earn/savings/product",
    "/api/v2/earn/savings/product", "/api/v2/earn/savings/product",
    "/api/v2/earn/savings/subscribe-info", "/api/v2/earn/savings/subscribe-info",
  ]);
  assert.equal(calls.every((call) => call.method === "GET"), true);
  assert.deepEqual(result.subscriptionDetails.map((entry) => entry.periodType), ["flexible", "fixed"]);
  assert.equal(result.subscriptionDetails[0].data.remainingAmount, "4899");
  assert.equal("holdAmount" in result.subscriptionDetails[0].data, false);
  assert.equal("secret" in result.subscriptionDetails[0].data, false);
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("single-product capacity evidence verifies the product and reads only its subscription detail", async () => {
  const calls = [];
  const targetProductId = "984594834441801728";
  const load = moduleLoader({
    "@/lib/exchange-fetch": {
      exchangeFetch: async (url, init) => {
        const parsed = new URL(url);
        calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams.entries()), method: init?.method ?? "GET" });
        const data = parsed.pathname.endsWith("/savings/product")
          ? [
            { productId: targetProductId, coin: "USDC", periodType: "flexible", apyType: "ladder", status: "in_progress", apyList: [{ minStepVal: "0", maxStepVal: "300", currentApy: "6.66" }, { minStepVal: "300", maxStepVal: "1000000", currentApy: "1.87" }], holdAmount: "private" },
            { productId: "other-product", coin: "USDC", periodType: "flexible", apyType: "single", apyList: [{ minStepVal: "0", maxStepVal: "10000000", currentApy: "8" }] },
          ]
          : { singleMinAmount: "0.1", singleMaxAmount: "1000000", remainingAmount: "999096.44", apyList: [{ minStepVal: "0", maxStepVal: "300", currentApy: "6.66" }, { minStepVal: "300", maxStepVal: "1000000", currentApy: "1.87" }], holdAmount: "private", secret: "private" };
        return new Response(JSON.stringify({ code: "00000", msg: "success", data }), { status: 200 });
      },
      readExchangeText: async (response) => response.text(),
      logExchangePayload: () => {},
    },
    "@/lib/sync-diagnostics": { syncDiagnostic: () => {} },
    "@/lib/platform-capabilities": { apiAssetsFor: () => [] },
  });
  const { probeBitgetProductCapacity } = load("@/lib/integrations/bitget");
  const result = await probeBitgetProductCapacity(
    { apiKey: "key", apiSecret: "secret", passphrase: "pass" },
    "USDC",
    targetProductId,
  );

  assert.equal(result.status, "returned");
  assert.equal(result.requestsStarted, 2);
  assert.equal(result.includesHoldingAmounts, false);
  assert.equal(result.includesRemainingAmountField, true);
  assert.equal(result.subscriptionDetail.remainingAmount, "999096.44");
  assert.equal(result.product.apyType, "ladder");
  assert.equal("holdAmount" in result.product, false);
  assert.equal("holdAmount" in result.subscriptionDetail, false);
  assert.equal("secret" in result.subscriptionDetail, false);
  assert.deepEqual(calls, [
    { path: "/api/v2/earn/savings/product", query: { coin: "USDC", filter: "available_and_held" }, method: "GET" },
    { path: "/api/v2/earn/savings/subscribe-info", query: { productId: targetProductId, periodType: "flexible" }, method: "GET" },
  ]);
});
