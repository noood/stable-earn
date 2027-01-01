import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const wallet = "0x" + "ab".repeat(20);
const core = "0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183".toLowerCase();
const high = "0xbeeff2490FEffa212faC2f6553682C219E6a8845".toLowerCase();
const uint = (value) => "0x" + BigInt(value).toString(16).padStart(64, "0");
const usdc = uint("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const primary = "https://mainnet.base.org";
const backup = "https://base-rpc.publicnode.com";
const selectors = { "0x38d52e0f": "asset", "0x70a08231": "balanceOf", "0x07a2d13a": "convertToAssets" };

function fixture(override = () => undefined, globals = {}) {
  const calls = [];
  const fetch = async (endpoint, init) => {
    const { method, id, params } = JSON.parse(init.body);
    const { to, data } = params[0] ?? {};
    const key = method === "eth_call" ? selectors[data.slice(0, 10)] : method;
    const call = { endpoint, init, key, params, to, data };
    calls.push(call);
    const block = endpoint === primary ? "0x100" : "0x101";
    const defaults = {
      eth_chainId: "0x2105",
      eth_blockNumber: block,
      eth_getBlockByNumber: { number: block, timestamp: "0x66000000" },
      asset: usdc,
      balanceOf: uint(to === core ? "12000000000000000000" : 0),
      convertToAssets: uint(to === core ? 12345678 : 0),
    };
    const custom = await override(call);
    if (custom instanceof Response) return custom;
    return Response.json({ jsonrpc: "2.0", id, result: custom === undefined ? defaults[key] : custom });
  };
  const api = moduleLoader({}, { fetch, ...globals })("@/lib/integrations/coinbase-lending");
  return { api, calls, read: (address = wallet) => api.fetchCoinbaseLendingHoldings(address) };
}

test("one Base block prices only the two known vaults at the same public wallet address", async () => {
  const { api, calls, read } = fixture();
  assert.equal(api.COINBASE_LENDING_ACCOUNT_ID, "coinbase-lending-base");
  assert.equal(api.COINBASE_LENDING_CHAIN_ID, 8453);
  const result = await read(wallet.replaceAll("ab", "Ab"));
  const block = { updatedAt: new Date(0x66000000 * 1000).toISOString(), blockNumber: "0x100" };
  assert.deepEqual(result, { core: { ...block, amount: 12.345678 }, "high-yield": { ...block, amount: 0 } });
  assert.equal(calls.length, 9);
  assert.ok(calls.every(({ endpoint, init }) => endpoint === primary && init.redirect === "manual"
    && init.method === "POST" && init.cache === "no-store" && !init.headers.Authorization));
  assert.deepEqual(calls.slice(0, 3).map(({ key }) => key), ["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber"]);
  for (const to of [core, high]) {
    const reads = calls.filter((call) => call.to === to);
    assert.ok(reads.every(({ params }) => params[1] === "0x100"));
    assert.deepEqual(reads.map(({ key }) => key), ["asset", "balanceOf", "convertToAssets"]);
    assert.equal(reads[1].data, "0x70a08231" + wallet.slice(2).padStart(64, "0"));
    assert.equal(reads[2].data, "0x07a2d13a" + uint(to === core ? "12000000000000000000" : 0).slice(2));
  }
});

test("a single failure retries just that vault and reloads both shares and conversion at a new pinned block", async () => {
  const { calls, read } = fixture(({ endpoint, to, key }) => {
    if (to === core && key === "convertToAssets" && endpoint === primary) return "0x";
    if (to === core && key === "balanceOf" && endpoint === backup) return uint(12);
  });
  const result = await read();
  assert.equal(result.core.blockNumber, "0x101");
  assert.equal(result["high-yield"].blockNumber, "0x100");
  const retries = calls.filter(({ endpoint }) => endpoint === backup);
  assert.equal(retries.length, 6);
  assert.ok(retries.slice(3).every(({ to, params }) => to === core && params[1] === "0x101"));
  assert.equal(retries.at(-1).data, "0x07a2d13a" + uint(12).slice(2));
});

test("a wrong asset, mismatched zero, malformed or unsafe amount only drops the affected vault", async () => {
  for (const [target, invalid] of [["asset", uint(1)], ["convertToAssets", uint(1)],
    ["convertToAssets", uint(BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1))], ["balanceOf", "0x0"]]) {
    const { calls, read } = fixture(({ key, to }) => to === high && key === target ? invalid : undefined);
    const result = await read();
    assert.equal(result.core.amount, 12.345678);
    assert.equal(Object.hasOwn(result, "high-yield"), false);
    if (target === "asset") assert.equal(calls.some(({ key, to }) => to === high && key === "balanceOf"), false);
  }
});

test("a blocked vault does not erase the other result when the shared deadline aborts both providers", async () => {
  const timers = new Map();
  const { read, calls } = fixture(({ key, to }) => {
    if (to === high && key === "asset") return new Promise(() => {});
  }, {
    setTimeout(fn) {
      const id = Symbol();
      timers.set(id, fn);
      setImmediate(() => timers.get(id)?.());
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  });
  const result = await read();
  assert.equal(result.core.amount, 12.345678);
  assert.equal(result["high-yield"], undefined);
  assert.equal(timers.size, 0);
  assert.ok(calls.every(({ init }) => init.signal.aborted));
});

test("no calls for invalid addresses; incorrect chains and upstream errors never leak wallet data", async () => {
  const invalid = fixture();
  for (const address of [null, "0x123", "0x" + "0".repeat(40), "0x" + "a".repeat(64)]) {
    await assert.rejects(invalid.read(address), /地址格式/);
  }
  assert.equal(invalid.calls.length, 0);
  for (const override of [
    ({ key }) => key === "eth_chainId" ? "0x1" : undefined,
    ({ key }) => key === "eth_getBlockByNumber" ? { number: "0x1", timestamp: "0x2" } : undefined,
    () => Response.redirect("https://example.org", 302),
    () => Response.json({ jsonrpc: "2.0", id: 1, error: { message: wallet } }),
    () => { throw new Error(wallet); },
  ]) {
    const { read, calls } = fixture(override);
    await assert.rejects(read(), /^Error: Coinbase Lending · Base 持仓读取失败$/);
    assert.equal(calls.some(({ key }) => key === "balanceOf"), false);
  }
});
