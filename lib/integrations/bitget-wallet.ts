import { readUsdcVaults, type UsdcVaultHolding } from "./usdc-vault";

/** The first wallet integration deliberately follows one verified Morph vault. */
export const BGW_ACCOUNT_ID = "bitget-wallet-morph";
export const BGW_CHAIN_ID = 2818;
export const BGW_VAULT_ADDRESS = "0x9131eb40bd0bdce73c72755f1bb2cf39a9453341";
export const BGW_IDENTITY_KEY = `${BGW_ACCOUNT_ID}:${BGW_CHAIN_ID}:${BGW_VAULT_ADDRESS}`;

export type BitgetWalletHolding = UsdcVaultHolding;

/** Read-only: no wallet signature, transaction history, allowance or trade calls. */
export async function fetchBitgetWalletHolding(address: string): Promise<BitgetWalletHolding> {
  if (typeof address !== "string" || !/^0x[0-9a-f]{40}$/i.test(address)) {
    throw new Error("Morph 钱包地址格式不正确");
  }
  const { gauntlet } = await readUsdcVaults(address.toLowerCase(), {
    chainId: BGW_CHAIN_ID,
    endpoints: ["https://rpc.morph.network", "https://rpc-bgw.morph.network"],
    vaults: [{ id: "gauntlet", address: BGW_VAULT_ADDRESS }],
  });
  if (!gauntlet) throw new Error("Bitget Wallet · Morph 持仓读取失败");
  return gauntlet;
}
