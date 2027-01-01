import { withCapabilityProbeRequestGuard } from "./exchange-fetch";
import { probeKraken } from "./integrations/kraken-probe";
import { probeCoinbase } from "./integrations/coinbase-probe";
import { earnCheckAccounts } from "./platform-display";

export type EarnCheck = {
  item: string;
  method: "GET" | "POST";
  path: string;
  status: "returned" | "empty" | "checked" | "partial" | "error" | "not_checked" | "unsupported";
  note?: string;
  asset?: string;
  productType?: string;
  rows?: Array<Record<string, string | number | boolean | null>>;
  issues?: string[];
  fieldEvidence?: string[];
  httpStatus?: number;
  retryAfterSeconds?: number;
};

type Credential = { apiKey: string; apiSecret: string };
export type EarnCheckAccountId = (typeof earnCheckAccounts)[number]["id"];
const sources = {
  kraken: { probe: probeKraken, host: "api.kraken.com", permission: "Query Funds" },
  coinbase: { probe: probeCoinbase, host: "api.coinbase.com", permission: "View" },
};

const labels = {
  returned: "有数据", empty: "成功但空", checked: "接口调用成功", partial: "部分返回",
  error: "请求失败", not_checked: "未检查", unsupported: "项目没有可用接口",
  not_configured: "未配置",
};

function reportItem(id: EarnCheckAccountId, platform: string, checkedAt: string, check: EarnCheck | null) {
  const { host, permission } = sources[id];
  const status = check?.status ?? "not_configured";
  const skipped = status === "not_configured" || status === "not_checked" || status === "unsupported";
  const api = {
    mode: "authenticated", method: check?.method ?? null, host, path: check?.path ?? null,
    requiredPermission: permission,
    officialDocs: id === "kraken"
      ? ["https://docs.kraken.com/exchange/guides/rest/earn", "https://docs.kraken.com/api-reference/account-data/get-api-key-info"]
      : ["https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/rest-scopes"],
  };
  return {
    accountId: id, platform,
    item: check?.item ?? "凭证", asset: check?.asset, productType: check?.productType,
    dailySyncStatus: "仅探测",
    api,
    result: {
      status, label: labels[status], checkedAt: skipped ? null : checkedAt,
      complete: skipped ? null : status !== "partial" && status !== "error",
      note: check?.note, httpStatus: check?.httpStatus,
      issues: check?.issues,
      fieldEvidence: check?.fieldEvidence,
      // Only the strategy list has product data suitable for export.
      ...(id === "kraken" && check?.item === "product_apr" ? { rows: check.rows ?? [] } : {}),
    },
  };
}

/** An explicit local scope. Never load or probe other exchanges here. */
export async function probeEarnCapabilities(
  credentials: Partial<Record<EarnCheckAccountId, Credential>>,
  accountId?: EarnCheckAccountId,
) {
  const generatedAt = new Date().toISOString();
  const accounts = earnCheckAccounts.filter(({ id }) => !accountId || accountId === id);
  const checks: ReturnType<typeof reportItem>[] = [];
  const guard = await withCapabilityProbeRequestGuard(async () => {
    for (const { id, label } of accounts) {
      const credential = credentials[id];
      if (!credential) {
        checks.push(reportItem(id, label, generatedAt, null));
        continue;
      }
      let results: EarnCheck[];
      try {
        results = await sources[id].probe(credential);
      } catch {
        return { platform: label, note: undefined, retryAfterSeconds: undefined };
      }
      for (const check of results) checks.push(reportItem(id, label, generatedAt, check));
      const error = results.find((entry) => entry.status === "error");
      if (error) {
        return { platform: label, note: error.note, retryAfterSeconds: error.retryAfterSeconds };
      }
    }
  }, { stopOnError: true });
  const failed = guard.result;
  const stopReason = failed?.retryAfterSeconds !== undefined ? "rate_limited" : guard.stopReason;
  if (stopReason === "request_failed" || (!stopReason && failed)) {
    const message = failed?.note ?? "检测失败，请检查只读权限、密钥和 IP 白名单。";
    return { error: `${failed?.platform ?? "API"} 检测已停止。${message}`, status: 502 };
  }
  return {
    generatedAt, dataChangesCommitted: false, includesHoldingAmounts: false, cooldownRecorded: false,
    checkedScopeCount: accounts.filter(({ id }) => credentials[id]).length, checkedItemCount: checks.length, checks,
    requestSafety: {
      requestsStarted: guard.requestsStarted, requestLimit: guard.requestLimit,
      concurrencyLimit: guard.concurrencyLimit, stopReason,
      rateLimitedPlatform: stopReason === "rate_limited" ? failed?.platform : undefined,
      retryAfterSeconds: guard.retryAfterSeconds ?? failed?.retryAfterSeconds,
    },
  };
}
