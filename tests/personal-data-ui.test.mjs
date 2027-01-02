import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moduleLoader } from "./helpers/load-ts.mjs";

const source = ts.createSourceFile("dashboard.tsx", readFileSync(new URL("../app/components/dashboard/dashboard.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const parts = {};
const declarations = {};
let metricValuesSource;
let renderMetricsSource;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "renderMetrics") renderMetricsSource = node.getText(source);
  if (ts.isVariableDeclaration(node) && ["refreshAction", "noticeFailure", "updateFailed"].includes(node.name.getText(source))) {
    declarations[node.name.getText(source)] = node.initializer.getText(source);
  }
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === "metricValues") {
    metricValuesSource = node.initializer.getText(source);
  }
  if (ts.isJsxElement(node)) {
    if (node.openingElement.tagName.getText(source) === "MetricsPanel") parts.metrics = node.getText(source);
    if (node.openingElement.tagName.getText(source) === "DashboardSyncNotice") parts.notice = node.getText(source);
    if (node.openingElement.tagName.getText(source) === "DashboardProductTableSection") {
      const rows = node.children.find((child) => ts.isJsxExpression(child));
      if (rows?.expression) parts.body = rows.expression.getText(source);
    }
  }
  ts.forEachChild(node, visit);
}
const dashboard = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "Dashboard");
assert.ok(dashboard);
visit(dashboard);
assert.deepEqual(Object.keys(parts).sort(), ["body", "metrics", "notice"]);
const load = moduleLoader();
const ui = load("@/app/components/ui");
const { DashboardSyncNotice, FailureMessage, ProductTableEmptyState, remainingHighYieldLabel } = load("@/app/components/dashboard/dashboard-frame");
const { DashboardMetricsSkeleton, metricDescriptions, metricLabels } = load("@/app/components/dashboard/dashboard-skeleton");
const { dashboardReadState, noticeFailureText, serverReadFailureMessage, wholeSyncFailureSummary } = load("@/lib/sync-notice");
const { apyConversionDescription } = load("@/lib/rate-quote");
function render(part, overrides = {}) {
  const props = {
    ...ui, dataBlocked: true, initialLoading: false, updating: false, isDemo: false, asset: "USDT", serverReadFailureMessage,
    totalHolding: 100, portfolioApr: 8, annualEarn: 8, hasApy: false,
    bestProduct: { accountId: "test", rateCoverage: "complete", tiers: [{ min: 0, max: 100, apr: 10 }] }, highYieldLeft: 50, tierOneOverflow: 20,
    formatAmount: (value) => value.toFixed(2), highestProductApr: () => 10, accountName: () => "Test Exchange",
    assetProducts: [], productThreshold: 6,
    DashboardMetricsSkeleton, metricDescriptions, metricLabels, DashboardSyncNotice, FailureMessage, ProductTableEmptyState, remainingHighYieldLabel,
    noticeFailureText, wholeSyncFailureSummary, failureSummary: "", scheduledFailureLabel: "",
    ProductTableSkeletonRows: () => null,
    metricMotion: () => undefined, apyConversionDescription,
    refreshDisabled: false, handleManualRefresh() {},
    thresholdPending: false, thresholdNotApplied: false,
    ...overrides,
  };
  props.scheduledRefreshFailed ??= false;
  props.hasSyncFailure ??= false;
  props.uniqueMissingApiFieldNotices ??= [];
  props.hasTopNotice ??= props.hasSyncFailure || props.uniqueMissingApiFieldNotices.length > 0;
  props.showSyncFailureRefresh ??= !props.updating && (props.hasTopNotice || props.scheduledRefreshFailed || props.thresholdNotApplied);
  const metrics = part === "metrics" ? `const metricValues = ${metricValuesSource}; ${renderMetricsSource}` : "";
  const body = part === "metrics" ? "renderMetrics()" : parts[part];
  const setup = Object.entries(declarations).map(([name, initializer]) => `const ${name} = ${initializer};`).join(" ");
  const code = ts.transpileModule(`${setup} ${metrics} return (${body});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  return renderToStaticMarkup(new Function("React", ...Object.keys(props), code)(React, ...Object.values(props)));
}

test("personal read failure keeps six metric cards with missing values instead of misleading results", () => {
  const html = render("metrics");
  assert.equal((html.match(/class="metric-value[^\"]*">—<\/p>/g) ?? []).length, 6);
  assert.match(html, /metric-item-highlight/);
  for (const label of ["总持仓", "组合有效利率", "预计每日收益", "最佳年化利率", "剩余高息额度", "超出高息额度"]) assert.ok(html.includes(label));
  assert.doesNotMatch(html, /个持仓产品|暂无产品|未超出首档|已进入次档|Test Exchange|text-danger|尚未加载|skeleton/);
});

test("a complete API response can still name a product with missing APR in the top notice", () => {
  const html = render("notice", {
    dataBlocked: false, updating: false, hasSyncFailure: false,
    currentDataSummary: "当前数据截至 10/06 13:02，",
    uniqueMissingApiFieldNotices: ["Bitget USDT 活期理财 年化利率未获取"],
    openingLoading: false, loading: false, refreshingExchange: false,
    manualRefreshCooling: false, handleManualRefresh() {},
  });
  assert.match(html, /Bitget USDT 活期理财 年化利率未获取/);
  assert.match(html, /data-icon="bell"/);
  assert.match(html, /button-text-inline-action/);
  assert.doesNotMatch(html, /部分数据未返回|API 暂不可用/);
});

test("personal read error notice provides an inline data retry", () => {
  const html = render("notice");
  assert.match(html, /data-icon="bell"/);
  assert.match(html, /<span class="text-danger">服务器读取失败，<\/span><button\b[^>]*button-text-inline-action[^>]*>请手动刷新<\/button>。/);
});

test("the table shows read and whole-update failures, and otherwise the ordinary empty state", () => {
  const failed = render("body");
  assert.match(failed, /colSpan="5"|colspan="5"/);
  assert.match(failed, /class="empty-product-state"/);
  assert.match(failed, /brand-illustration-failure/);
  assert.match(failed, /服务器读取失败，<\/span><button\b[^>]*>请手动刷新<\/button>。/);
  const updateFailed = render("body", { dataBlocked: false, hasSyncFailure: true, failureSummary: wholeSyncFailureSummary });
  assert.match(updateFailed, /brand-illustration-failure/);
  assert.match(updateFailed, /数据更新失败，<\/span><button\b[^>]*>请手动刷新<\/button>。/);
  for (const overrides of [{}, { hasSyncFailure: true, failureSummary: "Bitget API 暂不可用" }]) {
    const empty = render("body", { dataBlocked: false, ...overrides });
    assert.match(empty, /class="brand-illustration"/);
    assert.match(empty, /高息理财尚未出现<\/p>/);
    assert.doesNotMatch(empty, /失败|<button/);
  }
});

test("loading retains skeletons and loaded metrics retain actual values", () => {
  const loading = render("metrics", { dataBlocked: false, initialLoading: true });
  assert.equal((loading.match(/skeleton-value/g) ?? []).length, 6);
  assert.doesNotMatch(loading, /skeleton-note|metric-note/);
  const loaded = render("metrics", { dataBlocked: false });
  assert.match(loaded, /100\.00/);
  assert.doesNotMatch(loaded, /个持仓产品|已进入次档|未超出首档/);
  assert.match(loaded, />最佳年化利率<\/p><div class="metric-value-row"><p[^>]*>10\.00%<\/p><span[^>]*>Test Exchange<\/span>/);
  assert.match(loaded, /metric-value type-metric text-danger/);
  const noBest = render("metrics", { dataBlocked: false, bestProduct: null });
  assert.match(noBest, />最佳年化利率<\/p><p class="metric-value[^"]*">—<\/p>/);
  assert.doesNotMatch(noBest, /metric-value-detail|Test Exchange/);
});

test("updating shows the spinner and hides previous failures and timestamps", () => {
  for (const lastUpdated of [null, "2026-09-08T02:36:00Z"]) {
    const html = render("notice", {
      dataBlocked: false, updating: true, historyAvailable: Boolean(lastUpdated), lastUpdated, loading: true,
      currentDataSummary: "", hasSyncFailure: true, failureSummary: serverReadFailureMessage,
      uniqueMissingApiFieldNotices: ["首档额度未获取"],
    });
    assert.match(html, /text-secondary|text-muted/);
    assert.match(html, /data-icon="loading"/);
    assert.doesNotMatch(html, /暂无成功数据|text-danger|服务器读取失败/);
    assert.ok(html.includes("今日数据正在更新中..."));
    assert.doesNotMatch(html, /当前数据截至 09\/08 10:36/);
  }
});

test("the public demo notice shows a bell and only the login word is actionable", () => {
  const html = render("notice", {
    isDemo: true, dataBlocked: false, openPrivateDashboard() {},
  });
  assert.match(html, /data-icon="bell"/);
  assert.match(html, /<p\b[^>]*>以下均为演示数据，<button\b[^>]*class="[^"]*\bbutton-text\b[^"]*"[^>]*>登录<\/button>可同步私人数据。<\/p>/);
  assert.equal((html.match(/<button\b/g) ?? []).length, 1);
  assert.doesNotMatch(html, /text-danger|role="alert"/);
});

test("a threshold that could not be applied replaces only the whole-failure copy", () => {
  const notice = { dataBlocked: false, currentDataSummary: "当前数据截至 10/06 13:02，", thresholdPending: true, thresholdNotApplied: true };
  const whole = render("notice", { ...notice, hasSyncFailure: true, failureSummary: wholeSyncFailureSummary });
  assert.match(whole, /<span class="text-danger">新的利率门槛未生效<\/span>。<button\b[^>]*>请手动刷新<\/button>。/);
  assert.match(whole, /data-icon="bell"/);
  assert.doesNotMatch(whole, /本次产品和持仓数据更新失败/);
  assert.equal((whole.match(/<button\b/g) ?? []).length, 1);
  const platform = render("notice", {
    ...notice, hasSyncFailure: true, failureSummary: "Bitget API 暂不可用",
    uniqueMissingApiFieldNotices: ["OKX USDT 活期理财 额度未获取"],
  });
  assert.match(platform, />新的利率门槛未生效，Bitget API 暂不可用，OKX USDT 活期理财 额度未获取<\/span>/);
  assert.match(render("notice", notice), />新的利率门槛未生效<\/span>。<button/);
  const applying = render("notice", { ...notice, updating: true, thresholdNotApplied: false, currentDataSummary: "" });
  assert.match(applying, /新的利率门槛正在生效，数据即将更新\.\.\./);
  assert.doesNotMatch(applying, /<button|text-danger/);
});

test("an overdue scheduled refresh shows the bell and offers an inline retry", () => {
  const html = render("notice", {
    dataBlocked: false, updating: false, currentDataSummary: "", scheduledRefreshFailed: true,
    scheduledFailureLabel: "定时更新失败，下次更新将重试",
  });
  assert.match(html, /定时更新失败，下次更新将重试/);
  assert.match(html, /data-icon="bell"/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /role="alert"/);
  assert.match(html, /button-text-inline-action[^>]*>请手动刷新<\/button>/);
});

test("page read errors override exchange warnings and dates", () => {
  for (const dataBlocked of [true, false]) {
    const html = render("notice", {
      dataBlocked, updating: false, loading: false, hasSyncFailure: true,
      currentDataSummary: "当前数据截至 09/08 11:09，", failureSummary: "Bitget API 暂不可用",
      openingLoading: false, refreshingExchange: false, manualRefreshCooling: false, handleManualRefresh() {},
    });
    assert.match(html, /text-danger/);
    assert.match(html, /data-icon="bell"/);
    if (dataBlocked) assert.doesNotMatch(html, /当前数据截至|Bitget/);
    else {
      assert.match(html, /Bitget API 暂不可用/);
      assert.match(html, /当前数据截至 09\/08 11:09，/);
      assert.match(html, /<span class="[^"]*text-danger[^"]*">Bitget API 暂不可用<\/span>/);
      assert.match(html, /。<button[^>]*button-text-inline-action[^>]*>请手动刷新<\/button>。/);
      assert.doesNotMatch(html, /下次更新将重试/);
    }
  }
});

test("an active refresh shows the loading icon and hides the inline retry", () => {
  const inFlight = render("notice", { dataBlocked: false, updating: true, hasSyncFailure: true, currentDataSummary: "" });
  assert.doesNotMatch(inFlight, /<button/);
  assert.match(inFlight, /data-icon="loading"/);
  assert.match(inFlight, /今日数据正在更新中\.\.\./);

  const succeeded = render("notice", { dataBlocked: false, updating: false, currentDataSummary: "" });
  assert.doesNotMatch(succeeded, /<button/);
  assert.match(succeeded, /data-icon="clock"/);

  const failed = render("notice", { dataBlocked: false, updating: false, hasSyncFailure: true, currentDataSummary: "", failureSummary: "同步失败" });
  assert.match(failed, /button-text-inline-action[^>]*>请手动刷新<\/button>/);
});

const complete = { isDemo: false, opening: false, requesting: false, backgroundUpdating: false,
  personalReady: true, personalError: false, productReady: true, productReadFailed: false,
  lastUpdated: "2026-09-08T03:09:00Z" };

test("all combinations of read failures use untimed loading then the same blocked result", () => {
  for (const personalError of [false, true]) for (const productReadFailed of [false, true]) {
    if (!personalError && !productReadFailed) continue;
    const input = { ...complete, personalError, productReadFailed };
    const pending = dashboardReadState({ ...input, opening: true });
    assert.equal(pending.historyAvailable, false);
    assert.equal(pending.initialLoading, true);
    assert.equal(pending.dataBlocked, false);
    const html = render("notice", { ...pending, currentDataSummary: "" });
    assert.match(html, /今日数据正在更新中\.\.\./);
    assert.doesNotMatch(html, /服务器读取失败|当前数据截至/);
    const ended = dashboardReadState(input);
    assert.equal(ended.dataBlocked, true);
    assert.equal(ended.canEdit, false);
    assert.equal(ended.initialLoading, false);
    assert.match(render("notice", ended), /服务器读取失败/);
    assert.equal((render("metrics", ended).match(/class="metric-value[^\"]*">—<\/p>/g) ?? []).length, 6);
    assert.match(render("body", ended), /服务器读取失败/);
  }
});

test("complete history stays visible through loading and becomes editable after completion", () => {
  for (const patch of [{ opening: true }, { requesting: true }, { backgroundUpdating: true }]) {
    const state = dashboardReadState({ ...complete, ...patch });
    assert.equal(state.updating, true);
    assert.equal(state.historyAvailable, true);
    assert.equal(state.initialLoading, false);
    assert.equal(state.canEdit, false);
  }
  assert.equal(dashboardReadState(complete).canEdit, true);
  const empty = dashboardReadState({ ...complete, lastUpdated: null });
  assert.equal(empty.dataBlocked, false); // Confirmed empty is not a failed read.
  assert.equal(empty.initialLoading, false);
});
