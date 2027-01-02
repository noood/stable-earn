import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moduleLoader } from "./helpers/load-ts.mjs";

const uiPath = new URL("../app/components/ui.tsx", import.meta.url).pathname;
const inputsPath = new URL("../app/components/dashboard/product-inputs.tsx", import.meta.url).pathname;
const datePath = new URL("../app/components/dashboard/purchase-date-input.tsx", import.meta.url).pathname;
const ui = moduleLoader()(uiPath);
const load = moduleLoader({ "@/app/components/ui": ui });
const { HoldingInput, InlineSelect, ManualAprInput, ManualLimitInput, ManualTermInput } = load(inputsPath);
const { PurchaseDateInput, parseCalendarDate } = load(datePath);
const historyPath = new URL("../app/components/product-history.tsx", import.meta.url).pathname;
const history = load(historyPath);
const rowLoad = moduleLoader({
  "@/app/components/ui": ui,
  "@/app/components/product-history": history,
  "@/app/components/dashboard/product-inputs": load(inputsPath),
  "@/app/components/dashboard/purchase-date-input": load(datePath),
});
const rowPath = new URL("../app/components/dashboard/product-row.tsx", import.meta.url).pathname;
const { ProductRow, overflowFromFirstTier, formatSyncDateTime } = rowLoad(rowPath);
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const noop = () => {};

test("extracted holding controls preserve empty zero, decimal amounts and disabled markup", () => {
  const zero = render(HoldingInput, { value: 0, asset: "USDT", disabled: false, onChange: noop });
  assert.match(zero, /holding-editor-editable/);
  assert.match(zero, /aria-label="USDT 产品持仓"/);
  assert.match(zero, /inputMode="decimal"/);
  assert.match(zero, /value=""/);
  assert.doesNotMatch(zero, /disabled=""/);
  const held = render(HoldingInput, { value: 0.00012345, asset: "BTC", disabled: true, onChange: noop });
  assert.match(held, /holding-editor-disabled/);
  assert.match(held, /value="0.00012345"/);
  assert.match(held, /disabled=""/);
});

test("extracted manual controls retain field labels, APR and term units, and valid zero APR", () => {
  const apr = render(ManualAprInput, { value: 0, disabled: false, onChange: noop });
  assert.match(apr, /aria-label="年化利率"/);
  assert.match(apr, /value="0"/);
  assert.match(apr, /<span>%<\/span>/);
  const limit = render(ManualLimitInput, { value: null, unlimited: false, disabled: true, onChange: noop });
  assert.match(limit, /aria-label="额度"/);
  assert.match(limit, /manual-field-control-disabled/);
  assert.match(limit, /value=""/);
  const term = render(ManualTermInput, { label: "活动期限", value: null, disabled: false, onChange: noop });
  assert.match(term, /aria-label="活动期限"/);
  assert.match(term, /placeholder="填写"/);
  assert.match(term, /<span>天<\/span>/);
});

test("extracted inline select retains current label and its closed listbox trigger", () => {
  const html = render(InlineSelect, {
    ariaLabel: "平台", value: "bybit-global", className: "inline-select-trigger-primary",
    options: [{ value: "bybit-global", label: "Bybit Global" }], disabled: false, onChange: noop,
  });
  assert.match(html, /inline-select-trigger inline-select-trigger-primary/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-haspopup="listbox"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /Bybit Global/);
  assert.doesNotMatch(html, /role="listbox"/);
});

test("calendar date parsing preserves valid pure dates without accepting rolled dates", () => {
  assert.equal(parseCalendarDate("2024-02-29")?.toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(parseCalendarDate("2026-10-05")?.toISOString(), "2026-10-05T00:00:00.000Z");
  for (const invalid of [null, "", "2026-02-29", "2026-13-01", "2026-10-05T00:00:00Z", "2026-1-5"]) {
    assert.equal(parseCalendarDate(invalid), null);
  }
});

test("extracted purchase-date control preserves date and maturity presentation", () => {
  const html = render(PurchaseDateInput, { value: "2026-10-05", durationDays: 5, disabled: true, onChange: noop });
  assert.match(html, /aria-label="买入日"/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /2026 \/ 10 \/ 05/);
  assert.match(html, /按 5 天自动计算：10\/10 到期/);
  assert.match(html, /disabled=""/);
  const empty = render(PurchaseDateInput, { value: null, durationDays: 7, disabled: false, onChange: noop });
  assert.match(empty, /manual-date-trigger-empty/);
  assert.match(empty, /选择日期/);
  assert.match(empty, /填写后按 7 天自动计算到期日/);
});

const product = {
  id: "component-test", identityKey: "bitget-global:USDT:component-test", accountId: "bitget-global",
  exchange: "bitget", region: "global", asset: "USDT", name: "测试产品",
  productDataMode: "api", apiAccess: "authenticated", holdingDataMode: "api", productType: "flexible",
  source: { kind: "private", label: "API" }, rateCoverage: "complete",
  tiers: [{ id: "tier", min: 0, max: 100, apr: 8 }],
};
function renderRow(patch = {}, props = {}) {
  const rowProduct = { ...product, ...patch };
  return render(ProductRow, {
    product: rowProduct, baseProduct: rowProduct, holding: 20, holdingAvailable: true,
    editing: false, editable: false, saving: false, manualProduct: false,
    apiDeleteDisabled: false, changeEvents: [], onEventsRead: noop, onHoldingChange: noop,
    onOverrideChange: noop, onManualProductChange: noop, onDelete: noop, ...props,
  });
}

test("extracted product row retains known, zero and unknown holding presentation", () => {
  const known = renderRow();
  assert.equal((known.match(/<td/g) ?? []).length, 5);
  assert.match(known, /持仓 20\.00/);
  assert.match(known, /额度 100<\/span>/);
  assert.match(known, /还可放 80\.00<\/p>/);
  const zero = renderRow({}, { holding: 0 });
  assert.match(zero, /product-row-empty/);
  const unknown = renderRow({}, { holding: 0, holdingAvailable: false, holdingSyncState: "error" });
  assert.match(unknown, /持仓未获取/);
  assert.doesNotMatch(unknown, /product-row-empty|持仓 0\.00/);
});

test("a product from a platform this build does not know renders with its id and an initial", () => {
  const html = renderRow({ accountId: "new-exchange-global" });
  assert.match(html, />new-exchange-global<\/div>/);
  assert.match(html, /account-badge account-badge-unknown/);
  assert.match(html, />N<\/span>/);
  assert.doesNotMatch(html, /<img[^>]*account-badge/);
  assert.match(renderRow(), /<img class="account-badge"/);
});

test("extracted product row preserves cache timestamps and known capacity when APR is missing", () => {
  const cached = renderRow({ aprSource: "cache", aprFetchedAt: "2026-10-05T02:03:00.000Z" }, {
    holdingFallbackAt: "2026-10-04T01:02:00.000Z",
  });
  assert.ok(cached.includes(`年化利率沿用 ${formatSyncDateTime("2026-10-05T02:03:00.000Z")} 的缓存数据`));
  assert.ok(cached.includes(`持仓沿用 ${formatSyncDateTime("2026-10-04T01:02:00.000Z")} 的缓存数据`));
  const missingApr = renderRow({ rateCoverage: "unavailable", aprStatus: "unavailable" });
  assert.match(missingApr, /class="status-chip status-chip-muted">利率未获取<\/span>/);
  assert.match(missingApr, /额度 0–100/);
  assert.match(missingApr, /额度 100/);
  assert.doesNotMatch(missingApr, /8\.00%|0\.00%/);
});

test("extracted product row keeps API edits read-only and omits an empty manual-field divider", () => {
  const apiEdit = renderRow({}, { editing: true });
  assert.match(apiEdit, /holding-editor-readonly/);
  assert.match(apiEdit, /API 同步/);
  assert.doesNotMatch(apiEdit, /class="manual-fields"|holding-editor-editable/);
  const manualEdit = renderRow({
    productDataMode: "manual", apiAccess: undefined, holdingDataMode: "manual",
    source: { kind: "manual", label: "手动维护" },
  }, { editing: true, editable: true, manualProduct: true, saving: true });
  assert.match(manualEdit, /manual-identity-fields/);
  assert.match(manualEdit, /aria-label="平台"/);
  assert.match(manualEdit, /aria-label="产品类型"/);
  assert.match(manualEdit, /class="manual-fields"/);
  assert.match(manualEdit, /aria-label="年化利率"/);
  assert.match(manualEdit, /aria-label="额度"/);
  assert.match(manualEdit, /holding-editor-editable/);
  assert.doesNotMatch(manualEdit, /aria-label="锁定期限"|aria-label="活动期限"/);
});

test("product cache notes name fields and prefer their original times over the record time", () => {
  const fieldTime = "2026-10-12T02:03:00.000Z";
  const recordTime = "2026-10-12T03:41:00.000Z";
  for (const editing of [false, true]) {
    const html = renderRow({
      aprSource: "cache", aprFetchedAt: fieldTime,
      capacitySource: "cache", capacityFetchedAt: fieldTime,
    }, { rateFallbackAt: recordTime, editing });
    assert.ok(html.includes(`>年化利率、额度沿用 ${formatSyncDateTime(fieldTime)} 的缓存数据</p>`));
    assert.doesNotMatch(html, /产品信息沿用/);
    assert.ok(!html.includes(formatSyncDateTime(recordTime)));
  }
  const legacy = renderRow({}, { rateFallbackAt: recordTime });
  assert.ok(legacy.includes(`年化利率、额度沿用 ${formatSyncDateTime(recordTime)} 的缓存数据`));
  assert.doesNotMatch(legacy, /产品信息沿用/);
  const differentTimes = renderRow({
    aprSource: "cache", aprFetchedAt: fieldTime,
    capacitySource: "cache", capacityFetchedAt: "2026-10-12T02:04:00.000Z",
  }, { rateFallbackAt: recordTime });
  assert.ok(differentTimes.includes(`>年化利率沿用 ${formatSyncDateTime(fieldTime)} 的缓存数据；额度沿用 ${formatSyncDateTime("2026-10-12T02:04:00.000Z")} 的缓存数据</p>`));
  const missingApr = renderRow({ rateCoverage: "unavailable" }, { rateFallbackAt: recordTime });
  assert.doesNotMatch(missingApr, /年化利率沿用/);
  assert.match(missingApr, /额度沿用/);
  const missingCapacity = renderRow({ capacityStatus: "unavailable" }, { rateFallbackAt: recordTime });
  assert.match(missingCapacity, /年化利率沿用/);
  assert.doesNotMatch(missingCapacity, /额度沿用/);
});

test("a manually selected limited-flex term appears once and remains editable", () => {
  const limited = {
    productType: "flexible", productTypeStatus: "manual", manualKind: "limited", termDays: 180,
  };
  const readOnly = renderRow(limited);
  assert.equal((readOnly.match(/活动期限/g) ?? []).length, 1);
  assert.match(readOnly, /活动期限<\/span><span[^>]*>180 天<\/span>/);

  const editing = renderRow(limited, { editing: true });
  assert.match(editing, /aria-label="活动期限"/);
  assert.doesNotMatch(editing, /活动期限<\/span><span[^>]*>180 天<\/span>/);
});

test("hidden saved terms and dates do not render controls, warnings or lifecycle facts", () => {
  const settings = { apr: 8, firstTierLimit: 100, termDays: 180, purchaseDate: "2026-01-01" };
  for (const [manualProduct, productTypeStatus, manualKind] of [
    [true, undefined, "flexible"],
    [false, "manual", "flexible"],
    [false, "missing", undefined],
  ]) {
    for (const editing of [false, true]) {
      const html = renderRow({
        productDataMode: "manual", productType: "flexible", productTypeStatus, manualKind,
        termDays: 180, manualFields: { termDays: true },
      }, { editing, manualProduct, manualSettings: settings });
      assert.doesNotMatch(html, /锁定期限|活动期限|买入日期|买入日|已于|不参与收益计算/);
      assert.match(html, /8\.00%/);
    }
  }
});

test("an API-managed purchase date does not fall back to a hidden manual backup", () => {
  const html = renderRow({
    exchange: "binance", productType: "fixed", productTypeStatus: "known", termDays: 7,
  }, { manualSettings: { purchaseDate: "2026-01-01" } });
  assert.match(html, /买入日未获取/);
  assert.doesNotMatch(html, /已于|01\/08 到期/);
});

test("missing API terms keep known APR and holdings visible and read-only", () => {
  for (const editing of [false, true]) {
    const html = renderRow({ exchange: "binance", productType: "fixed", productTypeStatus: "known", minimumAmount: 0.005 }, { editing });
    assert.match(html, /锁定期限未获取，不参与收益计算/);
    assert.match(html, /8\.00%|8%/);
    assert.match(html, /持仓 20\.00/);
    assert.match(html, /还可申购 80\.00<\/p>/);
    assert.match(html, /最低申购.*?&lt;0\.01<\/span>/);
    assert.doesNotMatch(html, /aria-label="锁定期限"|aria-label="买入日"/);
  }
  const manualTerm = renderRow({ productType: "fixed", productTypeStatus: "manual", manualKind: "fixed" }, { editing: true });
  assert.match(manualTerm, /锁定期限待填写，不参与收益计算/);
  assert.match(manualTerm, /aria-label="锁定期限"/);
  assert.doesNotMatch(manualTerm, /锁定期限未获取/);
});

test("API maturity can be derived only from purchase timing matching the known holding", () => {
  const position = { productId: product.id, amount: 20, purchaseAt: "2026-10-01T00:00:00Z", source: "api" };
  const timing = { positions: [position], singlePosition: position, completePurchaseTiming: true };
  const fixed = { exchange: "binance", productType: "fixed", productTypeStatus: "known", termDays: 7 };
  const valid = renderRow(fixed, { holdingTiming: timing });
  assert.match(valid, /10\/08/);
  assert.doesNotMatch(valid, /买入日未获取/);
  const mismatch = renderRow(fixed, { holding: 30, holdingTiming: timing });
  assert.match(mismatch, /买入日未获取，不参与收益计算/);
  assert.doesNotMatch(mismatch, /10\/08/);
});

test("shared row presentation helpers retain their exact boundary and local-time behavior", () => {
  assert.equal(overflowFromFirstTier(product, 100), 0);
  assert.equal(overflowFromFirstTier(product, 105), 5);
  assert.equal(overflowFromFirstTier({ ...product, tiers: [{ ...product.tiers[0], max: null }] }, 105), 0);
  assert.equal(formatSyncDateTime("bad-date"), "bad-date");
  // Shown in the viewer's own time zone, so build the expectation from local date parts.
  const sample = new Date("2026-10-05T02:03:00.000Z");
  const two = (number) => String(number).padStart(2, "0");
  assert.equal(formatSyncDateTime(sample.toISOString()), `${two(sample.getMonth() + 1)}/${two(sample.getDate())} ${two(sample.getHours())}:${two(sample.getMinutes())}`);
});
