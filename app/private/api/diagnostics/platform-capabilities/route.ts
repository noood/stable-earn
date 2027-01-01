import type { D1Database } from "@cloudflare/workers-types";
import { NextResponse } from "next/server";
import { credentialAccounts, loadCredential, loadCredentialsSettled } from "@/lib/credentials";
import { getDatabase, getUserIdentity } from "@/lib/db";
import { isAsset } from "@/lib/domain";
import { probePlatformCapabilities, type CapabilityProbeScope } from "@/lib/platform-capability-probe";
import { earnCheckAccounts } from "@/lib/platform-display";
import { probeEarnCapabilities, type EarnCheckAccountId } from "@/lib/earn-check";
import { isLocalDevelopmentRequest, isSameOriginMutation, privateResponseHeaders } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const activeCapabilityProbes = new Map<string, { key: string; promise: ReturnType<typeof runCapabilityProbe> }>();
const fallbackCooldownSeconds = 60;

type ProbeScope = CapabilityProbeScope | { earn: true; accountId?: EarnCheckAccountId };

// An invalid narrow query must never fall back to an all-platform scan.
function requestedScope(request: Request): ProbeScope | undefined | null {
  const params = new URL(request.url).searchParams;
  if (params.get("scope") === "earn") {
    if (!isLocalDevelopmentRequest(request)) return null;
    if (params.size === 1) return { earn: true };
    const account = earnCheckAccounts.find((item) => item.id === params.get("accountId"));
    return params.size === 2 && account ? { earn: true, accountId: account.id } : null;
  }
  if (!params.size) return undefined;
  const accountId = params.get("accountId");
  if (accountId === "kraken" && params.size === 1) return { accountId };
  if (accountId !== "bitget-global" || params.getAll("accountId").length !== 1) return null;
  if (params.size === 1) return { accountId };
  if (params.size !== 2) return null;
  const asset = params.get("asset");
  if (isAsset(asset)) return { accountId, asset };
  if (params.get("productType") === "cashplus") return { accountId, productType: "cashplus" };
  return null;
}

async function runCapabilityProbe(userId: string, db: D1Database, scope?: ProbeScope) {
  if (scope && "earn" in scope) {
    const saved: Parameters<typeof probeEarnCapabilities>[0] = {};
    for (const { id, label } of earnCheckAccounts) {
      if (scope.accountId && id !== scope.accountId) continue;
      try {
        const credential = await loadCredential(db, userId, id);
        if (credential) saved[id] = credential;
      } catch {
        return { error: `${label} 本地凭证无法读取，请重新配置。`, status: 409 };
      }
    }
    if (!Object.keys(saved).length) return { error: "请先添加 Kraken 或 Coinbase 的只读密钥。", status: 400 };
    return probeEarnCapabilities(saved, scope.accountId);
  }
  const { credentials, unreadable } = scope
    ? await loadCredentialsSettled(db, userId, scope.accountId)
    : await loadCredentialsSettled(db, userId);
  const invalid = credentialAccounts.filter(({ id, requiresPassphrase }) => {
    if (scope && id !== scope.accountId) return false;
    const saved = credentials[id];
    if (!saved) return unreadable.includes(id);
    const fields = [saved.apiKey, saved.apiSecret, ...(requiresPassphrase ? [saved.passphrase] : [])];
    return fields.some((value) => typeof value !== "string" || !value.trim());
  });
  if (invalid.length) {
    const platforms = invalid.map(({ label }) => label).join("、");
    return { error: `${platforms} 凭证无法读取，API 检测未开始。请检查 API 配置。`, status: 409 };
  }
  return probePlatformCapabilities(credentials, scope);
}

function getOrStartCapabilityProbe(userId: string, db: D1Database, scope?: ProbeScope) {
  const key = JSON.stringify(scope ?? null);
  const active = activeCapabilityProbes.get(userId);
  if (active) return active.key === key ? active.promise : { error: "已有其他范围的 API 检测正在进行，请稍后再试。", status: 409 };

  const promise = runCapabilityProbe(userId, db, scope);
  activeCapabilityProbes.set(userId, { key, promise });
  void promise.finally(() => {
    if (activeCapabilityProbes.get(userId)?.promise === promise) activeCapabilityProbes.delete(userId);
  }).catch(() => undefined);
  return promise;
}

function cooldownResponse(remainingSeconds: number) {
  return NextResponse.json(
    { error: "上次检查触发了平台限流，请稍后再试。" },
    { status: 429, headers: { ...privateResponseHeaders, "Retry-After": String(remainingSeconds) } },
  );
}

/** User-triggered, read-only check of already-known exchange API scopes. */
export async function POST(request: Request) {
  const identity = await getUserIdentity(request);
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  if (!isSameOriginMutation(request)) return NextResponse.json({ error: "请求来源无效。" }, { status: 403, headers: privateResponseHeaders });

  const scope = requestedScope(request);
  if (scope === null) return NextResponse.json({ error: "API 检测范围无效。" }, { status: 400, headers: privateResponseHeaders });

  try {
    const db = await getDatabase();
    const cooldown = await db.prepare(`SELECT cooldown_until FROM capability_probe_cooldowns WHERE user_id = ?`)
      .bind(identity.userId).first<{ cooldown_until: number }>();
    if (cooldown && cooldown.cooldown_until > Date.now()) {
      return cooldownResponse(Math.ceil((cooldown.cooldown_until - Date.now()) / 1000));
    }

    const report = await getOrStartCapabilityProbe(identity.userId, db, scope);
    if (report.error !== undefined) {
      return NextResponse.json({ error: report.error }, { status: report.status, headers: privateResponseHeaders });
    }
    const stopReason = report.requestSafety?.stopReason;
    if (stopReason === "rate_limited") {
      const retryAfter = report.requestSafety?.retryAfterSeconds;
      const cooldownSeconds = Math.max(fallbackCooldownSeconds,
        typeof retryAfter === "number" && Number.isFinite(retryAfter) ? Math.max(0, Math.ceil(retryAfter)) : 0);
      const cooldownUntil = Date.now() + cooldownSeconds * 1000;
      const persisted = await db.prepare(`INSERT INTO capability_probe_cooldowns (user_id, cooldown_until)
          VALUES (?, ?)
          ON CONFLICT(user_id) DO UPDATE SET cooldown_until = MAX(capability_probe_cooldowns.cooldown_until, excluded.cooldown_until)
          RETURNING cooldown_until`)
        .bind(identity.userId, cooldownUntil)
        .first<{ cooldown_until: number }>();
      const effectiveCooldownSeconds = Math.max(fallbackCooldownSeconds,
        Math.ceil(((persisted?.cooldown_until ?? cooldownUntil) - Date.now()) / 1000));
      return NextResponse.json({
        ...report,
        cooldownRecorded: true,
        requestSafety: { ...report.requestSafety, retryAfterSeconds: effectiveCooldownSeconds },
      }, { headers: privateResponseHeaders });
    }
    return NextResponse.json(report, { headers: privateResponseHeaders });
  } catch {
    return NextResponse.json({ error: "API 检测未能完成，请稍后重试。" }, { status: 502, headers: privateResponseHeaders });
  }
}
