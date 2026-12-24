import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

const load = moduleLoader();
const { prepareArchiveApiCatalogProducts, prepareProductCatalogSync, resolveCatalogProductIds } = load("@/lib/product-catalog");

test("an existing API product keeps its row and marks APR unavailable after a complete field-empty response", async () => {
  const db = sqliteDb();
  const product = load("@/lib/local-preview").localPrivateProductsPreview().products
    .find((item) => item.id === "bn-g-usdt");
  assert.ok(product);
  const now = "2026-10-06T00:00:00.000Z";
  db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`)
    .run("user", product.id, product.identityKey, product.identityKey, JSON.stringify(product), now, now);
  const result = await prepareProductCatalogSync(db, "user", [{
    productId: product.identityKey, identityKey: product.identityKey,
    externalProductId: product.externalProductId, apr: 0, tiers: [], rateCoverage: "unavailable",
    fetchedAt: now, sourceLabel: "Binance API", productType: product.productType,
    catalog: { accountId: product.accountId, exchange: product.exchange, region: product.region,
      asset: product.asset, holdingDataMode: "api", apiAccess: "authenticated" },
  }], { [product.identityKey]: 0 });
  const kept = result.products.find((item) => item.id === product.id);
  assert.ok(kept);
  assert.equal(kept.rateCoverage, "unavailable");
  assert.equal(kept.productDataMode, "api");
});

test("an unknown OKX type drops a stale manual-term marker from the catalog and sync cache product", async () => {
  const db = sqliteDb();
  const product = load("@/lib/catalog-templates").catalogProductTemplates.find((item) => item.id === "okx-usdc");
  assert.ok(product);
  const now = "2026-10-10T00:00:00.000Z";
  const staleProduct = { ...product, manualFields: { termDays: true } };
  db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`)
    .run("user", product.id, product.identityKey, product.identityKey, JSON.stringify(staleProduct), now, now);

  const result = await prepareProductCatalogSync(db, "user", [{
    productId: product.identityKey,
    identityKey: product.identityKey,
    productDataMode: "manual",
    name: product.name,
    apr: 0,
    tiers: product.tiers,
    rateCoverage: "unavailable",
    fetchedAt: now,
    sourceLabel: "OKX 账户 API",
    productTypeStatus: "missing",
    catalog: { accountId: product.accountId, exchange: product.exchange, region: product.region,
      asset: product.asset, holdingDataMode: "api" },
  }], { [product.id]: 100 });

  const cleaned = result.products.find((item) => item.id === product.id);
  assert.ok(cleaned);
  assert.equal(cleaned.productTypeStatus, "missing");
  assert.equal(cleaned.manualFields, undefined);
  await db.batch(result.statements);
  const stored = JSON.parse(db.sqlite.prepare("SELECT payload FROM product_catalog WHERE product_id = ?").get(product.id).payload);
  assert.equal(stored.manualFields, undefined);
});

test("an active API product is retained when a partial APR schedule cannot prove it is below the threshold", async () => {
  const db = sqliteDb();
  const product = load("@/lib/local-preview").localPrivateProductsPreview().products
    .find((item) => item.id === "bn-g-usdt");
  assert.ok(product);
  const now = "2026-10-06T00:00:00.000Z";
  db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`)
    .run("user", product.id, product.identityKey, product.identityKey, JSON.stringify(product), now, now);

  const result = await prepareProductCatalogSync(db, "user", [{
    productId: product.identityKey,
    identityKey: product.identityKey,
    externalProductId: product.externalProductId,
    apr: 5,
    tiers: [{ min: 0, max: 100, apr: 5 }],
    rateCoverage: "partial",
    fetchedAt: now,
    sourceLabel: "Binance API",
    productType: product.productType,
    catalog: { accountId: product.accountId, exchange: product.exchange, region: product.region,
      asset: product.asset, holdingDataMode: "api", apiAccess: "authenticated" },
  }], { [product.identityKey]: 0 }, [], [`${product.accountId}:${product.asset}:${product.productType}`]);

  assert.ok(result.products.some((item) => item.id === product.id));
  assert.equal(result.products.find((item) => item.id === product.id).rateCoverage, "partial");
});

test("an API holding-only product re-enters the catalog only above the strict 0.01 boundary", async () => {
  const template = load("@/lib/local-preview").localPrivateProductsPreview().products
    .find((item) => item.id === "bn-g-usdt");
  assert.ok(template);
  const now = "2026-10-06T00:00:00.000Z";

  for (const [amount, expectedActive] of [[0.01, false], [0.010000001, true]]) {
    const db = sqliteDb();
    const product = { ...template, source: { kind: "live", label: "API", fetchedAt: now },
      productDataMode: "api", rateCoverage: "unavailable", tiers: [] };
    db.sqlite.prepare(`INSERT INTO product_catalog
      (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at, archived_at)
      VALUES (?, ?, ?, ?, ?, 'archived', ?, ?, ?)`)
      .run("user", product.id, product.identityKey, product.identityKey, JSON.stringify(product), now, now, now);

    const result = await prepareProductCatalogSync(db, "user", [], {
      [product.id]: amount,
    });
    await db.batch(result.statements);

    assert.equal(result.products.some((item) => item.id === product.id), expectedActive, `amount=${amount}`);
    const status = db.sqlite.prepare("SELECT status FROM product_catalog WHERE product_id = ?")
      .get(product.id).status;
    assert.equal(status, expectedActive ? "active" : "archived", `amount=${amount}`);
  }
});

test("a complete supported scope cannot zero or archive an unsupported sibling scope", async () => {
  const { createProductTemplate } = load("@/lib/product-template");
  const db = sqliteDb();
  const now = "2026-10-03T00:00:00.000Z";
  const unsupportedScopeProduct = {
    ...createProductTemplate(
      "bybit-usdgo-flexible-legacy",
      "bybit-global",
      "bybit",
      "global",
      "USDGO",
      "Legacy flexible row",
      [[0, null, 5]],
      { kind: "live", label: "API", fetchedAt: now },
      { productDataMode: "api", apiAccess: "authenticated", holdingDataMode: "api" },
    ),
    externalProductId: "legacy-product",
  };
  db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES ('user', ?, ?, ?, ?, 'active', ?, ?)`)
    .run(unsupportedScopeProduct.id, unsupportedScopeProduct.identityKey, unsupportedScopeProduct.identityKey,
      JSON.stringify(unsupportedScopeProduct), now, now);
  db.sqlite.prepare(`INSERT INTO holdings (user_id, product_id, amount, updated_at)
    VALUES ('user', ?, 42, ?)`)
    .run(unsupportedScopeProduct.id, now);

  const { products, statements } = await prepareProductCatalogSync(
    db,
    "user",
    [],
    {},
    [],
    ["bybit-global:USDT:flexible"],
  );

  assert.deepEqual(products.map((product) => product.id), [unsupportedScopeProduct.id]);
  assert.deepEqual(statements, []);
  assert.equal(db.sqlite.prepare("SELECT status FROM product_catalog WHERE product_id = ?")
    .get(unsupportedScopeProduct.id).status, "active");
  assert.equal(db.sqlite.prepare("SELECT amount FROM holdings WHERE product_id = ?")
    .get(unsupportedScopeProduct.id).amount, 42);
});

test("removing API credentials archives every account API product but preserves its data", async () => {
  const db = sqliteDb();
  const now = "2026-10-03T00:00:00.000Z";
  const insertProduct = db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES ('user', ?, ?, ?, ?, 'active', ?, ?)`);
  const payload = (id) => JSON.stringify({
    id,
    accountId: "binance-global",
    productDataMode: "api",
    apiAccess: "authenticated",
  });
  for (const id of ["known-zero", "unknown", "position-positive", "cached-zero", "cached-positive", "stale-cache-zero"]) {
    insertProduct.run(id, id, id, payload(id), now, now);
  }
  insertProduct.run("other-account", "other-account", "other-account", JSON.stringify({
    id: "other-account", accountId: "binance-bahrain", productDataMode: "api", apiAccess: "authenticated",
  }), now, now);
  insertProduct.run("manual-product", "manual-product", "manual-product", JSON.stringify({
    id: "manual-product", accountId: "binance-global", productDataMode: "manual", apiAccess: "authenticated",
  }), now, now);
  insertProduct.run("mixed-api-holding", "mixed-api-holding", "mixed-api-holding", JSON.stringify({
    id: "mixed-api-holding", accountId: "binance-global", productDataMode: "manual", holdingDataMode: "api",
  }), now, now);
  insertProduct.run("public-product", "public-product", "public-product", JSON.stringify({
    id: "public-product", accountId: "binance-global", productDataMode: "api", apiAccess: "public",
  }), now, now);
  db.sqlite.prepare("INSERT INTO holdings (user_id, product_id, amount, updated_at) VALUES ('user', 'known-zero', 0, ?)").run(now);
  db.sqlite.prepare("INSERT INTO holdings (user_id, product_id, amount, updated_at) VALUES ('user', 'unknown', 25, ?)").run(now);
  db.sqlite.prepare("INSERT INTO holding_positions (user_id, product_id, position_key, amount, source, updated_at) VALUES ('user', 'position-positive', 'position-1', 100, 'api', ?)").run(now);
  db.sqlite.prepare(`INSERT INTO sync_snapshots (owner_id, cache_key, payload, updated_at)
    VALUES ('user', 'private-products', ?, ?)`)
    .run(JSON.stringify({
      holdingUpdates: { "cached-zero": 0, "cached-positive": 20, "stale-cache-zero": 0 },
      holdingFallbacks: { "stale-cache-zero": now },
      holdingPositions: [],
    }), now);

  db.sqlite.prepare(`INSERT INTO product_change_events
    (owner_id, event_id, product_id, change_type, title, observed_at, source, attention)
    VALUES ('user', 'history-1', 'position-positive', 'holding', '持仓变化', ?, '定时刷新', 0)`).run(now);

  await prepareArchiveApiCatalogProducts(db, "user", "binance-global").run();
  const statuses = Object.fromEntries(db.sqlite.prepare("SELECT product_id, status FROM product_catalog ORDER BY product_id").all()
    .map((row) => [row.product_id, row.status]));
  assert.deepEqual(statuses, {
    "known-zero": "archived",
    "cached-zero": "archived",
    "cached-positive": "archived",
    "manual-product": "active",
    "mixed-api-holding": "archived",
    "other-account": "active",
    "position-positive": "archived",
    "public-product": "archived",
    "stale-cache-zero": "archived",
    "unknown": "archived",
  });
  assert.deepEqual(db.sqlite.prepare("SELECT product_id, amount FROM holdings ORDER BY product_id").all().map((row) => ({ ...row })), [
    { product_id: "known-zero", amount: 0 },
    { product_id: "unknown", amount: 25 },
  ]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM holding_positions WHERE product_id = 'position-positive'").get().count, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM product_change_events WHERE event_id = 'history-1'").get().count, 1);
});

test("Binance upstream aliases retain account scope when two accounts reuse one project ID", async () => {
  const { previewProducts } = moduleLoader()("@/lib/preview-fixtures");
  const db = sqliteDb();
  const now = "2026-10-03T00:00:00.000Z";
  const insert = db.sqlite.prepare(`INSERT INTO product_catalog
    (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at)
    VALUES ('user', ?, ?, ?, ?, 'active', ?, ?)`);
  for (const [id, accountId, region] of [
    ["global-row", "binance-global", "global"],
    ["bahrain-row", "binance-bahrain", "bahrain"],
  ]) {
    const identityKey = `${accountId}:USDT:fixed:shared-project`;
    const seed = previewProducts.find((product) => product.accountId === accountId && product.asset === "USDT");
    assert.ok(seed, `expected a preview product for ${accountId}`);
    insert.run(id, identityKey, identityKey, JSON.stringify({
      ...seed,
      id,
      accountId,
      asset: "USDT",
      externalProductId: "shared-project",
      productDataMode: "api",
      apiAccess: "authenticated",
      productType: "fixed",
      region,
    }), now, now);
  }
  const ids = await resolveCatalogProductIds(db, "user");
  assert.equal(ids["api:binance-global:USDT:shared-project"], "global-row");
  assert.equal(ids["api:binance-bahrain:USDT:shared-project"], "bahrain-row");
});

test("a configured APR gate changes API admission and keeps qualifying holdings", async () => {
  const db = sqliteDb();
  const now = "2026-10-06T00:00:00.000Z";
  const rate = (id, asset, productType = "flexible", termDays) => ({
    productId: id, identityKey: id, apr: 5, tiers: [{ min: 0, max: 100, apr: 5 }],
    rateCoverage: "complete", fetchedAt: now, sourceLabel: "Bybit API", productType, termDays,
    catalog: { accountId: "bybit-global", exchange: "bybit", region: "global", asset,
      holdingDataMode: "api", apiAccess: "authenticated" },
  });
  const rates = [
    rate("flex", "USDT"), rate("short", "USDC", "fixed", 7),
    rate("long", "USDGO", "fixed", 8), rate("held-stable", "USDGO", "fixed", 8),
    rate("held-btc", "BTC", "fixed", 8),
  ];
  const holdings = { flex: 0, short: 0, long: 0.01, "held-stable": 0.011, "held-btc": 0.00000001 };
  const byThreshold = (threshold) => prepareProductCatalogSync(db, "user", rates, holdings, [], [], threshold);
  const keys = (result) => result.products.map((product) => product.identityKey).sort();
  assert.deepEqual(keys(await byThreshold()), ["held-btc", "held-stable"]);
  const lowered = await byThreshold(5);
  assert.deepEqual(keys(lowered), ["flex", "held-btc", "held-stable", "short"]);
  await db.batch(lowered.statements);
  assert.deepEqual(keys(await byThreshold(5.01)), ["held-btc", "held-stable"]);
  db.sqlite.close();
});
