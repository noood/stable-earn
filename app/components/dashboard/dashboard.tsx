"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiSettings } from "@/app/components/api-settings";
import { useDismissibleDetails } from "@/app/components/use-dismissible-details";
import { ProductRow, overflowFromFirstTier, formatSyncDateTime, type ManualProductPatch } from "@/app/components/dashboard/product-row";
import type { ProductHistoryPage } from "@/app/components/product-history";
import { ActionButton, Metric, MetricsPanel, ModalFrame } from "@/app/components/ui";
import { DashboardMetricsSkeleton, ProductTableSkeletonRows, metricDescriptions, metricLabels } from "@/app/components/dashboard/dashboard-skeleton";
import { DashboardFooter, DashboardPageFrame, DashboardProductTableSection, DashboardSyncNotice, FailureMessage, NavigationCalculatorButton, NavigationMoreIcon, NavigationRefreshIcon, ProductTableEmptyState, remainingHighYieldLabel } from "@/app/components/dashboard/dashboard-frame";
import { readSavedProductThreshold, useThresholdApply } from "@/app/components/dashboard/use-threshold-apply";
import { ProductThresholdSettings } from "@/app/components/dashboard/product-threshold-settings";
import { YieldCalculator } from "@/app/components/dashboard/yield-calculator";
import { MetricMotionLab, type MetricLabRun } from "@/app/components/dashboard/metric-motion-lab";
import { InfoTooltip } from "@/app/components/info-tooltip";
import { publishStartupDiagnostics, reportStartupDiagnostic, startupDiagnosticsEnabled, startupDiagnosticTime } from "@/app/components/startup-diagnostics";
import { formatStartupRequestTiming } from "@/lib/startup-timing-format";
import { effectiveApr, formatAmount, type Asset, type HoldingMap, type HoldingPosition, type HoldingSyncState, type Product, type ProductChangeEvent, type ProductHistorySummary, type ProductKind } from "@/lib/domain";
import { mergeProductHistorySummaries } from "@/lib/product-history-state";
import { queuedRefreshPollingIntervalMs, startDashboardPolling } from "@/lib/dashboard-polling";
import { fetchBrowserRefresh } from "@/lib/browser-refresh";
import { applyProductOverride, manualFirstTierIsUnlimited, productOverrideForSave, productTermDays, productTypeSelectionAvailable, type ProductOverride, type ProductOverrideMap } from "@/lib/product-overrides";
import { productInformationIssueLabel, productInformationIssues, productParticipatesInInterest } from "@/lib/product-status";
import { displayProductKind, productKindLabel } from "@/lib/product-kind";
import type { ApiFieldNotice } from "@/lib/live-rates";
import { completedDataSummary, dashboardReadState, noticeFailureText, scheduledRefreshPending, serverReadFailureMessage, syncFailureSummary, wholeSyncFailureSummary } from "@/lib/sync-notice";
import { publicDemoChangeEvents, publicDemoHoldings, publicDemoOverrides, publicDemoProducts } from "@/lib/public-demo";
import { accounts } from "@/lib/seed-data";
import { bestAvailableFirstTierProduct, coinbaseLendingRemainingCapacity, minimumOpportunityApr, productCanOfferYield, productHasKnownCapacity, totalHighYieldRemaining } from "@/lib/opportunity-policy";
import { buildManualChangeEvents, sameManualProduct } from "@/lib/product-change-events";
import { createLocalProductHistoryPreviewLoader } from "@/lib/product-history-preview";
import { userProductInputToProduct } from "@/lib/user-products";
import { hasCompletePurchaseTiming, summarizeHoldingTiming } from "@/lib/holding-timing";
import { readLocalPreviewOverrides, readLocalPreviewProductThreshold, saveLocalPreviewOverrides } from "@/lib/local-preview-storage";
import { compareTableProducts } from "@/lib/product-table-sort";
import { apyConversionDescription } from "@/lib/rate-quote";

type ApiResult = {
  dailyRefreshPending?: boolean;
  refreshQueued?: boolean;
  dailyRefresh?: { day: string; completed: boolean };
  dailyRefreshDiagnostic?: {
    state: "completed" | "queued" | "waiting" | "skipped" | "failed" | "interrupted";
    reason?: "refresh_in_progress" | "scheduled_retry_window" | "already_attempted_today";
    result?: "success" | "partial" | "unknown";
  };
  products?: Product[];
  productThreshold?: number;
  rates: Array<{
    productId: string;
    name?: string;
    apr: number;
    tierAprs?: number[];
    tiers?: Array<{ min: number; max: number | null; apr: number }>;
    fetchedAt: string;
    sourceLabel: string;
    productType?: "flexible" | "fixed";
    termDays?: number;
    minimumAmount?: number;
    subscriptionStartsAt?: string;
    subscriptionEndsAt?: string;
    availability?: Product["availability"];
    eligibilityRequired?: boolean;
    eligibilityLabel?: string;
    eligibilityStatus?: Product["eligibilityStatus"];
    rateCoverage?: Product["rateCoverage"];
    aprSource?: Product["aprSource"];
    aprFetchedAt?: string;
    capacitySource?: Product["capacitySource"];
    capacityFetchedAt?: string;
    externalProductId?: string;
    identityKey?: string;
  }>;
  rateFallbacks?: Record<string, string>;
  holdingUpdates?: HoldingMap;
  holdingSourceIds?: string[];
  holdingFallbacks?: Record<string, string>;
  holdingSyncStates?: Record<string, HoldingSyncState>;
  holdingPositions?: HoldingPosition[];
  apiFieldNotices?: ApiFieldNotice[];
  changeEvents?: ProductChangeEvent[];
  historySummaries?: ProductHistorySummary[];
  partial: boolean;
  note: string;
  fetchedAt?: string;
  fallbackUpdatedAt?: string | null;
  identityChanges?: Record<string, { state: "new" | "unchanged" | "changed"; previousKey?: string; currentKey?: string }>;
  failures?: string[];
  configuredWalletChains?: string[];
  cache?: {
    state: "fresh" | "updated" | "stale" | "syncing" | "error";
    updatedAt: string | null;
    expiresAt: string | null;
    lastAttemptAt: string | null;
    lastError: string | null;
    scheduledAt?: string | null;
    scheduledState?: "scheduled" | "syncing" | "overdue" | "disabled";
  };
};
type HoldingsApiResult = { products?: Product[]; holdings: HoldingMap; overrides: ProductOverrideMap; manualProducts: Product[]; hiddenProductIds?: string[]; savedProductThreshold?: number; found: boolean };
type PortfolioChanges = {
  holdingProductIds: string[];
  overrideProductIds: string[];
  manualProductIds: string[];
  deletedManualProductIds: string[];
  hiddenProductIds?: string[];
  source?: ProductChangeEvent["source"];
};
type EditConfirmation = (
  | { kind: "asset"; asset: Asset }
  | { kind: "refresh" }
  | { kind: "product-threshold"; continueToSettings?: boolean }
) & { open: boolean };
type DashboardMetricTexts = Record<"totalHolding" | "portfolioApr" | "dailyIncome" | "bestApr" | "highYieldLeft" | "tierOneOverflow", string>;
type DashboardMetricRoll = { id: number; from?: Partial<DashboardMetricTexts>; target?: DashboardMetricTexts };
const emptyHoldings: HoldingMap = {};
const holdingSaveErrorMessage = "保存失败，请检查网络后重试；表格中的修改仍然保留。";

export function Dashboard({ mode, localPreview = false, initialAsset }: { mode: "demo" | "private"; localPreview?: boolean; initialAsset?: Asset }) {
  const [firstRenderAt] = useState(() => performance.now());
  const router = useRouter();
  const isDemo = mode === "demo";
  useLayoutEffect(() => {
    if (isDemo || !startupDiagnosticsEnabled()) return;
    const committedAt = performance.now();
    const renderedAt = firstRenderAt;
    const loadedAt = startupDiagnosticTime("dashboard-module");
    reportStartupDiagnostic("dashboard-render", "界面首次渲染开始", `${loadedAt === undefined ? "" : `模块完成后 ${Math.round(renderedAt - loadedAt)}ms · `}导航后 ${Math.round(renderedAt)}ms`, renderedAt, false);
    reportStartupDiagnostic("dashboard-commit", "界面首次 DOM 提交", `渲染到提交 ${Math.round(committedAt - renderedAt)}ms · 导航后 ${Math.round(committedAt)}ms`, committedAt, false);
  }, [firstRenderAt, isDemo]);
  const [asset, setAsset] = useState<Asset>(() => {
    if (initialAsset) return initialAsset;
    if (typeof window === "undefined") return "USDT";
    const value = new URLSearchParams(window.location.search).get("asset")?.toUpperCase();
    return value === "USDT" || value === "USDC" || value === "USDGO" || value === "BTC" ? value : "USDT";
  });
  // Private products come from the account-scoped catalogue. Keep the initial
  // state empty so a new account never briefly falls back to the global seed
  // directory while its catalogue is loading.
  const [products, setProducts] = useState(() => isDemo ? publicDemoProducts : []);
  const [appliedProductThreshold, setAppliedProductThreshold] = useState<number>();
  const productThreshold = appliedProductThreshold ?? minimumOpportunityApr;
  const [savedProductThreshold, setSavedProductThreshold] = useState<number>();
  const [thresholdSettings, setThresholdSettings] = useState({ open: false, openingId: 0 });
  const [manualProducts, setManualProducts] = useState<Product[]>([]);
  const [holdings, setHoldings] = useState<HoldingMap>(isDemo ? publicDemoHoldings : emptyHoldings);
  const [productOverrides, setProductOverrides] = useState<ProductOverrideMap>(isDemo ? publicDemoOverrides : {});
  const [holdingsReady, setHoldingsReady] = useState(isDemo);
  const [personalDataError, setPersonalDataError] = useState(false);
  const [personalDataLoading, setPersonalDataLoading] = useState(false);
  const personalDataReadyRef = useRef(isDemo);
  const personalDataLoadingRef = useRef(false);
  const [editing, setEditing] = useState(false);
  const [draftHoldings, setDraftHoldings] = useState<HoldingMap>(emptyHoldings);
  const [draftOverrides, setDraftOverrides] = useState<ProductOverrideMap>({});
  const [draftManualProducts, setDraftManualProducts] = useState<Product[]>([]);
  const [deletedManualProductIds, setDeletedManualProductIds] = useState<string[]>([]);
  const [hiddenProductIds, setHiddenProductIds] = useState<string[]>([]);
  const [draftHiddenProductIds, setDraftHiddenProductIds] = useState<string[]>([]);
  const [editConfirmation, setEditConfirmation] = useState<EditConfirmation | null>(null);
  const [productRemoval, setProductRemoval] = useState<{ productId: string; manual: boolean; open: boolean } | null>(null);
  const [savingHoldings, setSavingHoldings] = useState(false);
  const [holdingSaveError, setHoldingSaveError] = useState(false);
  const [rateFallbacks, setRateFallbacks] = useState<Record<string, string>>({});
  const [apiHoldingProductIds, setApiHoldingProductIds] = useState<Set<string>>(() => new Set());
  const [holdingFallbacks, setHoldingFallbacks] = useState<Record<string, string>>({});
  const [holdingSyncStates, setHoldingSyncStates] = useState<ApiResult["holdingSyncStates"]>({});
  const [holdingPositions, setHoldingPositions] = useState<HoldingPosition[]>([]);
  const [coinbaseRemaining, setCoinbaseRemaining] = useState(0);
  const [changeEvents, setChangeEvents] = useState<ProductChangeEvent[]>(() => isDemo ? publicDemoChangeEvents : []);
  const [historySummaries, setHistorySummaries] = useState<ProductHistorySummary[]>();
  const [showApiSettings, setShowApiSettings] = useState(false);
  const [calculator, setCalculator] = useState({ open: false, openingId: 0 });
  const [apiSettingsMounted, setApiSettingsMounted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hasSyncFailure, setHasSyncFailure] = useState(false);
  const [{ failures: syncFailures, configuredWalletChains }, setSyncFailureState] = useState<{
    failures: string[];
    configuredWalletChains?: string[];
  }>({ failures: [] });
  const [apiFieldNotices, setApiFieldNotices] = useState<NonNullable<ApiResult["apiFieldNotices"]>>([]);
  const [syncing, setSyncing] = useState(false);
  const [queuedRefresh, setQueuedRefresh] = useState(false);
  const [refreshingExchange, setRefreshingExchange] = useState(false);
  const [manualRefreshInProgress, setManualRefreshInProgress] = useState(false);
  const [syncCache, setSyncCache] = useState<ApiResult["cache"]>();
  const [productSnapshotReady, setProductSnapshotReady] = useState(false);
  const [openingLoading, setOpeningLoading] = useState(!isDemo);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const dailyRefreshPendingRef = useRef(!isDemo && !localPreview);
  const refreshInFlightRef = useRef(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const productRequestGenerationRef = useRef(0);
  const lastProductRequestAtRef = useRef<number | null>(null);
  const manualRefreshInFlightRef = useRef(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const productOverridesRef = useRef<ProductOverrideMap>({});
  const manualProductsRef = useRef<Product[]>([]);
  const hiddenProductIdsRef = useRef<string[]>([]);
  const holdingsRef = useRef<HoldingMap>(holdings);
  const [metricRoll, setMetricRoll] = useState<DashboardMetricRoll | null>({ id: 0 });
  const currentMetricValues = useRef<DashboardMetricTexts | null>(null);
  const metricRollId = useRef(0);
  const latestMetricSnapshotAt = useRef(Number.NEGATIVE_INFINITY);
  const [attentionFlash, setAttentionFlash] = useState<number>();
  const attentionFlashId = useRef(0);
  const valueViewVersion = useRef(0);
  const motionPreviewStep = useRef(0);
  const previewScenario = localPreview && typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("syncScenario") : null;
  const valueRefreshPreview = previewScenario === "value-refresh";
  const historyPreviewLoader = useMemo(() => localPreview ? createLocalProductHistoryPreviewLoader() : null, [localPreview]);
  const previewAt = localPreview && typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("previewAt") : null;
  const previewQuery = localPreview ? `?preview=1${previewScenario ? `&syncScenario=${encodeURIComponent(previewScenario)}` : ""}${previewAt ? `&previewAt=${encodeURIComponent(previewAt)}` : ""}` : "";
  const startupDiagnosticsQuery = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("diagnostics") === "1"
    ? `${previewQuery ? "&" : "?"}diagnostics=1` : "";
  const historyQuery = `${previewQuery || startupDiagnosticsQuery ? "&" : "?"}history=summary`;
  const holdingsEndpoint = `/private/api/holdings${previewQuery}${startupDiagnosticsQuery}${historyQuery}`;
  const productsEndpoint = `/private/api/products${previewQuery}${startupDiagnosticsQuery}${historyQuery}`;
  const previewThresholdQuery = () => localPreview ? `&productThreshold=${readLocalPreviewProductThreshold()}` : "";
  function refreshEndpoint(manual = false) {
    const daily = !manual && dailyRefreshPendingRef.current;
    const flag = manual ? "refresh=1" : daily ? "visit=1" : "";
    const url = flag ? `${productsEndpoint}${productsEndpoint.includes("?") ? "&" : "?"}${flag}` : productsEndpoint;
    return { url, method: manual || daily ? "POST" as const : "GET" as const };
  }

  function openPrivateDashboard() {
    router.push(`/private?asset=${encodeURIComponent(asset)}`);
  }

  function clearValueMotion() {
    valueViewVersion.current += 1;
    setMetricRoll(null);
    setAttentionFlash(undefined);
  }

  function selectAsset(nextAsset: Asset) {
    clearValueMotion();
    setAsset(nextAsset);
  }

  function openApiSettings() {
    setApiSettingsMounted(true);
    setShowApiSettings(true);
  }

  useEffect(() => {
    const url = new URL(window.location.href);
    if (asset === "USDT") url.searchParams.delete("asset");
    else url.searchParams.set("asset", asset);
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }, [asset]);

  useEffect(() => {
    if (isDemo) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("settings") !== "api") return;
    url.searchParams.delete("settings");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    const openTimer = window.setTimeout(() => {
      setApiSettingsMounted(true);
      setShowApiSettings(true);
    }, 0);
    return () => window.clearTimeout(openTimer);
  }, [isDemo]);

  useEffect(() => { productOverridesRef.current = productOverrides; }, [productOverrides]);
  useEffect(() => { manualProductsRef.current = manualProducts; }, [manualProducts]);
  useEffect(() => { hiddenProductIdsRef.current = hiddenProductIds; }, [hiddenProductIds]);
  useEffect(() => { holdingsRef.current = holdings; }, [holdings]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function loadPersonalData(): Promise<HoldingMap | null> {
    const generation = productRequestGenerationRef.current;
    const startedAt = performance.now();
    setPersonalDataLoading(true);
    reportStartupDiagnostic("holdings", "持仓数据接口", "请求中");
    let responseStatus: number | null = null;
    let response: Response | null = null;
    function timing(outcome: string) {
      return `${outcome} · ${formatStartupRequestTiming(response?.headers?.get("server-timing"), startedAt, performance.now())}`;
    }
    try {
      response = await fetch(holdingsEndpoint, { cache: "no-store" });
      responseStatus = response.status;
      if (!response.ok) throw new Error("account holdings unavailable");
      const data = await response.json() as HoldingsApiResult;
      if (generation !== productRequestGenerationRef.current) return null;
      reportStartupDiagnostic("holdings", "持仓数据接口", timing(`HTTP ${response.status}`));
      if (data.products) setProducts(data.products);
      const threshold = localPreview ? readLocalPreviewProductThreshold() : data.savedProductThreshold;
      if (typeof threshold === "number") setSavedProductThreshold((current) => current ?? threshold);
      const loadedOverrides = data.overrides ?? {};
      const nextOverrides = localPreview
        ? { ...loadedOverrides, ...readLocalPreviewOverrides() }
        : loadedOverrides;
      setProductOverrides(nextOverrides);
      setManualProducts(data.manualProducts ?? []);
      const hiddenIds = data.hiddenProductIds ?? [];
      setHiddenProductIds(hiddenIds);
      productOverridesRef.current = nextOverrides;
      manualProductsRef.current = data.manualProducts ?? [];
      hiddenProductIdsRef.current = hiddenIds;
      const next = { ...emptyHoldings, ...data.holdings };
      setHoldings(next);
      holdingsRef.current = next;
      personalDataReadyRef.current = true;
      setPersonalDataError(false);
      return next;
    } catch {
      if (generation !== productRequestGenerationRef.current) return null;
      reportStartupDiagnostic("holdings", "持仓数据接口", timing(responseStatus === null ? "网络请求失败" : `HTTP ${responseStatus}，响应读取失败`));
      // A failed read is not an empty portfolio. Keep any existing data.
      personalDataReadyRef.current = false;
      setPersonalDataError(true);
      return null;
    } finally {
      if (generation === productRequestGenerationRef.current) setPersonalDataLoading(false);
    }
  }

  async function retryPersonalData() {
    if (personalDataLoadingRef.current) return false;
    clearValueMotion();
    const generation = productRequestGenerationRef.current;
    personalDataLoadingRef.current = true;
    setOpeningLoading(true);
    try {
      const loaded = await loadPersonalData();
      if (loaded === null || generation !== productRequestGenerationRef.current) return false;
      setHoldingsReady(true);
      const cacheRead = await refreshRates(loaded, { cacheOnly: true });
      if (generation !== productRequestGenerationRef.current) return false;
      if (dailyRefreshPendingRef.current) return await refreshRates(holdingsRef.current, { suppressMetricRoll: true });
      return cacheRead;
    } finally {
      if (generation === productRequestGenerationRef.current) {
        personalDataLoadingRef.current = false;
        setOpeningLoading(false);
      }
    }
  }

  useEffect(() => {
    async function initialize() {
      if (isDemo) {
        setHoldings(publicDemoHoldings);
        setProductOverrides(publicDemoOverrides);
        setHoldingsReady(true);
        return;
      }
      void fetch("/private/api/session", { cache: "no-store" })
        .then((response) => {
          reportStartupDiagnostic("session", "登录状态接口", `HTTP ${response.status}`);
          return response.ok ? response.json() as Promise<{ email: string }> : Promise.reject();
        })
        .then((session) => setUserEmail(session.email))
        .catch(() => {
          reportStartupDiagnostic("session-error", "登录状态读取", "网络或响应读取失败");
          setUserEmail(null);
        });
      const initializationStartedAt = performance.now();
      reportStartupDiagnostic("initialization", "页面初始化", `已开始 · 页面导航后 ${Math.round(initializationStartedAt)}ms`);
      setLoading(true);
      // Show the saved snapshot before requesting today's opening refresh.
      const productsRequestStartedAt = performance.now();
      const generation = productRequestGenerationRef.current;
      lastProductRequestAtRef.current = productsRequestStartedAt;
      const productsResponse = fetch(productsEndpoint + previewThresholdQuery(), { cache: "no-store" });
      // The fetch may fail before holdings finish. refreshRates handles the original rejection.
      void productsResponse.catch(() => undefined);
      personalDataLoadingRef.current = true;
      try {
        const loaded = await loadPersonalData();
        if (generation !== productRequestGenerationRef.current) return;
        setHoldingsReady(loaded !== null);
        await refreshRates(loaded ?? holdingsRef.current, { response: productsResponse, cacheOnly: true, startedAt: productsRequestStartedAt });
        // An unreadable cache does not consume or cancel today's exchange attempt.
        if (generation === productRequestGenerationRef.current && dailyRefreshPendingRef.current) await refreshRates(holdingsRef.current);
      } finally {
        if (generation === productRequestGenerationRef.current) {
          personalDataLoadingRef.current = false;
          setOpeningLoading(false);
          reportStartupDiagnostic("opening-complete", "首次打开流程结束", `耗时 ${Math.round(performance.now() - initializationStartedAt)}ms · 页面导航后 ${Math.round(performance.now())}ms`);
        }
      }
    }

    const effectStartedAt = performance.now();
    const moduleLoadedAt = startupDiagnosticTime("dashboard-module");
    const committedAt = startupDiagnosticTime("dashboard-commit");
    reportStartupDiagnostic(
      "dashboard-effect",
      "初始化任务准备",
      `${committedAt === undefined ? "" : `DOM 提交后 ${Math.round(effectStartedAt - committedAt)}ms · `}${moduleLoadedAt === undefined ? "模块完成时间未记录" : `模块加载后 ${Math.round(effectStartedAt - moduleLoadedAt)}ms`} · 页面导航后 ${Math.round(effectStartedAt)}ms`,
    );
    const frameRequestedAt = performance.now();
    const frame = window.requestAnimationFrame(() => {
      const frameStartedAt = performance.now();
      reportStartupDiagnostic(
        "dashboard-frame",
        "下一帧开始初始化",
        `等待 ${Math.round(frameStartedAt - frameRequestedAt)}ms · 页面导航后 ${Math.round(frameStartedAt)}ms`,
      );
      void initialize();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
    // Initial load intentionally runs once for each fixed dashboard mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshRates(baseHoldings: HoldingMap = holdings, options?: { manual?: boolean; response?: Promise<Response>; silent?: boolean; cacheOnly?: boolean; startedAt?: number; suppressMetricRoll?: boolean; settingsChanged?: boolean }) {
    if (refreshInFlightRef.current) return false;
    refreshInFlightRef.current = true;
    const generation = productRequestGenerationRef.current;
    const startedAt = options?.startedAt ?? performance.now();
    const refreshingDaily = !options?.manual && !options?.cacheOnly && dailyRefreshPendingRef.current;
    const isLaterRefresh = !options?.settingsChanged && (options?.manual || options?.silent);
    const previewStep = valueRefreshPreview && !options?.response && !options?.cacheOnly ? ++motionPreviewStep.current : 0;
    const viewVersion = valueViewVersion.current;
    if (isLaterRefresh) setAttentionFlash(undefined);
    const diagnosticKey = options?.cacheOnly ? "product-cache" : options?.manual ? "manual-refresh" : refreshingDaily ? "daily-refresh" : "product-poll";
    const diagnosticLabel = options?.cacheOnly ? "产品缓存读取" : options?.manual ? "手动刷新" : refreshingDaily ? "每日刷新请求" : "产品缓存轮询";
    let response: Response | null = null;
    function dailyRefreshOutcome(data?: ApiResult | null) {
      const diagnostic = data?.dailyRefreshDiagnostic;
      if (!diagnostic) return "服务端未提供执行结果";
      if (diagnostic.state === "queued") return "已提交同步，等待合并结果";
      if (diagnostic.state === "waiting") {
        return diagnostic.reason === "scheduled_retry_window"
          ? "等待后台计划刷新窗口结束，尚未执行"
          : "已有同步正在进行，尚未执行";
      }
      if (diagnostic.state === "skipped") return "今天的刷新尝试已处理，本次只读取缓存";
      if (diagnostic.state === "failed") return "本次已执行，但同步失败并保留缓存";
      if (diagnostic.state === "interrupted") return "请求已开始，但没有最终保存结果";
      if (diagnostic.result === "partial") return "本次已执行并保存部分结果";
      if (diagnostic.result === "unknown") return "本次已处理，但无法确认保存结果";
      return "本次已执行并保存完整结果";
    }
    function timing(outcome: string) {
      return `${outcome} · ${formatStartupRequestTiming(response?.headers?.get("server-timing"), startedAt, performance.now())}`;
    }
    function applyDailyRefreshStatus(data?: Pick<ApiResult, "dailyRefreshPending" | "dailyRefresh"> | null) {
      if (options?.cacheOnly) {
        // Only an explicit server marker can skip today's opening request.
        // Missing metadata/read errors must preserve the pending opportunity.
        if (data?.dailyRefresh?.completed === true && /^\d{4}-\d{2}-\d{2}$/.test(data.dailyRefresh.day)) {
          dailyRefreshPendingRef.current = false;
          reportStartupDiagnostic("daily-refresh", "每日刷新请求", "无需请求：服务端确认今日尝试已完成");
        }
      } else if (!options?.manual) {
        dailyRefreshPendingRef.current = data?.dailyRefreshPending === true;
      }
    }
    reportStartupDiagnostic(diagnosticKey, diagnosticLabel, "请求中");
    if (!options?.silent) setLoading(true);
    if (options?.manual || refreshingDaily) setRefreshingExchange(true);
    try {
      const endpoint = options?.cacheOnly ? { url: productsEndpoint, method: "GET" as const } : refreshEndpoint(options?.manual);
      const url = endpoint.url + previewThresholdQuery() + (previewStep ? `&motionStep=${previewStep}` : "");
      if (!options?.response) lastProductRequestAtRef.current = performance.now();
      response = await (options?.response ?? (endpoint.method === "POST" && !localPreview
        ? fetchBrowserRefresh(url, fetch)
        : fetch(url, { method: endpoint.method, cache: "no-store" })));
      if (generation !== productRequestGenerationRef.current) return false;
      if (!response.ok) {
        const errorData = await response.json().catch(() => null) as Pick<ApiResult, "cache" | "dailyRefreshPending" | "dailyRefreshDiagnostic" | "dailyRefresh" | "historySummaries"> | null;
        if (generation !== productRequestGenerationRef.current) return false;
        const result = refreshingDaily ? dailyRefreshOutcome(errorData as ApiResult | null) : `HTTP ${response.status}`;
        reportStartupDiagnostic(diagnosticKey, diagnosticLabel, timing(`${result} · HTTP ${response.status}`));
        applyDailyRefreshStatus(errorData);
        if (errorData?.cache?.state === "error") {
          if (errorData.historySummaries) setHistorySummaries((current) => mergeProductHistorySummaries(current, errorData.historySummaries!));
          setProductSnapshotReady(true);
          setSyncCache(errorData.cache);
          setCoinbaseRemaining(0);
          setSyncing(false);
          setQueuedRefresh(false);
          setHasSyncFailure(true);
          setSyncFailureState({ failures: ["产品和持仓数据更新失败"] });
          setLastUpdated(errorData.cache.updatedAt);
          setClock(Date.now());
          return true;
        }
        throw new Error("rate refresh failed");
      }
      const data = await response.json() as ApiResult;
      if (generation !== productRequestGenerationRef.current) return false;
      const result = refreshingDaily ? `${dailyRefreshOutcome(data)} · HTTP ${response.status}` : `HTTP ${response.status}`;
      reportStartupDiagnostic(diagnosticKey, diagnosticLabel, timing(result));
      applyDailyRefreshStatus(data);
      setProductSnapshotReady(true);
      setSyncCache(data.cache);
      const hardFailure = data.cache?.state === "stale" || data.cache?.state === "error";
      const failures = data.failures?.filter(Boolean) ?? [];
      setSyncing(data.cache?.state === "syncing");
      setQueuedRefresh((current) => data.cache?.state === "syncing" && (current || data.refreshQueued === true));
      setHasSyncFailure(hardFailure || data.partial || failures.length > 0);
      setSyncFailureState({ failures, configuredWalletChains: data.configuredWalletChains });
      setApiFieldNotices(data.apiFieldNotices ?? []);
      setRateFallbacks(data.rateFallbacks ?? {});
      setApiHoldingProductIds(new Set(data.holdingSourceIds ?? Object.keys(data.holdingUpdates ?? {})));
      setHoldingFallbacks(data.holdingFallbacks ?? {});
      setHoldingSyncStates(data.holdingSyncStates ?? {});
      setHoldingPositions(data.holdingPositions ?? []);
      const incomingEvents = data.changeEvents ?? [];
      setChangeEvents((current) => {
        if (!valueRefreshPreview) return incomingEvents;
        const readEvents = new Map(current.filter((event) => event.readAt).map((event) => [event.id, event.readAt]));
        return incomingEvents.map((event) => !event.readAt && readEvents.has(event.id)
          ? { ...event, readAt: readEvents.get(event.id) } : event);
      });
      setHistorySummaries((current) => data.historySummaries ? mergeProductHistorySummaries(current, data.historySummaries) : undefined);
      // The API response is authoritative. An empty list means this account
      // has no discovered products yet; do not repopulate the old global seed
      // directory on the client.
      const nextProducts: Product[] = data.products ?? [];
      setProducts(nextProducts);
      // Shared allowance uses the returned vault balances, including a hidden zero row.
      setCoinbaseRemaining(hardFailure ? 0 : coinbaseLendingRemainingCapacity(
        nextProducts, data.holdingUpdates ?? {},
        (product) => data.holdingSyncStates?.[product.id] === "synced" && !data.holdingFallbacks?.[product.id],
      ));
      setAppliedProductThreshold(data.productThreshold ?? minimumOpportunityApr);
      const positivePositionIds = new Set((data.holdingPositions ?? [])
        .filter((position) => Number(position.amount) > 0)
        .map((position) => position.productId));
      const nextHiddenProductIds = hiddenProductIdsRef.current.filter((productId) => (
        Number(data.holdingUpdates?.[productId] ?? 0) <= 0 && !positivePositionIds.has(productId)
      ));
      if (nextHiddenProductIds.length !== hiddenProductIdsRef.current.length) {
        hiddenProductIdsRef.current = nextHiddenProductIds;
        setHiddenProductIds(nextHiddenProductIds);
      }
      const acceptedHoldingUpdates = Object.fromEntries(Object.entries(data.holdingUpdates ?? {}).filter(([productId]) => (
        nextProducts.find((product) => product.id === productId)?.holdingDataMode === "api"
        && !nextHiddenProductIds.includes(productId)
      )));
      if (!isDemo && Object.keys(acceptedHoldingUpdates).length > 0) {
        // Merge onto the holdings as they are now: a save made while this request was in flight must survive.
        const next = { ...holdingsRef.current, ...acceptedHoldingUpdates };
        setHoldings(next);
        holdingsRef.current = next;
      }
      const completedInSameView = viewVersion === valueViewVersion.current && !hardFailure
        && data.cache?.state !== "syncing";
      // A poll can discover a sync committed elsewhere. Seeing the same cache again must not replay it.
      const snapshotAt = Date.parse(data.cache?.updatedAt ?? "");
      const newSnapshot = snapshotAt > latestMetricSnapshotAt.current;
      if (newSnapshot) latestMetricSnapshotAt.current = snapshotAt;
      if (!options?.cacheOnly) {
        if (newSnapshot && completedInSameView && !data.dailyRefreshPending && !options?.suppressMetricRoll && currentMetricValues.current) {
          setMetricRoll({ id: ++metricRollId.current, from: currentMetricValues.current });
        } else if (newSnapshot || !completedInSameView) {
          setMetricRoll((roll) => roll?.target ? null : roll);
        }
      }
      if (isLaterRefresh && completedInSameView) setAttentionFlash(++attentionFlashId.current);
      const updatedAt = data.cache?.updatedAt
        ?? data.fetchedAt
        ?? data.rates.reduce<string | null>((latest, rate) => !latest || rate.fetchedAt > latest ? rate.fetchedAt : latest, null);
      setLastUpdated(updatedAt);
      setClock(Date.now());
      return true;
    } catch {
      if (generation !== productRequestGenerationRef.current) return false;
      reportStartupDiagnostic(diagnosticKey, diagnosticLabel, timing("请求或响应读取失败"));
      if (options?.silent && queuedRefresh) return false;
      // A network/read failure does not start a repeating exchange retry loop.
      if (!options?.manual && !options?.cacheOnly) dailyRefreshPendingRef.current = false;
      setCoinbaseRemaining(0);
      setSyncing(false);
      setQueuedRefresh(false);
      if (!options?.silent) {
        setHasSyncFailure(true);
        setSyncFailureState({ failures: ["页面数据读取失败"] });
      }
      return false;
    } finally {
      if (generation === productRequestGenerationRef.current) {
        refreshInFlightRef.current = false;
        setRefreshCount((count) => count + 1);
        setRefreshingExchange(false);
        if (!options?.silent) setLoading(false);
      }
    }
  }

  useEffect(() => {
    // Keep polling even when the first request failed and there is no cache
    // timestamp yet; a later scheduled refresh should appear without reload.
    if (isDemo || editing || openingLoading || (!holdingsReady && !dailyRefreshPendingRef.current)) return;
    return startDashboardPolling({
      ...(queuedRefresh ? { intervalMs: queuedRefreshPollingIntervalMs } : {}),
      isHidden: () => document.hidden,
      canPoll: () => !refreshInFlightRef.current && (personalDataReadyRef.current || dailyRefreshPendingRef.current),
      lastRequestAt: () => lastProductRequestAtRef.current,
      poll: () => { void refreshRates(holdingsRef.current, { silent: true }); },
      now: () => performance.now(),
      setTimer: (callback, delay) => window.setTimeout(callback, delay),
      clearTimer: (timer) => window.clearTimeout(timer),
      subscribeVisibility: (callback) => {
        document.addEventListener("visibilitychange", callback);
        return () => document.removeEventListener("visibilitychange", callback);
      },
    });
    // Polls only read cache once this opening's daily refresh has been handled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, holdingsReady, isDemo, openingLoading, productsEndpoint, queuedRefresh]);

  async function persistPortfolio(next: HoldingMap, overrides: ProductOverrideMap, nextManualProducts: Product[], changes: PortfolioChanges) {
    const manualProductIds = new Set(changes.manualProductIds);
    const response = await fetch(holdingsEndpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        holdings: Object.fromEntries(changes.holdingProductIds.map((productId) => [productId, next[productId] ?? 0])),
        overrides: Object.fromEntries(changes.overrideProductIds.map((productId) => [productId, overrides[productId]])),
        changedHoldingProductIds: changes.holdingProductIds,
        changedOverrideProductIds: changes.overrideProductIds,
        manualProducts: nextManualProducts.filter((product) => manualProductIds.has(product.id)).map(manualProductPayload),
        deletedManualProductIds: changes.deletedManualProductIds,
        source: changes.source,
        ...(changes.hiddenProductIds ? { hiddenProductIds: changes.hiddenProductIds } : {}),
      }),
    });
    if (!response.ok) throw new Error("cloud save failed");
    return response.json() as Promise<{ updatedAt: string; changeEvents?: ProductChangeEvent[]; historySummaries?: ProductHistorySummary[] }>;
  }

  async function savePortfolio(nextHoldings: HoldingMap, nextOverrides: ProductOverrideMap, nextManualProducts: Product[], nextHiddenProductIds: string[], changes: PortfolioChanges) {
    const previousHoldings = holdings;
    const previousOverrides = productOverrides;
    const previousManualProducts = manualProducts;
    const previousHiddenProductIds = hiddenProductIds;
    setHoldings(nextHoldings);
    setProductOverrides(nextOverrides);
    setManualProducts(nextManualProducts);
    setHiddenProductIds(nextHiddenProductIds);
    hiddenProductIdsRef.current = nextHiddenProductIds;
    try {
      const result = await persistPortfolio(nextHoldings, nextOverrides, nextManualProducts, changes);
      const savedOverrideUpdates = Object.fromEntries(changes.overrideProductIds.map((productId) => [productId, {
        apr: nextOverrides[productId]?.apr ?? null,
        firstTierLimit: nextOverrides[productId]?.firstTierLimit ?? null,
        ...(nextOverrides[productId]?.firstTierUnlimited !== undefined ? { firstTierUnlimited: nextOverrides[productId].firstTierUnlimited } : {}),
        termDays: nextOverrides[productId]?.termDays ?? null,
        purchaseDate: nextOverrides[productId]?.purchaseDate ?? null,
        manualKind: nextOverrides[productId]?.manualKind ?? null,
        updatedAt: result.updatedAt,
      }]));
      if (localPreview) saveLocalPreviewOverrides({ ...nextOverrides, ...savedOverrideUpdates });
      setProductOverrides((current) => ({
        ...current,
        ...savedOverrideUpdates,
      }));
      if (!isDemo) {
        setChangeEvents(result.changeEvents ?? []);
        if (result.historySummaries) setHistorySummaries((current) => mergeProductHistorySummaries(current, result.historySummaries!));
      }
      return true;
    } catch {
      setHoldings(previousHoldings);
      setProductOverrides(previousOverrides);
      setManualProducts(previousManualProducts);
      setHiddenProductIds(previousHiddenProductIds);
      hiddenProductIdsRef.current = previousHiddenProductIds;
      return false;
    }
  }

  function beginEditing() {
    if (!canEdit) return;
    clearValueMotion();
    setDraftHoldings({ ...holdings });
    setDraftOverrides(structuredClone(productOverrides));
    setDraftManualProducts(structuredClone(manualProducts));
    setDraftHiddenProductIds([...hiddenProductIds]);
    setDeletedManualProductIds([]);
    setProductRemoval(null);
    setHoldingSaveError(false);
    setEditing(true);
  }

  function cancelEditing() {
    if (savingHoldings) return;
    setDraftHoldings({ ...holdings });
    setDraftOverrides(structuredClone(productOverrides));
    setDraftManualProducts(structuredClone(manualProducts));
    setDraftHiddenProductIds([...hiddenProductIds]);
    setDeletedManualProductIds([]);
    setProductRemoval(null);
    setHoldingSaveError(false);
    setEditing(false);
  }

  function updateDraftOverride(productId: string, patch: Partial<ProductOverride>) {
    setDraftOverrides((current) => ({
      ...current,
      [productId]: {
        ...(current[productId] ?? productOverrides[productId] ?? {
          apr: null, firstTierLimit: null, termDays: null,
          purchaseDate: null, updatedAt: null, manualKind: null,
        }),
        ...patch,
      },
    }));
  }

  function addManualProduct() {
    const id = `manual-${crypto.randomUUID()}`;
    const account = accounts.find((candidate) => candidate.id === "binance-bahrain") ?? accounts[0];
    const product = userProductInputToProduct({
      id,
      accountId: account.id,
      asset,
      manualKind: "flexible",
      termDays: null,
    });
    setDraftManualProducts((current) => [...current, product]);
    setDraftHoldings((current) => ({ ...current, [id]: 0 }));
    setDraftOverrides((current) => ({ ...current, [id]: { apr: null, firstTierLimit: null, termDays: null, purchaseDate: null, updatedAt: null } }));
  }

  function updateDraftManualProduct(productId: string, patch: ManualProductPatch) {
    setDraftManualProducts((current) => current.map((product) => {
      if (product.id !== productId) return product;
      if (product.productDataMode !== "manual") return product;
      const next = { ...product, ...patch };
      const account = accounts.find((candidate) => candidate.id === next.accountId) ?? accounts[0];
      const kind = next.manualKind ?? "flexible";
      return userProductInputToProduct({
        id: next.id,
        accountId: account.id,
        asset: next.asset,
        manualKind: kind,
        termDays: next.termDays ?? null,
      });
    }));
  }

  function deleteDraftProduct(productId: string) {
    const userProduct = draftManualProducts.some((product) => product.id === productId);
    if (userProduct) setDraftManualProducts((current) => current.filter((product) => product.id !== productId));
    else {
      const listedProduct = products.find((product) => product.id === productId);
      if (!listedProduct) return;
      setDraftHiddenProductIds((current) => [...new Set([...current, productId])]);
    }
    setDraftHoldings((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== productId)) as HoldingMap);
    setDraftOverrides((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== productId)) as ProductOverrideMap);
    if (manualProducts.some((product) => product.id === productId)) {
      setDeletedManualProductIds((current) => [...new Set([...current, productId])]);
    }
    closeProductRemoval();
  }

  function closeProductRemoval() {
    setProductRemoval((current) => current && { ...current, open: false });
  }

  async function finishEditing(): Promise<HoldingMap | null> {
    const hiddenProductIdSet = new Set(draftHiddenProductIds);
    const savedManualProducts = draftManualProducts.map((product) => ({ ...product, termDays: productTermDays(product) ?? undefined }));
    const workingProducts = [...products.filter((product) => !hiddenProductIdSet.has(product.id)), ...savedManualProducts];
    const savedOverrides = Object.fromEntries(Object.entries(draftOverrides).map(([id, override]) => {
      const product = workingProducts.find((product) => product.id === id);
      return [id, product ? productOverrideForSave(product, override) : override];
    }));
    const holdingProductIds = workingProducts.flatMap((product) => (
      (draftHoldings[product.id] ?? 0) !== (holdings[product.id] ?? 0) ? [product.id] : []
    ));
    const overrideProductIds = workingProducts.flatMap((product) => (
      !sameOverride(savedOverrides[product.id], productOverrides[product.id], product) ? [product.id] : []
    ));
    const manualProductIds = workingProducts.flatMap((product) => (
      product.id.startsWith("manual-") && !sameManualProduct(product, manualProducts.find((item) => item.id === product.id)) ? [product.id] : []
    ));
    const hiddenProductsChanged = !sameIdSet(draftHiddenProductIds, hiddenProductIds);
    if (holdingProductIds.length === 0 && overrideProductIds.length === 0 && manualProductIds.length === 0 && deletedManualProductIds.length === 0 && !hiddenProductsChanged) {
      setHoldingSaveError(false);
      setEditing(false);
      return holdingsRef.current;
    }
    if (isDemo) {
      setHoldings(draftHoldings);
      setProductOverrides(savedOverrides);
      setManualProducts(savedManualProducts);
      setHiddenProductIds(draftHiddenProductIds);
      hiddenProductIdsRef.current = draftHiddenProductIds;
      setChangeEvents((current) => [...buildManualChangeEvents(holdings, draftHoldings, productOverrides, savedOverrides, manualProducts, savedManualProducts, products, {
        holdingProductIds,
        overrideProductIds,
        manualProductIds,
        deletedManualProductIds,
      }), ...current]);
      setDeletedManualProductIds([]);
      setEditing(false);
      return draftHoldings;
    }
    setSavingHoldings(true);
    setHoldingSaveError(false);
    const saved = await savePortfolio(draftHoldings, savedOverrides, savedManualProducts, draftHiddenProductIds, {
      holdingProductIds,
      overrideProductIds,
      manualProductIds,
      deletedManualProductIds,
      source: "手动编辑",
      ...(hiddenProductsChanged ? { hiddenProductIds: draftHiddenProductIds } : {}),
    });
    setSavingHoldings(false);
    if (saved) {
      if (localPreview) {
        setChangeEvents((current) => [...buildManualChangeEvents(holdings, draftHoldings, productOverrides, savedOverrides, manualProducts, savedManualProducts, products, {
          holdingProductIds,
          overrideProductIds,
          manualProductIds,
          deletedManualProductIds,
        }, undefined, savedProductThreshold ?? productThreshold), ...current]);
      }
      setEditing(false);
    }
    else setHoldingSaveError(true);
    return saved ? draftHoldings : null;
  }

  const activeHoldings = editing ? draftHoldings : holdings;
  const activeOverrides = editing ? draftOverrides : productOverrides;
  const activeManualProducts = editing ? draftManualProducts : manualProducts;
  const activeHiddenProductIds = editing ? draftHiddenProductIds : hiddenProductIds;
  const activeBaseProducts = useMemo(() => {
    const hiddenIds = new Set(activeHiddenProductIds);
    return [...products.filter((product) => !hiddenIds.has(product.id)), ...(editing ? draftManualProducts : manualProducts)];
  }, [activeHiddenProductIds, draftManualProducts, editing, manualProducts, products]);
  const resolvedProducts = useMemo(() => activeBaseProducts.map((product) => applyProductOverride(product, activeOverrides[product.id])), [activeBaseProducts, activeOverrides]);
  // Draft changes should not move a row while its inputs are being edited.
  const savedSortProducts = useMemo(() => new Map([...products, ...manualProducts].map((product) => [
    product.id, applyProductOverride(product, productOverrides[product.id]),
  ])), [products, manualProducts, productOverrides]);
  const holdingIsKnown = (product: Product) => isDemo || product.holdingDataMode === "manual" || apiHoldingProductIds.has(product.id);
  const orderedProducts = useMemo(() => [...resolvedProducts].sort((left, right) => {
    const leftIsNew = editing && left.id.startsWith("manual-") && !manualProducts.some((product) => product.id === left.id);
    const rightIsNew = editing && right.id.startsWith("manual-") && !manualProducts.some((product) => product.id === right.id);
    if (leftIsNew !== rightIsNew) return leftIsNew ? -1 : 1;
    return compareTableProducts(editing ? savedSortProducts.get(left.id) ?? left : left, editing ? savedSortProducts.get(right.id) ?? right : right);
  }), [editing, manualProducts, resolvedProducts, savedSortProducts]);
  const assetProducts = useMemo(() => orderedProducts.filter((product) => product.asset === asset), [asset, orderedProducts]);
  const holdingTimingByProduct = useMemo(() => {
    const grouped = new Map<string, HoldingPosition[]>();
    for (const position of holdingPositions) {
      const current = grouped.get(position.productId) ?? [];
      current.push(position);
      grouped.set(position.productId, current);
    }
    return new Map([...grouped].map(([productId, positions]) => [productId, summarizeHoldingTiming(positions)]));
  }, [holdingPositions]);
  const positivePositionProductIds = useMemo(() => new Set(
    holdingPositions.filter((position) => Number(position.amount) > 0).map((position) => position.productId),
  ), [holdingPositions]);
  const totalHolding = assetProducts.reduce((sum, product) => holdingIsKnown(product) ? sum + (activeHoldings[product.id] ?? 0) : sum, 0);
  const calculableProducts = assetProducts.filter((product) => holdingIsKnown(product) && productParticipatesInInterest(product, activeHoldings[product.id] ?? 0, activeOverrides[product.id], hasCompletePurchaseTiming(holdingTimingByProduct.get(product.id), activeHoldings[product.id] ?? 0)));
  const calculableHolding = calculableProducts.reduce((sum, product) => sum + (activeHoldings[product.id] ?? 0), 0);
  const annualEarn = calculableProducts.reduce((sum, product) => sum + (activeHoldings[product.id] ?? 0) * effectiveApr(product, activeHoldings[product.id] ?? 0) / 100, 0);
  const portfolioApr = calculableHolding ? annualEarn / calculableHolding * 100 : 0;
  const bestProduct = bestAvailableFirstTierProduct(assetProducts, activeHoldings, holdingIsKnown, clock, coinbaseRemaining);
  const highYieldLeft = totalHighYieldRemaining(assetProducts, activeHoldings, holdingIsKnown, clock, productThreshold, coinbaseRemaining);
  const sumFirstTierOverflow = (products: readonly Product[]) => products.reduce((sum, product) => holdingIsKnown(product) && productHasKnownCapacity(product)
    ? sum + overflowFromFirstTier(product, activeHoldings[product.id] ?? 0)
    : sum, 0);
  const tierOneOverflow = sumFirstTierOverflow(assetProducts);
  const missingFieldsByProductType = new Map<string, Set<string>>();
  function addMissingFields(accountId: string, asset: Asset, kind: ProductKind | undefined, fields: string[]) {
    if (fields.length === 0) return;
    const label = `${accountName(accountId)} ${asset} ${productKindLabel(kind)}`;
    const missingFields = missingFieldsByProductType.get(label) ?? new Set<string>();
    for (const field of fields) missingFields.add(productInformationIssueLabel(field));
    missingFieldsByProductType.set(label, missingFields);
  }
  if (!isDemo) {
    for (const product of resolvedProducts) {
      const holding = activeHoldings[product.id] ?? 0;
      const issues = productInformationIssues(product, activeOverrides[product.id],
        hasCompletePurchaseTiming(holdingTimingByProduct.get(product.id), holding),
        holdingIsKnown(product) && holding > 0);
      addMissingFields(product.accountId, product.asset, displayProductKind(product), issues.filter((issue) => issue.endsWith("未获取")));
    }
    for (const notice of apiFieldNotices) {
      const matches = resolvedProducts.filter((product) => product.accountId === notice.accountId
        && product.asset === notice.asset
        && (notice.externalProductId ? product.externalProductId === notice.externalProductId : product.name === notice.productName));
      const product = matches.length === 1 ? matches[0] : undefined;
      addMissingFields(notice.accountId, notice.asset, product ? displayProductKind(product) : notice.productKind, notice.fields);
    }
  }
  const uniqueMissingApiFieldNotices = [...missingFieldsByProductType].map(([label, fields]) => {
    const details = [...fields].join("、");
    return `${label}${/^[A-Za-z]/.test(details) ? " " : ""}${details}`;
  });
  const hasTopNotice = hasSyncFailure || uniqueMissingApiFieldNotices.length > 0;
  const pageReadFailed = syncFailures.includes("页面数据读取失败");
  const backgroundUpdating = syncing || (!localPreview && scheduledRefreshPending(clock, syncCache));
  const { updating, dataBlocked, initialLoading, historyAvailable, canEdit } = dashboardReadState({
    isDemo, opening: openingLoading, requesting: loading || refreshingExchange,
    backgroundUpdating,
    personalReady: holdingsReady, personalError: personalDataError,
    productReady: productSnapshotReady, productReadFailed: pageReadFailed, lastUpdated,
  });
  const thresholdApply = useThresholdApply({
    saved: savedProductThreshold,
    applied: appliedProductThreshold,
    updating,
    paused: editing || savingHoldings || personalDataLoading || manualRefreshInProgress,
    blocked: dataBlocked,
    refreshCount,
    isRefreshing: () => refreshInFlightRef.current,
    readSaved: () => readSavedProductThreshold(localPreview),
    onSavedRead: setSavedProductThreshold,
    refresh: () => void refreshRates(holdingsRef.current, { manual: true, settingsChanged: true }),
  });
  const thresholdNotApplied = thresholdApply.status === "failed";
  const metricValues: DashboardMetricTexts = {
    totalHolding: dataBlocked ? "—" : formatAmount(totalHolding),
    portfolioApr: dataBlocked ? "—" : `${portfolioApr.toFixed(2)}%`,
    dailyIncome: dataBlocked ? "—" : formatAmount(annualEarn / 365),
    bestApr: !dataBlocked && bestProduct ? `${bestProduct.tiers[0]!.apr.toFixed(2)}%` : "—",
    highYieldLeft: dataBlocked ? "—" : highYieldLeft === Number.POSITIVE_INFINITY ? "不限" : formatAmount(highYieldLeft),
    tierOneOverflow: dataBlocked ? "—" : formatAmount(tierOneOverflow),
  };
  // Roll from zero on the first settled display. A saved snapshot shown while waiting is a static baseline.
  if (metricRoll && !metricRoll.target && !initialLoading) {
    const initialSyncPending = metricRoll.id === 0 && !isDemo && (dailyRefreshPendingRef.current || syncing || backgroundUpdating);
    const failedSnapshot = syncCache?.state === "error" || syncCache?.state === "stale";
    if (editing || failedSnapshot || dataBlocked) setMetricRoll(null);
    else if (initialSyncPending) {
      if (historyAvailable) setMetricRoll(null);
    } else if (!isDemo && !historyAvailable) setMetricRoll(null);
    else {
      const from = metricRoll.from && { ...metricRoll.from };
      if (from) {
        const holdingFromCache = (product: Product) => Boolean(holdingFallbacks[product.id]);
        const capacityFromCache = (product: Product) => Boolean(rateFallbacks[product.id]) || product.capacitySource === "cache";
        const rateFromCache = (product: Product) => Boolean(rateFallbacks[product.id]) || product.aprSource === "cache";
        if (assetProducts.some(holdingFromCache)) delete from.totalHolding;
        if (calculableProducts.some((product) => holdingFromCache(product) || rateFromCache(product) || capacityFromCache(product))) {
          delete from.portfolioApr;
          delete from.dailyIncome;
        }
        if (assetProducts.some((product) => productHasKnownCapacity(product) && (holdingFromCache(product) || capacityFromCache(product)))) {
          delete from.tierOneOverflow;
        }
        if (assetProducts.some((product) => productCanOfferYield(product, clock)
          && (holdingFromCache(product) || rateFromCache(product) || capacityFromCache(product)))) {
          delete from.bestApr;
          delete from.highYieldLeft;
        }
      }
      setMetricRoll({ ...metricRoll, from, target: metricValues });
    }
  }
  useLayoutEffect(() => {
    currentMetricValues.current = historyAvailable && !editing ? metricValues : null;
  });
  function metricMotion(key: keyof DashboardMetricTexts) {
    if (metricRoll?.target?.[key] !== metricValues[key]) return;
    const from = metricRoll.id === 0 ? "0" : metricRoll.from?.[key];
    if (from !== undefined && from !== metricValues[key]) return { from, id: metricRoll.id };
  }
  function renderMetrics(preview?: MetricLabRun, suppressAutomaticMotion = false) {
    const motion = (key: keyof DashboardMetricTexts) => preview
      ? { ...preview.motion, from: key === "totalHolding" ? formatAmount(preview.from) : "0" }
      : suppressAutomaticMotion ? undefined : metricMotion(key);
    return <MetricsPanel aria-busy={initialLoading}>
      {initialLoading ? <DashboardMetricsSkeleton asset={asset} /> : <>
        <Metric highlight label={metricLabels.totalHolding(asset)} value={preview ? formatAmount(preview.to) : metricValues.totalHolding} motion={motion("totalHolding")} />
        <Metric label={metricLabels.portfolioApr} description={metricDescriptions.portfolioApr} value={metricValues.portfolioApr} motion={motion("portfolioApr")} />
        <Metric label={metricLabels.dailyIncome(asset)} description={metricDescriptions.dailyIncome} value={metricValues.dailyIncome} motion={motion("dailyIncome")} />
        <Metric label={metricLabels.bestApr} value={metricValues.bestApr}
          valueDescription={dataBlocked ? undefined : apyConversionDescription(bestProduct?.tiers[0])}
          valueDetail={!dataBlocked && bestProduct ? accountName(bestProduct.accountId) : undefined} motion={motion("bestApr")} />
        <Metric label={remainingHighYieldLabel} description={metricDescriptions.highYieldLeft(productThreshold)} value={metricValues.highYieldLeft} motion={motion("highYieldLeft")} />
        <Metric label={metricLabels.tierOneOverflow} value={metricValues.tierOneOverflow} motion={motion("tierOneOverflow")} valueTone={!dataBlocked && tierOneOverflow > 0 ? "danger" : "default"} />
      </>}
    </MetricsPanel>;
  }
  const contentCommitted = useRef(false);
  const openingNoticeEnded = useRef(false);
  useLayoutEffect(() => {
    if (isDemo || !startupDiagnosticsEnabled()) return;
    if (!initialLoading && !contentCommitted.current) {
      contentCommitted.current = true;
      const now = performance.now();
      reportStartupDiagnostic("content-commit", "骨架屏移除（DOM提交）", `${dataBlocked ? "读取失败界面" : historyAvailable ? "已有保存数据可展示" : "无成功数据的终态"} · 导航后 ${Math.round(now)}ms`, now, false);
    }
    if (!updating && !openingNoticeEnded.current) {
      openingNoticeEnded.current = true;
      const now = performance.now();
      reportStartupDiagnostic("notice-ended", "顶部更新提示结束（DOM提交）", `导航后 ${Math.round(now)}ms`, now, false);
    }
  }, [dataBlocked, historyAvailable, initialLoading, isDemo, updating]);
  // Publish after commit. Updating the diagnostics panel in a layout effect
  // would force React to flush passive effects early and distort this timing.
  useEffect(() => {
    if (!isDemo) publishStartupDiagnostics();
  }, [dataBlocked, historyAvailable, initialLoading, isDemo, updating]);
  const scheduledState = syncCache?.scheduledState ?? (updating ? "syncing" : "scheduled");
  const scheduledSyncDisabled = scheduledState === "disabled";
  const automaticRefreshSummary = updating || scheduledState !== "scheduled" || !syncCache?.scheduledAt
    ? null
    : formatSyncDateTime(syncCache.scheduledAt);
  const scheduledRefreshFailed = !isDemo && !updating && scheduledState === "overdue";
  const scheduledFailureLabel = syncCache?.scheduledAt
    ? `${formatSyncDateTime(syncCache.scheduledAt)} 定时更新失败，下次更新将重试`
    : "定时更新失败，下次更新将重试";
  const currentDataSummary = isDemo || dataBlocked || updating
    ? ""
    : lastUpdated
      ? completedDataSummary(formatSyncDateTime(lastUpdated), { scheduledRefreshFailed, scheduledSyncDisabled, nextRefresh: automaticRefreshSummary, hasSyncFailure: hasTopNotice || thresholdNotApplied })
      : hasTopNotice || thresholdNotApplied || scheduledRefreshFailed ? ""
        : localPreview ? "暂无成功测试数据。" : "暂无成功数据。";
  const failureSummary = syncFailureSummary(syncFailures, configuredWalletChains);
  const noticeFailure = updating ? "" : noticeFailureText({
    scheduledFailure: scheduledRefreshFailed ? scheduledFailureLabel : "",
    thresholdNotApplied,
    syncFailure: !scheduledRefreshFailed && hasSyncFailure ? failureSummary : "",
    missingFields: uniqueMissingApiFieldNotices,
  });
  // 整次更新失败且表格里没有缓存产品时，空表显示失败而不是“尚未出现”。
  const updateFailed = hasSyncFailure && failureSummary === wholeSyncFailureSummary;
  const retrySavedData = dataBlocked || !holdingsReady;
  const refreshDisabled = savingHoldings || updating || personalDataLoading || manualRefreshInProgress;
  const showSyncFailureRefresh = !updating && (hasTopNotice || scheduledRefreshFailed || thresholdNotApplied);
  const refreshAfterSave = editConfirmation?.kind === "refresh";
  const calculatorDisabledReason = dataBlocked ? "服务器读取失败"
    : initialLoading ? "数据首次加载中" : savingHoldings ? "正在保存持仓" : undefined;

  async function runManualRefresh(baseHoldings = holdingsRef.current) {
    if (refreshDisabled || manualRefreshInFlightRef.current) return;
    manualRefreshInFlightRef.current = true;
    setManualRefreshInProgress(true);
    try {
      if (retrySavedData) await retryPersonalData();
      else await refreshRates(baseHoldings, { manual: true });
    } finally {
      manualRefreshInFlightRef.current = false;
      setManualRefreshInProgress(false);
    }
  }

  function handleManualRefresh() {
    if (refreshDisabled) return;
    if (editing) setEditConfirmation({ kind: "refresh", open: true });
    else void runManualRefresh();
  }

  function openCalculator() {
    if (calculatorDisabledReason) return;
    setCalculator((current) => current.open ? current : { open: true, openingId: current.openingId + 1 });
  }

  function openProductThresholdSettings() {
    if (editing && !isDemo) setEditConfirmation({ kind: "product-threshold", open: true });
    else showThresholdSettings();
  }

  function showThresholdSettings() {
    setThresholdSettings((current) => ({ open: true, openingId: current.openingId + 1 }));
  }

  function closeThresholdSettings() {
    setThresholdSettings((current) => ({ ...current, open: false }));
  }

  async function saveAndContinueEditingAction() {
    if (!editConfirmation?.open || savingHoldings || (refreshAfterSave && refreshDisabled)) return;
    const savedHoldings = await finishEditing();
    if (savedHoldings === null) return;
    if (editConfirmation.kind === "product-threshold") {
      setEditConfirmation({ ...editConfirmation, open: false, continueToSettings: true });
      return;
    }
    closeEditConfirmation();
    if (editConfirmation.kind === "asset") selectAsset(editConfirmation.asset);
    else await runManualRefresh(savedHoldings);
  }

  function closeEditConfirmation() {
    if (!savingHoldings && editConfirmation?.open) setEditConfirmation({ ...editConfirmation, open: false });
  }

  function finishEditConfirmationClose() {
    if (editConfirmation?.kind !== "product-threshold" || !editConfirmation.continueToSettings) return;
    setEditConfirmation(null);
    showThresholdSettings();
  }

  const thresholdPending = thresholdApply.status !== undefined;
  const refreshAction = <ActionButton variant="text-inline" disabled={refreshDisabled} onClick={handleManualRefresh}>请手动刷新</ActionButton>;

  function applyProductThreshold(threshold: number) {
    setSavedProductThreshold(threshold);
    closeThresholdSettings();
    thresholdApply.onSave(threshold, threshold !== productThreshold && !refreshDisabled && !refreshInFlightRef.current);
  }
  const calculatorButton = <NavigationCalculatorButton editing={editing} disabledReason={calculatorDisabledReason} onOpen={openCalculator} />;
  const thresholdSettingsAfterSave = editConfirmation?.kind === "product-threshold";
  const editAction = thresholdSettingsAfterSave ? "修改利率门槛" : refreshAfterSave ? "手动刷新" : "切换币种";
  const editActionLabel = thresholdSettingsAfterSave ? "保存并继续" : refreshAfterSave ? "保存并刷新" : "保存并离开";

  return (
    <DashboardPageFrame
      asset={asset}
      onAssetChange={(nextAsset) => {
        if (nextAsset === asset) return;
        if (editing) setEditConfirmation({ kind: "asset", asset: nextAsset, open: true });
        else selectAsset(nextAsset);
      }}
      menu={isDemo ? <div className="nav-actions nav-actions-public">{calculatorButton}<ActionButton variant="primary" onClick={openPrivateDashboard}>登录</ActionButton></div> : <HeaderMenu
        userEmail={userEmail}
        editing={editing}
        refreshDisabled={refreshDisabled}
        retrySavedData={retrySavedData}
        manualRefreshing={manualRefreshInProgress}
        onManualRefresh={handleManualRefresh}
        onApiSettings={openApiSettings}
        onProductThresholdSettings={openProductThresholdSettings}
        calculatorButton={calculatorButton}
      />}
    >
      <div className="page-width dashboard-content mx-auto">
        {valueRefreshPreview && asset === "USDT" && <p className="mb-2 text-secondary type-caption">
          USDT 指标滚动与行高亮预览 · 模拟数据。<ActionButton variant="text-inline" disabled={refreshDisabled} onClick={handleManualRefresh}>模拟刷新</ActionButton>
        </p>}
        {previewScenario === "metric-roll" && <p className="mb-2 text-secondary type-caption">
          首屏指标滚动预览 · 模拟数据。<ActionButton variant="text-inline" onClick={() => window.location.reload()}>重播</ActionButton>
        </p>}
        {previewScenario === "notice-motion" ? <SyncNoticeMotionPreview /> : <DashboardSyncNotice icon={updating ? "loading" : isDemo || dataBlocked || showSyncFailureRefresh ? "bell" : "clock"}>
          {isDemo
            ? <p className="sync-notice-message text-secondary">以下均为演示数据，<ActionButton variant="text-inline" onClick={openPrivateDashboard}>登录</ActionButton>可同步私人数据。</p>
            : dataBlocked
            ? <p className="sync-notice-message text-secondary"><FailureMessage label={serverReadFailureMessage} action={refreshAction} /></p>
            : <p className="sync-notice-message text-secondary">
              <span>{currentDataSummary}</span>
              {updating && (thresholdPending ? "新的利率门槛正在生效，数据即将更新..." : "今日数据正在更新中...")}
              {noticeFailure && <span className="text-danger">{noticeFailure}</span>}
              {showSyncFailureRefresh && <>。{refreshAction}。</>}
            </p>}
        </DashboardSyncNotice>}
        <MetricMotionLab scope={`${asset}:${editing}:${Object.values(metricValues).join("|")}`} total={metricValues.totalHolding} disabled={initialLoading || dataBlocked}>
          {renderMetrics}
        </MetricMotionLab>

        <DashboardProductTableSection
          editing={editing}
          rowMotionScope={initialLoading || dataBlocked ? undefined : `${asset}:${editing}`}
          tableBusy={initialLoading}
          title={<h2 className="table-toolbar-title"><InfoTooltip trigger="text" label={`${asset} 持仓`}
            action={{ label: "了解更多", onActivate: openProductThresholdSettings }}>
            {`仅展示高于门槛（${productThreshold}%）、手动添加或有持仓的产品，`}
          </InfoTooltip></h2>}
          actions={
            <>
              {editing && <>
                <ActionButton variant="secondary" onClick={cancelEditing} disabled={savingHoldings}>取消</ActionButton>
                <ActionButton variant="secondary" onClick={addManualProduct} disabled={savingHoldings}>添加产品</ActionButton>
              </>}
              <ActionButton
                variant={editing ? "primary" : "secondary"}
                disabled={editing ? savingHoldings : !canEdit}
                onClick={editing ? () => void finishEditing() : beginEditing}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && event.repeat) event.preventDefault();
                }}
              >
                {editing ? (savingHoldings ? "保存中…" : "保存持仓") : "编辑持仓"}
              </ActionButton>
            </>
          }
          notice={holdingSaveError && !editConfirmation?.open && <div className="table-error-panel error-panel type-caption font-normal">{holdingSaveErrorMessage}</div>}
        >
          {dataBlocked ? <tr><td colSpan={5}><ProductTableEmptyState failure={{ label: serverReadFailureMessage, action: refreshAction }} /></td></tr> : initialLoading ? <ProductTableSkeletonRows /> : assetProducts.length > 0 ? assetProducts.map((listedProduct) => {
            const baseProduct = activeBaseProducts.find((product) => product.id === listedProduct.id) ?? listedProduct;
            const manualSettings = activeOverrides[listedProduct.id];
            // Manual/API is a product property, not an ID naming convention.
            // This keeps migrated manual catalog rows removable as well.
            const isManualProduct = activeManualProducts.some((product) => product.id === baseProduct.id);
            const apiHoldingSource = !isDemo && apiHoldingProductIds.has(baseProduct.id);
            const holdingFromApi = baseProduct.holdingDataMode === "api" || apiHoldingSource;
            const typeSelectionAvailable = productTypeSelectionAvailable(
              baseProduct,
              holdingSyncStates?.[listedProduct.id],
              Boolean(holdingFallbacks[listedProduct.id]),
            );
            const apiDeleteBlocked = !holdingIsKnown(baseProduct)
              || (holdingSyncStates?.[listedProduct.id] !== undefined && holdingSyncStates[listedProduct.id] !== "synced")
              || (activeHoldings[listedProduct.id] ?? 0) > 0
              || positivePositionProductIds.has(listedProduct.id);
            const apiDeleteDisabledReason = !holdingIsKnown(baseProduct) || holdingSyncStates?.[listedProduct.id] === "error" || holdingSyncStates?.[listedProduct.id] === "partial"
              ? "暂时无法确认持仓，刷新成功后才能移除"
              : (activeHoldings[listedProduct.id] ?? 0) > 0 || positivePositionProductIds.has(listedProduct.id) ? "有持仓的产品不能移除" : undefined;
            const isHistoryPreviewProduct = historyPreviewLoader !== null && [
              "by-g-usdt-short-fixed",
              "preview-apr-six",
              "preview-below-threshold-held",
            ].includes(listedProduct.id);
            const loadHistoryPage = isHistoryPreviewProduct
              ? (cursor: string | null) => historyPreviewLoader(listedProduct.id, cursor)
              : isDemo || localPreview ? undefined : (cursor: string | null) => loadProductHistoryPage(listedProduct.id, cursor);
            const historySummary = historySummaries === undefined ? undefined : historySummaries.find((summary) => summary.productId === listedProduct.id)
              ?? { productId: listedProduct.id, eventCount: 0, unreadCount: 0 };
            const highlightStep = editing ? undefined : attentionFlash;
            return <ProductRow key={listedProduct.id} highlightStep={highlightStep} product={listedProduct} productThreshold={productThreshold} baseProduct={baseProduct} manualSettings={manualSettings} holdingTiming={holdingTimingByProduct.get(listedProduct.id)} holding={activeHoldings[listedProduct.id] ?? 0} holdingAvailable={holdingIsKnown(baseProduct)} holdingSyncState={holdingSyncStates?.[listedProduct.id]} editing={editing} editable={isDemo || (baseProduct.holdingDataMode === "manual" && !apiHoldingSource)} saving={savingHoldings} manualProduct={isManualProduct} typeSelectionAvailable={typeSelectionAvailable} apiDeleteDisabled={apiDeleteBlocked} apiDeleteDisabledReason={apiDeleteDisabledReason} rateFallbackAt={baseProduct.productDataMode === "api" ? rateFallbacks[listedProduct.id] : undefined} holdingFallbackAt={!isDemo && holdingFromApi ? holdingFallbacks[listedProduct.id] : undefined} changeEvents={changeEvents.filter((event) => event.productId === listedProduct.id)} historySummary={historySummary} loadHistoryPage={loadHistoryPage} readOnlyHistoryPreview={isHistoryPreviewProduct} onEventsRead={(readAt, eventIds, summary) => {
              if (summary) setHistorySummaries((current) => mergeProductHistorySummaries(current, [summary]));
              const readIds = new Set(eventIds);
              setChangeEvents((current) => current.map((event) => event.productId === listedProduct.id
                && event.attention && !event.readAt && readIds.has(event.id) ? { ...event, readAt } : event));
            }} onHoldingChange={(value) => setDraftHoldings((current) => ({ ...current, [listedProduct.id]: value }))} onOverrideChange={(patch) => updateDraftOverride(listedProduct.id, patch)} onManualProductChange={(patch) => updateDraftManualProduct(listedProduct.id, patch)} onDelete={() => setProductRemoval({ productId: listedProduct.id, manual: isManualProduct, open: true })} />;
          }) : <tr><td colSpan={5}><ProductTableEmptyState failure={updateFailed ? { label: "数据更新失败", action: refreshAction } : undefined} /></td></tr>}
        </DashboardProductTableSection>

        <DashboardFooter />
      </div>

      {!isDemo && apiSettingsMounted && <ApiSettings open={showApiSettings} onClose={() => setShowApiSettings(false)} onCredentialsRemoved={async () => {
        // New settings invalidate both halves of the previous account snapshot.
        productRequestGenerationRef.current += 1;
        setCoinbaseRemaining(0);
        personalDataLoadingRef.current = false;
        refreshInFlightRef.current = false;
        setLoading(false);
        setRefreshingExchange(false);
        setQueuedRefresh(false);
        dailyRefreshPendingRef.current = true;
        setProductSnapshotReady(false);
        return retryPersonalData();
      }} />}
      <ModalFrame
        compact
        open={editConfirmation?.open === true}
        ariaLabel="请先完成编辑"
        title="请先完成编辑"
        onClose={closeEditConfirmation}
        onAfterClose={finishEditConfirmationClose}
        busy={savingHoldings}
      >
        <p className="text-secondary type-body">请先完成当前编辑，再{editAction}。</p>
        {holdingSaveError && <p className="mt-2 text-danger type-caption font-semibold" role="alert">{holdingSaveErrorMessage}</p>}
        <div className="modal-actions">
          <ActionButton variant="secondary" onClick={closeEditConfirmation} disabled={savingHoldings}>取消</ActionButton>
          <ActionButton
            onClick={() => void saveAndContinueEditingAction()}
            disabled={savingHoldings || (refreshAfterSave && refreshDisabled)}
          >
            {savingHoldings ? "保存中…" : editActionLabel}
          </ActionButton>
        </div>
      </ModalFrame>
      <ProductThresholdSettings key={thresholdSettings.openingId} open={thresholdSettings.open} onClose={closeThresholdSettings}
        savedThreshold={savedProductThreshold} onRead={setSavedProductThreshold} onSaved={applyProductThreshold}
        readingAccount={personalDataLoading || (!holdingsReady && !personalDataError && openingLoading)}
        activeThreshold={productThreshold} localPreview={localPreview}
        applyStatus={thresholdApply.status} refreshAction={refreshAction}
        readOnly={isDemo} />
      <YieldCalculator productThreshold={productThreshold} open={calculator.open} openingId={calculator.openingId} initialAsset={asset} products={orderedProducts} holdings={activeHoldings} isHoldingKnown={holdingIsKnown}
        overrides={activeOverrides} holdingTimingByProduct={holdingTimingByProduct} rateFallbacks={rateFallbacks}
        sumFirstTierOverflow={sumFirstTierOverflow} coinbaseRemaining={coinbaseRemaining} now={clock}
        onClose={() => setCalculator((current) => ({ ...current, open: false }))} />
      {productRemoval && <ModalFrame
          compact
          open={productRemoval.open}
          ariaLabel="移除产品"
          title="移除产品"
          onClose={closeProductRemoval}
          onAfterClose={() => setProductRemoval(null)}
        >
          <p className="text-secondary type-body">{productRemoval.manual
            ? "移除该产品及其已保存的持仓和人工设置；产品变更记录仍会保留。"
            : "移除该产品，产品记录和变更历史会保留；之后检测到持仓时会再次显示。"}</p>
          <div className="modal-actions">
            <ActionButton variant="secondary" onClick={closeProductRemoval}>取消</ActionButton>
            <ActionButton variant="danger" onClick={() => deleteDraftProduct(productRemoval.productId)}>移除产品</ActionButton>
          </div>
        </ModalFrame>}
    </DashboardPageFrame>
  );
}

const syncNoticeSamples = [
  { label: "单行短文案", copy: "产品和持仓已更新。" },
  { label: "单行长文案", copy: "当前数据截至 10:30，产品和持仓已更新。" },
  { label: "两行文案", copy: <>当前数据截至 10:30，部分产品尚未更新。<br />已沿用上次保存的持仓与额度。</> },
];

function SyncNoticeMotionPreview() {
  const [sample, setSample] = useState(0);
  return <>
    <fieldset className="mb-2 flex flex-wrap gap-2">
      <legend className="mb-2 text-secondary type-caption">提示条动效预览 · 假数据</legend>
      {syncNoticeSamples.map(({ label }, index) => <ActionButton
        key={label}
        size="small"
        variant={sample === index ? "primary" : "secondary"}
        aria-pressed={sample === index}
        onClick={() => setSample(index)}
      >{label}</ActionButton>)}
    </fieldset>
    <DashboardSyncNotice icon={sample === 2 ? "bell" : "clock"}>
      <p className="sync-notice-message text-secondary">{syncNoticeSamples[sample]!.copy}</p>
    </DashboardSyncNotice>
  </>;
}

function HeaderMenu({ userEmail, editing, refreshDisabled, retrySavedData, manualRefreshing, onManualRefresh, onApiSettings, onProductThresholdSettings, calculatorButton }: {
  userEmail: string | null;
  editing: boolean;
  refreshDisabled: boolean;
  retrySavedData: boolean;
  manualRefreshing: boolean;
  onManualRefresh: () => void;
  onApiSettings: () => void;
  onProductThresholdSettings: () => void;
  calculatorButton: React.ReactNode;
}) {
  const menuRef = useDismissibleDetails();
  // Keep the open menu stable while the session request is still pending.
  const [menuEmail, setMenuEmail] = useState<string | null>(null);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const refreshTooltip = manualRefreshing ? "正在刷新…"
    : editing ? "保存当前编辑后手动刷新"
    : retrySavedData ? "重新读取已保存的持仓和产品缓存" : "从各平台数据源同步最新产品、额度和持仓等信息";

  function closeMenu(event: React.MouseEvent<HTMLButtonElement>, action: () => void) {
    const menu = event.currentTarget.closest("details");
    if (menu) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
    action();
  }

  async function submitLogout(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (logoutPending) return;
    setLogoutPending(true);
    setLogoutFailed(false);
    try {
      const response = await fetch("/logout", { method: "POST", redirect: "manual", cache: "no-store" });
      if (response.type === "opaqueredirect" || response.status === 303) {
        // Discard the private document and its in-memory account state.
        window.location.replace(new URL("/", window.location.href).href);
        return;
      }
    } catch {
      // Keep the menu available so the user can retry.
    }
    setLogoutPending(false);
    setLogoutFailed(true);
  }

  return <div className="nav-actions nav-actions-private">
    <InfoTooltip
      trigger="action"
      label="手动刷新"
      className="icon-button nav-icon-button"
      disabled={refreshDisabled}
      busy={manualRefreshing || undefined}
      opensDialog={editing}
      onActivate={onManualRefresh}
      icon={<NavigationRefreshIcon loading={manualRefreshing} />}
    >
      {refreshTooltip}
    </InfoTooltip>
    {calculatorButton}
    <details ref={menuRef} className="action-menu relative">
      <summary className="icon-button nav-icon-button action-menu-trigger list-none" aria-label="更多操作" onClick={() => {
        if (!menuRef.current?.open) setMenuEmail(userEmail);
      }}><NavigationMoreIcon /></summary>
      <div className="surface-popover action-menu-popover popover-motion popover-slide">
        {menuEmail && <div className="menu-account"><p className="menu-account-label">当前账号</p><p className="menu-account-value" title={menuEmail}>{menuEmail}</p></div>}
        <button type="button" onClick={(event) => closeMenu(event, onApiSettings)} className="menu-item">数据源设置</button>
        <button type="button" aria-haspopup="dialog" onClick={(event) => closeMenu(event, onProductThresholdSettings)} className="menu-item">利率门槛设置</button>
        <form action="/logout" method="post" onSubmit={submitLogout}>
          <button type="submit" disabled={logoutPending} className="menu-item menu-item-danger">{logoutPending ? "正在退出…" : "退出登录"}</button>
          {logoutFailed && <p className="px-3 pb-2 type-caption text-danger" role="status">退出失败，请重试。</p>}
        </form>
      </div>
    </details>
  </div>;
}

async function loadProductHistoryPage(productId: string, cursor: string | null): Promise<ProductHistoryPage> {
  const params = new URLSearchParams({ productId });
  if (cursor) params.set("cursor", cursor);
  const response = await fetch(`/private/api/product-history?${params}`, { cache: "no-store" });
  if (!response.ok) throw new Error("history page unavailable");
  return response.json() as Promise<ProductHistoryPage>;
}

function accountName(accountId: string) {
  const account = accounts.find((item) => item.id === accountId);
  if (!account) return accountId;
  return account.name;
}

function sameOverride(left: ProductOverride | undefined, right: ProductOverride | undefined, product: Product) {
  return (left?.apr ?? null) === (right?.apr ?? null)
    && (left?.firstTierLimit ?? null) === (right?.firstTierLimit ?? null)
    && manualFirstTierIsUnlimited(product, left) === manualFirstTierIsUnlimited(product, right)
    && (left?.termDays ?? null) === (right?.termDays ?? null)
    && (left?.purchaseDate ?? null) === (right?.purchaseDate ?? null)
    && (left?.manualKind ?? null) === (right?.manualKind ?? null);
}

function sameIdSet(left: string[], right: string[]) {
  return left.length === right.length && left.every((id) => right.includes(id));
}

function manualProductPayload(product: Product) {
  return {
    id: product.id,
    accountId: product.accountId,
    asset: product.asset,
    manualKind: product.manualKind ?? (product.productType === "fixed" ? "fixed" : "flexible"),
    termDays: product.termDays ?? null,
  };
}
