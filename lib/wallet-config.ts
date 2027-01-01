import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { BGW_ACCOUNT_ID } from "./integrations/bitget-wallet";
import { COINBASE_LENDING_ACCOUNT_ID } from "./integrations/coinbase-lending";
import { buildNote } from "./private-sync/status";
import type { PrivateProductsPayload } from "./private-sync/types";
import { prepareDailyRefreshMarker, prepareRefreshCommitGuard } from "./refresh-control";
import { loadSyncCache, prepareDeleteSyncCache, privateCacheKey } from "./sync-cache";
import { normalizeWalletAddress } from "./wallet-address";

export { normalizeWalletAddress } from "./wallet-address";

// Only these fixed table names can enter statements. Keep the original Morph schema intact.
const walletSources = {
  [BGW_ACCOUNT_ID]: { table: "wallet_configs", chain: "Morph", prefix: "Bitget Wallet · Morph" },
  [COINBASE_LENDING_ACCOUNT_ID]: { table: "coinbase_lending_wallet_configs", chain: "Base", prefix: "Coinbase Lending · " },
} as const;
type WalletAccountId = keyof typeof walletSources;

export function walletSource(params: URLSearchParams) {
  const accountId = params.size ? params.get("accountId") : BGW_ACCOUNT_ID;
  if (params.size > 1 || (accountId !== BGW_ACCOUNT_ID && accountId !== COINBASE_LENDING_ACCOUNT_ID)) return null;
  return { accountId, chain: walletSources[accountId].chain } as const;
}

export async function loadWalletConfig(db: D1Database, userId: string, accountId: WalletAccountId = BGW_ACCOUNT_ID) {
  const row = await db.prepare(`SELECT address, updated_at FROM ${walletSources[accountId].table} WHERE user_id = ?`)
    .bind(userId).first<{ address: string; updated_at: string }>();
  if (!row) return null;
  const address = normalizeWalletAddress(row.address);
  if (!address) throw new Error("Stored wallet address is invalid");
  return { address, updatedAt: row.updated_at };
}

/** The caller owns the configuration lease; changing wallets must not reuse old balances. */
export async function saveWalletConfig(
  db: D1Database, userId: string, address: string, leaseToken: string, accountId: WalletAccountId = BGW_ACCOUNT_ID,
) {
  const normalized = normalizeWalletAddress(address);
  if (!normalized) throw new Error("Invalid wallet address");
  const previous = await loadWalletConfig(db, userId, accountId);
  if (previous?.address === normalized) return previous;
  const updatedAt = new Date().toISOString();
  const reset = await resetWalletSnapshotStatements(db, userId, updatedAt, leaseToken, accountId, true);
  await db.batch([
    prepareRefreshCommitGuard(db, userId, leaseToken),
    ...reset,
    db.prepare(`INSERT INTO ${walletSources[accountId].table} (user_id, address, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET address = excluded.address, updated_at = excluded.updated_at`)
      .bind(userId, normalized, updatedAt),
  ]);
  return { address: normalized, updatedAt };
}

export async function deleteWalletConfig(
  db: D1Database, userId: string, leaseToken: string, accountId: WalletAccountId = BGW_ACCOUNT_ID,
) {
  const reset = await resetWalletSnapshotStatements(db, userId, new Date().toISOString(), leaseToken, accountId, false);
  await db.batch([
    prepareRefreshCommitGuard(db, userId, leaseToken),
    ...reset,
    db.prepare(`DELETE FROM ${walletSources[accountId].table} WHERE user_id = ?`).bind(userId),
  ]);
}

const walletProducts = `SELECT product_id FROM product_catalog
  WHERE owner_id = ? AND json_valid(payload) AND json_extract(payload, '$.accountId') = ?`;

async function resetWalletSnapshotStatements(
  db: D1Database, userId: string, now: string, leaseToken: string, accountId: WalletAccountId, configured: boolean,
): Promise<D1PreparedStatement[]> {
  return [
    db.prepare(`DELETE FROM holdings WHERE user_id = ? AND product_id IN (${walletProducts})`)
      .bind(userId, userId, accountId),
    db.prepare(`DELETE FROM holding_positions WHERE user_id = ? AND product_id IN (${walletProducts})`)
      .bind(userId, userId, accountId),
    db.prepare(`UPDATE product_catalog SET status = 'archived', archived_at = ?, last_seen_at = ?
      WHERE owner_id = ? AND json_valid(payload) AND json_extract(payload, '$.accountId') = ?`)
      .bind(now, now, userId, accountId),
    await prepareWalletCacheReset(db, userId, accountId, configured),
    prepareDailyRefreshMarker(db, userId, leaseToken, null),
  ];
}

// The per-user configuration lease protects this read/modify/write. The commit guard
// above rejects a stale lease before any holding or cache change becomes visible.
async function prepareWalletCacheReset(db: D1Database, userId: string, accountId: WalletAccountId, configured: boolean) {
  const payload = (await loadSyncCache<PrivateProductsPayload>(db, userId, privateCacheKey))?.payload;
  if (!Array.isArray(payload?.products)) return prepareDeleteSyncCache(db, userId, privateCacheKey);

  const { chain, prefix } = walletSources[accountId];
  const catalog = await db.prepare(walletProducts).bind(userId, accountId).all<{ product_id: string }>();
  const ids = new Set(catalog.results.map((row) => row.product_id));
  for (const p of payload.products) if (p.accountId === accountId) ids.add(p.id);
  for (const r of payload.rates ?? []) if (r.catalog?.accountId === accountId) ids.add(r.productId);
  const keep = (id: string) => !ids.has(id) && !id.startsWith(`${accountId}:`);

  payload.products = payload.products.filter((p) => keep(p.id));
  payload.rates = (payload.rates ?? []).filter((r) => keep(r.productId));
  payload.holdingSourceIds = (payload.holdingSourceIds ?? []).filter(keep);
  payload.holdingPositions = (payload.holdingPositions ?? []).filter((p) => p.accountId !== accountId && keep(p.productId));
  payload.apiFieldNotices = payload.apiFieldNotices?.filter((notice) => notice.accountId !== accountId);
  for (const map of [payload.holdingUpdates, payload.holdingFallbacks, payload.holdingFetchedAt, payload.holdingSyncStates,
    payload.rateFallbacks, payload.identityChanges]) {
    if (map) for (const id of Object.keys(map)) if (!keep(id)) delete map[id];
  }
  const chains = new Set(payload.configuredWalletChains);
  if (configured) chains.add(chain);
  else chains.delete(chain);
  payload.configuredWalletChains = [...chains];
  if (payload.failures?.some((failure) => failure.startsWith(prefix))) {
    payload.failures = payload.failures.filter((failure) => !failure.startsWith(prefix));
    payload.partial = payload.failures.length > 0;
    payload.note = buildNote(payload.failures);
    if (!payload.partial) payload.fallbackUpdatedAt = null;
  }

  // Mark a superseded scheduled attempt as finished without advancing source timestamps.
  return db.prepare(`UPDATE sync_snapshots SET payload = ?, last_attempt_at = updated_at
    WHERE owner_id = ? AND cache_key = ?`).bind(JSON.stringify(payload), userId, privateCacheKey);
}
