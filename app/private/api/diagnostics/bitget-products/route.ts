import { NextResponse } from "next/server";
import { loadCredential } from "@/lib/credentials";
import { getDatabase, getUserIdentity } from "@/lib/db";
import { isAsset } from "@/lib/domain";
import { diagnoseBitgetProduct } from "@/lib/integrations/bitget";
import { isSameOriginDiagnostic, privateResponseHeaders } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const activeProbes = new Map<string, { key: string; promise: Promise<unknown> }>();
const lastProbeAt = new Map<string, number>();
const cooldownMs = 30_000;

function cooldownResponse(remainingSeconds: number) {
  return NextResponse.json(
    { error: "刚完成一次 Bitget 单产品检查，请稍后再试。" },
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

  const params = new URL(request.url).searchParams;
  const asset = params.get("asset");
  const productId = params.get("productId");
  const capacity = params.get("capacity");
  if (!isAsset(asset) || !productId || !/^\d{1,24}$/.test(productId)
    || (capacity !== null && capacity !== "1")
    || [...params.keys()].some((key) => !["asset", "productId", "capacity"].includes(key) || params.getAll(key).length !== 1)) {
    return NextResponse.json(
      { error: "请指定一个支持的币种和数字产品 ID。检查申购额度时加上 capacity=1。" },
      { status: 400, headers: privateResponseHeaders },
    );
  }

  try {
    const probeKey = [asset, productId, capacity].join(":");
    const existing = activeProbes.get(identity.userId);
    if (existing) {
      if (existing.key === probeKey) return probeResultResponse(await existing.promise);
      return NextResponse.json({ error: "已有 Bitget 单产品检查正在进行，请稍后再试。" }, { status: 429, headers: privateResponseHeaders });
    }

    const remainingMs = (lastProbeAt.get(identity.userId) ?? 0) + cooldownMs - Date.now();
    if (remainingMs > 0) return cooldownResponse(Math.ceil(remainingMs / 1000));

    const probe = (async () => {
      const credential = await loadCredential(await getDatabase(), identity.userId, "bitget-global");
      if (!credential?.apiKey?.trim() || !credential.apiSecret?.trim() || !credential.passphrase?.trim()) {
        return { error: "尚未配置完整的 Bitget API 只读凭证。", status: 409 };
      }

      const credentials = {
        apiKey: credential.apiKey,
        apiSecret: credential.apiSecret,
        passphrase: credential.passphrase,
      };
      return diagnoseBitgetProduct(credentials, asset, productId, capacity === "1");
    })();
    activeProbes.set(identity.userId, { key: probeKey, promise: probe });
    lastProbeAt.set(identity.userId, Date.now());
    void probe.finally(() => {
      if (activeProbes.get(identity.userId)?.promise === probe) activeProbes.delete(identity.userId);
    }).catch(() => undefined);

    return probeResultResponse(await probe);
  } catch {
    return NextResponse.json({ error: "Bitget 单产品诊断未能完成，请稍后重试。" }, { status: 502, headers: privateResponseHeaders });
  }
}

export const POST = handleDiagnostic;
export const GET = handleDiagnostic;
