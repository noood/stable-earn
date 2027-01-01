import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const load = moduleLoader();
const { calculateFirstTierYield } = load("@/lib/yield-calculator");
const { publicDemoProducts } = load("@/lib/public-demo");
const { applyProductOverride, productNeedsManualLimit } = load("@/lib/product-overrides");
const { bestAvailableFirstTierProduct, totalHighYieldRemaining } = load("@/lib/opportunity-policy");
const now = Date.parse("2026-12-03T00:00:00Z");

function product(id, max, apr, overrides = {}, laterTiers = []) {
  return {
    ...publicDemoProducts[0], id, asset: "USDT", productType: "flexible", rateCoverage: "complete",
    tiers: [{ id: `${id}-0`, min: 0, max, apr, ...(max === null ? { maxStatus: "unlimited" } : {}) }, ...laterTiers],
    ...overrides,
  };
}

function calculate(products, amount, overrides = {}) {
  return calculateFirstTierYield({
    asset: "USDT", products, amount, now, holdings: {},
    isHoldingKnown: () => true, includeFixed: true, highYieldOnly: true, ...overrides,
  });
}

function placements(result) {
  return result.allocations.map(({ product, amount }) => [product.id, amount]);
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `expected ${expected}, got ${actual}`);
}

test("allocates by raw first-tier APR, uses table order for ties, and weights daily yield", () => {
  const result = calculate([
    product("a", 30, 8),
    product("b", 20, 8.004),
    product("c", 200, 8),
  ], 65, { holdings: { a: 5 } });
  assert.deepEqual(placements(result), [["b", 20], ["a", 25], ["c", 20]]);
  assert.equal(result.allocated, 65);
  assert.equal(result.remaining, 0);
  const weightedYield = 20 * 8.004 + 45 * 8;
  close(result.dailyIncome, weightedYield / 36_500);
  close(result.weightedApr, weightedYield / 65);
});

test("uses the supplied table order when draft APRs become equal", () => {
  const result = calculate([product("z", 50, 8), product("a", 50, 8)], 30);
  assert.deepEqual(placements(result), [["z", 30]]);
});

test("USD combines the three stablecoins at face value and excludes BTC before ranking", () => {
  const result = calculate([
    product("usdt", 30, 8),
    product("btc", 100, 99, { asset: "BTC" }),
    product("usdc", 20, 9, { asset: "USDC" }),
    product("usdgo", 30, 7, { asset: "USDGO" }),
  ], 65, { asset: "USD", holdings: { usdc: 5 } });
  assert.deepEqual(placements(result), [["usdc", 15], ["usdt", 30], ["usdgo", 20]]);
  assert.equal(result.available, 75);
  assert.equal(result.allocated, 65);
  assert.equal(result.remaining, 0);
});

test("uses an explicitly unlimited first tier, even if its existing holding is unknown", () => {
  const result = calculate([
    product("low", 300, 7),
    product("unlimited", null, 8),
    product("top", 30, 9),
  ], 200, { holdings: { top: 10 }, isHoldingKnown: (item) => item.id !== "unlimited" });
  assert.equal(result.available, Infinity);
  assert.deepEqual(placements(result), [["top", 20], ["unlimited", 180]]);
});

test("Coinbase uses one shared cap and considers holdings in both vaults", () => {
  const coinbase = { accountId: "coinbase-lending-base", asset: "USDC", productDataMode: "manual",
    source: { kind: "manual", label: "整体 APR 由用户填写" }, capacityStatus: "unavailable" };
  const base = product("core", null, 0, coinbase);
  assert.equal(productNeedsManualLimit(base), false);
  const core = applyProductOverride(base, { apr: 8, firstTierLimit: 100 });
  const high = applyProductOverride(product("high", null, 0, coinbase), { apr: 10 });
  const items = [core, high];
  const holdings = { core: 3_000_000, high: 1_000_000 };
  const isHoldingKnown = () => true;
  const input = { asset: "USDC", holdings, isHoldingKnown };
  const result = calculate(items, 2_000_000, input);
  assert.deepEqual(placements(result), [["high", 1_000_000]]);
  assert.equal(result.available, 1_000_000);
  assert.equal(result.remaining, 1_000_000);
  assert.equal(totalHighYieldRemaining(items, holdings, isHoldingKnown, now), 1_000_000);
  assert.equal(bestAvailableFirstTierProduct(items, holdings, isHoldingKnown, now).id, "high");

  const missingRate = applyProductOverride(base);
  assert.equal(calculate([missingRate, high], 2_000_000, input).allocated, 1_000_000);
  const unknown = (item) => item.id !== "core";
  assert.equal(calculate(items, 2_000_000, { ...input, isHoldingKnown: unknown }).available, 0);
  assert.equal(totalHighYieldRemaining(items, holdings, unknown, now), 0);
  assert.equal(bestAvailableFirstTierProduct(items, { ...holdings, high: 2_000_000 }, isHoldingKnown, now), null);
});

test("leaves the excess unallocated when first tiers fill, including when a later tier earns more", () => {
  const item = product("one", 30, 6, {}, [{ id: "one-1", min: 30, max: null, maxStatus: "unlimited", apr: 19 }]);
  const result = calculate([item], 70, { holdings: { one: 10 } });
  assert.deepEqual(placements(result), [["one", 20]]);
  assert.equal(result.remaining, 50);
  assert.equal(calculate([item], 1e18, { holdings: { one: 10 } }).allocated, 20);
});

test("skips an offer if its free space or the amount remaining is below the minimum subscription", () => {
  const result = calculate([
    product("space-too-small", 10, 10, { minimumAmount: 12 }),
    product("sufficient", 40, 9, { minimumAmount: 40 }),
    product("amount-too-small", 100, 8, { minimumAmount: 30 }),
    product("last", 100, 7),
  ], 60);
  assert.deepEqual(placements(result), [["sufficient", 40], ["last", 20]]);
});

test("keeps the higher APR allocation when the next product's minimum exceeds the remainder", () => {
  const result = calculate([
    product("higher", 70, 12),
    product("lower", 100, 8, { minimumAmount: 50 }),
  ], 100);
  assert.deepEqual(placements(result), [["higher", 70]]);
  assert.equal(result.remaining, 30);
});

test("honors a minimum exactly equal to the decimal space and amount remaining", () => {
  const items = [
    product("first", 0.10, 10, { asset: "BTC" }),
    product("second", 0.30, 8, { asset: "BTC", minimumAmount: 0.20 }),
  ];
  const options = { asset: "BTC", holdings: { second: 0.10 } };
  const result = calculate(items, 0.30, options);
  assert.deepEqual(placements(result), [["first", 0.10], ["second", 0.20]]);
  assert.equal(result.allocated, 0.30);
  assert.equal(result.available, 0.30);
  assert.equal(result.remaining, 0);

  const belowMinimum = calculate(items, 0.2999999999, options);
  assert.deepEqual(placements(belowMinimum), [["first", 0.10]]);
  assert.equal(belowMinimum.remaining, 0.1999999999);
});

test("keeps a real remainder when a large request nearly fills the first product", () => {
  const result = calculate([product("first", 999999999999999900, 10), product("next", 200, 8)], 1e18);
  assert.deepEqual(placements(result), [["first", 999999999999999900], ["next", 100]]);
  assert.equal(result.remaining, 0);
});

test("filters fixed-term and sub-6% options independently", () => {
  const items = [
    product("fixed", 20, 9, { productType: "fixed", termDays: 7 }),
    product("long-fixed", 20, 10, { productType: "fixed", termDays: 8 }),
    product("flexible", 20, 6),
    product("low", 20, 5.999),
  ];
  assert.deepEqual(placements(calculate(items, 60)), [["fixed", 20], ["flexible", 20]]);
  assert.deepEqual(placements(calculate(items, 60, { includeFixed: false })), [["flexible", 20]]);
  assert.deepEqual(placements(calculate(items, 60, { highYieldOnly: false })), [["fixed", 20], ["flexible", 20], ["low", 20]]);
});

test("excludes unknown finite holdings, incomplete plans and closed products while keeping pending eligibility", () => {
  const items = [
    product("unknown", 25, 12),
    product("incomplete", 25, 12, { rateCoverage: "partial" }),
    product("missing-tier", 25, 12, {}, [{ min: 30, max: 100, apr: 5 }]),
    product("unknown-limit", undefined, 12),
    product("ineligible", 25, 12, { eligibilityStatus: "ineligible" }),
    product("closed", 25, 12, { availability: "unavailable" }),
    product("future", 25, 12, { subscriptionStartsAt: "2026-12-04T00:00:00Z" }),
    product("expired", 25, 12, { subscriptionEndsAt: "2026-12-03T00:00:00Z" }),
    product("other-asset", 25, 12, { asset: "BTC" }),
    product("pending", 25, 7, { eligibilityRequired: true, eligibilityStatus: "unknown" }),
  ];
  assert.deepEqual(placements(calculate(items, 30, { isHoldingKnown: (item) => item.id !== "unknown" })), [["pending", 25]]);
});

test("allocates only the requested 9,999 when an existing holding exceeds its first-tier limit by 350", () => {
  const full = product("full", 300, 10, {}, [{ min: 300, max: null, maxStatus: "unlimited", apr: 3 }]);
  const target = product("target", 10_000, 8);
  const result = calculate([full, target], 9_999, { holdings: { full: 650 } });
  assert.deepEqual(placements(result), [["target", 9_999]]);
  assert.equal(result.available, 10_000);
  assert.equal(result.allocated, 9_999);
  assert.equal(result.remaining, 0);
});

test("does not allocate negative, non-finite or empty amounts", () => {
  for (const amount of [0, -10, NaN, Infinity]) {
    const result = calculate([product("one", 50, 6)], amount);
    assert.equal(result.available, 50);
    assert.equal(result.allocated, 0);
    assert.equal(result.remaining, 0);
    assert.equal(result.weightedApr, null);
  }
});
