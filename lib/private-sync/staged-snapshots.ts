import type { D1Database } from "@cloudflare/workers-types";
import { browserRefreshGroups, type BrowserRefreshGroup } from "@/lib/browser-refresh";
import { loadSyncCache } from "@/lib/sync-cache";
import type { PrivateSnapshots } from "./snapshots";

export const syncGroups = ["binance", "exchanges", "wallets"] as const;
export const browserSyncGroups = browserRefreshGroups;
export type SyncGroup = (typeof syncGroups)[number] | BrowserRefreshGroup;
const stagedSnapshotKey = (group: SyncGroup) => `private-products-stage:${group}`;
const mergeKey = "private-products-stage:merge";
const allStageKeys = JSON.stringify([...syncGroups, ...browserSyncGroups].map(stagedSnapshotKey).concat(mergeKey));
const stagedForRun = `owner_id = ? AND cache_key IN (SELECT value FROM json_each(?))
  AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.token') = ?
    AND json_type(payload, '$.snapshots') = 'object' END`;

type StagedSnapshot = { token: string; snapshots: Partial<PrivateSnapshots> };

export async function loadStagedSnapshot(db: D1Database, userId: string, token: string, group: SyncGroup) {
  const record = await loadSyncCache<StagedSnapshot>(db, userId, stagedSnapshotKey(group));
  return record?.payload?.token === token ? record.payload.snapshots : undefined;
}

export function prepareClaimBrowserGroup(db: D1Database, userId: string, token: string, group: BrowserRefreshGroup) {
  // Reserve the group before making requests so duplicates cannot read upstream twice.
  return db.prepare(`INSERT INTO sync_snapshots (owner_id, cache_key, payload) VALUES (?, ?, ?)
    ON CONFLICT(owner_id, cache_key) DO UPDATE SET payload = excluded.payload
    WHERE CASE WHEN json_valid(sync_snapshots.payload) THEN json_extract(sync_snapshots.payload, '$.token') END IS NOT ?`)
    .bind(userId, stagedSnapshotKey(group), JSON.stringify({ token }), token);
}

export function prepareSaveStagedSnapshot(db: D1Database, userId: string, group: SyncGroup, stage: StagedSnapshot) {
  // Duplicate deliveries may finish their upstream reads together. Keep the first result.
  return db.prepare(`INSERT INTO sync_snapshots (owner_id, cache_key, payload) VALUES (?, ?, ?)
    ON CONFLICT(owner_id, cache_key) DO UPDATE SET payload = excluded.payload
    WHERE CASE WHEN json_valid(sync_snapshots.payload) THEN json_extract(sync_snapshots.payload, '$.token') IS NOT ?
      OR json_type(sync_snapshots.payload, '$.snapshots') IS NULL ELSE 1 END`)
    .bind(userId, stagedSnapshotKey(group), JSON.stringify(stage), stage.token);
}

/** Combine the readiness check and merge claim in the same account-guarded D1 batch as the stage write. */
export function prepareClaimSplitMerge(db: D1Database, userId: string, token: string, groups: readonly SyncGroup[], delivery: { id: string; attempts: number }) {
  return db.prepare(`INSERT INTO sync_snapshots (owner_id, cache_key, payload)
    SELECT ?, ?, ? WHERE (SELECT count(*) FROM sync_snapshots WHERE ${stagedForRun}) = ?
    ON CONFLICT(owner_id, cache_key) DO UPDATE SET payload = excluded.payload
    WHERE json_extract(sync_snapshots.payload, '$.token') IS NOT ?
      OR (json_extract(sync_snapshots.payload, '$.deliveryId') = ?
          AND json_extract(sync_snapshots.payload, '$.attempts') < ?)
    RETURNING cache_key`)
    .bind(userId, mergeKey, JSON.stringify({ token, deliveryId: delivery.id, attempts: delivery.attempts }),
      userId, JSON.stringify(groups.map(stagedSnapshotKey)), token, groups.length, token, delivery.id, delivery.attempts);
}

export async function loadAllStagedSnapshots(db: D1Database, userId: string, token: string, groups: readonly SyncGroup[]) {
  const { results } = await db.prepare(`SELECT payload FROM sync_snapshots WHERE ${stagedForRun}`)
    .bind(userId, JSON.stringify(groups.map(stagedSnapshotKey)), token).all<{ payload: string }>();
  return results.map(({ payload }) => (JSON.parse(payload) as StagedSnapshot).snapshots);
}

export function prepareDeleteStagedSnapshots(db: D1Database, userId: string, token: string) {
  return db.prepare(`DELETE FROM sync_snapshots WHERE owner_id = ? AND cache_key IN (SELECT value FROM json_each(?))
    AND json_valid(payload) AND json_extract(payload, '$.token') = ?`)
    .bind(userId, allStageKeys, token);
}

/** Make the committed result visible without leaving an active queue lease. */
export function prepareFinishSplitSync(db: D1Database, userId: string, token: string, scheduledAt?: number) {
  return [prepareDeleteStagedSnapshots(db, userId, token), db.prepare(`UPDATE refresh_control SET lease_until = 0,
    scheduled_done_at = COALESCE(?, scheduled_done_at) WHERE user_id = ? AND lease_token = ?`)
    .bind(scheduledAt ?? null, userId, token)];
}
