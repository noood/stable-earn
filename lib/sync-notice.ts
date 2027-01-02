import { assets } from "./domain";
import { accountDisplayNames } from "./platform-display";
import { nextScheduledRefreshAt, SYNC_ATTEMPT_WINDOW_MS, type ScheduledRefreshState } from "./sync-cache";

export const serverReadFailureMessage = "服务器读取失败";
export const wholeSyncFailureSummary = "本次产品和持仓数据更新失败";
const walletDisplayName = accountDisplayNames["bitget-wallet-morph"];
const productSyncScopes = ["活期产品", "活期持仓", "定期产品", "定期持仓"];

export function completedDataSummary(
  timestamp: string,
  options: { scheduledRefreshFailed: boolean; scheduledSyncDisabled: boolean; nextRefresh: string | null; hasSyncFailure: boolean },
) {
  if (options.scheduledRefreshFailed || options.hasSyncFailure) return `当前数据截至 ${timestamp}，`;
  if (options.scheduledSyncDisabled) return `当前数据截至 ${timestamp}，每日首次打开自动更新。`;
  return `当前数据截至 ${timestamp}${options.nextRefresh ? `，预计 ${options.nextRefresh} 自动更新` : ""}。`;
}

/** 顶部提示里的红色内容。利率门槛未生效时代替整次失败文案，平台和字段提示照常保留。 */
export function noticeFailureText({ scheduledFailure, thresholdNotApplied, syncFailure, missingFields }: {
  scheduledFailure: string; thresholdNotApplied: boolean; syncFailure: string; missingFields: readonly string[];
}) {
  return [
    scheduledFailure,
    thresholdNotApplied ? "新的利率门槛未生效" : "",
    thresholdNotApplied && syncFailure === wholeSyncFailureSummary ? "" : syncFailure,
    ...missingFields,
  ].filter(Boolean).join("，");
}

/**
 * Product IDs are useful in Events while investigating an upstream mismatch,
 * but they are not actionable dashboard copy. Older cached snapshots may still
 * contain the diagnostic form, so sanitize at the display boundary as well as
 * when creating new snapshots.
 */
export function sanitizeSyncFailure(value: string) {
  if (/^Bitget.*(?:USDT|USDC|USDGO):\d{6,}/.test(value)) return "Bitget（部分数据未返回）";
  if (value === "Kraken（部分数据未完整返回）") return "Kraken 产品信息或持仓暂无法核对";
  return value.replace(/ ?(?:APR|APY) ?(?=未获取|未返回|获取失败)/g, "年化利率")
    .replace(/(?:首档|阶梯)额度未获取/g, "额度未获取");
}

/** Read failures and exchange failures have different display priorities. */
export function dashboardReadState(input: {
  isDemo: boolean; opening: boolean; requesting: boolean; backgroundUpdating: boolean;
  personalReady: boolean; personalError: boolean; productReady: boolean; productReadFailed: boolean;
  lastUpdated: string | null;
}) {
  const complete = input.personalReady && !input.personalError && input.productReady && !input.productReadFailed;
  const historyAvailable = complete && Boolean(input.lastUpdated);
  // A failed page read cannot establish that a scheduled job is still running.
  const updating = !input.isDemo && (input.opening || input.requesting || (input.productReady && !input.productReadFailed && input.backgroundUpdating));
  const dataBlocked = !input.isDemo && !updating && (input.personalError || input.productReadFailed);
  return { updating, historyAvailable, dataBlocked, initialLoading: updating && !historyAvailable,
    canEdit: input.isDemo || (complete && !updating) };
}

export function syncFailureSummary(failures: string[], configuredWalletChains: readonly string[] = []): string {
  // Older snapshots joined a failed platform's distinct scopes into one entry.
  failures = failures.flatMap((failure) => failure.split(/、(?=(?:Binance Global|Binance Bahrain|Binance\.com|Bybit Global|Bybit\.com|Bitget) )/))
    .map((failure) => sanitizeSyncFailure(normalizePlatformLabels(failure)));
  if (failures.includes("页面数据读取失败")) return serverReadFailureMessage;
  if (failures.some((value) => value === "公开交易所" || value.includes("数据更新失败"))) {
    return wholeSyncFailureSummary;
  }
  const detailedFailures: string[] = [];
  const actualFailures: string[] = [];
  const failedWalletChains = new Set<string>();
  const failedCoinbaseVaults = new Set<string>();
  for (const failure of failures) {
    // Match the stored diagnostic and the older slash-separated label.
    const walletChain = failure.match(/^Bitget Wallet\s*[·/]\s*([^（]+?)(?:\s*（持仓接口读取失败）|\s+持仓)$/)?.[1];
    const coinbaseVault = failure.match(/^Coinbase Lending · (Core|High Yield|Base) 持仓$/)?.[1];
    if (walletChain) failedWalletChains.add(walletChain);
    else if (coinbaseVault) failedCoinbaseVaults.add(coinbaseVault);
    else if (hasSyncFailureDetails(failure)) detailedFailures.push(failure);
    else actualFailures.push(failure);
  }
  const configuredChains = new Set(configuredWalletChains);
  const allWalletChainsFailed = configuredChains.size > 1 && [...configuredChains].every((chain) => failedWalletChains.has(chain));
  const walletFailure = failedWalletChains.size === 1 && failedWalletChains.has("Morph")
    ? `${walletDisplayName} Gauntlet USDC 金库的持仓暂无法更新`
    : allWalletChainsFailed ? `${walletDisplayName} 各链持仓均暂无法更新`
      : failedWalletChains.size ? `${walletDisplayName} 的 ${[...failedWalletChains].join("、")} 链持仓暂无法更新` : "";
  const coinbaseVaultLabel = failedCoinbaseVaults.has("Base") || failedCoinbaseVaults.size > 1
    ? "Core 和 High Yield" : [...failedCoinbaseVaults][0];
  const messages = [
    detailedFailures.length ? [...new Set(detailedFailures.map(formatDetailedFailure))].join("、") : "",
    actualFailures.length ? formatApiFailures(actualFailures) : "",
    walletFailure,
    coinbaseVaultLabel ? `Coinbase ${coinbaseVaultLabel} 金库的 USDC 持仓暂无法更新` : "",
  ].filter(Boolean);
  return messages.join("，");
}

function normalizePlatformLabels(value: string) {
  return value
    .replace(/^Binance\.com(?=\s|（|$)/, "Binance Global")
    .replace(/^Bybit\.com(?=\s|（|$)/, "Bybit Global");
}

function formatDetailedFailure(value: string) {
  const bitget = value.match(/^Bitget（(.+)）$/);
  return bitget ? `Bitget ${bitget[1].replace("接口未完整返回", "数据未完整返回")}` : value;
}

export function hasSyncFailureDetails(value: string) {
  return value.startsWith("Kraken ") || value.includes("未返回") || value.includes("未完整返回");
}

function formatApiFailures(failures: string[]) {
  const targets = new Set(failures.map(failureTarget).filter(Boolean));
  const summaries = [...targets].map((target) => {
    const scope = productSyncScopes.find((candidate) => target.endsWith(` ${candidate}`));
    if (!scope) return target;
    const platform = target.slice(0, -scope.length - 1);
    return productSyncScopes.every((candidate) => targets.has(`${platform} ${candidate}`))
      ? `${platform} 活期和定期的产品及持仓` : target;
  });
  return [...new Set(summaries)].map((target) => `${target} API 暂不可用`).join("、") || "交易所 API 暂不可用";
}

function failureTarget(value: string) {
  const platform = ["Binance Global", "Binance Bahrain", "Bybit Global", "Bybit EU", walletDisplayName, "Bitget", "OKX", "MEXC"]
    .find((candidate) => value.startsWith(candidate));
  if (!platform) return value.replace(/（.*$/, "").trim();
  const scope = value.slice(platform.length);
  const noticeAssets = assets.filter((asset) => scope.includes(asset));
  const area = [...productSyncScopes, "产品接口", "持仓接口"].find((name) => scope.includes(name))?.replace("接口", "")
    ?? (platform === walletDisplayName && scope.includes("持仓") ? "持仓" : undefined);
  return [platform, noticeAssets.join("/"), area].filter(Boolean).join(" ");
}

type RefreshStatus = {
  state: string;
  updatedAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  scheduledAt?: string | null;
  scheduledState?: ScheduledRefreshState | "disabled";
};

/** Bridge the gap between a scheduled slot and the next cache poll. */
export function scheduledRefreshPending(now: number, cache?: RefreshStatus | null) {
  if (cache?.scheduledState === "disabled") return false;
  const slot = Date.parse(nextScheduledRefreshAt(now)) - 24 * 60 * 60 * 1000;
  const attemptedAt = Date.parse(cache?.lastAttemptAt ?? "");
  if (cache?.state === "syncing" && attemptedAt >= slot) {
    return attemptedAt <= now && now - attemptedAt < SYNC_ATTEMPT_WINDOW_MS;
  }
  // Both full and partial committed results finish this slot. A final total
  // failure leaves updatedAt unchanged, so use its recorded attempt instead.
  if (Date.parse(cache?.updatedAt ?? "") >= slot) return false;
  if (cache?.lastError && attemptedAt >= slot) return false;
  return now - slot < SYNC_ATTEMPT_WINDOW_MS;
}
