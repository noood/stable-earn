import type { Asset, HoldingPosition } from "../domain";
import type { LiveRate } from "../live-rates";
import { platformCapabilities, platformCapabilityScopeKey } from "../platform-capabilities";
import { buildPlatformProductIdentity } from "../product-identity";
import { syncDiagnostic } from "../sync-diagnostics";
import { readKrakenEarn, type KrakenStrategy } from "./kraken-probe";
import { rateFromApy } from "../rate-quote";

type SyncStatus = "complete" | "partial" | "error";
export type KrakenSnapshot = {
  rates: LiveRate[];
  holdings: Record<string, number>;
  positions: HoldingPosition[];
  sync: {
    products: boolean;
    holdings: boolean;
    productStatus: SyncStatus;
    holdingStatus: SyncStatus;
    diagnostic?: string;
    retryAfterSeconds?: number;
    completeScopeKeys: string[];
  };
};

const accountId = "kraken";
const scopes = platformCapabilities.filter((entry) =>
  entry.accountId === accountId && entry.productDailySync && entry.holdingDailySync);

function includedStrategy(asset: Asset, lockType: string) {
  // Kraken's "flex" Auto Earn strategies are distinct from instant Earn.
  const type = lockType === "instant" ? "flexible" : lockType === "timed" ? "fixed" : null;
  return scopes.some((entry) => entry.asset === asset && entry.productType === type);
}

function strategyRate(row: KrakenStrategy, fetchedAt: string): LiveRate {
  const { asset, userCap, duration_months: duration } = row;
  const productType = row.lockType === "timed" ? "fixed" : "flexible";
  const identity = buildPlatformProductIdentity({ accountId, asset, productType, externalProductId: row.id });
  const termMonths = duration && Number.isSafeInteger(duration) ? duration : undefined;
  // The field is named apr_estimate but Kraken quotes APY percentages.
  // Retain the quote and normalize only point estimates for APR calculations.
  const apy = row.aprLowPercent === row.aprHighPercent ? row.aprLowPercent : null;
  const rate = apy === null ? { apr: 0 } : rateFromApy(apy);
  const unlimited = row.userCapStatus === "absent";
  const knownCap = unlimited || userCap !== null;
  return {
    productId: identity.identityKey,
    ...identity,
    name: productType === "fixed" ? "Kraken Earn · Timed" : "Kraken Earn · Instant",
    productType,
    ...(productType === "fixed" ? { termMonths, holdingRateStatus: "unverified" as const } : {}),
    rateUnit: "APY",
    apr: rate.apr,
    rateShape: apy === null ? "no_rate" : "single_rate",
    aprStatus: apy === null ? "unavailable" : "available",
    rateCoverage: apy === null ? "unavailable" : knownCap ? "complete" : "base_only",
    tierStructureStatus: "complete",
    tiers: [{ min: 0, max: userCap, ...rate,
      ...(unlimited ? { maxStatus: "unlimited" as const } : {}) }],
    capacityStatus: knownCap ? "available" : "unavailable",
    subscriptionMaximum: userCap,
    subscriptionMaximumStatus: unlimited ? "unlimited" : userCap === null ? "unreadable" : "limited",
    subscriptionMaximumSource: unlimited ? "not_returned" : "api",
    // Kraken supplies a USD minimum, not a BTC amount. Stablecoins use USD parity.
    ...(asset !== "BTC" && row.minimumUsd ? { minimumAmount: row.minimumUsd } : {}),
    availability: userCap === 0 || row.canAllocate === false ? "unavailable" : row.canAllocate ? "available" : "unknown",
    eligibilityStatus: row.canAllocate === null ? "unknown" : row.canAllocate ? "eligible" : "ineligible",
    fetchedAt,
    sourceLabel: "Kraken Earn 官方 API · APY",
    catalog: { accountId, exchange: "kraken", region: "global", asset, holdingDataMode: "api", apiAccess: "authenticated" },
  };
}

export async function fetchKrakenSnapshot(
  credential: { apiKey: string; apiSecret: string },
  fetchedAt = new Date().toISOString(),
): Promise<KrakenSnapshot> {
  const { products, holdings: allocations, checks } = await readKrakenEarn(credential, { include: includedStrategy });
  const retryAfterSeconds = checks.find((check) => check.retryAfterSeconds !== undefined)?.retryAfterSeconds;
  const incompleteChecks = checks.filter(({ status }) => status === "partial" || status === "error");
  if (incompleteChecks.length) {
    // Notes and issues are assigned by the adapter. Do not log response bodies or account rows.
    syncDiagnostic("kraken_earn_read_incomplete", {
      checks: incompleteChecks.map(({ path, asset, status, httpStatus, issues, note }) => ({ path, asset, status, httpStatus, issues, note })),
    }, true);
  }
  const productStatus = !products ? "error" : products.partial ? "partial" : "complete";
  // Without the complete strategy list a missing allocation cannot prove zero.
  const holdingStatus = !allocations ? "error" : allocations.partial || products?.partial ? "partial" : "complete";
  const complete = productStatus === "complete" && holdingStatus === "complete";
  const accessFailed = incompleteChecks.some(({ item }) => item === "API 只读权限");
  const allocationFailed = incompleteChecks.some(({ item, status }) => item === "holding" && status === "error");
  const failures = accessFailed ? ["API 访问校验失败"] : [
    productStatus === "error" ? "产品信息获取失败" : productStatus === "partial" ? "产品信息未完整获取" : "",
    allocationFailed ? "持仓获取失败" : allocations?.partial ? "持仓未完整核对" : "",
  ].filter(Boolean);
  const rates: LiveRate[] = [];
  const holdings: Record<string, number> = {};
  const positions: HoldingPosition[] = [];
  for (const strategy of products?.byId.values() ?? []) {
    if (!strategy) continue;
    const rate = strategyRate(strategy, fetchedAt);
    rates.push(rate);
    // hide_zero_allocations is set on the all-strategies request.
    const amount = allocations?.amounts.get(strategy.id) ?? 0;
    if (!complete && amount === 0) continue;
    const productId = rate.productId;
    holdings[productId] = amount;
    if (rate.productType === "fixed" && amount > 0) {
      // A per-strategy aggregate does not imply a purchase date or a locked rate.
      positions.push({ productId, accountId, amount, updatedAt: fetchedAt, source: "api" });
    }
  }
  return {
    rates, holdings, positions,
    sync: {
      products: productStatus === "complete",
      holdings: holdingStatus === "complete",
      productStatus, holdingStatus,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      ...(failures.length ? { diagnostic: `scopes:${failures.join("|")}` } : {}),
      completeScopeKeys: complete
        ? scopes.map((scope) => platformCapabilityScopeKey(accountId, scope.asset, scope.productType))
        : [],
    },
  };
}
