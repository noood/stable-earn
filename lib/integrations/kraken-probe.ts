import { assets, isAsset, type Asset } from "../domain";
import type { EarnCheck } from "../earn-check";
import { exchangeFetch, stopCapabilityProbeOnError } from "../exchange-fetch";
import { parseExchangeNumber } from "../exchange-number";
import { diagnosticErrorKind } from "../sync-diagnostics";

type Credential = { apiKey: string; apiSecret: string };
type ObjectRow = Record<string, unknown>;
type ProductRow = NonNullable<EarnCheck["rows"]>[number];
const keyInfo = { item: "API 只读权限", method: "POST", path: "/0/private/GetApiKeyInfo" } as const;
const strategies = { item: "product_apr", method: "POST", path: "/0/private/Earn/Strategies" } as const;
const allocations = { item: "holding", method: "POST", path: "/0/private/Earn/Allocations" } as const;
const termFields = ["term_days", "term_months", "term_seconds", "duration_days", "duration_months", "duration_seconds", "duration", "period"] as const;
const termCandidateFields = [...termFields, "term", "lockup_period", "lock_period", "lock_duration", "fixed_term", "duration_unit"] as const;
const dateFields = ["start_date", "end_date", "start_time", "end_time", "expires", "maturity", "maturity_date", "matures_at"] as const;
const rateFields = ["fixed_rate", "locked_rate", "fixed_apr", "locked_apr", "fixed_apy", "locked_apy"] as const;
const allocationIssues = {
  more_pages: "持仓列表还有后续页。",
  invalid_row: "有持仓记录结构无效。",
  duplicate_strategy: "同一策略返回多条持仓。",
  missing_asset: "有持仓记录缺少币种。",
  missing_strategy_id: "有持仓记录缺少策略 ID。",
  unmatched_zero_allocation: "有零余额历史记录未匹配到产品策略。",
  unmatched_strategy: "有持仓记录未匹配到产品策略。",
  strategy_asset_mismatch: "有持仓记录与产品策略的币种不一致。",
  invalid_amount: "有持仓记录的金额字段缺失或无法读取。",
};
type EarnEndpoint = typeof strategies | typeof allocations;
const encoder = new TextEncoder();
let lastNonce = 0;

function object(value: unknown): ObjectRow | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as ObjectRow;
}

async function sign(path: string, body: string, nonce: number, secret: string) {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), (c) => c.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(nonce) + body));
  const prefix = encoder.encode(path);
  const message = new Uint8Array(prefix.length + digest.byteLength);
  message.set(prefix);
  message.set(new Uint8Array(digest), prefix.length);
  const signature = await crypto.subtle.sign("HMAC", key, message);
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

function failureReason(status: number, errors: unknown[]) {
  const matches = (pattern: RegExp) => errors.some((error) => typeof error === "string" && pattern.test(error));
  if (status === 429 || status === 418 || matches(/rate limit|throttled|temporary lockout|temporarily locked out/i)) {
    return { note: "请求受限，请稍后重试。", retryAfterSeconds: 60 };
  }
  if (matches(/invalid nonce/i)) return { note: "请求序号无效，请检查系统时间及 API Key 是否由其他程序共用。" };
  if (matches(/permission denied/i)) return { note: "请核对 Query Funds 只读权限。" };
  if (status === 401 || status === 403 || matches(/invalid key|invalid signature|invalid api key/i)) {
    return { note: "拒绝访问，请检查 API Key、私钥及 IP 白名单。" };
  }
  return { note: "请求失败或响应格式异常。" };
}

type Page = { items: unknown[]; partial: boolean; cursor?: string };
type Failure = { failure: EarnCheck };
function request(credential: Credential, endpoint: typeof keyInfo): Promise<{ checked: true } | Failure>;
function request(credential: Credential, endpoint: EarnEndpoint): Promise<Page | Failure>;
function request(credential: Credential, endpoint: typeof strategies, cursor: string): Promise<Page | Failure>;
async function request(credential: Credential, endpoint: typeof keyInfo | EarnEndpoint, cursor?: string): Promise<{ checked: true } | Page | Failure> {
  function fail(note: string, httpStatus?: number, retryAfterSeconds?: number) {
    stopCapabilityProbeOnError();
    return { failure: { ...endpoint, status: "error" as const, note, httpStatus, retryAfterSeconds } };
  }
  const nonce = lastNonce = Math.max(lastNonce + 1, Date.now());
  // The allocation endpoint includes historical zero balances by default.
  const body = JSON.stringify(endpoint.path === allocations.path ? { nonce, hide_zero_allocations: true } : { nonce, cursor });
  let signature: string;
  try {
    signature = await sign(endpoint.path, body, nonce, credential.apiSecret);
  } catch {
    return fail("请检查私钥格式。");
  }
  const signal = AbortSignal.timeout(8000);
  try {
    const response = await exchangeFetch("https://api.kraken.com" + endpoint.path, {
      method: endpoint.method, body, signal, redirect: "manual", cache: "no-store",
      headers: { "API-Key": credential.apiKey, "API-Sign": signature, "Content-Type": "application/json" },
    }, { retry: false });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return fail("已拒绝接口重定向。", response.status);
    }
    const data = object(await response.json().catch(() => null));
    // Kraken may return a business error (including throttling) with HTTP 200.
    if (!response.ok || !Array.isArray(data?.error) || data.error.length) {
      const reason = failureReason(response.status, Array.isArray(data?.error) ? data.error : []);
      return fail(reason.note, response.status, reason.retryAfterSeconds);
    }
    const result = object(data.result);
    if (endpoint.path === keyInfo.path) {
      // Discard the rest of the key metadata, including identifiers and IP restrictions.
      const permissions = result?.permissions;
      if (!Array.isArray(permissions) || permissions.length !== 1 || permissions[0] !== "query-funds") {
        return fail("无法确认凭证为只读，请仅勾选 Query Funds 后重试。", response.status);
      }
      return { checked: true };
    }
    if (!Array.isArray(result?.items)) return fail("未返回有效列表。", response.status);
    // Kraken documents unpaged responses. Only Strategies defines a cursor
    // parameter. Once paging starts, require an explicit null to confirm the end.
    const next = result.next_cursor;
    const more = result.has_more === true || result.has_next === true;
    const end = next === null || (next === undefined && cursor === undefined);
    const validCursor = typeof next === "string" && /^[!-~]{1,1024}$/.test(next);
    return { items: result.items, partial: !end || more, cursor: validCursor ? next : undefined };
  } catch (error) {
    if (diagnosticErrorKind(error) === "subrequest_limit_exceeded") return fail("本次同步达到服务端子请求上限。");
    return fail(signal.aborted ? "请求超时。" : "连接失败。");
  }
}

async function readStrategies(credential: Credential, followCursor: boolean): Promise<(Page & { interrupted?: EarnCheck }) | Failure> {
  const first = await request(credential, strategies);
  if ("failure" in first || !followCursor) return first;
  const seen = new Set<string>();
  let page = first;
  // Cap the number of signed requests. Unexpected or repeated cursors keep
  // partial=true so neither the catalog nor cached holdings can be cleared.
  for (let count = 1; count < 5 && page.cursor && !seen.has(page.cursor); count++) {
    seen.add(page.cursor);
    const next = await request(credential, strategies, page.cursor);
    if ("failure" in next) return { ...page, interrupted: next.failure };
    page = { ...next, items: page.items.concat(next.items) };
  }
  return page;
}

function normalizeAsset(asset: unknown) {
  if (asset === "XBT" || asset === "XXBT") return "BTC";
  return isAsset(asset) ? asset : undefined;
}

function nonNegative(value: unknown) {
  const number = parseExchangeNumber(value);
  return number !== undefined && number >= 0 ? number : null;
}

function collectFields(evidence: Set<string>, row: ObjectRow, fields: readonly string[], prefix = "") {
  for (const field of fields) {
    if (!Object.hasOwn(row, field)) continue;
    const value = row[field];
    const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    evidence.add(prefix + field + " (" + type + ")");
  }
}

function strategyRow(id: string, strategy: ObjectRow, lock: ObjectRow) {
  const estimates = object(strategy.apr_estimate);
  const yieldSource = object(strategy.yield_source)?.type;
  const userCap = nonNegative(strategy.user_cap);
  let userCapStatus: string;
  if (!Object.hasOwn(strategy, "user_cap")) userCapStatus = "absent";
  else if (strategy.user_cap === null) userCapStatus = "explicit_null";
  else if (userCap === null) userCapStatus = "invalid";
  else userCapStatus = userCap === 0 ? "zero" : "positive";
  const terms: Partial<Record<typeof termFields[number], number | null>> = {};
  // A payment frequency or an unstaking delay is not the investment term.
  if (lock.type === "timed") {
    for (const field of termFields) {
      if (Object.hasOwn(lock, field)) terms[field] = nonNegative(lock[field]);
    }
  }
  return {
    ...terms,
    id,
    lockType: String(lock.type),
    yieldSource: yieldSource === "staking" || yieldSource === "off_chain" ? yieldSource : null,
    canAllocate: typeof strategy.can_allocate === "boolean" ? strategy.can_allocate : null,
    aprLowPercent: nonNegative(estimates?.low),
    aprHighPercent: nonNegative(estimates?.high),
    userCap,
    userCapStatus,
    minimumUsd: nonNegative(strategy.user_min_allocation),
  };
}

export type KrakenStrategy = ReturnType<typeof strategyRow> & { asset: Asset };
type StrategyFilter = (asset: Asset, lockType: string) => boolean;

function strategyChecks(page: Page, credential: Credential, include?: StrategyFilter) {
  const products = new Map<Asset, ProductRow[]>(assets.map((asset) => [asset, []]));
  const termEvidence = new Map<Asset, Set<string>>();
  const incomplete = new Set<Asset>();
  // null denotes a known, excluded strategy. Unknown IDs must never be guessed.
  const byId = new Map<string, KrakenStrategy | null>();
  const seen = new Set<string>();
  let partial = page.partial;
  for (const input of page.items) {
    const strategy = object(input);
    const lock = object(strategy?.lock_type);
    const id = strategy?.id;
    const validId = typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id)
      && id !== credential.apiKey && id !== credential.apiSecret;
    const asset = normalizeAsset(strategy?.asset);
    if (validId) {
      if (seen.has(id)) {
        const previous = byId.get(id);
        if (previous) incomplete.add(previous.asset);
        if (asset) incomplete.add(asset);
        byId.delete(id);
        continue;
      }
      seen.add(id);
    }
    if (lock?.type === "bonded") {
      if (validId) byId.set(id, null);
      continue;
    }
    if (!strategy || typeof strategy.asset !== "string" || !strategy.asset.trim()) {
      partial = true;
      continue;
    }
    const type = lock?.type;
    const recognized = type === "instant" || type === "flex" || type === "timed";
    if (!asset || (include && recognized && !include(asset, type))) {
      if (validId) byId.set(id, null);
      continue;
    }
    if (!lock || !recognized || !validId) {
      incomplete.add(asset);
      continue;
    }
    const row = strategyRow(id, strategy, lock);
    byId.set(id, { ...row, asset });
    if (lock.type === "timed") {
      const fields = termEvidence.get(asset) ?? new Set<string>();
      collectFields(fields, strategy, [...termCandidateFields, ...dateFields]);
      collectFields(fields, lock, [...termCandidateFields, ...dateFields], "lock_type.");
      termEvidence.set(asset, fields);
    }
    const rows = products.get(asset)!;
    rows.push(row);
  }
  const checks = assets.map((asset): EarnCheck => {
    const valid = products.get(asset)!.filter((row) => byId.has(String(row.id)));
    const rows = valid.slice(0, 40);
    const truncated = partial || incomplete.has(asset) || (!include && valid.length > rows.length);
    const fields = termEvidence.get(asset);
    const note = [
      truncated ? "产品列表未读完或策略身份无法确认。" : "",
      fields ? (fields.size ? "发现定期期限候选字段，含义待核对。" : "未识别定期期限字段。") : "",
    ].join("");
    return {
      ...strategies, asset, rows, status: truncated ? "partial" : rows.length ? "returned" : "empty",
      ...(note ? { note } : {}),
      ...(fields ? { fieldEvidence: [...fields].sort() } : {}),
    };
  });
  return { checks, byId, partial: partial || incomplete.size > 0 };
}

function allocationCheck(page: Page, byId: Map<string, KrakenStrategy | null>) {
  const amounts = new Map<string, number>();
  const seen = new Set<string>();
  let term = false;
  let rate = false;
  const issues = new Set<keyof typeof allocationIssues>();
  const fields = new Set<string>();
  if (page.partial) issues.add("more_pages");
  for (const input of page.items) {
    const allocation = object(input);
    if (!allocation) {
      issues.add("invalid_row");
      continue;
    }
    const id = allocation.strategy_id;
    const hasId = typeof id === "string" && Boolean(id.trim());
    const expected = hasId ? byId.get(id) : undefined;
    if (expected === null) continue;
    const duplicate = expected && seen.has(expected.id);
    if (expected) {
      if (duplicate) amounts.delete(expected.id);
      seen.add(expected.id);
    }
    if (typeof allocation.native_asset !== "string" || !allocation.native_asset.trim()) {
      issues.add("missing_asset");
      continue;
    }
    const asset = normalizeAsset(allocation.native_asset);
    if (!asset && !expected) continue;
    const total = object(object(allocation.amount_allocated)?.total);
    const amount = nonNegative(total?.native);
    if (amount === null) issues.add("invalid_amount");
    if (!hasId) issues.add("missing_strategy_id");
    else if (expected === undefined) issues.add(amount === 0 ? "unmatched_zero_allocation" : "unmatched_strategy");
    else if (expected.asset !== asset) issues.add("strategy_asset_mismatch");
    if (!expected || expected.asset !== asset) continue;
    if (duplicate && amount !== null) {
      issues.add("duplicate_strategy");
      continue;
    }
    if (amount !== null) amounts.set(expected.id, amount);
    collectFields(fields, allocation, [...termCandidateFields, ...dateFields, ...rateFields]);
    // The schema doesn't guarantee fixed term fields. Look for explicit hints
    // only. Neither payout.period_end nor estimated_reward proves a locked rate.
    term ||= termFields
      .some((key) => (nonNegative(allocation[key]) ?? 0) > 0);
    rate ||= rateFields
      .some((key) => nonNegative(allocation[key]) !== null);
  }
  const timedSample = [...amounts].some(([id, amount]) => amount > 0 && byId.get(id)?.lockType === "timed");
  const reasons = [...issues];
  const check: EarnCheck = {
    ...allocations,
    status: reasons.length ? "partial" : "checked",
    ...(reasons.length ? { issues: reasons } : {}),
    fieldEvidence: [...fields].sort(),
    note: [
      ...reasons.map((issue) => allocationIssues[issue]),
      reasons.length ? "" : "仅在产品和持仓完整、策略 ID 和币种可核对时确认零持仓。",
      timedSample ? "已观察到可匹配的定期实仓样本。" : "未观察到可匹配的定期实仓样本。",
      term ? "发现期限候选字段。" : "未确认锁定期限字段。",
      rate ? "发现锁定利率候选字段。" : "未确认锁定利率字段。",
    ].join(""),
  };
  return { check, amounts, partial: reasons.length > 0 };
}

/** Keep the normalized private data separate from the exportable checks. */
export async function readKrakenEarn(credential: Credential, { include, followCursor = true }: { include?: StrategyFilter; followCursor?: boolean } = {}) {
  // Serial requests keep nonces ordered even when the worker clock does not advance.
  const access = await request(credential, keyInfo);
  const checks: EarnCheck[] = [];
  if ("failure" in access) {
    checks.push(access.failure, { ...strategies, status: "not_checked" }, { ...allocations, status: "not_checked" });
    return { checks };
  }
  checks.push({ ...keyInfo, status: "checked" });
  const page = await readStrategies(credential, followCursor);
  if ("failure" in page) {
    checks.push(page.failure, { ...allocations, status: "not_checked" });
    return { checks };
  }
  const products = strategyChecks(page, credential, include);
  if (page.interrupted) {
    checks.push(page.interrupted, { ...allocations, status: "not_checked" });
    return { checks, products };
  }
  checks.push(...products.checks);
  const positions = await request(credential, allocations);
  if ("failure" in positions) {
    checks.push(positions.failure);
    return { checks, products };
  }
  const holdings = allocationCheck(positions, products.byId);
  checks.push(holdings.check);
  return { checks, products, holdings };
}

/** Read-only probe. No account balances or holding IDs leave in the report. */
export async function probeKraken(credential: Credential): Promise<EarnCheck[]> {
  return (await readKrakenEarn(credential, { followCursor: false })).checks;
}
