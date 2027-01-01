import type { D1Database } from "@cloudflare/workers-types";
import { loadCredentialsSettled } from "@/lib/credentials";
import { getDatabase, isScheduledSyncEnabled } from "@/lib/db";
import { COINBASE_LENDING_ACCOUNT_ID } from "@/lib/coinbase-lending-config";
import { prepareDailyRefreshMarker, prepareRefreshCommitGuard, releaseRefresh } from "@/lib/refresh-control";
import type { ScheduledSyncJob } from "@/lib/scheduled-sync";
import { currentSyncRunId, diagnosticErrorKind, syncDiagnostic, withSyncDiagnostics } from "@/lib/sync-diagnostics";
import { prepareSyncAttempt, prepareSyncCacheSave, prepareSyncFailureRecord, privateCacheKey, SYNC_ATTEMPT_WINDOW_MS } from "@/lib/sync-cache";
import { loadWalletConfig } from "@/lib/wallet-config";
import { refreshPrivateProductsCache } from "@/lib/private-sync/service";
import { fetchPrivateSnapshotGroup, privateSnapshotGroups, type PrivateSnapshots } from "./snapshots";
import { loadStagedSnapshot, prepareDeleteStagedSnapshots, prepareFinishSplitSync, stagedSnapshotKey, syncGroups, type SyncGroup } from "./staged-snapshots";

type SplitRefresh = {
  userId: string;
  token: string;
  trigger: "manual" | "daily" | "scheduled";
  dailyDay?: string;
  scheduledAt?: number;
  attempt: number;
};

export type SplitRefreshJob = SplitRefresh & {
  type: "split-refresh";
  group: SyncGroup;
  runId: string;
  expiresAt: number;
};
export type SyncJob = ScheduledSyncJob | SplitRefreshJob;

export async function enqueueSplitRefresh(db: D1Database, queue: Queue<SyncJob>, refresh: SplitRefresh) {
  const job: SplitRefreshJob = {
    ...refresh,
    type: "split-refresh", group: syncGroups[0], runId: currentSyncRunId() ?? crypto.randomUUID(),
    expiresAt: Date.now() + SYNC_ATTEMPT_WINDOW_MS,
  };
  await db.batch([
    prepareRefreshCommitGuard(db, refresh.userId, refresh.token),
    prepareSyncAttempt(db, refresh.userId, privateCacheKey, refresh.trigger === "manual", new Date().toISOString()),
  ]);
  try {
    await queue.send(job);
  } catch (error) {
    if (refresh.trigger !== "scheduled") await failSplitRefresh(db, job);
    throw error;
  }
}

export async function consumeSplitRefresh(message: Message<SplitRefreshJob>, queue: Queue<SyncJob>) {
  const job = message.body;
  const index = syncGroups.indexOf(job.group);
  if (index < 0 || !job.userId || !job.token || !Number.isFinite(job.expiresAt)) {
    message.ack();
    return;
  }
  const db = await getDatabase();
  const active = () => ownsSplitRefresh(db, job);
  if (!await active() || Date.now() >= job.expiresAt || (job.trigger === "scheduled" && !isScheduledSyncEnabled())) {
    await prepareDeleteStagedSnapshots(db, job.userId, job.token).run();
    await releaseRefresh(db, job.userId, job.token);
    message.ack();
    return;
  }

  return withSyncDiagnostics(job.userId, { trigger: job.trigger, attempt: job.attempt, runId: job.runId }, async () => {
    const next = syncGroups[index + 1];
    try {
      const existing = await loadStagedSnapshot(db, job.userId, job.token, job.group);
      if (!existing) {
        const snapshots = await readGroup(db, job);
        await db.batch([
          prepareRefreshCommitGuard(db, job.userId, job.token),
          prepareSyncCacheSave(db, job.userId, stagedSnapshotKey(job.group), { token: job.token, snapshots }),
        ]);
        syncDiagnostic("sync_group_saved", { group: job.group });
      }
      if (next) {
        await queue.send({ ...job, group: next });
      } else {
        await commitSplitRefresh(db, job);
      }
      message.ack();
    } catch (error) {
      syncDiagnostic("sync_group_failed", { group: job.group, errorKind: diagnosticErrorKind(error) }, true);
      if (!await active()) {
        await prepareDeleteStagedSnapshots(db, job.userId, job.token).run();
      } else if (!next && job.scheduledAt !== undefined && job.attempt === 1) {
        await queue.send({ userId: job.userId, scheduledAt: job.scheduledAt, attempt: 2 }, { delaySeconds: 180 });
        await prepareDeleteStagedSnapshots(db, job.userId, job.token).run();
        await releaseRefresh(db, job.userId, job.token);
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

async function ownsSplitRefresh(db: D1Database, job: SplitRefreshJob) {
  return Boolean(await db.prepare(`SELECT 1 FROM refresh_control
    WHERE user_id = ? AND lease_token = ? AND lease_until > ?`)
    .bind(job.userId, job.token, Date.now()).first());
}

async function readGroup(db: D1Database, job: SplitRefreshJob) {
  if (job.group === "wallets") {
    const [morph, base] = await Promise.all([
      loadWalletConfig(db, job.userId), loadWalletConfig(db, job.userId, COINBASE_LENDING_ACCOUNT_ID),
    ]);
    return fetchPrivateSnapshotGroup(job.group, {}, morph, [], base);
  }
  const { credentials, unreadable } = await loadCredentialsSettled(db, job.userId);
  return fetchPrivateSnapshotGroup(job.group, credentials, null, unreadable);
}

async function commitSplitRefresh(db: D1Database, job: SplitRefreshJob) {
  const parts = await Promise.all(syncGroups.map((group) => loadStagedSnapshot(db, job.userId, job.token, group)));
  const snapshots: Partial<PrivateSnapshots> = Object.assign({}, ...parts);
  if (Object.values(privateSnapshotGroups).flat().some((key) => !Object.hasOwn(snapshots, key))) {
    throw new Error("Staged refresh is incomplete");
  }
  const retry = job.trigger === "scheduled" && job.attempt === 1;
  await refreshPrivateProductsCache(db, job.userId, {
    snapshots: snapshots as PrivateSnapshots, leaseToken: job.token, trigger: job.trigger, dailyDay: job.dailyDay,
    scheduledAt: job.scheduledAt, attempt: job.attempt, runId: job.runId,
    acceptPartial: !retry, persistFailure: !retry, recordAttempt: false,
  });
}

async function failSplitRefresh(db: D1Database, job: SplitRefreshJob) {
  await db.batch([
    prepareRefreshCommitGuard(db, job.userId, job.token),
    prepareSyncFailureRecord(db, job.userId, privateCacheKey, "产品和持仓数据更新失败"),
    ...(job.dailyDay ? [prepareDailyRefreshMarker(db, job.userId, job.token, job.dailyDay)] : []),
    ...prepareFinishSplitSync(db, job.userId, job.token, job.scheduledAt),
  ]);
}
