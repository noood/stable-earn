/** User-visible labels only; account identities and API capabilities stay separate. */
export const accountDisplayNames = {
  "binance-global": "Binance Global",
  "binance-bahrain": "Binance Bahrain",
  "bybit-global": "Bybit Global",
  "bybit-eu": "Bybit EU",
  "bitget-global": "Bitget",
  "bitget-wallet-morph": "Bitget Wallet",
  kraken: "Kraken",
  "coinbase-lending-base": "Coinbase",
  "okx-global": "OKX",
  "mexc-ph": "MEXC PH",
  "mexc-uk": "MEXC UK",
} as const;

export const walletSources = [
  { id: "bitget-wallet-morph", label: accountDisplayNames["bitget-wallet-morph"], description: "自动同步 Morph 链上 Gauntlet 金库的 USDC 持仓" },
  { id: "coinbase-lending-base", label: "Coinbase Lending", description: "自动同步 Base 链上 Core 和 High Yield 金库的 USDC 持仓" },
] as const;

export type WalletSource = (typeof walletSources)[number];

export function platformProductName(platform: string, variant?: string) {
  return variant ? `${platform} ${variant}` : platform;
}

export function walletSettingsUrl(source: WalletSource) {
  return source.id === "bitget-wallet-morph" ? "/private/api/wallet" : `/private/api/wallet?accountId=${source.id}`;
}

/** Capability reports combine the two MEXC markets and keep regions separately. */
export function capabilityPlatformName(accountId: string) {
  if (accountId === "mexc-ph" || accountId === "mexc-uk") return "MEXC";
  return accountDisplayNames[accountId as keyof typeof accountDisplayNames] ?? accountId;
}

// Local diagnostics can run independently of the routine sync configuration.
export const earnCheckAccounts = [
  { id: "kraken", label: "Kraken", requiresPassphrase: false, syncDescription: "仅勾选 Query Funds，查询理财产品和持仓接口。" },
  { id: "coinbase", label: "Coinbase", requiresPassphrase: false, syncDescription: "仅勾选 View，使用 ECDSA 密钥检查 USDC 奖励和借贷字段。" },
] as const;
