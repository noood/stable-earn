export type ExchangeRequest = { input: string; init?: RequestInit };

/**
 * Signed requests carry a timestamp and an abort signal that are only valid
 * for one attempt. Build each attempt (and its own timeout) here so a retry
 * after Retry-After is re-signed instead of reusing a stale request.
 */
export function signedExchangeRequests(
  build: () => Promise<{ input: string; headers: Record<string, string> }> | { input: string; headers: Record<string, string> },
  timeoutMs = 7000,
) {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const next = async (): Promise<ExchangeRequest> => {
    const { input, headers } = await build();
    const controller = new AbortController();
    timers.push(setTimeout(() => controller.abort(), timeoutMs));
    return { input, init: { signal: controller.signal, headers } };
  };
  return { next, clear: () => { for (const timer of timers) clearTimeout(timer); } };
}
