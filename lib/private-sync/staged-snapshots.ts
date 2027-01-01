import type { D1Database } from "@cloudflare/workers-types";
import { loadSyncCache } from "@/lib/sync-cache";
import type { PrivateSnapshots } from "./snapshots";

export const syncGroups = ["binance", "exchanges", "wallets"] as const;
export type SyncGroup = (typeof syncGroups)[number];
export const stagedSnapshotKey = (group: SyncGroup) => `private-products-stage:${group}`;

export async function loadStagedSnapshot(db: D1Database, userId: string, token: string, group: SyncGroup) {
  const record = await loadSyncCache<{ token: string; snapshots: Partial<PrivateSnapshots> }>(db, userId, stagedSnapshotKey(group));
  return record?.payload?.token === token ? record.payload.snapshots : undefined;
}

export function prepareDeleteStagedSnapshots(db: D1Database, userId: string, token: string) {
  return db.prepare(`DELETE FROM sync_snapshots WHERE owner_id = ? AND cache_key IN (?, ?, ?)
    AND json_valid(payload) AND json_extract(payload, '$.token') = ?`)
    .bind(userId, ...syncGroups.map(stagedSnapshotKey), token);
}

/** Make the committed result visible without leaving an active queue lease. */
export function prepareFinishSplitSync(db: D1Database, userId: string, token: string, scheduledAt?: number) {
  return [prepareDeleteStagedSnapshots(db, userId, token), db.prepare(`UPDATE refresh_control SET lease_until = 0,
    scheduled_done_at = COALESCE(?, scheduled_done_at) WHERE user_id = ? AND lease_token = ?`)
    .bind(scheduledAt ?? null, userId, token)];
}
