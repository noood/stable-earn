"use client";

import { ActionButton, Metric, MetricsPanel, MetricSkeleton, TableCell } from "@/app/components/ui";
import { DashboardFooter, DashboardPageFrame, DashboardProductTableSection, DashboardSyncNotice, NavigationMenuPlaceholder, ProductTableEmptyState, remainingHighYieldLabel } from "@/app/components/dashboard/dashboard-frame";
import type { Asset } from "@/lib/domain";
import { minimumOpportunityApr } from "@/lib/opportunity-policy";

export const metricLabels = {
  totalHolding: (asset?: Asset | null) => asset ? `总持仓 · ${asset}` : "总持仓",
  portfolioApr: "组合有效利率",
  dailyIncome: (asset?: Asset | null) => asset ? `预计每日收益 · ${asset}` : "预计每日收益",
  bestApr: "最佳年化利率",
  tierOneOverflow: "超出高息额度",
};

export const metricDescriptions = {
  portfolioApr: "预计每日收益 × 365 ÷ 参与收益计算的本金，是已经按照持仓加权后的年化单利。",
  dailyIncome: "每个产品持仓乘以日利率再加总，APR 日利率等于年化利率除以 365，APY 则先折算成等效日利率。",
  highYieldLeft: (threshold = minimumOpportunityApr) => `年化利率 ≥ ${threshold}% 的各产品剩余额度`,
};

export function DashboardMetricsSkeleton({ asset = null }: { asset?: Asset | null } = {}) {
  const metrics = [
    { label: asset ? metricLabels.totalHolding(asset) : undefined },
    { label: metricLabels.portfolioApr, description: metricDescriptions.portfolioApr },
    { label: asset ? metricLabels.dailyIncome(asset) : undefined, description: metricDescriptions.dailyIncome },
    { label: metricLabels.bestApr },
    { label: remainingHighYieldLabel, description: metricDescriptions.highYieldLeft() },
    { label: metricLabels.tierOneOverflow },
  ];
  return <>{metrics.map((metric, index) => <MetricSkeleton key={metric.label ?? index} highlight={index === 0} {...metric} />)}</>;
}

export function ProductTableSkeletonRows() {
  return <>{Array.from({ length: 3 }, (_, row) => (
    <tr key={row} className="product-row" aria-hidden="true">
      {Array.from({ length: 4 }, (_, column) => <TableCell key={column}><span className="skeleton-block skeleton-table-line" /></TableCell>)}
      <TableCell><span className="skeleton-block skeleton-history-button" /></TableCell>
    </tr>
  ))}</>;
}

export function DashboardModuleSkeleton({ asset = null, onAssetChange }: { asset?: Asset | null; onAssetChange?: (asset: Asset) => void } = {}) {
  return (
    <DashboardPageFrame asset={asset} onAssetChange={onAssetChange}>
      <div className="page-width dashboard-content mx-auto">
        <DashboardSyncNotice busy icon="loading">
          <span className="skeleton-block skeleton-notice-copy" aria-hidden="true" />
        </DashboardSyncNotice>

        <MetricsPanel aria-busy="true" aria-label="账户指标正在准备">
          <DashboardMetricsSkeleton asset={asset} />
        </MetricsPanel>

        <DashboardProductTableSection
          sectionBusy
          title={asset
            ? <h2 className="table-toolbar-title">{asset} 持仓</h2>
            : <div className="table-toolbar-title" aria-hidden="true"><span className="skeleton-block skeleton-table-title" /></div>}
          actions={<ActionButton variant="secondary" disabled>编辑持仓</ActionButton>}
        >
          <ProductTableSkeletonRows />
        </DashboardProductTableSection>
        <DashboardFooter />
      </div>
    </DashboardPageFrame>
  );
}

export function DashboardModuleFailure({ asset = null, onAssetChange }: { asset?: Asset | null; onAssetChange?: (asset: Asset) => void }) {
  const reloadAction = (
    <ActionButton type="button" variant="text-inline" onClick={() => window.location.reload()}>
      刷新页面
    </ActionButton>
  );

  return (
    <DashboardPageFrame asset={asset} onAssetChange={onAssetChange} menu={<NavigationMenuPlaceholder calculatorUnavailable="页面加载失败" />}>
      <div className="page-width dashboard-content mx-auto">
        <DashboardSyncNotice alert icon="bell">
          <p className="text-danger">页面加载失败，数据无法显示。请{reloadAction}。</p>
        </DashboardSyncNotice>

        <MetricsPanel aria-label="账户指标暂不可用">
          <Metric highlight label={metricLabels.totalHolding(asset)} value="—" />
          <Metric label={metricLabels.portfolioApr} description={metricDescriptions.portfolioApr} value="—" />
          <Metric label={metricLabels.dailyIncome(asset)} description={metricDescriptions.dailyIncome} value="—" />
          <Metric label={metricLabels.bestApr} value="—" />
          <Metric label={remainingHighYieldLabel} description={metricDescriptions.highYieldLeft()} value="—" />
          <Metric label={metricLabels.tierOneOverflow} value="—" />
        </MetricsPanel>

        <DashboardProductTableSection
          title={<h2 className="table-toolbar-title">{asset ? `${asset} 持仓` : "持仓"}</h2>}
          subtitle={<p className="text-muted type-caption">持仓信息加载失败</p>}
          actions={<ActionButton variant="secondary" disabled>编辑持仓</ActionButton>}
        >
          <tr><td colSpan={5}><ProductTableEmptyState message={<>页面加载失败，数据无法显示，请{reloadAction}。</>} /></td></tr>
        </DashboardProductTableSection>
        <DashboardFooter />
      </div>
    </DashboardPageFrame>
  );
}
