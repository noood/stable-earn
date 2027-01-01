import type { Asset, HoldingMap, Product } from "./domain";
import { displayProductKind } from "./product-kind";
import { coinbaseLendingRemainingCapacity, meetsOpportunityApr, minimumOpportunityApr, productCanOfferYield } from "./opportunity-policy";
import { COINBASE_LENDING_ACCOUNT_ID } from "./coinbase-lending-config";

const daysPerYear = 365;
const zero = BigInt(0);
const ten = BigInt(10);
const usdAssets = new Set<Asset>(["USDT", "USDC", "USDGO"]);

export type YieldAsset = Asset | "USD";

export function yieldAssetIncludes(asset: YieldAsset, productAsset: Asset) {
  return asset === "USD" ? usdAssets.has(productAsset) : productAsset === asset;
}

function decimalParts(amount: number) {
  const [mantissa = "0", exponent = "0"] = String(amount).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { coefficient: BigInt(`${whole}${fraction}`), places: fraction.length - Number(exponent) };
}

function dailyYield(amount: number, apr: number) {
  return amount * (apr / 100 / daysPerYear);
}

function hasCompleteRatePlan(product: Product) {
  const { tiers } = product;
  return product.rateCoverage === "complete"
    && product.aprStatus !== "unavailable" && product.capacityStatus !== "unavailable"
    && product.tierStructureStatus !== "incomplete" && tiers[0]?.min === 0
    && tiers.every((tier, index) => Number.isFinite(tier.apr) && tier.apr >= 0
      && (index === 0 || tiers[index - 1]!.max === tier.min)
      && (tier.max === null ? tier.maxStatus === "unlimited" && index === tiers.length - 1
        : Number.isFinite(tier.max) && tier.max >= tier.min));
}

type YieldCalculationInput = {
  asset: YieldAsset;
  /** The visible table order breaks ties between equal APRs. */
  products: readonly Product[];
  holdings: HoldingMap;
  isHoldingKnown: (product: Product) => boolean;
  amount: number;
  includeFixed: boolean;
  highYieldOnly: boolean;
  productThreshold?: number;
  coinbaseRemaining?: number;
  now: number;
};

type Allocation = { product: Product; amount: number; apr: number; dailyIncome: number };

export function calculateFirstTierYield({
  asset, products, holdings, isHoldingKnown, amount, includeFixed, highYieldOnly, productThreshold = minimumOpportunityApr, now,
  coinbaseRemaining = coinbaseLendingRemainingCapacity(products, holdings, isHoldingKnown),
}: YieldCalculationInput) {
  const assetProducts = products.filter((product) => yieldAssetIncludes(asset, product.asset));
  const offers = assetProducts.flatMap((product) => {
    if (!productCanOfferYield(product, now) || !hasCompleteRatePlan(product)) return [];
    if (!includeFixed && displayProductKind(product) === "fixed") return [];
    const { max, apr } = product.tiers[0]!;
    if (highYieldOnly && !meetsOpportunityApr(apr, productThreshold)) return [];
    const isCoinbase = product.accountId === COINBASE_LENDING_ACCOUNT_ID;
    const limit = isCoinbase ? coinbaseRemaining : max;
    const holding = isCoinbase ? 0 : holdings[product.id] ?? 0;
    const minimum = product.minimumAmount ?? 0;
    if (!Number.isFinite(minimum) || (max !== null && (!isHoldingKnown(product) || !Number.isFinite(holding)))) return [];
    return [{ product, apr, minimum: decimalParts(minimum), limit: limit === null ? null : decimalParts(limit),
      holding: decimalParts(limit === null ? 0 : holding) }];
  }).sort((left, right) => right.apr - left.apr);

  // Compare and subtract in a common decimal unit to preserve the input precision at minimums.
  const requested = decimalParts(Number.isFinite(amount) && amount > 0 ? amount : 0);
  const places = offers.reduce((scale, { limit, holding, minimum }) =>
    Math.max(scale, limit?.places ?? 0, holding.places, minimum.places), Math.max(0, requested.places));
  const units = ({ coefficient, places: digits }: ReturnType<typeof decimalParts>) => coefficient * ten ** BigInt(places - digits);
  const asAmount = (value: bigint) => Number(`${value}e-${places}`);
  // Either Coinbase vault can use this same allowance, so give it to the higher-rate offer.
  const bestCoinbase = offers.find(({ product }) => product.accountId === COINBASE_LENDING_ACCOUNT_ID);
  const candidates = offers.flatMap((offer) => {
    const { product, apr, limit, holding, minimum } = offer;
    if (product.accountId === COINBASE_LENDING_ACCOUNT_ID && offer !== bestCoinbase) return [];
    const space = limit === null ? null : units(limit) - units(holding);
    const floor = units(minimum);
    return space === null || (space > zero && space >= floor) ? [{ product, apr, space, floor }] : [];
  });

  const available = candidates.some(({ space }) => space === null) ? Infinity
    : asAmount(candidates.reduce((sum, { space }) => sum + (space ?? zero), zero));
  const allocations: Allocation[] = [];
  const requestedUnits = units(requested);
  let remaining = requestedUnits;
  let dailyIncome = 0;
  for (const { product, apr, space, floor } of candidates) {
    if (remaining === zero) break;
    const placedUnits = space !== null && space < remaining ? space : remaining;
    if (placedUnits < floor) continue;
    const placed = asAmount(placedUnits);
    const earned = dailyYield(placed, apr);
    allocations.push({ product, amount: placed, apr, dailyIncome: earned });
    dailyIncome += earned;
    remaining -= placedUnits;
  }
  const allocated = asAmount(requestedUnits - remaining);
  return {
    allocations, available, allocated, remaining: asAmount(remaining), dailyIncome,
    weightedApr: allocated > 0 ? dailyIncome / allocated * daysPerYear * 100 : null,
  };
}
