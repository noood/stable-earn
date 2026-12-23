import { exchangeFetch, logExchangePayload, readExchangeJson, readExchangeText } from "@/lib/exchange-fetch";
import { signedExchangeRequests } from "@/lib/signed-exchange-requests";
import { buildPlatformProductIdentity } from "@/lib/product-identity";
import { syncDiagnostic } from "@/lib/sync-diagnostics";
import { apiAssetsFor } from "@/lib/platform-capabilities";
import { parseExchangeNumber } from "@/lib/exchange-number";
import type { LiveRate } from "@/lib/live-rates";
import { hmacBase64 } from "@/lib/hmac-sha256";

type BitgetCredentials = {
  apiKey: string;
  apiSecret: string;
  passphrase: string;
  baseUrl?: string;
};

type BitgetApyRow = {
  rateLevel?: string;
  minStepVal?: string | number | null;
  maxStepVal?: string | number | null;
  currentApy?: string | number | null;
};

type BitgetNormalizedTier = { min: number; max: number | null; apr: number; maxStatus?: "unlimited" };

type BitgetProductRow = {
  productId?: string;
  coin?: string;
  periodType?: string;
  period?: string;
  apyType?: string;
  apyList?: BitgetApyRow[];
  status?: string;
  productLevel?: string;
};

type BitgetAssetRow = {
  productId?: string;
  productCoin?: string;
  periodType?: string;
  period?: string;
  holdAmount?: string;
  productLevel?: string;
  apy?: Array<{
    minApy?: string | number | null;
    maxApy?: string | number | null;
    currentApy?: string | number | null;
  }>;
};

type BitgetResponse<Data> = {
  code?: string;
  msg?: string;
  data?: Data;
};

type BitgetAssetPage = {
  resultList?: BitgetAssetRow[];
  endId?: string;
};

type BitgetAssetPageDiagnostic = {
  page: number;
  requestedLimit: number;
  rowCount: number;
  responseKeys: string[];
  endId: string | null;
};

type BitgetAssetCollection = {
  rows: BitgetAssetRow[];
  complete: boolean;
  pageCount: number;
  pages: BitgetAssetPageDiagnostic[];
};
type BitgetApiReadStatus = "complete" | "partial" | "error";

export type BitgetSavingsSnapshot = {
  rates: LiveRate[];
  holdings: Record<string, number>;
  sync: {
    products: boolean;
    holdings: boolean;
    productStatus: BitgetApiReadStatus;
    holdingStatus: BitgetApiReadStatus;
    productDiagnostic?: string;
    holdingsDiagnostic?: string;
  };
};

const bitgetAssetPageSize = 100;
const maxBitgetAssetPages = 50;

type SupportedAsset = "USDT" | "USDC" | "USDGO" | "BTC";

export type BitgetCapabilityProbe = {
  asset: SupportedAsset;
  productApi: {
    status: "returned" | "empty" | "partial" | "error";
    rowCount: number;
    eligibleFlexibleCount: number;
    rows: Array<{
      productId: string | null;
      periodType: string | null;
      period: string | null;
      status: string | null;
      productLevel: string | null;
      apyType: string | null;
      rateShape: "single_rate" | "tiered_rate" | "no_rate";
      eligibleForMonitoring?: boolean;
      tiers: BitgetNormalizedTier[];
      aprStatus: "available" | "unavailable";
      capacityStatus: "available" | "unavailable";
      tierStructureStatus: "complete" | "incomplete";
    }>;
    diagnostic?: string;
  };
  holdingsApi: BitgetCapabilityHoldingProbe;
  fixedHoldingsApi: BitgetCapabilityHoldingProbe;
};

type BitgetCapabilityHoldingProbe = {
  status: "complete" | "incomplete" | "error";
  complete: boolean;
  pageCount: number;
  rowCount: number;
  rows: Array<{
    productId: string | null;
    periodType: string | null;
    period: string | null;
    productLevel: string | null;
    hasPositiveHolding: boolean;
    tiers: BitgetNormalizedTier[];
  }>;
  diagnostic?: string;
};

/**
 * One-off, read-only capability check. It does not write the catalog, holdings,
 * cache, or history; the caller decides whether this asset belongs in routine sync.
 */
export async function probeBitgetAsset(
  credentials: BitgetCredentials,
  asset: SupportedAsset,
): Promise<BitgetCapabilityProbe> {
  const [productResult, flexibleAssetsResult, fixedAssetsResult] = await Promise.allSettled([
    fetchBitgetCapabilityProducts(credentials, asset),
    fetchBitgetAssetPages(credentials, "flexible"),
    fetchBitgetAssetPages(credentials, "fixed"),
  ]);

  return buildBitgetCapabilityProbe(asset, productResult, flexibleAssetsResult, fixedAssetsResult);
}

/** Query each coin's products while fetching shared flexible and fixed holdings once. */
export async function probeBitgetAssets(
  credentials: BitgetCredentials,
  assets: readonly SupportedAsset[],
): Promise<BitgetCapabilityProbe[]> {
  const [productResults, flexibleAssetsResult, fixedAssetsResult] = await Promise.all([
    Promise.allSettled(assets.map((asset) => fetchBitgetCapabilityProducts(credentials, asset))),
    Promise.allSettled([fetchBitgetAssetPages(credentials, "flexible")]).then(([result]) => result),
    Promise.allSettled([fetchBitgetAssetPages(credentials, "fixed")]).then(([result]) => result),
  ]);
  return assets.map((asset, index) => buildBitgetCapabilityProbe(
    asset,
    productResults[index],
    flexibleAssetsResult,
    fixedAssetsResult,
  ));
}

/**
 * Read-only product/API-shape evidence for APR and capacity rules.
 * This deliberately does not call the savings-assets/holdings endpoints.
 */
export async function probeBitgetProductEvidence(credentials: BitgetCredentials) {
  const assets: SupportedAsset[] = ["USDT", "USDC", "BTC", "USDGO"];
  const products: Array<{
    asset: SupportedAsset;
    status: "returned" | "empty" | "invalid_shape" | "error";
    rowCount: number;
    rows: BitgetProductEvidenceRow[];
    diagnostic?: string;
  }> = [];
  const representatives = new Map<string, BitgetProductEvidenceRow>();
  let requestsStarted = 0;

  for (const asset of assets) {
    requestsStarted += 1;
    try {
      const response = await signedGet<BitgetProductRow[]>(
        "/api/v2/earn/savings/product",
        new URLSearchParams({ coin: asset, filter: "available_and_held" }),
        credentials,
      );
      if (!Array.isArray(response.data)) {
        products.push({ asset, status: "invalid_shape", rowCount: 0, rows: [] });
        continue;
      }

      const scopedRows = response.data.filter((row) => row.coin?.toUpperCase() === asset);
      const rows = scopedRows.map(sanitizeBitgetProductEvidenceRow);
      products.push({ asset, status: rows.length ? "returned" : "empty", rowCount: rows.length, rows });

      for (const row of rows) {
        if (!row.productId || (row.periodType !== "flexible" && row.periodType !== "fixed")) continue;
        const shape = row.apyType || "unknown";
        const key = `${row.periodType}:${shape}`;
        if (!representatives.has(key) && representatives.size < 4) representatives.set(key, row);
      }
    } catch (error) {
      products.push({ asset, status: "error", rowCount: 0, rows: [], diagnostic: bitgetEvidenceErrorKind(error) });
    }
  }

  const subscriptionDetails: Array<{
    asset: SupportedAsset;
    periodType: "flexible" | "fixed";
    productId: string;
    apyType: string | null;
    status: "returned" | "invalid_shape" | "error";
    data?: BitgetSubscriptionEvidence;
    diagnostic?: string;
  }> = [];
  for (const row of representatives.values()) {
    if (requestsStarted >= 8) break;
    requestsStarted += 1;
    const periodType = row.periodType as "flexible" | "fixed";
    try {
      const response = await signedGet<BitgetSubscriptionEvidence>(
        "/api/v2/earn/savings/subscribe-info",
        new URLSearchParams({ productId: row.productId!, periodType }),
        credentials,
      );
      if (!response.data || typeof response.data !== "object" || Array.isArray(response.data)) {
        subscriptionDetails.push({
          asset: row.asset as SupportedAsset,
          periodType,
          productId: row.productId!,
          apyType: row.apyType,
          status: "invalid_shape",
        });
        continue;
      }
      subscriptionDetails.push({
        asset: row.asset as SupportedAsset,
        periodType,
        productId: row.productId!,
        apyType: row.apyType,
        status: "returned",
        data: sanitizeBitgetSubscriptionEvidence(response.data),
      });
    } catch (error) {
      subscriptionDetails.push({
        asset: row.asset as SupportedAsset,
        periodType,
        productId: row.productId!,
        apyType: row.apyType,
        status: "error",
        diagnostic: bitgetEvidenceErrorKind(error),
      });
    }
  }

  return {
    scope: "Bitget Savings product APR and subscription capacity fields",
    dataChangesCommitted: false,
    includesHoldingAmounts: false,
    requestLimit: 8,
    requestsStarted,
    products,
    subscriptionDetails,
  };
}

/**
 * Narrow, read-only follow-up for one product. It verifies that the product ID
 * is currently listed for the requested coin before asking for its subscription
 * detail, and never calls a holdings endpoint.
 */
export async function probeBitgetProductCapacity(
  credentials: BitgetCredentials,
  asset: SupportedAsset,
  productId: string,
) {
  const productResponse = await signedGet<BitgetProductRow[]>(
    "/api/v2/earn/savings/product",
    new URLSearchParams({ coin: asset, filter: "available_and_held" }),
    credentials,
  );
  if (!Array.isArray(productResponse.data)) {
    return {
      scope: "Single Bitget product remaining amount evidence",
      asset,
      productId,
      dataChangesCommitted: false,
      includesHoldingAmounts: false,
      includesRemainingAmountField: false,
      requestLimit: 2,
      requestsStarted: 1,
      status: "invalid_product_list" as const,
    };
  }

  const row = productResponse.data.find((candidate) => candidate.coin?.toUpperCase() === asset
    && candidate.productId?.trim() === productId
    && candidate.periodType === "flexible");
  if (!row) {
    return {
      scope: "Single Bitget product remaining amount evidence",
      asset,
      productId,
      dataChangesCommitted: false,
      includesHoldingAmounts: false,
      includesRemainingAmountField: false,
      requestLimit: 2,
      requestsStarted: 1,
      status: "product_not_found" as const,
    };
  }

  const detailResponse = await signedGet<BitgetSubscriptionEvidence>(
    "/api/v2/earn/savings/subscribe-info",
    new URLSearchParams({ productId, periodType: "flexible" }),
    credentials,
  );
  if (!detailResponse.data || typeof detailResponse.data !== "object" || Array.isArray(detailResponse.data)) {
    return {
      scope: "Single Bitget product remaining amount evidence",
      asset,
      productId,
      dataChangesCommitted: false,
      includesHoldingAmounts: false,
      includesRemainingAmountField: false,
      requestLimit: 2,
      requestsStarted: 2,
      status: "invalid_subscription_detail" as const,
      product: sanitizeBitgetProductEvidenceRow(row),
    };
  }

  return {
    scope: "Single Bitget product remaining amount evidence",
    asset,
    productId,
    dataChangesCommitted: false,
    includesHoldingAmounts: false,
    includesRemainingAmountField: detailResponse.data.remainingAmount !== undefined,
    remainingAmountScope: "official_description_is_ambiguous" as const,
    requestLimit: 2,
    requestsStarted: 2,
    status: "returned" as const,
    product: sanitizeBitgetProductEvidenceRow(row),
    subscriptionDetail: sanitizeBitgetSubscriptionEvidence(detailResponse.data),
  };
}

/** Compare a single USDC product in the upstream list with the product-only
 * selection used by sync. No holdings or business data are read or written. */
export async function probeBitgetUsdcProductTrace(credentials: BitgetCredentials, productId: string) {
  const base = {
    scope: "Bitget USDC product list trace",
    asset: "USDC" as const,
    productId,
    includesHoldingAmounts: false,
    dataChangesCommitted: false,
    requestsStarted: 1,
  };
  let response: BitgetResponse<BitgetProductRow[]>;
  try {
    response = await signedGet<BitgetProductRow[]>(
      "/api/v2/earn/savings/product",
      new URLSearchParams({ coin: "USDC", filter: "available_and_held" }),
      credentials,
      { retry: false },
    );
  } catch (error) {
    return { ...base, ...bitgetProductProbeFailure(error) };
  }
  if (!Array.isArray(response.data)) return { ...base, status: "invalid_product_list" as const };

  // Compare before applying coin/type/status filters or normalizing the ID.
  const matches = response.data.filter((row) => row && typeof row === "object"
    && String(row.productId ?? "").trim() === productId);
  if (!matches.length) return { ...base, status: "product_not_in_response" as const };

  const productRows = matches.filter((row) => typeof row.productId === "string");
  try {
    // VIP selection depends on holdings; deliberately provide none and label
    // the result accordingly rather than fetching private position data.
    const selected = mergeBitgetRows("USDC", productRows, []).find((row) => row.externalProductId === productId);
    return {
      ...base,
      status: "product_in_response" as const,
      matchingRows: matches.length,
      idIsString: productRows.length === matches.length,
      matchingUsdc: matches.some((row) => row.coin === "USDC"),
      matchingFlexible: matches.some((row) => row.periodType === "flexible"),
      matchingOffline: matches.some((row) => row.status === "off_line"),
      matchingVip: matches.some((row) => isBitgetVipLevel(typeof row.productLevel === "string" ? row.productLevel : undefined)),
      selectedWithoutHoldings: Boolean(selected?.hasProductRow),
      ...(selected ? { aprStatus: selected.aprStatus, capacityStatus: selected.capacityStatus, tierStructureStatus: selected.tierStructureStatus } : {}),
    };
  } catch {
    return { ...base, status: "product_in_response" as const, matchingRows: matches.length, processingStatus: "error" as const };
  }
}

function bitgetProductProbeFailure(error: unknown) {
  const match = error instanceof Error ? error.message.match(/^Bitget read-only API failed \((\d{3})\/(\d{1,10}|html|non_bitget_json)\)$/) : null;
  return {
    status: "request_failed" as const,
    errorKind: error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name) ? "timeout"
      : match ? "upstream_response" : error instanceof TypeError ? "network_or_type_error" : "unknown",
    ...(match ? { httpStatus: Number(match[1]), apiCode: match[2] } : {}),
  };
}

/** Read only the UTA Cash+ subscription metadata, using one signed request. */
export async function probeBitgetCashPlusProduct(credentials: BitgetCredentials) {
  const base = { dataChangesCommitted: false, includesHoldingAmounts: false };
  let data: { cashPlusApr?: unknown; subscribeCoinList?: Array<{ coin?: unknown } | null> } | undefined;
  try {
    const response = await signedGet<typeof data>(
      "/api/v3/earn/cashplus/subscribe-info", new URLSearchParams(), credentials,
      { retry: false },
    );
    data = response.data;
  } catch (error) {
    return { ...base, ...bitgetProductProbeFailure(error) };
  }

  const percent = (parseExchangeNumber(data?.cashPlusApr) ?? NaN) * 100;
  const aprPercent = Number.isFinite(percent) && percent >= 0 ? percent : null;
  const coins = new Set<string>();
  const list = data?.subscribeCoinList;
  let complete = Array.isArray(list) && (list.length === 0 || aprPercent !== null);
  if (Array.isArray(list)) {
    for (const row of list) {
      if (typeof row?.coin === "string" && /^[A-Z0-9]{1,15}$/.test(row.coin)) coins.add(row.coin);
      else complete = false;
    }
  }

  return {
    ...base,
    status: complete ? (coins.size > 0 ? "returned" : "empty") : "partial",
    aprPercent,
    coins: [...coins],
  };
}

type BitgetProductEvidenceRow = {
  asset: string;
  productId: string | null;
  periodType: string | null;
  period: string | null;
  apyType: string | null;
  apyList: Array<{ rateLevel: string | null; minStepVal: string | number | null; maxStepVal: string | number | null; currentApy: string | number | null }>;
  status: string | null;
  productLevel: string | null;
};

type BitgetSubscriptionEvidence = {
  singleMinAmount?: string;
  singleMaxAmount?: string;
  remainingAmount?: string;
  apyList?: BitgetApyRow[];
};

function sanitizeBitgetProductEvidenceRow(row: BitgetProductRow): BitgetProductEvidenceRow {
  return {
    asset: row.coin?.toUpperCase() ?? "",
    productId: row.productId?.trim() || null,
    periodType: row.periodType ?? null,
    period: row.period ?? null,
    apyType: row.apyType ?? null,
    apyList: Array.isArray(row.apyList) ? row.apyList.map((tier) => ({
      rateLevel: tier.rateLevel ?? null,
      minStepVal: tier.minStepVal ?? null,
      maxStepVal: tier.maxStepVal ?? null,
      currentApy: tier.currentApy ?? null,
    })) : [],
    status: row.status ?? null,
    productLevel: row.productLevel ?? null,
  };
}

function sanitizeBitgetSubscriptionEvidence(data: BitgetSubscriptionEvidence): BitgetSubscriptionEvidence {
  return {
    singleMinAmount: data.singleMinAmount,
    singleMaxAmount: data.singleMaxAmount,
    remainingAmount: data.remainingAmount,
    apyList: Array.isArray(data.apyList) ? data.apyList.map((tier) => ({
      rateLevel: tier.rateLevel,
      minStepVal: tier.minStepVal,
      maxStepVal: tier.maxStepVal,
      currentApy: tier.currentApy,
    })) : [],
  };
}

function bitgetEvidenceErrorKind(error: unknown) {
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) return "timeout";
  const match = error instanceof Error ? error.message.match(/\((\d{3}\/[^)]+)\)/) : null;
  return match?.[1] ?? "request_failed";
}

function fetchBitgetCapabilityProducts(credentials: BitgetCredentials, asset: SupportedAsset) {
  return signedGet<BitgetProductRow[]>(
    "/api/v2/earn/savings/product",
    new URLSearchParams({ coin: asset, filter: "available_and_held" }),
    credentials,
  );
}

function buildBitgetCapabilityProbe(
  asset: SupportedAsset,
  productResult: PromiseSettledResult<BitgetResponse<BitgetProductRow[]>>,
  flexibleAssetsResult: PromiseSettledResult<BitgetAssetCollection>,
  fixedAssetsResult: PromiseSettledResult<BitgetAssetCollection>,
): BitgetCapabilityProbe {
  const productApi: BitgetCapabilityProbe["productApi"] = productResult.status === "rejected"
    ? { status: "error", rowCount: 0, eligibleFlexibleCount: 0, rows: [], diagnostic: endpointDiagnostic(productResult.reason) }
    : (() => {
      const dataIsList = Array.isArray(productResult.value.data);
      const rows: BitgetProductRow[] = dataIsList ? productResult.value.data as BitgetProductRow[] : [];
      const scopedRows = rows.filter((row) => row.coin === asset);
      const wrongCoinRows = rows.some((row) => row.coin !== asset);
      const fixedIdentityCounts = new Map<string, number>();
      for (const row of scopedRows) {
        if (row.periodType !== "fixed") continue;
        const identity = bitgetFixedIdentityId(row.productId, row.period);
        if (identity) fixedIdentityCounts.set(identity, (fixedIdentityCounts.get(identity) ?? 0) + 1);
      }
      const duplicateFixedIdentity = [...fixedIdentityCounts.values()].some((count) => count > 1);
      const malformedRows = scopedRows.some((row) => (
        !normalizeExternalProductId(row.productId)
        || !["flexible", "fixed"].includes(row.periodType ?? "")
        || (row.periodType === "fixed" && parseBitgetTermDays(row.period) === undefined)
      )) || duplicateFixedIdentity;
      const normalizedRows = scopedRows.map((row) => {
        const eligibleForMonitoring = row.periodType === "flexible"
          ? row.status !== "off_line" && !isBitgetVipLevel(row.productLevel)
          : undefined;
        const schedule = normalizeTierSchedule(row.apyList, row.apyType);
        const tiers = schedule.tiers;
        return {
          productId: row.periodType === "fixed"
            ? bitgetFixedIdentityId(row.productId, row.period) ?? null
            : normalizeExternalProductId(row.productId) ?? null,
          periodType: row.periodType ?? null,
          period: row.period ?? null,
          status: row.status ?? null,
          productLevel: row.productLevel ?? null,
          apyType: row.apyType ?? null,
          rateShape: tiers.length === 0 ? "no_rate" as const
            : row.apyType === "single" ? "single_rate" as const
              : row.apyType === "ladder" || tiers.length > 1 ? "tiered_rate" as const : "single_rate" as const,
          ...(eligibleForMonitoring !== undefined ? { eligibleForMonitoring } : {}),
          tiers,
          aprStatus: schedule.aprStatus,
          capacityStatus: schedule.capacityStatus,
          tierStructureStatus: schedule.tierStructureStatus,
        };
      });
      const eligibleFlexibleCount = normalizedRows.filter((row) => row.eligibleForMonitoring === true && row.tiers.length > 0).length;
      return {
        status: !dataIsList || wrongCoinRows || malformedRows ? "partial" : scopedRows.length > 0 ? "returned" : "empty",
        rowCount: scopedRows.length,
        eligibleFlexibleCount,
        rows: normalizedRows,
        ...(!dataIsList ? { diagnostic: "missing_product_list" } : wrongCoinRows ? { diagnostic: "product_scope_mismatch" } : duplicateFixedIdentity ? { diagnostic: "duplicate_fixed_product_identity" } : malformedRows ? { diagnostic: "missing_required_fields" } : {}),
      };
    })();

  const buildHoldings = (
    result: PromiseSettledResult<BitgetAssetCollection>,
    periodType: "flexible" | "fixed",
  ): BitgetCapabilityHoldingProbe => result.status === "rejected"
    ? { status: "error", complete: false, pageCount: 0, rowCount: 0, rows: [], diagnostic: endpointDiagnostic(result.reason) }
    : (() => {
      const collection = result.value;
      const rows = collection.rows
        .filter((row) => row.productCoin === asset && row.periodType === periodType)
        .map((row) => ({
          productId: periodType === "fixed"
            ? bitgetFixedIdentityId(row.productId, row.period) ?? null
            : normalizeExternalProductId(row.productId) ?? null,
          periodType: row.periodType ?? null,
          period: row.period ?? null,
          productLevel: row.productLevel ?? null,
          hasPositiveHolding: finiteNumber(row.holdAmount) > 0,
          tiers: normalizeAssetTiers(row.apy),
        }));
      const identityComplete = collection.rows.every((row) => row.productCoin && row.periodType
        && normalizeExternalProductId(row.productId)
        && holdingAmount(row.holdAmount) !== undefined
        && row.periodType === periodType
        && (periodType !== "fixed" || parseBitgetTermDays(row.period) !== undefined));
      const complete = collection.complete && identityComplete;
      return {
        status: complete ? "complete" : "incomplete",
        complete,
        pageCount: collection.pageCount,
        rowCount: rows.length,
        rows,
        ...(!collection.complete ? { diagnostic: "pagination_incomplete" } : !identityComplete ? { diagnostic: "missing_product_identity" } : {}),
      };
    })();

  return {
    asset,
    productApi,
    holdingsApi: buildHoldings(flexibleAssetsResult, "flexible"),
    fixedHoldingsApi: buildHoldings(fixedAssetsResult, "fixed"),
  };
}

export async function fetchBitgetSavingsSnapshot(
  credentials: BitgetCredentials,
  assets: readonly SupportedAsset[] = apiAssetsFor("bitget-global", "flexible", "productApi") as SupportedAsset[],
): Promise<BitgetSavingsSnapshot> {
  // Bitget documents `coin` as required for the product-list endpoint. Fetch
  // each monitored coin separately so an empty or unavailable coin cannot
  // prevent the other products from updating.
  const [productResults, assetsResult] = await Promise.all([
    Promise.allSettled(assets.map((asset) => fetchBitgetCapabilityProducts(credentials, asset))),
    Promise.allSettled([fetchBitgetAssetPages(credentials, "flexible")]).then(([result]) => result),
  ]);
  const failedProduct = productResults.find((result) => result.status === "rejected");
  if (productResults.every((result) => result.status === "rejected") && assetsResult.status === "rejected") {
    const publicApiReachable = await canReachBitgetPublicApi(credentials.baseUrl);
    throw new Error(`Bitget read-only API failed (${endpointDiagnostic(failedProduct?.reason)};public_${publicApiReachable ? "ok" : "blocked"})`);
  }

  const fetchedAt = new Date().toISOString();
  const rates: BitgetSavingsSnapshot["rates"] = [];
  const malformedProductResponse = productResults.some((result) => result.status === "fulfilled" && !Array.isArray(result.value.data));
  const productEntries = productResults.flatMap((result, index) => result.status === "fulfilled" && Array.isArray(result.value.data)
    ? result.value.data.map((row) => ({ requestedAsset: assets[index], row }))
    : []);
  const productRows = productEntries.map((entry) => entry.row);
  const assetCollection = assetsResult.status === "fulfilled" ? assetsResult.value : null;
  const assetRows = assetCollection?.rows ?? [];
  const malformedProductRows = productRows.filter((row) => assets.includes(row.coin as SupportedAsset)
    && (!normalizeExternalProductId(row.productId)
      || !["flexible", "fixed"].includes(row.periodType ?? "")
      || (row.periodType === "fixed" && parseBitgetTermDays(row.period) === undefined)));
  const productRowsMissingScope = productEntries.some(({ requestedAsset, row }) => !row.coin || !row.periodType || row.coin !== requestedAsset);
  const malformedHoldingRows = assetRows.filter((row) => !row.productCoin || !row.periodType
    || assets.includes(row.productCoin as SupportedAsset)
      && (row.periodType !== "flexible"
        || !normalizeExternalProductId(row.productId)
        || holdingAmount(row.holdAmount) === undefined));
  const holdingsListComplete = assetCollection?.complete === true && malformedHoldingRows.length === 0;

  // Temporary, sanitized trace for comparing Bitget's product-list IDs with
  // the IDs returned by the assets/holdings endpoint. Keep only controlled
  // product fields; never include credentials or the raw upstream payload.
  syncDiagnostic("bitget_product_rows", {
    fetchedAt,
    rows: productRows
      .filter((row) => assets.includes(row.coin as SupportedAsset))
      .map((row) => ({
        productId: row.periodType === "fixed"
            ? bitgetFixedIdentityId(row.productId, row.period) ?? null
            : normalizeExternalProductId(row.productId) ?? null,
        coin: row.coin ?? null,
        periodType: row.periodType ?? null,
        status: row.status ?? null,
        productLevel: row.productLevel ?? null,
        apy: normalizeTiers(row.apyList, row.apyType),
        aprStatus: normalizeTierSchedule(row.apyList, row.apyType).aprStatus,
        capacityStatus: normalizeTierSchedule(row.apyList, row.apyType).capacityStatus,
      })),
  });

  // Temporary, sanitized trace for reconciling Bitget's upstream product ID
  // with the product that receives the holding in our catalog. Never include
  // credentials, signatures, request headers, or the full upstream payload.
  syncDiagnostic("bitget_assets_rows", {
    fetchedAt,
    requestedLimit: bitgetAssetPageSize,
    pageCount: assetCollection?.pageCount ?? 0,
    rowCount: assetRows.length,
    complete: assetCollection?.complete ?? false,
    pages: assetCollection?.pages ?? [],
    rows: assetRows
      .filter((row) => assets.includes(row.productCoin as SupportedAsset))
      .map((row) => ({
        productId: normalizeExternalProductId(row.productId) ?? null,
        productCoin: row.productCoin ?? null,
        periodType: row.periodType ?? null,
        productLevel: row.productLevel ?? null,
        holdAmount: finiteNumber(row.holdAmount),
        apy: normalizeAssetTiers(row.apy),
      })),
  });

  for (const asset of assets) {
    // The product endpoint can contain several offers for one coin (for
    // example 0–300 and 0–100000). The old code selected only the highest APR
    // row and then assigned every position for that coin to it. Merge the two
    // endpoints by upstream productId, preserving held-only rows when an offer
    // has disappeared from the current product list.
    const selectedRows = mergeBitgetRows(asset, productRows, assetRows);
    selectedRows.forEach((item, index) => {
      const externalProductId = item.externalProductId;
      if (!externalProductId) return;
      const identity = buildPlatformProductIdentity({
        accountId: "bitget-global",
        asset,
        productType: "flexible",
        externalProductId,
      });
      rates.push({
        productId: identity.identityKey,
        ...identity,
        // This snapshot is built only from rows scoped to Bitget flexible
        // savings (including its matching flexible-position rows).
        productType: "flexible",
        name: bitgetProductName(item.row, index),
        apr: item.hasProductRow ? item.tiers[0]?.apr ?? 0 : 0,
        tiers: item.hasProductRow ? item.tiers : [],
        rateShape: item.hasProductRow ? item.rateShape : "no_rate",
        aprStatus: item.hasProductRow ? item.aprStatus : "unavailable",
        capacityStatus: item.hasProductRow ? item.capacityStatus : "unavailable",
        tierStructureStatus: item.hasProductRow ? item.tierStructureStatus : "incomplete",
        fetchedAt,
        sourceLabel: item.hasProductRow
          ? item.tiers.length ? "Bitget 官方账户产品 API" : "Bitget 产品 APR 未获取"
          : "Bitget 官方账户持仓 API；产品资料待填写",
        ...(!item.hasProductRow ? { productDataMode: "manual" as const } : {}),
        catalog: {
          accountId: "bitget-global",
          exchange: "bitget" as const,
          region: "global" as const,
          asset,
          holdingDataMode: "api" as const,
          apiAccess: "authenticated" as const,
        },
        ...(isBitgetVipLevel(item.row.productLevel) ? {
          eligibilityRequired: true,
          eligibilityLabel: "Bitget VIP 专属产品，账号资格需确认",
          eligibilityStatus: "unknown" as const,
        } : {}),
        rateCoverage: item.hasProductRow ? item.rateCoverage : "unavailable",
      });
    });
  }

  const holdings: Record<string, number> = {};
  const missingHoldingAssets: string[] = [];
  if (assetsResult.status === "fulfilled") {
    for (const asset of assets) {
      const matchingRows = assetRows
        .filter((row) => row.productCoin === asset && row.periodType === "flexible"
          && normalizeExternalProductId(row.productId)
          && holdingAmount(row.holdAmount) !== undefined);
      const assetRates = rates.filter((rate) => rate.catalog?.asset === asset);
      if (matchingRows.length > 0) {
        matchingRows.forEach((row) => {
          const externalProductId = normalizeExternalProductId(row.productId);
          if (!externalProductId) return;
          const identity = buildPlatformProductIdentity({
            accountId: "bitget-global",
            asset,
            productType: "flexible",
            externalProductId,
          });
          holdings[identity.identityKey] = (holdings[identity.identityKey] ?? 0) + holdingAmount(row.holdAmount)!;
        });
      }
      // Bitget's assets endpoint is a paged list of current holdings, not a
      // copy of the product list. Once every page has been read, an offer
      // absent from this list is an authoritative zero. Before pagination is
      // complete, keep it unknown so a truncated response cannot erase a
      // previously known holding.
      if (holdingsListComplete) {
        for (const rate of assetRates) {
          if (!matchingRows.some((row) => normalizeExternalProductId(row.productId) === rate.externalProductId)) {
            holdings[rate.identityKey ?? rate.productId] = 0;
          }
        }
      } else {
        for (const rate of assetRates) {
          if (!matchingRows.some((row) => normalizeExternalProductId(row.productId) === rate.externalProductId)) {
            missingHoldingAssets.push(`${asset}:${rate.externalProductId ?? "unknown"}`);
          }
        }
      }
    }
  }

  const failedRequiredProduct = productResults.find((result) => result.status === "rejected");
  const productStatus: BitgetApiReadStatus = productResults.length > 0 && productResults.every((result) => result.status === "rejected")
    ? "error"
    : productResults.some((result) => result.status === "rejected") || malformedProductResponse || productRowsMissingScope || malformedProductRows.length > 0
      ? "partial"
      : "complete";
  const holdingStatus: BitgetApiReadStatus = assetsResult.status === "rejected"
    ? "error"
    : holdingsListComplete && missingHoldingAssets.length === 0 ? "complete" : "partial";

  return {
    rates,
    holdings,
    sync: {
      products: productStatus === "complete",
      holdings: holdingStatus === "complete",
      productStatus,
      holdingStatus,
      productDiagnostic: failedRequiredProduct ? endpointDiagnostic(failedRequiredProduct.reason) : malformedProductResponse ? "missing_product_list" : productRowsMissingScope ? "missing_product_scope" : malformedProductRows.length ? "missing_required_fields" : undefined,
      holdingsDiagnostic: assetsResult.status === "rejected"
        ? endpointDiagnostic(assetsResult.reason)
        : !assetCollection?.complete ? "pagination_incomplete" : malformedHoldingRows.length ? "missing_product_identity" : missingHoldingAssets.length > 0 ? `missing_${missingHoldingAssets.join("_")}` : undefined,
    },
  };
}

/** Daily fixed-term snapshot, using the same authenticated Savings endpoints as the read-only scan. */
export async function fetchBitgetFixedSnapshot(
  credentials: BitgetCredentials,
  assets: readonly SupportedAsset[] = apiAssetsFor("bitget-global", "fixed", "productApi") as SupportedAsset[],
): Promise<BitgetSavingsSnapshot> {
  const [productResults, holdingsResult] = await Promise.all([
    Promise.allSettled(assets.map((asset) => fetchBitgetCapabilityProducts(credentials, asset))),
    Promise.allSettled([fetchBitgetAssetPages(credentials, "fixed")]),
  ]);
  const holdingsPageResult = holdingsResult[0];
  const productError = productResults.find((result) => result.status === "rejected");
  if (productResults.every((result) => result.status === "rejected") && holdingsPageResult.status === "rejected") {
    throw new Error(`Bitget fixed Savings API failed (${endpointDiagnostic(productError?.reason)})`);
  }

  const fetchedAt = new Date().toISOString();
  const malformedProductResponse = productResults.some((result) => result.status === "fulfilled" && !Array.isArray(result.value.data));
  const productEntries = productResults.flatMap((result, index) => result.status === "fulfilled" && Array.isArray(result.value.data)
    ? result.value.data.map((row) => ({ requestedAsset: assets[index], row }))
    : []);
  const productRows = productEntries.map((entry) => entry.row);
  const holdingsPage = holdingsPageResult.status === "fulfilled" ? holdingsPageResult.value : null;
  const holdingRows = holdingsPage?.rows ?? [];
  const rates: LiveRate[] = [];
  const holdings: Record<string, number> = {};
  const malformedProducts = new Set<string>();
  const malformedHoldings = new Set<string>();
  const duplicateOfferIds = new Set<string>();
  const seenOfferIds = new Set<string>();

  for (const { requestedAsset, row } of productEntries) {
    if (!row.coin || !row.periodType || row.coin !== requestedAsset) malformedProducts.add(requestedAsset);
    if (row.coin !== requestedAsset || row.periodType !== "fixed") continue;
    const identity = bitgetFixedIdentityId(row.productId, row.period);
    if (!identity) malformedProducts.add(requestedAsset);
    if (identity && seenOfferIds.has(`${requestedAsset}:${identity}`)) duplicateOfferIds.add(`${requestedAsset}:${identity}`);
    if (identity) seenOfferIds.add(`${requestedAsset}:${identity}`);
  }
  for (const row of holdingRows) {
    if (!row.productCoin) {
      assets.forEach((asset) => malformedHoldings.add(asset));
      continue;
    }
    if (!assets.includes(row.productCoin as SupportedAsset)) continue;
    const asset = row.productCoin as SupportedAsset;
    if (row.periodType !== "fixed"
      || !bitgetFixedIdentityId(row.productId, row.period)
      || holdingAmount(row.holdAmount) === undefined) malformedHoldings.add(asset);
  }
  for (const key of duplicateOfferIds) malformedProducts.add(key.slice(0, key.indexOf(":")));
  const holdingsListComplete = holdingsPage?.complete === true && malformedHoldings.size === 0;

  for (const asset of assets) {
    const offerRows = productRows.filter((row) => row.coin === asset && row.periodType === "fixed");
    const assetHoldingRows = holdingRows.filter((row) => row.productCoin === asset && row.periodType === "fixed");

    const byId = new Map<string, { row: BitgetProductRow & Partial<BitgetAssetRow>; hasProduct: boolean } & ReturnType<typeof normalizeTierSchedule>>();
    for (const row of offerRows) {
      const id = bitgetFixedIdentityId(row.productId, row.period);
      if (!id || row.status === "off_line") continue;
      if (duplicateOfferIds.has(`${asset}:${id}`)) continue;
      const matchingHolding = assetHoldingRows.find((holding) => bitgetFixedIdentityId(holding.productId, holding.period) === id);
      const schedule = normalizeTierSchedule(row.apyList, row.apyType);
      if (isBitgetVipLevel(row.productLevel) && finiteNumber(matchingHolding?.holdAmount) <= 0) continue;
      byId.set(id, { row: { ...row, ...matchingHolding }, ...schedule, hasProduct: true });
    }
    for (const row of assetHoldingRows) {
      const id = bitgetFixedIdentityId(row.productId, row.period);
      if (!id) continue;
      if (duplicateOfferIds.has(`${asset}:${id}`)) continue;
      const parsedAmount = holdingAmount(row.holdAmount);
      if (parsedAmount === undefined) continue;
      const amount = parsedAmount;
      if (isBitgetVipLevel(row.productLevel) && amount <= 0) continue;
      const current = byId.get(id);
      if (!current && amount <= 0) continue;
      byId.set(id, {
        ...(current ?? normalizeTierSchedule(undefined)),
        row: { ...current?.row, ...row },
        hasProduct: current?.hasProduct ?? false,
      });
      const identity = buildPlatformProductIdentity({ accountId: "bitget-global", asset, productType: "fixed", externalProductId: id });
      holdings[identity.identityKey] = (holdings[identity.identityKey] ?? 0) + amount;
    }

    for (const [externalProductId, item] of byId) {
      const identity = buildPlatformProductIdentity({ accountId: "bitget-global", asset, productType: "fixed", externalProductId });
      const termDays = parseBitgetTermDays(item.row.period);
      const rowRate = {
        productId: identity.identityKey,
        ...identity,
        name: bitgetProductName(item.row, 0, "fixed"),
        apr: item.hasProduct ? item.tiers[0]?.apr ?? 0 : 0,
        tiers: item.hasProduct ? item.tiers : [],
        rateShape: item.hasProduct ? item.rateShape : "no_rate",
        aprStatus: item.hasProduct ? item.aprStatus : "unavailable",
        capacityStatus: item.hasProduct ? item.capacityStatus : "unavailable",
        tierStructureStatus: item.hasProduct ? item.tierStructureStatus : "incomplete",
        fetchedAt,
        sourceLabel: item.hasProduct
          ? item.tiers.length ? "Bitget 官方 Savings 定期产品 API" : "Bitget 定期产品 APR 未获取"
          : "Bitget 官方 Savings 定期持仓 API；产品资料待填写",
        ...(!item.hasProduct ? { productDataMode: "manual" as const } : {}),
        productType: "fixed" as const,
        ...(termDays !== undefined ? { termDays } : {}),
        catalog: {
          accountId: "bitget-global",
          exchange: "bitget" as const,
          region: "global" as const,
          asset,
          holdingDataMode: "api" as const,
          apiAccess: "authenticated" as const,
        },
        ...(isBitgetVipLevel(item.row.productLevel) ? {
          eligibilityRequired: true,
          eligibilityLabel: "Bitget VIP 专属产品，账号资格需确认",
          eligibilityStatus: "unknown" as const,
        } : {}),
        rateCoverage: item.hasProduct ? item.rateCoverage : "unavailable" as const,
      };
      rates.push(rowRate);
      if (holdingsListComplete && !Object.hasOwn(holdings, identity.identityKey)) holdings[identity.identityKey] = 0;
    }
  }

  syncDiagnostic("bitget_fixed_rows", {
    productApiStatus: productResults.every((result) => result.status === "fulfilled") && !malformedProductResponse && malformedProducts.size === 0 ? "success" : "partial",
    productRowCount: productRows.filter((row) => row.periodType === "fixed").length,
    productRows: productRows.filter((row) => assets.includes(row.coin as SupportedAsset) && row.periodType === "fixed").map((row) => ({
      productId: bitgetFixedIdentityId(row.productId, row.period) ?? null,
      coin: row.coin ?? null,
      duration: row.period ?? null,
      status: row.status ?? null,
      isVip: isBitgetVipLevel(row.productLevel),
      rateShape: normalizeTiers(row.apyList, row.apyType).length === 0 ? "no_rate"
        : row.apyType === "single" ? "single_rate" : "tiered_rate",
    })),
    holdingsApiStatus: holdingsPageResult.status === "rejected" ? "error" : holdingsListComplete ? "success" : "partial",
    positionRowCount: holdingRows.length,
    positionRows: holdingRows.filter((row) => assets.includes(row.productCoin as SupportedAsset) && row.periodType === "fixed").map((row) => ({
      productId: bitgetFixedIdentityId(row.productId, row.period) ?? null,
      coin: row.productCoin ?? null,
      duration: row.period ?? null,
      status: row.productLevel ?? null,
      hasPositiveHolding: finiteNumber(row.holdAmount) > 0,
    })),
  });

  const productStatus: BitgetApiReadStatus = productResults.length > 0 && productResults.every((result) => result.status === "rejected")
    ? "error"
    : productResults.some((result) => result.status === "rejected") || malformedProductResponse || malformedProducts.size > 0
      ? "partial"
      : "complete";
  const holdingStatus: BitgetApiReadStatus = holdingsPageResult.status === "rejected"
    ? "error"
    : holdingsListComplete ? "complete" : "partial";

  return {
    rates,
    holdings,
    sync: {
      products: productStatus === "complete",
      holdings: holdingStatus === "complete",
      productStatus,
      holdingStatus,
      productDiagnostic: productError ? endpointDiagnostic(productError.reason) : malformedProductResponse ? "missing_product_list" : malformedProducts.size ? `missing_required_fields_${[...malformedProducts].join("_")}` : undefined,
      holdingsDiagnostic: holdingsPageResult.status === "rejected" ? endpointDiagnostic(holdingsPageResult.reason) : !holdingsPage?.complete ? "pagination_incomplete" : malformedHoldings.size ? `missing_product_identity_${[...malformedHoldings].join("_")}` : undefined,
    },
  };
}

async function fetchBitgetAssetPages(
  credentials: BitgetCredentials,
  periodType: "flexible" | "fixed" = "flexible",
): Promise<BitgetAssetCollection> {
  const rows: BitgetAssetRow[] = [];
  const pages: BitgetAssetPageDiagnostic[] = [];
  const seenEndIds = new Set<string>();
  let endId: string | undefined;
  let complete = false;

  for (let page = 1; page <= maxBitgetAssetPages; page += 1) {
    const query = new URLSearchParams({ periodType, limit: String(bitgetAssetPageSize) });
    if (endId) query.set("idLessThan", endId);
    const response = await signedGet<BitgetAssetPage>(
      "/api/v2/earn/savings/assets",
      query,
      credentials,
    );
    if (!response.data || !Array.isArray(response.data.resultList)) {
      pages.push({
        page,
        requestedLimit: bitgetAssetPageSize,
        rowCount: 0,
        responseKeys: response.data ? Object.keys(response.data).sort() : [],
        endId: null,
      });
      break;
    }
    const data = response.data;
    const pageRows = data.resultList as BitgetAssetRow[];
    const nextEndId = normalizeExternalProductId(data.endId);
    rows.push(...pageRows);
    pages.push({
      page,
      requestedLimit: bitgetAssetPageSize,
      rowCount: pageRows.length,
      responseKeys: Object.keys(data).sort(),
      endId: nextEndId ?? null,
    });

    // No endId means Bitget has no next page. A short page is also terminal;
    // this protects us from an upstream response that repeats a terminal
    // cursor instead of omitting it.
    if (!nextEndId || pageRows.length < bitgetAssetPageSize) {
      complete = true;
      break;
    }
    if (seenEndIds.has(nextEndId)) break;
    seenEndIds.add(nextEndId);
    endId = nextEndId;
  }

  syncDiagnostic("bitget_assets_pagination", {
    requestedLimit: bitgetAssetPageSize,
    pageCount: pages.length,
    rowCount: rows.length,
    complete,
    pages,
  }, !complete);

  return { rows, complete, pageCount: pages.length, pages };
}

function normalizeTiers(rows: BitgetApyRow[] | undefined, apyType?: string) {
  return normalizeTierSchedule(rows, apyType).tiers;
}

function normalizeTierSchedule(rows: BitgetApyRow[] | undefined, apyType?: string) {
  const unavailable = {
    tiers: [] as BitgetNormalizedTier[],
    aprStatus: "unavailable" as const,
    capacityStatus: "unavailable" as const,
    tierStructureStatus: "incomplete" as const,
    rateCoverage: "unavailable" as const,
    rateShape: "no_rate" as const,
  };
  if (!Array.isArray(rows) || rows.length === 0) return unavailable;
  // The API's declared shape is part of the data contract: a single-rate
  // product must contain exactly one APY row. A mismatch is incomplete data,
  // not a reason to guess which field wins. Ladder products can currently
  // return a single open-ended row, so their row count is not constrained here.
  if (apyType === "single" && rows.length !== 1) return unavailable;
  const parsed = rows.map((row) => {
    const min = strictBitgetNumber(row.minStepVal);
    const max = strictBitgetNumber(row.maxStepVal);
    const apr = strictBitgetNumber(row.currentApy);
    const maxFieldOmitted = row.maxStepVal === undefined || row.maxStepVal === null;
    return { min, max, maxFieldOmitted, apr };
  });
  const ordered = parsed.filter((tier): tier is typeof tier & { min: number } => tier.min !== undefined && tier.min >= 0)
    .sort((left, right) => left.min - right.min);
  const tiers: BitgetNormalizedTier[] = ordered.flatMap((tier, index): BitgetNormalizedTier[] => {
    // A placeholder is never an observed zero: aprStatus below carries the
    // failure while retaining readable boundaries for field-level recovery.
    const apr = tier.apr !== undefined && tier.apr >= 0 ? tier.apr : 0;
    if (tier.max === -1) {
      return index === ordered.length - 1 ? [{ min: tier.min, max: null, apr, maxStatus: "unlimited" as const }] : [{ min: tier.min, max: null, apr }];
    }
    if (tier.max !== undefined) return [{ min: tier.min, max: tier.max > tier.min ? tier.max : null, apr }];
    return tier.maxFieldOmitted && index === ordered.length - 1
      ? [{ min: tier.min, max: null, apr, maxStatus: "unlimited" as const }]
      : [{ min: tier.min, max: null, apr }];
  });
  const aprAvailable = parsed.every((tier) => tier.apr !== undefined && tier.apr >= 0);
  const shapeComplete = tiers.length === rows.length && tiers[0]?.min === 0
    && tiers.every((tier, index) => index === 0 || tier.min > tiers[index - 1]!.min
      && (tiers[index - 1]!.max === null && tiers[index - 1]!.maxStatus !== "unlimited" || tiers[index - 1]!.max === tier.min));
  const capacityAvailable = shapeComplete && tiers.every((tier) => tier.max !== null || tier.maxStatus === "unlimited");
  return {
    tiers,
    aprStatus: aprAvailable ? "available" as const : "unavailable" as const,
    capacityStatus: capacityAvailable ? "available" as const : "unavailable" as const,
    tierStructureStatus: shapeComplete ? "complete" as const : "incomplete" as const,
    rateCoverage: !aprAvailable ? "unavailable" as const : capacityAvailable ? "complete" as const : "partial" as const,
    rateShape: rows.length > 1 || apyType === "ladder" ? "tiered_rate" as const : "single_rate" as const,
  };
}

type BitgetMergedRow = {
  row: BitgetProductRow & Partial<BitgetAssetRow>;
  externalProductId?: string;
  hasProductRow: boolean;
} & ReturnType<typeof normalizeTierSchedule>;

function mergeBitgetRows(asset: SupportedAsset, productRows: BitgetProductRow[], assetRows: BitgetAssetRow[]) {
  const merged = new Map<string, BitgetMergedRow>();
  const productCandidates = productRows
    .filter((row) => row.coin === asset && row.periodType === "flexible" && row.status !== "off_line"
      && Boolean(normalizeExternalProductId(row.productId))
      && (!isBitgetVipLevel(row.productLevel) || assetRows.some((holding) => normalizeExternalProductId(holding.productId) === normalizeExternalProductId(row.productId) && finiteNumber(holding.holdAmount) > 0)))
    .map((row) => ({
      key: normalizeExternalProductId(row.productId)!,
      row,
      schedule: normalizeTierSchedule(row.apyList, row.apyType),
    }));
  for (const candidate of productCandidates) {
    const current = merged.get(candidate.key);
    merged.set(candidate.key, {
      row: { ...current?.row, ...candidate.row },
      ...candidate.schedule,
      tiers: candidate.schedule.tiers.length > 0 ? mergeTiers(current?.tiers ?? [], candidate.schedule.tiers) : [],
      externalProductId: normalizeExternalProductId(candidate.row.productId) ?? current?.externalProductId,
      hasProductRow: true,
    });
  }

  assetRows
    .filter((row) => row.productCoin === asset
      && row.periodType === "flexible"
      && Boolean(normalizeExternalProductId(row.productId))
      && (!isBitgetVipLevel(row.productLevel) || finiteNumber(row.holdAmount) > 0))
    .forEach((row) => {
      const tiers = normalizeAssetTiers(row.apy);
      const key = normalizeExternalProductId(row.productId)!;
      const current = merged.get(key);
      // A held-only row is still a real product. If the product endpoint no
      // longer lists it, retain it rather than manufacturing a second row for
      // the same account position.
      merged.set(key, {
        ...(current ?? normalizeTierSchedule(undefined)),
        row: { ...current?.row, ...row },
        // Once the product endpoint has supplied a row, its APY ladder is
        // authoritative. The assets endpoint is only a fallback for a held
        // product that disappeared from the product list.
        tiers: current?.hasProductRow
          ? current.tiers
          : current?.tiers.length ? mergeTiers(current.tiers, tiers) : tiers,
        externalProductId: normalizeExternalProductId(row.productId) ?? current?.externalProductId,
        hasProductRow: current?.hasProductRow ?? false,
      });
    });

  return [...merged.values()]
    // A positive balance is authoritative evidence that the account owns a
    // real product, even when the product/APR endpoint no longer returns it
    // or the holding response has no usable rate ladder.
    .filter((item) => item.hasProductRow || item.tiers.length > 0 || finiteNumber(item.row.holdAmount) > 0)
    .sort((left, right) => (left.externalProductId ?? "").localeCompare(right.externalProductId ?? ""));
}

function isBitgetVipLevel(value: string | undefined) {
  return value?.trim().toUpperCase() === "VIP";
}

function normalizeExternalProductId(value: string | undefined) {
  const normalized = value?.trim();
  return normalized || undefined;
}

function mergeTiers(
  left: BitgetNormalizedTier[],
  right: BitgetNormalizedTier[],
) {
  // Adjacent ranges can form one ladder. Overlapping ranges cannot: they are
  // alternative offers, and combining them would make allocation count the
  // same holding twice. Keep the richer representation in that case.
  if (left.some((a) => right.some((b) => tierRangesOverlap(a, b)))) {
    return right.length >= left.length ? right : left;
  }
  const merged = new Map(left.map((tier) => [`${tier.min}:${tier.max ?? "inf"}`, tier]));
  for (const tier of right) merged.set(`${tier.min}:${tier.max ?? "inf"}`, tier);
  return [...merged.values()].sort((a, b) => a.min - b.min || (a.max ?? Number.POSITIVE_INFINITY) - (b.max ?? Number.POSITIVE_INFINITY));
}

function tierRangesOverlap(
  left: { min: number; max: number | null },
  right: { min: number; max: number | null },
) {
  const leftMax = left.max ?? Number.POSITIVE_INFINITY;
  const rightMax = right.max ?? Number.POSITIVE_INFINITY;
  return left.min < rightMax && right.min < leftMax;
}

function normalizeAssetTiers(rows: BitgetAssetRow["apy"]) {
  return normalizeTiers(rows?.map((row) => ({
    minStepVal: row.minApy,
    maxStepVal: row.maxApy,
    currentApy: row.currentApy,
  })));
}

function bitgetProductName(row: { productLevel?: string; period?: string }, index: number, productType: "flexible" | "fixed" = "flexible") {
  const level = row.productLevel && row.productLevel !== "normal" ? ` · ${row.productLevel}` : "";
  const period = productType === "fixed" && row.period ? ` · ${row.period}` : "";
  return `Savings ${productType === "fixed" ? "Fixed" : "Flexible"}${period}${level}${index > 0 ? ` · 产品 ${index + 1}` : ""}`;
}

function parseBitgetTermDays(value: string | undefined) {
  const match = value?.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(d|day|days|h|hour|hours)?$/);
  if (!match) return undefined;
  const amount = Number.parseFloat(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  return match[2]?.startsWith("h") ? amount / 24 : amount;
}

function bitgetFixedIdentityId(productId: string | undefined, period: string | undefined) {
  const id = normalizeExternalProductId(productId);
  const days = parseBitgetTermDays(period);
  if (!id || days === undefined) return undefined;
  return `${id}@${Number(days.toPrecision(12))}d`;
}

// A holding must be a readable, non-negative amount; anything else makes the read incomplete.
function holdingAmount(value: string | number | null | undefined) {
  const amount = strictBitgetNumber(value);
  return amount !== undefined && amount >= 0 ? amount : undefined;
}

function strictBitgetNumber(value: string | number | null | undefined) {
  return parseExchangeNumber(value);
}

async function signedGet<Data>(path: string, query: URLSearchParams, credentials: BitgetCredentials, options?: { retry?: boolean }) {
  const queryString = query.toString();
  const requestPath = queryString ? `${path}?${queryString}` : path;
  const requests = signedExchangeRequests(async () => {
    const timestamp = String(Date.now());
    const signature = await hmacBase64(`${timestamp}GET${requestPath}`, credentials.apiSecret);
    return {
      input: `${credentials.baseUrl ?? "https://api.bitget.com"}${requestPath}`,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "Stable-Earn-Monitor/1.0",
        "ACCESS-KEY": credentials.apiKey,
        "ACCESS-SIGN": signature,
        "ACCESS-TIMESTAMP": timestamp,
        "ACCESS-PASSPHRASE": credentials.passphrase,
        locale: "en-US",
      },
    };
  });

  try {
    const first = await requests.next();
    const response = await exchangeFetch(first.input, first.init, { ...options, rebuild: requests.next });
    const rawBody = await readExchangeText(response);
    let body: BitgetResponse<Data> = {};
    try {
      body = JSON.parse(rawBody) as BitgetResponse<Data>;
    } catch {
      // Some upstream access denials return HTML instead of Bitget's JSON
      // envelope. Classify it without exposing the response body.
    }
    logExchangePayload(response, body.code ? body : null, rawBody);
    if (!response.ok || body.code !== "00000") {
      const responseKind = body.code ?? (rawBody.trimStart().startsWith("<") ? "html" : "non_bitget_json");
      throw new Error(`Bitget read-only API failed (${response.status}/${responseKind})`);
    }
    return body;
  } finally {
    requests.clear();
  }
}

function endpointDiagnostic(error: unknown) {
  if (error instanceof Error && error.name === "AbortError") return "timeout";
  const message = error instanceof Error ? error.message : "";
  const responseCode = message.match(/\(([a-z0-9_\/;-]+)\)/i)?.[0];
  return responseCode ? responseCode.slice(1, -1) : "unknown";
}

async function canReachBitgetPublicApi(baseUrl = "https://api.bitget.com") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await exchangeFetch(`${baseUrl}/api/v2/public/time`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return false;
    const body = await readExchangeJson<BitgetResponse<{ serverTime?: string }>>(response);
    return body.code === "00000";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function finiteNumber(value: string | number | undefined) {
  return parseExchangeNumber(value) ?? 0;
}
