import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const realFetch = globalThis.fetch;

function loadAdapter(name) {
  return moduleLoader({
    "@/lib/sync-diagnostics": {
      accessFailureReason: () => "unknown", diagnosticErrorKind: () => "error", syncDiagnostic: () => {},
    },
  })(`@/lib/integrations/${name}`);
}

// Drive the virtual clock until the promise settles. crypto.subtle resolves on
// real async turns, so yield to the event loop between small clock steps.
async function settle(promise) {
  let done = false;
  const guarded = promise.finally(() => { done = true; });
  for (let step = 0; !done && step < 2000; step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(100);
  }
  assert.ok(done, "request flow did not finish in virtual time");
  return guarded;
}

// The first call per host+path answers 429 (with Retry-After: 3) after
// `firstResponseMs`; later calls answer 200 with `okBody`.
function scriptedFetch({ firstResponseMs, retryAfter = "3", okBody }) {
  const calls = [];
  const seen = new Set();
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input));
    const key = `${url.hostname}${url.pathname}`;
    const first = !seen.has(key);
    seen.add(key);
    calls.push({ key, first, url, init, signal: init.signal });
    const response = first
      ? () => new Response("{}", { status: 429, headers: { "Retry-After": retryAfter } })
      : () => Response.json(okBody);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(response()), first ? firstResponseMs : 1);
      init.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("aborted", "AbortError")); });
    });
  };
  return calls;
}

function withClock(run) {
  return async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-01T00:00:00Z") });
    try { await run(); } finally {
      mock.timers.reset();
      globalThis.fetch = realFetch;
    }
  };
}

function attempts(calls, key) {
  const pair = calls.filter((call) => call.key === key);
  assert.equal(pair.length, 2, `${key} should be attempted exactly twice`);
  return pair;
}

const bybitCredentials = { apiKey: "key", apiSecret: "secret", baseUrls: ["https://api.bybit.com"] };
// Each adapter carries its timestamp/signature in a different place.
const adapters = {
  Binance: {
    run: () => loadAdapter("binance").fetchBinanceFlexibleSnapshot({ apiKey: "key", apiSecret: "secret" }, "global", ["BTC"]),
    okBody: { total: 0, rows: [] },
    timestamp: (call) => Number(call.url.searchParams.get("timestamp")),
    signature: (call) => call.url.searchParams.get("signature"),
  },
  Bybit: {
    run: () => loadAdapter("bybit").fetchBybitFlexibleHoldings(bybitCredentials, "global", ["BTC"]),
    okBody: { retCode: 0, result: { list: [] } },
    timestamp: (call) => Number(call.init.headers["X-BAPI-TIMESTAMP"]),
    signature: (call) => call.init.headers["X-BAPI-SIGN"],
  },
  OKX: {
    run: () => loadAdapter("okx").fetchOkxSavingsHoldings({ apiKey: "key", apiSecret: "secret", passphrase: "pass" }),
    okBody: { code: "0", data: [] },
    timestamp: (call) => Date.parse(call.init.headers["OK-ACCESS-TIMESTAMP"]),
    signature: (call) => call.init.headers["OK-ACCESS-SIGN"],
  },
  Bitget: {
    run: () => loadAdapter("bitget").fetchBitgetSavingsSnapshot({ apiKey: "key", apiSecret: "secret", passphrase: "pass" }, ["BTC"]),
    okBody: { code: "00000", data: [] },
    timestamp: (call) => Number(call.init.headers["ACCESS-TIMESTAMP"]),
    signature: (call) => call.init.headers["ACCESS-SIGN"],
  },
};

for (const [name, adapter] of Object.entries(adapters)) {
  test(`${name} retry after a 429 re-signs with a fresh timestamp and gets its own timeout`, withClock(async () => {
    const calls = scriptedFetch({ firstResponseMs: 2000, okBody: adapter.okBody });
    await settle(adapter.run());

    const keys = [...new Set(calls.map((call) => call.key))].filter((key) => !key.endsWith("/public/time"));
    assert.ok(keys.length > 0);
    for (const key of keys) {
      const [first, retry] = attempts(calls, key);
      // The retry goes out 2 s response + 3 s Retry-After later, past the 5 s window of the first signature.
      const age = adapter.timestamp(retry) - adapter.timestamp(first);
      assert.ok(age >= 5000, `${key} retry timestamp is stale (${age} ms newer than the first attempt)`);
      assert.notEqual(adapter.signature(retry), adapter.signature(first), key);
      assert.notEqual(retry.signal, first.signal, key);
    }
  }));

  test(`${name} retry is not aborted by the first attempt's timeout`, withClock(async () => {
    // First response arrives at 6.5 s; the 3 s Retry-After pushes the retry past the original 7 s timer.
    const calls = scriptedFetch({ firstResponseMs: 6500, okBody: adapter.okBody });
    await settle(adapter.run());

    const retries = calls.filter((call) => !call.first && !call.key.endsWith("/public/time"));
    assert.ok(retries.length > 0);
    for (const call of retries) assert.equal(call.signal.aborted, false, `${call.key} retry was already aborted`);
  }));
}
