import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

const krakenPermissions = { error: [], result: { permissions: ["query-funds"], iban: "not-for-report" } };
const kraken = { accountId: "kraken", apiKey: "demo-key", apiSecret: btoa("demo-secret") };
const coinbase = {
  accountId: "coinbase", apiKey: "organizations/test/apiKeys/mock",
  apiSecret: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "sec1", format: "pem" }),
};

function fixture(pages = [], mode = "development", origin = "http://localhost:3005") {
  const db = sqliteDb();
  const requests = [];
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
    "cloudflare:workers": { env: { CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") } },
    "@/lib/db": { getDatabase: async () => db, getUserIdentity: async () => ({ userId: "owner" }) },
  }, {
    process: { env: { NODE_ENV: mode } },
    fetch: async (url) => {
      requests.push(new URL(url).hostname);
      return Response.json(pages.shift());
    },
  });
  const credentials = load("@/app/private/api/credentials/route");
  const api = load("@/app/private/api/diagnostics/platform-capabilities/route");
  const request = (path, method, data) => new Request(origin + "/private/api/" + path, {
    method, headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  return {
    db, requests, storage: load("@/lib/credentials"),
    list: () => credentials.GET(request("credentials?scope=earn", "GET")),
    put: (data) => credentials.PUT(request("credentials", "PUT", data)),
    remove: (id) => credentials.DELETE(request("credentials?accountId=" + id, "DELETE")),
    probe: (query = "scope=earn") => api.POST(request("diagnostics/platform-capabilities?" + query, "POST")),
  };
}

test("Earn credentials and checks are local-only, invalid scopes never expand", async () => {
  for (const f of [fixture([], "production"), fixture([], "development", "https://example.com")]) {
    for (const call of [f.list, () => f.put(coinbase), () => f.remove("coinbase"), f.probe, () => f.probe("scope=earn&accountId=kraken")]) {
      assert.equal((await call()).status, 400);
    }
    assert.equal(f.requests.length, 0);
  }
  const f = fixture();
  for (const query of [
    "scope=earn&asset=USDC", "scope=earn&scope=earn", "scope=earn&accountId=bitget-global",
    "scope=earn&accountId=kraken&accountId=coinbase", "scope=earn",
  ]) {
    assert.equal((await f.probe(query)).status, 400);
  }
  assert.equal(f.requests.length, 0);
});

test("a Kraken-only check exports diagnostic reasons and never loads Coinbase credentials", async () => {
  const f = fixture([
    krakenPermissions,
    { error: [], result: { items: [{ id: "fixed", asset: "USDC", lock_type: { type: "timed", maturity_date: "2027-02-01" } }] } },
    { error: [], result: { items: [{ strategy_id: "private-row", native_asset: "USDC", amount_allocated: { total: { native: "0" } } }] } },
  ]);
  assert.equal((await f.put(kraken)).status, 200);
  f.db.sqlite.exec("INSERT INTO exchange_credentials VALUES ('owner','coinbase','invalid','invalid','')");
  const response = await f.probe("scope=earn&accountId=kraken");
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.deepEqual(f.requests, Array(3).fill("api.kraken.com"));
  assert.equal(report.checkedScopeCount, 1);
  assert.ok(report.checks.every(({ accountId }) => accountId === "kraken"));
  assert.deepEqual(report.checks.find((row) => row.asset === "USDC").result.fieldEvidence, ["lock_type.maturity_date (string)"]);
  assert.deepEqual(report.checks.at(-1).result.issues, ["unmatched_zero_allocation"]);
  assert.ok(!JSON.stringify(report).includes("private-row"));
  assert.ok(!JSON.stringify(report).includes("2027-02-01"));
});
test("Coinbase diagnostic keys are encrypted, scoped and excluded from routine sync", async () => {
  const f = fixture();
  assert.equal((await f.put(coinbase)).status, 200);
  const rows = f.db.sqlite.prepare("SELECT * FROM exchange_credentials").all();
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(coinbase.apiSecret));
  const sources = await (await f.list()).json();
  assert.deepEqual(sources.sources.map((s) => [s.id, s.configured]), [["kraken", false], ["coinbase", true]]);
  assert.ok(!JSON.stringify(sources).includes(coinbase.apiKey));
  assert.deepEqual(await f.storage.loadCredentials(f.db, "owner"), {});
  f.db.sqlite.exec("UPDATE exchange_credentials SET ciphertext = 'invalid'");
  assert.deepEqual(await f.storage.loadCredentialsSettled(f.db, "owner"), { credentials: {}, unreadable: [] });
  assert.equal((await f.probe()).status, 409);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.remove("coinbase")).status, 200);
  for (const table of ["exchange_credentials", "refresh_control", "product_catalog"]) {
    assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM " + table).get().n, 0);
  }
});

test("combined probe calls only both selected platforms and returns a sanitized report without writes", async () => {
  const uuid = randomUUID();
  const f = fixture([
    krakenPermissions,
    { error: [], result: { items: [{ id: "strategy", asset: "USDC", lock_type: { type: "instant" } }] } },
    { error: [], result: { items: [{ strategy_id: "strategy", native_asset: "USDC", amount_allocated: { total: { native: "874352.123" } } }] } },
    { can_view: true, can_trade: false, can_transfer: false, portfolio_uuid: uuid },
    { accounts: [], has_next: false }, { portfolios: [{ uuid }] },
    { breakdown: { portfolio: { uuid }, spot_positions: [] } },
  ]);
  f.db.sqlite.exec("INSERT INTO exchange_credentials VALUES ('owner','bitget-global','broken','broken','')");
  for (const key of [kraken, coinbase]) assert.equal((await f.put(key)).status, 200);
  const changes = () => f.db.sqlite.prepare("SELECT total_changes() AS n").get().n;
  const before = changes();
  const response = await f.probe();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const report = await response.json();
  assert.equal(changes(), before);
  assert.deepEqual(f.requests, [...Array(3).fill("api.kraken.com"), ...Array(4).fill("api.coinbase.com")]);
  assert.equal(report.includesHoldingAmounts, false);
  assert.equal(report.dataChangesCommitted, false);
  assert.equal(report.checkedItemCount, 10);
  assert.equal(report.requestSafety.requestsStarted, 7);
  assert.equal(report.checks.every((c) => c.dailySyncStatus === "仅探测"), true);
  for (const marker of [uuid, "874352.123", "not-for-report", kraken.apiKey, kraken.apiSecret, coinbase.apiKey, "PRIVATE KEY"]) {
    assert.equal(JSON.stringify(report).includes(marker), false);
  }
});

test("an unconfigured platform makes no requests, Kraken throttling uses the common cooldown", async () => {
  const f = fixture([{ error: ["EAPI:Rate limit exceeded"] }]);
  await f.put(kraken);
  await f.put(coinbase);
  const report = await (await f.probe()).json();
  assert.equal(report.requestSafety.stopReason, "rate_limited");
  assert.equal((await f.probe()).status, 429);
  assert.deepEqual(f.requests, ["api.kraken.com"]);
  const single = fixture([krakenPermissions, { error: [], result: { items: [] } }, { error: [], result: { items: [] } }]);
  await single.put(kraken);
  const partial = await (await single.probe()).json();
  assert.equal(partial.checks.at(-1).result.status, "not_configured");
  assert.equal(partial.checks.at(-1).result.checkedAt, null);
  assert.deepEqual(single.requests, Array(3).fill("api.kraken.com"));
});

test("Kraken routine detection uses the shared guard and exports calendar terms without positions", async () => {
  const f = fixture([
    krakenPermissions,
    { error: [], result: { items: [{
      id: "timed-usdc", asset: "USDC", lock_type: { type: "timed", duration_months: 36 },
      apr_estimate: { low: "6.2", high: "6.2" }, can_allocate: true,
    }] } },
    { error: [], result: { items: [{
      strategy_id: "timed-usdc", native_asset: "USDC", amount_allocated: { total: { native: "874352.123" } },
    }] } },
  ]);
  try {
    assert.equal((await f.put(kraken)).status, 200);
    const response = await f.probe("accountId=kraken");
    const report = await response.json();
    assert.equal(response.status, 200, JSON.stringify(report));
    assert.equal(report.checkedItemCount, 16);
    assert.equal(report.requestSafety.requestsStarted, 3);
    assert.deepEqual(f.requests, Array(3).fill("api.kraken.com"));
    const fixed = report.checks.filter((row) => row.asset === "USDC" && row.productType === "fixed");
    assert.equal(fixed[0].api.method, "POST");
    assert.equal(fixed[0].result.rows[0].durationMonths, 36);
    assert.equal(fixed[0].result.rows[0].apy, 6.2);
    assert.equal(fixed[0].result.rows[0].subscriptionMaximumStatus, "unlimited");
    assert.equal(fixed[1].result.status, "checked");
    assert.deepEqual(fixed[1].result.rows, []);
    assert.ok(!JSON.stringify(report).includes("874352.123"));
    assert.ok(!JSON.stringify(report).includes(kraken.apiSecret));
  } finally { f.db.sqlite.close(); }
});

test("Kraken business throttling in routine detection uses the common cooldown", async () => {
  const f = fixture([{ error: ["EAPI:Rate limit exceeded"] }]);
  try {
    await f.put(kraken);
    const report = await (await f.probe("accountId=kraken")).json();
    assert.equal(report.requestSafety.stopReason, "rate_limited");
    assert.equal(report.requestSafety.rateLimitedPlatform, "Kraken");
    assert.equal(report.requestSafety.retryAfterSeconds, 60);
    assert.equal((await f.probe("accountId=kraken")).status, 429);
    assert.deepEqual(f.requests, ["api.kraken.com"]);
  } finally { f.db.sqlite.close(); }
});
