import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import { jwtVerify } from "jose";
import { moduleLoader } from "./helpers/load-ts.mjs";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = (type) => privateKey.export({ format: "pem", type });
const apiKey = "organizations/test-org/apiKeys/dummy-key";
const portfolio = randomUUID();
const access = { can_view: true, can_trade: false, can_transfer: false, portfolio_uuid: portfolio };
const list = { portfolios: [{ uuid: portfolio, name: "PRIVATE" }] };
const accounts = { has_next: false, accounts: [] };
const breakdown = (...rows) => ({ breakdown: { portfolio: { uuid: portfolio }, spot_positions: rows } });

async function scan(pages, apiSecret = pem("sec1"), keyName = apiKey) {
  const requests = [];
  const load = moduleLoader({}, {
    fetch: async (url, init) => {
      const index = requests.length;
      requests.push({ url: new URL(url), ...init });
      const page = pages[index];
      if (page instanceof Error) throw page;
      return page instanceof Response ? page : Response.json(page);
    },
  });
  const { probeCoinbase } = load("@/lib/integrations/coinbase-probe");
  const { withCapabilityProbeRequestGuard } = load("@/lib/exchange-fetch");
  const guard = await withCapabilityProbeRequestGuard(() => probeCoinbase({ apiKey: keyName, apiSecret }), { stopOnError: true });
  const result = JSON.stringify(guard.result);
  for (const secret of [apiKey, apiSecret.trim(), portfolio, "PRIVATE", "83213.97", "Bearer ", "ACCOUNT_TYPE_"]) {
    assert.equal(result.includes(secret), false, "diagnostics contain an unredacted private field");
  }
  assert.equal(guard.result.some((entry) => entry.rows), false);
  return { requests, checks: guard.result, guard };
}

test("Coinbase signs a fresh, path-bound ES256 token for each View GET, including pagination", async () => {
  const { requests, checks, guard } = await scan([
    access,
    { accounts: [], has_next: true, cursor: "PRIVATE&query=x" },
    { has_next: false, accounts: [{ currency: "USDC", available_balance: { value: "83213.97", currency: "USDC" } }] },
    list,
    breakdown({ asset: "USDC", total_balance_crypto: 83213.97, account_type: "ACCOUNT_TYPE_RETAIL_DEFI_LEND" }),
  ], pem("sec1").replaceAll("\n", ""));
  assert.equal(guard.stopReason, null);
  assert.deepEqual(checks.map((s) => s.status), ["checked", "checked", "checked", "checked"]);
  assert.match(checks[3].note, /未确认个人奖励利率.*发现 DeFi 分类/);
  assert.deepEqual(requests.map(({ url }) => url.pathname), [
    "/api/v3/brokerage/key_permissions", "/api/v3/brokerage/accounts", "/api/v3/brokerage/accounts",
    "/api/v3/brokerage/portfolios", "/api/v3/brokerage/portfolios/" + portfolio,
  ]);
  assert.equal(requests[2].url.searchParams.get("cursor"), "PRIVATE&query=x");
  assert.equal(requests[2].url.searchParams.has("query"), false);
  const nonces = new Set();
  for (const { url, headers, method, redirect, signal } of requests) {
    assert.equal(url.origin, "https://api.coinbase.com");
    assert.equal(method, "GET");
    assert.equal(redirect, "manual");
    assert.ok(signal);
    const { payload, protectedHeader } = await jwtVerify(headers.Authorization.slice("Bearer ".length), publicKey,
      { algorithms: ["ES256"], issuer: "cdp", subject: apiKey });
    assert.equal(payload.uri, "GET api.coinbase.com" + url.pathname);
    assert.equal(payload.exp - payload.nbf, 120);
    assert.equal(protectedHeader.kid, apiKey);
    assert.match(protectedHeader.nonce, /^[a-f0-9]{32}$/);
    nonces.add(protectedHeader.nonce);
  }
  assert.equal(nonces.size, requests.length);
});

test("Coinbase supports escaped PKCS#8 and makes no assertions about rewards or holdings from empty data", async () => {
  const { checks } = await scan([access, accounts, list, breakdown()], pem("pkcs8").replaceAll("\n", "\\n"));
  assert.equal(checks[3].status, "checked");
  assert.match(checks[3].note, /未确认奖励资格.*未确认个人奖励利率.*未确认独立/);
});

test("Coinbase rejects a malformed key locally and refuses write-enabled or incomplete permissions", async () => {
  const swapped = await scan([], pem("pkcs8"), pem("pkcs8").replaceAll("\n", ""));
  assert.equal(swapped.requests.length, 0);
  const invalid = await scan([], "bad-PRIVATE");
  assert.equal(invalid.requests.length, 0);
  assert.equal(invalid.checks[0].status, "error");
  for (const change of [{ can_trade: true }, { can_transfer: true }, { can_view: false }, { can_trade: undefined }]) {
    const { checks, requests, guard } = await scan([{ ...access, ...change }]);
    assert.equal(guard.stopReason, "request_failed");
    assert.deepEqual(checks.map((s) => s.status), ["error", "not_checked", "not_checked", "not_checked"]);
    assert.equal(requests.length, 1);
  }
});

test("Coinbase stops at HTTP errors, invalid JSON, API errors and timeouts without echoing the response", async () => {
  for (const page of [Response.redirect("https://example.org/PRIVATE", 302),
    new Response("PRIVATE", { status: 403 }), new Response("PRIVATE"),
    { error: "PRIVATE" }, new Error("PRIVATE")]) {
    const { checks, requests, guard } = await scan([access, page]);
    assert.equal(requests.length, 2);
    assert.equal(guard.stopReason, "request_failed");
    assert.equal(checks[1].status, "error");
  }
  const { guard } = await scan([new Response("PRIVATE", { status: 429, headers: { "Retry-After": "72" } })]);
  assert.equal(guard.stopReason, "rate_limited");
  assert.equal(guard.retryAfterSeconds, 72);
});

test("Coinbase marks broken pagination, missing balances, and unverified portfolio scopes partial", async () => {
  const repeat = { ...accounts, has_next: true, cursor: "PRIVATE" };
  for (const pages of [[repeat, repeat], [{ ...accounts, has_next: true }], [{ accounts: [] }],
    [{ ...accounts, accounts: [{ currency: "USDC" }] }]]) {
    const { checks } = await scan([access, ...pages, list, breakdown()]);
    assert.equal(checks[1].status, "partial");
  }
  for (const id of ["../PRIVATE", randomUUID(), null]) {
    const { checks, requests } = await scan([{ ...access, portfolio_uuid: id }, accounts, list]);
    assert.equal(requests.length, 3);
    assert.equal(checks[2].status, "partial");
    assert.equal(checks[3].status, "not_checked");
  }
  const { checks } = await scan([access, accounts, list, breakdown({ asset: "USDC" })]);
  assert.equal(checks[3].status, "partial");
});

test("Coinbase restricts reward hints to USDC field presence, independent of values or positive balance", async () => {
  const run = async (amount, enabled) => scan([access, accounts, list, breakdown({
    asset: "USDC", account_type: "ACCOUNT_TYPE_WALLET", total_balance_crypto: amount,
    rewards_enabled: enabled, rewards_apy: amount,
  })]);
  const empty = await run(0, false);
  const funded = await run(83213.97, true);
  assert.deepEqual(empty.checks, funded.checks);
  assert.match(funded.checks[3].note, /发现奖励资格.*发现奖励利率.*未确认独立/);
});
