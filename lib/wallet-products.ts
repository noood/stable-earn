import { COINBASE_LENDING_ACCOUNT_ID, COINBASE_LENDING_CHAIN_ID, COINBASE_LENDING_VAULTS } from "./integrations/coinbase-lending";
import { buildPlatformProductIdentity } from "./product-identity";
import { bitgetWalletRate } from "./bitget-wallet-product";
import type { LiveRate } from "./live-rates";

/** Both Coinbase vaults are separately addressable, even on one wallet. */
export const coinbaseVaultProducts = COINBASE_LENDING_VAULTS.map((vault) => ({
  ...vault,
  ...buildPlatformProductIdentity({
    accountId: COINBASE_LENDING_ACCOUNT_ID,
    asset: "USDC",
    productType: "flexible",
    externalProductId: `${COINBASE_LENDING_CHAIN_ID}:${vault.address}`,
  }),
}));

export function coinbaseLendingRates(): LiveRate[] {
  return coinbaseVaultProducts.map(({ identityKey, externalProductId, label }) => ({
    ...bitgetWalletRate(),
    productId: identityKey,
    identityKey,
    externalProductId,
    name: label,
    productVariant: label,
    catalog: {
      accountId: COINBASE_LENDING_ACCOUNT_ID,
      exchange: "coinbase-lending",
      region: "base",
      asset: "USDC",
      holdingDataMode: "api",
      apiAccess: "public",
    },
  }));
}
