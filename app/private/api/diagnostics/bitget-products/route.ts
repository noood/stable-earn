import { NextResponse } from "next/server";
import { loadCredential } from "@/lib/credentials";
import { getDatabase, getUserIdentity } from "@/lib/db";
import { probeBitgetCashPlusProduct, probeBitgetProductCapacity, probeBitgetProductEvidence, probeBitgetUsdcProductTrace } from "@/lib/integrations/bitget";
import { isSameOriginDiagnostic, privateResponseHeaders } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const activeProbes = new Map<string, { key: string; promise: Promise<unknown> }>();
const lastProbeAt = new Map<string, number>();
const cooldownMs = 30_000;
const supportedAssets = new Set(["USDT", "USDC", "BTC", "USDGO"]);

function cooldownResponse(remainingSeconds: number) {
  return NextResponse.json(
    { error: "刚完成一次 Bitget 产品资料检查，请稍后再试。" },
    { status: 429, headers: { ...privateResponseHeaders, "Retry-After": String(remainingSeconds) } },
  );
}

function probeResultResponse(result: unknown) {
  if (result && typeof result === "object" && "error" in result && "status" in result) {
    return NextResponse.json({ error: result.error }, { status: Number(result.status), headers: privateResponseHeaders });
  }
  return NextResponse.json(result, { headers: privateResponseHeaders });
}

async function handleDiagnostic(request: Request) {
  const identity = await getUserIdentity(request);
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  if (!isSameOriginDiagnostic(request)) {
    return NextResponse.json({ error: "请求来源无效。" }, { status: 403, headers: privateResponseHeaders });
  }

  const url = new URL(request.url);
  const targetAsset = url.searchParams.get("asset");
  const targetProductId = url.searchParams.get("productId");
  const mode = url.searchParams.get("mode");
  if (mode === "cashplus") {
    if (url.searchParams.has("asset") || url.searchParams.has("productId")) {
      return NextResponse.json({ error: "现金宝检测无需指定币种或产品 ID。" }, { status: 400, headers: privateResponseHeaders });
    }
  } else if (mode && (mode !== "trace" || targetAsset !== "USDC" || !targetProductId || !/^\d{1,24}$/.test(targetProductId))) {
    return NextResponse.json({ error: "产品追踪仅支持指定 USDC 和数字 productId。" }, { status: 400, headers: privateResponseHeaders });
  }
  if ((targetAsset || targetProductId)
    && (!targetAsset || !supportedAssets.has(targetAsset) || !targetProductId || !/^\d{1,24}$/.test(targetProductId))) {
    return NextResponse.json(
      { error: "单产品诊断需要有效的 asset 和数字 productId。" },
      { status: 400, headers: privateResponseHeaders },
    );
  }

  try {
    const probeKey = `${mode ?? "default"}:${targetAsset ?? ""}:${targetProductId ?? ""}`;
    const existing = activeProbes.get(identity.userId);
    if (existing) {
      if (existing.key === probeKey) return probeResultResponse(await existing.promise);
      return NextResponse.json({ error: "已有 Bitget 产品资料检查正在进行，请稍后再试。" }, { status: 429, headers: privateResponseHeaders });
    }

    const remainingMs = (lastProbeAt.get(identity.userId) ?? 0) + cooldownMs - Date.now();
    if (remainingMs > 0) return cooldownResponse(Math.ceil(remainingMs / 1000));

    const probe = (async () => {
      const credential = await loadCredential(await getDatabase(), identity.userId, "bitget-global");
      if (!credential?.apiKey || !credential.apiSecret || !credential.passphrase) {
        return { error: "尚未配置完整的 Bitget API 只读凭证。", status: 409 };
      }

      const credentials = {
        apiKey: credential.apiKey,
        apiSecret: credential.apiSecret,
        passphrase: credential.passphrase,
      };
      if (mode === "cashplus") return probeBitgetCashPlusProduct(credentials);
      if (targetAsset && targetProductId) {
        if (mode === "trace") return probeBitgetUsdcProductTrace(credentials, targetProductId);
        return probeBitgetProductCapacity(credentials, targetAsset as "USDT" | "USDC" | "BTC" | "USDGO", targetProductId);
      }
      return probeBitgetProductEvidence(credentials);
    })();
    activeProbes.set(identity.userId, { key: probeKey, promise: probe });
    lastProbeAt.set(identity.userId, Date.now());
    void probe.finally(() => {
      if (activeProbes.get(identity.userId)?.promise === probe) activeProbes.delete(identity.userId);
    }).catch(() => undefined);

    return probeResultResponse(await probe);
  } catch {
    return NextResponse.json({ error: "Bitget 产品资料只读诊断未能完成；请稍后重试。" }, { status: 502, headers: privateResponseHeaders });
  }
}

export const POST = handleDiagnostic;
export const GET = handleDiagnostic;
