import { productHasUnknownTierCapacity, type HoldingSyncState, type Product } from "./domain";
import { apiFieldCapability } from "./api-capabilities";
import {
  productNeedsManualLimit,
  manualFirstTierIsUnlimited,
  productNeedsManualTerm,
  productNeedsManualPurchaseDate,
  productNeedsPurchaseDate,
  productTypeIsResolved,
  productTermDays,
  productTermStatus,
  type ProductOverride,
} from "./product-overrides";

export type ProductInformationIssue =
  | "年化利率未获取"
  | "年化利率待填写"
  | "阶梯年化利率未获取"
  | "阶梯结构未获取"
  | "首档额度待填写"
  | "首档额度未获取"
  | "阶梯额度未获取"
  | "活动期限待填写"
  | "活动期限未获取"
  | "锁定期限待填写"
  | "锁定期限未获取"
  | "锁定利率未核实"
  | "到期日未核实"
  | "买入日未获取"
  | "买入日待填写";

export function productInformationNote(issues: ProductInformationIssue[]) {
  return `${[...new Set(issues.map(productInformationIssueLabel))].join("、")}，不参与收益计算`;
}

export function productInformationIssueLabel(issue: string) {
  return issue.replace(/^首档(?=额度)/, "").replace(/^阶梯额度未获取$/, "额度未获取")
    .replace(/ ?(?:APR|APY) ?(?=未获取)/g, "年化利率");
}

const firstTierCapacityIssues = new Set<ProductInformationIssue>([
  "阶梯年化利率未获取",
  "首档额度待填写",
  "首档额度未获取",
]);

export function productCapacityIsIncomplete(product: Product, issues: ProductInformationIssue[]) {
  const firstTier = product.tiers[0];
  if (!firstTier || !Number.isFinite(firstTier.min) || firstTier.min < 0) return true;
  if (firstTier.max === null
    ? firstTier.maxStatus !== "unlimited"
    : !Number.isFinite(firstTier.max) || firstTier.max < firstTier.min) return true;
  return issues.some((issue) => firstTierCapacityIssues.has(issue));
}

export function productInformationIssues(
  product: Product,
  override?: ProductOverride,
  hasExternalPurchaseTiming = false,
  hasHolding = true,
): ProductInformationIssue[] {
  const issues: ProductInformationIssue[] = [];
  const apiManaged = product.productDataMode === "api";

  if (product.rateCoverage === "unavailable") issues.push(apiManaged ? "年化利率未获取" : "年化利率待填写");
  if (product.rateCoverage === "max_only") issues.push("阶梯年化利率未获取");
  if (product.rateCoverage === "partial") issues.push("阶梯结构未获取");
  if (apiManaged && (product.rateCoverage === "base_only" || product.capacityStatus === "unavailable") && !productHasUnknownTierCapacity(product)) {
    issues.push("阶梯额度未获取");
  }
  if (apiManaged && productHasUnknownTierCapacity(product)) {
    issues.push(product.tiers[0]?.max == null && product.tiers[0].maxStatus !== "unlimited" ? "首档额度未获取" : "阶梯额度未获取");
  }
  if (productNeedsManualLimit(product) && !manualFirstTierIsUnlimited(product, override) && (override?.firstTierLimit === null || override?.firstTierLimit === undefined)) issues.push("首档额度待填写");

  const durationRequired = productTypeIsResolved(product)
    && (product.productType === "fixed" || product.manualKind === "limited" || productNeedsManualTerm(product));
  const durationDays = productTermDays(product);
  if (durationRequired && durationDays === null && product.termMonths === undefined) {
    const missingTerm = productNeedsManualTerm(product) || !apiManaged ? "待填写" : "未获取";
    const activity = product.manualKind === "limited"
      || (product.productType !== "fixed" && productNeedsManualTerm(product));
    issues.push(`${activity ? "活动期限" : "锁定期限"}${missingTerm}`);
  } else if (hasHolding && productNeedsPurchaseDate(product) && !hasExternalPurchaseTiming
    && (!productNeedsManualPurchaseDate(product) || !productTermStatus(product, override?.purchaseDate))) {
    issues.push(apiManaged && apiFieldCapability(product, "purchaseAt") === "supported" ? "买入日未获取" : "买入日待填写");
  }

  if (hasHolding && product.holdingRateStatus === "unverified") {
    issues.push("锁定利率未核实", "到期日未核实");
  }
  return issues;
}

export function productParticipatesInInterest(
  product: Product,
  holding: number,
  override?: ProductOverride,
  hasExternalPurchaseTiming = false,
) {
  return holding > 0 && productInformationIssues(product, override, hasExternalPurchaseTiming).length === 0;
}

/**
 * One shared explanation for an unavailable API holding. The same note is
 * used in view and edit mode; edit mode only omits the redundant amount label
 * because its input already says “未获取”.
 */
export function holdingSyncNote(state?: HoldingSyncState) {
  switch (state) {
    case "not_configured":
      return "未配置 API；配置后可同步持仓";
    case "partial":
      return "持仓接口未完整返回";
    case "error":
      return "API 同步失败";
    case "synced":
      return "接口未返回该产品持仓";
    default:
      return undefined;
  }
}

export function resolveProductWithoutApiData(product: Product): Product {
  if (product.productDataMode === "manual" || product.source.kind === "live") return product;
  return { ...product, rateCoverage: "unavailable" };
}
