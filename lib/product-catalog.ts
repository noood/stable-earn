import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import type { Product } from "./domain";
import type { LiveRate } from "./live-rates";
import { normalizeStoredProductRate } from "./rate-quote";
import { minimumOpportunityApr, productHasComparableApr, productHoldingQualifiesForCatalog, productShouldBeActive } from "./opportunity-policy";
import { resolveProductWithoutApiData } from "./product-status";
import { catalogProductTemplates } from "./catalog-templates";
import { syncDiagnostic } from "./sync-diagnostics";
import { scopedExternalProductAlias } from "./product-identity";
import { platformCapabilityScopeKey } from "./platform-capabilities";
import { normalizeManualTermField, productTypeCanHaveTerm, productTypeForKind } from "./product-kind";

/**
 * The catalogue is user-scoped because authenticated APIs may expose a
 * different product set for every account. A stable identity is matched by
 * exchange/account/asset and the upstream external ID (or adapter fallback);
 * mutable APR, quota and subscription-window fields update the same row.
 * Old verified rows are retained for history. Active API rows are archived
 * only with sufficient evidence under the shared holding/opportunity rules.
 */
type CatalogRow = {
  owner_id: string;
  product_id: string;
  identity_key: string;
  payload: string;
  status: "active" | "archived";
  first_seen_at: string;
  last_seen_at: string;
  archived_at: string | null;
};

type HoldingRow = { product_id: string; amount: number };
type OverrideRow = { product_id: string; purchase_date: string | null };
type HoldingEvidence = { known: boolean; amount: number };

export type ProductCatalogSync = {
  products: Product[];
  rates: LiveRate[];
  /** Maps adapter ids and upstream ids to the account-scoped product id. */
  productIds: Record<string, string>;
  /** API products this complete sync has authoritatively observed at zero. */
  authoritativeZeroProductIds: string[];
  /** Catalog rows omitted from the active dashboard after this sync. */
  archivedProductIds: string[];
  /** Prepared writes are committed with the cache only after an attempt wins. */
  statements: D1PreparedStatement[];
};

export async function loadCatalogRows(db: D1Database, ownerId: string) {
  const result = await db.prepare(`SELECT owner_id, product_id, identity_key,
      payload, status, first_seen_at, last_seen_at, archived_at
      FROM product_catalog WHERE owner_id = ? ORDER BY first_seen_at, product_id`).bind(ownerId).all<CatalogRow>();
  return result.results;
}

export async function loadCatalogProducts(db: D1Database, ownerId: string) {
  const result = await prepareCatalogProductsRead(db, ownerId).all<{ payload: string }>();
  return catalogProductsFromRows(result.results);
}

export function prepareCatalogProductsRead(db: D1Database, ownerId: string) {
  return db.prepare(`SELECT payload FROM product_catalog
    WHERE owner_id = ? AND status = 'active' ORDER BY first_seen_at, product_id`).bind(ownerId);
}

export function catalogProductsFromRows(rows: readonly { payload: string }[]) {
  return rows.flatMap((row) => parseProduct(row.payload).map(resolveProductWithoutApiData));
}

export async function prepareProductCatalogSync(
  db: D1Database,
  ownerId: string,
  incomingRates: LiveRate[],
  freshHoldings: Record<string, number> = {},
  completeAccountIds: readonly string[] = [],
  completeScopeKeys: readonly string[] = [],
  threshold = minimumOpportunityApr,
): Promise<ProductCatalogSync> {
  const [rows, holdingResult, catalogColumns] = await Promise.all([
    loadCatalogRows(db, ownerId),
    db.prepare("SELECT product_id, amount FROM holdings WHERE user_id = ?").bind(ownerId).all<HoldingRow>(),
    db.prepare("PRAGMA table_info(product_catalog)").bind().all<{ name: string }>(),
  ]);
  const hasLegacyCanonicalColumn = catalogColumns.results.some((column) => column.name === "canonical_product_id");
  const overrideResult = await db.prepare("SELECT product_id, purchase_date FROM product_overrides WHERE user_id = ?").bind(ownerId).all<OverrideRow>();
  const now = new Date().toISOString();
  const completeScopes = new Set([...completeAccountIds, ...completeScopeKeys]);
  const persistedHoldings = new Map(holdingResult.results.map((row) => [row.product_id, Number(row.amount)]));
  const purchaseDates = new Map(overrideResult.results.map((row) => [row.product_id, row.purchase_date]));
  const byIdentity = new Map<string, CatalogRow[]>();
  for (const row of rows) {
    const candidates = byIdentity.get(row.identity_key) ?? [];
    candidates.push(row);
    byIdentity.set(row.identity_key, candidates);
  }
  const planned = new Map<string, { product: Product | undefined; status: "active" | "archived" }>(rows.map((row) => [row.product_id, {
    product: parseProduct(row.payload)[0],
    status: row.status,
  }]));
  const productIds: Record<string, string> = {};
  const transformedRates: LiveRate[] = [];
  const statements: D1PreparedStatement[] = [];
  const authoritativeZeroProductIds = new Set<string>();
  // Pre-0012 databases may still expose the old column. Current databases use
  // identity_key; this branch only keeps the deployment compatible while old
  // schemas are being retired.
  const selectedByIdentity = new Map<string, Set<string>>();
  const selectedLegacyRows = new Set<string>();
  const normalizedIncomingRates = deduplicateRates(incomingRates);
  const incomingIdentityKeys = new Set(normalizedIncomingRates.flatMap((rate) => {
    const identityKey = rate.identityKey ?? rate.canonicalProductId ?? rate.productId;
    return rate.legacyIdentityKey ? [identityKey, rate.legacyIdentityKey] : [identityKey];
  }));
  const incomingCanonicalIds = incomingIdentityKeys;

  for (const rate of normalizedIncomingRates.filter((candidate) => rateHasKnownApr(candidate)
    || candidate.productVariant !== undefined
    || hasPositiveFreshHolding(candidate, freshHoldings)
    || byIdentity.has(candidate.identityKey ?? candidate.canonicalProductId ?? candidate.productId))) {
    const identityKey = rate.identityKey ?? rate.canonicalProductId ?? rate.productId;
    const canonicalProductId = identityKey;
    const seed = catalogProductTemplates.find((product) => product.id === canonicalProductId);
    const selectedForIdentity = selectedByIdentity.get(identityKey) ?? new Set<string>();
    const currentIdentityCandidates = (byIdentity.get(identityKey) ?? [])
      .filter((row) => !selectedForIdentity.has(row.product_id));
    const legacyIdentityCandidates = rate.legacyIdentityKey
      ? rows.filter((row) => row.identity_key === rate.legacyIdentityKey
        && !selectedLegacyRows.has(row.product_id)
        && parseProduct(row.payload)[0]?.termDays === rate.termDays)
      : [];
    const identityCandidates = [...new Map(
      [...currentIdentityCandidates, ...legacyIdentityCandidates].map((row) => [row.product_id, row]),
    ).values()];
    const current = preferredCatalogRow(identityCandidates, persistedHoldings, purchaseDates)
      ?? (seed && !selectedForIdentity.has(seed.id) ? rows.find((row) => row.product_id === seed.id && row.identity_key === seed.identityKey) : undefined);
    const selectedCurrent = current;
    const id = selectedCurrent?.product_id ?? catalogProductId(canonicalProductId, identityKey);
    if (selectedCurrent && selectedCurrent.identity_key !== identityKey) selectedLegacyRows.add(selectedCurrent.product_id);
    const selectedBase = seed ?? (selectedCurrent ? parseProduct(selectedCurrent.payload)[0] : undefined);
    const base = restoreCachedCapacity(selectedBase, identityCandidates) ?? productTemplateFromRate(rate, id, identityKey);
    if (!base) continue;

    const product = productFromRate(base, rate, id, identityKey);
    const evidence = holdingEvidence(product, rate, id, freshHoldings, persistedHoldings, completeScopes);
    if (product.holdingDataMode === "api" && evidence.known && evidence.amount === 0) {
      authoritativeZeroProductIds.add(id);
    }
    const alreadyActive = selectedCurrent?.status === "active";
    const active = productShouldBeActive(product, evidence, alreadyActive, threshold)
      || (alreadyActive && product.productDataMode === "api" && product.rateCoverage === "unavailable");
    mapProductIds(productIds, rate, canonicalProductId, identityKey, id);

    const selected = selectedByIdentity.get(identityKey) ?? new Set<string>();
    selected.add(id);
    selectedByIdentity.set(identityKey, selected);

    if (selectedCurrent) {
      planned.set(id, { product, status: active ? "active" : "archived" });
      statements.push(updateCatalogStatement(db, ownerId, selectedCurrent, product, canonicalProductId, active, now, hasLegacyCanonicalColumn));
    } else if (active) {
      planned.set(id, { product, status: "active" });
      statements.push(insertCatalogStatement(db, ownerId, product, canonicalProductId, identityKey, now, hasLegacyCanonicalColumn));
    }
    if (active) transformedRates.push({ ...rate, productId: id, canonicalProductId });
  }

  // A product omitted from the latest list is not a new identity. Existing
  // rows are archived only when a complete holding snapshot proves they are
  // empty and another row now represents the same stable identity.
  for (const [canonicalProductId, selectedIds] of selectedByIdentity) {
    for (const row of rows.filter((candidate) => candidate.status === "active"
      && candidate.identity_key === canonicalProductId
      && !selectedIds.has(candidate.product_id))) {
      const product = parseProduct(row.payload)[0];
      if (!product) continue;
      const selectedForIdentity = selectedIds.has(row.product_id)
        ? row
        : preferredCatalogRow(byIdentity.get(row.identity_key) ?? [], persistedHoldings, purchaseDates);
      // Once a stable identity has a selected active row, duplicate active
      // duplicate rows from older identity schemes must not remain visible.
      if (selectedForIdentity && selectedForIdentity.product_id !== row.product_id
        && selectedForIdentity.status === "active"
        && (persistedHoldings.get(row.product_id) ?? 0) <= 0) {
        planned.set(row.product_id, { product, status: "archived" });
        statements.push(archiveCatalogStatement(db, ownerId, row.product_id, now));
        continue;
      }
      const evidence = existingHoldingEvidence(product, row, freshHoldings, persistedHoldings, completeScopes);
      if (!evidence.known || evidence.amount > 0) continue;
      if (product.holdingDataMode === "api" && evidence.amount === 0) authoritativeZeroProductIds.add(row.product_id);
      planned.set(row.product_id, { product, status: "archived" });
      statements.push(archiveCatalogStatement(db, ownerId, row.product_id, now));
    }
  }

  // A complete account snapshot is authoritative for API products that
  // disappeared from both the product list and the position response. Archive
  // only when the stable identity is absent and the holding is explicitly
  // known to be zero. Partial/failed accounts and positive holdings remain.
  for (const row of rows.filter((candidate) => candidate.status === "active")) {
    const product = parseProduct(row.payload)[0];
    if (!product || product.productDataMode !== "api" || !isCatalogScopeComplete(product, completeScopes)) continue;
    if (incomingIdentityKeys.has(row.identity_key) || incomingCanonicalIds.has(row.identity_key)) continue;
    const evidence = existingHoldingEvidence(product, row, freshHoldings, persistedHoldings, completeScopes);
    if (!evidence.known || evidence.amount > 0) continue;
    if (product.holdingDataMode === "api" && evidence.amount === 0) authoritativeZeroProductIds.add(row.product_id);
    planned.set(row.product_id, { product, status: "archived" });
    statements.push(archiveCatalogStatement(db, ownerId, row.product_id, now));
  }

  // Some account APIs return holdings without product-rate rows. A positive
  // holding can activate a manual-information shell; an API-information
  // template still cannot enter without a verified APR.
  for (const [sourceId, rawAmount] of Object.entries(freshHoldings)) {
    if (productIds[sourceId]) continue;
    const amount = Number(rawAmount);
    const current = resolveExistingRow(rows, sourceId);
    const seed = catalogProductTemplates.find((product) => product.id === sourceId);
    const base = current ? parseProduct(current.payload)[0] : seed;
    if (!base || !Number.isFinite(amount)
      || (base.productDataMode === "api"
        && (base.source.kind !== "live" || !productHasComparableApr(base))
        && !productHoldingQualifiesForCatalog(base, amount))) continue;
    // A zero balance alone must not turn a normalization template into a
    // user-visible manual product. Positive holdings still need a row so the
    // user can complete product fields that the account API does not expose.
    if (base.productDataMode === "manual" && amount <= 0) continue;
    const id = current?.product_id ?? base.id;
    const product = { ...base, id };
    const active = productShouldBeActive(product, { known: true, amount }, current?.status === "active", threshold);
    productIds[sourceId] = id;
    productIds[product.identityKey] = id;
    if (product.externalProductId) productIds[product.externalProductId] = id;
    if (current) {
      if (current.status !== (active ? "active" : "archived")) {
        planned.set(id, { product, status: active ? "active" : "archived" });
        statements.push(active
          ? reactivateCatalogStatement(db, ownerId, id, now)
          : archiveCatalogStatement(db, ownerId, id, now));
      }
    } else if (active) {
      planned.set(id, { product, status: "active" });
      statements.push(insertCatalogStatement(db, ownerId, product, base.id, product.identityKey, now, hasLegacyCanonicalColumn));
    }
  }

  const products = [...planned.values()]
    .flatMap((entry) => entry.status === "active" && entry.product ? [resolveProductWithoutApiData(entry.product)] : [])
    .sort((left, right) => left.id.localeCompare(right.id));
  syncDiagnostic("binance_catalog_decisions", {
    completeAccounts: [...completeScopes].filter((scope) => scope === "binance-global" || scope === "binance-bahrain"),
    completeScopes: [...completeScopes].filter((scope) => scope.startsWith("binance-")),
  });
  const archivedProductIds = [...planned.entries()]
    .filter(([, entry]) => entry.status === "archived")
    .map(([productId]) => productId);
  return {
    products,
    rates: transformedRates,
    productIds,
    authoritativeZeroProductIds: [...authoritativeZeroProductIds],
    archivedProductIds,
    statements,
  };
}

export async function resolveCatalogProductIds(db: D1Database, ownerId: string) {
  const [rows, holdingResult, overrideResult, aliasResult] = await Promise.all([
    loadCatalogRows(db, ownerId),
    db.prepare("SELECT product_id, amount FROM holdings WHERE user_id = ?").bind(ownerId).all<HoldingRow>(),
    db.prepare("SELECT product_id, purchase_date FROM product_overrides WHERE user_id = ?").bind(ownerId).all<OverrideRow>(),
    db.prepare("SELECT alias, product_id FROM product_identity_aliases WHERE owner_id = ?").bind(ownerId).all<{ alias: string; product_id: string }>(),
  ]);
  const persistedHoldings = new Map(holdingResult.results.map((row) => [row.product_id, Number(row.amount)]));
  const purchaseDates = new Map(overrideResult.results.map((row) => [row.product_id, row.purchase_date]));
  const byIdentity = new Map<string, CatalogRow[]>();
  for (const row of rows) {
    const candidates = byIdentity.get(row.identity_key) ?? [];
    candidates.push(row);
    byIdentity.set(row.identity_key, candidates);
  }
  const map: Record<string, string> = {};
  for (const candidates of byIdentity.values()) {
    const preferred = preferredCatalogRow(candidates, persistedHoldings, purchaseDates);
    if (!preferred) continue;
    for (const row of candidates) {
      if (row.status === "active") map[row.product_id] = preferred.product_id;
    }
    map[preferred.identity_key] = preferred.product_id;
    const product = parseProduct(preferred.payload)[0];
    if (product?.externalProductId) {
      map[product.externalProductId] = preferred.product_id;
      map[scopedExternalProductAlias(product.accountId, product.asset, product.externalProductId)] = preferred.product_id;
    }
  }
  for (const row of aliasResult.results) map[row.alias] = row.product_id;
  return map;
}

export async function resolveCatalogProductAccounts(db: D1Database, ownerId: string) {
  const rows = await loadCatalogRows(db, ownerId);
  return Object.fromEntries(rows.flatMap((row) => {
    const product = parseProduct(row.payload)[0];
    return product ? [[row.product_id, product.accountId] as const] : [];
  }));
}

/**
 * Removing an account key removes all API products for that account from the
 * active dashboard. Catalog, holding, and history records
 * remain stored so reconnecting the account can restore the products.
 */
export function prepareArchiveApiCatalogProducts(
  db: D1Database,
  ownerId: string,
  accountId: string,
) {
  const archivedAt = new Date().toISOString();
  return db.prepare(`UPDATE product_catalog
      SET status = 'archived', archived_at = ?, last_seen_at = ?
      WHERE owner_id = ?
        AND status = 'active'
        AND json_valid(payload)
        AND json_extract(payload, '$.accountId') = ?
        AND (json_extract(payload, '$.productDataMode') = 'api'
          OR json_extract(payload, '$.holdingDataMode') = 'api')`)
    .bind(archivedAt, archivedAt, ownerId, accountId);
}

function holdingEvidence(
  product: Product,
  rate: LiveRate,
  id: string,
  fresh: Record<string, number>,
  persisted: Map<string, number>,
  completeScopes: Set<string>,
): HoldingEvidence {
  const scopedAlias = rate.catalog?.accountId && rate.catalog.asset && rate.externalProductId
    ? scopedExternalProductAlias(rate.catalog.accountId, rate.catalog.asset, rate.externalProductId)
    : undefined;
  const freshValue = firstHolding(fresh, [id, rate.productId, scopedAlias, rate.externalProductId, rate.identityKey]);
  if (freshValue !== undefined) return { known: true, amount: freshValue };
  if (isCatalogScopeComplete(product, completeScopes)) return { known: true, amount: 0 };
  if (product.holdingDataMode === "manual") {
    const persistedValue = persisted.get(id);
    if (persistedValue !== undefined) return { known: true, amount: persistedValue };
    return { known: true, amount: 0 };
  }
  // A persisted API amount belongs to the last successful snapshot. When the
  // current account read is partial, treating that value as fresh zero can
  // archive an existing product after an APR change.
  return { known: false, amount: 0 };
}

function existingHoldingEvidence(
  product: Product,
  row: CatalogRow,
  fresh: Record<string, number>,
  persisted: Map<string, number>,
  completeScopes: Set<string>,
): HoldingEvidence {
  const freshValue = firstHolding(fresh, [row.product_id, row.identity_key, product.externalProductId]);
  if (freshValue !== undefined) return { known: true, amount: freshValue };
  if (isCatalogScopeComplete(product, completeScopes)) return { known: true, amount: 0 };
  if (product.holdingDataMode === "manual") {
    const persistedValue = persisted.get(row.product_id);
    if (persistedValue !== undefined) return { known: true, amount: persistedValue };
    return { known: true, amount: 0 };
  }
  return { known: false, amount: 0 };
}

function isCatalogScopeComplete(product: Product, completeScopes: Set<string>) {
  return completeScopes.has(product.accountId)
    || completeScopes.has(platformCapabilityScopeKey(product.accountId, product.asset, product.productType));
}

function firstHolding(values: Record<string, number>, ids: Array<string | undefined>) {
  for (const id of ids) {
    if (!id || !Object.prototype.hasOwnProperty.call(values, id)) continue;
    const amount = Number(values[id]);
    if (Number.isFinite(amount)) return amount;
  }
  return undefined;
}

function preferredCatalogRow(
  rows: CatalogRow[],
  persistedHoldings: Map<string, number>,
  purchaseDates: Map<string, string | null>,
) {
  return [...rows].sort((left, right) => {
    const leftActive = left.status === "active" ? 1 : 0;
    const rightActive = right.status === "active" ? 1 : 0;
    if (leftActive !== rightActive) return rightActive - leftActive;
    const leftHolding = (persistedHoldings.get(left.product_id) ?? 0) > 0 ? 1 : 0;
    const rightHolding = (persistedHoldings.get(right.product_id) ?? 0) > 0 ? 1 : 0;
    if (leftHolding !== rightHolding) return rightHolding - leftHolding;
    const leftPurchased = purchaseDates.get(left.product_id) ? 1 : 0;
    const rightPurchased = purchaseDates.get(right.product_id) ? 1 : 0;
    if (leftPurchased !== rightPurchased) return rightPurchased - leftPurchased;
    return left.first_seen_at.localeCompare(right.first_seen_at) || left.product_id.localeCompare(right.product_id);
  })[0];
}

/**
 * A one-time identity merge may keep the row carrying the user's holding,
 * while an archived duplicate still has the last known quota. Reuse that
 * finite quota as cache data instead of exposing a false "limit pending" state.
 */
function restoreCachedCapacity(base: Product | undefined, candidates: CatalogRow[]) {
  if (!base) return undefined;
  const currentMax = base.tiers[0]?.max;
  if (base.tiers[0]?.maxStatus === "unlimited") return base;
  if (currentMax !== null && currentMax !== undefined && Number.isFinite(currentMax)) return base;
  const cached = candidates
    .map((row) => parseProduct(row.payload)[0])
    .filter((product): product is Product => Boolean(product))
    .map((product) => ({ product, max: product.tiers[0]?.max }))
    .filter(({ max }) => max !== null && max !== undefined && Number.isFinite(max) && max > 0)
    .sort((left, right) => Number(right.max) - Number(left.max))[0];
  if (!cached) return base;
  return {
    ...base,
    tiers: base.tiers.map((tier, index) => index === 0 && tier.max === null
      ? { ...tier, max: cached.max! }
      : tier),
    rateCoverage: base.rateCoverage === "base_only" ? "complete" : base.rateCoverage,
    capacitySource: "cache" as const,
    capacityFetchedAt: cached.product.capacityFetchedAt ?? cached.product.source.fetchedAt,
  };
}

function resolveExistingRow(rows: CatalogRow[], sourceId: string) {
  return rows.find((row) => row.product_id === sourceId)
    ?? rows.find((row) => row.identity_key === sourceId)
    ?? rows.find((row) => parseProduct(row.payload)[0]?.externalProductId === sourceId)
    ?? rows.find((row) => row.identity_key === sourceId);
}

function mapProductIds(map: Record<string, string>, rate: LiveRate, canonical: string, identity: string, id: string) {
  for (const key of [id, rate.productId, canonical, identity, rate.externalProductId]) {
    if (key) map[key] = id;
  }
  if (rate.externalProductId && rate.catalog?.accountId && rate.catalog.asset) {
    map[scopedExternalProductAlias(rate.catalog.accountId, rate.catalog.asset, rate.externalProductId)] = id;
  }
}

function deduplicateRates(rates: LiveRate[]) {
  const byIdentity = new Map<string, LiveRate>();
  for (const rate of rates) {
    const canonical = rate.canonicalProductId ?? rate.productId;
    const identity = rate.identityKey ?? canonical;
    const previous = byIdentity.get(identity);
    // Prefer the richer product-list response over a position-only fallback.
    // Both responses describe the same stable product identity.
    if (!previous || liveRateScore(rate) > liveRateScore(previous)) byIdentity.set(identity, rate);
  }
  return [...byIdentity.values()];
}

function liveRateScore(rate: LiveRate) {
  return Number(Boolean(rate.tiers?.some((tier) => tier.max !== null)))
    + Number(Boolean(rate.minimumAmount !== undefined))
    + Number(rate.rateCoverage === "complete")
    + Number(Boolean(rate.subscriptionStartsAt || rate.subscriptionEndsAt));
}

function rateHasKnownApr(rate: LiveRate) {
  return rate.productDataMode !== "manual" && rate.rateCoverage !== "unavailable" && Number.isFinite(rate.apr);
}

function hasPositiveFreshHolding(rate: LiveRate, holdings: Record<string, number>) {
  const keys = [rate.productId, rate.canonicalProductId, rate.identityKey];
  if (rate.catalog?.accountId && rate.catalog.asset && rate.externalProductId) {
    keys.push(scopedExternalProductAlias(rate.catalog.accountId, rate.catalog.asset, rate.externalProductId));
  } else {
    keys.push(rate.externalProductId);
  }
  return keys
    .some((key) => key !== undefined && Number.isFinite(Number(holdings[key])) && Number(holdings[key]) > 0);
}

function updateCatalogStatement(
  db: D1Database,
  ownerId: string,
  row: CatalogRow,
  product: Product,
  _canonicalProductId: string,
  active: boolean,
  now: string,
  hasLegacyCanonicalColumn: boolean,
) {
  const query = hasLegacyCanonicalColumn
    ? `UPDATE product_catalog SET canonical_product_id = ?, identity_key = ?, payload = ?,
        status = ?, last_seen_at = ?, archived_at = ? WHERE owner_id = ? AND product_id = ?`
    : `UPDATE product_catalog SET identity_key = ?, payload = ?,
        status = ?, last_seen_at = ?, archived_at = ? WHERE owner_id = ? AND product_id = ?`;
  const values = hasLegacyCanonicalColumn
    ? [product.identityKey, product.identityKey, JSON.stringify(product), active ? "active" : "archived", now, active ? null : now, ownerId, row.product_id]
    : [product.identityKey, JSON.stringify(product), active ? "active" : "archived", now, active ? null : now, ownerId, row.product_id];
  return db.prepare(query).bind(...values);
}

function insertCatalogStatement(
  db: D1Database,
  ownerId: string,
  product: Product,
  _canonicalProductId: string,
  identityKey: string,
  now: string,
  hasLegacyCanonicalColumn: boolean,
) {
  const query = hasLegacyCanonicalColumn
    ? `INSERT INTO product_catalog
        (owner_id, product_id, canonical_product_id, identity_key, payload, status, first_seen_at, last_seen_at, archived_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL)
      ON CONFLICT(owner_id, product_id) DO UPDATE SET
        canonical_product_id = excluded.canonical_product_id, identity_key = excluded.identity_key,
        payload = excluded.payload,
        last_seen_at = excluded.last_seen_at, status = 'active', archived_at = NULL`
    : `INSERT INTO product_catalog
        (owner_id, product_id, identity_key, payload, status, first_seen_at, last_seen_at, archived_at)
      VALUES (?, ?, ?, ?, 'active', ?, ?, NULL)
      ON CONFLICT(owner_id, product_id) DO UPDATE SET
        identity_key = excluded.identity_key, payload = excluded.payload, last_seen_at = excluded.last_seen_at,
        status = 'active', archived_at = NULL`;
  const values = hasLegacyCanonicalColumn
    ? [ownerId, product.id, identityKey, identityKey, JSON.stringify(product), now, now]
    : [ownerId, product.id, identityKey, JSON.stringify(product), now, now];
  return db.prepare(query).bind(...values);
}

function archiveCatalogStatement(db: D1Database, ownerId: string, productId: string, now: string) {
  return db.prepare(`UPDATE product_catalog SET status = 'archived', archived_at = ?, last_seen_at = ?
      WHERE owner_id = ? AND product_id = ?`).bind(now, now, ownerId, productId);
}

function reactivateCatalogStatement(db: D1Database, ownerId: string, productId: string, now: string) {
  return db.prepare(`UPDATE product_catalog SET status = 'active', archived_at = NULL, last_seen_at = ?
      WHERE owner_id = ? AND product_id = ?`).bind(now, ownerId, productId);
}

function productFromRate(base: Product, rate: LiveRate, id: string, identityKey: string): Product {
  let normalizedBase = base;
  if (rate.catalog && rate.productDataMode === "manual") {
    const manualBase = Object.fromEntries(
      Object.entries(base).filter(([key]) => key !== "apiAccess"),
    ) as Product;
    normalizedBase = {
      ...manualBase,
      productDataMode: "manual",
      holdingDataMode: rate.catalog.holdingDataMode,
    } as Product;
  } else if (rate.catalog) {
    normalizedBase = {
      ...base,
      productDataMode: "api",
      apiAccess: rate.catalog.apiAccess,
      holdingDataMode: rate.catalog.holdingDataMode,
    } as Product;
  }
  const tiers = rate.tiers?.length
    ? rate.tiers.map((tier, index) => {
      const previous = base.tiers[index];
      const preserveKnownCapacity = rate.capacitySource === "cache"
        && tier.max === null
        && tier.maxStatus !== "unlimited"
        && previous?.max !== null
        && previous?.max !== undefined;
      return { ...tier, max: preserveKnownCapacity ? previous.max : tier.max, id: `${id}-tier-${index}` };
    })
    : base.tiers.map((tier, index) => rate.tierAprs?.[index] !== undefined
      ? { ...tier, id: `${id}-tier-${index}`, apr: rate.tierAprs[index] }
      : index === 0 ? { ...tier, id: `${id}-tier-${index}`, apr: rate.apr } : { ...tier, id: `${id}-tier-${index}` });
  const capacityKnown = Boolean(tiers[0] && (
    (tiers[0].max !== null && tiers[0].max !== undefined && Number.isFinite(tiers[0].max))
    || (tiers[0].max === null && tiers[0].maxStatus === "unlimited")
  ));
  const rateHasKnownCapacity = Boolean(rate.tiers?.some((tier) => (
    (tier.max !== null && Number.isFinite(tier.max))
    || (tier.max === null && tier.maxStatus === "unlimited")
  )));
  const capacitySource = rate.capacitySource === "cache"
    ? capacityKnown ? "cache" : undefined
    : rate.capacitySource === "live"
      ? "live"
      : rateHasKnownCapacity
        ? "live"
        : capacityKnown ? base.capacitySource : undefined;
  const productType = rate.productType ?? (rate.manualKind ? productTypeForKind(rate.manualKind) : base.productType);
  const manualKind = rate.manualKind ?? base.manualKind;
  const productTypeStatus = rate.productTypeStatus
    ?? (rate.productType || rate.manualKind ? "known" : base.productTypeStatus);
  const manualFields = normalizeManualTermField({
    ...base,
    productType,
    manualKind,
    productTypeStatus,
    manualFields: rate.manualFields ?? base.manualFields,
  }).manualFields;
  return {
    ...normalizedBase,
    id,
    name: rate.name ?? base.name,
    productType,
    manualKind,
    productTypeStatus,
    termDays: rate.clearedProductFields?.includes("termDays") ? undefined : rate.termDays ?? base.termDays,
    termMonths: rate.termMonths ?? base.termMonths,
    rateUnit: rate.rateUnit ?? base.rateUnit,
    holdingRateStatus: rate.holdingRateStatus ?? base.holdingRateStatus,
    productVariant: rate.productVariant ?? base.productVariant,
    minimumAmount: rate.minimumAmount ?? base.minimumAmount,
    subscriptionStartsAt: rate.subscriptionStartsAt ?? base.subscriptionStartsAt,
    subscriptionEndsAt: rate.clearedProductFields?.includes("subscriptionEndsAt") ? undefined : rate.subscriptionEndsAt ?? base.subscriptionEndsAt,
    availability: rate.availability ?? base.availability,
    eligibilityRequired: rate.eligibilityRequired ?? base.eligibilityRequired,
    eligibilityLabel: rate.eligibilityLabel ?? base.eligibilityLabel,
    eligibilityStatus: rate.eligibilityStatus ?? base.eligibilityStatus,
    manualFields,
    externalProductId: rate.externalProductId ?? base.externalProductId,
    identityKey,
    tiers,
    rateCoverage: rate.rateCoverage === "base_only" && capacityKnown
      && rate.aprStatus !== "unavailable" && rate.capacityStatus !== "unavailable" && rate.tierStructureStatus !== "incomplete"
      ? "complete"
      : rate.rateCoverage ?? (rate.tiers ? "complete" : base.rateCoverage),
    aprStatus: rate.aprStatus,
    capacityStatus: rate.capacityStatus,
    tierStructureStatus: rate.tierStructureStatus,
    // A cache source is truthful only when the cached tier actually supplied
    // a finite limit. If both the live response and cache lack the limit,
    // keep the product as base_only without claiming that a quota was cached.
    capacitySource,
    capacityFetchedAt: capacitySource === "cache"
      ? rate.capacityFetchedAt ?? base.capacityFetchedAt ?? (base.source.kind === "live" ? base.source.fetchedAt : undefined)
      : capacitySource === "live" ? rate.capacityFetchedAt ?? rate.fetchedAt : undefined,
    aprSource: rate.aprSource,
    aprFetchedAt: rate.aprSource === "cache" ? rate.aprFetchedAt ?? rate.fetchedAt : undefined,
    source: rate.productDataMode === "manual"
      ? { kind: "manual", label: rate.sourceLabel }
      : { kind: "live", label: rate.sourceLabel, fetchedAt: rate.fetchedAt },
  };
}

function productTemplateFromRate(rate: LiveRate, id: string, identityKey: string): Product | undefined {
  const catalog = rate.catalog;
  if (!catalog) return undefined;
  const manualProduct = rate.productDataMode === "manual";
  const tiers = rate.tiers?.length
    ? rate.tiers.map((tier, index) => ({ ...tier, id: `${id}-tier-${index}` }))
    : [{ id: `${id}-tier-0`, min: 0, max: null, apr: manualProduct ? 0 : rate.apr }];
  const productType = rate.productType ?? (rate.manualKind ? productTypeForKind(rate.manualKind) : "flexible");
  const productTypeStatus = rate.productTypeStatus
    ?? (rate.productType || rate.manualKind ? "known" : "unavailable");
  const manualFields = productTypeCanHaveTerm({ productType, manualKind: rate.manualKind, productTypeStatus })
    ? rate.manualFields
    : undefined;
  return {
    id,
    accountId: catalog.accountId,
    exchange: catalog.exchange,
    region: catalog.region,
    asset: catalog.asset,
    name: rate.name ?? "API 产品",
    productDataMode: manualProduct ? "manual" : "api",
    ...(!manualProduct ? { apiAccess: catalog.apiAccess } : {}),
    holdingDataMode: catalog.holdingDataMode,
    productType,
    manualKind: rate.manualKind,
    productTypeStatus,
    termDays: rate.termDays,
    termMonths: rate.termMonths,
    rateUnit: rate.rateUnit,
    holdingRateStatus: rate.holdingRateStatus,
    productVariant: rate.productVariant,
    minimumAmount: rate.minimumAmount,
    subscriptionStartsAt: rate.subscriptionStartsAt,
    subscriptionEndsAt: rate.subscriptionEndsAt,
    availability: rate.availability,
    eligibilityRequired: rate.eligibilityRequired,
    eligibilityLabel: rate.eligibilityLabel,
    eligibilityStatus: rate.eligibilityStatus,
    manualFields,
    tiers,
    source: manualProduct
      ? { kind: "manual", label: rate.sourceLabel }
      : { kind: "live", label: rate.sourceLabel, fetchedAt: rate.fetchedAt },
    rateCoverage: rate.rateCoverage ?? (rate.tiers ? "complete" : "base_only"),
    aprStatus: rate.aprStatus,
    capacityStatus: rate.capacityStatus,
    tierStructureStatus: rate.tierStructureStatus,
    capacitySource: rate.capacitySource ?? (rate.tiers?.some((tier) => tier.max !== null || tier.maxStatus === "unlimited") ? "live" : undefined),
    capacityFetchedAt: rate.capacityFetchedAt,
    aprSource: rate.aprSource,
    aprFetchedAt: rate.aprSource === "cache" ? rate.aprFetchedAt ?? rate.fetchedAt : undefined,
    externalProductId: rate.externalProductId,
    identityKey,
  } as Product;
}

function parseProduct(payload: string) {
  try {
    const raw = JSON.parse(payload) as Record<string, unknown>;
    if (!raw || typeof raw.id !== "string" || typeof raw.identityKey !== "string") return [];
    delete raw.identityFingerprint;
    const value = raw as unknown as Product;
    const compatibilityTemplate = catalogProductTemplates.find((product) => product.id === value.id);
    const normalized = value.productTypeStatus || !compatibilityTemplate?.productTypeStatus
      ? value
      : { ...value, productTypeStatus: compatibilityTemplate.productTypeStatus };
    if (raw.productDataMode === "api" || raw.productDataMode === "manual") return [normalizeManualTermField(normalizeStoredProductRate(normalized))];
    // Rows created before productDataMode was introduced were system catalog
    // entries. Preserve their intended behavior without requiring a second
    // destructive migration: live/private sources are API-managed; the rest
    // remain editable manual products.
    const sourceKind = typeof raw.source === "object" && raw.source !== null
      ? (raw.source as { kind?: unknown }).kind
      : undefined;
    const apiManaged = sourceKind === "live" || sourceKind === "private";
    if (apiManaged) {
      const apiAccess = raw.apiAccess === "public" ? "public" : "authenticated";
      return [normalizeManualTermField(normalizeStoredProductRate({ ...normalized, productDataMode: "api", apiAccess } as Product))];
    }
    return [normalizeManualTermField({ ...normalized, productDataMode: "manual" } as Product)];
  } catch {
    return [];
  }
}

function catalogProductId(canonicalProductId: string, identityKey: string) {
  // Preserve the prior null-fingerprint hash input so new IDs remain stable
  // across removal of the unused optional fingerprint field.
  const value = `${canonicalProductId}|${identityKey}|`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const slug = canonicalProductId.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 40);
  return `api-${slug}-${(hash >>> 0).toString(36)}`;
}
