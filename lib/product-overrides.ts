import type { HoldingSyncState, Product, ProductKind } from "./domain";
import { productTypeCanHaveTerm, productTypeStatusIsResolved } from "./product-kind";
import { apiFieldCapability } from "./api-capabilities";
import { COINBASE_LENDING_ACCOUNT_ID } from "./coinbase-lending-config";

export type ProductOverride = {
  apr: number | null;
  firstTierLimit: number | null;
  firstTierUnlimited?: boolean;
  termDays: number | null;
  purchaseDate: string | null;
  updatedAt: string | null;
  manualKind?: ProductKind | null;
};

export type ProductOverrideMap = Record<string, ProductOverride>;

const dayMs = 24 * 60 * 60 * 1000;
const shanghaiDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function applyProductOverride(product: Product, override?: ProductOverride) {
  const hasSharedLendingLimit = product.accountId === COINBASE_LENDING_ACCOUNT_ID;
  const hasApr = override?.apr !== null && override?.apr !== undefined && Number.isFinite(override.apr);
  const hasLimit = override?.firstTierLimit !== null && override?.firstTierLimit !== undefined && Number.isFinite(override.firstTierLimit) && override.firstTierLimit > 0;
  const hasTerm = override?.termDays !== null && override?.termDays !== undefined && Number.isFinite(override.termDays) && override.termDays > 0;
  const needsManualApr = productNeedsManualApr(product);
  const needsManualLimit = productNeedsManualLimit(product);
  const useUnlimitedLimit = needsManualLimit && manualFirstTierIsUnlimited(product, override);
  const manualKindChanged = productNeedsManualType(product) && override?.manualKind !== undefined
    && (override.manualKind !== null || product.productTypeStatus === "missing");
  const manualKind = manualKindChanged ? override!.manualKind ?? undefined : product.manualKind;
  const productType = manualKindChanged && manualKind
    ? manualKind === "fixed" ? "fixed" as const : "flexible" as const
    : product.productType;
  const productTypeStatus = manualKindChanged
    ? manualKind ? "manual" as const : "missing" as const
    : product.productTypeStatus;
  const nextProduct = { ...product, manualKind, productType, productTypeStatus };
  const needsManualTerm = productNeedsManualTerm(nextProduct);
  const useManualApr = hasApr && needsManualApr;
  const useManualLimit = hasLimit && needsManualLimit && !useUnlimitedLimit;
  const hasManualCapacity = useUnlimitedLimit || useManualLimit;
  const useManualTerm = hasTerm && needsManualTerm;
  if (!manualKindChanged && !useManualApr && !useManualLimit && !useManualTerm && !needsManualApr && !needsManualLimit && !needsManualTerm) return product;

  return {
    ...nextProduct,
    termDays: useManualTerm ? override!.termDays! : needsManualTerm ? undefined : product.termDays,
    rateCoverage: needsManualApr
      ? !useManualApr ? "unavailable" as const : needsManualLimit && !hasManualCapacity ? "base_only" as const : "complete" as const
      : product.rateCoverage,
    ...(needsManualApr ? { aprStatus: useManualApr ? "available" as const : "unavailable" as const } : {}),
    ...(needsManualLimit ? { capacityStatus: hasManualCapacity ? "available" as const : "unavailable" as const } : {}),
    ...(hasSharedLendingLimit ? { capacityStatus: "available" as const } : {}),
    ...(useUnlimitedLimit ? { tierStructureStatus: "complete" as const } : {}),
    tiers: (useUnlimitedLimit ? product.tiers.slice(0, 1) : product.tiers).map((tier, index) => index === 0 ? {
      ...tier,
      apr: useManualApr ? override!.apr! : tier.apr,
      ...(needsManualApr ? { apy: undefined } : {}),
      max: needsManualLimit ? useManualLimit ? tier.min + override!.firstTierLimit! : null : tier.max,
      ...(needsManualLimit ? { maxStatus: useUnlimitedLimit ? "unlimited" as const : undefined } : {}),
      // Existing shares earn at the vault's rate. New deposits use the account-wide cap.
      ...(hasSharedLendingLimit ? { max: null, maxStatus: "unlimited" as const } : {}),
    } : tier),
  };
}

export function productNeedsManualApr(product: Product) {
  return product.productDataMode === "manual" && product.source.kind !== "demo";
}

export function productNeedsManualLimit(product: Product) {
  return productNeedsManualApr(product) && product.accountId !== COINBASE_LENDING_ACCOUNT_ID;
}

/** Missing flags inherit a confirmed legacy bound; explicit false clears that inheritance. */
export function manualFirstTierIsUnlimited(product: Product, override?: ProductOverride) {
  if (override?.firstTierUnlimited !== undefined) return override.firstTierUnlimited;
  if (override?.firstTierLimit != null) return false;
  return product.tiers.length === 1 && product.tiers[0].max === null
    && product.tiers[0].maxStatus === "unlimited" && product.capacityStatus === "available";
}

export function productNeedsManualTerm(product: Product) {
  return productTypeCanHaveTerm(product)
    && (Boolean(product.manualFields?.termDays) || product.productTypeStatus === "manual");
}

export function productNeedsManualType(product: Product) {
  return product.productTypeStatus === "missing";
}

export function productTypeSelectionAvailable(
  product: Product,
  holdingSyncState?: HoldingSyncState,
  hasHoldingFallback = false,
  syncFailed = false,
) {
  return productNeedsManualType(product)
    && product.holdingDataMode === "api"
    && holdingSyncState === "synced"
    && !hasHoldingFallback
    && !syncFailed;
}

export function productTypeIsResolved(product: Product) {
  return productTypeStatusIsResolved(product.productTypeStatus);
}

export function productTermDays(product: Product) {
  if (!productTypeIsResolved(product)) return null;
  return product.productType === "fixed" || product.manualKind === "limited" || productNeedsManualTerm(product)
    ? product.termDays ?? null
    : null;
}

export function productNeedsPurchaseDate(product: Product) {
  return productTermDays(product) !== null;
}

export function productNeedsManualPurchaseDate(product: Product) {
  return Boolean(productTermDays(product)) && apiFieldCapability(product, "purchaseAt") !== "supported";
}

/** Clear hidden editable values only at the save boundary, never in the draft. */
export function productOverrideForSave(product: Product, override: ProductOverride): ProductOverride {
  const resolved = applyProductOverride(product, override);
  return {
    ...override,
    ...(productNeedsManualLimit(product) ? {
      firstTierUnlimited: manualFirstTierIsUnlimited(product, override),
      firstTierLimit: manualFirstTierIsUnlimited(product, override) ? null : override.firstTierLimit,
    } : {}),
    ...(override.manualKind != null && product.productTypeStatus === "known" ? { manualKind: null } : {}),
    termDays: productTypeCanHaveTerm(resolved) ? override.termDays : null,
    purchaseDate: productNeedsManualPurchaseDate(resolved) ? override.purchaseDate : null,
  };
}

export function productTermStatus(product: Product, purchaseDate: string | null | undefined, today = new Date()) {
  const durationDays = productTermDays(product);
  const start = parseDateOnly(purchaseDate);
  if (durationDays === null || !start) return null;

  const todayDay = calendarDayTimestamp(today);
  const elapsedDays = Math.max(0, Math.floor((todayDay - start) / dayMs));
  const remainingDays = durationDays - elapsedDays;
  const maturity = new Date(start + durationDays * dayMs);
  return {
    durationDays,
    elapsedDays,
    remainingDays,
    maturityDate: formatDateOnly(maturity),
    urgent: remainingDays <= 7,
  };
}

export function formatShortDate(value: string | null | undefined) {
  const dateOnly = dateOnlyFromTimestamp(value);
  return dateOnly ? `${dateOnly.slice(5, 7)}/${dateOnly.slice(8, 10)}` : "";
}

/** Convert an API timestamp to the editable date field's YYYY-MM-DD value. */
export function dateOnlyFromTimestamp(value: string | null | undefined) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return parseDateOnly(value) === null ? null : value;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return formatDateOnly(new Date(calendarDayTimestamp(new Date(timestamp))));
}

function parseDateOnly(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
    ? timestamp
    : null;
}

function calendarDayTimestamp(value: Date) {
  const parts = Object.fromEntries(shanghaiDateFormatter.formatToParts(value).map(({ type, value: part }) => [type, part]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
}

function formatDateOnly(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}
