import { effectiveApr, formatAmount, type Product } from "./domain";
import { displayProductKind } from "./product-kind";
import { minimumOpportunityApr } from "./opportunity-policy";
import { apyConversionDescription } from "./rate-quote";

const firstTierAmountFormatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 8 });

export function formatFirstTierAmount(amount: number) {
  return firstTierAmountFormatter.format(amount);
}

/** Color the displayed, rounded APR; missing values have their own state. */
export function rateAprTone(apr: number | undefined, threshold = minimumOpportunityApr) {
  if (apr === undefined || !Number.isFinite(apr)) return "missing";
  const displayedApr = Number(apr.toFixed(2));
  if (displayedApr < threshold) return "low";
  if (displayedApr < 9) return "base";
  if (displayedApr < 12) return "medium";
  return "high";
}

/** A null bound is open-ended only when its explicit status confirms it. */
export function productTierLabel(tier: Product["tiers"][number], formatBoundary = formatFirstTierAmount) {
  if (tier.max === null) return tier.maxStatus === "unlimited" ? `${formatBoundary(tier.min)} 以上` : "上限未获取";
  return Number.isFinite(tier.min) && Number.isFinite(tier.max)
    ? `${formatBoundary(tier.min)}–${formatBoundary(tier.max)}`
    : "上限未获取";
}

export function firstTierCapacityText(product: Product, apiManaged = product.productDataMode === "api") {
  const firstTier = product.tiers[0];
  const hasCapacity = firstTier && Number.isFinite(firstTier.min)
    && !(product.productDataMode === "manual" && product.rateCoverage === "base_only")
    && (firstTier.max !== null
      ? Number.isFinite(firstTier.max) && firstTier.max >= firstTier.min
      : firstTier.maxStatus === "unlimited" && product.tierStructureStatus !== "incomplete"
        && (apiManaged || product.source.kind === "demo" || product.capacityStatus === "available"));
  const isFixed = displayProductKind(product) === "fixed";
  return hasCapacity
    ? product.tiers.length === 1 && firstTier.min === 0 && firstTier.max === null ? "不限额" : productTierLabel(firstTier, isFixed ? formatAmount : formatFirstTierAmount)
    : null;
}

export function rateHeadlineFor(product: Product, apiManaged = product.productDataMode === "api"): {
  label: string; value: string; apr?: number; valuePrefix?: string; conversion?: string;
} {
  const capacity = firstTierCapacityText(product, apiManaged);
  const capacityLabel = capacity !== null ? `额度 ${capacity}` : apiManaged ? "额度未获取" : "额度待填写";
  const maximumOnly = product.rateCoverage === "max_only";
  const label = maximumOnly ? "官网最高" : capacityLabel;
  const apr = product.tiers[0]?.apr;
  if (product.rateCoverage === "unavailable" || product.aprStatus === "unavailable" || !Number.isFinite(apr)) {
    return { label, value: apiManaged ? "年化利率未获取" : "利率待填写" };
  }
  const value = `${apr.toFixed(2)}%`;
  const conversion = apyConversionDescription(product.tiers[0]);
  return { label, apr, value, ...(maximumOnly ? { valuePrefix: "最高" } : {}), ...(conversion ? { conversion } : {}) };
}

export function effectiveAprText(product: Product, holding: number, canCalculate: boolean) {
  return canCalculate && holding > 0 ? `${effectiveApr(product, holding).toFixed(2)}%` : null;
}

/** Describe only the later tiers actually occupied by this holding. */
export function overflowRateText(product: Product, holding: number) {
  const occupiedTiers = product.tiers.slice(1).filter((tier) => holding > tier.min
    && (tier.max === null || tier.max > tier.min));
  const rates = [...new Set(occupiedTiers.map((tier) => `${Number(tier.apr.toFixed(2))}%`))];
  if (rates.length === 0) return "不再计入本产品";

  const rateText = `按 ${rates.join("，")}${rates.length > 1 ? " 分段计息" : ""}`;
  const finalMax = product.tiers.at(-1)?.max;
  return finalMax != null && holding > finalMax
    ? `${rateText}，超出产品额度部分不计息` : rateText;
}
