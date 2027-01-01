import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const credential = { apiKey: "mock-kraken-key", apiSecret: btoa("for unit tests only") };
const keyInfo = {
  error: [],
  result: { permissions: ["query-funds"], api_key: credential.apiKey, iban: "user-ref", ip_whitelist: ["192.0.2.1"] },
};
const instant = {
  id: "ESRFUO3-Q62XD-WIOIL7", asset: "USDC", lock_type: { type: "instant", payout_frequency: 604800 },
  apr_estimate: { low: "0.0000", high: "4.2500" }, user_cap: "2500", user_min_allocation: "0.1",
  can_allocate: false, yield_source: { type: "off_chain" },
};
const allocation = {
  strategy_id: instant.id, native_asset: instant.asset,
  amount_allocated: { total: { native: "8371.293847" } }, total_rewarded: { native: "37187" },
};
const page = (items, next_cursor = null) => ({ error: [], result: { items, next_cursor } });

async function check(responses, credentials = credential) {
  const requests = [];
  const load = moduleLoader({}, {
    Date: class extends Date { static now() { return 1735786899741; } },
    fetch: async (url, init) => {
      requests.push({ url, init });
      const next = responses[requests.length - 1];
      if (next instanceof Error) throw next;
      return next instanceof Response ? next : Response.json(next);
    },
  });
  const { withCapabilityProbeRequestGuard } = load("@/lib/exchange-fetch");
  const { probeKraken } = load("@/lib/integrations/kraken-probe");
  const { result, stopReason, requestsStarted } = await withCapabilityProbeRequestGuard(
    () => probeKraken(credentials), { stopOnError: true },
  );
  const report = JSON.stringify(result);
  for (const sensitive of [credential.apiKey, credential.apiSecret, "192.0.2.1", "8371.293847", "37187", "private-row", "bonded", "user-ref"]) {
    assert.equal(report.includes(sensitive), false);
  }
  assert.equal(requestsStarted, requests.length);
  return { requests, result, stopReason };
}

test("Kraken signs only the three read-only JSON POST requests with increasing nonces", async () => {
  const { requests, result, stopReason } = await check([keyInfo, page([instant]), page([allocation])]);
  assert.equal(stopReason, null);
  assert.deepEqual(requests.map((request) => request.url), [
    "https://api.kraken.com/0/private/GetApiKeyInfo",
    "https://api.kraken.com/0/private/Earn/Strategies", "https://api.kraken.com/0/private/Earn/Allocations",
  ]);
  assert.deepEqual(result[0], {
    item: "API 只读权限", path: "/0/private/GetApiKeyInfo", method: "POST", status: "checked",
  });
  let previous = 0;
  for (const { url, init } of requests) {
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);
    const { nonce } = JSON.parse(init.body);
    assert.ok(Number.isSafeInteger(nonce) && nonce > previous);
    previous = nonce;
    const digest = createHash("sha256").update(String(nonce) + init.body).digest();
    const signature = createHmac("sha512", Buffer.from(credential.apiSecret, "base64"))
      .update(new URL(url).pathname).update(digest).digest("base64");
    assert.equal(init.headers["API-Sign"], signature);
    assert.equal(init.headers["API-Key"], credential.apiKey);
    assert.equal(init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(init.body), url.endsWith("/Allocations") ? { nonce, hide_zero_allocations: true } : { nonce });
    assert.equal(JSON.stringify(init).includes(credential.apiSecret), false);
    assert.equal(JSON.stringify(result).includes(signature), false);
  }
  const holding = result.at(-1);
  assert.equal(holding.status, "checked");
  assert.equal(holding.rows, undefined);
  const empty = await check([keyInfo, page([instant]), page([])]);
  assert.deepEqual(holding, empty.result.at(-1));
});

test("Kraken keeps rates as percentages, separates lock types, and drops out-of-scope strategies", async () => {
  const products = [
    { ...instant, extra: "user-ref" },
    { id: "auto", asset: "USDT", lock_type: { type: "flex" }, user_cap: "0" },
    { id: "fixed", asset: "USDT", lock_type: { type: "timed", duration_months: 3, notes: "user-ref" } },
    { id: "coin", asset: "XBT", lock_type: { type: "instant" }, yield_source: { type: "staking" } },
    { id: "private-row", asset: "USDGO", lock_type: { type: "bonded" } },
    { id: "user-ref", asset: "USDG", lock_type: { type: "instant" } },
  ];
  const { result } = await check([keyInfo, page(products), page([{ strategy_id: "private-row", native_asset: "USDGO" }])]);
  const [, usdt, usdc, usdgo, btc, holding] = result;
  assert.deepEqual(result.slice(1, 5).map((row) => row.asset), ["USDT", "USDC", "USDGO", "BTC"]);
  assert.equal(usdt.status, "returned");
  assert.deepEqual(usdt.rows.map((row) => row.lockType), ["flex", "timed"]);
  assert.equal(usdt.rows[0].userCap, 0);
  assert.equal(usdt.rows[0].aprLowPercent, null);
  assert.equal(usdt.rows[1].duration_months, 3);
  assert.deepEqual(usdc.rows, [{
    id: instant.id, lockType: "instant", yieldSource: "off_chain", canAllocate: false,
    aprLowPercent: 0, aprHighPercent: 4.25, userCap: 2500, userCapStatus: "positive", minimumUsd: 0.1,
  }]);
  assert.equal(usdgo.status, "empty");
  assert.equal(btc.rows[0].yieldSource, "staking");
  assert.equal(holding.status, "checked");
});

test("Kraken cap reports separate missing, null, invalid, zero and positive values", async () => {
  const fixed = { ...instant, lock_type: { type: "timed" } };
  const items = [{ ...fixed, id: "no_cap" }, ...[null, "bad-input", "0", "500"].map((user_cap, index) => ({
    ...fixed, id: `fixed-${index}`, user_cap,
  }))];
  delete items[0].user_cap;
  const { result } = await check([keyInfo, page(items), page([])]);
  const report = result.find((row) => row.asset === "USDC");
  assert.deepEqual(report.rows.map((row) => [row.userCapStatus, row.userCap]), [
    ["absent", null], ["explicit_null", null], ["invalid", null], ["zero", 0], ["positive", 500],
  ]);
  assert.ok(!JSON.stringify(report).includes("bad-input"));
  assert.match(result.at(-1).note, /未观察到可匹配的定期实仓样本/);
});

test("Kraken reports broken identity, malformed amounts, and unconsumed pages as partial", async () => {
  const { result } = await check([
    keyInfo, page([instant, instant, { ...instant, asset: "BTC", id: null }, { ...instant, asset: "USDGO", id: credential.apiKey }]),
    page([{ ...allocation, amount_allocated: { total: { native: "12x" } } }]),
  ]);
  assert.deepEqual(result.map(({ status }) => status), ["checked", "empty", "partial", "partial", "partial", "partial"]);
  const mismatch = await check([keyInfo, page([instant]), page([{ ...allocation, strategy_id: "private-row" }])]);
  assert.equal(mismatch.result.at(-1).status, "partial");
  assert.deepEqual(mismatch.result.at(-1).issues, ["unmatched_strategy"]);
  const paged = await check([keyInfo, page([], "user-ref"), page([], "private-row")]);
  assert.ok(paged.result.slice(1).every((row) => row.status === "partial"));
  const broken = await check([keyInfo, page([{}]), page([{ native_asset: "USDT" }])]);
  assert.ok(broken.result.slice(1).every((row) => row.status === "partial"));
});

test("Kraken distinguishes historical zero allocations from missing or invalid fields", async () => {
  const zero = { ...allocation, strategy_id: "private-row", amount_allocated: { total: { native: "0.0000" } } };
  const { result } = await check([keyInfo, page([instant]), page([
    zero,
    { ...allocation, native_asset: "USDT" },
    { ...allocation, strategy_id: null },
    { ...allocation, amount_allocated: { total: { native: "invalid" } } },
    {},
    null,
  ])]);
  const holding = result.at(-1);
  assert.equal(holding.status, "partial");
  assert.deepEqual(holding.issues, [
    "unmatched_zero_allocation", "strategy_asset_mismatch", "missing_strategy_id",
    "invalid_amount", "missing_asset", "invalid_row",
  ]);
  assert.equal(holding.rows, undefined);
  assert.match(holding.note, /零余额历史记录未匹配到产品策略/);
});

test("Kraken masks upstream errors, stops at the first failure, and identifies throttling", async () => {
  for (const [reply, reason, retry] of [
    [{ error: ["EAPI:Rate limit exceeded user-ref"] }, "request_failed", 60],
    [new Response("user-ref", { status: 429 }), "rate_limited", 60],
    [new Response("user-ref", { status: 403 }), "request_failed"],
    [Response.redirect("https://example.org/user-ref"), "request_failed"],
    [{ error: ["EAPI:Invalid signature user-ref"] }, "request_failed"],
    [{ error: [], result: {} }, "request_failed"],
    [new Error("user-ref"), "request_failed"],
  ]) {
    const { requests, result, stopReason } = await check([reply]);
    assert.equal(stopReason, reason);
    assert.equal(requests.length, 1);
    assert.deepEqual(result.map(({ status }) => status), ["error", "not_checked", "not_checked"]);
    assert.equal(result[0].retryAfterSeconds, retry);
  }
  const denied = await check([keyInfo, page([instant]), { error: ["EGeneral:Permission denied user-ref"] }]);
  assert.equal(denied.result.at(-1).status, "error");
  assert.match(denied.result.at(-1).note, /Query Funds/);
  const badSecret = await check([], { ...credential, apiSecret: "!" });
  assert.equal(badSecret.requests.length, 0);
  assert.equal(badSecret.result[0].status, "error");
});

test("Kraken reports only field availability for term and locked rate candidates", async () => {
  const fixed = { ...instant, maturity_date: "2027-02-01", lock_type: { type: "timed", payout_frequency: 60 } };
  const { result } = await check([keyInfo, page([fixed]), page([{
    ...allocation, term_days: "37187", locked_apy: "8371.293847", user_id: "user-ref",
  }])]);
  assert.deepEqual(result.find((row) => row.asset === "USDC").fieldEvidence, ["maturity_date (string)"]);
  assert.deepEqual(result.at(-1).fieldEvidence, ["locked_apy (string)", "term_days (string)"]);
  assert.match(result.at(-1).note, /已观察到可匹配的定期实仓样本/);
  assert.match(result.at(-1).note, /发现期限候选字段。发现锁定利率候选字段/);
  assert.ok(!JSON.stringify(result).includes("2027-02-01"));
  const payout = await check([keyInfo, page([instant]), page([{
    ...allocation, payout: { period_end: "2027-02-01", estimated_reward: { native: "37187" } },
  }])]);
  assert.match(payout.result.at(-1).note, /未确认锁定期限字段。未确认锁定利率字段/);
});

test("Kraken requires exactly Query Funds and stops before Earn on missing, unknown, or expanded grants", async () => {
  for (const permissions of [undefined, [], "query-funds", ["unknown"], ["query-funds", "query-funds"],
    ["query-funds", "deposit-funds"], ["query-funds", "withdraw-funds"], ["query-funds", "earn-funds"],
    ["query-funds", "modify-orders"], ["query-funds", "user-ref"]]) {
    const { requests, result, stopReason } = await check([{ error: [], result: { ...keyInfo.result, permissions } }]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://api.kraken.com/0/private/GetApiKeyInfo");
    assert.equal(stopReason, "request_failed");
    assert.deepEqual(result.map(({ status }) => status), ["error", "not_checked", "not_checked"]);
    assert.match(result[0].note, /仅勾选 Query Funds/);
  }
  const denied = await check([keyInfo, { error: ["EAPI:Invalid signature user-ref"] }]);
  assert.equal(denied.requests.length, 2);
  assert.deepEqual(denied.result.map(({ status }) => status), ["checked", "error", "not_checked"]);
});
