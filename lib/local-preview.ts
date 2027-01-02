import { productShouldBeActive } from "./opportunity-policy";
import type { HoldingMap, Product, ProductChangeEvent } from "./domain";
import type { ProductOverrideMap } from "./product-overrides";
import { previewProducts } from "./preview-fixtures";
import { buildManualProductIdentity } from "./product-identity";
import { nextScheduledRefreshAt } from "./sync-cache";
import { isLocalDevelopmentRequest } from "./request-security";
import { bitgetWalletRate } from "./bitget-wallet-product";
import { COINBASE_LENDING_ACCOUNT_ID } from "./coinbase-lending-config";
import { coinbaseVaultProducts } from "./wallet-products";
import { buildSyncChangeEvents } from "./product-change-events";
import { rateFromApy } from "./rate-quote";

const bgwPreviewId = "preview-bgw-morph-usdc";
const krakenFlexiblePreviewId = "preview-kraken-usdt-flexible";
const krakenFixedPreviewId = "preview-kraken-usdc-fixed";
const localSyncStateScenarios = new Set(["empty", "partial", "error", "success", "syncing", "initial-syncing", "initial-error"]);

/** Pin local-only preview fixtures for repeatable browser screenshots. */
export function localPreviewTime(requestUrl: string) {
  const value = new URL(requestUrl).searchParams.get("previewAt");
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return new Date();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? parsed : new Date();
}

export function localPrivateProductsPreview(now = new Date(), apiDatesPreview = false, cachePairPreview = false) {
  const freshAt = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
  const cachedAt = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString();
  const cachePairAt = new Date(Math.floor(now.getTime() / 60_000) * 60_000 - 12 * 60 * 60 * 1000);
  const rates = [
    // API product states: complete, cached, base-only, max-only and fresh
    // fixed-term data. The product catalogue also includes an unavailable API
    // row below so edit mode can show the no-rate state.
    previewRate("bn-bh-usdt", [[0, 500, 6.2], [500, null, 2.5]], freshAt, "Binance Bahrain 官方账户 API"),
    previewRate("bn-g-usdt", [[0, 300, 5.8], [300, null, 2.5]], cachedAt, "Binance Global 官方账户 API"),
    previewRate("bn-g-usdc", [[0, 200, 5.8], [200, null, 2.2]], freshAt, "Binance Global 官方账户 API"),
    previewRate("by-g-usdc", [[0, 300, 4.2]], freshAt, "Bybit Global 官方公开 API", { rateCoverage: "base_only" }),
    previewRate("by-eu-usdt", [[0, null, 5.2]], freshAt, "Bybit EU 官方公开 API"),
    previewRate("by-g-usdt-short-fixed", [[0, null, 8.8]], freshAt, "Bybit Global 官方固定期限 API", { productType: "fixed", termDays: 7, rateCoverage: "max_only", rateUnit: "APY" }),
    previewRate("by-g-btc-3d", [[0, 1, 6.4]], freshAt, "Bybit Global 官方固定期限 API", { productType: "fixed", termDays: 3, rateUnit: "APY" }),
    // Bitget returns two distinct flexible offers for the same coin. This
    // preview keeps the 300 USDT position on the 0–300 offer and leaves the
    // 0–100000 promotion empty, matching the production regression case.
    previewRate("bg-usdt-simple", [[0, 300, 8.06], [300, null, 1.3]], freshAt, "Bitget 官方账户产品 API", { rateUnit: "APY" }),
    previewRate("bg-usdt-promo", [[0, 100000, 10]], freshAt, "Bitget 官方账户产品 API", { rateUnit: "APY" }),
    previewRate("bg-usdc", [[0, 300, 5.8], [300, null, 1.75]], cachedAt, "Bitget 官方账户 API", { rateUnit: "APY" }),
  ];
  // Two identical Bybit products exercise the same missing purchase-date rule
  // with different holding sources: one is read-only from API and one is
  // editable by the user.
  const bybitEligibilityApi = previewBybitEligibilityProduct("preview-bybit-fixed-api", "api", freshAt, now);
  const bybitEligibilityManual = previewBybitEligibilityProduct("preview-bybit-fixed-manual", "manual", freshAt, now);
  const boundaryOpportunity = previewBybitFixedProduct("preview-apr-six", "api", freshAt, {
    name: "Fixed Saving · 7 天 · 利率边界",
    termDays: 7,
    tiers: [{ id: "preview-apr-six-tier-0", min: 0, max: 200, apr: 6 }],
  });
  const heldBelowThreshold = previewBybitFixedProduct("preview-below-threshold-held", "api", freshAt, {
    name: "Fixed Saving · 7 天 · 低于门槛但有持仓",
    termDays: 7,
    tiers: [{ id: "preview-below-threshold-held-tier-0", min: 0, max: 200, apr: 5.9 }],
  });
  const heldLongTerm = previewBybitFixedProduct("preview-long-term-held", "api", freshAt, {
    name: "Fixed Saving · 30 天 · 有持仓",
    termDays: 30,
    tiers: [{ id: "preview-long-term-held-tier-0", min: 0, max: 500, apr: 8 }],
  });
  const heldUnavailable = previewBybitFixedProduct("preview-unavailable-held", "api", freshAt, {
    name: "Fixed Saving · 已停止申购但有持仓",
    availability: "unavailable",
    termDays: 7,
    tiers: [{ id: "preview-unavailable-held-tier-0", min: 0, max: 100, apr: 7.2 }],
  });
  const heldIneligible = previewBybitFixedProduct("preview-ineligible-held", "api", freshAt, {
    name: "Fixed Saving · 不合资格但有持仓",
    eligibilityRequired: true,
    eligibilityLabel: "新用户",
    eligibilityStatus: "ineligible",
    termDays: 7,
    tiers: [{ id: "preview-ineligible-held-tier-0", min: 0, max: 100, apr: 7.1 }],
  });
  const previousCycle = previewBybitFixedProduct("preview-cycle-old", "api", freshAt, {
    name: "Fixed Saving · 上一期仍有持仓",
    availability: "unavailable",
    externalProductId: "preview-reused-product-id",
    subscriptionStartsAt: new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString(),
    subscriptionEndsAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
    termDays: 7,
    tiers: [{ id: "preview-cycle-old-tier-0", min: 0, max: 100, apr: 6.8 }],
  });
  const currentCycle = previewBybitFixedProduct("preview-cycle-new", "api", freshAt, {
    name: "Fixed Saving · 新一期零持仓",
    availability: "available",
    externalProductId: "preview-reused-product-id",
    subscriptionStartsAt: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    subscriptionEndsAt: new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000).toISOString(),
    termDays: 7,
    tiers: [{ id: "preview-cycle-new-tier-0", min: 0, max: 100, apr: 6.9 }],
  });
  const expiredBinanceHolding = previewBinanceFixedProduct("preview-binance-fixed-expired-held", {
    name: "Simple Earn Locked · 5 天 · 已到期（仍有持仓）",
  }, now);
  const expiredBinanceEmpty = previewBinanceFixedProduct("preview-binance-fixed-expired-zero", {
    name: "Simple Earn Locked · 5 天 · 已到期（持仓为 0）",
  }, now);
  const products = [
    ...rates.map((rate) => {
      if (rate.productId === "bg-usdt-promo") return previewBitgetPromoProduct(rate);
      const product = previewProduct(rate.productId, rate);
      if (!cachePairPreview || rate.productId !== "bn-g-usdt") return product;
      return {
        ...product,
        aprSource: "cache" as const,
        aprFetchedAt: new Date(cachePairAt.getTime() + 5_000).toISOString(),
        capacitySource: "cache" as const,
        capacityFetchedAt: new Date(cachePairAt.getTime() + 45_000).toISOString(),
      };
    }),
    bybitEligibilityApi,
    bybitEligibilityManual,
    boundaryOpportunity,
    heldBelowThreshold,
    heldLongTerm,
    heldUnavailable,
    heldIneligible,
    previousCycle,
    currentCycle,
    expiredBinanceHolding,
    expiredBinanceEmpty,
    previewProduct("bn-bh-usdc", undefined, { rateCoverage: "unavailable" }),
    previewProduct("bg-usdgo"),
    previewBitgetWalletProduct(),
    ...previewCoinbaseLendingProducts(),
    previewKrakenProduct(krakenFlexiblePreviewId, "USDT", freshAt, 4.25, "flexible"),
    previewKrakenProduct(krakenFixedPreviewId, "USDC", freshAt, 6.2, "fixed"),
    previewProduct("mexc-ph-usdt"),
    previewProduct("mexc-ph-usdc"),
    previewProduct("okx-usdt"),
    previewProduct("okx-usdc"),
    previewProduct("okx-btc"),
  ];
  if (apiDatesPreview) {
    products.push(
      previewBinanceFixedProduct("preview-binance-date-missing", {
        name: "定期理财 · API 买入日缺失", termDays: 7, availability: "available",
        subscriptionStartsAt: undefined, subscriptionEndsAt: undefined,
        tiers: [{ id: "preview-binance-date-missing-tier-0", min: 0, max: 100, apr: 6.2 }],
      }, now),
      previewBinanceFixedProduct("preview-binance-date-derived", {
        name: "日期推算 · API 到期时间缺失", termDays: 7, availability: "available",
        subscriptionStartsAt: undefined, subscriptionEndsAt: undefined,
        tiers: [{ id: "preview-binance-date-derived-tier-0", min: 0, max: 200, apr: 7.5 }],
      }, now),
    );
  }
  const holdingUpdates: HoldingMap = {
    "bn-bh-usdt": 180,
    "bn-g-usdt": 650,
    "by-g-usdc": 0,
    "by-eu-usdt": 250,
    // The current Bybit BTC request fails, but the account has a previous
    // holding snapshot. This exercises the "holding cache" state separately
    // from the product-rate cache above.
    "by-g-btc-3d": 0.2,
    "bg-usdc": 200,
    [bgwPreviewId]: 123.45,
    ...previewCoinbaseHoldings({ core: 100, "high-yield": 200 }),
    [krakenFlexiblePreviewId]: 100,
    [krakenFixedPreviewId]: 100,
    "bg-usdt-simple": 300,
    "bg-usdt-promo": 0,
    "preview-bybit-fixed-api": 0,
    "preview-bybit-fixed-manual": 80,
    "preview-apr-six": 0,
    "preview-below-threshold-held": 25,
    "preview-long-term-held": 40,
    "preview-unavailable-held": 30,
    "preview-ineligible-held": 20,
    "preview-cycle-old": 10,
    "preview-cycle-new": 0,
    "preview-binance-fixed-expired-held": 300,
    "preview-binance-fixed-expired-zero": 0,
    "okx-usdt": 500,
    "okx-usdc": 500,
    "okx-btc": 0,
    ...(apiDatesPreview ? { "preview-binance-date-missing": 40, "preview-binance-date-derived": 80 } : {}),
  };
  // Binance returns this position maturity through redeemAt. The timeline
  // uses that API date directly; production fallback remains purchase date +
  // term when redeemAt is absent.
  const expiredBinanceRedeemAt = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const changeEvents: ProductChangeEvent[] = [
    {
      id: "preview-change-bn-g-usdt-rate",
      productId: "bn-g-usdt",
      type: "rate",
      title: "首档年化利率下调",
      before: "6.80%",
      after: "5.80%",
      observedAt: new Date(now.getTime() - 45 * 60 * 1000).toISOString(),
      source: "定时刷新",
      attention: true,
    },
    {
      id: "preview-change-bn-g-usdt-capacity",
      productId: "bn-g-usdt",
      type: "capacity",
      title: "首档额度减少",
      before: "500 USDT",
      after: "300 USDT",
      observedAt: new Date(now.getTime() - 7 * 60 * 60 * 1000).toISOString(),
      source: "每日首次打开",
      attention: false,
    },
    {
      id: "preview-change-bg-usdt-holding",
      productId: "bg-usdt-simple",
      type: "holding",
      title: "持仓变化",
      before: "280 USDT",
      after: "300 USDT",
      observedAt: new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
      source: "手动刷新",
    },
    {
      id: "preview-change-by-eu-usdt-holding",
      productId: "by-eu-usdt",
      type: "holding",
      title: "持仓变化",
      before: "180 USDT",
      after: "250 USDT",
      observedAt: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
      source: "每日首次打开",
    },
    {
      id: "preview-change-by-fixed-maturity",
      productId: "preview-binance-fixed-expired-held",
      type: "maturity",
      title: `定期于 ${formatPreviewShortDate(expiredBinanceRedeemAt)} 到期`,
      observedAt: new Date(now.getTime() - 30 * 60 * 1000).toISOString(),
      source: "定时刷新",
      attention: true,
    },
    {
      id: "preview-change-bybit-usdc-rate",
      productId: "by-g-usdc",
      type: "rate",
      title: "基础年化利率变化",
      before: "4.80%",
      after: "4.20%",
      observedAt: new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString(),
      source: "手动刷新",
    },
    {
      id: "preview-change-manual-fixed-apr",
      productId: "manual-preview-fixed",
      type: "rate",
      title: "年化利率修改",
      before: "6.20%",
      after: "6.50%",
      observedAt: new Date(now.getTime() - 90 * 60 * 1000).toISOString(),
      source: "手动编辑",
    },
    ...Array.from({ length: 24 }, (_, index): ProductChangeEvent => {
      const daysAgo = index + 1;
      const observedAt = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000 - (index % 6) * 60 * 60 * 1000).toISOString();
      const examples: Array<Pick<ProductChangeEvent, "type" | "title" | "before" | "after">> = [
        { type: "rate", title: "首档年化利率调整", before: index % 2 ? "6.20%" : "6.80%", after: index % 2 ? "6.80%" : "6.20%" },
        { type: "capacity", title: "首档额度调整", before: index % 2 ? "300 USDT" : "500 USDT", after: index % 2 ? "500 USDT" : "300 USDT" },
        { type: "holding", title: "持仓变化", before: `${250 + index * 10} USDT`, after: `${260 + index * 10} USDT` },
        { type: "availability", title: "申购状态变化", before: index % 2 ? "暂停" : "可申购", after: index % 2 ? "可申购" : "暂停" },
      ];
      return {
        id: `preview-change-bn-g-usdt-history-${index + 1}`,
        productId: "bn-g-usdt",
        observedAt,
        source: index % 3 === 0 ? "定时刷新" : index % 3 === 1 ? "每日首次打开" : "手动刷新",
        ...examples[index % examples.length],
      };
    }),
  ];
  return {
    products,
    rates,
    rateFallbacks: { "bn-g-usdt": cachedAt, "bg-usdc": cachedAt },
    holdingUpdates,
    holdingSourceIds: Object.keys(holdingUpdates).filter((productId) => productId !== "preview-bybit-fixed-manual"),
    holdingFallbacks: { "bn-g-usdt": cachedAt, "bg-usdc": cachedAt, "by-g-btc-3d": cachedAt },
    fetchedAt: freshAt,
    partial: true,
    holdingSyncStates: {
      "bn-bh-usdc": "not_configured",
      "bn-g-usdc": "synced",
      "by-g-btc-3d": "error",
      "by-g-usdt-short-fixed": "partial",
      "preview-bybit-fixed-api": "synced",
      "preview-apr-six": "synced",
      "preview-below-threshold-held": "synced",
      "preview-long-term-held": "synced",
      "preview-unavailable-held": "synced",
      "preview-ineligible-held": "synced",
      "preview-cycle-old": "synced",
      "preview-cycle-new": "synced",
      "preview-binance-fixed-expired-held": "synced",
      "preview-binance-fixed-expired-zero": "synced",
      "bg-usdt-simple": "synced",
      "bg-usdt-promo": "synced",
      [bgwPreviewId]: "synced",
      ...Object.fromEntries(coinbaseVaultProducts.map(({ identityKey }) => [identityKey, "synced" as const])),
      [krakenFlexiblePreviewId]: "synced",
      [krakenFixedPreviewId]: "synced",
      "okx-usdt": "synced",
      "okx-usdc": "synced",
      "okx-btc": "synced",
      ...(apiDatesPreview ? { "preview-binance-date-missing": "synced" as const, "preview-binance-date-derived": "synced" as const } : {}),
    },
    holdingPositions: [
      ...(apiDatesPreview ? [
        { productId: "preview-binance-date-missing", positionId: "date-missing", amount: 40, source: "api" as const, updatedAt: freshAt },
        { productId: "preview-binance-date-derived", positionId: "date-derived", amount: 80,
          purchaseAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(), source: "api" as const, updatedAt: freshAt },
      ] : []),
      {
        productId: "preview-binance-fixed-expired-held",
        positionId: "preview-binance-position-expired-held",
        amount: 300,
        purchaseAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString(),
        redeemAt: expiredBinanceRedeemAt,
        source: "api" as const,
        updatedAt: freshAt,
      },
      {
        productId: "preview-binance-fixed-expired-zero",
        positionId: "preview-binance-position-expired-zero",
        amount: 0,
        purchaseAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString(),
        redeemAt: expiredBinanceRedeemAt,
        source: "api" as const,
        updatedAt: freshAt,
      },
    ],
    changeEvents,
    note: "本地测试数据：包含完整、缓存、字段缺失、资格待确认、未获取、同步失败、部分同步和两种 Bybit 持仓来源。",
    failures: ["Bybit Global 定期产品"],
    fallbackUpdatedAt: cachedAt,
    cache: {
      state: "fresh" as const,
      updatedAt: freshAt,
      expiresAt: null,
      lastAttemptAt: freshAt,
      lastError: null,
      scheduledAt: nextScheduledRefreshAt(now.getTime()),
      scheduledState: "scheduled" as const,
    },
  };
}

export function localPrivateHoldingsPreview(now = new Date(), apiDatesPreview = false) {
  const updatedAt = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const holdings: HoldingMap = {
    "by-eu-usdt": 250,
    "by-eu-usdc": 500,
    "bg-usdgo": 200,
    "mexc-ph-usdt": 100,
    "preview-bybit-fixed-manual": 80,
    "preview-binance-fixed-expired-held": 300,
    "preview-binance-fixed-expired-zero": 0,
  };
  const overrides: ProductOverrideMap = {
    "bg-usdgo": manualOverride(5.5, 1000, updatedAt),
    "mexc-ph-usdt": manualOverride(5.2, 2000, updatedAt),
    "mexc-ph-usdc": { apr: 4.8, firstTierLimit: null, termDays: null, purchaseDate: null, updatedAt },
    "okx-usdt": { apr: 10, firstTierLimit: 500, termDays: null, purchaseDate: null, updatedAt },
    "okx-usdc": { apr: 10, firstTierLimit: 500, termDays: null, purchaseDate: null, updatedAt },
    "okx-btc": { apr: 5, firstTierLimit: 0.01, termDays: null, purchaseDate: null, updatedAt },
    [bgwPreviewId]: { apr: 6.72, firstTierLimit: null, firstTierUnlimited: true, termDays: null, purchaseDate: null, updatedAt },
    ...Object.fromEntries(coinbaseVaultProducts.map(({ id, identityKey }) => [
      identityKey, { apr: id === "core" ? 3.8 : 5.6, firstTierLimit: null, termDays: null, purchaseDate: null, updatedAt },
    ])),
    "preview-apr-six": { apr: null, firstTierLimit: null, termDays: null, purchaseDate: dateOnlyOffset(now, -1), updatedAt },
    "preview-below-threshold-held": { apr: null, firstTierLimit: null, termDays: null, purchaseDate: dateOnlyOffset(now, -2), updatedAt },
    "preview-long-term-held": { apr: null, firstTierLimit: null, termDays: null, purchaseDate: dateOnlyOffset(now, -4), updatedAt },
    "preview-unavailable-held": { apr: null, firstTierLimit: null, termDays: null, purchaseDate: dateOnlyOffset(now, -10), updatedAt },
    "preview-ineligible-held": { apr: null, firstTierLimit: null, termDays: null, purchaseDate: dateOnlyOffset(now, -2), updatedAt },
    "preview-cycle-old": { apr: null, firstTierLimit: null, termDays: null, purchaseDate: dateOnlyOffset(now, -14), updatedAt },
  };
  const manualProducts = [
    previewManualProduct("manual-preview-limited", "USDT", "limited", 7),
    previewManualProduct("manual-preview-fixed", "USDT", "fixed", 7),
    previewManualProduct("manual-preview-fixed-missing-term", "USDT", "fixed"),
    previewManualProduct("manual-preview-fixed-missing-date", "USDT", "fixed", 7),
    previewManualProduct("manual-preview-apr-missing", "USDT", "flexible"),
  ];
  holdings["manual-preview-limited"] = 80;
  holdings["manual-preview-fixed"] = 40;
  holdings["manual-preview-fixed-missing-term"] = 30;
  holdings["manual-preview-fixed-missing-date"] = 25;
  overrides["manual-preview-limited"] = { apr: 7.5, firstTierLimit: 200, termDays: 7, purchaseDate: dateOnlyOffset(now, -3), updatedAt };
  overrides["manual-preview-fixed"] = { apr: 6.2, firstTierLimit: 100, termDays: 7, purchaseDate: dateOnlyOffset(now, -12), updatedAt };
  overrides["manual-preview-fixed-missing-term"] = { apr: 6.2, firstTierLimit: 100, termDays: null, purchaseDate: null, updatedAt };
  overrides["manual-preview-fixed-missing-date"] = { apr: 6.0, firstTierLimit: 100, termDays: null, purchaseDate: null, updatedAt };
  // Only this opt-in preview replaces rows 5/9; default manual edit fixtures
  // remain available to the existing save, delete and type-switch tests.
  if (apiDatesPreview) {
    for (const id of ["manual-preview-fixed", "manual-preview-limited"]) {
      const index = manualProducts.findIndex((product) => product.id === id);
      manualProducts.splice(index, 1);
      delete holdings[id];
      delete overrides[id];
    }
  }
  return { holdings, overrides, manualProducts, hiddenProductIds: [], found: true };
}

// Fixed source time makes repeated page reloads useful for timestamp regression
// checks. These scenarios are available only behind the development preview.
export function isLocalSyncStateScenario(scenario: string | null): scenario is string {
  return scenario !== null && localSyncStateScenarios.has(scenario);
}

export function localProductThresholdPreview(now: Date, threshold: number) {
  const preview = localPrivateProductsPreview(now);
  const boundary = previewBybitFixedProduct("preview-apr-five", "api", preview.fetchedAt, {
    name: "Fixed Saving · 7 天 · 年化利率 5%",
    termDays: 7,
    tiers: [{ id: "preview-apr-five-tier-0", min: 0, max: 200, apr: 5 }],
  });
  const products = [...preview.products, boundary].filter((product) =>
    productShouldBeActive(product, { known: true, amount: preview.holdingUpdates[product.id] ?? 0 }, false, threshold));
  return { ...preview, products, productThreshold: threshold };
}

function previewCoinbaseLendingProducts() {
  return coinbaseVaultProducts.map(({ identityKey, externalProductId, label }): Product => ({
    id: identityKey,
    identityKey,
    externalProductId,
    accountId: COINBASE_LENDING_ACCOUNT_ID,
    exchange: "coinbase-lending",
    region: "base",
    asset: "USDC",
    name: label,
    productVariant: label,
    productDataMode: "manual",
    holdingDataMode: "api",
    productType: "flexible",
    productTypeStatus: "known",
    rateCoverage: "unavailable",
    aprStatus: "unavailable",
    capacityStatus: "unavailable",
    tierStructureStatus: "complete",
    tiers: [{ id: `${identityKey}-tier-0`, min: 0, max: null, apr: 0 }],
    source: { kind: "manual", label: "整体年化利率由用户填写" },
  }));
}

function previewCoinbaseHoldings(amounts: Record<(typeof coinbaseVaultProducts)[number]["id"], number>): HoldingMap {
  return Object.fromEntries(coinbaseVaultProducts.map(({ id, identityKey }) => [identityKey, amounts[id]]));
}

function localCoinbaseLendingPreview(now: Date) {
  const preview = localPrivateProductsPreview(now);
  return {
    ...preview,
    holdingUpdates: { ...preview.holdingUpdates, ...previewCoinbaseHoldings({ core: 300_000_000_000, "high-yield": 200_000_000_000 }) },
  };
}

export function localSyncScenarioPreview(scenario: string | null, now = new Date(), motionStep = 0) {
  if (scenario === "value-refresh") return localValueRefreshPreview(now, motionStep);
  if (scenario === "coinbase-lending") return localCoinbaseLendingPreview(now);
  if (scenario === "history-long") {
    const preview = localPrivateProductsPreview(now);
    const event: ProductChangeEvent = {
      id: "preview-change-long-subscription-status",
      productId: "bn-g-usdt",
      type: "availability",
      title: "申购状态变化",
      before: "活动面向所有完成身份验证的账户开放，支持追加申购。新申购金额从次日开始计息，已有持仓的收益和赎回时间以平台账户页面显示为准。",
      after: "暂停新申购，已有持仓继续按原规则计息",
      observedAt: now.toISOString(),
      source: "手动刷新",
    };
    return { ...preview, changeEvents: [event, ...preview.changeEvents] };
  }
  if (!isLocalSyncStateScenario(scenario)) return null;
  const initial = scenario.startsWith("initial-");
  const empty = scenario === "empty";
  const sourceAt = "2026-09-05T00:56:15.064Z";
  const updatedAt = scenario === "error" ? sourceAt : now.toISOString();
  const ids = ["bg-usdc", "bn-g-usdc"];
  const rates = initial || empty ? [] : ids.map((id) => previewRate(id, [[0, 500, 6.2]], updatedAt, "本地模拟 API"));
  const failedIds = scenario === "partial" ? ["bg-usdc"] : scenario === "error" ? ids : [];
  return {
    products: rates.map((rate) => previewProduct(rate.productId, rate)),
    rates,
    rateFallbacks: scenario === "error" ? Object.fromEntries(ids.map((id) => [id, sourceAt])) : {},
    holdingUpdates: initial || empty ? {} : { "bg-usdc": 299.64, "bn-g-usdc": 0 },
    holdingSourceIds: initial || empty ? [] : ids,
    holdingFallbacks: Object.fromEntries(failedIds.map((id) => [id, sourceAt])),
    holdingSyncStates: empty ? {} : Object.fromEntries(ids.map((id) => [id, failedIds.includes(id) ? "error" : "synced"])),
    fetchedAt: initial ? null : updatedAt,
    partial: scenario === "partial",
    failures: scenario.endsWith("error") ? ["产品和持仓数据更新失败"] : scenario === "partial" ? ["Bitget（持仓接口未完整返回）"] : [],
    cache: {
      state: scenario.endsWith("syncing") ? "syncing" : scenario.endsWith("error") ? "error" : "updated",
      updatedAt: initial ? null : updatedAt,
      lastAttemptAt: now.toISOString(),
      lastError: scenario.endsWith("error") ? "产品和持仓数据更新失败" : null,
      expiresAt: null,
      scheduledAt: nextScheduledRefreshAt(now.getTime()),
      scheduledState: scenario.endsWith("syncing") ? "syncing" as const : "scheduled" as const,
    },
  };
}

function valueRefreshSample(changed: boolean, fetchedAt: string) {
  const firstTierMax = changed ? 400 : 500;
  const rates = [
    previewRate("bn-bh-usdt", [[0, firstTierMax, changed ? 9.4 : 8.35], [firstTierMax, null, 2.5]], fetchedAt, "本地模拟 API"),
    previewRate("bg-usdt-simple", [[0, 350, 7.1], [350, null, 1.3]], fetchedAt, "本地模拟 API"),
    { ...previewRate("bn-g-usdt", [[0, 250, changed ? 5.95 : 5.4]], fetchedAt, "本地模拟 API"), aprSource: "cache" as const },
  ];
  return { rates, holdingUpdates: { "bn-bh-usdt": changed ? 620 : 180, "bg-usdt-simple": changed ? 150 : 145, "bn-g-usdt": 0 } };
}

function localValueRefreshPreview(now: Date, motionStep: number) {
  const step = Number.isSafeInteger(motionStep) && motionStep > 0 ? motionStep : 0;
  const fetchedAt = new Date(now.getTime() - 5 * 60_000 + Math.min(step, 5 * 60_000)).toISOString();
  const cachedAt = new Date(now.getTime() - 12 * 60 * 60_000).toISOString();
  const { rates, holdingUpdates } = valueRefreshSample(step % 2 === 1, fetchedAt);
  const products = rates.map((rate) => previewProduct(rate.productId, rate, {
    aprStatus: "available",
    aprSource: rate.productId === "bn-g-usdt" ? "cache" : "live",
    ...(rate.productId === "bn-g-usdt" ? { aprFetchedAt: cachedAt, availability: "unavailable" } : {}),
    capacityStatus: "available",
    capacitySource: "live",
    tierStructureStatus: "complete",
  }));
  // Generate the refresh events through the same rules as a real sync.
  // Stable IDs let each response include recent history without replaying old alerts.
  const changeEvents: ProductChangeEvent[] = [{
    id: "preview-motion-old-bitget-rate", productId: "bg-usdt-simple", type: "rate",
    title: "首档年化利率上调", before: "5.90%", after: "7.10%",
    observedAt: cachedAt, source: "定时刷新", attention: true,
  }];
  for (let offset = 0; offset < Math.min(step, 6); offset += 1) {
    const eventStep = step - offset;
    const observedAt = new Date(Date.parse(fetchedAt) - offset * 1000).toISOString();
    const changed = eventStep % 2 === 1;
    changeEvents.push(...buildSyncChangeEvents(valueRefreshSample(!changed, observedAt), valueRefreshSample(changed, observedAt), "定时刷新", observedAt)
      .map((event, index) => ({ ...event, id: `preview-motion-${eventStep}-${index}` })));
  }
  const holdingSourceIds = Object.keys(holdingUpdates);
  return {
    products,
    rates,
    rateFallbacks: {},
    holdingUpdates,
    holdingSourceIds,
    holdingFallbacks: {},
    holdingSyncStates: Object.fromEntries(holdingSourceIds.map((id) => [id, "synced" as const])),
    changeEvents,
    fetchedAt,
    partial: false,
    note: "本地模拟数据",
    failures: [],
    cache: {
      state: step === 0 ? "fresh" as const : "updated" as const,
      updatedAt: fetchedAt,
      lastAttemptAt: fetchedAt,
      lastError: null,
      expiresAt: null,
      scheduledAt: null,
      scheduledState: "disabled" as const,
    },
  };
}

function previewBitgetWalletProduct(): Product {
  const rate = bitgetWalletRate();
  return {
    id: bgwPreviewId, accountId: "bitget-wallet-morph", exchange: "bitget-wallet", region: "morph", asset: "USDC",
    name: "Gauntlet USDC", identityKey: rate.identityKey!, externalProductId: rate.externalProductId,
    productDataMode: "manual", holdingDataMode: "api", productType: "flexible", productTypeStatus: "known",
    rateCoverage: "unavailable", capacityStatus: "available", tierStructureStatus: "complete",
    tiers: [{ id: `${bgwPreviewId}-tier-0`, min: 0, max: null, maxStatus: "unlimited", apr: 0 }],
    source: { kind: "manual", label: rate.sourceLabel },
  };
}

function previewKrakenProduct(id: string, asset: "USDT" | "USDC", fetchedAt: string, apy: number, productType: "flexible" | "fixed"): Product {
  return {
    id, identityKey: id, accountId: "kraken", exchange: "kraken", region: "global", asset,
    name: productType === "fixed" ? "Kraken Earn · Timed" : "Kraken Earn · Instant",
    productDataMode: "api", holdingDataMode: "api", apiAccess: "authenticated", productType, productTypeStatus: "known",
    rateCoverage: "complete", aprStatus: "available", capacityStatus: "available", tierStructureStatus: "complete",
    rateUnit: "APY",
    ...(productType === "fixed" ? { termMonths: 36, holdingRateStatus: "unverified" } : {}),
    tiers: [{ id: `${id}-tier-0`, min: 0, max: null, maxStatus: "unlimited", ...rateFromApy(apy) }],
    source: { kind: "live", label: "Kraken Earn 本地预览", fetchedAt },
  };
}

function previewBybitEligibilityProduct(id: string, holdingDataMode: "api" | "manual", fetchedAt: string, now: Date): Product {
  return previewBybitFixedProduct(id, holdingDataMode, fetchedAt, {
    name: "Fixed Saving · 3 天",
    termDays: 3,
    minimumAmount: 100,
    subscriptionEndsAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    eligibilityRequired: true,
    eligibilityLabel: "Crazy Thursday: New User",
    eligibilityStatus: "unknown",
    tiers: [{ id: `${id}-tier-0`, min: 0, max: 200, apr: 555 }],
  });
}

function previewBybitFixedProduct(
  id: string,
  holdingDataMode: "api" | "manual",
  fetchedAt: string,
  patch: Partial<Product> = {},
): Product {
  const base = previewProducts.find((product) => product.id === "by-g-usdt-short-fixed")!;
  return {
    ...base,
    id,
    name: "Fixed Saving · 7 天",
    productType: "fixed",
    termDays: 7,
    tiers: [{ id: `${id}-tier-0`, min: 0, max: 200, apr: 6.5 }],
    source: { kind: "live", label: "Bybit Global 官方固定期限 API", fetchedAt },
    rateCoverage: "complete",
    availability: "available",
    identityKey: id,
    ...patch,
    productDataMode: "api",
    apiAccess: "authenticated",
    holdingDataMode,
  };
}

function previewBinanceFixedProduct(id: string, patch: Partial<Product> = {}, now = new Date()): Product {
  const account = previewProducts.find((product) => product.id === "bn-g-usdt")!;
  const purchaseDate = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
  return {
    ...account,
    id,
    name: "Simple Earn Locked · 5 天",
    productType: "fixed",
    termDays: 5,
    tiers: [{ id: `${id}-tier-0`, min: 0, max: 300, apr: 20 }],
    source: { kind: "live", label: "Binance Global 定期账户 API", fetchedAt: now.toISOString() },
    rateCoverage: "complete",
    availability: "unavailable",
    externalProductId: "Usdt*5*FS_Apac",
    identityKey: id,
    subscriptionStartsAt: purchaseDate.toISOString(),
    subscriptionEndsAt: now.toISOString(),
    ...patch,
    productDataMode: "api",
    apiAccess: "authenticated",
    holdingDataMode: "api",
  };
}

export function isLocalPreviewRequest(request: Request) {
  return isLocalDevelopmentRequest(request)
    && new URL(request.url).searchParams.get("preview") === "1";
}

/** Keep local read-failure previews in their loading state long enough to inspect. */
export async function delayLocalPreviewScenario(request: Request, scenario: string, delayMs = 1_000) {
  if (!isLocalPreviewRequest(request)) return;
  if (new URL(request.url).searchParams.get("syncScenario") !== scenario) return;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

function previewRate(
  productId: string,
  tiers: Array<[number, number | null, number]>,
  fetchedAt: string,
  sourceLabel: string,
  facts: Partial<Pick<Product, "productType" | "termDays" | "rateCoverage" | "rateUnit">> = {},
) {
  return {
    productId,
    apr: tiers[0]?.[2] ?? 0,
    tiers: tiers.map(([min, max, apr]) => ({
      min, max, apr, ...(max === null ? { maxStatus: "unlimited" as const } : {}),
      // Derive a synthetic quote from the scenario's APR to keep the amounts and thresholds stable.
      ...(facts.rateUnit === "APY" ? { apy: Math.expm1(365 * Math.log1p(apr / 36500)) * 100 } : {}),
    })),
    fetchedAt,
    sourceLabel,
    ...facts,
  };
}

function previewProduct(id: string, rate?: ReturnType<typeof previewRate>, patch: Partial<Omit<Product, "productDataMode" | "apiAccess">> = {}): Product {
  const base = previewProducts.find((product) => product.id === id);
  if (!base) throw new Error(`Missing preview fixture: ${id}`);
  return {
    ...base,
    ...patch,
    ...(rate ? {
      tiers: rate.tiers?.map((tier, index) => ({ ...tier, id: `${id}-tier-${index}` })),
      rateCoverage: rate.rateCoverage ?? (rate.tiers ? "complete" as const : base.rateCoverage),
      source: { kind: "live" as const, label: rate.sourceLabel, fetchedAt: rate.fetchedAt },
      rateUnit: rate.rateUnit,
      productType: rate.productType ?? base.productType,
      termDays: rate.termDays ?? base.termDays,
    } : {}),
  };
}

function previewBitgetPromoProduct(rate: ReturnType<typeof previewRate>) {
  const base = previewProducts.find((product) => product.id === "bg-usdt-simple")!;
  return {
    ...base,
    id: "bg-usdt-promo",
    name: "Simple Earn Flexible · 限时活动",
    externalProductId: "bg-usdt-promo",
    identityKey: "bg-usdt-simple:bg-usdt-promo",
    tiers: rate.tiers?.map((tier, index) => ({ ...tier, id: `bg-usdt-promo-tier-${index}` })) ?? base.tiers,
    rateUnit: rate.rateUnit,
    source: { kind: "live" as const, label: rate.sourceLabel, fetchedAt: rate.fetchedAt },
    rateCoverage: "complete" as const,
    productDataMode: "api" as const,
    apiAccess: "authenticated" as const,
    holdingDataMode: "api" as const,
  };
}

function previewManualProduct(id: string, asset: Product["asset"], kind: "flexible" | "limited" | "fixed", termDays?: number): Product {
  const account = previewProducts.find((product) => product.accountId === "binance-global" && product.asset === asset)!;
  const { apiAccess, ...manualBase } = account;
  void apiAccess;
  return {
    ...manualBase,
    id,
    name: kind === "fixed" ? "手动定期理财" : kind === "limited" ? "手动限时活期" : "手动活期理财",
    productDataMode: "manual",
    holdingDataMode: "manual",
    productType: kind === "fixed" ? "fixed" : "flexible",
    manualKind: kind,
    termDays,
    tiers: [{ id: `${id}-tier-0`, min: 0, max: 200, apr: 0 }],
    source: { kind: "manual", label: "手动录入" },
    rateCoverage: "unavailable",
    identityKey: buildManualProductIdentity({ accountId: account.accountId, asset, productType: kind === "fixed" ? "fixed" : "flexible", slug: id.replace(/^manual-/, "") }),
  };
}

function dateOnlyOffset(now: Date, days: number) {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatPreviewShortDate(value: string) {
  return new Date(value).toLocaleDateString("en-US", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
  });
}

function manualOverride(apr: number, firstTierLimit: number, updatedAt: string) {
  return { apr, firstTierLimit, termDays: null, purchaseDate: null, updatedAt };
}
