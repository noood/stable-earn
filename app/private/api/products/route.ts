import { NextResponse } from "next/server";
import { browserRefreshGroups, browserRefreshGroupHeader, browserRefreshIdHeader, browserRefreshResultHeader, type BrowserRefreshGroup } from "@/lib/browser-refresh";
import { minimumOpportunityApr, productShouldBeActive } from "@/lib/opportunity-policy";
import { isProductThreshold } from "@/lib/product-threshold";
import type { HoldingMap } from "@/lib/domain";
import { getDatabase, getSyncQueue, getUserIdentity, isScheduledSyncEnabled } from "@/lib/db";
import { isSameOriginMutation, privateResponseHeaders } from "@/lib/request-security";
import { delayLocalPreviewScenario, isLocalPreviewRequest, localPreviewTime, localPrivateProductsPreview, localProductThresholdPreview, localSyncScenarioPreview } from "@/lib/local-preview";
import { cachedHoldingTimes } from "@/lib/holding-cache";
import { normalizeStoredLiveRate, normalizeStoredProductRate } from "@/lib/rate-quote";
import { loadProductChangeEvents, loadProductHistorySummaries } from "@/lib/product-change-events";
import { acquireBrowserRefresh, acquireRefresh, dailyRefreshCompleted, refreshDay, releaseRefresh } from "@/lib/refresh-control";
import { loadPrivateProductsSnapshot } from "@/lib/private-products-snapshot";
import { syncDiagnostic, withSyncDiagnostics } from "@/lib/sync-diagnostics";
import { sanitizeSyncFailure, scheduledRefreshPending } from "@/lib/sync-notice";
import {
  loadSyncCache,
  privateCacheKey,
  syncAttemptInProgress,
  syncCacheMetadata,
  type SyncCacheRecord,
  type SyncCacheState,
} from "@/lib/sync-cache";
import type { PrivateProductsPayload } from "@/lib/private-sync/types";
import { legacyFailures, normalizeLegacyNote } from "@/lib/private-sync/status";
import { recordDueManualMaturities, refreshPrivateProductsCache } from "@/lib/private-sync/service";
import { cancelBrowserRefresh, refreshBrowserGroup, refreshWithQueue } from "@/lib/private-sync/queued-refresh";
import { withStartupServerTiming, type StartupServerTiming } from "@/lib/startup-timing";

export const dynamic = "force-dynamic";

type DailyRefreshDiagnostic = {
  state: "completed" | "queued" | "waiting" | "skipped" | "failed" | "interrupted";
  reason?: "refresh_in_progress" | "scheduled_retry_window" | "already_attempted_today";
  result?: "success" | "partial" | "unknown";
};
type BrowserRefresh = { runId: string; token: string; group: BrowserRefreshGroup };

export async function GET(request: Request) {
  return withStartupServerTiming(request, (timing) => getProducts(request, timing), { watchSlowProductRead: true });
}

async function getProducts(request: Request, timing: StartupServerTiming) {
  const params = new URL(request.url).searchParams;
  if (params.has("refresh") || params.has("visit")) {
    return NextResponse.json({ error: "刷新请求必须使用 POST。" }, {
      status: 405,
      headers: { ...privateResponseHeaders, Allow: "POST" },
    });
  }
  return handleProductsRequest(request, false, timing);
}

export async function POST(request: Request) {
  return withStartupServerTiming(request, (timing) => postProducts(request, timing));
}

async function postProducts(request: Request, timing: StartupServerTiming) {
  const identity = await timing.measure("auth", () => getUserIdentity(request));
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  if (!isSameOriginMutation(request)) return NextResponse.json({ error: "请求来源无效。" }, { status: 403, headers: privateResponseHeaders });

  const params = new URL(request.url).searchParams;
  const refresh = params.get("refresh");
  const visit = params.get("visit");
  const validValues = (refresh === null || refresh === "1") && (visit === null || visit === "1");
  if (!validValues || (refresh === "1") === (visit === "1")) {
    return NextResponse.json({ error: "请指定一种有效的刷新方式。" }, {
      status: 400,
      headers: { ...privateResponseHeaders, Allow: "GET, POST" },
    });
  }
  const runId = request.headers.get(browserRefreshIdHeader);
  const requestedGroup = request.headers.get(browserRefreshGroupHeader);
  if (runId === null && requestedGroup === null) return handleProductsRequest(request, true, timing, identity);

  const group = requestedGroup === "cancel" ? "cancel" : browserRefreshGroups.find((part) => part === requestedGroup);
  if (!group || !runId || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId)) {
    return NextResponse.json({ error: "刷新批次无效。" }, { status: 400, headers: privateResponseHeaders });
  }
  const token = `browser:${visit === "1" ? "daily" : "manual"}:${runId}`;
  if (group === "cancel") {
    if (!isLocalPreviewRequest(request)) await cancelBrowserRefresh(await getDatabase(), identity.userId, token);
    return new Response(null, { status: 204, headers: privateResponseHeaders });
  }
  return handleProductsRequest(request, true, timing, identity, { group, runId, token });
}

async function handleProductsRequest(request: Request, refreshAllowed: boolean, timing: StartupServerTiming, knownIdentity?: Awaited<ReturnType<typeof getUserIdentity>>, browser?: BrowserRefresh) {
  const identity = knownIdentity ?? await timing.measure("auth", () => getUserIdentity(request));
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  const ownerId = identity.userId;
  const scheduledSyncEnabled = isScheduledSyncEnabled();
  if (isLocalPreviewRequest(request)) {
    const params = new URL(request.url).searchParams;
    const scenario = params.get("syncScenario");
    if (scenario === "product-read-error" || scenario === "both-read-error") {
      if (scenario === "both-read-error") await delayLocalPreviewScenario(request, scenario);
      return NextResponse.json({ error: "本地模拟：交易所缓存读取失败" }, { status: 503, headers: privateResponseHeaders });
    }
    const previewNow = localPreviewTime(request.url);
    const rawThreshold = Number(params.get("productThreshold") ?? minimumOpportunityApr);
    const productThreshold = isProductThreshold(rawThreshold) ? rawThreshold : minimumOpportunityApr;
    const preview = scenario === "product-threshold" ? localProductThresholdPreview(previewNow, productThreshold)
      : localSyncScenarioPreview(scenario, previewNow, Number(params.get("motionStep")))
        ?? localPrivateProductsPreview(previewNow, scenario === "api-dates", scenario === "cache-pair");
    const previewHoldings: Readonly<Partial<HoldingMap>> = preview.holdingUpdates;
    const previewProducts = productThreshold === minimumOpportunityApr || scenario === "product-threshold" ? preview.products
      : preview.products.filter((product) => productShouldBeActive(product, {
        known: true, amount: previewHoldings[product.id] ?? 0,
      }, false, productThreshold));
    const responsePreview = !scheduledSyncEnabled && preview.cache
      ? { ...preview, cache: { ...preview.cache, scheduledAt: null, scheduledState: "disabled" as const } }
      : preview;
    return NextResponse.json({ ...responsePreview, products: previewProducts, productThreshold }, { status: scenario === "initial-error" ? 502 : 200, headers: privateResponseHeaders });
  }

  const db = await timing.measure("database", () => getDatabase());
  const params = new URL(request.url).searchParams;
  const manual = refreshAllowed && params.get("refresh") === "1";
  const daily = refreshAllowed && !manual && params.get("visit") === "1";
  const diagnosticsEnabled = params.get("diagnostics") === "1";
  let pending = false;
  let queued = false;
  let handedOff = false;
  let dailyRefreshDiagnostic: DailyRefreshDiagnostic | undefined;
  function readHistory() {
    // Keep already-open older clients functional across a deployment. Only new
    // clients opt into summaries; they never download the legacy event payload.
    return timing.measure("history", async () => params.get("history") === "summary"
      ? { historySummaries: await loadProductHistorySummaries(db, ownerId, timing) }
      : { changeEvents: await loadProductChangeEvents(db, ownerId, 2000, timing) });
  }
  async function reply(response: Response, maturitiesChecked = false, dailyRefresh?: { day: string; completed: boolean }, prefetchedHistory?: Awaited<ReturnType<typeof readHistory>>) {
    const body = await response.json() as Record<string, unknown>;
    const cache = body.cache;
    if (!scheduledSyncEnabled && cache && typeof cache === "object" && !Array.isArray(cache)) {
      body.cache = { ...(cache as Record<string, unknown>), scheduledAt: null, scheduledState: "disabled" };
    }
    if (!maturitiesChecked) await timing.measure("maturities", () => recordDueManualMaturities(db, ownerId, timing));
    const history = prefetchedHistory ?? await readHistory();
    return NextResponse.json({
      ...body,
      ...history,
      ...(dailyRefresh ? { dailyRefresh } : {}),
      ...(queued ? { refreshQueued: true } : {}),
      dailyRefreshPending: daily && pending,
      ...(daily && diagnosticsEnabled && dailyRefreshDiagnostic ? { dailyRefreshDiagnostic } : {}),
    }, {
      status: response.status, headers: privateResponseHeaders,
    });
  }
  function snapshot(record: SyncCacheRecord<PrivateProductsPayload> | null, busy = false) {
    const now = Date.now();
    const state = busy || syncAttemptInProgress(record, now) ? "syncing" : record?.lastError ? "error" : "fresh";
    if (record?.payload) return cachedResponse(record, state,
      state === "syncing" ? "正在更新数据中，请稍候。" : "已读取保存的数据。", now);
    if (state === "error" && record) return initialErrorResponse(record, now);
    return initialSyncingResponse(record, now, state);
  }
  function waitingForSchedule(record: SyncCacheRecord<PrivateProductsPayload> | null, now: number) {
    return scheduledSyncEnabled && scheduledRefreshPending(now,
      syncCacheMetadata(record, syncAttemptInProgress(record, now) ? "syncing" : "fresh", now));
  }
  async function browserResult(response: Response) {
    const result = await reply(response);
    result.headers.set(browserRefreshResultHeader, "1");
    return result;
  }

  // Ordinary polls never contact exchanges, including accounts without a cache.
  if (!manual && !daily) {
    const [saved, maturityHistoryEventCount, history] = await Promise.all([
      timing.measure("snapshot_read", () => loadPrivateProductsSnapshot<PrivateProductsPayload>(db, ownerId, privateCacheKey, timing)),
      timing.measure("maturities", () => recordDueManualMaturities(db, ownerId, timing)),
      params.get("history") === "summary" ? readHistory() : undefined,
    ]);
    const day = refreshDay();
    // Counts are monotonic (events are append-only). Cover both the saved
    // snapshot and any later commit observed by the maturity lookup.
    const canReuseHistory = maturityHistoryEventCount !== null && history?.historySummaries
      && history.historySummaries.reduce((count, summary) => count + summary.eventCount, 0)
        >= Math.max(saved.historyEventCount, maturityHistoryEventCount);
    const currentHistory = canReuseHistory ? history : await readHistory();
    return reply(snapshot(saved.record, saved.leaseUntil > Date.now()), true, {
      day,
      completed: saved.dailyDay === day && Boolean(saved.record?.payload || saved.record?.lastError),
    }, currentHistory);
  }
  const requestedAt = Date.now();
  return withSyncDiagnostics(identity.userId, {
    trigger: daily ? "daily" : "manual",
    attempt: 1,
    runId: browser?.runId,
  }, async () => {
    syncDiagnostic("refresh_requested", { mode: daily ? "daily" : "manual", ...(browser ? { group: browser.group } : {}) });
    const lease = await timing.measure("lock_acquire", async () => browser
      ? acquireBrowserRefresh(db, ownerId, browser.token)
      : { token: await acquireRefresh(db, ownerId), startedAt: requestedAt });
    const token = lease?.token;
    const dailyDay = daily ? refreshDay(lease?.startedAt ?? requestedAt) : undefined;
    if (!token) {
      if (browser) {
        const saved = await timing.measure("cache_read", () => loadPrivateProductsSnapshot<PrivateProductsPayload>(db, ownerId, privateCacheKey));
        const now = Date.now();
        queued = saved.leaseUntil > now;
        const waitReason = queued ? "refresh_in_progress" : waitingForSchedule(saved.record, now) ? "scheduled_retry_window" : undefined;
        pending = Boolean(waitReason);
        if (waitReason) syncDiagnostic("refresh_skipped", { reason: waitReason });
        if (daily) dailyRefreshDiagnostic = waitReason ? { state: "waiting", reason: waitReason }
          : completedDailyRefresh(saved.record, saved.dailyDay === dailyDay);
        return reply(snapshot(saved.record, pending));
      }
      syncDiagnostic("refresh_skipped", { reason: "refresh_in_progress" });
      pending = true;
      if (daily) dailyRefreshDiagnostic = { state: "waiting", reason: "refresh_in_progress" };
      return reply(snapshot(await timing.measure("cache_read", () => loadSyncCache(db, identity.userId, privateCacheKey)), true));
    }
    try {
      const cached = await timing.measure("cache_read", () => loadSyncCache<PrivateProductsPayload>(db, identity.userId, privateCacheKey));
      const now = browser && lease ? lease.startedAt : Date.now();
      // Reserve the whole scheduled retry window, not just an individual request.
      if (waitingForSchedule(cached, now)) {
        syncDiagnostic("refresh_skipped", { reason: "scheduled_retry_window" });
        pending = true;
        if (daily) dailyRefreshDiagnostic = { state: "waiting", reason: "scheduled_retry_window" };
        return reply(snapshot(cached, true));
      }
      if (daily && await timing.measure("daily_check", () => dailyRefreshCompleted(db, identity.userId, dailyDay))) {
        syncDiagnostic("refresh_skipped", { reason: "daily_refresh_already_committed" });
        dailyRefreshDiagnostic = { state: "skipped", reason: "already_attempted_today" };
        return reply(snapshot(cached));
      }
      syncDiagnostic("refresh_dispatched", browser ? { group: browser.group } : {});
      try {
        if (browser && lease) {
          const saved = await timing.measure("sync", () => refreshBrowserGroup(db, {
            userId: ownerId, token, trigger: daily ? "daily" : "manual", dailyDay, attempt: 1,
          }, browser.group, lease.startedAt));
          handedOff = true;
          if (!saved) return new Response(null, { status: 204, headers: privateResponseHeaders });
          if (daily) dailyRefreshDiagnostic = completedDailyRefresh(saved, true);
          return browserResult(cachedResponse(saved, "updated", "已完成刷新。", Date.now()));
        }
        const queue = getSyncQueue();
        if (queue) {
          await timing.measure("sync", () => refreshWithQueue(db, queue, {
            userId: ownerId, token, trigger: daily ? "daily" : "manual", dailyDay, attempt: 1,
          }));
          handedOff = true;
          const saved = await timing.measure("cache_read", () => loadPrivateProductsSnapshot<PrivateProductsPayload>(db, ownerId, privateCacheKey));
          queued = saved.leaseUntil > Date.now();
          if (daily) {
            dailyRefreshDiagnostic = queued ? { state: "queued" } : completedDailyRefresh(saved.record, saved.dailyDay === dailyDay);
          }
          return reply(snapshot(saved.record, queued));
        }
        const saved = await timing.measure("sync", () => refreshPrivateProductsCache(db, identity.userId, {
          manual,
          trigger: daily ? "daily" : "manual",
          leaseToken: token,
          dailyDay,
        }));
        if (daily) dailyRefreshDiagnostic = { state: "completed", result: saved.payload?.partial ? "partial" : "success" };
        return reply(cachedResponse(saved, "updated", "已完成刷新。", Date.now()));
      } catch {
        const latest = await timing.measure("cache_read", () => loadSyncCache<PrivateProductsPayload>(db, identity.userId, privateCacheKey));
        if (daily) {
          const committed = await timing.measure("daily_check", () => dailyRefreshCompleted(db, identity.userId, dailyDay));
          dailyRefreshDiagnostic = completedDailyRefresh(latest, committed);
        }
        return browser ? browserResult(snapshot(latest)) : reply(snapshot(latest));
      }
    } finally {
      if (!handedOff) await timing.measure("lock_release", () => releaseRefresh(db, identity.userId, token));
    }
  });
}

function completedDailyRefresh(record: SyncCacheRecord<PrivateProductsPayload> | null, committed: boolean): DailyRefreshDiagnostic {
  if (!committed) return { state: "interrupted" };
  if (record?.lastError) return { state: "failed" };
  return { state: "completed", result: record?.payload?.partial ? "partial" : record?.payload ? "success" : "unknown" };
}

function cachedResponse(
  record: SyncCacheRecord<PrivateProductsPayload>,
  state: SyncCacheState,
  statusText: string,
  now: number,
) {
  const payload = record.payload!;
  const failures = payload.failures ?? legacyFailures(payload.note);
  const failed = state === "error" || Boolean(record.lastError);
  const responseFailures = state === "syncing" ? [] : failed ? ["产品和持仓数据更新失败"] : failures.map(sanitizeSyncFailure);
  return NextResponse.json({
    ...payload,
    products: payload.products?.map(normalizeStoredProductRate),
    rates: payload.rates.map(normalizeStoredLiveRate),
    partial: state === "syncing" ? false : payload.partial,
    rateFallbacks: failed
      ? Object.fromEntries(payload.rates.map((rate) => [rate.productId, rate.fetchedAt || record.updatedAt]))
      : payload.rateFallbacks ?? {},
    holdingFallbacks: failed
      ? cachedHoldingTimes(payload.holdingUpdates, payload.holdingFallbacks ?? {}, record.updatedAt ?? payload.fetchedAt, payload.holdingFetchedAt)
      : payload.holdingFallbacks ?? {},
    holdingSyncStates: failed
      ? Object.fromEntries(Object.entries(payload.holdingSyncStates ?? {}).map(([id, status]) => [id, status === "not_configured" ? status : "error"]))
      : payload.holdingSyncStates,
    holdingPositions: payload.holdingPositions ?? [],
    fetchedAt: record.updatedAt ?? payload.fetchedAt,
    cache: syncCacheMetadata(record, state, now),
    note: state === "syncing" ? statusText : `${statusText} ${normalizeLegacyNote(payload.note)}`.trim(),
    failures: responseFailures,
    fallbackUpdatedAt: state === "syncing" ? null : payload.fallbackUpdatedAt
      ?? (state === "error" ? record.updatedAt : null),
  }, { headers: privateResponseHeaders });
}

function initialSyncingResponse(
  record: SyncCacheRecord<PrivateProductsPayload> | null,
  now: number,
  state: SyncCacheState = "syncing",
) {
  return NextResponse.json({
    products: [],
    rates: [],
    rateFallbacks: {},
    holdingUpdates: {},
    holdingSourceIds: [],
    holdingFallbacks: {},
    holdingSyncStates: {},
    holdingPositions: [],
    partial: false,
    note: state === "syncing" ? "正在更新数据中，请稍候。" : "尚无成功数据。",
    failures: [],
    fallbackUpdatedAt: null,
    cache: syncCacheMetadata(record, state, now),
  }, { headers: privateResponseHeaders });
}

function initialErrorResponse(
  record: SyncCacheRecord<PrivateProductsPayload>,
  now: number,
) {
  return NextResponse.json({
    error: "交易所数据暂时无法获取，且当前账户尚无成功缓存。",
    cache: syncCacheMetadata(record, "error", now),
  }, { status: 502, headers: privateResponseHeaders });
}
