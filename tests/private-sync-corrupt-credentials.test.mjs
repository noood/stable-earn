import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

const corruptCiphertext = Buffer.from("CORRUPT-CIPHERTEXT-MARKER-0123456789").toString("base64");
const corruptIv = Buffer.alloc(12, 1).toString("base64");

async function fixture({ corruptCredentials = [] } = {}) {
  const db = sqliteDb();
  const calls = { binance: 0, bitget: 0, okx: 0, wallet: 0 };
  const product = moduleLoader()("@/lib/local-preview").localPrivateProductsPreview().products
    .find((item) => item.id === "bn-g-usdt");
  const now = new Date().toISOString();
  db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`)
    .run("user", product.id, product.identityKey, product.identityKey, JSON.stringify(product), now, now);
  const rate = { productId: product.id, apr: 6, tiers: product.tiers, rateCoverage: "complete", fetchedAt: now };
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "cloudflare:workers": { env: { CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64") } },
    "@/lib/live-rates": {
      fetchPublicRateSnapshot: async () => ({ rates: [], failures: [] }),
      summarizePublicFailures: (failures) => failures,
    },
    "@/lib/integrations/binance": {
      fetchBinanceFlexibleSnapshot: async () => {
        calls.binance += 1;
        return { rates: [rate], holdings: { [product.id]: 100 }, productApiStatus: "complete", positionApiStatus: "complete", productListsComplete: true, positionListsComplete: true };
      },
      fetchBinanceLockedSnapshot: async () => ({ rates: [], holdings: {}, positions: [], productApiStatus: "complete", positionApiStatus: "complete", productListComplete: true, positionListComplete: true }),
    },
    "@/lib/integrations/bitget": {
      fetchBitgetSavingsSnapshot: async () => { calls.bitget += 1; throw new Error("must not run"); },
      fetchBitgetFixedSnapshot: async () => { calls.bitget += 1; throw new Error("must not run"); },
    },
    "@/lib/integrations/bybit": {
      bybitGlobalApiBases: [],
      fetchBybitFlexibleHoldings: async () => { throw new Error("must not run"); },
      fetchBybitShortFixedSnapshots: async () => { throw new Error("must not run"); },
    },
    "@/lib/integrations/okx": { fetchOkxSavingsHoldings: async () => { calls.okx += 1; throw new Error("must not run"); } },
  }, { console: { info() {}, warn() {} } });
  const { prepareSaveCredential } = load("@/lib/credentials");
  await (await prepareSaveCredential(db, "user", "binance-global", { apiKey: "BN-KEY", apiSecret: "BN-SECRET" })).run();
  await (await prepareSaveCredential(db, "user", "bitget-global", { apiKey: "BG-KEY", apiSecret: "BG-SECRET", passphrase: "BG-PASS" })).run();
  for (const accountId of corruptCredentials) {
    db.sqlite.prepare(`INSERT INTO exchange_credentials (user_id, account_id, ciphertext, iv, updated_at) VALUES ('user', ?, ?, ?, 'now')
      ON CONFLICT(user_id, account_id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv`)
      .run(accountId, corruptCiphertext, corruptIv);
  }
  return { db, load, calls, product };
}

const build = (f) => f.load("@/lib/private-sync/payload").buildPrivatePayload(f.db, "user", null);
const assertNoSecretMaterial = (payload) => {
  const text = JSON.stringify(payload);
  for (const marker of [corruptCiphertext, corruptIv, "CORRUPT-CIPHERTEXT", "BN-KEY", "BN-SECRET", "BG-KEY", "BG-SECRET", "BG-PASS", "not-an-address"]) {
    assert.ok(!text.includes(marker), `payload leaked ${marker}`);
  }
};

test("one undecryptable credential row fails only that platform; other accounts and the build still succeed", async () => {
  const f = await fixture({ corruptCredentials: ["bitget-global"] });
  const { payload } = await build(f);

  assert.equal(f.calls.binance, 1, "the healthy Binance account still syncs");
  assert.equal(f.calls.bitget, 0, "the unreadable Bitget credential is never used");
  assert.ok(payload.rates.some((rate) => rate.productId === f.product.id));
  assert.equal(payload.holdingUpdates[f.product.id], 100);
  // Reuses the existing per-platform error status and wording; no new states.
  assert.equal(payload.partial, true);
  assert.deepEqual(payload.failures, ["Bitget（连接失败，原因待检查）"]);
  assertNoSecretMaterial(payload);
});

test("loadCredentialsSettled isolates unreadable rows; strict loadCredentials still rejects", async () => {
  const f = await fixture({ corruptCredentials: ["bitget-global"] });
  f.db.sqlite.prepare(`INSERT INTO exchange_credentials (user_id, account_id, ciphertext, iv, updated_at)
    VALUES ('user', 'retired-account', ?, ?, 'now')`).run(corruptCiphertext, corruptIv);
  const credentials = f.load("@/lib/credentials");
  const settled = await credentials.loadCredentialsSettled(f.db, "user");
  assert.deepEqual(Object.keys(settled.credentials), ["binance-global"]);
  assert.deepEqual(settled.credentials["binance-global"].apiKey, "BN-KEY");
  assert.deepEqual(settled.unreadable, ["bitget-global"]);
  const onlyBitget = await credentials.loadCredentialsSettled(f.db, "user", "bitget-global");
  assert.deepEqual(onlyBitget, { credentials: {}, unreadable: ["bitget-global"] });
  const onlyBinance = await credentials.loadCredentialsSettled(f.db, "user", "binance-global");
  assert.deepEqual(onlyBinance.credentials, settled.credentials);
  assert.deepEqual(onlyBinance.unreadable, []);
  await assert.rejects(credentials.loadCredentials(f.db, "user"));
});

test("when every configured account is unreadable and no public data exists, the build still fails and keeps the old cache", async () => {
  const f = await fixture({ corruptCredentials: ["binance-global", "bitget-global"] });
  await assert.rejects(build(f), /公开与账户接口均未返回可用数据/);
  assert.equal(f.calls.binance + f.calls.bitget, 0);
});

test("a stored wallet address cannot be invalid: the schema rejects it, so loadWalletConfig needs no per-account fallback", async () => {
  const f = await fixture();
  assert.throws(() => f.db.sqlite.prepare("INSERT INTO wallet_configs (user_id, address, updated_at) VALUES ('user', 'not-an-address', 'now')").run(), /CHECK constraint/);
  const { payload } = await build(f);
  assert.ok(payload.failures.every((failure) => !failure.includes("Wallet")));
});

test("a database failure while reading credential rows is still a hard failure, not a per-account error", async () => {
  const f = await fixture();
  f.db.sqlite.exec("DROP TABLE exchange_credentials");
  await assert.rejects(build(f));
});
