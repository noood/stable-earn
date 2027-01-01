import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { SYNC_ATTEMPT_WINDOW_MS } from "./sync-cache";

export function refreshDay(now = Date.now()) {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
}

// An atomic, account-scoped lease serializes browser and queue requests.
// The expiry recovers from terminated Workers; release only affects its owner.
export async function acquireRefresh(db: D1Database, userId: string) {
  const token = crypto.randomUUID();
  const now = Date.now();
  const row = await db.prepare(`INSERT INTO refresh_control (user_id, lease_token, lease_until)
    VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
      lease_token = excluded.lease_token, lease_until = excluded.lease_until
    WHERE refresh_control.lease_until <= ?
    RETURNING lease_token`).bind(userId, token, now + SYNC_ATTEMPT_WINDOW_MS, now)
    .first<{ lease_token: string }>();
  return row ? token : null;
}

/** A browser pair may join its active account lease. A finished pair cannot reopen the same lease. */
export async function acquireBrowserRefresh(db: D1Database, userId: string, token: string) {
  const now = Date.now();
  const row = await db.prepare(`INSERT INTO refresh_control (user_id, lease_token, lease_until)
    VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
      lease_until = CASE WHEN refresh_control.lease_token = excluded.lease_token
        THEN refresh_control.lease_until ELSE excluded.lease_until END,
      lease_token = excluded.lease_token
    WHERE (refresh_control.lease_token IS NOT excluded.lease_token AND refresh_control.lease_until <= ?)
      OR (refresh_control.lease_token = excluded.lease_token AND refresh_control.lease_until > ?)
    RETURNING lease_until`).bind(userId, token, now + SYNC_ATTEMPT_WINDOW_MS, now, now)
    .first<{ lease_until: number }>();
  return row ? { token, startedAt: row.lease_until - SYNC_ATTEMPT_WINDOW_MS } : null;
}

/** Block new refreshes while changing credentials and revoke an in-flight refresh. */
export async function supersedeRefreshForCredentialChange(db: D1Database, userId: string) {
  const token = `credentials:${crypto.randomUUID()}`;
  const now = Date.now();
  const row = await db.prepare(`INSERT INTO refresh_control (user_id, lease_token, lease_until)
    VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
      lease_token = excluded.lease_token, lease_until = excluded.lease_until
    WHERE refresh_control.lease_until <= ? OR refresh_control.lease_token NOT LIKE 'credentials:%'
    RETURNING lease_token`).bind(userId, token, now + SYNC_ATTEMPT_WINDOW_MS, now)
    .first<{ lease_token: string }>();
  return row ? token : null;
}

/** First statement in the sync batch: a revoked lease aborts the whole transaction. */
export function prepareRefreshCommitGuard(db: D1Database, userId: string, token: string): D1PreparedStatement {
  return db.prepare(`SELECT CASE WHEN EXISTS (
      SELECT 1 FROM refresh_control WHERE user_id = ? AND lease_token = ? AND lease_until > ?
    ) THEN 1 ELSE json('invalid_refresh_lease') END`).bind(userId, token, Date.now());
}

export async function releaseRefresh(db: D1Database, userId: string, token: string) {
  await db.prepare("UPDATE refresh_control SET lease_until = 0 WHERE user_id = ? AND lease_token = ?")
    .bind(userId, token).run();
}

export async function renewRefresh(db: D1Database, userId: string, token: string) {
  const now = Date.now();
  return Boolean(await db.prepare(`UPDATE refresh_control SET lease_until = ?
    WHERE user_id = ? AND lease_token = ? AND lease_until > ? RETURNING lease_token`)
    .bind(now + SYNC_ATTEMPT_WINDOW_MS, userId, token, now).first());
}

export async function refreshIsLocked(db: D1Database, userId: string) {
  const row = await db.prepare("SELECT lease_until FROM refresh_control WHERE user_id = ?")
    .bind(userId).first<{ lease_until: number }>();
  return Boolean(row && row.lease_until > Date.now());
}

// A day is complete only after its final result is committed. The caller holds
// the account lease, so this read cannot race another refresh for this user.
export async function dailyRefreshCompleted(db: D1Database, userId: string, day = refreshDay()) {
  const row = await db.prepare("SELECT daily_day FROM refresh_control WHERE user_id = ?")
    .bind(userId).first<{ daily_day: string | null }>();
  return row?.daily_day === day;
}

/** Change the daily marker in the same transaction as the relevant snapshot. */
export function prepareDailyRefreshMarker(db: D1Database, userId: string, token: string, day: string | null): D1PreparedStatement {
  return db.prepare("UPDATE refresh_control SET daily_day = ? WHERE user_id = ? AND lease_token = ?")
    .bind(day, userId, token);
}

export async function scheduledRefreshDone(db: D1Database, userId: string, slot: number) {
  const row = await db.prepare("SELECT scheduled_done_at FROM refresh_control WHERE user_id = ?")
    .bind(userId).first<{ scheduled_done_at: number | null }>();
  return row?.scheduled_done_at != null && row.scheduled_done_at >= slot;
}

export async function finishScheduledRefresh(db: D1Database, userId: string, token: string, slot: number) {
  await db.prepare("UPDATE refresh_control SET scheduled_done_at = ? WHERE user_id = ? AND lease_token = ?")
    .bind(slot, userId, token).run();
}
