import { diagnosticErrorKind, syncDiagnostic } from "../sync-diagnostics";

/** A priced ERC-4626 share balance at one provider and one block. */
export type UsdcVaultHolding = {
  amount: number;
  updatedAt: string;
  blockNumber: string;
};

type Vault<Id> = { id: Id; address: string };
type Source<Id> = {
  chainId: number;
  endpoints: readonly string[];
  vaults: readonly Vault<Id>[];
  usdc?: string;
};

const endpointTimeoutMs = 8_000;
const maxSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);
const zero = BigInt(0);
const readFailure = "金库持仓读取失败";

class WalletRpcError extends Error {
  constructor(readonly operation: string, readonly outcome: string, readonly httpStatus?: number) {
    super(readFailure);
  }
}

/** Never combine shares and prices from different providers. Only retry failed vaults. */
export async function readUsdcVaults<Id extends string>(wallet: string, source: Source<Id>) {
  const results: Partial<Record<Id, UsdcVaultHolding>> = {};
  for (const endpoint of source.endpoints) {
    const pending = source.vaults.filter(({ id }) => !results[id]);
    if (!pending.length) break;
    try {
      await readEndpoint(endpoint, wallet, source, pending, results);
    } catch (error) {
      // Keep successful reads if another vault times out.
      logWalletRpcError(endpoint, source.chainId, error);
    }
  }
  return results;
}

async function readEndpoint<Id extends string>(
  endpoint: string, wallet: string, source: Source<Id>, pending: readonly Vault<Id>[],
  results: Partial<Record<Id, UsdcVaultHolding>>,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextId = 0;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new WalletRpcError("provider", "timeout_or_abort"));
    }, endpointTimeoutMs);
  });

  async function call(method: string, params: unknown[], operation = method) {
    if (controller.signal.aborted) throw new Error(readFailure);
    const id = ++nextId;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: controller.signal,
      cache: "no-store",
      redirect: "manual",
    }).catch((error) => { throw new WalletRpcError(operation, diagnosticErrorKind(error, controller.signal.aborted)); });
    if (controller.signal.aborted) throw new Error(readFailure);
    if (!response.ok) throw new WalletRpcError(operation, "http_error", response.status);
    const payload: unknown = await response.json().catch(() => { throw new WalletRpcError(operation, "invalid_json", response.status); });
    if (controller.signal.aborted) throw new Error(readFailure);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new WalletRpcError(operation, "invalid_response");
    const record = payload as Record<string, unknown>;
    if (record.jsonrpc !== "2.0" || record.id !== id) throw new WalletRpcError(operation, "invalid_response");
    if ("error" in record) throw new WalletRpcError(operation, "rpc_error");
    if (!("result" in record)) throw new WalletRpcError(operation, "invalid_response");
    return record.result;
  }

  async function read() {
    if (parseQuantity(await call("eth_chainId", [])) !== BigInt(source.chainId)) throw new WalletRpcError("eth_chainId", "unexpected_chain");
    const blockNumber = parseQuantity(await call("eth_blockNumber", []));
    if (blockNumber <= zero) throw new Error(readFailure);
    const pinnedBlock = `0x${blockNumber.toString(16)}`;
    const block = await call("eth_getBlockByNumber", [pinnedBlock, false]);
    if (!block || typeof block !== "object" || Array.isArray(block)) throw new Error(readFailure);
    const record = block as Record<string, unknown>;
    if (parseQuantity(record.number) !== blockNumber) throw new Error(readFailure);
    const timestamp = parseQuantity(record.timestamp);
    if (timestamp <= zero || timestamp > maxSafeInteger / BigInt(1000)) throw new Error(readFailure);
    const blockTime = Number(timestamp) * 1000;
    const date = new Date(blockTime);
    if (!Number.isFinite(date.getTime()) || blockTime > Date.now() + 5 * 60_000) throw new Error(readFailure);

    await Promise.all(pending.map(async ({ id, address: to }) => {
      try {
        const value = async (operation: string, data: string) => parseUint256(await call("eth_call", [{ to, data }, pinnedBlock], operation));
        if (source.usdc && await value("asset", "0x38d52e0f") !== BigInt(source.usdc)) throw new WalletRpcError("asset", "unexpected_asset");
        const shares = await value("balanceOf", `0x70a08231${wallet.slice(2).padStart(64, "0")}`);
        const assets = await value("convertToAssets", `0x07a2d13a${shares.toString(16).padStart(64, "0")}`);
        // Keep the exact integer through conversion. Dust shares may legitimately round down to zero.
        if (controller.signal.aborted || assets > maxSafeInteger || (shares === zero && assets !== zero)) throw new Error(readFailure);
        results[id] = { amount: Number(assets) / 1_000_000, updatedAt: date.toISOString(), blockNumber: pinnedBlock };
      } catch (error) {
        if (!controller.signal.aborted) logWalletRpcError(endpoint, source.chainId, error, id);
      }
    }));
  }

  try {
    await Promise.race([read(), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

function logWalletRpcError(endpoint: string, chainId: number, error: unknown, vault?: string) {
  // Log only the provider hostname and application-defined fields, never request parameters or error text.
  const failure = error instanceof WalletRpcError ? error : new WalletRpcError(vault ? "vault_result" : "block_result", "invalid_response");
  syncDiagnostic("wallet_rpc_error", {
    host: new URL(endpoint).hostname, chainId, vault, operation: failure.operation, outcome: failure.outcome, httpStatus: failure.httpStatus,
  }, true);
}

function parseQuantity(value: unknown) {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value) || value.length > 66) throw new Error(readFailure);
  return BigInt(value);
}

function parseUint256(value: unknown) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(readFailure);
  return BigInt(value);
}
