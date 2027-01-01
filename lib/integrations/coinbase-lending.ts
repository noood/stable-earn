import { normalizeWalletAddress } from "../wallet-address";
import { COINBASE_LENDING_CHAIN_ID, COINBASE_LENDING_VAULTS } from "../coinbase-lending-config";
import { readUsdcVaults, type UsdcVaultHolding } from "./usdc-vault";

export { COINBASE_LENDING_ACCOUNT_ID, COINBASE_LENDING_CHAIN_ID, COINBASE_LENDING_VAULTS } from "../coinbase-lending-config";

export type CoinbaseLendingVaultId = (typeof COINBASE_LENDING_VAULTS)[number]["id"];
export type CoinbaseLendingHoldings = Partial<Record<CoinbaseLendingVaultId, UsdcVaultHolding>>;

/** Only onchain shares held by the specified wallet. A missing vault is a failed read, never a zero. */
export async function fetchCoinbaseLendingHoldings(address: string): Promise<CoinbaseLendingHoldings> {
  const wallet = normalizeWalletAddress(address);
  if (!wallet) throw new Error("Base 钱包地址格式不正确");
  const holdings = await readUsdcVaults(wallet, {
    chainId: COINBASE_LENDING_CHAIN_ID,
    endpoints: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    vaults: COINBASE_LENDING_VAULTS,
    usdc: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  });
  if (!Object.keys(holdings).length) throw new Error("Coinbase Lending · Base 持仓读取失败");
  return holdings;
}
