import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const credential = { apiKey: "mock-api-key", apiSecret: btoa("for unit tests only") };
const fetchedAt = "2026-12-01T00:00:00.000Z";
const keyInfo = { error: [], result: { permissions: ["query-funds"], api_key: credential.apiKey, user: "private-ref" } };
const page = (items, next_cursor = null) => ({ error: [], result: { items, next_cursor } });
const instant = {
  id: "A", asset: "USDT", lock_type: { type: "instant" }, can_allocate: true,
  apr_estimate: { low: "4.250", high: 4.25 }, user_min_allocation: "0.01",
};
const timed = { ...instant, id: "B", asset: "USDC", lock_type: { type: "timed", duration_months: "3" } };
const allocation = (row, native) => ({
  strategy_id: row.id, native_asset: row.asset, amount_allocated: { total: { native, converted: "411927.83741236" } },
  payout: { period_end: "2026-12-15", estimated_reward: { native: "411927.83741236" } }, reference: "private-ref",
});
const a = "kraken:USDT:flexible:A";
const b = "kraken:USDC:fixed:B";

async function sync(products, allocations, access = keyInfo) {
  const responses = [access, ...(Array.isArray(products) ? products : [products]), allocations];
  const requests = [];
  const load = moduleLoader({}, {
    fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body), method: init.method });
      const response = responses[requests.length - 1];
      if (response instanceof Error) throw response;
      return Response.json(response);
    },
  });
  const { fetchKrakenSnapshot } = load("@/lib/integrations/kraken");
  const { collectSyncDiagnostics } = load("@/lib/sync-diagnostics");
  const { result: snapshot, captured } = await collectSyncDiagnostics(() => fetchKrakenSnapshot(credential, fetchedAt));
  const incomplete = captured.find((record) => record.event === "kraken_earn_read_incomplete");
  const output = JSON.stringify({ snapshot, checks: incomplete?.checks });
  for (const privateField of ["private-ref", credential.apiKey, credential.apiSecret, "2026-12-15", "411927.83741236"]) {
    assert.equal(output.includes(privateField), false, "private data, payouts and converted amounts stay out of sync results");
  }
  return { ...snapshot, requests, incomplete };
}

test("Kraken daily sync matches instant and timed products by ID and native asset in three reads", async () => {
  const btc = { ...instant, id: "C", asset: "XXBT", yield_source: { type: "staking" } };
  const ignored = [
    { ...instant, id: "auto", lock_type: { type: "flex" } },
    { ...timed, id: "btc-timed", asset: "BTC" },
    { ...instant, id: "usd-go", asset: "USDGO" },
    { ...instant, id: "usd-g", asset: "USDG" },
    { ...instant, id: "locked", lock_type: { type: "bonded" } },
  ];
  const result = await sync(page([instant, timed, btc, ...ignored]), page([
    allocation(timed, "112.5"), { ...allocation(btc, "0.04"), native_asset: "XBT" },
    ...ignored.map((row) => allocation(row, "98")),
  ]));
  assert.deepEqual(result.requests.map(({ url, method }) => [new URL(url).pathname, method]), [
    ["/0/private/GetApiKeyInfo", "POST"], ["/0/private/Earn/Strategies", "POST"], ["/0/private/Earn/Allocations", "POST"],
  ]);
  assert.equal(result.requests[2].body.hide_zero_allocations, true);
  assert.deepEqual(result.sync.completeScopeKeys.sort(), [
    "kraken:BTC:flexible", "kraken:USDC:fixed", "kraken:USDC:flexible", "kraken:USDT:fixed", "kraken:USDT:flexible",
  ]);
  assert.equal(result.sync.holdings, true);
  assert.equal(result.sync.products, true);
  assert.deepEqual(result.rates.map(({ productId }) => productId), [a, b, "kraken:BTC:flexible:C"]);
  assert.deepEqual(result.holdings, { [a]: 0, [b]: 112.5, "kraken:BTC:flexible:C": 0.04 });
  assert.deepEqual(result.positions, [{ productId: b, accountId: "kraken", amount: 112.5, updatedAt: fetchedAt, source: "api" }]);
  const [flexible, fixed, coin] = result.rates;
  assert.equal(flexible.minimumAmount, 0.01);
  assert.equal(coin.minimumAmount, undefined);
  assert.deepEqual(fixed.catalog, {
    accountId: "kraken", exchange: "kraken", region: "global", asset: "USDC", holdingDataMode: "api", apiAccess: "authenticated",
  });
  assert.equal(fixed.identityKey, b);
  assert.equal(fixed.externalProductId, timed.id);
  assert.equal(fixed.termMonths, 3);
  assert.equal(fixed.termDays, undefined);
  assert.equal(fixed.holdingRateStatus, "unverified");
  assert.equal(flexible.holdingRateStatus, undefined);
});

test("Kraken preserves quoted APY, normalizes a single estimate to APR and never guesses a range", async () => {
  const { rates, sync: status } = await sync(page([
    instant,
    { ...instant, id: "zero", apr_estimate: { low: 0, high: "0" } },
    { ...instant, id: "range", apr_estimate: { low: "0", high: "7" } },
    { ...instant, id: "one", apr_estimate: { high: "4" } },
    { ...instant, id: "invalid", apr_estimate: { high: "2x", low: "2x" } },
    { ...instant, id: "missing", apr_estimate: null },
  ]), page([]));
  assert.equal(status.productStatus, "complete");
  assert.equal(rates[0].rateUnit, "APY");
  assert.equal(rates[0].tiers[0].apy, 4.25);
  assert.equal(rates[0].apr, rates[0].tiers[0].apr);
  assert.ok(Math.abs(((1 + rates[0].apr / 36500) ** 365 - 1) * 100 - 4.25) < 1e-9);
  assert.equal(rates[1].tiers[0].apy, 0);
  assert.equal(rates[1].aprStatus, "available");
  for (const rate of rates.slice(2)) {
    assert.equal(rate.rateCoverage, "unavailable");
    assert.equal(rate.aprStatus, "unavailable");
    assert.equal(rate.rateShape, "no_rate");
    assert.equal(rate.tiers[0].apy, undefined);
    assert.equal(rate.capacityStatus, "available");
  }
});

test("Kraken distinguishes absent, unreadable, zero and finite caps independently of eligibility", async () => {
  const { rates } = await sync(page([
    instant, ...[null, -1, "n/a", "0", "1200"].map((user_cap, i) => ({ ...instant, id: String(i), user_cap })),
    { ...instant, id: "closed", can_allocate: false },
  ]), page([]));
  assert.equal(rates[0].subscriptionMaximumSource, "not_returned");
  assert.equal(rates[0].subscriptionMaximumStatus, "unlimited");
  assert.equal(rates[0].tiers[0].maxStatus, "unlimited");
  for (const rate of rates.slice(1, 4)) {
    assert.equal(rate.tiers[0].max, null);
    assert.equal(rate.tiers[0].maxStatus, undefined);
    assert.equal(rate.subscriptionMaximumStatus, "unreadable");
    assert.equal(rate.capacityStatus, "unavailable");
    assert.equal(rate.rateCoverage, "base_only");
  }
  assert.equal(rates[4].availability, "unavailable");
  assert.equal(rates[4].tiers[0].max, 0);
  assert.equal(rates[5].subscriptionMaximumStatus, "limited");
  assert.equal(rates[5].tiers[0].max, 1200);
  assert.equal(rates[5].availability, "available");
  assert.equal(rates[6].eligibilityStatus, "ineligible");
  assert.equal(rates[6].availability, "unavailable");
});

test("Kraken keeps positive timed holdings with missing terms and does not derive maturity or locked yield", async () => {
  const rows = [undefined, 0, -1, 1.5, "3 months"].map((duration_months, i) => ({
    ...timed, id: "t" + i, apr_estimate: null,
    lock_type: { type: "timed", duration_months, payout_frequency: 604800 },
  }));
  const result = await sync(page(rows), page(rows.map((row) => allocation(row, "9"))));
  assert.equal(result.positions.length, rows.length);
  for (const rate of result.rates) {
    assert.equal(rate.termDays, undefined);
    assert.equal(rate.termMonths, undefined);
    assert.equal(rate.holdingRateStatus, "unverified");
    assert.equal(rate.aprStatus, "unavailable");
    assert.equal(result.holdings[rate.productId], 9);
  }
});

test("Kraken emits zeroes only on complete correlated responses, preserving unambiguous positives", async () => {
  const deposit = allocation(timed, "12");
  const ambiguous = await sync(page([instant, timed, instant]), page([allocation(instant, 4)]));
  assert.equal(ambiguous.sync.productStatus, "partial");
  assert.deepEqual(ambiguous.rates.map((row) => row.productId), [b]);
  assert.deepEqual(ambiguous.holdings, {});
  const empty = await sync(page([instant, timed]), page([]));
  assert.deepEqual(empty.holdings, { [a]: 0, [b]: 0 });
  for (const [products, allocations] of [
    [[page([instant, timed], "next"), page([], "next")], page([deposit])],
    [page([instant, timed]), page([deposit, allocation(instant, 0)], "next")],
    [page([instant, timed, instant]), page([deposit, allocation(instant, 7)])],
    [page([instant, timed, { ...instant, id: null }]), page([deposit])],
    [page([instant, timed, { ...instant, id: "other", lock_type: null }]), page([deposit])],
    ...[
      [allocation(instant, 2), allocation(instant, 4)],
      [allocation(instant, 2), allocation(instant, "3x")],
      [allocation(instant, 2), { ...allocation(instant, 4), native_asset: "USDC" }],
      [{ ...allocation(instant, 2), native_asset: "USDC" }, allocation(instant, 4)],
      [allocation(instant, 2), { ...allocation(instant, 4), native_asset: null }, allocation(instant, 7)],
      [{ ...allocation(instant, 7), native_asset: "EUR" }],
      [{ ...allocation(instant, 7), native_asset: "USDC" }],
      [{ ...allocation(instant, 7), strategy_id: "missing" }],
      [{ ...allocation(instant, 7), strategy_id: undefined }],
      [allocation(instant, undefined)], [allocation(instant, "12x")], [allocation(instant, "-1")],
    ].map((rows) => [page([instant, timed]), page([deposit, ...rows])]),
  ]) {
    const result = await sync(products, allocations);
    assert.deepEqual(result.sync.completeScopeKeys, []);
    assert.equal(result.sync.holdingStatus, "partial");
    assert.deepEqual(result.holdings, { [b]: 12 });
    assert.equal(result.positions.length, 1);
  }
});

test("Kraken sync is not truncated to the probe report display limit", async () => {
  const rows = Array.from({ length: 41 }, (_, i) => ({ ...instant, id: "strategy" + i }));
  const result = await sync(page(rows), page([allocation(rows.at(-1), 1)]));
  assert.equal(result.rates.length, 41);
  assert.equal(result.holdings["kraken:USDT:flexible:strategy40"], 1);
  assert.equal(result.sync.holdingStatus, "complete");
  assert.equal(result.incomplete, undefined);
});

test("Kraken follows a signed strategy cursor and correlates allocations across all pages", async () => {
  const result = await sync([page([instant], "private-ref"), page([timed])], page([allocation(timed, 6)]));
  assert.deepEqual(result.requests.map(({ url }) => new URL(url).pathname), [
    "/0/private/GetApiKeyInfo", "/0/private/Earn/Strategies", "/0/private/Earn/Strategies", "/0/private/Earn/Allocations",
  ]);
  const first = result.requests[1].body;
  const second = result.requests[2].body;
  assert.equal(first.cursor, undefined);
  assert.equal(second.cursor, "private-ref");
  assert.ok(second.nonce > first.nonce);
  assert.equal(result.requests[3].body.cursor, undefined);
  assert.deepEqual(result.holdings, { [a]: 0, [b]: 6 });
  assert.equal(result.sync.productStatus, "complete");
});

test("Kraken bounds repeated, missing and invalid cursors and never sends a cursor to Allocations", async () => {
  for (const pages of [
    [page([instant], {})], [page([instant], " ")], [page([instant], "")],
    [{ error: [], result: { items: [instant], has_more: true } }],
    [page([instant], "next"), { error: [], result: { items: [timed] } }],
    [page([instant], "next"), page([timed], "next")],
    [page([instant], "next"), page([timed], "other"), page([], "next")],
    [page([instant], "1"), ...["2", "3", "4", "5"].map((cursor) => page([], cursor))],
  ]) {
    const result = await sync(pages, page([]));
    assert.equal(result.requests.length, pages.length + 2);
    assert.equal(result.sync.productStatus, "partial");
    assert.equal(result.sync.holdingStatus, "partial");
    assert.equal(result.sync.diagnostic, "scopes:产品信息未完整获取");
    assert.deepEqual(result.holdings, {});
    assert.deepEqual(result.sync.completeScopeKeys, []);
  }
  const allocations = await sync(page([instant]), page([], "next"));
  assert.equal(allocations.requests.length, 3);
  assert.equal(allocations.sync.holdingStatus, "partial");
  assert.equal(allocations.sync.diagnostic, "scopes:持仓未完整核对");
  assert.deepEqual(allocations.incomplete.checks[0].issues, ["more_pages"]);
  assert.deepEqual(allocations.holdings, {});
});

test("Kraken stops on business throttling, preserves earlier pages and records the cooldown", async () => {
  const error = { error: ["EAPI:Rate limit exceeded private-ref"] };
  const interrupted = await sync([page([instant], "next"), error], page([]));
  assert.equal(interrupted.rates.length, 1);
  assert.equal(interrupted.sync.productStatus, "partial");
  assert.equal(interrupted.requests.at(-1).url.endsWith("/Strategies"), true);
  for (const result of [interrupted, await sync(error, page([])), await sync(page([instant]), error), await sync(page([]), page([]), error)]) {
    assert.equal(result.sync.retryAfterSeconds, 60);
    assert.equal(result.sync.holdingStatus, "error");
    assert.deepEqual(result.holdings, {});
    assert.deepEqual(result.sync.completeScopeKeys, []);
  }
});

test("Kraken permission and product failures stop further reads, allocation failures retain rates only", async () => {
  const error = { error: ["EGeneral:Permission denied private-ref"] };
  const denied = await sync(page([instant]), page([]), { error: [], result: { permissions: ["query-funds", "earn-funds"] } });
  const productFailure = await sync(error, page([]));
  const allocationFailure = await sync(page([instant]), error);
  assert.equal(denied.requests.length, 1);
  assert.equal(productFailure.requests.length, 2);
  assert.equal(allocationFailure.requests.length, 3);
  for (const result of [denied, productFailure, allocationFailure]) {
    assert.deepEqual(result.sync.completeScopeKeys, []);
    assert.equal(result.sync.holdingStatus, "error");
    assert.deepEqual(result.holdings, {});
    assert.deepEqual(result.positions, []);
  }
  assert.equal(productFailure.sync.productStatus, "error");
  assert.equal(allocationFailure.sync.productStatus, "complete");
  assert.equal(allocationFailure.rates.length, 1);
  assert.equal(denied.sync.diagnostic, "scopes:API 访问校验失败");
  assert.equal(productFailure.sync.diagnostic, "scopes:产品信息获取失败");
  assert.equal(allocationFailure.sync.diagnostic, "scopes:持仓获取失败");
  assert.deepEqual(allocationFailure.incomplete.checks, [{
    path: "/0/private/Earn/Allocations", asset: undefined, status: "error", httpStatus: 200,
    issues: undefined, note: "请核对 Query Funds 只读权限。",
  }]);
  const budgetFailure = await sync(page([instant]), new Error("Too many subrequests private-ref"));
  assert.equal(budgetFailure.sync.diagnostic, "scopes:持仓获取失败");
  assert.equal(budgetFailure.incomplete.checks[0].note, "本次同步达到服务端子请求上限。");
});
