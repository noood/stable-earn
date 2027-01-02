import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moduleLoader } from "./helpers/load-ts.mjs";

const load = moduleLoader();
const { publicDemoProducts, publicDemoChangeEvents } = load("@/lib/public-demo");
const { catalogProductTemplates } = load("@/lib/catalog-templates");
const { localPrivateProductsPreview, localPrivateHoldingsPreview, localSyncScenarioPreview } = load("@/lib/local-preview");
const { createLocalProductHistoryPreviewLoader } = load("@/lib/product-history-preview");

test("private dashboard smoke data keeps demo, production compatibility, and preview fixtures separate", () => {
  assert.deepEqual(publicDemoProducts.map((product) => product.id), [
    "bn-g-usdt",
    "bg-usdt-simple",
    "by-g-usdt-short-fixed",
    "mexc-uk-usdt",
  ]);
  assert.equal(publicDemoChangeEvents.length, 2);
  assert.ok(publicDemoChangeEvents.every((event) => publicDemoProducts.some((product) => product.id === event.productId)));
  assert.deepEqual(publicDemoChangeEvents.map((event) => event.after), ["6.20%", "500 USDT"]);
  assert.deepEqual(catalogProductTemplates.map((product) => product.id), ["okx-usdt", "okx-usdc", "okx-btc"]);
  assert.ok(catalogProductTemplates.every((product) => product.productDataMode === "manual" && product.holdingDataMode === "api"));
});

test("private preview still contains the long-history and manual-field scenarios", () => {
  const preview = localPrivateProductsPreview(new Date("2026-10-03T00:00:00.000Z"));
  const previewIds = new Set(preview.products.map((product) => product.id));
  assert.ok(previewIds.has("okx-usdt"));
  assert.ok(previewIds.has("mexc-ph-usdt"));
  const bgw = preview.products.filter((product) => product.id === "preview-bgw-morph-usdc");
  assert.equal(bgw.length, 1);
  assert.equal(bgw[0].productDataMode, "manual");
  assert.equal(bgw[0].holdingDataMode, "api");
  assert.equal(preview.holdingUpdates[bgw[0].id], 123.45);
  assert.ok(preview.holdingSourceIds.includes(bgw[0].id));
  const okxProducts = preview.products.filter((product) => product.accountId === "okx-global");
  assert.deepEqual(okxProducts.map((product) => product.asset), ["USDT", "USDC", "BTC"]);
  assert.ok(okxProducts.every((product) => product.holdingDataMode === "api" && product.productTypeStatus === "missing"));
  assert.ok(preview.changeEvents.length >= 25);
  const holdingsPreview = localPrivateHoldingsPreview(new Date("2026-10-03T00:00:00.000Z"));
  assert.equal(holdingsPreview.found, true);
  assert.equal(holdingsPreview.overrides[bgw[0].id].apr, 6.72);
  assert.equal(holdingsPreview.overrides[bgw[0].id].firstTierUnlimited, true);
  assert.ok(holdingsPreview.manualProducts.some((product) => product.id === "manual-preview-fixed"));
});

test("API date preview replaces only two manual rows without changing the default fixtures", () => {
  const now = new Date("2026-10-06T10:00:00.000Z");
  const preview = localPrivateProductsPreview(now, true);
  const holdings = localPrivateHoldingsPreview(now, true);
  const missing = preview.holdingPositions.find((position) => position.productId === "preview-binance-date-missing");
  const derived = preview.holdingPositions.find((position) => position.productId === "preview-binance-date-derived");
  assert.equal(missing.amount, 40);
  assert.equal(missing.purchaseAt, undefined);
  assert.equal(missing.redeemAt, undefined);
  assert.equal(derived.purchaseAt, "2026-10-03T10:00:00.000Z");
  assert.equal(derived.redeemAt, undefined);
  assert.equal(holdings.manualProducts.length, 3);
  assert.ok(!holdings.manualProducts.some((product) => ["manual-preview-fixed", "manual-preview-limited"].includes(product.id)));
  assert.equal(localPrivateHoldingsPreview(now).manualProducts.length, 5);
  assert.ok(!localPrivateProductsPreview(now).products.some((product) => product.id === missing.productId));
});

test("ordinary private previews include Coinbase balances and Kraken APY quotes", () => {
  const now = new Date("2026-10-06T10:00:00.000Z");
  const preview = localPrivateProductsPreview(now);
  const holdings = localPrivateHoldingsPreview(now);
  const vaults = preview.products.filter((product) => product.exchange === "coinbase-lending");
  assert.deepEqual(vaults.map(({ productVariant }) => productVariant), ["Core", "High Yield"]);
  for (const vault of vaults) {
    assert.equal(vault.asset, "USDC");
    assert.ok(preview.holdingUpdates[vault.id] > 0);
    assert.equal(preview.holdingSyncStates[vault.id], "synced");
    assert.ok(holdings.overrides[vault.id].apr > 0);
  }
  const kraken = preview.products.filter((product) => product.exchange === "kraken");
  assert.deepEqual(kraken.map(({ asset, productType }) => [asset, productType]), [["USDT", "flexible"], ["USDC", "fixed"]]);
  assert.equal(kraken[0].tiers[0].apr.toFixed(2), "4.16");
  assert.equal(kraken[0].tiers[0].apy, 4.25);
  assert.equal(kraken[1].holdingRateStatus, "unverified");
  const sharedLimitPreview = localSyncScenarioPreview("coinbase-lending", now);
  assert.equal(sharedLimitPreview.products.filter((product) => product.exchange === "coinbase-lending").length, 2);
  assert.equal(sharedLimitPreview.holdingUpdates[vaults[0].id], 300_000_000_000);
});

test("the default Bybit fixed and Bitget previews retain APY alongside the displayed APR", () => {
  const { rateFromApy } = load("@/lib/rate-quote");
  const { products } = localPrivateProductsPreview(new Date("2026-10-06T10:00:00.000Z"));
  for (const id of ["by-g-usdt-short-fixed", "by-g-btc-3d", "bg-usdt-simple", "bg-usdt-promo", "bg-usdc"]) {
    const product = products.find((item) => item.id === id);
    assert.equal(product.rateUnit, "APY");
    for (const { apr, apy } of product.tiers) {
      assert.ok(Number.isFinite(apy));
      assert.ok(Math.abs(rateFromApy(apy).apr - apr) < 1e-9);
    }
  }
  for (const id of ["by-g-usdc", "by-eu-usdt", "bn-g-usdt", "preview-apr-six"]) {
    const product = products.find((item) => item.id === id);
    assert.equal(product.rateUnit, undefined);
    assert.ok(product.tiers.every(({ apy }) => apy === undefined));
  }
});

test("cache-pair preview marks APR and quota cached in the same displayed minute without changing defaults", () => {
  const now = new Date("2026-10-06T10:00:00.000Z");
  const preview = localPrivateProductsPreview(now, false, true);
  const product = preview.products.find((item) => item.id === "bn-g-usdt");
  assert.equal(product.aprSource, "cache");
  assert.equal(product.capacitySource, "cache");
  assert.equal(Date.parse(product.capacityFetchedAt) - Date.parse(product.aprFetchedAt), 40_000);
  assert.equal(new Date(product.capacityFetchedAt).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }), new Date(product.aprFetchedAt).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }));
  assert.equal(localPrivateProductsPreview(now).products.find((item) => item.id === "bn-g-usdt").aprSource, undefined);
});

test("local Bybit USDT history previews assign errors and pagination to three separate products", async () => {
  const loadPage = createLocalProductHistoryPreviewLoader();
  await assert.rejects(loadPage("by-g-usdt-short-fixed", null));
  const retriedInitialPage = await loadPage("by-g-usdt-short-fixed", null);
  assert.equal(retriedInitialPage.events.length, 3);
  assert.equal(retriedInitialPage.nextCursor, null);

  const firstPage = await loadPage("preview-apr-six", null);
  assert.equal(firstPage.events.length, 3);
  assert.equal(firstPage.nextCursor, "3");
  const secondPage = await loadPage("preview-apr-six", firstPage.nextCursor);
  assert.equal(secondPage.events.length, 3);
  assert.equal(secondPage.nextCursor, null);

  const moreFailureFirstPage = await loadPage("preview-below-threshold-held", null);
  assert.equal(moreFailureFirstPage.events.length, 3);
  await assert.rejects(loadPage("preview-below-threshold-held", moreFailureFirstPage.nextCursor));
  const retriedMorePage = await loadPage("preview-below-threshold-held", moreFailureFirstPage.nextCursor);
  assert.equal(retriedMorePage.events.length, 3);
  assert.equal(retriedMorePage.nextCursor, null);
});

test("private route serves a static shell and keeps account data client-loaded", () => {
  const privatePage = readFileSync(new URL("../app/private/page.tsx", import.meta.url), "utf8");
  const privateClient = readFileSync(new URL("../app/private/private-dashboard-client.tsx", import.meta.url), "utf8");
  const dashboardSkeleton = readFileSync(new URL("../app/components/dashboard/dashboard-skeleton.tsx", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../app/components/dashboard/dashboard.tsx", import.meta.url), "utf8");
  const history = readFileSync(new URL("../app/components/product-history.tsx", import.meta.url), "utf8");
  const apiSettings = readFileSync(new URL("../app/components/api-settings.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(privatePage, /dynamic = "force-static"/);
  assert.match(privatePage, /import startupAssetManifest from "virtual:stable-earn\/startup-assets"/);
  assert.match(privatePage, /<PrivateDashboardClient assetManifest=\{startupAssetManifest\} \/>/);
  assert.doesNotMatch(privatePage, /searchParams|<Dashboard/);
  assert.doesNotMatch(privateClient, /virtual:stable-earn\/startup-assets/);
  assert.doesNotMatch(privateClient, /from ["']next\/dynamic["']/);
  assert.ok(privateClient.indexOf('const loading = import("@/app/components/dashboard/dashboard")') < privateClient.indexOf("export default function PrivateDashboardClient"));
  assert.match(privateClient, /typeof window === "undefined" \|\| simulateModuleFailure/);
  assert.match(privateClient, /if \(!active\) return/);
  assert.match(privateClient, /if \("failed" in result\) setModuleError\(true\)/);
  assert.doesNotMatch(privateClient, /onRetry|retryLocalModulePreview/);
  assert.doesNotMatch(privateClient, /正在加载个人数据/);
  assert.match(privateClient, /DashboardModuleFailure/);
  assert.doesNotMatch(dashboardSkeleton, /note="加载失败"/);
  assert.doesNotMatch(dashboardSkeleton, /持仓信息加载失败/);
  assert.doesNotMatch(dashboardSkeleton, /onRetry|>重试</);
  assert.match(privateClient, /moduleScenario.*error/);
  assert.match(privateClient, /process\.env\.NODE_ENV === "development"/);
  assert.match(dashboardSkeleton, /DashboardMetricsSkeleton/);
  assert.match(dashboardSkeleton, /ProductTableSkeletonRows/);
  assert.match(dashboardSkeleton, /aria-busy="true"/);
  assert.match(dashboard, /initialLoading \? <DashboardMetricsSkeleton asset=\{asset\} \/>/);
  assert.match(dashboard, /initialLoading \? <ProductTableSkeletonRows \/>/);
  assert.match(privateClient, /localPreview=\{process\.env\.NODE_ENV === "development"\}/);
  assert.match(dashboard, /useState\(\(\) => isDemo \? publicDemoProducts : \[\]\)/);
  assert.match(dashboard, /isHistoryPreviewProduct/);
  assert.match(dashboard, /readOnlyHistoryPreview=\{isHistoryPreviewProduct\}/);
  assert.match(history, /product-history-loading/);
  assert.match(history, /requestedRevisionRef/);
  assert.match(history, /mergeProductHistoryEvents/);
  assert.match(history, /historyLoading \? "加载中…"/);
  assert.doesNotMatch(history, /product-history-loading-more/);
  assert.match(history, /暂无变更记录/);
  assert.ok(apiSettings.indexOf('<SectionIntro title="配置 API"') < apiSettings.indexOf('<SectionIntro title="API 检测"'));
  assert.match(styles, /\.modal-body\s*\{[^}]*overscroll-behavior:\s*contain/s);
  assert.match(history, /className="[^"]*\banchored-popover\b/);
  assert.match(styles, /\.anchored-popover\s*\{[^}]*overscroll-behavior:\s*contain/s);
  assert.match(dashboard, /const emptyHoldings: HoldingMap = \{\};/);
});

test("first-stage loading and failure retain the selected asset in metric labels and holdings title", () => {
  const dashboardStates = load("@/app/components/dashboard/dashboard-skeleton");

  for (const asset of ["USDT", "BTC"]) {
    const html = renderToStaticMarkup(React.createElement(dashboardStates.DashboardModuleFailure, { asset }));
    assert.ok(html.includes(`总持仓 · ${asset}`));
    assert.ok(html.includes(`预计每日收益 · ${asset}`));
    assert.ok(html.includes(`${asset} 持仓`));
  }

  const loading = renderToStaticMarkup(React.createElement(dashboardStates.DashboardModuleSkeleton, { asset: "USDT" }));
  assert.ok(loading.includes(">USDT 持仓</h2>"));
  assert.doesNotMatch(loading, /skeleton-table-title/);

  const unknownLoading = renderToStaticMarkup(React.createElement(dashboardStates.DashboardModuleSkeleton));
  assert.match(unknownLoading, /skeleton-block skeleton-table-title/);

  const generic = renderToStaticMarkup(React.createElement(dashboardStates.DashboardModuleFailure));
  assert.ok(generic.includes(">总持仓<"));
  assert.ok(generic.includes(">预计每日收益<"));
  assert.ok(generic.includes(">持仓<"));
  assert.match(generic, /class="empty-product-state"[^>]*><svg class="brand-illustration brand-illustration-failure"/);
  assert.match(generic, /<\/svg><p[^>]*><span class="text-danger">页面加载失败，<\/span><button[^>]*class="[^"]*button-text[^"]*"[^>]*>请刷新页面<\/button>。<\/p>/);
});

test("remote product history does not show an empty result before its first page resolves", () => {
  const history = readFileSync(new URL("../app/components/product-history.tsx", import.meta.url), "utf8");
  assert.match(history, /initialHistoryLoadComplete/);
  assert.match(history, /className="product-history-state"/);
  assert.match(history, /loadPage && !initialHistoryLoadComplete\s*\?\s*null/);
  assert.match(history, /if \(cursor === null\) setInitialHistoryLoadComplete\(true\)/);
  assert.match(history, /loadedRevision !== eventsRevision/);
});
