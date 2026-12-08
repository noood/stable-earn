import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

const origin = "https://stable.example";
const key32 = Buffer.alloc(32, 7).toString("base64");

function fixture({ identity = { userId: "user" }, ...options } = {}) {
  const encryptionKey = "encryptionKey" in options ? options.encryptionKey : key32;
  const db = sqliteDb();
  const env = { CREDENTIAL_ENCRYPTION_KEY: encryptionKey };
  let current = identity;
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "cloudflare:workers": { env },
    "@/lib/db": { getDatabase: async () => db, getUserIdentity: async () => current },
  });
  const route = load("@/app/private/api/credentials/route");
  const credentials = load("@/lib/credentials");
  const put = (body, headers = { origin }) => route.PUT(new Request(`${origin}/private/api/credentials`, {
    method: "PUT",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  const del = (accountId, headers = { origin }) => route.DELETE(new Request(
    `${origin}/private/api/credentials?accountId=${accountId}`, { method: "DELETE", headers },
  ));
  const rows = () => db.sqlite.prepare("SELECT user_id, account_id, ciphertext, iv FROM exchange_credentials").all();
  return { db, env, route, credentials, put, del, rows, setIdentity: (value) => { current = value; } };
}

const valid = { accountId: "binance-global", apiKey: "key-1", apiSecret: "secret-1" };

test("PUT and DELETE reject unauthenticated requests with 401 and write nothing", async () => {
  const f = fixture({ identity: null });
  assert.equal((await f.put(valid)).status, 401);
  assert.equal((await f.del("binance-global")).status, 401);
  assert.equal((await f.route.GET(new Request(`${origin}/private/api/credentials`))).status, 401);
  assert.equal(f.rows().length, 0);
});

test("PUT and DELETE reject cross-site and origin-less mutations with 403", async () => {
  const f = fixture();
  await f.put(valid);
  assert.equal(f.rows().length, 1);
  for (const headers of [{ origin: "https://attacker.example" }, { origin: "null" }, {}, { "sec-fetch-site": "same-origin" }]) {
    assert.equal((await f.put({ ...valid, apiKey: "other" }, headers)).status, 403, JSON.stringify(headers));
    assert.equal((await f.del("binance-global", headers)).status, 403, JSON.stringify(headers));
  }
  assert.equal(f.rows().length, 1);
  assert.equal((await f.credentials.loadCredential(f.db, "user", "binance-global")).apiKey, "key-1");
});

test("PUT validates body shape, account, key and secret lengths (512 / 1024)", async () => {
  const f = fixture();
  const status = async (body) => (await f.put(body)).status;
  assert.equal(await status("{not json"), 400);
  assert.equal(await status("[]"), 400);
  assert.equal(await status("null"), 400);
  assert.equal(await status({ ...valid, accountId: "mexc-ph" }), 400);
  assert.equal(await status({ ...valid, accountId: 5 }), 400);
  assert.equal(await status({ ...valid, apiKey: "   " }), 400);
  assert.equal(await status({ ...valid, apiSecret: 123 }), 400);
  assert.equal(await status({ ...valid, apiKey: "k".repeat(513) }), 400);
  assert.equal(await status({ ...valid, apiSecret: "s".repeat(1025) }), 400);
  assert.equal(f.rows().length, 0);
  // Boundaries are inclusive; values are trimmed before the length check.
  assert.equal(await status({ ...valid, apiKey: ` ${"k".repeat(512)} `, apiSecret: "s".repeat(1024) }), 200);
  const stored = await f.credentials.loadCredential(f.db, "user", "binance-global");
  assert.equal(stored.apiKey.length, 512);
  assert.equal(stored.apiSecret.length, 1024);
});

test("passphrase is required (max 512) only for platforms that need it and is dropped otherwise", async () => {
  const f = fixture();
  const bitget = { accountId: "bitget-global", apiKey: "k", apiSecret: "s" };
  assert.equal((await f.put(bitget)).status, 400);
  assert.equal((await f.put({ ...bitget, passphrase: "   " })).status, 400);
  assert.equal((await f.put({ ...bitget, passphrase: "p".repeat(513) })).status, 400);
  assert.equal((await f.put({ ...bitget, passphrase: "p".repeat(512) })).status, 200);
  assert.equal((await f.credentials.loadCredential(f.db, "user", "bitget-global")).passphrase.length, 512);
  assert.equal((await f.put({ accountId: "okx-global", apiKey: "k", apiSecret: "s" })).status, 400);

  // A platform without a passphrase ignores one that is sent, even an oversized one.
  assert.equal((await f.put({ ...valid, passphrase: "p".repeat(5000) })).status, 200);
  assert.equal((await f.credentials.loadCredential(f.db, "user", "binance-global")).passphrase, undefined);
});

test("GET lists sources with a configured flag and never returns secret values", async () => {
  const f = fixture();
  assert.equal((await f.put({ accountId: "okx-global", apiKey: "KEY-MARKER", apiSecret: "SECRET-MARKER", passphrase: "PASS-MARKER" })).status, 200);
  const response = await f.route.GET(new Request(`${origin}/private/api/credentials`));
  assert.equal(response.status, 200);
  const text = await response.text();
  for (const marker of ["KEY-MARKER", "SECRET-MARKER", "PASS-MARKER", f.rows()[0].ciphertext, f.rows()[0].iv]) {
    assert.ok(!text.includes(marker), `response leaked ${marker.slice(0, 8)}`);
  }
  const body = JSON.parse(text);
  assert.deepEqual(body.sources.filter((source) => source.configured).map((source) => source.id), ["okx-global"]);
  for (const source of body.sources) {
    assert.deepEqual(Object.keys(source).sort(), ["configured", "id", "label", "requiresPassphrase", "syncDescription"]);
  }
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
});

test("PUT returns only a confirmation and stores ciphertext, not plaintext; DELETE removes the row", async () => {
  const f = fixture();
  const response = await f.put({ ...valid, apiKey: "PLAIN-KEY-MARKER", apiSecret: "PLAIN-SECRET-MARKER" });
  assert.deepEqual(await response.json(), { saved: true, accountId: "binance-global" });
  const [row] = f.rows();
  assert.ok(!JSON.stringify(row).includes("PLAIN-"));
  assert.ok(!Buffer.from(row.ciphertext, "base64").toString("latin1").includes("PLAIN-"));
  assert.equal(Buffer.from(row.iv, "base64").length, 12);

  const removed = await f.del("binance-global");
  assert.deepEqual(await removed.json(), { deleted: true, accountId: "binance-global" });
  assert.equal(f.rows().length, 0);
  assert.equal((await f.del("not-an-account")).status, 400);
});

test("credentials round trip and the AAD binds ciphertext to user and account", async () => {
  const f = fixture();
  const input = { apiKey: "k", apiSecret: "s", passphrase: "p" };
  await (await f.credentials.prepareSaveCredential(f.db, "user", "okx-global", input)).run();
  assert.deepEqual(await f.credentials.loadCredential(f.db, "user", "okx-global"), input);
  assert.deepEqual((await f.credentials.loadCredentials(f.db, "user"))["okx-global"], input);

  // Re-save to confirm a fresh IV per encryption.
  const first = f.rows()[0];
  await (await f.credentials.prepareSaveCredential(f.db, "user", "okx-global", input)).run();
  assert.notEqual(f.rows()[0].iv, first.iv);

  // Copy the row to another account / another user: decryption must fail.
  const { ciphertext, iv } = f.rows()[0];
  const insert = f.db.sqlite.prepare("INSERT INTO exchange_credentials (user_id, account_id, ciphertext, iv, updated_at) VALUES (?, ?, ?, ?, 'now')");
  insert.run("user", "bitget-global", ciphertext, iv);
  insert.run("other-user", "okx-global", ciphertext, iv);
  await assert.rejects(f.credentials.loadCredential(f.db, "user", "bitget-global"));
  await assert.rejects(f.credentials.loadCredential(f.db, "other-user", "okx-global"));
  assert.deepEqual(await f.credentials.loadCredential(f.db, "user", "okx-global"), input);
});

test("the encryption key must be configured and exactly 32 bytes", async () => {
  const input = { apiKey: "k", apiSecret: "s" };
  for (const [encryptionKey, message] of [
    [undefined, /not configured/],
    ["   ", /not configured/],
    [Buffer.alloc(16).toString("base64"), /32 bytes/],
    [Buffer.alloc(31).toString("base64"), /32 bytes/],
    [Buffer.alloc(33).toString("base64"), /32 bytes/],
    [Buffer.alloc(64).toString("base64"), /32 bytes/],
  ]) {
    const f = fixture({ encryptionKey });
    await assert.rejects(f.credentials.prepareSaveCredential(f.db, "user", "binance-global", input), message);
  }
  const f = fixture({ encryptionKey: ` ${key32} ` });
  await (await f.credentials.prepareSaveCredential(f.db, "user", "binance-global", input)).run();
  assert.deepEqual(await f.credentials.loadCredential(f.db, "user", "binance-global"), { ...input, passphrase: undefined });

  // A different valid key cannot decrypt rows written under the first one.
  f.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  await assert.rejects(f.credentials.loadCredential(f.db, "user", "binance-global"));
});
