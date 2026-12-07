"use client";

import { useId, useState } from "react";
import { remainingHighYieldLabel } from "@/app/components/dashboard/dashboard-frame";
import { HoldingInput, InlineSelect } from "@/app/components/dashboard/product-inputs";
import { ProductTierSummary } from "@/app/components/dashboard/product-row";
import { AccountBadge, ActionButton, Checkbox, ModalFrame, SectionIntro } from "@/app/components/ui";
import { assets, formatAmount, type Asset, type HoldingMap, type Product } from "@/lib/domain";
import type { HoldingTiming } from "@/lib/holding-timing";
import { minimumOpportunityApr } from "@/lib/opportunity-policy";
import { displayProductKind, productKindLabel } from "@/lib/product-kind";
import type { ProductOverrideMap } from "@/lib/product-overrides";
import { accounts } from "@/lib/seed-data";
import { calculateFirstTierYield } from "@/lib/yield-calculator";

const assetOptions = assets.map((asset) => ({ value: asset, label: asset }));
const title = "新资金分配计算器";

type YieldCalculatorInput = {
  initialAsset: Asset;
  products: readonly Product[];
  holdings: HoldingMap;
  isHoldingKnown: (product: Product) => boolean;
  overrides: ProductOverrideMap;
  holdingTimingByProduct: ReadonlyMap<string, HoldingTiming>;
  rateFallbacks: Readonly<Record<string, string>>;
  sumFirstTierOverflow: (products: readonly Product[]) => number;
  now: number;
};

export function YieldCalculator({ open, openingId, onClose, ...input }: YieldCalculatorInput & {
  open: boolean;
  openingId: number;
  onClose: () => void;
}) {
  return <ModalFrame ariaLabel={title} title={title} open={open} onClose={onClose} bodyClassName="yield-calculator">
    <YieldCalculatorContents key={openingId} {...input} />
  </ModalFrame>;
}

function YieldCalculatorContents({ initialAsset, products, holdings, isHoldingKnown, overrides, holdingTimingByProduct, rateFallbacks, sumFirstTierOverflow, now }: YieldCalculatorInput) {
  const inputId = useId();
  const availableId = useId();
  const resultsTitleId = useId();
  const [asset, setAsset] = useState(initialAsset);
  const [amount, setAmount] = useState(0);
  const [filledFromOverflow, setFilledFromOverflow] = useState(false);
  const [includeFixed, setIncludeFixed] = useState(true);
  const [highYieldOnly, setHighYieldOnly] = useState(true);
  const assetProducts = products.filter((product) => product.asset === asset);
  const overflow = sumFirstTierOverflow(assetProducts);
  const result = calculateFirstTierYield({ asset, products: assetProducts, holdings, isHoldingKnown, amount, includeFixed, highYieldOnly, now });
  const hasAvailableCapacity = result.available > 0;
  const totalAvailable = result.available === Infinity ? "不限额" : formatAmount(result.available);
  const emptyMessage = !hasAvailableCapacity ? highYieldOnly ? "当前币种没有符合条件的高息额度" : "当前币种没有符合条件的可分配额度"
    : amount <= 0 ? "输入金额后，按照 APR 从高到低分配金额。"
    : "待投入金额低于最低申购额";
  const prefilledAmount = filledFromOverflow ? formatAmount(amount).replaceAll(",", "") : undefined;

  function selectAsset(value: string) {
    const nextAsset = assets.find((candidate) => candidate === value);
    if (!nextAsset || nextAsset === asset) return;
    setAsset(nextAsset);
    setAmount(0);
    setFilledFromOverflow(false);
  }

  return (
    <>
      <div className="yield-input">
        <SectionIntro title={<label htmlFor={inputId}>待投入金额</label>} />
        <HoldingInput id={inputId} ariaLabel={`待投入金额（${asset}）`} describedBy={availableId} maxDecimals={2} asset={asset} disabled={false}
          leadingControl={<InlineSelect ariaLabel="试算币种" value={asset} options={assetOptions} disabled={false} anchorToParent
            className="yield-asset-select inline-select-trigger-primary" onChange={selectAsset} />}
          trailingContent={<span id={availableId} className="yield-available type-caption text-muted">
            <span aria-hidden="true">/</span>
            <span>{highYieldOnly ? remainingHighYieldLabel : "剩余可分配额度"} <strong className="font-semibold tabular-nums">{totalAvailable}</strong></span>
          </span>}
          value={filledFromOverflow ? Number(prefilledAmount) || 0 : amount}
          valueLabel={amount < 0.01 ? prefilledAmount : undefined}
          onChange={(value) => { setAmount(value); setFilledFromOverflow(false); }} />
        <p className="yield-overflow type-caption text-muted">
          {overflow > 0 && <>目前超出首档 {formatAmount(overflow)}，<ActionButton variant="text-inline" onClick={() => { setAmount(overflow); setFilledFromOverflow(true); }}>填入</ActionButton></>}
        </p>
      </div>

      <section aria-labelledby={resultsTitleId} className="yield-results" aria-live="polite">
        <SectionIntro title="试算结果" titleId={resultsTitleId} actions={
          <div className="yield-options type-caption text-muted" role="group" aria-label="筛选条件">
            <Checkbox checked={includeFixed} onChange={(event) => setIncludeFixed(event.target.checked)}>包含定期</Checkbox>
            <Checkbox checked={highYieldOnly} onChange={(event) => setHighYieldOnly(event.target.checked)}>APR ≥ {minimumOpportunityApr}%</Checkbox>
          </div>
        } />
        {hasAvailableCapacity && result.remaining > 0 && <p className="yield-result-summary feedback-panel mb-2 type-caption">
          分配 <strong className="font-semibold tabular-nums">{formatAmount(result.allocated)}</strong>
          ，剩余 <strong className="font-semibold tabular-nums">{formatAmount(result.remaining)}</strong> 暂无符合条件的额度
        </p>}
        <div className="yield-table-frame">
          <table className="yield-allocation-table" aria-label="分配明细">
            <thead><tr><th scope="col">平台与产品类型</th><th scope="col">产品信息</th><th scope="col">分配金额</th></tr></thead>
            <tbody>
              {result.allocations.length === 0 && <tr><td colSpan={3} className="yield-table-empty type-body font-semibold text-muted">{emptyMessage}</td></tr>}
              {result.allocations.map(({ product, amount: placed, dailyIncome }) => {
                const account = accounts.find((account) => account.id === product.accountId);
                return <tr key={product.id}>
                  <td><div className="yield-product">
                    {account && <AccountBadge account={account} />}
                    <div className="min-w-0">
                      <p className="type-body font-semibold">{account?.name ?? product.accountId}</p>
                      <p className="type-caption text-muted">{productKindLabel(displayProductKind(product))}</p>
                    </div>
                  </div></td>
                  <td>
                    <ProductTierSummary product={product} holding={holdings[product.id] ?? 0}
                      manualSettings={overrides[product.id]} holdingTiming={holdingTimingByProduct.get(product.id)}
                      rateFallbackAt={product.productDataMode === "api" ? rateFallbacks[product.id] : undefined} />
                  </td>
                  <td>
                    <p className="type-body font-semibold tabular-nums">{formatAmount(placed)}</p>
                    <p className="yield-daily-income type-caption text-muted tabular-nums">预计每日收益 <span className="inline-block">{formatAmount(dailyIncome)}</span></p>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 type-caption text-muted">未计入转账手续费、锁定期以及产品资格等，仅作计算，不构成投资建议。</p>
      </section>
    </>
  );
}
