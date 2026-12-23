import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

function fixture(fetch) {
  const logs = [];
  const load = moduleLoader({}, {
    fetch, console: { info: (record) => logs.push(record), warn: (record) => logs.push(record) },
    setTimeout: (callback) => { callback(); return 1; },
  });
  return { logs, ...load("@/lib/sync-diagnostics"), ...load("@/lib/exchange-fetch") };
}

test("one-off capability checks capture adapter diagnostics without writing them to runtime logs", async () => {
  const f = fixture(async () => Response.json({}));
  const { result, captured } = await f.collectSyncDiagnostics(() => f.withSyncPlatform("bitget-global", async () => {
    f.syncDiagnostic("probe_rows", { productId: "product-a", amount: 123.45 });
    return "done";
  }));

  assert.equal(result, "done");
  assert.equal(captured.length, 1);
  assert.equal(captured[0].platform, "bitget-global");
  assert.equal(captured[0].amount, 123.45);
  assert.deepEqual(f.logs, []);
});

test("capability probe caps outbound requests and limits concurrency", async () => {
  let active = 0;
  let peakActive = 0;
  let requests = 0;
  const load = moduleLoader({}, {
    fetch: async () => {
      requests += 1;
      active += 1;
      peakActive = Math.max(peakActive, active);
      await Promise.resolve();
      active -= 1;
      return Response.json({});
    },
  });
  const { exchangeFetch, withCapabilityProbeRequestGuard } = load("@/lib/exchange-fetch");
  const guarded = await withCapabilityProbeRequestGuard(() => Promise.allSettled(
    Array.from({ length: 50 }, (_, index) => exchangeFetch(`https://api.bitget.com/test/${index}`)),
  ));

  assert.equal(requests, 40);
  assert.equal(guarded.requestsStarted, 40);
  assert.equal(guarded.requestLimit, 40);
  assert.equal(peakActive <= guarded.concurrencyLimit, true);
  assert.equal(peakActive, 3);
  assert.equal(guarded.stopReason, "request_limit");
  assert.equal(guarded.result.filter((result) => result.status === "rejected").length, 10);
});

test("a capability-probe 429 stops queued requests without retrying", async () => {
  let requests = 0;
  const load = moduleLoader({}, {
    fetch: async () => {
      requests += 1;
      return new Response("{}", { status: 429, headers: { "Retry-After": "1" } });
    },
  });
  const { exchangeFetch, withCapabilityProbeRequestGuard } = load("@/lib/exchange-fetch");
  const guarded = await withCapabilityProbeRequestGuard(() => Promise.allSettled(
    Array.from({ length: 10 }, () => exchangeFetch("https://api.bitget.com/test")),
  ));

  assert.equal(requests, 3);
  assert.equal(guarded.requestsStarted, 3);
  assert.equal(guarded.stopReason, "rate_limited");
  assert.equal(guarded.result.filter((result) => result.status === "rejected").length, 7);
});

test("routine sync logs omit private position amounts, identities, and result counts", async () => {
  const f = fixture(async () => Response.json({}));
  await f.withSyncDiagnostics("user", { trigger: "scheduled", attempt: 1 }, async () => {
    f.syncDiagnostic("binance_flexible_rows", {
      positionApiStatus: "complete",
      positionListComplete: true,
      positionRowCount: 1,
      positionRows: [{ productId: "private-binance-product", totalAmount: 123.456 }],
    });
    f.syncDiagnostic("bybit_flexible_position_rows", {
      account: "bybit-global",
      asset: "USDT",
      listComplete: true,
      rowCount: 1,
      rows: [{ productId: "private-bybit-product", amount: 45.67 }],
      productTotals: [{ identityKey: "private-bybit-product", amount: 45.67 }],
    });
    f.syncDiagnostic("bitget_assets_rows", {
      complete: true,
      rowCount: 1,
      rows: [{ productId: "private-bitget-product", holdAmount: 89.01 }],
    });
    f.syncDiagnostic("bitget_holding_mapping", {
      adapterHoldings: { "private-bitget-product": 89.01 },
      finalCatalogHoldings: { "private-bitget-product": 89.01 },
    });
    f.syncDiagnostic("binance_catalog_decisions", {
      completeScopes: ["binance-global:USDT:flexible"],
      decisions: [{ productId: "private-binance-product", holdingAmount: 123.456 }],
    });
  });

  const json = JSON.stringify(f.logs);
  assert.doesNotMatch(json, /123\.456|45\.67|89\.01|private-(?:binance|bybit|bitget)-product|positionRowCount|productTotals|holdingAmount/);
  assert.equal(f.logs[0].positionApiStatus, "complete");
  assert.equal(f.logs[0].positionListComplete, true);
  assert.equal(f.logs[1].listComplete, true);
  assert.equal(f.logs[2].complete, true);
});

test("HTTP and API codes remain distinct, without logging signed queries or response data", async () => {
  const f = fixture(async () => Response.json({ code: -1021, msg: "SECRET-BODY", balance: 987654321 }));
  await f.withSyncDiagnostics("cloudflare:secret@example.test", { trigger: "scheduled", attempt: 3, runId: "run-a" }, () =>
    f.withSyncPlatform("binance-global", async () => {
      const response = await f.exchangeFetch("https://api-gcp.binance.com/sapi/v1/simple-earn/flexible/list?asset=USDT&signature=SECRET-SIGN&timestamp=123456789", { headers: { "X-MBX-APIKEY": "SECRET-KEY" } });
      await f.readExchangeJson(response);
    }));
  assert.equal(f.logs[0].httpStatus, 200);
  assert.equal(f.logs[0].endpoint, "/sapi/v1/simple-earn/flexible/list");
  assert.equal(f.logs[0].asset, "USDT");
  assert.equal(f.logs[1].apiCode, "-1021");
  assert.equal(f.logs[0].requestId, f.logs[1].requestId);
  assert.ok(f.logs.every((r) => r.trigger === "scheduled" && r.attempt === 3 && r.platform === "binance-global"));
  assert.doesNotMatch(JSON.stringify(f.logs), /SECRET|secret@example|987654321|123456789|signature/);
});

test("HTTP retry keeps its two statuses and does not add any new requests", async () => {
  let calls = 0;
  const f = fixture(async () => new Response("{}", { status: ++calls === 1 ? 429 : 200 }));
  await f.withSyncDiagnostics("user", { trigger: "manual", attempt: 1 }, async () => {
    const response = await f.exchangeFetch("https://api.bitget.com/api/v2/public/time");
    assert.equal(response.status, 200);
  });
  assert.equal(calls, 2);
  assert.deepEqual(f.logs.map((r) => r.httpStatus), [429, 200]);
  assert.deepEqual(f.logs.map((r) => r.requestAttempt), [1, 2]);
});

test("timeouts and network failures are classified without exposing exception messages", async () => {
  for (const [error, expected] of [[new DOMException("SECRET", "AbortError"), "timeout_or_abort"], [new TypeError("SECRET"), "network_or_type_error"]]) {
    const f = fixture(async () => { throw error; });
    await assert.rejects(f.withSyncDiagnostics("user", { trigger: "manual", attempt: 1 }, () => f.exchangeFetch("https://api.bitget.com/api/v2/public/time")), (e) => e === error);
    assert.equal(f.logs[0].outcome, expected);
    assert.doesNotMatch(JSON.stringify(f.logs), /SECRET/);
  }
});

test("HTML/non-JSON bodies are classified without logging body text", async () => {
  const f = fixture(async () => new Response("<html>SECRET-BODY</html>", { status: 403 }));
  await f.withSyncDiagnostics("user", { trigger: "manual", attempt: 1 }, async () => {
    await assert.rejects(f.readExchangeJson(await f.exchangeFetch("https://api.bitget.com/api/v2/public/time")));
  });
  assert.equal(f.logs[0].httpStatus, 403);
  assert.equal(f.logs[1].event, "exchange_body_error");
  assert.equal(f.logs[1].errorKind, "invalid_json");
  assert.doesNotMatch(JSON.stringify(f.logs), /SECRET/);
});

test("parallel users and platforms keep isolated contexts; user references survive retries", async () => {
  const f = fixture(async () => { await Promise.resolve(); return Response.json({ code: "00000" }); });
  const run = (user, platform, runId, attempt) => f.withSyncDiagnostics(user, { trigger: "scheduled", attempt, runId }, () => f.withSyncPlatform(platform, async () => {
    await Promise.resolve();
    await f.exchangeFetch("https://api.bitget.com/api/v2/public/time");
  }));
  await Promise.all([run("first@example.test", "binance-global", "one", 1), run("second@example.test", "bitget-global", "two", 1)]);
  await run("first@example.test", "binance-global", "one", 2);
  const one = f.logs.filter((r) => r.runId === "one");
  const two = f.logs.find((r) => r.runId === "two");
  assert.equal(one.length, 2);
  assert.equal(one[0].userRef, one[1].userRef);
  assert.notEqual(one[0].userRef, two.userRef);
  assert.ok(one.every((r) => r.platform === "binance-global"));
  assert.equal(two.platform, "bitget-global");
  assert.doesNotMatch(JSON.stringify(f.logs), /@example/);
});

test("text body read failures retain the request context without exposing body errors", async () => {
  const response = new Response("unused");
  response.text = async () => { throw new TypeError("SECRET-BODY-ERROR"); };
  const f = fixture(async () => response);
  await f.withSyncDiagnostics("user", { trigger: "scheduled", attempt: 2 }, () =>
    f.withSyncPlatform("bitget-global", async () => {
      await assert.rejects(f.readExchangeText(await f.exchangeFetch("https://api.bitget.com/api/v2/earn/savings/assets")));
    }));
  const error = f.logs.at(-1);
  assert.equal(error.event, "exchange_body_error");
  assert.equal(error.requestId, f.logs[0].requestId);
  assert.equal(error.platform, "bitget-global");
  assert.equal(error.errorKind, "network_or_type_error");
  assert.doesNotMatch(JSON.stringify(f.logs), /SECRET/);
});

test("unknown destinations and non-numeric API codes are redacted", async () => {
  const f = fixture(async () => Response.json({ code: "SECRET-CODE" }));
  await f.withSyncDiagnostics("user", { trigger: "daily", attempt: 1 }, async () => {
    await f.readExchangeJson(await f.exchangeFetch("https://secret-host.example/secret-path?coin=SECRET-ASSET"));
  });
  assert.equal(f.logs[0].host, "custom_host");
  assert.equal(f.logs[0].endpoint, "other_endpoint");
  assert.equal(f.logs[1].apiCode, "non_numeric");
  assert.doesNotMatch(JSON.stringify(f.logs), /secret|SECRET/);
});

test("runtime subrequest exhaustion is explicit, not inferred from a generic zero-duration error", async () => {
  for (const [message, expected] of [["Too many subrequests. SECRET", "subrequest_limit_exceeded"], ["unrelated SECRET", "error"]]) {
    const f = fixture(async () => { throw Error(message); });
    await assert.rejects(f.withSyncDiagnostics("user", { trigger: "scheduled", attempt: 3 }, () => f.exchangeFetch("https://api.bitget.com/api/v2/public/time")));
    assert.equal(f.logs[0].outcome, expected);
    assert.doesNotMatch(JSON.stringify(f.logs), /SECRET/);
  }
});

test("access denial reasons use response evidence and never emit response text", async () => {
  for (const [status, body, reason] of [
    [451, JSON.stringify({ code: 0, msg: "Service unavailable from a restricted location SECRET" }), "region_restricted"],
    [403, "<html>The distribution is configured to block access from your country SECRET</html>", "region_restricted"],
    [403, JSON.stringify({ retMsg: "access too frequent SECRET" }), "rate_limited"],
    [403, JSON.stringify({ msg: "Unmatched IP SECRET" }), "ip_not_allowed"],
    [403, "<html>Forbidden SECRET</html>", "access_denied_unknown"],
    [451, "<html>Forbidden SECRET</html>", "access_denied_unknown"],
  ]) {
    const f = fixture(async () => new Response(body, { status }));
    await f.withSyncDiagnostics("user", { trigger: "manual", attempt: 1 }, async () => {
      try { await f.readExchangeJson(await f.exchangeFetch("https://api.bybit.com/v5/earn/product")); } catch { /* HTML is still rejected. */ }
    });
    assert.equal(f.logs.at(-1).accessReason, reason);
    assert.doesNotMatch(JSON.stringify(f.logs), /SECRET|<html>|restricted location/);
  }
});

test("Bitget text responses share reason classification; only validated trace headers are logged", async () => {
  const f = fixture(async () => new Response("<html>access too frequent SECRET</html>", { status: 403, headers: {
    "content-type": "text/html", "cf-ray": "a370cf99ab6188cc-HKG", "x-request-id": "SECRET", "set-cookie": "SECRET",
  } }));
  await f.withSyncDiagnostics("user", { trigger: "manual", attempt: 1 }, async () => {
    const response = await f.exchangeFetch("https://api.bitget.com/api/v2/earn/savings/assets");
    f.logExchangePayload(response, null, await f.readExchangeText(response));
  });
  assert.equal(f.logs[0]["cf-ray"], "a370cf99ab6188cc-HKG");
  assert.equal(f.logs[0].responseType, "html");
  assert.equal(f.logs.at(-1).accessReason, "rate_limited");
  assert.doesNotMatch(JSON.stringify(f.logs), /SECRET|set-cookie|x-request-id/);
});

test("successful responses record validated upstream traces without extra requests or sensitive data", async () => {
  for (const trigger of ["scheduled", "manual"]) {
    let calls = 0;
    const f = fixture(async () => {
      calls++;
      return Response.json({ code: "00000", data: "SECRET-BODY" }, { headers: {
        "cf-ray": "a370cf99ab6188cc-HKG",
        "x-request-id": "12345678-1234-1234-1234-123456789abc",
        "x-amz-cf-id": "A".repeat(43) + "=",
        "set-cookie": "SECRET-COOKIE", "authorization": "SECRET-AUTH",
        "x-real-ip": "192.0.2.123",
      } });
    });
    await f.withSyncDiagnostics("user", { trigger, attempt: 1 }, async () => {
      await f.readExchangeJson(await f.exchangeFetch("https://api.bitget.com/api/v2/earn/savings/assets"));
    });
    assert.equal(calls, 1);
    assert.equal(f.logs.length, 2);
    const http = f.logs[0];
    assert.equal(http.httpStatus, 200);
    assert.equal(http.responseType, "json");
    assert.equal(http["cf-ray"], "a370cf99ab6188cc-HKG");
    assert.equal(http["x-request-id"], "12345678-1234-1234-1234-123456789abc");
    assert.equal(http["x-amz-cf-id"], "A".repeat(43) + "=");
    assert.equal(http.requestId, f.logs[1].requestId);
    assert.doesNotMatch(JSON.stringify(f.logs), /SECRET|set-cookie|authorization|192\.0\.2\.123|x-real-ip/);
  }
});

test("successful responses omit missing or malformed upstream traces", async () => {
  for (const headers of [{}, { "cf-ray": "SECRET", "x-request-id": "SECRET", "x-amz-cf-id": "A".repeat(101) }]) {
    const f = fixture(async () => Response.json({}, { headers }));
    await f.withSyncDiagnostics("user", { trigger: "manual", attempt: 1 }, () => f.exchangeFetch("https://api.bybit.com/v5/earn/product"));
    for (const name of ["cf-ray", "x-request-id", "x-amz-cf-id"]) assert.equal(Object.hasOwn(f.logs[0], name), false);
    assert.equal(f.logs[0].httpStatus, 200);
  }
});

test("settings stop-on-error is isolated from simultaneous best-effort probes and later syncs", async () => {
  const calls = [];
  const f = fixture(async (input) => {
    calls.push(input);
    return Response.json({ code: "40037" });
  });
  const scan = (name, stopOnError) => f.withCapabilityProbeRequestGuard(async () => {
    const request = async () => f.readExchangeJson(await f.exchangeFetch("https://api.bitget.com/" + name));
    await request();
    return Promise.allSettled([request(), request()]);
  }, { stopOnError });
  const [settings, maintenance] = await Promise.all([scan("settings", true), scan("maintenance", false)]);
  assert.equal(settings.stopReason, "request_failed");
  assert.equal(settings.requestsStarted, 1);
  assert.ok(settings.result.every((entry) => entry.status === "rejected"));
  assert.equal(maintenance.stopReason, null);
  assert.equal(maintenance.requestsStarted, 3);
  await f.exchangeFetch("https://api.bitget.com/sync");
  assert.equal(calls.length, 5);
});

test("an in-flight rate limit takes precedence over an earlier failure for cooldown", async () => {
  let calls = 0;
  const f = fixture(async () => {
    if (++calls === 1) return new Response("", { status: 500 });
    await Promise.resolve();
    return new Response("", { status: 429, headers: { "Retry-After": "100" } });
  });
  const guarded = await f.withCapabilityProbeRequestGuard(() => Promise.allSettled(
    Array.from({ length: 10 }, () => f.exchangeFetch("https://api.bitget.com/test")),
  ), { stopOnError: true });
  assert.equal(calls, 3);
  assert.equal(guarded.stopReason, "rate_limited");
  assert.equal(guarded.retryAfterSeconds, 100);
});
