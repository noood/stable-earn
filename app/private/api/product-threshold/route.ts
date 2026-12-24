import { NextResponse } from "next/server";
import { getDatabase, getUserId } from "@/lib/db";
import { isProductThreshold, loadProductThreshold, saveProductThreshold } from "@/lib/product-threshold";
import { isSameOriginMutation, privateResponseHeaders } from "@/lib/request-security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await getUserId(request);
  if (!userId) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  const productThreshold = await loadProductThreshold(await getDatabase(), userId);
  return NextResponse.json({ productThreshold }, { headers: privateResponseHeaders });
}

export async function PUT(request: Request) {
  const userId = await getUserId(request);
  if (!userId) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  if (!isSameOriginMutation(request)) return NextResponse.json({ error: "请求来源无效。" }, { status: 403, headers: privateResponseHeaders });
  const body = await request.json().catch(() => null) as { productThreshold?: unknown } | null;
  const productThreshold = body?.productThreshold;
  if (!isProductThreshold(productThreshold)) {
    return NextResponse.json({ error: "请输入大于或等于 0 的 APR 门槛。" }, { status: 400, headers: privateResponseHeaders });
  }
  await saveProductThreshold(await getDatabase(), userId, productThreshold);
  return NextResponse.json({ productThreshold }, { headers: privateResponseHeaders });
}
