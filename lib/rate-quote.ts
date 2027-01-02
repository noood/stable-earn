import type { Product } from "./domain";
import type { LiveRate } from "./live-rates";

export function rateFromApy(apy: number) {
  return { apy, apr: Math.expm1(Math.log1p(apy / 100) / 365) * 36500 };
}

export function apyConversionDescription(tier: Pick<Product["tiers"][number], "apr" | "apy"> | undefined) {
  if (tier?.apy === undefined || !Number.isFinite(tier.apy) || !Number.isFinite(tier.apr)) return;
  return `平台返回 ${tier.apy.toFixed(2)}% APY，按日复利\n折算为 ${tier.apr.toFixed(2)}% APR`;
}

// These adapters previously stored the upstream APY verbatim in apr.
function hadLegacyApyQuote(accountId: string | undefined, productType: string | undefined) {
  return accountId === "bitget-global"
    || (productType === "fixed" && (accountId === "bybit-global" || accountId === "bybit-eu"));
}

export function normalizeStoredLiveRate(rate: LiveRate): LiveRate {
  if (rate.rateUnit || rate.productDataMode === "manual" || rate.aprStatus === "unavailable"
    || rate.rateCoverage === "unavailable" || rate.rateCoverage === "max_only"
    || !hadLegacyApyQuote(rate.catalog?.accountId, rate.productType) || !rate.tiers?.length
    || !rate.tiers.every((tier) => tier.apy === undefined && Number.isFinite(tier.apr) && tier.apr >= 0)) return rate;
  const tiers = rate.tiers.map((tier) => ({ ...tier, ...rateFromApy(tier.apr) }));
  return { ...rate, rateUnit: "APY", apr: tiers[0]!.apr, tiers };
}

export function normalizeStoredProductRate(product: Product): Product {
  if (product.rateUnit || product.productDataMode !== "api" || product.source?.kind !== "live"
    || product.aprStatus === "unavailable" || product.rateCoverage === "unavailable" || product.rateCoverage === "max_only"
    || !hadLegacyApyQuote(product.accountId, product.productType) || !product.tiers?.length
    || !product.tiers.every((tier) => tier.apy === undefined && Number.isFinite(tier.apr) && tier.apr >= 0)) return product;
  return { ...product, rateUnit: "APY", tiers: product.tiers.map((tier) => ({ ...tier, ...rateFromApy(tier.apr) })) };
}
