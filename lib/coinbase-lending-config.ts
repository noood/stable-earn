export const COINBASE_LENDING_ACCOUNT_ID = "coinbase-lending-base";
export const COINBASE_LENDING_CHAIN_ID = 8453;
export const COINBASE_LENDING_SHARED_LIMIT = 5_000_000;
export const COINBASE_LENDING_VAULTS = [
  { id: "core", label: "Core", address: "0xbeef010f9cb27031ad51e3333f9af9c6b1228183" },
  { id: "high-yield", label: "High Yield", address: "0xbeeff2490feffa212fac2f6553682c219e6a8845" },
] as const;
