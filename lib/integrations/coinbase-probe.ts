import { Buffer } from "node:buffer";
import { createPrivateKey } from "node:crypto";
import { SignJWT } from "jose";
import type { EarnCheck } from "../earn-check";
import { exchangeFetch, stopCapabilityProbeOnError } from "../exchange-fetch";
import { parseExchangeNumber } from "../exchange-number";

const host = "api.coinbase.com";
const base = "/api/v3/brokerage";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
type Credential = { apiKey: string; apiSecret: string };
type RecordValue = Record<string, unknown>;

function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A password input may strip line breaks. CDP downloads may instead contain literal \n.
async function signingKey(secret: string) {
  const pem = secret.trim().replace(/\\[rn]/g, "");
  const match = /^-----BEGIN (EC PRIVATE KEY|PRIVATE KEY)-----([a-zA-Z0-9+/=\s]+)-----END \1-----$/.exec(pem);
  if (!match) throw new Error("Invalid ECDSA key");
  const key = createPrivateKey({
    key: Buffer.from(match[2].replace(/\s/g, ""), "base64"),
    type: match[1] === "EC PRIVATE KEY" ? "sec1" : "pkcs8",
    format: "der",
  });
  // WebCrypto enforces the expected curve and algorithm, also for PKCS#8 input.
  const der = key.export({ type: "pkcs8", format: "der" });
  return crypto.subtle.importKey("pkcs8", new Uint8Array(der), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

function check(item: string, path: string): EarnCheck {
  return { item, path: base + path, method: "GET", status: "not_checked" };
}

function partial(check: EarnCheck, note: string) {
  check.status = "partial";
  check.note = note;
}

function fail(check: EarnCheck, note: string) {
  check.status = "error";
  check.note = note;
  stopCapabilityProbeOnError();
}

function hasRewardEligibility(row: RecordValue) {
  return ["usdc_rewards_enabled", "usdc_rewards_eligible", "rewards_enabled", "rewards_eligible"]
    .some((name) => typeof row[name] === "boolean");
}

function hasRewardRate(row: RecordValue) {
  return ["usdc_rewards_apy", "usdc_rewards_rate", "rewards_apy", "rewards_rate"]
    .some((name) => (parseExchangeNumber(row[name]) ?? -1) >= 0);
}

/** Coinbase personal View key. Keep all balances, account IDs, types and cursors inside this call. */
export async function probeCoinbase({ apiKey, apiSecret }: Credential): Promise<EarnCheck[]> {
  const permissions = check("API 只读权限", "/key_permissions");
  const accounts = check("账户余额字段", "/accounts");
  const portfolios = check("投资组合列表", "/portfolios");
  const positions = check("USDC Rewards 与 Lending 字段", "/portfolios/{portfolio_uuid}");
  const checks = [permissions, accounts, portfolios, positions];
  // kid and sub are readable JWT metadata. Never put pasted PEM or a key JSON there.
  if (!/^[a-zA-Z0-9_/-]+$/.test(apiKey) || apiKey.startsWith("-----")) {
    fail(permissions, "请核对完整的 API Key Name。");
    return checks;
  }
  let active = permissions;
  let key: CryptoKey;
  try {
    key = await signingKey(apiSecret);
  } catch {
    fail(permissions, "请检查是否使用 Coinbase ECDSA 私钥，包含完整的 PEM 首尾标记。");
    return checks;
  }

  async function get(step: EarnCheck, path = step.path, search = "") {
    active = step;
    const now = Math.floor(Date.now() / 1000);
    // Coinbase signs the request path without the query. A fresh token is needed for every request.
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
    const token = await new SignJWT({ uri: `GET ${host}${path}` })
      .setProtectedHeader({ alg: "ES256", kid: apiKey, nonce, typ: "JWT" })
      .setIssuer("cdp").setSubject(apiKey).setNotBefore(now).setExpirationTime(now + 120).sign(key);
    const response = await exchangeFetch(`https://${host}${path}${search}`, {
      method: "GET", headers: { Authorization: `Bearer ${token}` },
      redirect: "manual", signal: AbortSignal.timeout(7000), cache: "no-store",
    }, { retry: false });
    if (!response.ok) {
      step.httpStatus = response.status;
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Coinbase request failed");
    }
    const data: unknown = await response.json();
    if (!record(data) || data.error || data.code) throw new Error("Invalid Coinbase response");
    return data;
  }

  try {
    const access = await get(permissions);
    if (access.can_view !== true || access.can_trade !== false || access.can_transfer !== false) {
      fail(permissions, "未确认凭证仅有 View 权限，请关闭 Trade 和 Transfer 后重试。");
      return checks;
    }
    permissions.status = "checked";

    const cursors = new Set<string>();
    let cursor = "";
    let eligibility = false;
    let rate = false;
    let incomplete = false;
    for (;;) {
      const search = new URLSearchParams({ limit: "250" });
      if (cursor) search.set("cursor", cursor);
      const page = await get(accounts, accounts.path, "?" + search);
      if (!Array.isArray(page.accounts) || typeof page.has_next !== "boolean") {
        incomplete = true;
        break;
      }
      for (const row of page.accounts) {
        if (!record(row) || typeof row.currency !== "string" || !row.currency) {
          incomplete = true;
          continue;
        }
        if (row.currency !== "USDC") continue;
        if (!record(row.available_balance) || row.available_balance.currency !== "USDC"
          || (parseExchangeNumber(row.available_balance.value) ?? -1) < 0) incomplete = true;
        eligibility ||= hasRewardEligibility(row);
        rate ||= hasRewardRate(row);
      }
      if (!page.has_next) break;
      if (typeof page.cursor !== "string" || !page.cursor.trim() || page.cursor.length > 2048
        || cursors.has(page.cursor) || cursors.size >= 9) {
        incomplete = true;
        break;
      }
      cursor = page.cursor;
      cursors.add(cursor);
    }
    if (incomplete) partial(accounts, "账户分页或字段不完整，无法确认计息范围。");
    else {
      accounts.status = "checked";
      accounts.note = "普通账户余额不能作为 USDC 计息本金。";
    }

    const list = await get(portfolios);
    // Never put a portfolio name or an untrusted path from the response in a URL.
    const id = access.portfolio_uuid;
    if (typeof id !== "string" || !uuid.test(id) || !Array.isArray(list.portfolios)
      || !list.portfolios.some((p) => record(p) && p.uuid === id && !p.deleted)) {
      partial(portfolios, "无法确认此 Key 对应的投资组合，跳过明细查询。");
      return checks;
    }
    portfolios.status = "checked";

    const { breakdown } = await get(positions, portfolios.path + "/" + id);
    if (!record(breakdown) || !record(breakdown.portfolio) || breakdown.portfolio.uuid !== id
      || !Array.isArray(breakdown.spot_positions)) {
      partial(positions, "无法确认投资组合明细的范围或结构。");
      return checks;
    }
    let lending = false;
    for (const row of breakdown.spot_positions) {
      if (!record(row) || typeof row.asset !== "string" || !row.asset) {
        partial(positions, "投资组合明细缺少必要字段。");
        return checks;
      }
      if (row.asset !== "USDC") continue;
      if (typeof row.account_type !== "string" || !row.account_type
        || (parseExchangeNumber(row.total_balance_crypto) ?? -1) < 0) {
        partial(positions, "USDC 明细缺少可识别的账户分类或余额字段。");
        return checks;
      }
      eligibility ||= hasRewardEligibility(row);
      rate ||= hasRewardRate(row);
      lending ||= row.account_type === "ACCOUNT_TYPE_RETAIL_DEFI_LEND" || row.account_type === "ACCOUNT_TYPE_DEFI_YIELD";
    }
    positions.status = "checked";
    positions.note = [
      eligibility ? "发现奖励资格或开关字段，含义待确认。" : "未确认奖励资格或开关。",
      rate ? "发现奖励利率字段，口径待确认。" : "未确认个人奖励利率。",
      lending ? "发现 DeFi 分类，需核实金库对应关系。" : "未确认独立的 USDC 借贷分类。",
    ].join("");
  } catch {
    const message = active.httpStatus === 401 || active.httpStatus === 403
      ? "请检查完整 API Key Name、ECDSA 私钥、View 权限和 IP 白名单。"
      : active.httpStatus === 429 ? "请求受限，请稍后重试。" : "接口请求失败或响应无法读取。";
    fail(active, message);
  }
  return checks;
}
