import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

const { credentialAccounts } = moduleLoader({ "cloudflare:workers": { env: {} } })("@/lib/credentials");

function routeWithMocks({ unreadable = [], storageError, identity = { userId: "owner" }, credentials = { "bitget-global": { apiKey: "secret-key", apiSecret: "secret", passphrase: "pass" } }, report = { dataChangesCommitted: false, includesHoldingAmounts: false, checkedScopeCount: 56, checkedItemCount: 112, checks: [] }, probeImpl } = {}) {
  const calls = { database: 0, credentials: [], probe: [] };
  const db = sqliteDb();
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
      getDatabase: async () => { calls.database += 1; return db; },
      getUserIdentity: async () => identity,
    },
    "@/lib/credentials": {
      credentialAccounts,
      loadCredentialsSettled: async (...args) => {
        calls.credentials.push(args);
        if (storageError) throw storageError;
        return { credentials, unreadable };
      },
    },
    "@/lib/platform-capability-probe": {
      probePlatformCapabilities: async (...args) => {
        calls.probe.push(args);
        return probeImpl ? probeImpl(...args) : report;
      },
    },
    "@/lib/request-security": {
      isSameOriginMutation: (request) => request.headers.get("origin") === new URL(request.url).origin,
      privateResponseHeaders: { "Cache-Control": "private, no-store" },
    },
  });
  return { post: load("@/app/private/api/diagnostics/platform-capabilities/route").POST, calls, db };
}

function request(origin = "https://app.example") {
  return new Request("https://app.example/private/api/diagnostics/platform-capabilities", {
    method: "POST",
    headers: { origin },
  });
}

test("capability diagnostics require login and same-origin before loading credentials", async () => {
  const unauthenticated = routeWithMocks({ identity: null });
  assert.equal((await unauthenticated.post(request())).status, 401);
  assert.equal(unauthenticated.calls.credentials.length, 0);

  const crossOrigin = routeWithMocks();
  assert.equal((await crossOrigin.post(request("https://other.example"))).status, 403);
  assert.equal(crossOrigin.calls.credentials.length, 0);
  assert.equal(crossOrigin.calls.probe.length, 0);
});

test("capability diagnostics return only the probe report, scoped to the authenticated user", async () => {
  const report = { dataChangesCommitted: false, includesHoldingAmounts: false, checkedScopeCount: 56, checkedItemCount: 112, checks: [], apiKey: "must-not-appear" };
  const { post, calls } = routeWithMocks({ report });
  const response = await post(request());
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(calls.credentials[0].slice(1), ["owner"]);
  assert.equal(calls.probe[0][0]["bitget-global"].apiKey, "secret-key");
  assert.equal(JSON.stringify(body).includes("secret-key"), false);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(body.checkedItemCount, 112);
});

test("simultaneous capability checks for the same user share one probe", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { post, calls } = routeWithMocks({ probeImpl: async () => { await gate; return { checkedItemCount: 112 }; } });
  const first = post(request());
  const second = post(request());
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.probe.length, 1);

  release();
  const responses = await Promise.all([first, second]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(calls.probe.length, 1);
});

test("rate-limited capability checks enter a short per-user cooldown", async () => {
  const { post, calls } = routeWithMocks({
    report: { requestSafety: { stopReason: "rate_limited" }, checkedItemCount: 112 },
  });
  const first = await post(request());
  const firstBody = await first.json();
  const second = await post(request());
  const secondBody = await second.json();

  assert.equal(first.status, 200);
  assert.equal(firstBody.cooldownRecorded, true);
  assert.equal(second.status, 429);
  assert.match(second.headers.get("Retry-After"), /^60$/);
  assert.match(secondBody.error, /触发了平台限流/);
  assert.equal(calls.probe.length, 1);
});

test("unreadable credentials block even public checks, naming accounts in settings order and allowing retry", async () => {
  const unreadable = ["okx-global", "bitget-global"];
  const { post, calls } = routeWithMocks({ credentials: { "binance-global": { apiKey: "key", apiSecret: "private" } }, unreadable });
  const result = await post(request());
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { error: "Bitget、OKX 凭证无法读取，API 检测未开始。请检查 API 配置。" });
  assert.equal(calls.probe.length, 0);
  unreadable.length = 0;
  assert.equal((await post(request())).status, 200);
  assert.equal(calls.probe.length, 1);
});

test("incomplete saved credentials are not treated as unconfigured accounts", async () => {
  const { post, calls } = routeWithMocks({ credentials: { "bitget-global": { apiKey: "secret", apiSecret: "value" } } });
  const result = await post(request());
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { error: "Bitget 凭证无法读取，API 检测未开始。请检查 API 配置。" });
  assert.equal(calls.probe.length, 0);
});

test("storage failure is not attributed to a credential and does not expose internal errors", async () => {
  const { post, calls } = routeWithMocks({ storageError: new Error("sensitive database error") });
  const result = await post(request());
  assert.equal(result.status, 502);
  assert.deepEqual(await result.json(), { error: "API 检测未能完成，请稍后重试。" });
  assert.equal(calls.probe.length, 0);
});

test("an upstream failure returns a safe error instead of a partial report", async () => {
  const error = "Bybit Global 请求超时，本次检测已停止。请稍后重试。";
  const { post } = routeWithMocks({ report: { status: 502, error } });
  const result = await post(request());
  assert.equal(result.status, 502);
  assert.deepEqual(await result.json(), { error });
});

function scopedRequest(query) {
  return new Request("https://app.example/private/api/diagnostics/platform-capabilities?" + query, {
    method: "POST", headers: { origin: "https://app.example" },
  });
}

test("invalid or ambiguous filters cannot start a broader probe", async () => {
  const { post, calls } = routeWithMocks();
  for (const query of [
    "asset=USDGO", "accountId=other", "accountId=bitget-global&asset=ETH", "accountId=bitget-global&asset=",
    "accountId=bitget-global&asset=USDC&asset=BTC", "accountId=bitget-global&productType=cashplus&asset=USDT",
    "accountId=bitget-global&mode=cashplus", "accountId=bitget-global&accountId=okx-global",
  ]) {
    assert.equal((await post(scopedRequest(query))).status, 400, query);
  }
  assert.equal(calls.database, 0);
  assert.equal(calls.probe.length, 0);
});

test("Bitget scoping limits the credential read and does not mix reports while a check is active", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { post, calls } = routeWithMocks({ unreadable: ["okx-global"], probeImpl: async () => {
    await gate;
    return { checkedItemCount: 4 };
  } });
  const query = "accountId=bitget-global&asset=USDGO";
  const first = post(scopedRequest(query));
  const same = post(scopedRequest(query));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.credentials.length, 1);
  assert.deepEqual(calls.credentials[0].slice(1), ["owner", "bitget-global"]);
  assert.deepEqual(calls.probe[0][1], { accountId: "bitget-global", asset: "USDGO" });
  for (const other of [request(), scopedRequest("accountId=bitget-global&asset=USDT"), scopedRequest("accountId=bitget-global&productType=cashplus")]) {
    assert.equal((await post(other)).status, 409);
  }
  release();
  assert.equal((await first).status, 200);
  assert.equal((await same).status, 200);
  assert.equal(calls.probe.length, 1);
  const quote = await post(scopedRequest("accountId=bitget-global&productType=cashplus"));
  assert.equal(quote.status, 200);
  assert.deepEqual(calls.probe[1][1], { accountId: "bitget-global", productType: "cashplus" });
  const broken = routeWithMocks({ credentials: {}, unreadable: ["bitget-global"] });
  assert.equal((await broken.post(scopedRequest(query))).status, 409);
  assert.equal(broken.calls.probe.length, 0);
});

test("a scoped check shares the general per-user rate limit", async () => {
  const { post, calls } = routeWithMocks({ report: { requestSafety: { stopReason: "rate_limited" } } });
  assert.equal((await post(scopedRequest("accountId=bitget-global&productType=cashplus"))).status, 200);
  assert.equal((await post(request())).status, 429);
  assert.equal((await post(scopedRequest("accountId=bitget-global&asset=USDGO"))).status, 429);
  assert.equal(calls.probe.length, 1);
});
