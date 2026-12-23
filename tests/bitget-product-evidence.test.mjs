import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const credential = { apiKey: "secret-key", apiSecret: "secret", passphrase: "pass" };
const query = "?asset=USDC&productId=123";

function routeWithMocks({ identity = { userId: "owner" }, saved = credential, run } = {}) {
  const calls = { credentials: [], probes: [] };
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/db": {
      getDatabase: async () => ({}),
      getUserIdentity: async () => identity,
    },
    "@/lib/credentials": {
      loadCredential: async (...args) => { calls.credentials.push(args); return saved; },
    },
    "@/lib/integrations/bitget": {
      diagnoseBitgetProduct: async (...args) => {
        calls.probes.push(args);
        return run ? run(...args) : { status: "product_not_in_response" };
      },
    },
  });
  const route = load("@/app/private/api/diagnostics/bitget-products/route");
  return { ...route, calls };
}

function request(search = query, method = "GET", origin) {
  return new Request(`https://app.example/private/api/diagnostics/bitget-products${search}`, {
    method,
    headers: origin ? { origin } : { "sec-fetch-site": "same-origin" },
  });
}

test("single-product checks require authentication, same origin and one complete Bitget credential", async () => {
  const anonymous = routeWithMocks({ identity: null });
  assert.equal((await anonymous.GET(request())).status, 401);
  assert.equal(anonymous.calls.credentials.length, 0);
  const route = routeWithMocks();
  assert.equal((await route.POST(request(query, "POST", "https://other.example"))).status, 403);
  assert.equal((await route.POST(request(query, "POST"))).status, 403);
  assert.equal(route.calls.credentials.length, 0);
  const missing = routeWithMocks({ saved: null });
  assert.equal((await missing.GET(request())).status, 409);
  assert.equal(missing.calls.probes.length, 0);
  const result = await route.GET(request());
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  assert.doesNotMatch(await result.text(), /secret/);
  assert.deepEqual(route.calls.credentials[0].slice(1), ["owner", "bitget-global"]);
  assert.deepEqual(route.calls.probes[0], [credential, "USDC", "123", false]);
  assert.equal((await route.GET(request())).status, 429);
});

test("missing, invalid and obsolete modes cannot trigger sampling or a Cash+ call", async () => {
  const route = routeWithMocks();
  for (const search of ["", "?mode=cashplus", "?asset=USDC", "?productId=123", "?asset=ETH&productId=123",
    "?asset=USDC&productId=a", query + "&asset=BTC", query + "&mode=trace", query + "&capacity=2"]) {
    assert.equal((await route.GET(request(search))).status, 400, search);
  }
  assert.equal(route.calls.credentials.length, 0);
  for (const asset of ["USDT", "USDC", "USDGO", "BTC"]) {
    const valid = routeWithMocks();
    const response = await valid.POST(request(`?asset=${asset}&productId=123&capacity=1`, "POST", "https://app.example"));
    assert.equal(response.status, 200);
    assert.deepEqual(valid.calls.probes[0].slice(1), [asset, "123", true]);
  }
});

test("concurrent checks share only the same coin, ID and detail choice", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const route = routeWithMocks({ run: () => pending });
  const first = route.GET(request());
  const same = route.GET(request());
  for (const other of [query + "&capacity=1", "?asset=BTC&productId=123", "?asset=USDC&productId=456"]) {
    assert.equal((await route.GET(request(other))).status, 429);
  }
  finish({ status: "product_not_in_response", productId: "123" });
  assert.equal((await (await first).json()).productId, "123");
  assert.equal((await (await same).json()).productId, "123");
  assert.equal(route.calls.probes.length, 1);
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

function singleProductFixture(products, detail) {
  const calls = [];
  const load = moduleLoader({}, { fetch: async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: init.method ?? "GET" });
    const data = url.pathname.endsWith("/product") ? products : detail;
    if (data instanceof Error) throw data;
    if (data instanceof Response) return data;
    return Response.json({ code: "00000", data });
  } });
  const { diagnoseBitgetProduct } = load("@/lib/integrations/bitget");
  return { calls, probe: (asset = "USDC", capacity = false) => diagnoseBitgetProduct(credential, asset, "123", capacity) };
}

const flexible = {
  coin: "USDC", productId: "123", periodType: "flexible", status: "in_progress", apyType: "ladder",
  apyList: [{ minStepVal: "0", maxStepVal: "300", currentApy: "6.66", orderId: "private" }],
  holdAmount: "private",
};

test("a product-only trace distinguishes missing, filtered and invalid products without calling another endpoint", async () => {
  for (const [products, status, selection] of [
    [[], "product_not_in_response"],
    [{ invalid: true }, "invalid_product_list"],
    [[{ ...flexible, coin: "BTC" }], "product_in_response", "asset_mismatch"],
    [[{ ...flexible, productId: 123 }], "product_in_response", "invalid_identity"],
    [[{ ...flexible, periodType: "fixed" }], "product_in_response", "invalid_identity"],
    [[flexible, { ...flexible, periodType: "fixed", period: "7d" }], "product_in_response", "ambiguous_product"],
  ]) {
    const { calls, probe } = singleProductFixture(products);
    const result = await probe("USDC", true);
    assert.equal(result.status, status);
    assert.equal(result.selection, selection);
    assert.equal(calls.length, 1);
    assert.equal("capacity" in result, false);
  }
  for (const [row, selection, selected] of [
    [flexible, "selected", true],
    [{ ...flexible, status: "off_line" }, "offline", false],
    [{ ...flexible, periodType: "fixed", period: "7d", productLevel: "VIP" }, "vip_requires_holding", false],
    [{ ...flexible, productLevel: "VIP" }, "vip_requires_holding", false],
  ]) {
    const { calls, probe } = singleProductFixture([row]);
    const result = await probe();
    assert.equal(result.selection, selection);
    assert.equal(result.selectedWithoutHoldings, selected);
    assert.equal(result.aprStatus, "available");
    assert.equal(result.product.apyList[0].currentApy, "6.66");
    assert.doesNotMatch(JSON.stringify(result), /private|secret|holdAmount/);
    assert.equal(calls.length, 1);
  }
});

test("one list request serves tracing and optional capacity with the matching period type", async () => {
  for (const [asset, periodType] of [["USDGO", "flexible"], ["BTC", "fixed"], ["USDT", "fixed"]]) {
    const row = { ...flexible, coin: asset, periodType, period: "7d" };
    const { calls, probe } = singleProductFixture([row, { ...row, productId: "999", status: "private" }], {
      singleMinAmount: "0.1", singleMaxAmount: "1000", remainingAmount: "999.44", apyList: row.apyList,
      holdAmount: "private", secret: "private",
    });
    const result = await probe(asset, true);
    assert.equal(result.selectedWithoutHoldings, true);
    assert.equal(result.product.termDays, periodType === "fixed" ? 7 : undefined);
    assert.equal(result.requestsStarted, 2);
    assert.equal(result.dataChangesCommitted, false);
    assert.equal(result.includesHoldingAmounts, false);
    assert.equal(result.capacity.remainingAmount, "999.44");
    assert.equal(result.capacity.remainingAmountScope, "official_description_is_ambiguous");
    assert.equal(result.capacity.singleMinAmount, "0.1");
    assert.equal(result.capacity.singleMaxAmount, "1000");
    assert.doesNotMatch(JSON.stringify(result), /private|secret|holdAmount|orderId/);
    assert.deepEqual(calls, [
      { path: "/api/v2/earn/savings/product", query: { coin: asset, filter: "available_and_held" }, method: "GET" },
      { path: "/api/v2/earn/savings/subscribe-info", query: { productId: "123", periodType }, method: "GET" },
    ]);
  }
});

test("a detail failure preserves the product trace, never retries or leaks the upstream error", async () => {
  const { calls, probe } = singleProductFixture([flexible], Response.json({ code: "40010", msg: "private" }, { status: 429 }));
  const result = await probe("USDC", true);
  assert.equal(calls.length, 2);
  assert.equal(result.status, "product_in_response");
  assert.equal(result.capacity.status, "request_failed");
  assert.equal(result.capacity.httpStatus, 429);
  assert.equal(result.capacity.apiCode, "40010");
  assert.doesNotMatch(JSON.stringify(result), /private/);
  const failed = await singleProductFixture(new TypeError("private")).probe();
  assert.equal(failed.errorKind, "network_or_type_error");
  assert.doesNotMatch(JSON.stringify(failed), /private/);
});

test("missing or unreadable capacity fields are not reported as zero or forwarded verbatim", async () => {
  const empty = await singleProductFixture([flexible], {}).probe("USDC", true);
  assert.equal(empty.capacity.status, "empty");
  const partial = await singleProductFixture([flexible], { singleMinAmount: "0", remainingAmount: { balance: "private" } }).probe("USDC", true);
  assert.equal(partial.capacity.status, "partial");
  assert.equal(partial.capacity.singleMinAmount, "0");
  assert.equal(partial.capacity.remainingAmount, undefined);
  assert.doesNotMatch(JSON.stringify(partial), /private/);
});
