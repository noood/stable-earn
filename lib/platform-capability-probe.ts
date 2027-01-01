import { fetchBinanceFlexibleSnapshot, fetchBinanceLockedSnapshot } from "@/lib/integrations/binance";
import { probeBitgetAssets, probeBitgetCashPlusProduct } from "@/lib/integrations/bitget";
import { bybitGlobalApiBases, fetchBybitFlexibleHoldings, scanBybitFixedHoldings, scanBybitFixedProducts, scanBybitFlexibleProducts } from "@/lib/integrations/bybit";
import { fetchKrakenSnapshot } from "@/lib/integrations/kraken";
import { fetchOkxSavingsHoldings } from "@/lib/integrations/okx";
import { stopCapabilityProbeOnError, withCapabilityProbeRequestGuard } from "@/lib/exchange-fetch";
import { parseExchangeNumber } from "@/lib/exchange-number";
import { isAsset, type Asset } from "@/lib/domain";
import type { LiveRate } from "@/lib/live-rates";
import { apiAssetsFor, availableApiAssetsFor, bitgetCashPlusApi, capabilityApiReference, monitoredAssets, platformCapabilities, platformCapabilityScopeKey, type CapabilityProductType, type PlatformApiMode } from "@/lib/platform-capabilities";
import { accountDisplayNames, capabilityPlatformName } from "@/lib/platform-display";
import { collectSyncDiagnostics, withSyncPlatform } from "@/lib/sync-diagnostics";

export type CapabilityProbeScope =
  | { accountId: "kraken"; asset?: never; productType?: never }
  | ({ accountId: "bitget-global" } & (
    | { asset?: Asset; productType?: never }
    | { asset?: never; productType: "cashplus" }
  ));
type ProbeCredential = { apiKey: string; apiSecret: string; passphrase?: string };
type ProbeStatus = "unsupported" | "not_configured" | "not_checked" | "returned" | "empty" | "checked" | "partial" | "error";
type RateShape = "single_rate" | "tiered_rate" | "no_rate";
type SafeApiRow = {
  id: string | null;
  status?: string;
  productLevel?: string;
  periodType?: string;
  period?: string;
  duration?: string;
  durationMonths?: number;
  tierCount?: number;
  rateShape?: RateShape;
  aprStatus?: "available" | "unavailable";
  capacityStatus?: "available" | "unavailable";
  tierStructureStatus?: "complete" | "incomplete";
  apr?: number;
  apy?: number;
  baseApr?: number;
  bonusTiers?: Array<{ min: number; max: number; apr: number }>;
  tiers?: Array<{ min: number; max: number | null; apr?: number; apy?: number; maxStatus?: "unlimited"; maxSource?: "api" | "product_limit" }>;
  rateCalculation?: "base_plus_bonus" | "direct";
  tierScheduleComplete?: boolean;
  subscriptionMinimum?: number;
  subscriptionMaximum?: number | null;
  subscriptionMaximumStatus?: "limited" | "unlimited" | "not_returned" | "unreadable";
  subscriptionMaximumSource?: "api" | "not_returned" | "cache";
  productPoolRemaining?: number;
  apyType?: string;
  limitFieldsComplete?: boolean;
  eligibleForMonitoring?: boolean;
  isVip?: boolean;
  specialUserGroupRequired?: boolean;
  asset?: string;
};
type ApiProbe = {
  mode: PlatformApiMode;
  dailySyncEnabled: boolean;
  status: ProbeStatus;
  statusLabel: string;
  rowCount: number | null;
  ids: string[];
  rows: SafeApiRow[];
  rateSummary?: { singleRateRows: number; tieredRateRows: number; noRateRows: number; unknownRateRows: number };
  complete: boolean | null;
  checkedAt: string | null;
  note?: string;
};
type CapabilityScope = {
  accountId: string;
  asset: string;
  productType: CapabilityProductType;
  productApi: ApiProbe;
  holdingApi: ApiProbe;
};
const reportIdLimit = 40;

/**
 * Read-only scan of known endpoints. Never commits products, holdings,
 * cache entries or history.
 */
export async function probePlatformCapabilities(credentials: Partial<Record<string, ProbeCredential>>, target?: CapabilityProbeScope) {
  const generatedAt = new Date().toISOString();
  const includeCashPlus = !target || (target.accountId === "bitget-global" && !target.asset);
  const includeSavings = target?.productType !== "cashplus";
  const credentialReady = (accountId: string) => {
    if (target && target.accountId !== accountId) return false;
    const credential = credentials[accountId];
    if (!credential?.apiKey || !credential.apiSecret) return false;
    return !["bitget-global", "okx-global"].includes(accountId) || Boolean(credential.passphrase);
  };
  const capabilities = target ? platformCapabilities.filter((entry) => includeSavings
    && entry.accountId === target.accountId && (!target.asset || entry.asset === target.asset)) : platformCapabilities;
  const scopes: CapabilityScope[] = capabilities.map((capability) => ({
    accountId: capability.accountId,
    asset: capability.asset,
    productType: capability.productType,
    productApi: initialApi(capability.productApi, capability.productDailySync, credentialReady(capability.accountId)),
    holdingApi: initialApi(capability.holdingApi, capability.holdingDailySync, credentialReady(capability.accountId)),
  }));
  const findScope = (accountId: string, asset: string, productType: CapabilityProductType) => scopes.find((scope) => (
    scope.accountId === accountId && scope.asset === asset && scope.productType === productType
  ));
  let failedAccount: string | undefined;
  let krakenRetryAfter: number | undefined;
  const stopForAccount = (accountId: string) => {
    failedAccount ??= accountId;
    stopCapabilityProbeOnError();
  };
  const setResult = (
    accountId: string,
    asset: string,
    productType: CapabilityProductType,
    field: "productApi" | "holdingApi",
    result: { status: ProbeStatus; ids?: string[]; rows?: SafeApiRow[]; rowCount?: number; complete?: boolean; note?: string },
  ) => {
    const scope = findScope(accountId, asset, productType);
    if (!scope) return;
    if (scope[field].mode === "unsupported") return;
    if (result.status === "error") stopForAccount(accountId);
    const isPrivateHolding = field === "holdingApi";
    const status = isPrivateHolding && (result.status === "returned" || result.status === "empty") ? "checked" : result.status;
    const allRows = isPrivateHolding ? [] : result.rows
      ? mergeSafeApiRows(scope[field].rows, result.rows)
      : (result.ids ?? []).map((id) => ({ id }));
    const rows = allRows.slice(0, reportIdLimit);
    scope[field] = {
      ...scope[field],
      status,
      statusLabel: isPrivateHolding ? holdingStatusLabel(status) : statusLabel(status, result.rowCount ?? result.ids?.length ?? 0),
      rowCount: isPrivateHolding ? null : result.rowCount ?? result.ids?.length ?? 0,
      ids: isPrivateHolding ? [] : limitedUnique(result.ids ?? []),
      rows,
      ...(!isPrivateHolding ? { rateSummary: summarizeRateShapes(allRows) } : {}),
      complete: result.complete ?? (status === "returned" || status === "empty" || status === "checked"),
      checkedAt: generatedAt,
      ...(result.note ? { note: result.note } : {}),
    };
  };
  const setError = (accountId: string, asset: string, productType: CapabilityProductType, fields: Array<"productApi" | "holdingApi">) => {
    for (const field of fields) setResult(accountId, asset, productType, field, { status: "error", complete: false });
  };

  const guardedProbe = await withCapabilityProbeRequestGuard(() => collectSyncDiagnostics(async () => {
    const jobs: Promise<void>[] = [];
    const publicAccounts = target ? [] : ["bybit-global", "bybit-eu"] as const;

    // Probe every monitored coin through the public Bybit endpoint without
    // expanding routine daily sync coverage or enabling unknown API scopes.
    for (const accountId of publicAccounts) {
      for (const asset of availableApiAssetsFor(accountId, "flexible", "productApi")) {
        jobs.push(withSyncPlatform(accountId, async () => {
          try {
            const scan = await scanBybitFlexibleProducts(accountId, asset);
            const rows = scan.rows;
            const configuredCapability = platformCapabilities.find((entry) => (
              entry.accountId === accountId && entry.asset === asset && entry.productType === "flexible"
            ));
            setResult(accountId, asset, "flexible", "productApi", {
              status: !scan.complete ? "partial" : rows.length ? "returned" : "empty",
              ids: rows.map((row) => row.productId).filter((id): id is string => Boolean(id)),
              rows: rows.map((row) => ({
                id: row.productId,
                ...(row.status ? { status: row.status } : {}),
                ...(row.tierCount !== undefined ? { tierCount: row.tierCount } : {}),
                rateShape: row.rateShape ?? (row.tiers?.length ? "tiered_rate" : row.apr !== undefined || row.apy !== undefined ? "single_rate" : "no_rate"),
                ...(row.apr !== undefined ? { apr: row.apr } : {}),
                ...(row.apy !== undefined ? { apy: row.apy } : {}),
                ...(row.tiers ? { tiers: row.tiers } : {}),
                ...(row.minAmount !== undefined ? { subscriptionMinimum: row.minAmount } : {}),
                ...(row.maxAmount !== undefined ? { subscriptionMaximum: row.maxAmount } : {}),
                ...(row.maxAmountStatus ? { subscriptionMaximumStatus: row.maxAmountStatus } : {}),
                ...(row.maxAmountSource ? { subscriptionMaximumSource: row.maxAmountSource } : {}),
                ...(row.productPoolRemainingAmount !== undefined ? { productPoolRemaining: row.productPoolRemainingAmount } : {}),
                ...(row.tierScheduleComplete !== undefined ? { tierScheduleComplete: row.tierScheduleComplete } : {}),
                ...(row.limitFieldsComplete !== undefined ? { limitFieldsComplete: row.limitFieldsComplete } : {}),
                rateCalculation: "direct" as const,
              })),
              rowCount: scan.rowCount,
              complete: scan.complete,
              ...(!configuredCapability?.productDailySync ? { note: "本次通过公开接口只读检查；常规同步尚未接入此范围。" } : {}),
            });
          } catch {
            setResult(accountId, asset, "flexible", "productApi", { status: "error", complete: false });
          }
        }));
      }
    }

    for (const accountId of publicAccounts) {
      jobs.push(withSyncPlatform(accountId, async () => {
        try {
          const scan = await scanBybitFixedProducts(accountId);
          const rows = scan.rows;
          for (const asset of availableApiAssetsFor(accountId, "fixed", "productApi")) {
            const assetRows = rows.filter((row) => row.coin === asset);
            setResult(accountId, asset, "fixed", "productApi", {
              status: !scan.complete ? "partial" : assetRows.length ? "returned" : "empty",
              ids: assetRows.map((row) => row.externalProductId),
              rows: assetRows.map((row) => ({
                id: row.externalProductId,
                status: row.status ?? undefined,
                duration: row.duration,
                tierCount: row.tierCount,
                rateShape: row.rateShape ?? (row.tierCount > 0 ? "tiered_rate" : row.apy !== undefined ? "single_rate" : "no_rate"),
                ...(row.apy !== undefined ? { apy: row.apy } : {}),
                ...(row.tiers ? { tiers: row.tiers } : {}),
                ...(row.minAmount !== undefined ? { subscriptionMinimum: row.minAmount } : {}),
                ...(row.maxAmount !== undefined ? { subscriptionMaximum: row.maxAmount } : {}),
                ...(row.maxAmount !== undefined ? { subscriptionMaximumStatus: row.maxAmount === null ? "unlimited" as const : "limited" as const } : {}),
                rateCalculation: "direct" as const,
                isVip: row.isVip,
                specialUserGroupRequired: row.specialUserGroupRequired,
              })),
              rowCount: assetRows.length,
              complete: scan.complete,
              ...(!platformCapabilities.find((entry) => entry.accountId === accountId && entry.asset === asset && entry.productType === "fixed")?.productDailySync
                ? { note: "本次通过公开接口只读检查；常规同步尚未接入此范围。" }
                : {}),
            });
          }
        } catch {
          for (const asset of availableApiAssetsFor(accountId, "fixed", "productApi")) {
            setResult(accountId, asset, "fixed", "productApi", { status: "error", complete: false });
          }
        }
      }));
    }

    for (const [accountId, region] of [["binance-global", "global"], ["binance-bahrain", "bahrain"]] as const) {
      const credential = credentials[accountId];
      if (!credentialReady(accountId)) continue;
      const binanceCredential = { apiKey: credential!.apiKey, apiSecret: credential!.apiSecret };
      for (const asset of monitoredAssets) {
        jobs.push(withSyncPlatform(accountId, async () => {
          try {
            const result = await fetchBinanceFlexibleSnapshot(binanceCredential, region, [asset]);
            const rates = result.rates.filter((rate) => rate.catalog?.asset === asset);
            const positiveHoldingIds = Object.entries(result.holdings)
              .filter(([, amount]) => amount > 0)
              .map(([identity]) => externalIdFromScoped(identity));
            setResult(accountId, asset, "flexible", "productApi", {
              status: result.productApiStatus === "error" ? "error"
                : result.productApiStatus === "partial" ? "partial"
                  : rates.length ? "returned" : "empty",
              ids: rates.map((rate) => rate.externalProductId).filter((id): id is string => Boolean(id)),
              rows: rates.map((rate) => safeLiveRateRow(rate)),
              rowCount: rates.length,
              complete: result.productListsComplete,
              ...(!apiAssetsFor(accountId, "flexible", "productApi").includes(asset)
                ? { note: "本次通过现有账户接口只读检查；常规同步尚未接入此资产。" }
                : {}),
            });
            setResult(accountId, asset, "flexible", "holdingApi", {
              status: result.positionApiStatus === "error" ? "error"
                : result.positionApiStatus === "partial" ? "partial"
                  : positiveHoldingIds.length ? "returned" : "empty",
              ids: positiveHoldingIds,
              rowCount: positiveHoldingIds.length,
              complete: result.positionListsComplete,
              ...(!apiAssetsFor(accountId, "flexible", "holdingApi").includes(asset)
                ? { note: "本次通过现有账户接口只读检查；常规同步尚未接入此资产。" }
                : {}),
            });
          } catch {
            setError(accountId, asset, "flexible", ["productApi", "holdingApi"]);
          }
        }));
      }
      jobs.push(withSyncPlatform(accountId, async () => {
        try {
          const result = await fetchBinanceLockedSnapshot(binanceCredential, region, monitoredAssets);
          for (const asset of monitoredAssets) {
            const rates = result.rates.filter((rate) => rate.catalog?.asset === asset);
            const positions = result.positions.filter((position) => position.asset === asset);
            setResult(accountId, asset, "fixed", "productApi", {
              status: result.productApiStatus === "error" ? "error"
                : result.productApiStatus === "partial" ? "partial"
                  : rates.length ? "returned" : "empty",
              ids: rates.map((rate) => rate.externalProductId).filter((id): id is string => Boolean(id)),
              rows: rates.map((rate) => safeLiveRateRow(rate)),
              rowCount: rates.length,
              complete: result.productListComplete,
            });
            setResult(accountId, asset, "fixed", "holdingApi", {
              status: result.positionApiStatus === "error" ? "error"
                : result.positionApiStatus === "partial" ? "partial"
                  : positions.length ? "returned" : "empty",
              ids: positions.map((position) => externalIdFromScoped(position.sourceProductId)),
              rowCount: positions.length,
              complete: result.positionListComplete,
            });
          }
        } catch {
          for (const asset of monitoredAssets) setError(accountId, asset, "fixed", ["productApi", "holdingApi"]);
        }
      }));
    }

    const bybitCredential = credentials["bybit-global"];
    if (credentialReady("bybit-global")) {
      const bybit = { apiKey: bybitCredential!.apiKey, apiSecret: bybitCredential!.apiSecret, baseUrls: bybitGlobalApiBases };
      jobs.push(withSyncPlatform("bybit-global", async () => {
        try {
          const holdingAssets = availableApiAssetsFor("bybit-global", "flexible", "holdingApi");
          const result = await fetchBybitFlexibleHoldings(bybit, "global", holdingAssets);
          for (const asset of holdingAssets) {
            const failed = result.sync.failedAssets.includes(asset);
            const partial = result.sync.partialAssets.includes(asset);
            const ids = Object.keys(result.holdings)
              .filter((identity) => identity.includes(`:${asset}:flexible:`))
              .map((identity) => externalIdFromScoped(identity));
            setResult("bybit-global", asset, "flexible", "holdingApi", {
              status: failed ? "error" : partial ? "partial" : ids.length ? "returned" : "empty",
              ids,
              rowCount: ids.length,
              complete: !failed && !partial,
              ...(!apiAssetsFor("bybit-global", "flexible", "holdingApi").includes(asset)
                ? { note: "本次通过现有账户接口只读检查；常规同步尚未接入此资产。" }
                : {}),
            });
          }
        } catch {
          for (const asset of availableApiAssetsFor("bybit-global", "flexible", "holdingApi")) setResult("bybit-global", asset, "flexible", "holdingApi", { status: "error", complete: false });
        }
      }));
      jobs.push(withSyncPlatform("bybit-global", async () => {
        try {
          const scan = await scanBybitFixedHoldings(bybit);
          const rows = scan.rows;
          for (const asset of availableApiAssetsFor("bybit-global", "fixed", "holdingApi")) {
            const assetRows = rows.filter((row) => row.coin === asset);
            const identityIncomplete = !scan.complete || assetRows.some((row) => !row.productId || !row.duration);
            const outputRows = assetRows.map((row) => ({
              id: bybitFixedIdentityId(row.productId, row.duration),
              ...(row.duration ? { duration: row.duration } : {}),
              ...(row.status ? { status: row.status } : {}),
              hasPositiveHolding: row.hasPositiveHolding,
            }));
            setResult("bybit-global", asset, "fixed", "holdingApi", {
              status: identityIncomplete ? "partial" : assetRows.length ? "returned" : "empty",
              ids: outputRows.map((row) => row.id).filter((id): id is string => Boolean(id)),
              rows: outputRows,
              rowCount: assetRows.length,
              complete: !identityIncomplete,
            });
          }
        } catch {
          for (const asset of availableApiAssetsFor("bybit-global", "fixed", "holdingApi")) {
            setResult("bybit-global", asset, "fixed", "holdingApi", { status: "error", complete: false });
          }
        }
      }));
    }

    const saved = credentials["bitget-global"];
    const bitget = saved?.apiKey && saved.apiSecret && saved.passphrase
      ? { apiKey: saved.apiKey, apiSecret: saved.apiSecret, passphrase: saved.passphrase } : undefined;
    if (bitget && includeSavings) {
      jobs.push(withSyncPlatform("bitget-global", async () => {
        const results = await probeBitgetAssets(bitget, target?.asset ? [target.asset] : monitoredAssets);
        for (const result of results) {
          const asset = result.asset;
          for (const productType of ["flexible", "fixed"] as const) {
            const productRows = result.productApi.rows.filter((row) => row.periodType === productType);
            const productCapability = platformCapabilities.find((item) => item.accountId === "bitget-global" && item.asset === asset && item.productType === productType);
            setResult("bitget-global", asset, productType, "productApi", {
              status: result.productApi.status === "error" ? "error"
                : result.productApi.status === "partial" ? "partial"
                  : productRows.length ? "returned" : "empty",
              ids: productRows.map((row) => row.productId).filter((id): id is string => Boolean(id)),
              rows: sanitizeApiRows(productRows, "productId", false, "apy"),
              rowCount: productRows.length,
              complete: result.productApi.status === "returned" || result.productApi.status === "empty",
              ...(!productCapability?.productDailySync ? { note: "本次为只读探测；常规同步尚未接入此范围。" } : {}),
            });
            const holdingApi = productType === "flexible" ? result.holdingsApi : result.fixedHoldingsApi;
            setResult("bitget-global", asset, productType, "holdingApi", {
              status: holdingApi.status === "error" ? "error" : holdingApi.complete ? "checked" : "partial",
              complete: holdingApi.complete,
              note: "仅报告接口状态，不公开账户持仓。",
            });
          }
        }
      }).catch(() => stopForAccount("bitget-global")));
    }

    const krakenCredential = credentials.kraken;
    if (krakenCredential && credentialReady("kraken")) {
      jobs.push(withSyncPlatform("kraken", async () => {
        const snapshot = await fetchKrakenSnapshot(krakenCredential);
        krakenRetryAfter = snapshot.sync.retryAfterSeconds;
        const completeScopes = new Set(snapshot.sync.completeScopeKeys);
        for (const scope of scopes) {
          if (scope.accountId !== "kraken" || !isAsset(scope.asset)) continue;
          const rows = snapshot.rates.filter((rate) => rate.catalog?.asset === scope.asset
            && rate.productType === scope.productType).map(safeLiveRateRow);
          const productStatus = snapshot.sync.productStatus;
          setResult("kraken", scope.asset, scope.productType, "productApi", {
            status: productStatus === "complete" ? rows.length ? "returned" : "empty" : productStatus,
            rows,
            ids: rows.flatMap(({ id }) => id === null ? [] : [id]),
            rowCount: rows.length,
          });
          const complete = completeScopes.has(platformCapabilityScopeKey("kraken", scope.asset, scope.productType));
          setResult("kraken", scope.asset, scope.productType, "holdingApi", {
            status: complete ? "checked" : snapshot.sync.holdingStatus === "error" ? "error" : "partial",
            complete,
          });
        }
      }).catch(() => stopForAccount("kraken")));
    }
    const okxCredential = credentials["okx-global"];
    if (credentialReady("okx-global")) {
      jobs.push(withSyncPlatform("okx-global", async () => {
        const okxCredentials = {
          apiKey: okxCredential!.apiKey,
          apiSecret: okxCredential!.apiSecret,
          passphrase: okxCredential!.passphrase!,
        };
        try {
          const result = await fetchOkxSavingsHoldings(okxCredentials);
          const snapshotIncomplete = result.snapshotComplete === false || (result.invalidAssets?.length ?? 0) > 0;
          for (const asset of availableApiAssetsFor("okx-global", "flexible", "holdingApi")) {
            const present = result.observedAssets.includes(asset);
            const unreadableAmount = result.invalidAssets?.includes(asset) ?? false;
            setResult("okx-global", asset, "flexible", "holdingApi", {
              status: unreadableAmount || snapshotIncomplete ? "partial" : present ? "returned" : "empty",
              ids: present ? [asset] : [],
              rowCount: present ? 1 : 0,
              complete: !snapshotIncomplete,
              note: unreadableAmount
                ? "返回了该币种，但余额字段无法读取；未据此更新持仓金额。"
                : snapshotIncomplete
                  ? "回包包含无法完整识别的持仓行；本次缺行不按零处理。"
                  : "余额接口；只报告币种是否出现，不报告金额。",
            });
          }
        } catch {
          for (const asset of availableApiAssetsFor("okx-global", "flexible", "holdingApi")) setResult("okx-global", asset, "flexible", "holdingApi", { status: "error", complete: false });
        }
      }));
    }

    await Promise.all(jobs);
    // Run the optional quote last, under the same request budget. Its expected
    // Classic-account rejection must not stop any ordinary Savings requests.
    if (bitget && includeCashPlus && !failedAccount) {
      return withSyncPlatform("bitget-global", () => probeBitgetCashPlusProduct(bitget));
    }
  }), { stopOnError: true });
  const { captured, result: cashPlus } = guardedProbe.result;

  for (const record of captured) applyCapturedRecord(record, setResult);
  // A blocked job may finish first. Attribute the failure to the original
  // outbound request, including its body diagnostic if it was available.
  const failure = guardedProbe.failedRequestId
    ? summarizePlatformApiFailures(captured.filter((record) => record.requestId === guardedProbe.failedRequestId))[0]
    : undefined;
  const cashPlusFailed = cashPlus?.status === "request_failed";
  const incompatible = cashPlusFailed && cashPlus.apiCode === "40084"
    && (cashPlus.httpStatus === 400 || cashPlus.httpStatus === 200)
    && (!guardedProbe.failedRequestId || (failure?.endpoint === bitgetCashPlusApi.path && failure.apiCode === "40084"));
  const account = guardedProbe.failedRequestId ? failure?.accountId : failedAccount ?? (cashPlusFailed ? "bitget-global" : undefined);
  const platform = krakenRetryAfter !== undefined ? capabilityPlatformName("kraken")
    : account ? capabilityPlatformName(account) : "平台";
  const stopReason = krakenRetryAfter !== undefined || (failure && isExchangeRateLimit(failure)) ? "rate_limited"
    : incompatible && guardedProbe.stopReason === "request_failed" ? null : guardedProbe.stopReason;
  if (stopReason === "request_failed" || (!stopReason && (failedAccount || (cashPlusFailed && !incompatible)))) {
    return { error: capabilityFailureMessage(platform, failure), status: 502 };
  }
  const retryAfterSeconds = krakenRetryAfter ?? guardedProbe.retryAfterSeconds;
  const checks = buildCapabilityChecks(scopes);
  return {
    generatedAt,
    dataChangesCommitted: false,
    cooldownRecorded: false,
    includesHoldingAmounts: false,
    checkedScopeCount: checks.length / 2,
    checkedItemCount: checks.length,
    requestSafety: {
      requestsStarted: guardedProbe.requestsStarted,
      requestLimit: guardedProbe.requestLimit,
      concurrencyLimit: guardedProbe.concurrencyLimit,
      stopReason,
      ...(stopReason === "rate_limited" ? { rateLimitedPlatform: platform } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    },
    checks,
    additionalChecks: includeCashPlus ? [{
      accountId: "bitget-global",
      platform: capabilityPlatformName("bitget-global"),
      region: "Global",
      productType: "cashplus",
      item: "product_apr",
      api: bitgetCashPlusApi,
      apiSupport: "支持",
      dailySyncStatus: "仅探测",
      result: cashPlusResult(cashPlus, generatedAt, credentialReady("bitget-global"), incompatible),
    }] : [],
    apiFailureSummary: summarizePlatformApiFailures(captured).filter((item) => !incompatible || item.endpoint !== bitgetCashPlusApi.path),
  };
}

function cashPlusResult(
  quote: Awaited<ReturnType<typeof probeBitgetCashPlusProduct>> | undefined,
  checkedAt: string, configured: boolean, incompatible: boolean,
) {
  if (!quote || (quote.status === "request_failed" && !quote.httpStatus)) {
    const status = configured ? "not_checked" : "not_configured";
    return { status, label: statusLabel(status, 0), checkedAt: null, complete: null };
  }
  if (quote.status === "request_failed") {
    return {
      status: incompatible ? "not_applicable" : "error",
      label: incompatible ? "当前账户模式不适用" : "请求失败",
      apiCode: quote.apiCode, httpStatus: quote.httpStatus, checkedAt, complete: incompatible ? null : false,
    };
  }
  return {
    status: quote.status,
    label: quote.status === "empty" ? "成功但空" : statusLabel(quote.status, quote.coins.length),
    checkedAt, complete: quote.status !== "partial", aprPercent: quote.aprPercent, coins: quote.coins,
  };
}

type PlatformApiFailure = ReturnType<typeof summarizePlatformApiFailures>[number];

function isExchangeRateLimit({ accountId, apiCode, accessReason }: PlatformApiFailure) {
  return accessReason === "rate_limited"
    || (accountId?.startsWith("bybit-") && apiCode === "10006")
    || (accountId?.startsWith("binance-") && apiCode === "-1003")
    || (accountId === "okx-global" && apiCode === "50011")
    || (accountId === "bitget-global" && apiCode === "429");
}

function capabilityFailureMessage(platform: string, failure?: PlatformApiFailure) {
  const stopped = (reason: string, action = "请稍后重试。") => `${platform} ${reason}，本次检测已停止。${action}`;
  if (!failure) return stopped("接口检查失败");
  const { accountId, apiCode, reason, httpStatus, accessReason } = failure;
  if (reason === "timeout_or_abort") return stopped("请求超时");
  if (reason === "network_or_type_error") return stopped("连接失败");
  if (accessReason === "ip_not_allowed") return stopped("拒绝了当前 IP", "请检查 IP 白名单。");
  if (accessReason === "region_restricted" || httpStatus === 451) return stopped("限制当前地区访问", "请检查服务可用地区。");
  if (accountId?.startsWith("bybit-") && failure.endpoint?.endsWith("/product")) {
    if (httpStatus === 401 || httpStatus === 403) return stopped("公开接口拒绝访问");
    if (reason === "invalid_json") return stopped("返回的数据无法读取");
    return stopped("公开接口请求失败");
  }
  if ((accountId === "bybit-global" && apiCode === "10005")
    || (accountId === "bitget-global" && apiCode === "40014")
    || (accountId === "okx-global" && apiCode === "50120")) {
    return stopped("API 权限不足", "请检查只读权限。");
  }
  if ((accountId === "bybit-global" && apiCode === "10003")
    || (accountId === "bitget-global" && apiCode === "40037")
    || (accountId === "okx-global" && apiCode === "50111")) {
    return stopped("API 凭证无效", "请检查 API 配置。");
  }
  if (httpStatus === 401 || httpStatus === 403 || apiCode === "-2015") {
    return stopped("拒绝访问", "请检查 API 配置、只读权限和 IP 白名单。");
  }
  if (reason === "invalid_json") return stopped("返回的数据无法读取");
  return stopped(apiCode ? "拒绝了请求" : "请求失败");
}

type CapabilityCheck = {
  accountId: string;
  platform: string;
  region: string;
  asset: string;
  productType: CapabilityProductType;
  item: "product_apr" | "holding";
  apiSupport: "支持" | "不支持" | "待确认";
  result: {
    status: ProbeStatus;
    label: string;
    rowCount: number | null;
    rows: SafeApiRow[];
    rateSummary?: ApiProbe["rateSummary"];
    complete: boolean | null;
    checkedAt: string | null;
    note?: string;
  };
  api: {
    mode: "public" | "authenticated" | "manual";
    method: "GET" | "POST" | null;
    path: string | null;
    host: string | null;
    requiredPermission: string;
    officialDocs: string[];
  };
  dailySyncStatus: "已接入日常同步" | "仅探测" | "未接入" | "不适用／人工维护";
  holdingEmptyMeansZero: "yes" | "no" | "unverified" | null;
  holdingEmptyEvidence: string | null;
  regionalEvidence?: Array<{
    region: string;
    apiSupport: CapabilityCheck["apiSupport"];
    result: CapabilityCheck["result"];
    api: CapabilityCheck["api"];
  }>;
};

function buildCapabilityChecks(scopes: CapabilityScope[]): CapabilityCheck[] {
  const checks: CapabilityCheck[] = [];
  const mexcByScope = new Map<string, CapabilityCheck>();
  const regionLabels: Record<string, string> = {
    global: "Global",
    bahrain: "Bahrain",
    eu: "EU",
    philippines: "PH",
    uk: "UK",
  };

  for (const scope of scopes) {
    const capability = platformCapabilities.find((entry) => entry.accountId === scope.accountId
      && entry.asset === scope.asset && entry.productType === scope.productType);
    if (!capability) continue;
    for (const [field, item] of [["productApi", "product_apr"], ["holdingApi", "holding"]] as const) {
      const probe = scope[field];
      const reference = capabilityApiReference(scope.accountId, scope.asset as typeof monitoredAssets[number], scope.productType, field);
      const isManual = probe.mode === "unsupported";
      const api = {
        mode: (isManual ? "manual" : probe.mode) as CapabilityCheck["api"]["mode"],
        method: reference.method,
        path: reference.path,
        host: reference.host,
        requiredPermission: reference.permission,
        officialDocs: reference.officialDocs,
      };
      const isPrivateHolding = item === "holding";
      const safeHoldingStatus = isPrivateHolding && (probe.status === "returned" || probe.status === "empty")
        ? "checked"
        : probe.status;
      const result = {
        status: safeHoldingStatus,
        label: isPrivateHolding ? holdingStatusLabel(probe.status) : probe.statusLabel,
        rowCount: isPrivateHolding ? null : probe.rowCount,
        rows: isPrivateHolding ? [] : probe.rows,
        ...(!isPrivateHolding && probe.rateSummary ? { rateSummary: probe.rateSummary } : {}),
        complete: probe.complete,
        checkedAt: probe.checkedAt,
        ...(probe.note ? { note: probe.note } : {}),
      };
      const apiSupport = apiSupportForMode(probe.mode);
      const dailySyncStatus = isManual
        ? "不适用／人工维护"
        : probe.dailySyncEnabled
          ? "已接入日常同步"
          : probe.checkedAt
            ? "仅探测"
            : "未接入";
      const record: CapabilityCheck = {
        accountId: scope.accountId,
        platform: capabilityPlatformName(scope.accountId),
        region: scope.accountId.startsWith("mexc-") ? "PH/UK" : regionLabels[capability.region],
        asset: scope.asset,
        productType: scope.productType,
        item,
        apiSupport,
        result,
        api,
        dailySyncStatus,
        holdingEmptyMeansZero: item === "holding" ? reference.emptyHoldingMeansZero : null,
        holdingEmptyEvidence: item === "holding" ? reference.emptyHoldingEvidence : null,
      };
      if (scope.accountId.startsWith("mexc-")) {
        const key = `${scope.asset}:${scope.productType}:${item}`;
        const existing = mexcByScope.get(key);
        const regionalEvidence = {
          region: regionLabels[capability.region],
          apiSupport,
          result,
          api,
        };
        if (existing) existing.regionalEvidence?.push(regionalEvidence);
        else {
          record.regionalEvidence = [regionalEvidence];
          mexcByScope.set(key, record);
          checks.push(record);
        }
      } else {
        checks.push(record);
      }
    }
  }
  return checks;
}

export function apiSupportForMode(mode: PlatformApiMode): CapabilityCheck["apiSupport"] {
  return mode === "unsupported" ? "不支持" : "支持";
}

function holdingStatusLabel(status: ProbeStatus) {
  switch (status) {
    case "unsupported": return "项目没有可用接口";
    case "not_configured": return "未配置";
    case "not_checked": return "未检查";
    case "checked":
    case "returned":
    case "empty": return "接口调用成功；账户结果不公开";
    case "partial": return "部分返回；账户结果不公开";
    case "error": return "请求失败";
  }
}

/** Return safe, compact upstream failure details without response bodies or request identifiers. */
export function summarizePlatformApiFailures(records: Array<Record<string, unknown>>) {
  const requests = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    const event = record.event;
    if (!["exchange_http", "exchange_payload", "exchange_body_error"].includes(String(event))) continue;
    const requestId = typeof record.requestId === "string" ? record.requestId : `unlinked-${requests.size}`;
    const current = requests.get(requestId) ?? {};
    requests.set(requestId, { ...current, ...record });
  }

  const knownHosts = new Set([
    "api-gcp.binance.com", "api.binance.com", "api.bybit.com", "api.bytick.com", "api.bybit.eu",
    "api.bitget.com", "openapi.okx.com", "www.okx.com",
  ]);
  const allowedAccounts = new Set(platformCapabilities.map((entry) => entry.accountId));
  const grouped = new Map<string, {
    accountId: string | null;
    host?: string;
    endpoint?: string;
    asset?: string;
    reason: string;
    httpStatus?: number;
    apiCode?: string;
    accessReason?: string;
    requestCount: number;
  }>();

  for (const record of requests.values()) {
    const httpStatus = Number.isInteger(record.httpStatus) ? record.httpStatus as number : undefined;
    const apiCode = typeof record.apiCode === "string" ? record.apiCode : undefined;
    const accessReason = typeof record.accessReason === "string" ? record.accessReason : undefined;
    const outcome = typeof record.outcome === "string" ? record.outcome : undefined;
    const errorKind = typeof record.errorKind === "string" ? record.errorKind : undefined;
    const bodyInvalid = record.bodyKind === "invalid_json";
    const apiRejected = apiCode !== undefined && !["0", "00000", "absent"].includes(apiCode);
    const httpFailed = httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300);
    if (!outcome && !errorKind && !accessReason && !bodyInvalid && !apiRejected && !httpFailed) continue;

    const rawPlatform = typeof record.platform === "string" ? record.platform : "";
    const host = typeof record.host === "string" && knownHosts.has(record.host) ? record.host : undefined;
    const accountId = allowedAccounts.has(rawPlatform)
      ? rawPlatform
      : host === "api.bybit.eu"
        ? "bybit-eu"
        : host && ["api.bybit.com", "api.bytick.com"].includes(host)
          ? "bybit-global"
          : null;
    const rawEndpoint = typeof record.endpoint === "string" ? record.endpoint : "";
    const endpoint = /^\/[a-zA-Z0-9/_-]{1,120}$/.test(rawEndpoint) ? rawEndpoint : undefined;
    const asset = isAsset(record.asset) ? record.asset : undefined;
    const reason = outcome ?? accessReason ?? errorKind ?? (bodyInvalid ? "invalid_json" : apiRejected ? "api_rejected" : `http_${httpStatus}`);
    const key = JSON.stringify([accountId, host, endpoint, asset, reason, httpStatus, apiCode, accessReason]);
    const existing = grouped.get(key);
    if (existing) existing.requestCount += 1;
    else grouped.set(key, {
      accountId,
      ...(host ? { host } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(asset ? { asset } : {}),
      reason,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      ...(apiRejected ? { apiCode } : {}),
      ...(accessReason ? { accessReason } : {}),
      requestCount: 1,
    });
  }
  return [...grouped.values()].slice(0, 80);
}

function initialApi(mode: PlatformApiMode, dailySyncEnabled: boolean, credentialReady: boolean): ApiProbe {
  const status: ProbeStatus = mode === "unsupported"
    ? "unsupported"
    : mode === "authenticated" && !credentialReady ? "not_configured" : "not_checked";
  return {
    mode,
    dailySyncEnabled,
    status,
    statusLabel: statusLabel(status, 0),
    rowCount: null,
    ids: [],
    rows: [],
    complete: null,
    checkedAt: null,
    ...(status === "unsupported" ? { note: "项目目前没有可用接口；按人工方式维护。" } : {}),
    ...(status === "not_checked" && !dailySyncEnabled ? { note: "接口已知，但日常同步尚未接入。" } : {}),
  };
}

function statusLabel(status: ProbeStatus, _rowCount: number) {
  void _rowCount;
  switch (status) {
    case "unsupported": return "项目没有可用接口";
    case "not_configured": return "未配置";
    case "not_checked": return "未检查";
    case "checked": return "接口调用成功；账户结果不公开";
    case "returned": return "有数据";
    case "empty": return "没有返回该币种产品";
    case "partial": return "部分返回";
    case "error": return "请求失败";
  }
}

function applyCapturedRecord(
  record: Record<string, unknown>,
  setResult: (
    accountId: string,
    asset: string,
    productType: CapabilityProductType,
    field: "productApi" | "holdingApi",
    result: { status: ProbeStatus; ids?: string[]; rows?: SafeApiRow[]; rowCount?: number; complete?: boolean; note?: string },
  ) => void,
) {
  const rows = (value: unknown) => Array.isArray(value) ? value as Array<Record<string, unknown>> : [];
  const strings = (value: unknown) => typeof value === "string" && value ? [value] : [];
  if (record.event === "binance_flexible_rows") {
    const accountId = String(record.platform ?? "");
    const asset = String(record.asset ?? "");
    for (const [field, key, countKey, completeKey] of [
      ["productApi", "productRows", "productRowCount", "productListComplete"],
      ["holdingApi", "positionRows", "positionRowCount", "positionListComplete"],
    ] as const) {
      const entries = rows(record[key]);
      const complete = record[completeKey] === true;
      const rowCount = typeof record[countKey] === "number" ? record[countKey] as number : entries.length;
      const reportRows = field === "productApi"
        ? entries.map((entry) => ({
          ...entry,
          apr: typeof entry.apr === "number" ? entry.apr : rows(entry.tiers)[0]?.apr,
          rateCalculation: "base_plus_bonus",
        }))
        : entries;
      setResult(accountId, asset, "flexible", field, {
        status: complete ? rowCount ? "returned" : "empty" : "partial",
        ids: entries.flatMap((entry) => strings(entry.productId)),
        rows: sanitizeApiRows(reportRows, "productId", field === "holdingApi"),
        rowCount,
        complete,
      });
    }
    return;
  }
  if (record.event === "binance_locked_rows") {
    const accountId = String(record.platform ?? "");
    for (const asset of monitoredAssets) {
      for (const [field, key, completeKey, idKey] of [
        ["productApi", "productRows", "productListComplete", "externalProjectId"],
        ["holdingApi", "positionRows", "positionListComplete", "externalProjectId"],
      ] as const) {
        const entries = rows(record[key]).filter((entry) => String(entry.asset ?? "").toUpperCase() === asset);
        const complete = record[completeKey] === true;
        setResult(accountId, asset, "fixed", field, {
          status: complete ? entries.length ? "returned" : "empty" : "partial",
          ids: entries.flatMap((entry) => strings(entry[idKey])),
          rows: sanitizeApiRows(entries, idKey, field === "holdingApi"),
          rowCount: entries.length,
          complete,
        });
      }
    }
    return;
  }
  if (record.event === "bybit_flexible_rows") {
    const accountId = record.platform === accountDisplayNames["bybit-eu"] ? "bybit-eu" : "bybit-global";
    const asset = String(record.coin ?? "");
    const entries = rows(record.rows);
    const included = rows(record.includedProducts);
    const rowCount = typeof record.rowCount === "number" ? record.rowCount : entries.length;
    const idsWithUsableRates = new Set(included.flatMap((entry) => strings(entry.productId)));
    const incomplete = Number(record.unmappedRowCount ?? 0) > 0
      || Number(record.scopeMismatchCount ?? 0) > 0
      || entries.length !== rowCount
      || entries.some((entry) => !strings(entry.productId).length || !idsWithUsableRates.has(String(entry.productId)));
    const safeRows = sanitizeApiRows(entries, "productId", false).map((row) => ({
      ...row,
      rateShape: row.id && idsWithUsableRates.has(row.id) ? row.rateShape : "no_rate" as const,
    }));
    setResult(accountId, asset, "flexible", "productApi", {
      status: incomplete ? "partial" : rowCount ? "returned" : "empty",
      ids: entries.flatMap((entry) => strings(entry.productId)),
      rows: safeRows,
      rowCount,
      complete: !incomplete,
    });
    return;
  }
  if (record.event === "bybit_flexible_position_rows") {
    const accountId = String(record.account ?? "");
    const asset = String(record.asset ?? "");
    const entries = rows(record.rows);
    const complete = record.listComplete === true
      && Number(record.scopeMismatchCount ?? 0) === 0
      && Number(record.missingIdentityCount ?? 0) === 0
      && Number(record.invalidAmountCount ?? 0) === 0;
    setResult(accountId, asset, "flexible", "holdingApi", {
      status: !complete ? "partial" : entries.length ? "returned" : "empty",
      ids: entries.flatMap((entry) => strings(entry.productId)),
      rows: sanitizeApiRows(entries, "productId", true),
      rowCount: typeof record.rowCount === "number" ? record.rowCount : entries.length,
      complete,
    });
    return;
  }
  if (record.event === "bybit_fixed_rows") {
    const accountId = String(record.platform ?? "");
    for (const [field, key, statusKey, idKey] of [
      ["productApi", "productRows", "productApiStatus", "productId"],
      ["holdingApi", "positionRows", "holdingsApiStatus", "productId"],
    ] as const) {
      const all = rows(record[key]);
      for (const asset of monitoredAssets) {
        const entries = all.filter((entry) => String(entry.coin ?? "").toUpperCase() === asset);
        const endpointStatus = record[statusKey];
        const endpointOk = endpointStatus === "success";
        const identityRows = entries.map((entry) => ({
          ...entry,
          productId: bybitFixedIdentityId(entry.productId, entry.duration),
        }));
        setResult(accountId, asset, "fixed", field, {
          status: endpointStatus === "error"
            ? "error"
            : endpointStatus === "partial"
              ? "partial"
              : entries.length ? "returned" : "empty",
          ids: identityRows.flatMap((entry) => strings(entry.productId)),
          rows: sanitizeApiRows(identityRows, idKey, field === "holdingApi"),
          rowCount: entries.length,
          complete: endpointOk,
        });
      }
    }
  }
}

function bybitFixedIdentityId(value: unknown, durationValue: unknown) {
  const productId = typeof value === "string" ? value.trim() : "";
  if (!productId) return null;
  const duration = typeof durationValue === "string" ? durationValue.trim().toLowerCase() : "";
  return duration && /^\d+(?:\.\d+)?[dhm]$/.test(duration) ? `${productId}@${duration}` : productId;
}

function safeLiveRateRow(rate: LiveRate): SafeApiRow {
  const tierCount = rate.rateShape === "single_rate" ? 0 : rate.tiers?.length ?? 0;
  const hasBaseRate = rate.rateCoverage
    ? rate.rateCoverage !== "unavailable"
    : Number.isFinite(rate.apr);
  const row: SafeApiRow = { id: rate.externalProductId ?? null };
  if (rate.availability) row.status = rate.availability;
  row.rateShape = rate.rateShape ?? (tierCount ? "tiered_rate" : hasBaseRate ? "single_rate" : "no_rate");
  if (Number.isFinite(rate.apr)) row.apr = rate.apr;
  if (Number.isFinite(rate.baseApr)) row.baseApr = rate.baseApr;
  if (rate.bonusTiers?.length) row.bonusTiers = rate.bonusTiers.map((tier) => ({ ...tier }));
  if (rate.tiers?.length) row.tiers = rate.tiers.map((tier) => ({ ...tier }));
  row.rateCalculation = rate.catalog?.exchange === "binance" && rate.productType !== "fixed" ? "base_plus_bonus" : "direct";
  if (rate.minimumAmount !== undefined) row.subscriptionMinimum = rate.minimumAmount;
  if (rate.termDays !== undefined) row.duration = String(rate.termDays);
  if (rate.termMonths !== undefined) row.durationMonths = rate.termMonths;
  if (rate.rateUnit === "APY") row.apy = rate.tiers?.[0]?.apy;
  if (rate.subscriptionMaximum !== undefined) row.subscriptionMaximum = rate.subscriptionMaximum;
  if (rate.subscriptionMaximumStatus) row.subscriptionMaximumStatus = rate.subscriptionMaximumStatus;
  if (rate.subscriptionMaximumSource) row.subscriptionMaximumSource = rate.subscriptionMaximumSource;
  if (rate.productPoolRemaining !== undefined) row.productPoolRemaining = rate.productPoolRemaining;
  if (tierCount) row.tierCount = tierCount;
  return row;
}

function mergeSafeApiRows(previous: SafeApiRow[], incoming: SafeApiRow[]) {
  const previousById = new Map(previous.map((row) => [row.id, row]));
  return incoming.map((row) => {
    const old = previousById.get(row.id);
    if (!old) return row;
    return {
      ...old,
      ...row,
      rateShape: row.rateShape ?? old.rateShape,
      tierCount: row.tierCount ?? old.tierCount,
    };
  });
}

function sanitizeApiRows(rows: Array<Record<string, unknown>>, idKey: string, holding: boolean, rateKind?: "apr" | "apy"): SafeApiRow[] {
  return rows.map((row) => {
    const id = typeof row[idKey] === "string" && row[idKey] ? row[idKey] as string : null;
    const safe: SafeApiRow = { id };
    if (typeof row.status === "string") safe.status = row.status;
    if (typeof row.productLevel === "string") safe.productLevel = row.productLevel;
    if (typeof row.periodType === "string") safe.periodType = row.periodType;
    if (typeof row.period === "string" || typeof row.period === "number") safe.period = String(row.period);
    if (typeof row.duration === "string" || typeof row.duration === "number") safe.duration = String(row.duration);
    if (typeof row.asset === "string") safe.asset = row.asset;
    if (!holding) {
      const tierCount = countRateTiers(row);
      const tieredRateReturned = hasRateInTiers(row, rateKind);
      const baseRateReturned = [row.apr, row.estimateApr, row.apy, row.estimateApy, row.latestAnnualPercentageRate]
        .some((value) => safeRateNumber(value) !== undefined);
      if (tierCount !== undefined) safe.tierCount = tierCount;
      safe.rateShape = row.rateShape === "single_rate" || row.rateShape === "tiered_rate" || row.rateShape === "no_rate"
        ? row.rateShape
        : row.apyType === "single" ? "single_rate"
          : row.apyType === "ladder" ? "tiered_rate"
            : tieredRateReturned ? "tiered_rate" : baseRateReturned ? "single_rate" : "no_rate";
      const apr = safeRateNumber(row.apr ?? row.estimateApr);
      const apy = safeRateNumber(row.apy ?? row.estimateApy);
      const baseApr = safeRateNumber(row.baseApr ?? row.baseAprPercent);
      if (apr !== undefined && rateKind !== "apy") safe.apr = apr;
      if (apy !== undefined) safe.apy = apy;
      if (rateKind === "apy" && apy === undefined && apr !== undefined) safe.apy = apr;
      if (baseApr !== undefined) safe.baseApr = baseApr;
      if (row.rateCalculation === "base_plus_bonus" || row.rateCalculation === "direct") safe.rateCalculation = row.rateCalculation;
      else safe.rateCalculation = "direct";
      const tiers = sanitizeRateTiers(row, rateKind) ?? [];
      if (tiers.length) safe.tiers = tiers;
      if (rateKind === "apy") {
        if (row.aprStatus === "available" || row.aprStatus === "unavailable") safe.aprStatus = row.aprStatus;
        if (row.capacityStatus === "available" || row.capacityStatus === "unavailable") safe.capacityStatus = row.capacityStatus;
        if (row.tierStructureStatus === "complete" || row.tierStructureStatus === "incomplete") safe.tierStructureStatus = row.tierStructureStatus;
      }
      if (Array.isArray(row.bonusTiers)) {
        safe.bonusTiers = row.bonusTiers.flatMap((value) => {
          if (!value || typeof value !== "object") return [];
          const tier = value as Record<string, unknown>;
          const min = safeNumber(tier.min);
          const max = safeNumber(tier.max);
          const bonusApr = safeRateNumber(tier.apr);
          return min !== undefined && max !== undefined && bonusApr !== undefined ? [{ min, max, apr: bonusApr }] : [];
        });
      }
      const minAmount = safeNumber(row.subscriptionMinimum ?? row.minAmount ?? row.minStakeAmount ?? row.minimumAmount);
      if (minAmount !== undefined) safe.subscriptionMinimum = minAmount;
      const hasMaxAmount = Object.hasOwn(row, "subscriptionMaximum") || Object.hasOwn(row, "maxAmount") || Object.hasOwn(row, "maxStakeAmount");
      const rawMaxAmount = Object.hasOwn(row, "subscriptionMaximum") ? row.subscriptionMaximum
        : Object.hasOwn(row, "maxAmount") ? row.maxAmount : row.maxStakeAmount;
      const parsedMaxAmount = safeNumber(rawMaxAmount);
      if (hasMaxAmount) {
        safe.subscriptionMaximum = parsedMaxAmount === -1 ? null : parsedMaxAmount ?? null;
        safe.subscriptionMaximumSource = row.subscriptionMaximumSource === "not_returned" || row.maxAmountSource === "not_returned" ? "not_returned" : "api";
        safe.subscriptionMaximumStatus = row.subscriptionMaximumStatus === "not_returned" || row.maxAmountStatus === "not_returned"
          ? "not_returned"
          : row.subscriptionMaximumStatus === "unlimited" || row.maxAmountStatus === "unlimited" || parsedMaxAmount === -1
          ? "unlimited"
          : row.subscriptionMaximumStatus === "unreadable" || row.maxAmountStatus === "unreadable" || parsedMaxAmount === undefined
            ? "unreadable"
            : "limited";
      }
      const poolRemaining = safeNumber(row.productPoolRemaining ?? row.productPoolRemainingAmount);
      if (poolRemaining !== undefined) safe.productPoolRemaining = poolRemaining;
      if (typeof row.tierScheduleComplete === "boolean") safe.tierScheduleComplete = row.tierScheduleComplete;
      if (typeof row.limitFieldsComplete === "boolean") safe.limitFieldsComplete = row.limitFieldsComplete;
      if (typeof row.apyType === "string") safe.apyType = row.apyType;
    }
    if (typeof row.eligibleForMonitoring === "boolean") safe.eligibleForMonitoring = row.eligibleForMonitoring;
    if (typeof row.isVip === "boolean") safe.isVip = row.isVip;
    if (typeof row.specialUserGroupRequired === "boolean") safe.specialUserGroupRequired = row.specialUserGroupRequired;
    return safe;
  });
}

function countRateTiers(row: Record<string, unknown>) {
  const raw = Array.isArray(row.tiers)
    ? row.tiers
    : Array.isArray(row.tierAprDetails)
      ? row.tierAprDetails
      : Array.isArray(row.tieredApyList)
        ? row.tieredApyList
        : Array.isArray(row.apyList)
          ? row.apyList
        : Array.isArray(row.tierAnnualPercentageRate)
          ? row.tierAnnualPercentageRate
          : row.tierAnnualPercentageRate && typeof row.tierAnnualPercentageRate === "object"
            ? Object.keys(row.tierAnnualPercentageRate)
            : undefined;
  return raw?.length;
}

function hasRateInTiers(row: Record<string, unknown>, rateKind?: "apr" | "apy") {
  const raw = Array.isArray(row.tiers)
    ? row.tiers
    : Array.isArray(row.tierAprDetails)
      ? row.tierAprDetails
      : Array.isArray(row.tieredApyList)
        ? row.tieredApyList
        : Array.isArray(row.apyList)
          ? row.apyList
        : Array.isArray(row.tierAnnualPercentageRate)
          ? row.tierAnnualPercentageRate
        : [];
  return raw.some((value) => {
    if (!value || typeof value !== "object") return false;
    const tier = value as Record<string, unknown>;
    const apr = safeRateNumber(tier.apr ?? tier.estimateApr);
    const apy = safeRateNumber(tier.apy ?? tier.estimateApy ?? tier.currentApy ?? (rateKind === "apy" ? tier.apr : undefined));
    return rateKind === "apy" ? apy !== undefined || apr !== undefined : apr !== undefined || apy !== undefined;
  });
}

function sanitizeRateTiers(row: Record<string, unknown>, rateKind?: "apr" | "apy"): SafeApiRow["tiers"] {
  const raw = Array.isArray(row.tiers) ? row.tiers
    : Array.isArray(row.tierAprDetails) ? row.tierAprDetails
      : Array.isArray(row.tieredApyList) ? row.tieredApyList
        : Array.isArray(row.apyList) ? row.apyList
          : [];
  return raw.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const tier = value as Record<string, unknown>;
    const min = safeNumber(tier.min ?? tier.minStepVal);
    const rawMax = safeNumber(tier.max ?? tier.maxStepVal);
    const apr = safeRateNumber(tier.apr ?? tier.estimateApr);
    const apy = safeRateNumber(tier.apy ?? tier.estimateApy ?? tier.currentApy ?? (rateKind === "apy" ? tier.apr : undefined));
    const missingRate = rateKind === "apy" && row.aprStatus === "unavailable";
    if (min === undefined || (!missingRate && apr === undefined && apy === undefined)) return [];
    return [{
      min,
      max: rawMax === -1 ? null : rawMax ?? null,
      ...(rateKind === "apy" ? (apy !== undefined ? { apy } : {}) : apr !== undefined ? { apr } : {}),
      ...(tier.maxStatus === "unlimited" || rawMax === -1 ? { maxStatus: "unlimited" as const } : {}),
      ...(tier.maxSource === "api" || tier.maxSource === "product_limit" ? { maxSource: tier.maxSource } : {}),
    }];
  });
}

function safeNumber(value: unknown): number | undefined {
  return parseExchangeNumber(value, { allowThousandsSeparators: true });
}

function safeRateNumber(value: unknown): number | undefined {
  return parseExchangeNumber(value, { allowPercentSuffix: true, allowThousandsSeparators: true });
}

function summarizeRateShapes(rows: SafeApiRow[]) {
  return {
    singleRateRows: rows.filter((row) => row.rateShape === "single_rate").length,
    tieredRateRows: rows.filter((row) => row.rateShape === "tiered_rate").length,
    noRateRows: rows.filter((row) => row.rateShape === "no_rate").length,
    unknownRateRows: rows.filter((row) => !row.rateShape).length,
  };
}

function externalIdFromScoped(value: string) {
  const marker = value.lastIndexOf(":");
  return marker >= 0 ? value.slice(marker + 1) : value;
}

function limitedUnique(values: string[]) {
  return [...new Set(values.filter(Boolean))].slice(0, reportIdLimit);
}
