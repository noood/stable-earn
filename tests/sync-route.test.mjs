import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

const isHistoryRead = (sql) => /FROM product_change_events\s+WHERE|LEFT JOIN product_history_summaries/.test(sql);
const isMaturityLookup = (sql) => sql.includes("FROM json_each(?) AS candidate");

function fixture({ scheduledEnabled = true, includeOkxProduct = false, split = false } = {}) {
  const logs = [];
  const queries = [];
  let time = Date.parse("2026-09-05T00:56:15.064Z");
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  let mode = "success";
  let pause = null;
  let onQueueSend;
  const catalogCalls = [];
  const upstreamCalls = [];
  const jobs = [];
  const queue = {
    send: async (body, options) => {
      if (mode === "dispatch-error") throw Error("queue unavailable");
      jobs.push({ body, options });
      onQueueSend?.();
    },
    sendBatch: async (batch) => { jobs.push(...batch.map(({ body }) => ({ body }))); },
  };
  const credentials = { "binance-global": {}, "bitget-global": { passphrase: "test" }, "okx-global": { apiKey: "key", apiSecret: "secret", passphrase: "pass" } };
  const storage = sqliteDb();
  const record = () => storage.sqlite.prepare("SELECT * FROM sync_snapshots WHERE owner_id = 'test-user' AND cache_key = 'private-products'").get() ?? null;
  let lastBatch = Promise.resolve();
  const db = {
    ...storage,
    batch(statements) {
      // D1 serializes batches even when queue deliveries run concurrently.
      const result = lastBatch.then(() => storage.batch(statements));
      lastBatch = result.catch(() => {});
      return result;
    },
    prepare(sql) {
      queries.push(sql);
      return { bind(...args) {
        const statement = storage.prepare(sql).bind(...args);
        return {
          ...statement,
          async first() {
            if (mode === "readback-error" && sql.includes("FROM sync_snapshots") && record()?.payload) throw Error("readback failed");
            return statement.first();
          },
          async all() {
            if (mode === "staged-read-error" && sql.includes("SELECT payload FROM sync_snapshots WHERE")) throw Error("staged snapshot read failed");
            return statement.all();
          },
        };
      } };
    },
  };
  const products = ["bg-usdc", "bn-g-usdt"].map((id) => ({
    id, accountId: id === "bg-usdc" ? "bitget-global" : "binance-global",
    asset: id === "bg-usdc" ? "USDC" : "USDT", productType: "flexible",
    holdingDataMode: "api", productDataMode: "api", source: { kind: "live" },
  })).concat(includeOkxProduct ? [{
    id: "okx-usdt", accountId: "okx-global", asset: "USDT", productType: "flexible",
    holdingDataMode: "api", productDataMode: "manual", source: { kind: "manual" },
  }] : []);
  const rate = (productId, overrides = {}) => {
    const isBinance = productId === "bn-g-usdt";
    const accountId = isBinance ? "binance-global" : "bitget-global";
    const asset = isBinance ? "USDT" : "USDC";
    const identityKey = `${accountId}:${asset}:flexible:${productId}`;
    return {
      productId,
      identityKey,
      canonicalProductId: identityKey,
      productDataMode: "api",
      apr: 6,
      rateShape: "single_rate",
      tiers: [{ min: 0, max: 300, apr: 6 }],
      rateCoverage: "complete",
      fetchedAt: new Clock().toISOString(),
      sourceLabel: "API",
      catalog: { accountId, exchange: isBinance ? "binance" : "bitget", region: "global", asset, holdingDataMode: "api", apiAccess: "authenticated" },
      ...overrides,
    };
  };
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/db": {
      getDatabase: async () => db,
      getUserIdentity: async () => ({ userId: "test-user" }),
      isScheduledSyncEnabled: () => scheduledEnabled,
      getSyncQueue: () => split ? queue : undefined,
    },
    "@/lib/credentials": { loadCredentials: async () => credentials, loadCredentialsSettled: async () => ({ credentials, unreadable: [] }) },
    "@/lib/local-preview": { isLocalPreviewRequest: () => false },
    "@/lib/live-rates": { fetchPublicRateSnapshot: async () => {
      upstreamCalls.push("bybit-public");
      return { rates: [], failures: [] };
    }, summarizePublicFailures: (failures) => failures },
    "@/lib/integrations/binance": { fetchBinanceFlexibleSnapshot: async () => {
      upstreamCalls.push("binance-flexible");
      if (pause) await pause;
      if (mode === "error") throw Error("timeout");
      return {
        rates: mode === "rate-missing" ? [] : [rate("bn-g-usdt", mode === "apr-missing" ? {
          apr: 0, rateShape: "no_rate", rateCoverage: "unavailable", tiers: [],
        } : {})],
        holdings: { "bn-g-usdt": 0 },
        productApiStatus: "complete", positionApiStatus: "complete",
        productListsComplete: true, positionListsComplete: true,
      };
    }, fetchBinanceLockedSnapshot: async () => {
      upstreamCalls.push("binance-locked");
      if (pause) await pause;
      if (mode === "error") throw Error("timeout");
      return { rates: [], holdings: {}, productApiStatus: "complete", positionApiStatus: "complete", productListComplete: true, positionListComplete: true };
    } },
    "@/lib/integrations/bitget": { fetchBitgetDailySnapshots: async () => {
      upstreamCalls.push("bitget");
      if (mode === "error") return [
        { status: "rejected", reason: Error("timeout") }, { status: "rejected", reason: Error("timeout") },
      ];
      const flexible = {
        rates: [rate("bg-usdc")],
        holdings: ["partial", "sparse"].includes(mode) ? {} : { "bg-usdc": 299.64 },
        sync: {
          products: true,
          holdings: mode !== "partial",
          productStatus: "complete",
          holdingStatus: mode === "partial" ? "partial" : "complete",
        },
      };
      const fixed = { rates: [], holdings: {}, sync: { products: true, holdings: true } };
      return [{ status: "fulfilled", value: flexible }, { status: "fulfilled", value: fixed }];
    } },
    "@/lib/integrations/bybit": {},
    "@/lib/integrations/okx": { fetchOkxSavingsHoldings: async () => {
      upstreamCalls.push("okx");
      if (mode === "error") throw Error("timeout");
      return {
        holdings: mode === "okx-positive" ? { "okx-usdt": 25 } : {},
        observedAssets: mode === "okx-positive" ? ["USDT"] : [],
        invalidAssets: [],
        snapshotComplete: mode !== "okx-incomplete",
      };
    } },
    "@/lib/product-catalog": {
      loadCatalogProducts: async () => [],
      prepareProductCatalogSync: async (...args) => {
        catalogCalls.push(args);
        const rates = args[2];
        return { products, rates, productIds: {}, authoritativeZeroProductIds: [], archivedProductIds: [], statements: [] };
      },
      resolveCatalogProductIds: async () => ({}),
      resolveCatalogProductAccounts: async () => ({}),
    },
  }, { Date: Clock, console: { info: (record) => logs.push(record), warn: (record) => logs.push(record) } });
  const route = load("@/app/private/api/products/route");
  return {
    route, db, load, logs, catalogCalls, upstreamCalls, queries, jobs, queue,
    now: () => new Clock().toISOString(),
    step(nextMode) { time += 60000; mode = nextMode; },
    setTime(value) { time = Date.parse(value); },
    pause() { let resume; pause = new Promise((resolve) => { resume = resolve; }); return () => { pause = null; resume(); }; },
    waitForQueue() { return jobs.length ? Promise.resolve() : new Promise((resolve) => { onQueueSend = resolve; }); },
    refresh: (options) => load("@/lib/private-sync/service").refreshPrivateProductsCache(db, "test-user", options),
    async deliver(body = jobs.shift().body, { attempts = 1, retryDelay = null } = {}) {
      const message = { body, attempts, id: `${body.token ?? body.userId}:${body.group ?? body.scheduledAt}`,
        timestamp: new Clock(), acked: false, delay: null,
        ack() { this.acked = true; }, retry({ delaySeconds }) { this.delay = delaySeconds; } };
      if (body.type === "split-refresh") await load("@/lib/private-sync/queued-refresh").consumeSplitRefresh(message, queue);
      else await load("@/lib/scheduled-sync").consumeScheduledRefresh({ messages: [message] }, queue);
      assert.equal(message.delay, retryDelay);
      assert.equal(message.acked, retryDelay === null);
    },
    async read(query = "") {
      const requestUrl = `http://test/private/api/products${query}`;
      const params = new URL(requestUrl).searchParams;
      const mutating = params.has("refresh") || params.has("visit");
      const method = mutating ? "POST" : "GET";
      const request = new Request(requestUrl, {
        method,
        ...(mutating ? { headers: { origin: new URL(requestUrl).origin } } : {}),
      });
      return (await route[method](request)).json();
    },
    record,
  };
}

function browserPart(fixture, runId, group, query = "?refresh=1") {
  return fixture.route.POST(new Request(`http://test/private/api/products${query}`, {
    method: "POST",
    headers: { origin: "http://test", "x-stable-earn-refresh-id": runId, "x-stable-earn-refresh-group": group },
  }));
}

test("browser HTTP groups share a lease, run in parallel and publish a single result", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const initial = await f.refresh();
  f.upstreamCalls.length = 0;
  f.step("partial");
  const runId = crypto.randomUUID();
  const resume = f.pause();
  const http = browserPart(f, runId, "http");
  try {
    assert.equal((await browserPart(f, runId, "background")).status, 204);
    assert.equal((await browserPart(f, runId, "background")).status, 204);
    const unrelated = await browserPart(f, crypto.randomUUID(), "background");
    assert.equal((await unrelated.json()).cache.state, "syncing");
    const status = await f.read();
    assert.equal(status.cache.state, "syncing");
    assert.equal(status.cache.updatedAt, initial.updatedAt);
    assert.equal(f.upstreamCalls.filter((platform) => platform === "okx").length, 1);
    assert.equal(f.catalogCalls.length, 1);
    assert.equal(f.jobs.length, 0);
  } finally { resume(); }
  const completed = await http;
  assert.equal(completed.headers.get("x-stable-earn-refresh-result"), "1");
  const result = await completed.json();
  assert.equal(result.cache.state, "updated");
  assert.equal(result.refreshQueued, undefined);
  assert.equal(result.partial, true);
  assert.equal(result.holdingUpdates["bg-usdc"], 299.64);
  assert.equal(f.catalogCalls.length, 2);
  const stages = f.logs.filter((entry) => entry.runId === runId && entry.event === "sync_group_saved");
  assert.deepEqual(stages.map(({ group, transport, queueWaitMs }) => [group, transport, queueWaitMs]), [
    ["background", "http", undefined], ["http", "http", undefined],
  ]);
  assert.equal((await (await browserPart(f, runId, "http")).json()).cache.state, "fresh");
  assert.equal(f.catalogCalls.length, 2);
  f.db.sqlite.close();
});

test("a daily browser pair uses the Shanghai day on which it acquired its lease", async () => {
  const f = fixture({ scheduledEnabled: true, split: true });
  const daily = "?visit=1&diagnostics=1";
  const runId = crypto.randomUUID();
  f.setTime("2026-09-04T15:59:59.900Z");
  assert.equal((await browserPart(f, runId, "http", daily)).status, 204);
  assert.equal((await f.read()).dailyRefresh.completed, false);
  f.setTime("2026-09-04T16:00:00.100Z");
  const completed = await browserPart(f, runId, "background", daily);
  assert.equal(completed.headers.get("x-stable-earn-refresh-result"), "1");
  assert.equal((await completed.json()).dailyRefreshDiagnostic.state, "completed");
  assert.equal(f.db.sqlite.prepare("SELECT daily_day FROM refresh_control").get().daily_day, "2026-09-04");
  assert.equal((await f.read()).dailyRefresh.completed, false);
  assert.equal(f.jobs.length, 0);
  f.db.sqlite.close();
});

test("both requests in a daily browser pair preserve the scheduled retry window", async () => {
  const f = fixture({ scheduledEnabled: true, split: true });
  f.setTime("2026-09-04T22:59:00Z");
  await f.refresh();
  f.setTime("2026-09-04T23:00:00Z");
  const runId = crypto.randomUUID();
  for (const part of ["http", "background"]) {
    const waiting = await (await browserPart(f, runId, part, "?visit=1&diagnostics=1")).json();
    assert.equal(waiting.dailyRefreshPending, true);
    assert.equal(waiting.cache.state, "syncing");
    assert.deepEqual(waiting.dailyRefreshDiagnostic, { state: "waiting", reason: "scheduled_retry_window" });
  }
  assert.equal(f.catalogCalls.length, 1);
  assert.equal(f.jobs.length, 0);
  f.db.sqlite.close();
});

test("a failed browser round can be cancelled without consuming the day or blocking an immediate retry", async () => {
  const f = fixture({ scheduledEnabled: false });
  const runId = crypto.randomUUID();
  const daily = "?visit=1";
  assert.equal((await browserPart(f, runId, "http", daily)).status, 204);
  assert.equal((await browserPart(f, runId, "cancel", daily)).status, 204);
  assert.equal((await f.read()).dailyRefresh.completed, false);
  assert.equal((await (await browserPart(f, runId, "background", daily)).json()).cache.state, "fresh");
  assert.equal(f.catalogCalls.length, 0);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) AS total FROM sync_snapshots WHERE cache_key LIKE 'private-products-stage:%'").get().total, 0);
  const retry = crypto.randomUUID();
  const responses = await Promise.all([browserPart(f, retry, "http", daily), browserPart(f, retry, "background", daily)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 204]);
  assert.equal((await f.read()).dailyRefresh.completed, true);
  assert.equal(f.catalogCalls.length, 1);
  f.db.sqlite.close();
});

test("an older browser refresh queues the background group while the HTTP group is reading", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const initial = await f.refresh();
  f.step("partial");
  const resume = f.pause();
  const request = f.read("?visit=1&diagnostics=1");
  let background;
  try {
    await Promise.race([f.waitForQueue(), request.then(() => { throw Error("refresh returned before queuing background reads"); })]);
    assert.deepEqual(f.jobs.map(({ body }) => body.group), ["background"]);
    background = f.jobs.shift().body;
    await Promise.all([f.deliver(background), f.deliver(background)]);
    const status = await f.read();
    assert.equal(status.cache.state, "syncing");
    assert.equal(status.cache.updatedAt, initial.updatedAt);
    assert.equal(status.dailyRefresh.completed, false);
    assert.equal(f.catalogCalls.length, 1);
    assert.deepEqual(status.failures, []);
    assert.equal(f.jobs.length, 0);
    const staged = f.logs.filter((entry) => entry.event === "sync_group_saved");
    assert.deepEqual(staged.map((entry) => entry.group), ["background"]);
    assert.equal(staged[0].queueWaitMs, 0);
  } finally { resume(); }
  const completed = await request;
  assert.equal(completed.dailyRefreshDiagnostic.result, "partial");
  assert.equal(completed.refreshQueued, undefined);
  assert.equal(completed.cache.state, "fresh");
  const result = await f.read();
  assert.equal(result.cache.state, "fresh");
  assert.notEqual(result.cache.updatedAt, initial.updatedAt);
  assert.equal(result.partial, true);
  assert.equal(result.dailyRefresh.completed, true);
  assert.match(result.failures.join(" "), /Bitget.*持仓/);
  assert.equal(result.holdingUpdates["bg-usdc"], 299.64);
  assert.equal(f.catalogCalls.length, 2);
  await f.deliver(background);
  assert.equal(f.catalogCalls.length, 2);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) AS total FROM sync_snapshots WHERE cache_key LIKE 'private-products-stage:%'").get().total, 0);
  f.db.sqlite.close();
});

test("the final delivery can retry after claiming the merge without contacting upstream again", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const accepted = await f.read("?refresh=1");
  assert.equal(accepted.refreshQueued, true);
  assert.deepEqual(f.upstreamCalls.slice().sort(), ["binance-flexible", "binance-locked", "bitget", "bybit-public"]);
  assert.deepEqual(f.logs.filter((entry) => entry.event === "sync_group_saved").map((entry) => entry.group), ["http"]);
  const background = f.jobs.shift().body;
  f.step("staged-read-error");
  await f.deliver(background, { retryDelay: 5 });
  assert.equal(f.upstreamCalls.at(-1), "okx");
  assert.equal(f.catalogCalls.length, 0);
  assert.equal((await f.read()).cache.state, "syncing");

  f.step("error");
  await f.deliver(background); // A duplicate of the original delivery cannot take the claim.
  assert.equal(f.catalogCalls.length, 0);
  await f.deliver(background, { attempts: 2 });
  assert.equal(f.upstreamCalls.filter((platform) => platform === "okx").length, 1);
  const result = await f.read();
  assert.equal(result.cache.state, "fresh");
  assert.equal(result.partial, false);
  assert.equal(result.holdingUpdates["bg-usdc"], 299.64);
  assert.equal(f.catalogCalls.length, 1);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) AS total FROM sync_snapshots WHERE cache_key LIKE 'private-products-stage:%'").get().total, 0);
  f.db.sqlite.close();
});

test("failed queue dispatch leaves no staged HTTP result and releases the refresh for retry", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const initial = await f.refresh();
  f.step("dispatch-error");
  const failed = await f.read("?refresh=1");
  assert.equal(failed.refreshQueued, undefined);
  assert.equal(failed.cache.state, "error");
  assert.equal(failed.cache.updatedAt, initial.updatedAt);
  assert.equal(f.catalogCalls.length, 1);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) AS total FROM sync_snapshots WHERE cache_key LIKE 'private-products-stage:%'").get().total, 0);
  f.step("success");
  assert.equal((await f.read("?refresh=1")).refreshQueued, true);
  await f.deliver();
  assert.equal((await f.read()).cache.state, "fresh");
  f.db.sqlite.close();
});

test("an in-flight serial job still hands off each stage after a deployment", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const token = await f.load("@/lib/refresh-control").acquireRefresh(f.db, "test-user");
  await f.load("@/lib/private-sync/queued-refresh").enqueueSplitRefresh(f.db, f.queue, { userId: "test-user", token, trigger: "manual", attempt: 1 });
  const [{ body: serialJob }] = f.jobs.splice(0);
  delete serialJob.parallel;
  await f.deliver(serialJob);
  assert.deepEqual(f.jobs.map(({ body }) => body.group), ["exchanges"]);
  await f.deliver();
  assert.deepEqual(f.jobs.map(({ body }) => body.group), ["wallets"]);
  await f.deliver();
  assert.equal((await f.read()).cache.state, "fresh");
  assert.equal(f.catalogCalls.length, 1);
  f.db.sqlite.close();
});

test("an opening without saved data stays in loading state until the queued result commits", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const accepted = await f.read("?visit=1");
  assert.equal(accepted.refreshQueued, true);
  assert.equal(accepted.cache.state, "syncing");
  assert.equal(accepted.cache.updatedAt, null);
  assert.deepEqual(accepted.products, []);
  assert.equal((await f.read()).dailyRefresh.completed, false);
  await f.deliver();
  const result = await f.read();
  assert.equal(result.cache.state, "fresh");
  assert.equal(result.dailyRefresh.completed, true);
  assert.ok(result.products.length);
  f.db.sqlite.close();
});

test("a credential change invalidates the queued stages before any further reads or publication", async () => {
  const f = fixture({ scheduledEnabled: false, split: true });
  const initial = await f.refresh();
  f.step("partial");
  await f.read("?refresh=1");
  const { supersedeRefreshForCredentialChange } = f.load("@/lib/refresh-control");
  const replacement = await supersedeRefreshForCredentialChange(f.db, "test-user");
  await Promise.all(f.jobs.splice(0).map(({ body }) => f.deliver(body)));
  assert.equal(f.jobs.length, 0);
  assert.equal(f.record().updated_at, initial.updatedAt);
  assert.equal(f.catalogCalls.length, 1);
  assert.equal(f.db.sqlite.prepare("SELECT lease_token FROM refresh_control").get().lease_token, replacement);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) AS total FROM sync_snapshots WHERE cache_key LIKE 'private-products-stage:%'").get().total, 0);
  f.db.sqlite.close();
});

test("scheduled split refresh keeps the old snapshot until the final partial attempt", async () => {
  const f = fixture({ split: true });
  const initial = await f.refresh();
  f.step("partial");
  const scheduledAt = Date.parse(initial.updatedAt) + 1;
  await f.deliver({ userId: "test-user", scheduledAt });
  for (const group of ["binance", "exchanges", "wallets"]) {
    assert.equal(f.jobs[0].body.group, group);
    await f.deliver();
    assert.equal(f.record().updated_at, initial.updatedAt);
  }
  assert.deepEqual(f.jobs[0], { body: { userId: "test-user", scheduledAt, attempt: 2 }, options: { delaySeconds: 180 } });
  await f.deliver();
  for (const group of ["binance", "exchanges", "wallets"]) {
    assert.equal(f.jobs[0].body.group, group);
    await f.deliver();
  }
  const result = await f.read();
  assert.equal(result.partial, true);
  assert.notEqual(result.cache.updatedAt, initial.updatedAt);
  assert.equal(f.jobs.length, 0);
  f.db.sqlite.close();
});

test("refresh triggers require same-origin POST; GET links cannot start a refresh", async () => {
  const f = fixture();
  const legacyGet = await f.route.GET(new Request("http://test/private/api/products?refresh=1"));
  assert.equal(legacyGet.status, 405);
  const crossOriginPost = await f.route.POST(new Request("http://test/private/api/products?refresh=1", {
    method: "POST",
    headers: { origin: "https://attacker.example" },
  }));
  assert.equal(crossOriginPost.status, 403);
  assert.equal(f.logs.filter((entry) => entry.event === "sync_started").length, 0);
});

test("sync logs preserve platform outcomes before total failure and correlate scheduled retries", async () => {
  const f = fixture();
  f.step("error");
  await assert.rejects(f.refresh({ trigger: "scheduled", attempt: 3, runId: "scheduled-run" }));
  const statuses = f.logs.find((r) => r.event === "sync_platforms");
  assert.equal(statuses.binanceGlobal, "error");
  assert.equal(statuses.bitget, "error");
  assert.equal(statuses.publicOutcome, "empty");
  const end = f.logs.at(-1);
  assert.equal(end.event, "sync_finished");
  assert.equal(end.outcome, "error");
  assert.equal(end.committed, false);
  assert.equal(end.attempt, 3);
  assert.ok(f.logs.every((r) => r.runId === "scheduled-run" && r.userRef === end.userRef));
  f.step("partial");
  await f.refresh({ manual: true });
  assert.equal(f.logs.at(-1).trigger, "manual");
  assert.equal(f.logs.at(-1).outcome, "partial");
  assert.equal(f.logs.at(-1).committed, true);
  const partial = f.logs.findLast((r) => r.event === "sync_platforms");
  assert.equal(partial.bitgetProducts, true);
  assert.equal(partial.bitgetHoldings, false);
});

test("first opening is one refresh per Shanghai day while manual refreshes have no interval", async () => {
  const f = fixture();
  const first = await f.read("?visit=1");
  assert.equal(first.cache.state, "updated");
  assert.equal(f.db.sqlite.prepare("SELECT daily_day FROM refresh_control WHERE user_id = 'test-user'").get().daily_day, "2026-09-05");
  assert.equal(first.dailyRefreshPending, false);
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
  assert.equal(f.logs.at(-1).trigger, "daily");
  const refreshRunId = f.logs.find((entry) => entry.event === "refresh_requested").runId;
  assert.equal(f.logs.some((entry) => entry.event === "daily_refresh_committed" && entry.runId === refreshRunId && entry.result === "success"), true);
  assert.equal(f.logs.some((entry) => entry.event === "sync_finished" && entry.runId === refreshRunId), true);
  assert.equal((await f.read("?visit=1")).cache.state, "fresh");
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
  assert.equal(f.logs.some((entry) => entry.event === "refresh_skipped" && entry.reason === "daily_refresh_already_committed"), true);
  assert.equal(f.logs.some((entry) => Object.hasOwn(entry, "ownerId")), false);
  await f.read("?refresh=1");
  assert.equal(f.logs.at(-1).trigger, "manual");
  const secondManual = await f.read("?refresh=1");
  assert.equal(secondManual.cache.state, "updated");
  f.setTime("2026-09-05T16:00:00Z"); // midnight in Shanghai, not UTC
  assert.equal((await f.read("?visit=1")).cache.state, "updated");
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 4);
});

test("daily refresh diagnostics report request handling only in diagnostic mode", async () => {
  const f = fixture();
  const executed = await f.read("?visit=1&diagnostics=1");
  assert.deepEqual(executed.dailyRefreshDiagnostic, { state: "completed", result: "success" });

  const skipped = await f.read("?visit=1&diagnostics=1");
  assert.deepEqual(skipped.dailyRefreshDiagnostic, { state: "skipped", reason: "already_attempted_today" });

  const ordinary = await f.read("?visit=1");
  assert.equal(Object.hasOwn(ordinary, "dailyRefreshDiagnostic"), false);
});

test("cache GET returns a same-snapshot daily marker without acquiring a refresh lock", async () => {
  const f = fixture({ scheduledEnabled: false });
  assert.deepEqual((await f.read()).dailyRefresh, { day: "2026-09-05", completed: false });
  await f.read("?visit=1");
  f.queries.length = 0;
  const response = await f.route.GET(new Request("http://test/private/api/products?diagnostics=1"));
  const data = await response.json();
  assert.deepEqual(data.dailyRefresh, { day: "2026-09-05", completed: true });
  assert.equal(data.cache.updatedAt, f.record().updated_at);
  assert.ok(response.headers.get("server-timing").includes("snapshot_read;dur="));
  assert.equal(f.queries.filter((sql) => sql.includes("LEFT JOIN sync_snapshots")).length, 1);
  assert.equal(f.queries.some((sql) => /INSERT INTO refresh_control|UPDATE refresh_control/.test(sql)), false);
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
  f.setTime("2026-09-05T16:00:00Z");
  assert.deepEqual((await f.read()).dailyRefresh, { day: "2026-09-06", completed: false });
});

test("cache markers distinguish saved final failures/partial results from interrupted attempts", async () => {
  for (const mode of ["error", "partial"]) {
    const f = fixture({ scheduledEnabled: false });
    f.step(mode);
    await f.read("?visit=1");
    const cache = await f.read();
    assert.equal(cache.dailyRefresh.completed, true, mode);
    if (mode === "error") assert.equal(cache.cache.state, "error");
    else assert.equal(cache.partial, true);
  }
  const f = fixture({ scheduledEnabled: false });
  f.db.batch = async () => { throw Error("interrupted commit"); };
  await f.read("?visit=1");
  assert.equal((await f.read()).dailyRefresh.completed, false);
});

test("cache reads retain busy state while still reporting the committed daily marker", async () => {
  const f = fixture({ scheduledEnabled: false });
  await f.read("?visit=1");
  const control = f.load("@/lib/refresh-control");
  const token = await control.acquireRefresh(f.db, "test-user");
  const data = await f.read();
  assert.equal(data.dailyRefresh.completed, true);
  assert.equal(data.cache.state, "syncing");
  await control.releaseRefresh(f.db, "test-user", token);
});

test("cache, maturity and history reads overlap without a second history read when no alerts are due", async () => {
  const f = fixture({ scheduledEnabled: false });
  const prepare = f.db.prepare.bind(f.db);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let snapshotStarted = false, maturityStarted = false;
  f.db.prepare = (sql) => ({ bind(...args) {
    const statement = prepare(sql).bind(...args);
    if (sql.includes("FROM (SELECT ? AS owner_id)")) return { ...statement, all: async () => {
      snapshotStarted = true;
      await gate;
      return statement.all();
    } };
    if (sql.includes("FROM holdings h")) return { ...statement, all: async () => {
      maturityStarted = true;
      await gate;
      return statement.all();
    } };
    return statement;
  } });
  const read = f.read("?history=summary");
  try {
    for (let i = 0; i < 30 && !(snapshotStarted && maturityStarted); i++) await new Promise(setImmediate);
    assert.equal(snapshotStarted, true);
    assert.equal(maturityStarted, true);
    assert.equal(f.queries.some(isHistoryRead), true);
  } finally { release(); }
  const result = await read;
  assert.ok(Array.isArray(result.historySummaries));
  assert.equal(result.changeEvents, undefined);
  assert.equal(f.queries.filter(isHistoryRead).length, 1);
  assert.equal(f.queries.some(isMaturityLookup), false);
  assert.equal(f.queries.some((sql) => sql.includes("ORDER BY observed_at DESC, event_id DESC")), false);
});

function seedDueManualPosition(db) {
  db.sqlite.prepare(`INSERT INTO user_products
    (user_id,product_id,account_id,asset,product_kind,term_days,created_at,updated_at)
    VALUES ('test-user','manual-due','binance-global','USDT','fixed',7,'2026-08-01','2026-08-01')`).run();
  db.sqlite.prepare(`INSERT INTO holdings (user_id,product_id,amount,updated_at)
    VALUES ('test-user','manual-due',100,'2026-08-01')`).run();
  db.sqlite.prepare(`INSERT INTO product_overrides (user_id,product_id,purchase_date,updated_at)
    VALUES ('test-user','manual-due','2026-08-01','2026-08-01')`).run();
}

test("a due alert is committed before history is reread, and repeat visits skip writes and preserve its read state", async () => {
  for (const query of ["?history=summary", ""]) {
    const f = fixture({ scheduledEnabled: false });
    seedDueManualPosition(f.db);
    const batch = f.db.batch.bind(f.db);
    let release, writes = 0;
    const gate = new Promise((resolve) => { release = resolve; });
    f.db.batch = async (statements) => { writes += 1; await gate; return batch(statements); };
    let settled = false;
    const read = f.read(query).finally(() => { settled = true; });
    try {
      for (let i = 0; i < 30 && !writes; i++) await new Promise(setImmediate);
      assert.equal(writes, 1);
      assert.equal(settled, false);
      assert.equal(f.queries.filter(isHistoryRead).length, query ? 1 : 0);
    } finally { release(); }
    const data = await read;
    if (query) assert.deepEqual(data.historySummaries, [{ productId: "manual-due", eventCount: 1, unreadCount: 1 }]);
    else assert.equal(data.changeEvents[0].title, "定期已到期");
    assert.equal(f.queries.filter(isHistoryRead).length, 2);

    f.db.sqlite.prepare("UPDATE product_change_events SET read_at = '2026-09-05' WHERE owner_id = 'test-user'").run();
    f.queries.length = 0;
    const repeated = await f.read(query);
    assert.equal(f.queries.some((sql) => sql.startsWith("INSERT OR IGNORE INTO product_change_events")), false);
    assert.equal(f.queries.filter(isMaturityLookup).length, 1);
    if (query) {
      assert.equal(repeated.historySummaries[0].unreadCount, 0);
      assert.equal(f.queries.filter(isHistoryRead).length, 1);
    } else assert.equal(repeated.changeEvents[0].readAt, "2026-09-05");
    assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM product_change_events").get().n, 1);
  }
});

test("a stale prefetched summary is reread when another page records the maturity before the lookup", async () => {
  const f = fixture({ scheduledEnabled: false });
  seedDueManualPosition(f.db);
  const prepare = f.db.prepare.bind(f.db);
  const batch = f.db.batch.bind(f.db);
  const gate = Promise.withResolvers();
  let lookupBlocked = false;
  let writes = 0;
  f.db.prepare = (sql) => ({ bind(...args) {
    const statement = prepare(sql).bind(...args);
    if (!isMaturityLookup(sql)) return statement;
    return { ...statement, async all() {
      if (!lookupBlocked) {
        lookupBlocked = true;
        await gate.promise;
      }
      return statement.all();
    } };
  } });
  f.db.batch = async (statements) => { writes += 1; return batch(statements); };

  const firstRead = f.read("?history=summary");
  const expected = [{ productId: "manual-due", eventCount: 1, unreadCount: 1 }];
  try {
    for (let i = 0; i < 30 && !lookupBlocked; i++) await new Promise(setImmediate);
    assert.equal(lookupBlocked, true);
    // The first page has already seen the empty snapshot and summary.
    assert.equal(f.queries.filter(isHistoryRead).length, 1);
    assert.deepEqual((await f.read("?history=summary")).historySummaries, expected);
  } finally {
    gate.resolve();
  }
  assert.deepEqual((await firstRead).historySummaries, expected);
  assert.equal(writes, 1);
  assert.equal(f.queries.filter(isHistoryRead).length, 4);
});

test("an ignored maturity insert still rereads history if another request wrote the alert after prefetch", async () => {
  const f = fixture({ scheduledEnabled: false });
  seedDueManualPosition(f.db);
  const batch = f.db.batch.bind(f.db);
  f.db.batch = async (statements) => {
    // Model a concurrent request committing after this request's empty prefetch.
    await statements[0].run();
    const results = await batch(statements);
    assert.equal(results[0].meta.changes, 0);
    return results;
  };
  const data = await f.read("?history=summary");
  assert.deepEqual(data.historySummaries, [{ productId: "manual-due", eventCount: 1, unreadCount: 1 }]);
  assert.equal(f.queries.filter(isHistoryRead).length, 2);
});

test("failed maturity writes or history reads reject instead of returning a successful stale summary", async () => {
  const f = fixture({ scheduledEnabled: false });
  seedDueManualPosition(f.db);
  f.db.batch = async () => { throw Error("maturity commit failed"); };
  await assert.rejects(f.read("?history=summary"), /maturity commit failed/);

  const g = fixture({ scheduledEnabled: false });
  const prepare = g.db.prepare.bind(g.db);
  g.db.prepare = (sql) => isHistoryRead(sql)
    ? { bind: () => ({ all: async () => { throw Error("history read failed"); } }) }
    : prepare(sql);
  await assert.rejects(g.read("?history=summary"), /history read failed/);
});

test("parallel history cannot lag behind a concurrent commit observed by the cache snapshot", async () => {
  for (const delayed of ["snapshot", "history"]) {
    const f = fixture({ scheduledEnabled: false });
    const prepare = f.db.prepare.bind(f.db);
    let release, blocked = false;
    const gate = new Promise((resolve) => { release = resolve; });
    f.db.prepare = (sql) => ({ bind(...args) {
      const statement = prepare(sql).bind(...args);
      const method = delayed === "snapshot" && sql.includes("FROM (SELECT ? AS owner_id)") ? "all"
        : delayed === "history" && isHistoryRead(sql) ? "all" : null;
      if (!method) return statement;
      return { ...statement, [method]: async () => { blocked = true; await gate; return statement[method](); } };
    } });
    const read = f.read("?history=summary");
    try {
      for (let i = 0; i < 30 && !blocked; i++) await new Promise(setImmediate);
      assert.equal(blocked, true);
      // Let the other parallel read complete before the synthetic sync commit.
      await new Promise(setImmediate);
      f.db.sqlite.prepare(`INSERT INTO product_change_events
        (owner_id,event_id,product_id,change_type,title,observed_at,source,attention)
        VALUES ('test-user','concurrent','p','rate','new alert','2026-09-05','手动刷新',1)`).run();
    } finally { release(); }
    const data = await read;
    assert.deepEqual(data.historySummaries, [{ productId: "p", eventCount: 1, unreadCount: 1 }]);
    assert.equal(f.queries.filter(isHistoryRead).length, delayed === "snapshot" ? 2 : 1);
  }
});

test("new clients opt into summary payloads without breaking an already-open legacy client", async () => {
  const f = fixture({ scheduledEnabled: false });
  f.db.sqlite.prepare(`INSERT INTO product_change_events
    (owner_id,event_id,product_id,change_type,title,observed_at,source,attention)
    VALUES ('test-user','legacy-alert','p','rate','old unread','2026-01-01T00:00:00Z','手动刷新',1)`).run();
  const legacy = await f.read();
  assert.equal(legacy.changeEvents[0].id, "legacy-alert");
  assert.equal(legacy.historySummaries, undefined);
  const modern = await f.read("?history=summary");
  assert.equal(modern.changeEvents, undefined);
  assert.deepEqual(modern.historySummaries, [{ productId: "p", eventCount: 1, unreadCount: 1 }]);
});

test("an already-completed daily visit exposes its storage stages without dispatching another sync", async () => {
  const f = fixture({ scheduledEnabled: false });
  await f.read("?visit=1");
  const response = await f.route.POST(new Request("http://test/private/api/products?visit=1&diagnostics=1", {
    method: "POST", headers: { origin: "http://test" },
  }));
  const header = response.headers.get("server-timing");
  for (const stage of ["auth", "database", "lock_acquire", "cache_read", "daily_check", "maturities", "history", "lock_release"]) {
    assert.ok(header.includes(`${stage};dur=`), stage);
  }
  assert.doesNotMatch(header, /(?:^|,)sync;dur=/);
  assert.doesNotMatch(header, /test-user|passphrase|secret/);
  assert.deepEqual((await response.json()).dailyRefreshDiagnostic, { state: "skipped", reason: "already_attempted_today" });
  assert.equal(f.logs.filter((entry) => entry.event === "sync_started").length, 1);
});

test("the product sync route restores a missing APR from the same identity before catalog processing", async () => {
  const f = fixture();
  const first = await f.read("?visit=1");
  const firstRate = first.rates.find((item) => item.productId === "bn-g-usdt");
  assert.equal(firstRate.apr, 6);
  assert.equal(firstRate.aprSource, undefined);

  f.step("apr-missing");
  const refreshed = await f.read("?refresh=1");
  const mergedRate = refreshed.rates.find((item) => item.productId === "bn-g-usdt");
  const catalogInputRate = f.catalogCalls.at(-1)[2].find((item) => item.productId === "bn-g-usdt");

  assert.equal(catalogInputRate.apr, 6);
  assert.equal(catalogInputRate.aprSource, "cache");
  assert.equal(catalogInputRate.aprFetchedAt, firstRate.fetchedAt);
  assert.equal(mergedRate.apr, 6);
  assert.equal(mergedRate.aprSource, "cache");
  assert.equal(mergedRate.aprFetchedAt, firstRate.fetchedAt);
  assert.equal(mergedRate.capacitySource, "cache");
});

test("a saved final daily failure consumes the day; ordinary polling never starts initial exchange requests", async () => {
  const f = fixture();
  assert.equal((await f.read()).cache.state, "fresh");
  assert.equal(f.logs.length, 0);
  f.step("error");
  const first = await f.read("?visit=1&diagnostics=1");
  assert.equal(first.cache.state, "error");
  assert.equal(first.dailyRefreshPending, false);
  assert.deepEqual(first.dailyRefreshDiagnostic, { state: "failed" });
  assert.equal(f.db.sqlite.prepare("SELECT daily_day FROM refresh_control WHERE user_id = 'test-user'").get().daily_day, "2026-09-05");
  assert.equal(f.logs.some((entry) => entry.event === "daily_refresh_committed" && entry.result === "failure"), true);
  await f.read("?visit=1");
  await f.read();
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
});

test("an uncommitted daily result does not consume the day and can be retried after the lease expires", async () => {
  const f = fixture();
  const originalBatch = f.db.batch;
  f.db.batch = async () => { throw new Error("temporary database write interruption"); };
  const interrupted = await f.read("?visit=1&diagnostics=1");
  assert.equal(interrupted.cache.state, "syncing");
  assert.deepEqual(interrupted.dailyRefreshDiagnostic, { state: "interrupted" });
  assert.equal(f.db.sqlite.prepare("SELECT daily_day FROM refresh_control WHERE user_id = 'test-user'").get().daily_day, null);
  assert.equal(f.logs.some((entry) => entry.event === "refresh_requested"), true);
  assert.equal(f.logs.some((entry) => entry.event === "refresh_dispatched"), true);

  f.db.batch = originalBatch;
  f.setTime(new Date(Date.parse(f.now()) + 16 * 60_000).toISOString());
  const retried = await f.read("?visit=1");
  assert.equal(retried.cache.state, "updated");
  assert.equal(f.db.sqlite.prepare("SELECT daily_day FROM refresh_control WHERE user_id = 'test-user'").get().daily_day, "2026-09-05");
  assert.equal(f.logs.filter((entry) => entry.event === "sync_started" && entry.trigger === "daily").length, 2);
});

test("daily opening waits for the scheduled retry window, then refreshes once after final partial or failure", async () => {
  for (const mode of ["partial", "error"]) {
    const f = fixture();
    f.setTime("2026-09-04T22:59:00Z");
    await f.refresh();
    f.setTime("2026-09-04T23:00:00Z");
    const waiting = await f.read("?visit=1&diagnostics=1");
    assert.equal(waiting.dailyRefreshPending, true);
    assert.equal(waiting.cache.state, "syncing");
    assert.deepEqual(waiting.dailyRefreshDiagnostic, { state: "waiting", reason: "scheduled_retry_window" });
    f.step(mode);
    await assert.rejects(f.refresh({ trigger: "scheduled", acceptPartial: false, persistFailure: false }));
    assert.equal((await f.read("?visit=1")).dailyRefreshPending, true);
    f.setTime("2026-09-04T23:04:00Z");
    await f.refresh({ trigger: "scheduled" }).catch(() => {});
    f.step("success");
    const result = await f.read("?visit=1");
    assert.equal(result.dailyRefreshPending, false);
    assert.equal(result.cache.state, "updated");
    assert.equal(f.logs.filter((r) => r.event === "sync_started" && r.trigger === "daily").length, 1);
  }
});

test("paused scheduled sync does not block daily opening and hides its schedule metadata", async () => {
  const f = fixture({ scheduledEnabled: false });
  f.setTime("2026-09-04T23:01:00Z");
  const result = await f.read("?visit=1");
  assert.equal(result.cache.state, "updated");
  assert.equal(result.cache.scheduledAt, null);
  assert.equal(result.cache.scheduledState, "disabled");
  assert.equal(result.dailyRefreshPending, false);
  assert.equal(f.logs.filter((entry) => entry.event === "sync_started" && entry.trigger === "daily").length, 1);
});

test("simultaneous opening and manual requests cannot overlap exchange work", async () => {
  const f = fixture();
  const resume = f.pause();
  const first = f.read("?visit=1");
  while (!f.logs.some((r) => r.event === "sync_started")) await new Promise(setImmediate);
  const otherDevice = await f.read("?visit=1&diagnostics=1");
  assert.equal(otherDevice.dailyRefreshPending, true);
  assert.equal(otherDevice.cache.state, "syncing");
  assert.deepEqual(otherDevice.dailyRefreshDiagnostic, { state: "waiting", reason: "refresh_in_progress" });
  assert.equal((await f.read("?refresh=1")).cache.state, "syncing");
  assert.equal((await f.read()).cache.state, "syncing");
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
  resume();
  await first;
  assert.equal((await f.read("?visit=1")).dailyRefreshPending, false);
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
});

test("OKX complete coin-balance response can prove zero only in its tracked flexible scopes", async () => {
  const f = fixture();
  await f.refresh();
  const catalogCall = f.catalogCalls.at(-1);
  assert.ok(catalogCall);
  assert.equal(Object.hasOwn(catalogCall[3], "okx-usdt"), false);
  assert.equal(Object.hasOwn(catalogCall[3], "okx-usdc"), false);
  assert.equal(Object.hasOwn(catalogCall[3], "okx-btc"), false);
  assert.deepEqual(catalogCall[5].filter((scope) => scope.startsWith("okx-global:")), [
    "okx-global:USDT:flexible",
    "okx-global:USDC:flexible",
    "okx-global:BTC:flexible",
  ]);
});

test("an expired request cannot replace a newer owner's saved result or failure state", async () => {
  const f = fixture();
  await f.refresh();
  f.step("success");
  const resume = f.pause();
  const opening = f.read("?visit=1");
  while (!f.logs.some((r) => r.event === "sync_started" && r.trigger === "daily")) await new Promise(setImmediate);
  f.setTime("2026-09-05T01:20:00Z");
  const control = f.load("@/lib/refresh-control");
  const newToken = await control.acquireRefresh(f.db, "test-user");
  assert.ok(newToken);
  f.db.sqlite.prepare("UPDATE sync_snapshots SET updated_at = ?, last_attempt_at = ?, last_error = NULL")
    .run(f.now(), f.now());
  resume();
  await opening;
  assert.equal(f.record().updated_at, f.now());
  assert.equal(f.record().last_error, null);
  assert.equal(f.logs.at(-1).errorKind, "refresh_superseded");
  assert.equal(f.logs.at(-1).committed, false);
  assert.equal(await control.refreshIsLocked(f.db, "test-user"), true);
});

test("a partial daily refresh also consumes the day without running a second exchange attempt", async () => {
  const f = fixture();
  f.step("partial");
  const first = await f.read("?visit=1&diagnostics=1");
  assert.equal(first.partial, true);
  assert.deepEqual(first.dailyRefreshDiagnostic, { state: "completed", result: "partial" });
  assert.equal(f.logs.some((entry) => entry.event === "daily_refresh_committed" && entry.result === "partial"), true);
  f.step("success");
  const again = await f.read("?visit=1");
  assert.equal(again.partial, true);
  assert.equal(again.dailyRefreshPending, false);
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 1);
});

test("a failed readback after a successful commit is not logged as an uncommitted refresh", async () => {
  const f = fixture();
  f.step("readback-error");
  await assert.rejects(f.refresh());
  assert.ok(f.record().payload);
  assert.equal(f.logs.at(-1).event, "sync_finished");
  assert.equal(f.logs.at(-1).outcome, "error");
  assert.equal(f.logs.at(-1).committed, true);
});

test("real sync route: success → partial → partial → total failure → recovery", async () => {
  const f = fixture();
  const originalTime = f.now();
  await f.refresh();
  f.step("partial");
  await f.refresh();
  let response = await f.read();
  assert.equal(response.holdingUpdates["bg-usdc"], 299.64);
  assert.equal(response.holdingFallbacks["bg-usdc"], originalTime);
  assert.equal(response.holdingFallbacks["bn-g-usdt"], undefined);
  assert.notEqual(response.cache.updatedAt, originalTime);
  f.step("partial");
  await f.refresh();
  assert.equal((await f.read()).holdingFallbacks["bg-usdc"], originalTime);
  f.step("error");
  await assert.rejects(f.refresh());
  response = await f.read();
  assert.equal(response.cache.state, "error");
  assert.equal(response.holdingFallbacks["bg-usdc"], originalTime);
  assert.deepEqual(response.failures, ["产品和持仓数据更新失败"]);
  assert.equal(response.holdingSyncStates["bg-usdc"], "error");
  f.step("success");
  await f.refresh();
  response = await f.read();
  assert.deepEqual(response.holdingFallbacks, {});
  assert.deepEqual(response.failures, []);
  assert.equal(response.holdingUpdates["bg-usdc"], 299.64);
});

test("the sync transaction saves fresh API amounts, including zero, without a browser PUT", async () => {
  const f = fixture();
  await f.refresh();
  const saved = (productId) => f.db.sqlite.prepare("SELECT amount FROM holdings WHERE user_id = 'test-user' AND product_id = ?")
    .get(productId)?.amount;
  assert.equal(saved("bg-usdc"), 299.64);
  assert.equal(saved("bn-g-usdt"), 0);
  f.step("partial");
  await f.refresh();
  assert.equal(saved("bg-usdc"), 299.64);
  f.step("sparse");
  await f.refresh();
  assert.equal(saved("bg-usdc"), 0);
});

test("scheduled retry keeps the saved directory and does not commit intermediate failures", async () => {
  const f = fixture();
  await f.refresh();
  const saved = f.record().payload;
  f.step("partial");
  await assert.rejects(f.refresh({ acceptPartial: false, persistFailure: false }));
  assert.equal(f.record().payload, saved);
  const response = await f.read();
  assert.equal(response.cache.state, "syncing");
  assert.equal(response.products.length, 2);
  assert.equal(response.holdingUpdates["bg-usdc"], 299.64);
  assert.deepEqual(response.failures, []);
});

test("first scheduled attempt has syncing state without a successful cache", async () => {
  const f = fixture();
  f.step("error");
  await assert.rejects(f.refresh({ acceptPartial: false, persistFailure: false }));
  const response = await f.read();
  assert.equal(response.cache.state, "syncing");
  assert.deepEqual(response.products, []);
  assert.deepEqual(response.failures, []);
});

test("manual refresh can retry immediately after a failed refresh", async () => {
  const f = fixture();
  await f.refresh();
  f.step("error");
  await assert.rejects(f.refresh({ manual: true }));
  const response = await f.read("?refresh=1");
  assert.equal(response.cache.state, "error");
  assert.equal(f.logs.filter((r) => r.event === "sync_started").length, 3);
  assert.deepEqual(response.failures, ["产品和持仓数据更新失败"]);
  assert.ok(response.holdingFallbacks["bg-usdc"]);
});

test("complete sparse Bitget response treats an absent holding as zero", async () => {
  const f = fixture();
  await f.refresh();
  f.step("sparse");
  await f.refresh();
  const response = await f.read();
  assert.equal(response.holdingUpdates["bg-usdc"], 0);
  assert.equal(response.holdingFallbacks["bg-usdc"], undefined);
  assert.deepEqual(response.failures, []);
});

test("complete OKX coin-balance response treats an absent tracked currency as zero", async () => {
  const f = fixture({ includeOkxProduct: true });
  await f.refresh();
  assert.equal((await f.read()).holdingUpdates["okx-usdt"], 0);

  f.step("okx-positive");
  await f.refresh();
  assert.equal((await f.read()).holdingUpdates["okx-usdt"], 25);

  f.step("success");
  await f.refresh();
  const response = await f.read();
  assert.equal(response.holdingUpdates["okx-usdt"], 0);
  assert.equal(response.holdingFallbacks["okx-usdt"], undefined);
  assert.deepEqual(response.failures, []);
});

test("incomplete OKX coin-balance response keeps the previous holding instead of inferring zero", async () => {
  const f = fixture({ includeOkxProduct: true });
  f.step("okx-positive");
  await f.refresh();

  f.step("okx-incomplete");
  await f.refresh();
  const response = await f.read();
  assert.equal(response.holdingUpdates["okx-usdt"], 25);
  assert.ok(response.holdingFallbacks["okx-usdt"]);
  assert.equal(response.holdingSyncStates["okx-usdt"], "partial");
  assert.deepEqual(response.failures, ["OKX 持仓部分数据未返回"]);
});

test("product APR cache keeps its own timestamp even without a matching failure label", async () => {
  const f = fixture();
  const sourceTime = f.now();
  await f.refresh();
  for (let i = 0; i < 2; i++) {
    f.step("rate-missing");
    await f.refresh();
    const response = await f.read();
    assert.equal(response.rates.find((rate) => rate.productId === "bn-g-usdt").fetchedAt, sourceTime);
    assert.equal(response.rateFallbacks["bn-g-usdt"], sourceTime);
    assert.equal(response.holdingFallbacks["bn-g-usdt"], undefined);
  }
});

test("failed holding fallback preserves active product IDs instead of applying legacy aliases", () => {
  const f = fixture();
  const { normalizeCatalogHoldingId } = f.load("@/lib/private-sync/payload");
  const active = new Set(["bg-usdt-simple", "api-bg-usdt-simple-1gd23qx"]);
  const aliases = {
    "bg-usdt-simple": "api-bg-usdt-simple-1gd23qx",
    "api-bg-usdt-simple-1gd23qx": "api-bg-usdt-simple-1gd23qx",
  };

  assert.equal(
    normalizeCatalogHoldingId("bg-usdt-simple", active, aliases),
    "bg-usdt-simple",
  );
  assert.equal(
    normalizeCatalogHoldingId("api-bg-usdt-simple-1gd23qx", active, aliases),
    "api-bg-usdt-simple-1gd23qx",
  );
  assert.equal(
    normalizeCatalogHoldingId("legacy-external-id", active, { "legacy-external-id": "bg-usdt-simple" }),
    "bg-usdt-simple",
  );
});
