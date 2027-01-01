import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const load = moduleLoader();
const { rateAprTone, rateHeadlineFor, overflowRateText } = load("@/lib/product-rate-presentation");
const { productInformationIssues, productParticipatesInInterest } = load("@/lib/product-status");
const { normalizeStoredLiveRate, normalizeStoredProductRate } = load("@/lib/rate-quote");
const product = (overrides = {}) => ({
  id: "api-product", accountId: "bybit-global", exchange: "bybit", region: "global", asset: "USDT",
  productDataMode: "api", apiAccess: "public", holdingDataMode: "api", productType: "flexible",
  rateCoverage: "partial", source: { kind: "live" }, tiers: [{ id: "tier", min: 0, max: null, apr: 7 }], ...overrides,
});

test("APR badge tones follow displayed thresholds without treating missing as zero", () => {
  for (const [apr, expected] of [[0, "low"], [5.99, "low"], [5.999, "base"], [6, "base"], [8.99, "base"], [9, "medium"], [11.99, "medium"], [12, "high"], [99, "high"], [undefined, "missing"], [NaN, "missing"]]) {
    assert.equal(rateAprTone(apr), expected, `APR ${apr}`);
  }
});

test("legacy APY quotes are converted once and do not create a rate change", () => {
  const oldTier = { id: "tier", min: 0, max: 300, apr: 4.25 };
  const oldProduct = product({ productType: "fixed", rateCoverage: "complete", tiers: [oldTier] });
  const legacy = { productId: oldProduct.id, catalog: { accountId: oldProduct.accountId }, productType: "fixed", apr: 4.25, tiers: [oldTier] };
  const normalized = normalizeStoredLiveRate(legacy);
  assert.equal(normalized.apr.toFixed(2), "4.16");
  assert.equal(normalized.tiers[0].apy, 4.25);
  assert.equal(normalizeStoredLiveRate(normalized), normalized);
  const display = rateHeadlineFor(normalizeStoredProductRate(oldProduct));
  assert.equal(display.value, "4.16%");
  assert.equal(display.conversion, "平台返回 4.25% APY，按照日复利折算为 4.16% APR");
  assert.equal(rateHeadlineFor({ ...oldProduct, productType: "flexible" }).conversion, undefined);
  const { buildSyncChangeEvents } = load("@/lib/product-change-events");
  assert.deepEqual(buildSyncChangeEvents({ rates: [legacy] }, { rates: [normalized] }, "定时刷新"), []);
});

test("overflow wording follows occupied later tiers and finite product limits", () => {
  const tiered = product({ rateCoverage: "complete", tiers: [
    { id: "first", min: 0, max: 400, apr: 9.4 },
    { id: "second", min: 400, max: 800, apr: 2.5 },
    { id: "third", min: 800, max: 1200, apr: 1 },
    { id: "fourth", min: 1200, max: 1500, apr: 0.25 },
  ] });
  assert.equal(overflowRateText(tiered, 620), "按 2.5%");
  assert.equal(overflowRateText(tiered, 800), "按 2.5%");
  assert.equal(overflowRateText(tiered, 900), "按 2.5%，1% 分段计息");
  assert.equal(overflowRateText(tiered, 1300), "按 2.5%，1%，0.25% 分段计息");
  assert.equal(overflowRateText(tiered, 1600), "按 2.5%，1%，0.25% 分段计息，超出产品额度部分不计息");
  assert.equal(overflowRateText({ ...tiered, tiers: tiered.tiers.slice(0, 1) }, 620), "不再计入本产品");
  assert.equal(overflowRateText({ ...tiered, tiers: [
    ...tiered.tiers.slice(0, 2), { id: "last", min: 800, max: null, maxStatus: "unlimited", apr: 0 },
  ] }, 2000), "按 2.5%，0% 分段计息");
});

test("an official maximum needs a usable APR, including an explicitly reported zero", () => {
  const maximum = product({ rateCoverage: "max_only", tiers: [] });
  const missing = { label: "官网最高", value: "年化利率未获取" };
  assert.deepEqual(rateHeadlineFor(maximum), missing);
  for (const apr of [undefined, null, "", "8.8", NaN, Infinity]) {
    assert.deepEqual(rateHeadlineFor({ ...maximum, tiers: [{ min: 0, max: 100, apr }] }), missing);
  }
  const zero = { ...maximum, tiers: [{ min: 0, max: 100, apr: 0 }] };
  assert.deepEqual(rateHeadlineFor({ ...zero, aprStatus: "unavailable" }), missing);
  for (const apr of [0, 8.8]) {
    const headline = rateHeadlineFor({ ...maximum, tiers: [{ min: 0, max: 100, apr }] });
    assert.deepEqual(headline, { label: "官网最高", apr, value: `${apr.toFixed(2)}%`, valuePrefix: "最高" });
  }
});

test("an unreadable quota is never presented as an open-ended tier", () => {
  for (const rateCoverage of ["complete", "base_only", "partial", "unavailable"]) {
    const headline = rateHeadlineFor(product({ rateCoverage }));
    assert.equal(headline.label, "额度未获取");
    assert.equal(headline.label.includes("以上"), false);
  }
  assert.equal(rateHeadlineFor(product({ rateCoverage: "complete", tiers: [{ id: "tier", min: 0, max: null, apr: 7, maxStatus: "unlimited" }] })).label, "额度 不限额");
});

test("missing APR does not hide a confirmed quota in either source mode", () => {
  for (const productDataMode of ["api", "manual"]) {
    const incomplete = product({ productDataMode, rateCoverage: "unavailable", aprStatus: "unavailable", capacityStatus: "available",
      tiers: [{ id: "tier", min: 0, max: 300, apr: 0 }] });
    assert.equal(rateHeadlineFor(incomplete).label, "额度 0–300");
    assert.equal(rateHeadlineFor(incomplete).value, productDataMode === "api" ? "年化利率未获取" : "利率待填写");
    assert.equal(productParticipatesInInterest(incomplete, 20), false);
  }
});

test("both missing fields are named without converting either into zero or unlimited", () => {
  const incomplete = product({ rateCoverage: "unavailable", aprStatus: "unavailable", capacityStatus: "unavailable" });
  assert.deepEqual(productInformationIssues(incomplete), ["年化利率未获取", "首档额度未获取"]);
  assert.equal(rateHeadlineFor(incomplete).value, "年化利率未获取");
  assert.equal(productParticipatesInInterest(incomplete, 20), false);
});

test("an unknown product type does not replace known APR or quota information", () => {
  const unknown = product({ productTypeStatus: "missing", rateCoverage: "complete",
    tiers: [{ id: "tier", min: 0, max: 300, apr: 8 }] });
  assert.deepEqual(rateHeadlineFor(unknown), { label: "额度 0–300", value: "8.00%", apr: 8 });
  assert.deepEqual(productInformationIssues(unknown), []);
  assert.equal(productParticipatesInInterest(unknown, 20), true);
});

test("first-tier labels keep significant fractional digits and compact integer bounds", () => {
  const firstTier = { id: "first", min: 0, max: 5_000_000, apr: 7 };
  assert.equal(rateHeadlineFor(product({ tiers: [firstTier] })).label, "额度 0–5,000,000");
  assert.equal(rateHeadlineFor(product({ tiers: [{ ...firstTier, max: 300.5 }] })).label, "额度 0–300.5");
  assert.equal(rateHeadlineFor(product({ asset: "BTC", tiers: [{ ...firstTier, max: 0.00000001 }] })).label, "额度 0–0.00000001");
  assert.equal(rateHeadlineFor(product({
    productType: "fixed", productTypeStatus: "known", tiers: [{ ...firstTier, max: 300 }],
  })).label, "额度 0.00–300.00");
  assert.equal(rateHeadlineFor(product({
    manualKind: "limited", tiers: [{ ...firstTier, max: 300 }],
  })).label, "额度 0–300");
});

test("manual template bounds do not claim an unfilled manual quota is unlimited or complete", () => {
  const manual = product({ productDataMode: "manual", rateCoverage: "base_only", source: { kind: "manual" },
    tiers: [{ id: "tier", min: 0, max: 300, apr: 7 }] });
  assert.equal(rateHeadlineFor(manual).label, "额度待填写");
  assert.equal(rateHeadlineFor({ ...manual, productType: "fixed" }).label, "额度待填写");
  assert.equal(rateHeadlineFor({ ...manual, rateCoverage: "unavailable", tiers: [{ id: "tier", min: 0, max: null, apr: 0, maxStatus: "unlimited" }] }).label, "额度待填写");
});
