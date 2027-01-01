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

/** Never combine shares and prices from different providers. Only retry failed vaults. */
export async function readUsdcVaults<Id extends string>(wallet: string, source: Source<Id>) {
  const results: Partial<Record<Id, UsdcVaultHolding>> = {};
  for (const endpoint of source.endpoints) {
    const pending = source.vaults.filter(({ id }) => !results[id]);
    if (!pending.length) break;
    try {
      await readEndpoint(endpoint, wallet, source, pending, results);
    } catch {
      // Keep successful reads if another vault times out. Provider errors may contain private data.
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
      reject(new Error(readFailure));
    }, endpointTimeoutMs);
  });

  async function call(method: string, params: unknown[]) {
    if (controller.signal.aborted) throw new Error(readFailure);
    const id = ++nextId;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: controller.signal,
      cache: "no-store",
      redirect: "manual",
    });
    if (!response.ok || controller.signal.aborted) throw new Error(readFailure);
    const payload: unknown = await response.json();
    if (controller.signal.aborted || !payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error(readFailure);
    const record = payload as Record<string, unknown>;
    if (record.jsonrpc !== "2.0" || record.id !== id || "error" in record || !("result" in record)) throw new Error(readFailure);
    return record.result;
  }

  async function read() {
    if (parseQuantity(await call("eth_chainId", [])) !== BigInt(source.chainId)) throw new Error(readFailure);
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

    await Promise.allSettled(pending.map(async ({ id, address: to }) => {
      const value = async (data: string) => parseUint256(await call("eth_call", [{ to, data }, pinnedBlock]));
      if (source.usdc && await value("0x38d52e0f") !== BigInt(source.usdc)) throw new Error(readFailure);
      const shares = await value(`0x70a08231${wallet.slice(2).padStart(64, "0")}`);
      const assets = await value(`0x07a2d13a${shares.toString(16).padStart(64, "0")}`);
      // Keep the exact integer through conversion. Dust shares may legitimately round down to zero.
      if (controller.signal.aborted || assets > maxSafeInteger || (shares === zero && assets !== zero)) throw new Error(readFailure);
      results[id] = { amount: Number(assets) / 1_000_000, updatedAt: date.toISOString(), blockNumber: pinnedBlock };
    }));
  }

  try {
    await Promise.race([read(), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

function parseQuantity(value: unknown) {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value) || value.length > 66) throw new Error(readFailure);
  return BigInt(value);
}

function parseUint256(value: unknown) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(readFailure);
  return BigInt(value);
}
