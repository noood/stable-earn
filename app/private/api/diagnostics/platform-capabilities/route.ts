import type { D1Database } from "@cloudflare/workers-types";
import { NextResponse } from "next/server";
import { credentialAccounts, loadCredentialsSettled } from "@/lib/credentials";
import { getDatabase, getUserIdentity } from "@/lib/db";
import { probePlatformCapabilities } from "@/lib/platform-capability-probe";
import { isSameOriginMutation, privateResponseHeaders } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const activeCapabilityProbes = new Map<string, ReturnType<typeof runCapabilityProbe>>();
const fallbackCooldownSeconds = 60;

async function runCapabilityProbe(userId: string, db: D1Database) {
  const { credentials, unreadable } = await loadCredentialsSettled(db, userId);
  const invalid = credentialAccounts.filter(({ id, requiresPassphrase }) => {
    const saved = credentials[id];
    if (!saved) return unreadable.includes(id);
    const fields = [saved.apiKey, saved.apiSecret, ...(requiresPassphrase ? [saved.passphrase] : [])];
    return fields.some((value) => typeof value !== "string" || !value.trim());
  });
  if (invalid.length) {
    const platforms = invalid.map(({ label }) => label).join("、");
    return { error: `${platforms} 凭证无法读取，API 检测未开始。请检查 API 配置。`, status: 409 };
  }
  return probePlatformCapabilities(credentials);
}

function getOrStartCapabilityProbe(userId: string, db: D1Database) {
  const active = activeCapabilityProbes.get(userId);
  if (active) return active;

  const probe = runCapabilityProbe(userId, db);
  activeCapabilityProbes.set(userId, probe);
  void probe.finally(() => {
    if (activeCapabilityProbes.get(userId) === probe) activeCapabilityProbes.delete(userId);
  }).catch(() => undefined);
  return probe;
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

  try {
    const db = await getDatabase();
    const cooldown = await db.prepare(`SELECT cooldown_until FROM capability_probe_cooldowns WHERE user_id = ?`)
      .bind(identity.userId).first<{ cooldown_until: number }>();
    if (cooldown && cooldown.cooldown_until > Date.now()) {
      return cooldownResponse(Math.ceil((cooldown.cooldown_until - Date.now()) / 1000));
    }

    const report = await getOrStartCapabilityProbe(identity.userId, db);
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
