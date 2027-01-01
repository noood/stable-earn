"use client";

import type { ReactNode } from "react";
import { ProductHistory, type ProductHistoryPage } from "@/app/components/product-history";
import { InfoTooltip } from "@/app/components/info-tooltip";
import { AccountBadge, HoldingSummary, ProductAprChip, TableCell } from "@/app/components/ui";
import { HoldingInput, InlineSelect, ManualAprInput, ManualLimitInput, ManualTermInput } from "@/app/components/dashboard/product-inputs";
import { PurchaseDateInput, parseCalendarDate } from "@/app/components/dashboard/purchase-date-input";
import { formatAmount, type Account, type HoldingPosition, type HoldingSyncState, type Product, type ProductChangeEvent, type ProductHistorySummary, type ProductKind } from "@/lib/domain";
import { dateOnlyFromTimestamp, formatShortDate, manualFirstTierIsUnlimited, productNeedsManualApr, productNeedsManualLimit, productNeedsManualTerm, productNeedsManualType, productNeedsManualPurchaseDate, productTermDays, productTermStatus, productTypeIsResolved, type ProductOverride } from "@/lib/product-overrides";
import { holdingSyncNote, productCapacityIsIncomplete, productInformationIssues, productInformationNote, type ProductInformationIssue } from "@/lib/product-status";
import { apiFieldCapability } from "@/lib/api-capabilities";
import { effectiveAprText, formatFirstTierAmount, overflowRateText, rateHeadlineFor } from "@/lib/product-rate-presentation";
import { formatSyncDateTime } from "@/app/components/format-date-time";
import { accounts } from "@/lib/seed-data";
import { hasCompletePurchaseTiming, type HoldingTiming } from "@/lib/holding-timing";
import { displayProductKind, productKindLabel } from "@/lib/product-kind";
import { COINBASE_LENDING_ACCOUNT_ID, COINBASE_LENDING_SHARED_LIMIT } from "@/lib/coinbase-lending-config";
import { platformProductName } from "@/lib/platform-display";

type AccountIdentity = Pick<Account, "name" | "logo">;
export type ManualProductPatch = { accountId?: string; manualKind?: Product["manualKind"]; termDays?: number };
const productKindOptions = (["flexible", "fixed", "limited"] as const)
  .map((value) => ({ value, label: productKindLabel(value) }));

export function ProductRow({ product, productThreshold, baseProduct, manualSettings, holdingTiming, holding, holdingAvailable, holdingSyncState, editing, editable, saving, manualProduct, typeSelectionAvailable = false, apiDeleteDisabled, apiDeleteDisabledReason, rateFallbackAt, holdingFallbackAt, highlightStep, changeEvents, historySummary, loadHistoryPage, readOnlyHistoryPreview = false, onEventsRead, onHoldingChange, onOverrideChange, onManualProductChange, onDelete }: { product: Product; productThreshold: number; baseProduct: Product; manualSettings?: ProductOverride; holdingTiming?: HoldingTiming; holding: number; holdingAvailable: boolean; holdingSyncState?: HoldingSyncState; editing: boolean; editable: boolean; saving: boolean; manualProduct: boolean; typeSelectionAvailable?: boolean; apiDeleteDisabled: boolean; apiDeleteDisabledReason?: string; rateFallbackAt?: string; holdingFallbackAt?: string; highlightStep?: number; changeEvents: ProductChangeEvent[]; historySummary?: ProductHistorySummary; loadHistoryPage?: (cursor: string | null) => Promise<ProductHistoryPage>; readOnlyHistoryPreview?: boolean; onEventsRead: (readAt: string, eventIds: string[], summary?: ProductHistorySummary) => void; onHoldingChange: (value: number) => void; onOverrideChange: (patch: Partial<ProductOverride>) => void; onManualProductChange: (patch: ManualProductPatch) => void; onDelete: () => void }) {
  // A product from a platform this build does not list yet still renders, named by its id.
  const account: AccountIdentity = accounts.find((item) => item.id === product.accountId) ?? { name: product.accountId, logo: "" };
  const hasApiTiming = hasCompletePurchaseTiming(holdingTiming, holding);
  const productInfoIssues = productInformationIssues(product, manualSettings, hasApiTiming, holdingAvailable && holding > 0);
  const effectiveApr = effectiveAprText(product, holding, holdingAvailable && productInfoIssues.length === 0);
  const selectedKind = displayProductKind(product);
  return (
    <tr data-product-row-id={product.id} className={`product-row ${!editing && holdingAvailable && holding <= 0 ? "product-row-empty" : ""}`}>
      <TableCell>
        {editing && manualProduct
          ? <ManualProductIdentityEditor product={baseProduct} account={account} disabled={saving} onChange={onManualProductChange} onDelete={onDelete} />
          : <div className="flex items-center gap-3"><AccountBadge account={account} /><div className="min-w-0"><div className="type-body font-semibold">{platformProductName(account.name, product.productVariant)}</div>{editing && productNeedsManualType(baseProduct) && typeSelectionAvailable
            ? <InlineSelect className={`inline-select-trigger-secondary ${selectedKind ? "" : "text-danger font-semibold"}`} ariaLabel="产品类型" value={selectedKind ?? ""} emptyValueLabel={productKindLabel()} options={productKindOptions} disabled={saving} onChange={(value) => onOverrideChange({ manualKind: value as ProductKind })} />
            : <div className={`type-caption mt-0.5 max-w-[220px] whitespace-normal break-words ${selectedKind ? "text-muted" : "text-danger font-semibold"}`}>{productKindLabel(selectedKind)}</div>}{editing && !manualProduct && <button type="button" className="manual-product-delete text-danger type-caption" disabled={saving || apiDeleteDisabled} title={apiDeleteDisabledReason} onClick={onDelete}>移除产品</button>}</div></div>}
      </TableCell>
      <TableCell><ProductTierSummary product={product} productThreshold={productThreshold} baseProduct={baseProduct} manualSettings={manualSettings} holdingTiming={holdingTiming} holding={holding} rateFallbackAt={rateFallbackAt} editor={editing ? { saving, manualProduct, onOverrideChange, onManualProductChange } : undefined} /></TableCell>
      <TableCell><ProductHolding product={product} account={account} holding={holding} holdingAvailable={holdingAvailable} holdingSyncState={holdingSyncState} editing={editing} editable={editable} saving={saving} holdingFallbackAt={holdingFallbackAt} productInfoIssues={productInfoIssues} onHoldingChange={onHoldingChange} /></TableCell>
      <TableCell className="type-body font-semibold tabular-nums">{effectiveApr ?? <span className="text-subtle font-normal">—</span>}</TableCell>
      <TableCell className="product-history-cell"><ProductHistory productId={product.id} events={changeEvents} summary={historySummary} loadPage={loadHistoryPage} onEventsRead={onEventsRead} readOnlyPreview={readOnlyHistoryPreview} highlightStep={highlightStep} /></TableCell>
    </tr>
  );
}

function ManualProductIdentityEditor({ product, account, disabled, onChange, onDelete }: { product: Product; account: AccountIdentity; disabled: boolean; onChange: (patch: ManualProductPatch) => void; onDelete: () => void }) {
  return <div className="flex items-center gap-3"><AccountBadge account={account} /><div className="manual-identity-fields min-w-0 flex-1"><InlineSelect className="inline-select-trigger-primary" ariaLabel="平台" value={product.accountId} options={accounts.filter((item) => item.exchange !== "bitget-wallet" && item.exchange !== "coinbase-lending").map((item) => ({ value: item.id, label: item.name }))} disabled={disabled} onChange={(accountId) => onChange({ accountId })} /><InlineSelect className="inline-select-trigger-secondary" ariaLabel="产品类型" value={product.manualKind ?? "flexible"} options={productKindOptions} disabled={disabled} onChange={(manualKind) => onChange({ manualKind: manualKind as Product["manualKind"] })} /><button type="button" className="manual-product-delete text-danger type-caption" disabled={disabled} onClick={onDelete}>移除产品</button></div></div>;
}

export function ProductTierSummary({ product, productThreshold, baseProduct = product, manualSettings, holdingTiming, holding, rateFallbackAt, editor }: {
  product: Product;
  productThreshold: number;
  baseProduct?: Product;
  manualSettings?: ProductOverride;
  holdingTiming?: HoldingTiming;
  holding: number;
  rateFallbackAt?: string;
  editor?: {
    saving: boolean;
    manualProduct: boolean;
    onOverrideChange: (patch: Partial<ProductOverride>) => void;
    onManualProductChange: (patch: ManualProductPatch) => void;
  };
}) {
  const manualApr = productNeedsManualApr(baseProduct);
  const manualLimit = productNeedsManualLimit(baseProduct);
  const manualTerm = productNeedsManualTerm(product);
  // Historical manual catalog rows may omit manualKind. Treat an omitted
  // kind as flexible, matching the editor's default, instead of showing a
  // fixed-term input for every old flexible product.
  const manualKind = baseProduct.manualKind ?? "flexible";
  const manualTermLabel = product.manualKind === "limited" ? "活动期限" : product.productType === "fixed" ? "锁定期限" : "活动期限";
  const manualProductTerm = editor?.manualProduct && manualKind !== "flexible";
  const fixedFacts = productTypeIsResolved(product) && (product.productType === "fixed" || product.manualKind === "limited")
    ? fixedProductFacts(product).filter(([label]) => !manualTerm || (label !== "活动期限" && label !== "锁定期限"))
    : [];
  const qualificationFact = product.eligibilityRequired ? qualificationLabel(product) : null;
  const durationDays = productTermDays(product);
  const apiManaged = baseProduct.productDataMode === "api";
  const holdingPosition = holdingTiming?.singlePosition;
  const hasApiTiming = hasCompletePurchaseTiming(holdingTiming, holding);
  const apiTiming = (hasApiTiming || holding <= 0) && holdingPosition && (holdingPosition.purchaseAt || holdingPosition.redeemAt) ? holdingPosition : undefined;
  const apiPurchaseDate = apiTiming?.purchaseAt ? dateOnlyFromTimestamp(apiTiming.purchaseAt) : null;
  const apiDateSupported = apiManaged && apiFieldCapability(product, "purchaseAt") === "supported";
  const showManualPurchaseDate = productNeedsManualPurchaseDate(product);
  const showManualFields = manualApr || manualLimit || manualTerm || manualProductTerm || showManualPurchaseDate;
  const multipleApiPositions = apiDateSupported && (holdingTiming?.positions.length ?? 0) > 1;
  const termStatus = showManualPurchaseDate ? productTermStatus(product, manualSettings?.purchaseDate) : null;
  const productInfoIssues = productInformationIssues(product, manualSettings, hasApiTiming, holding > 0);
  const rateHeadline = rateHeadlineFor(product, apiManaged);
  const quotaLabel = product.accountId === COINBASE_LENDING_ACCOUNT_ID
    ? <InfoTooltip trigger="text" label={`首档 0–${formatFirstTierAmount(COINBASE_LENDING_SHARED_LIMIT)}`}>
        {`Coinbase Lending 的所有金库共享 ${formatFirstTierAmount(COINBASE_LENDING_SHARED_LIMIT / 10_000)} 万 USDC 出借额度。`}
      </InfoTooltip>
    : rateHeadline.label;
  const aprCacheAt = product.aprSource === "cache" ? product.aprFetchedAt ?? rateFallbackAt : rateFallbackAt;
  const capacityCacheAt = product.capacitySource === "cache" ? product.capacityFetchedAt ?? rateFallbackAt : rateFallbackAt;
  const cacheFieldsByTime = new Map<string, string[]>();
  const addCacheField = (field: string, fetchedAt: string | undefined) => {
    if (!fetchedAt) return;
    const displayedTime = formatSyncDateTime(fetchedAt);
    cacheFieldsByTime.set(displayedTime, [...(cacheFieldsByTime.get(displayedTime) ?? []), field]);
  };
  if (rateHeadline.apr !== undefined) {
    addCacheField(product.rateUnit ?? "APR", aprCacheAt);
  }
  if (product.capacityStatus !== "unavailable" && !productCapacityIsIncomplete(product, productInfoIssues)) {
    addCacheField("额度", capacityCacheAt);
  }
  const cacheNotes = [...cacheFieldsByTime].map(([displayedTime, fields]) => fields.length === 1
    ? `${fields[0]} 沿用 ${displayedTime} 的缓存数据`
    : `${fields.join("、")}沿用 ${displayedTime} 的缓存数据`);
  const sourceText = cacheNotes.length > 0
    ? cacheNotes.join("；")
    : productInfoIssues.length === 0 && apiManaged && editor ? "API 同步" : "";
  const termStatusText: ReactNode = multipleApiPositions
    ? hasApiTiming ? "各笔到期日请在交易所查看" : "到期日未获取"
    : apiTiming
    ? apiTermLifecycleText(product, apiTiming)
    : termStatus
      ? termStatus.remainingDays > 0
        ? <>预计 {formatShortDate(termStatus.maturityDate)} 到期</>
        : <>已于 {formatShortDate(termStatus.maturityDate)} 到期</>
      : "";
  const incompleteText = productInfoIssues.length > 0 ? productInformationNote(productInfoIssues) : "";
  const lifecycleDate = apiDateSupported ? apiPurchaseDate : manualSettings?.purchaseDate ?? null;
  const lifecycleDateLabel = multipleApiPositions
    ? hasApiTiming ? "多笔持仓" : "部分未获取"
    : lifecycleDate
    ? formatFactDate(lifecycleDate)
    : apiDateSupported ? "未获取" : "待填写";
  const showLifecycleFact = Boolean(durationDays) && (!editor || (apiManaged && apiDateSupported));
  const apiMaturity = apiTiming
    ? apiTiming.redeemAt
      ?? (apiTiming.purchaseAt && durationDays ? new Date(Date.parse(apiTiming.purchaseAt) + durationDays * 24 * 60 * 60 * 1000).toISOString() : undefined)
    : undefined;
  const lifecycleStatusWarning = apiMaturity
    ? apiMaturityIsPast(apiMaturity)
    : Boolean(termStatus && termStatus.remainingDays <= 0);
  const lifecycleValue = <span className="product-fact-dates">
    <span className="relative whitespace-nowrap">{lifecycleDateLabel}{termStatusText && <span className="absolute start-full" aria-hidden="true">｜</span>}</span>
    {termStatusText && <span className={`product-fact-note${lifecycleStatusWarning ? " product-fact-danger" : ""}`}>{termStatusText}</span>}
  </span>;
  const rateExplanation = product.exchange === "bitget-wallet" ? <p>整体 APR 包含基础收益和奖励利率。奖励每 8 小时结算一次，赎回时空投到钱包余额。</p> : undefined;

  return <div className="space-y-1.5">
    <ProductRateHeadline {...rateHeadline} label={quotaLabel} productThreshold={productThreshold} />
    {!editor?.manualProduct && fixedFacts.map(([label, value]) => <ProductFact key={label} label={label} value={value} />)}
    {!editor?.manualProduct && qualificationFact && <ProductFact label="申购资格" value={qualificationFact} />}
    {showLifecycleFact && <ProductFact label="买入日期" value={lifecycleValue} />}
    {!editor && manualTerm && <ProductFact label={manualTermLabel} value={durationDays ? formatTerm(durationDays) : "待填写"} />}
    {sourceText && <ProductMeta text={sourceText} danger={Boolean(rateFallbackAt || product.aprSource === "cache" || product.capacitySource === "cache")} />}
    {incompleteText && <ProductMeta text={incompleteText} danger={product.rateCoverage === "partial" || holding > 0 || productInfoIssues.some((issue) => issue.endsWith("未获取"))} />}
    {editor && showManualFields && <div className="manual-fields">
      {manualLimit && <ManualLimitInput value={manualSettings?.firstTierLimit ?? null} unlimited={manualFirstTierIsUnlimited(baseProduct, manualSettings)} disabled={editor.saving} onChange={(firstTierLimit, firstTierUnlimited) => editor.onOverrideChange({ firstTierLimit, firstTierUnlimited })} />}
      {manualApr && <ManualAprInput value={manualSettings?.apr ?? null} explanation={rateExplanation} disabled={editor.saving} onChange={(apr) => editor.onOverrideChange({ apr })} />}
      {manualTerm && <ManualTermInput label={manualTermLabel} value={manualSettings?.termDays ?? null} disabled={editor.saving} onChange={(termDays) => editor.onOverrideChange({ termDays })} />}
      {manualProductTerm && <ManualTermInput label={manualKind === "limited" ? "活动期限" : "锁定期限"} value={baseProduct.termDays ?? null} disabled={editor.saving} onChange={(termDays) => editor.onManualProductChange({ termDays: termDays ?? undefined })} />}
      {showManualPurchaseDate && durationDays && <PurchaseDateInput value={manualSettings?.purchaseDate ?? null} durationDays={durationDays} disabled={editor.saving} onChange={(purchaseDate) => editor.onOverrideChange({ purchaseDate })} />}
    </div>}
  </div>;
}

function ProductMeta({ text, title, danger = false }: { text: ReactNode; title?: string; danger?: boolean }) {
  const resolvedTitle = title ?? (typeof text === "string" ? text : undefined);
  return <p className={`product-meta ${danger ? "product-meta-danger" : "text-muted"}`} title={resolvedTitle}>{text}</p>;
}

function apiTermLifecycleText(product: Product, position: HoldingPosition): ReactNode {
  const maturity = position.redeemAt
    ?? (position.purchaseAt && productTermDays(product)
      ? new Date(Date.parse(position.purchaseAt) + productTermDays(product)! * 24 * 60 * 60 * 1000).toISOString()
      : undefined);
  if (!maturity || !Number.isFinite(Date.parse(maturity))) return "到期日未获取";
  return Date.parse(maturity) > Date.now()
    ? <>预计 {formatShortDate(maturity)} 到期</>
    : <>已于 {formatShortDate(maturity)} 到期</>;
}

function apiMaturityIsPast(value: string) {
  return Date.parse(value) <= Date.now();
}

function ProductRateHeadline({ label, value, valuePrefix, apr, productThreshold }: { label: ReactNode; value: string; valuePrefix?: string; apr?: number; productThreshold: number }) {
  return <div className="product-rate-headline"><span>{label}</span><ProductAprChip value={value} valuePrefix={valuePrefix} apr={apr} productThreshold={productThreshold} /></div>;
}

function ProductFact({ label, value }: { label: string; value: ReactNode }) {
  return <div className="product-fact"><span className="shrink-0 whitespace-nowrap">{label}</span><span className="product-fact-value tabular-nums">{value}</span></div>;
}

function formatFactDate(value: string) {
  const parsed = parseCalendarDate(value);
  return parsed ? `${parsed.getUTCFullYear()}/${String(parsed.getUTCMonth() + 1).padStart(2, "0")}/${String(parsed.getUTCDate()).padStart(2, "0")}` : "待获取";
}

function ProductHolding({ product, account, holding, holdingAvailable, holdingSyncState, editing, editable, saving, holdingFallbackAt, productInfoIssues, onHoldingChange }: { product: Product; account: AccountIdentity; holding: number; holdingAvailable: boolean; holdingSyncState?: HoldingSyncState; editing: boolean; editable: boolean; saving: boolean; holdingFallbackAt?: string; productInfoIssues: ProductInformationIssue[]; onHoldingChange: (value: number) => void }) {
  const firstTier = product.tiers[0];
  const firstTierCapacity = firstTier?.max == null ? null : firstTier.max - firstTier.min;
  const usedInFirstTier = firstTierCapacity === null ? holding : Math.max(0, Math.min(firstTierCapacity, holding - firstTier.min));
  const firstTierProgress = firstTierCapacity ? Math.min(100, usedInFirstTier / firstTierCapacity * 100) : 100;
  const overflow = overflowFromFirstTier(product, holding);
  const typeResolved = productTypeIsResolved(product);
  const isFixed = typeResolved && product.productType === "fixed";
  const capacityLabel = isFixed ? "申购额度" : "首档";
  const showIndividualCapacity = product.accountId !== COINBASE_LENDING_ACCOUNT_ID
    && !productCapacityIsIncomplete(product, productInfoIssues);
  const laterTierIncomplete = productInfoIssues.some((issue) => issue === "阶梯 APR 未获取" || issue === "阶梯结构未获取" || issue === "阶梯额度未获取");
  const amountText = holdingAvailable ? formatAmount(holding) : "未获取";
  const compactAmount = amountText.length >= 13;
  const holdingLabel = (detail?: string) => <><span className={editing ? "font-semibold" : "holding-summary-amount"}>持仓 {amountText}</span>{detail && <span className="holding-summary-detail"> / {detail}</span>}</>;
  const holdingCacheNote = holdingFallbackAt ? `持仓沿用 ${formatSyncDateTime(holdingFallbackAt)} 的缓存数据` : undefined;

  let summary: ReactNode = null;
  if (!holdingAvailable) {
    summary = <HoldingSummary muted compact label={editing ? undefined : <span className="holding-summary-amount">持仓未获取</span>} note={holdingSyncNote(holdingSyncState)} />;
  } else if (!showIndividualCapacity) {
    summary = editing
      ? (holdingCacheNote ? <HoldingSummary muted compact cacheNote={holdingCacheNote} /> : null)
      : <HoldingSummary compact label={holdingLabel()} cacheNote={holdingCacheNote} />;
  } else if (firstTierCapacity === null) {
    summary = <HoldingSummary compact label={holdingLabel(`${capacityLabel} 不限额`)} cacheNote={holdingCacheNote} />;
  } else {
    const remainingLabel = !typeResolved ? "首档剩余" : isFixed ? "还可申购" : "还可放";
    const quotaAmount = isFixed ? formatAmount(firstTierCapacity) : formatFirstTierAmount(firstTierCapacity);
    const note = overflow > 0
      ? `超出${capacityLabel}${laterTierIncomplete ? "，后续档位待确认" : overflowRateText(product, holding)}`
      : `${remainingLabel} ${formatAmount(Math.max(0, firstTierCapacity - usedInFirstTier))}`;
    summary = <HoldingSummary label={holdingLabel(`${capacityLabel} ${quotaAmount}`)} cacheNote={holdingCacheNote} note={note} progress={firstTierProgress} progressLabel={`${account.name} ${capacityLabel}使用进度`} noteTone={overflow > 0 ? "danger" : "default"} compact={editing} />;
  }

  return <div className="holding-column">{editing && (editable
    ? <HoldingInput value={holding} asset={product.asset} disabled={saving} onChange={onHoldingChange} />
    : <div className={`holding-editor holding-editor-readonly${compactAmount ? " holding-editor-readonly-compact" : ""}`}>
      <span className={`text-muted flex items-baseline whitespace-nowrap ${compactAmount ? "gap-1" : "gap-2"}`}>
        <span className="type-micro font-normal">{product.asset}</span>
        <span className={`font-semibold tabular-nums ${compactAmount ? "type-micro" : "type-body"}`}>{amountText}</span>
      </span>
      {holdingAvailable && !holdingFallbackAt && <span className="text-muted type-micro shrink-0 whitespace-nowrap">API 同步</span>}
    </div>)}{summary}</div>;
}

export function overflowFromFirstTier(product: Product, holding: number) { const firstTierMax = product.tiers[0]?.max; return firstTierMax === null || firstTierMax === undefined ? 0 : Math.max(0, holding - firstTierMax); }
function qualificationLabel(product: Product) {
  if (product.eligibilityStatus === "ineligible") return "账号不符合资格";
  if (product.eligibilityStatus === "eligible") return product.eligibilityLabel || "账号符合资格";
  return product.eligibilityLabel ? `${product.eligibilityLabel} · 待确认` : "待确认";
}
function fixedProductFacts(product: Product): Array<[string, string]> {
  const facts: Array<[string, string]> = [];
  const missingTerm = product.productDataMode === "manual" ? "待填写" : "未获取";
  if (product.manualKind === "limited") facts.push(["活动期限", product.termDays ? formatTerm(product.termDays) : missingTerm]);
  else facts.push(["锁定期限", product.termMonths !== undefined
    ? `${product.termMonths} 个月` : product.termDays ? formatTerm(product.termDays) : missingTerm]);
  if (product.minimumAmount !== undefined) facts.push(["最低申购", formatAmount(product.minimumAmount)]);
  if (product.subscriptionEndsAt) facts.push([
    Date.now() < Date.parse(product.subscriptionEndsAt) ? "认购截止" : "认购已截止",
    new Date(product.subscriptionEndsAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }),
  ]);
  return facts;
}
function formatTerm(termDays: number) {
  if (termDays >= 1) return `${formatCompactNumber(termDays)} 天`;
  return `${formatCompactNumber(termDays * 24)} 小时`;
}

function formatCompactNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.0+$|(?<=\.[0-9])0+$/, "");
}

export { formatSyncDateTime };
