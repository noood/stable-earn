import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { moduleLoader } from "./helpers/load-ts.mjs";

const { formatStartupRequestTiming } = moduleLoader()("@/lib/startup-timing-format");
const { coinbaseLendingRemainingCapacity } = moduleLoader()("@/lib/opportunity-policy");
const { fetchBrowserRefresh, browserRefreshIdHeader, browserRefreshGroupHeader, browserRefreshResultHeader } = moduleLoader()("@/lib/browser-refresh");

// Exercise the actual refresh and PUT-body construction inside Dashboard,
// with React state setters and network boundaries replaced by test doubles.
const source = ts.createSourceFile("dashboard.tsx", readFileSync(new URL("../app/components/dashboard/dashboard.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = [];
function visit(node) {
  if (ts.isFunctionDeclaration(node) && ["refreshEndpoint", "refreshRates", "persistPortfolio"].includes(node.name?.text)) functions.push(node.getText(source));
  ts.forEachChild(node, visit);
}
visit(source);
assert.equal(functions.length, 3);
const code = ts.transpileModule(functions.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function createRefresh(deps) {
  const bindings = {
    previewThresholdQuery: () => "",
    localPreview: true,
    fetchBrowserRefresh,
    minimumOpportunityApr: 6,
    queuedRefresh: false,
    coinbaseLendingRemainingCapacity,
    currentMetricValues: { current: null },
    metricRollId: { current: 0 },
    latestMetricSnapshotAt: { current: Number.NEGATIVE_INFINITY },
    attentionFlashId: { current: 0 },
    ...deps,
  };
  for (const [, name] of code.matchAll(/\b(set[A-Z]\w*)\(/g)) bindings[name] ??= () => {};
  return new Function(...Object.keys(bindings), `${code}; return refreshRates;`)(...Object.values(bindings));
}

test("daily opening and manual refresh use two POSTs with one run ID; ordinary cache polling stays GET", async () => {
  const requests = [];
  let dailyAttempt = 0;
  const deps = {
    productsEndpoint: "/products", isDemo: false, localPreview: false,
    valueRefreshPreview: false, valueViewVersion: { current: 0 },
    lastProductRequestAtRef: { current: null },
    reportStartupDiagnostic: () => {},
    formatStartupRequestTiming,
    dailyRefreshPendingRef: { current: true }, refreshInFlightRef: { current: false }, productRequestGenerationRef: { current: 0 },
    hiddenProductIdsRef: { current: [] },
    fetch: async (url, options) => {
      const group = options.headers?.[browserRefreshGroupHeader];
      requests.push([url, options.method, group, options.headers?.[browserRefreshIdHeader]]);
      if (group === "background") return new Response(null, { status: 204 });
      const waiting = url.endsWith("visit=1") && ++dailyAttempt === 1;
      return Response.json({
        dailyRefreshPending: waiting,
        products: [], rates: [], holdingUpdates: {},
        cache: { state: waiting ? "syncing" : "fresh" },
      }, { headers: group ? { [browserRefreshResultHeader]: "1" } : {} });
    },
  };
  const refresh = createRefresh(deps);
  assert.equal(await refresh({}), true);
  assert.equal(await refresh({}, { silent: true }), true);
  assert.equal(await refresh({}, { silent: true }), true);
  assert.equal(await refresh({}, { manual: true }), true);
  assert.deepEqual(requests.map((request) => request.slice(0, 3)), [
    ["/products?visit=1", "POST", "http"], ["/products?visit=1", "POST", "background"],
    ["/products?visit=1", "POST", "http"], ["/products?visit=1", "POST", "background"],
    ["/products", "GET", undefined],
    ["/products?refresh=1", "POST", "http"], ["/products?refresh=1", "POST", "background"],
  ]);
  for (const index of [0, 2, 5]) assert.equal(requests[index][3], requests[index + 1][3]);
  assert.equal(new Set([requests[0][3], requests[2][3], requests[5][3]]).size, 3);
  assert.equal(deps.dailyRefreshPendingRef.current, false);
});

test("a browser batch transport failure cancels an acknowledged unfinished round", async () => {
  const calls = [];
  await assert.rejects(fetchBrowserRefresh("/products?refresh=1", async (_url, options) => {
    const group = options.headers[browserRefreshGroupHeader];
    calls.push([group, options.headers[browserRefreshIdHeader]]);
    if (group === "background") throw new Error("connection lost");
    return new Response(null, { status: 204 });
  }));
  assert.deepEqual(calls.map(([group]) => group), ["http", "background", "cancel"]);
  assert.equal(new Set(calls.map(([, id]) => id)).size, 1);
});

test("startup diagnostics distinguish a daily refresh request from a later cache poll", async () => {
  const diagnostics = [];
  let requests = 0;
  const deps = {
    productsEndpoint: "/products?diagnostics=1", isDemo: false,
    valueRefreshPreview: false, valueViewVersion: { current: 0 },
    lastProductRequestAtRef: { current: null },
    reportStartupDiagnostic: (...entry) => diagnostics.push(entry),
    formatStartupRequestTiming,
    dailyRefreshPendingRef: { current: true }, refreshInFlightRef: { current: false }, productRequestGenerationRef: { current: 0 },
    hiddenProductIdsRef: { current: [] },
    fetch: async () => {
      requests += 1;
      return { ok: true, status: 200, headers: { get: () => "app;dur=10" }, json: async () => ({
        dailyRefreshPending: false,
        dailyRefreshDiagnostic: { state: "skipped", reason: "already_attempted_today" },
        products: [], rates: [], holdingUpdates: {}, cache: { state: "fresh" },
      }) };
    },
  };
  const refresh = createRefresh(deps);
  await refresh({});
  await refresh({}, { silent: true });

  assert.equal(requests, 2);
  assert.equal(diagnostics.findLast(([key]) => key === "daily-refresh")[1], "每日刷新请求");
  assert.match(diagnostics.findLast(([key]) => key === "daily-refresh")[2], /今天的刷新尝试已处理，本次只读取缓存/);
  assert.equal(diagnostics.findLast(([key]) => key === "product-poll")[1], "产品缓存轮询");
});

for (const scenario of [
  { name: "completed today", marker: { day: "2026-10-20", completed: true }, pending: false },
  { name: "not committed today", marker: { day: "2026-10-20", completed: false }, pending: true },
  { name: "missing marker", marker: undefined, pending: true },
  { name: "malformed marker", marker: { completed: true }, pending: true },
  { name: "failed cache read", readError: true, pending: true },
  { name: "saved final failure without a successful cache", marker: { day: "2026-10-20", completed: true }, finalFailure: true, pending: false },
]) {
  test(`opening cache controls the daily request safely: ${scenario.name}`, async () => {
    const requests = [], diagnostics = [];
    const deps = {
      productsEndpoint: "/products", isDemo: false,
      valueRefreshPreview: false, valueViewVersion: { current: 0 },
      lastProductRequestAtRef: { current: null },
      reportStartupDiagnostic: (...entry) => diagnostics.push(entry), formatStartupRequestTiming,
      dailyRefreshPendingRef: { current: true }, refreshInFlightRef: { current: false }, productRequestGenerationRef: { current: 0 },
      hiddenProductIdsRef: { current: [] },
      fetch: async (url, options) => {
        requests.push(options?.method ?? "GET");
        if (scenario.readError) throw Error("network");
        return { ok: !scenario.finalFailure, status: scenario.finalFailure ? 502 : 200, json: async () => ({
          products: [], rates: [], dailyRefresh: scenario.marker, dailyRefreshPending: false,
          cache: { state: scenario.finalFailure ? "error" : "fresh", updatedAt: null },
        }) };
      },
    };
    const refresh = createRefresh(deps);
    await refresh({}, { cacheOnly: true });
    assert.equal(deps.dailyRefreshPendingRef.current, scenario.pending);
    assert.equal(diagnostics.some(([key, , message]) => key === "daily-refresh" && message.includes("无需请求")), !scenario.pending);
    if (deps.dailyRefreshPendingRef.current) await refresh({});
    assert.deepEqual(requests, scenario.pending ? ["GET", "POST"] : ["GET"]);
  });
}

for (const scenario of [
  { name: "partial result", state: "updated", fallbacks: { bitget: "2026-09-05T00:56:15.064Z" } },
  { name: "ordinary cache read", state: "fresh", fallbacks: {} },
  { name: "opening cache read preserves daily opportunity without writing holdings", state: "fresh", fallbacks: {}, daily: true, cacheOnly: true },
  { name: "total failure carrying old synced flags", state: "error", fallbacks: {} },
  { name: "silent cache polling", state: "updated", fallbacks: {}, silent: true },
  { name: "daily refresh resumed after background wait", state: "updated", fallbacks: {}, silent: true, daily: true },
  { name: "recovery with unchanged amount", state: "updated", fallbacks: {} },
  { name: "personal data unavailable", state: "updated", fallbacks: {}, personalReady: false },
]) {
  test(`dashboard displays API holdings without a second browser save: ${scenario.name}`, async () => {
    const writes = [];
    const flashSteps = [];
    let displayed;
    const data = {
      products: ["bitget", "binance"].map((id) => ({ id, holdingDataMode: "api" })),
      holdingUpdates: { bitget: 299.64, binance: 0 }, holdingFallbacks: scenario.fallbacks,
      holdingSyncStates: { bitget: "synced", binance: "partial" }, cache: { state: scenario.state }, rates: [],
    };
    const deps = {
      isDemo: false, productsEndpoint: "/products", holdingsEndpoint: "/holdings",
      valueRefreshPreview: false, valueViewVersion: { current: 0 },
      lastProductRequestAtRef: { current: null },
      reportStartupDiagnostic: () => {},
      formatStartupRequestTiming,
      hiddenProductIdsRef: { current: [] }, productOverridesRef: { current: {} }, manualProductsRef: { current: [] },
      personalDataReadyRef: { current: scenario.personalReady !== false },
      holdingsRef: { current: {} },
      refreshInFlightRef: { current: false }, productRequestGenerationRef: { current: 0 }, dailyRefreshPendingRef: { current: Boolean(scenario.daily) },
      manualProductPayload: (product) => product,
      setHoldings: (value) => { displayed = value; },
      setAttentionFlash: (step) => { flashSteps.push(step); },
      fetch: async (_url, options) => {
        if (options?.method === "PUT") writes.push(JSON.parse(options.body));
        return { ok: true, json: async () => options?.method === "PUT" ? {} : data };
      },
    };
    const refresh = createRefresh(deps);
    const read = await refresh({}, { silent: scenario.silent, cacheOnly: scenario.cacheOnly });
    assert.equal(read, true);
    if (scenario.cacheOnly) assert.equal(deps.dailyRefreshPendingRef.current, true);
    assert.deepEqual(displayed, data.holdingUpdates);
    assert.deepEqual(flashSteps, scenario.silent ? [undefined, 1] : []);
    assert.deepEqual(writes, []);
  });
}
