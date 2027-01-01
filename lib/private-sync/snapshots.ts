import { fetchBinanceFlexibleSnapshot, fetchBinanceLockedSnapshot } from "@/lib/integrations/binance";
import { fetchBitgetDailySnapshots, type BitgetSavingsSnapshot } from "@/lib/integrations/bitget";
import { bybitGlobalApiBases, fetchBybitFlexibleHoldings, fetchBybitShortFixedSnapshots } from "@/lib/integrations/bybit";
import { fetchOkxSavingsHoldings } from "@/lib/integrations/okx";
import type { loadCredentials } from "@/lib/credentials";
import { fetchPublicRateSnapshot } from "@/lib/live-rates";
import { diagnosticErrorKind, syncDiagnostic, withSyncPlatform } from "@/lib/sync-diagnostics";
import { combineApiReadStatuses, safeDiagnostic } from "./status";
import type { BinanceAccountSnapshot, PrivateResult } from "./types";
import { fetchKrakenSnapshot } from "@/lib/integrations/kraken";
import { COINBASE_LENDING_ACCOUNT_ID, fetchCoinbaseLendingHoldings } from "@/lib/integrations/coinbase-lending";
import { fetchBitgetWalletHolding } from "@/lib/integrations/bitget-wallet";

export const privateSnapshotGroups = {
  binance: ["binanceGlobalResult", "binanceBahrainResult"],
  exchanges: ["publicSnapshot", "bybitGlobalResult", "bitgetResult", "okxResult", "krakenResult"],
  wallets: ["walletHoldingResult", "coinbaseResult"],
  http: ["binanceGlobalResult", "binanceBahrainResult", "publicSnapshot", "bybitGlobalResult", "bitgetResult"],
  background: ["okxResult", "krakenResult", "walletHoldingResult", "coinbaseResult"],
} as const;
export const privateSnapshotKeys = [...privateSnapshotGroups.http, ...privateSnapshotGroups.background];

function privateSnapshotReaders(
  credentials: Awaited<ReturnType<typeof loadCredentials>>,
  wallet?: { address: string } | null,
  // Accounts whose stored credential could not be read; reported as errors, never as not configured.
  unreadable: readonly string[] = [],
  coinbaseWallet?: { address: string } | null,
) {
  const runPrivate = <T,>(platform: string, configured: boolean, task: () => Promise<T>): Promise<PrivateResult<T>> => (
    unreadable.includes(platform) ? unreadablePrivate<T>(platform) : runConfiguredPrivate(platform, configured, task)
  );
  const binanceGlobalCredential = credentials["binance-global"];
  const binanceGlobalResult = () => runPrivate(
    "binance-global",
    Boolean(binanceGlobalCredential),
    () => fetchBinanceAccountSnapshot({
      apiKey: binanceGlobalCredential!.apiKey,
      apiSecret: binanceGlobalCredential!.apiSecret,
    }, "global"),
  );
  const binanceBahrainCredential = credentials["binance-bahrain"];
  const binanceBahrainResult = () => runPrivate(
    "binance-bahrain",
    Boolean(binanceBahrainCredential),
    () => fetchBinanceAccountSnapshot({
      apiKey: binanceBahrainCredential!.apiKey,
      apiSecret: binanceBahrainCredential!.apiSecret,
    }, "bahrain"),
  );
  const bybitGlobalCredential = credentials["bybit-global"];
  const bybitGlobalResult = () => runPrivate(
    "bybit-global",
    Boolean(bybitGlobalCredential),
    async () => {
      const bybitCredentials = {
        apiKey: bybitGlobalCredential!.apiKey,
        apiSecret: bybitGlobalCredential!.apiSecret,
        baseUrls: bybitGlobalApiBases,
      };
      const [flexible, fixed] = await Promise.all([
        fetchBybitFlexibleHoldings(bybitCredentials, "global"),
        fetchBybitShortFixedSnapshots(bybitCredentials),
      ]);
      const failedScopes = [
        ...flexible.sync.failedAssets.map((asset) => `活期持仓请求失败:${asset}`),
        ...flexible.sync.partialAssets.map((asset) => `活期持仓部分返回:${asset}`),
        fixed.sync.productStatus !== "complete" ? `定期产品${fixed.sync.productStatus === "error" ? "请求失败" : "部分返回"}` : null,
        fixed.sync.holdingStatus !== "complete" ? `定期持仓${fixed.sync.holdingStatus === "error" ? "请求失败" : "部分返回"}` : null,
      ].filter((scope): scope is string => Boolean(scope));
      const flexibleStatus = flexible.sync.failedAssets.length === 0 && flexible.sync.partialAssets.length === 0
        ? "complete" as const
        : flexible.sync.failedAssets.length === 0 || flexible.sync.successfulAssets.length > 0 || flexible.sync.partialAssets.length > 0
          ? "partial" as const
          : "error" as const;
      return {
        holdings: { ...flexible.holdings, ...fixed.holdings },
        rates: [...flexible.rates, ...fixed.rates],
        failedScopes,
        apiStatuses: [flexibleStatus, fixed.sync.productStatus, fixed.sync.holdingStatus] as const,
      };
    },
  );
  const bitgetCredential = credentials["bitget-global"];
  const bitgetResult = () => runPrivate(
    "bitget-global",
    Boolean(bitgetCredential?.passphrase),
    async () => {
      const credential = {
        apiKey: bitgetCredential!.apiKey,
        apiSecret: bitgetCredential!.apiSecret,
        passphrase: bitgetCredential!.passphrase!,
      };
      const [flexible, fixed] = await fetchBitgetDailySnapshots(credential);
      if (flexible.status === "rejected" && fixed.status === "rejected") throw new Error("Bitget flexible and fixed Savings APIs unavailable");
      const flexSnapshot = flexible.status === "fulfilled" ? flexible.value : null;
      const fixedSnapshot = fixed.status === "fulfilled" ? fixed.value : null;
      const flexibleProductStatus = flexSnapshot?.sync.productStatus ?? (flexSnapshot?.sync.products ? "complete" : "partial");
      const fixedProductStatus = fixedSnapshot?.sync.productStatus ?? (fixedSnapshot?.sync.products ? "complete" : fixedSnapshot ? "partial" : "error");
      const flexibleHoldingStatus = flexSnapshot?.sync.holdingStatus ?? (flexSnapshot?.sync.holdings ? "complete" : "partial");
      const fixedHoldingStatus = fixedSnapshot?.sync.holdingStatus ?? (fixedSnapshot?.sync.holdings ? "complete" : fixedSnapshot ? "partial" : "error");
      const productStatus = combineApiReadStatuses([flexibleProductStatus, fixedProductStatus]);
      const holdingStatus = combineApiReadStatuses([flexibleHoldingStatus, fixedHoldingStatus]);
      const productScopes = [
        { label: "活期产品", status: flexibleProductStatus },
        { label: "定期产品", status: fixedProductStatus },
      ].filter((scope) => scope.status !== "complete").map((scope) => `${scope.label}${scope.status === "error" ? "请求失败" : "部分返回"}`);
      const holdingScopes = [
        { label: "活期持仓", status: flexibleHoldingStatus },
        { label: "定期持仓", status: fixedHoldingStatus },
      ].filter((scope) => scope.status !== "complete").map((scope) => `${scope.label}${scope.status === "error" ? "请求失败" : "部分返回"}`);
      return {
        rates: [...(flexSnapshot?.rates ?? []), ...(fixedSnapshot?.rates ?? [])],
        holdings: { ...(flexSnapshot?.holdings ?? {}), ...(fixedSnapshot?.holdings ?? {}) },
        sync: {
          products: productStatus === "complete",
          holdings: holdingStatus === "complete",
          productStatus,
          holdingStatus,
          productDiagnostic: productScopes.length ? `scopes:${productScopes.join("|")}` : undefined,
          holdingsDiagnostic: holdingScopes.length ? `scopes:${holdingScopes.join("|")}` : undefined,
        },
      } satisfies BitgetSavingsSnapshot;
    },
  );
  const okxCredential = credentials["okx-global"];
  const okxResult = () => runPrivate(
    "okx-global",
    Boolean(okxCredential?.passphrase),
    () => fetchOkxSavingsHoldings({
      apiKey: okxCredential!.apiKey,
      apiSecret: okxCredential!.apiSecret,
      passphrase: okxCredential!.passphrase!,
    }),
  );
  const walletHoldingResult = () => runPrivate("bitget-wallet-morph", Boolean(wallet), () => fetchBitgetWalletHolding(wallet!.address));
  const krakenCredential = credentials.kraken;
  const krakenResult = () => runPrivate("kraken", Boolean(krakenCredential), () => fetchKrakenSnapshot(krakenCredential!));
  const coinbaseResult = () => runPrivate(COINBASE_LENDING_ACCOUNT_ID, Boolean(coinbaseWallet),
    () => fetchCoinbaseLendingHoldings(coinbaseWallet!.address));
  return { publicSnapshot: () => withSyncPlatform("public", fetchPublicRateSnapshot), binanceGlobalResult, binanceBahrainResult,
    bybitGlobalResult, bitgetResult, okxResult, walletHoldingResult, krakenResult, coinbaseResult };
}

type SnapshotReaders = ReturnType<typeof privateSnapshotReaders>;
export type PrivateSnapshots = { [K in keyof SnapshotReaders]: Awaited<ReturnType<SnapshotReaders[K]>> };

async function readSnapshots<K extends keyof PrivateSnapshots>(keys: readonly K[], inputs: Parameters<typeof privateSnapshotReaders>) {
  const readers = privateSnapshotReaders(...inputs);
  const entries = await Promise.all(keys.map(async (key) => [key, await readers[key]()] as const));
  return Object.fromEntries(entries) as Pick<PrivateSnapshots, K>;
}

/** Read all configured platform scopes concurrently; this layer never writes data. */
export function fetchPrivateSnapshots(...inputs: Parameters<typeof privateSnapshotReaders>) {
  return readSnapshots(privateSnapshotKeys, inputs);
}

export function fetchPrivateSnapshotGroup(group: keyof typeof privateSnapshotGroups, ...inputs: Parameters<typeof privateSnapshotReaders>) {
  return readSnapshots<keyof PrivateSnapshots>(privateSnapshotGroups[group], inputs) as Promise<Partial<PrivateSnapshots>>;
}

function unreadablePrivate<T>(platform: string): Promise<PrivateResult<T>> {
  return withSyncPlatform(platform, async () => {
    syncDiagnostic("platform_read_error", { errorKind: "credential_unreadable" }, true);
    return { snapshot: null, status: "error" as const, ...(platform === "kraken" ? { diagnostic: "credential_unreadable" } : {}) };
  });
}

function runConfiguredPrivate<T>(platform: string, configured: boolean, task: () => Promise<T>): Promise<PrivateResult<T>> {
  if (!configured) return Promise.resolve({ snapshot: null, status: "not_configured" });
  return withSyncPlatform(platform, async () => {
    const startedAt = Date.now();
    try {
      return { snapshot: await task(), status: "synced" as const };
    } catch (error) {
      syncDiagnostic("platform_read_error", { errorKind: diagnosticErrorKind(error), durationMs: Date.now() - startedAt }, true);
      return { snapshot: null, status: "error" as const, diagnostic: safeDiagnostic(error) };
    }
  });
}

async function fetchBinanceAccountSnapshot(
  credentials: { apiKey: string; apiSecret: string },
  account: "global" | "bahrain",
): Promise<BinanceAccountSnapshot> {
  const [flexible, locked] = await Promise.allSettled([
    fetchBinanceFlexibleSnapshot(credentials, account),
    fetchBinanceLockedSnapshot(credentials, account),
  ]);
  const flexibleSnapshot = flexible.status === "fulfilled" ? flexible.value : null;
  const lockedSnapshot = locked.status === "fulfilled" ? locked.value : null;
  const apiStatuses: BinanceAccountSnapshot["apiStatuses"] = {
    flexibleProducts: flexibleSnapshot?.productApiStatus ?? "error",
    flexibleHoldings: flexibleSnapshot?.positionApiStatus ?? "error",
    fixedProducts: lockedSnapshot?.productApiStatus ?? "error",
    fixedHoldings: lockedSnapshot?.positionApiStatus ?? "error",
  };
  return {
    rates: [
      ...(flexibleSnapshot?.rates ?? []),
      ...(lockedSnapshot?.rates ?? []),
    ],
    holdings: {
      ...(flexibleSnapshot?.holdings ?? {}),
      ...(lockedSnapshot?.holdings ?? {}),
    },
    positions: lockedSnapshot?.positions ?? [],
    sync: {
      flexible: apiStatuses.flexibleProducts === "complete" && apiStatuses.flexibleHoldings === "complete",
      locked: apiStatuses.fixedProducts === "complete" && apiStatuses.fixedHoldings === "complete",
    },
    apiStatuses,
    lockedProductListComplete: lockedSnapshot?.productListComplete ?? false,
    lockedPositionListComplete: lockedSnapshot?.positionListComplete ?? false,
    productListsComplete: flexibleSnapshot?.productListsComplete ?? false,
    positionListsComplete: flexibleSnapshot?.positionListsComplete ?? false,
  };
}
