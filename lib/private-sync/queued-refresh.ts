import type { D1Database } from "@cloudflare/workers-types";
import type { BrowserRefreshGroup } from "@/lib/browser-refresh";
import { loadCredentialsSettled } from "@/lib/credentials";
import { getDatabase, isScheduledSyncEnabled } from "@/lib/db";
import { COINBASE_LENDING_ACCOUNT_ID } from "@/lib/coinbase-lending-config";
import { prepareDailyRefreshMarker, prepareRefreshCommitGuard } from "@/lib/refresh-control";
import type { ScheduledSyncJob } from "@/lib/scheduled-sync";
import { currentSyncRunId, diagnosticErrorKind, syncDiagnostic, withSyncDiagnostics } from "@/lib/sync-diagnostics";
import { prepareSyncAttempt, prepareSyncFailureRecord, privateCacheKey, SYNC_ATTEMPT_WINDOW_MS } from "@/lib/sync-cache";
import { loadWalletConfig } from "@/lib/wallet-config";
import { refreshPrivateProductsCache } from "@/lib/private-sync/service";
import { fetchPrivateSnapshotGroup, privateSnapshotKeys, type PrivateSnapshots } from "./snapshots";
import { browserSyncGroups, loadAllStagedSnapshots, loadStagedSnapshot, prepareClaimBrowserGroup, prepareClaimSplitMerge, prepareDeleteStagedSnapshots, prepareFinishSplitSync, prepareSaveStagedSnapshot, syncGroups, type SyncGroup } from "./staged-snapshots";

type SplitRefresh = {
  userId: string;
  token: string;
  trigger: "manual" | "daily" | "scheduled";
  dailyDay?: string;
  scheduledAt?: number;
  attempt: number;
};

type RefreshStage = SplitRefresh & {
  type: "split-refresh";
  group: SyncGroup;
  runId: string;
  expiresAt: number;
  /** Serial jobs already on the queue can still finish after a deployment. */
  parallel?: true;
};
export type SplitRefreshJob = RefreshStage & { group: Exclude<SyncGroup, "http"> };
export type SyncJob = ScheduledSyncJob | SplitRefreshJob;

export async function enqueueSplitRefresh(db: D1Database, queue: Queue<SyncJob>, refresh: SplitRefresh) {
  const job = await beginSplitRefresh(db, refresh);
  await queue.sendBatch(syncGroups.map((group) => ({ body: { ...job, group } })));
}

/** Each browser group runs in its own HTTP invocation. The last to stage claims the commit. */
export async function refreshBrowserGroup(db: D1Database, refresh: SplitRefresh, group: BrowserRefreshGroup, startedAt: number) {
  const job: RefreshStage = {
    ...refresh, group, type: "split-refresh", parallel: true,
    runId: currentSyncRunId() ?? crypto.randomUUID(), expiresAt: startedAt + SYNC_ATTEMPT_WINDOW_MS,
  };
  const attemptedAt = new Date(startedAt).toISOString();
  try {
    const [, claimed] = await db.batch([
      prepareRefreshCommitGuard(db, job.userId, job.token),
      prepareClaimBrowserGroup(db, job.userId, job.token, group),
    ]);
    if (!claimed?.meta.changes) return undefined;
    const ready = await stageRefreshGroup(db, job, { id: group, attempts: 1 }, Date.now());
    if (!ready) return undefined;
    // Register the attempt only once and after the two requests have passed the scheduling check.
    await db.batch([
      prepareRefreshCommitGuard(db, job.userId, job.token),
      prepareSyncAttempt(db, job.userId, privateCacheKey, job.trigger === "manual", attemptedAt),
    ]);
    return await commitSplitRefresh(db, job);
  } catch (error) {
    syncDiagnostic("sync_group_failed", { group, errorKind: diagnosticErrorKind(error) }, true);
    if (await ownsSplitRefresh(db, job)) await failSplitRefresh(db, job, attemptedAt);
    else await prepareDeleteStagedSnapshots(db, job.userId, job.token).run();
    throw error;
  }
}

export async function cancelBrowserRefresh(db: D1Database, userId: string, token: string) {
  await db.batch(prepareFinishSplitSync(db, userId, token));
}

/** Serve older open pages that still send a single refresh request. */
export async function refreshWithQueue(db: D1Database, queue: Queue<SyncJob>, refresh: SplitRefresh) {
  const job = await beginSplitRefresh(db, refresh);
  const http: RefreshStage = { ...job, group: "http" };
  const background: SplitRefreshJob = { ...job, group: "background" };
  try {
    const [queued, staged] = await Promise.allSettled([
      queue.send(background),
      stageRefreshGroup(db, http, { id: "http", attempts: 1 }, Date.now()),
    ]);
    if (queued.status === "rejected") throw queued.reason;
    if (staged.status === "rejected") throw staged.reason;
    if (staged.value) await commitSplitRefresh(db, http);
  } catch (error) {
    syncDiagnostic("sync_group_failed", { group: http.group, errorKind: diagnosticErrorKind(error) }, true);
    if (await ownsSplitRefresh(db, job)) await failSplitRefresh(db, job);
    else await prepareDeleteStagedSnapshots(db, job.userId, job.token).run();
    throw error;
  }
}

async function beginSplitRefresh(db: D1Database, refresh: SplitRefresh) {
  const job: Omit<RefreshStage, "group"> = {
    ...refresh,
    type: "split-refresh", parallel: true, runId: currentSyncRunId() ?? crypto.randomUUID(),
    expiresAt: Date.now() + SYNC_ATTEMPT_WINDOW_MS,
  };
  await db.batch([
    prepareRefreshCommitGuard(db, refresh.userId, refresh.token),
    prepareSyncAttempt(db, refresh.userId, privateCacheKey, refresh.trigger === "manual", new Date().toISOString()),
  ]);
  return job;
}

export async function consumeSplitRefresh(message: Message<SplitRefreshJob>, queue: Queue<SyncJob>) {
  const startedAt = Date.now();
  const job = message.body;
  const index = job.group === "background" ? -1 : syncGroups.indexOf(job.group);
  if ((index < 0 && job.group !== "background") || !job.userId || !job.token || !Number.isFinite(job.expiresAt)) {
    message.ack();
    return;
  }
  const db = await getDatabase();
  const active = () => ownsSplitRefresh(db, job);
  if (!await active() || Date.now() >= job.expiresAt || (job.trigger === "scheduled" && !isScheduledSyncEnabled())) {
    await db.batch(prepareFinishSplitSync(db, job.userId, job.token));
    message.ack();
    return;
  }

  return withSyncDiagnostics(job.userId, { trigger: job.trigger, attempt: job.attempt, runId: job.runId }, async () => {
    const serial = job.group !== "background" && !job.parallel;
    const next = serial ? syncGroups[index + 1] : undefined;
    let finalizing = serial && !next;
    try {
      const claimedMerge = await stageRefreshGroup(db, job, message, startedAt, !serial);
      finalizing ||= claimedMerge;
      if (next) {
        await queue.send({ ...job, group: next });
      } else if (finalizing) {
        await commitSplitRefresh(db, job);
      }
      message.ack();
    } catch (error) {
      syncDiagnostic("sync_group_failed", { group: job.group, errorKind: diagnosticErrorKind(error) }, true);
      if (!await active()) {
        await prepareDeleteStagedSnapshots(db, job.userId, job.token).run();
      } else if (finalizing && job.scheduledAt !== undefined && job.attempt === 1) {
        await queue.send({ userId: job.userId, scheduledAt: job.scheduledAt, attempt: 2 }, { delaySeconds: 180 });
        await db.batch(prepareFinishSplitSync(db, job.userId, job.token));
      } else if (message.attempts < 2) {
        message.retry({ delaySeconds: 5 });
        return;
      } else {
        await failSplitRefresh(db, job);
      }
      message.ack();
    }
  });
}

async function ownsSplitRefresh(db: D1Database, job: SplitRefresh) {
  return Boolean(await db.prepare(`SELECT 1 FROM refresh_control
    WHERE user_id = ? AND lease_token = ? AND lease_until > ?`)
    .bind(job.userId, job.token, Date.now()).first());
}

function groupsForStage(group: SyncGroup) {
  return group === "http" || group === "background" ? browserSyncGroups : syncGroups;
}

async function stageRefreshGroup(db: D1Database, job: RefreshStage, delivery: { id: string; attempts: number; timestamp?: Date }, startedAt: number, parallel = true) {
  const existing = await loadStagedSnapshot(db, job.userId, job.token, job.group);
  const saveStage = existing ? null : prepareSaveStagedSnapshot(db, job.userId, job.group, {
    token: job.token, snapshots: await readGroup(db, job),
  });
  const claimMerge = parallel ? prepareClaimSplitMerge(db, job.userId, job.token, groupsForStage(job.group), delivery) : null;
  if (!saveStage && !claimMerge) return false;
  const results = await db.batch([
    prepareRefreshCommitGuard(db, job.userId, job.token),
    ...(saveStage ? [saveStage] : []),
    ...(claimMerge ? [claimMerge] : []),
  ]);
  if (saveStage && results[1]?.meta.changes) {
    syncDiagnostic("sync_group_saved", {
      group: job.group, durationMs: Date.now() - startedAt,
      transport: delivery.timestamp ? "queue" : "http",
      ...(delivery.timestamp ? { queueWaitMs: Math.max(0, startedAt - delivery.timestamp.getTime()) } : {}),
    });
  }
  return Boolean(claimMerge && results.at(-1)?.results.length);
}

async function readGroup(db: D1Database, job: RefreshStage) {
  const includesWallets = job.group === "wallets" || job.group === "background";
  const [{ credentials, unreadable }, morph, base] = await Promise.all([
    job.group === "wallets" ? { credentials: {}, unreadable: [] } : loadCredentialsSettled(db, job.userId),
    includesWallets ? loadWalletConfig(db, job.userId) : null,
    includesWallets ? loadWalletConfig(db, job.userId, COINBASE_LENDING_ACCOUNT_ID) : null,
  ]);
  return fetchPrivateSnapshotGroup(job.group, credentials, morph, unreadable, base);
}

async function commitSplitRefresh(db: D1Database, job: RefreshStage) {
  const parts = await loadAllStagedSnapshots(db, job.userId, job.token, groupsForStage(job.group));
  const snapshots: Partial<PrivateSnapshots> = Object.assign({}, ...parts);
  if (privateSnapshotKeys.some((key) => !Object.hasOwn(snapshots, key))) {
    throw new Error("Staged refresh is incomplete");
  }
  const retry = job.trigger === "scheduled" && job.attempt === 1;
  return refreshPrivateProductsCache(db, job.userId, {
    snapshots: snapshots as PrivateSnapshots, leaseToken: job.token, trigger: job.trigger, dailyDay: job.dailyDay,
    scheduledAt: job.scheduledAt, attempt: job.attempt, runId: job.runId,
    acceptPartial: !retry, persistFailure: !retry, recordAttempt: false,
  });
}

async function failSplitRefresh(db: D1Database, job: SplitRefresh, attemptedAt?: string) {
  await db.batch([
    prepareRefreshCommitGuard(db, job.userId, job.token),
    ...(attemptedAt ? [prepareSyncAttempt(db, job.userId, privateCacheKey, job.trigger === "manual", attemptedAt)] : []),
    prepareSyncFailureRecord(db, job.userId, privateCacheKey, "产品和持仓数据更新失败"),
    ...(job.dailyDay ? [prepareDailyRefreshMarker(db, job.userId, job.token, job.dailyDay)] : []),
    ...prepareFinishSplitSync(db, job.userId, job.token, job.scheduledAt),
  ]);
}
