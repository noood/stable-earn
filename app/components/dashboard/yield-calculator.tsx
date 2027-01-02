"use client";

import { useId, useState } from "react";
import { BrandIllustration } from "@/app/components/brand";
import { AssetIcon, remainingHighYieldLabel } from "@/app/components/dashboard/dashboard-frame";
import { HoldingInput, InlineSelect } from "@/app/components/dashboard/product-inputs";
import { ProductTierSummary } from "@/app/components/dashboard/product-row";
import { InfoTooltip } from "@/app/components/info-tooltip";
import { AccountBadge, ActionButton, Checkbox, ModalFrame, SectionIntro } from "@/app/components/ui";
import { assets, formatAmount, type Asset, type HoldingMap, type Product } from "@/lib/domain";
import type { HoldingTiming } from "@/lib/holding-timing";
import { displayProductKind, productKindLabel } from "@/lib/product-kind";
import type { ProductOverrideMap } from "@/lib/product-overrides";
import { accounts } from "@/lib/seed-data";
import { platformProductName } from "@/lib/platform-display";
import { calculateFirstTierYield, yieldAssetIncludes, type YieldAsset } from "@/lib/yield-calculator";
import usdFlagUrl from "./usd-flag.png?inline";

const usdScope = "包含 USDT、USDC 和 USDGO，按每单位等于 1 USD 计算。";
// eslint-disable-next-line @next/next/no-img-element
const usdFlag = <img className="asset-icon asset-icon-image yield-usd-flag" src={usdFlagUrl} width={32} height={20} alt="" />;
const assetOptions = [
  { value: "USD" as const, label: "USD", icon: usdFlag, description: usdScope },
  ...assets.map((asset) => ({ value: asset, label: asset, icon: <AssetIcon asset={asset} /> })),
];
const title = "新资金分配计算器";

type YieldCalculatorInput = {
  initialAsset: Asset;
  productThreshold: number;
  products: readonly Product[];
  holdings: HoldingMap;
  isHoldingKnown: (product: Product) => boolean;
  overrides: ProductOverrideMap;
  holdingTimingByProduct: ReadonlyMap<string, HoldingTiming>;
  rateFallbacks: Readonly<Record<string, string>>;
  sumFirstTierOverflow: (products: readonly Product[]) => number;
  coinbaseRemaining: number;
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

function YieldCalculatorContents({ initialAsset, productThreshold, products, holdings, isHoldingKnown, overrides, holdingTimingByProduct, rateFallbacks, sumFirstTierOverflow, coinbaseRemaining, now }: YieldCalculatorInput) {
  const inputId = useId();
  const availableId = useId();
  const resultsTitleId = useId();
  const [asset, setAsset] = useState<YieldAsset>(initialAsset);
  const [amount, setAmount] = useState(0);
  const [filledFromOverflow, setFilledFromOverflow] = useState(false);
  const [includeFixed, setIncludeFixed] = useState(true);
  const [highYieldOnly, setHighYieldOnly] = useState(true);
  const overflowAssets = asset === "USD" ? assets.filter((coin) => yieldAssetIncludes(asset, coin)) : [asset];
  const overflowByAsset = overflowAssets.map((coin) => ({
    coin,
    amount: sumFirstTierOverflow(products.filter((product) => product.asset === coin)),
  }));
  const overflow = overflowByAsset.reduce((sum, entry) => sum + entry.amount, 0);
  const result = calculateFirstTierYield({ asset, products, holdings, isHoldingKnown, amount, includeFixed, highYieldOnly, productThreshold, coinbaseRemaining, now });
  const formatBudget = (value: number) => `${asset === "USD" ? "USD " : ""}${formatAmount(value)}`;
  const hasAvailableCapacity = result.available > 0;
  const totalAvailable = result.available === Infinity ? "不限额" : formatBudget(result.available);
  const emptyMessage = !hasAvailableCapacity ? `没有符合条件的 ${asset} 额度`
    : amount <= 0 ? "输入金额，按利率从高到低分配给有额度的产品"
    : "待投入金额低于最低申购额";
  const prefilledAmount = filledFromOverflow ? formatAmount(amount).replaceAll(",", "") : undefined;

  function selectAsset(value: string) {
    const nextAsset = assetOptions.find((option) => option.value === value)?.value;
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
            className="yield-asset-select inline-select-trigger-primary" menuClassName="yield-asset-menu" onChange={selectAsset} />}
          trailingContent={<span id={availableId} className="yield-available type-caption text-muted">
            <span aria-hidden="true">/</span>
            <span>{highYieldOnly ? remainingHighYieldLabel : "剩余可分配额度"} <strong className="font-semibold tabular-nums">{totalAvailable}</strong></span>
          </span>}
          value={filledFromOverflow ? Number(prefilledAmount) || 0 : amount}
          valueLabel={amount < 0.01 ? prefilledAmount : undefined}
          onChange={(value) => { setAmount(value); setFilledFromOverflow(false); }} />
        <p className="yield-overflow type-caption text-muted">
          {overflow > 0 && <>
            {asset === "USD" ? <>
              目前合计超出额度 <InfoTooltip trigger="text" label={formatAmount(overflow)}>
                {`包括 ${overflowByAsset.map(({ coin, amount }) => `${coin} ${formatAmount(amount)}`).join("，")}`}
              </InfoTooltip>
            </> : `目前超出额度 ${formatAmount(overflow)}`}
            ，<ActionButton variant="text-inline" onClick={() => { setAmount(overflow); setFilledFromOverflow(true); }}>填入</ActionButton>
          </>}
        </p>
      </div>

      <section aria-labelledby={resultsTitleId} className="yield-results" aria-live="polite">
        <SectionIntro title="试算结果" titleId={resultsTitleId} actions={
          <div className="yield-options type-caption text-muted" role="group" aria-label="筛选条件">
            <Checkbox checked={includeFixed} onChange={(event) => setIncludeFixed(event.target.checked)}>包含定期</Checkbox>
            <Checkbox checked={highYieldOnly} onChange={(event) => setHighYieldOnly(event.target.checked)}>年化利率 ≥ {productThreshold}%</Checkbox>
          </div>
        } />
        {hasAvailableCapacity && result.remaining > 0 && <p className="yield-result-summary feedback-panel mb-2 type-caption">
          分配 <strong className="font-semibold tabular-nums">{formatBudget(result.allocated)}</strong>
          ，剩余 <strong className="font-semibold tabular-nums">{formatBudget(result.remaining)}</strong> 暂无符合条件的额度
        </p>}
        <div className="yield-table-frame">
          <table className="yield-allocation-table" aria-label="分配明细">
            <thead><tr><th scope="col">平台与产品类型</th><th scope="col">产品信息</th><th scope="col">分配金额</th></tr></thead>
            <tbody>
              {result.allocations.length === 0 && <tr><td colSpan={3} className="yield-table-empty type-body font-semibold text-muted">{!hasAvailableCapacity && <BrandIllustration />}{emptyMessage}</td></tr>}
              {result.allocations.map(({ product, amount: placed, dailyIncome }) => {
                const account = accounts.find((account) => account.id === product.accountId);
                return <tr key={product.id}>
                  <td><div className="yield-product">
                    {account && <AccountBadge account={account} />}
                    <div className="min-w-0">
                      <p className="type-body font-semibold">{platformProductName(account?.name ?? product.accountId, product.productVariant)}</p>
                      <p className="type-caption text-muted">{productKindLabel(displayProductKind(product))}</p>
                    </div>
                  </div></td>
                  <td>
                    <ProductTierSummary product={product} productThreshold={productThreshold} holding={holdings[product.id] ?? 0}
                      manualSettings={overrides[product.id]} holdingTiming={holdingTimingByProduct.get(product.id)}
                      rateFallbackAt={product.productDataMode === "api" ? rateFallbacks[product.id] : undefined} />
                  </td>
                  <td>
                    <p className="type-body font-semibold tabular-nums"><span className="type-caption font-normal text-muted">{product.asset}</span>{" "}<span>{formatAmount(placed)}</span></p>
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
