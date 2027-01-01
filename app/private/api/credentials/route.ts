import { NextResponse } from "next/server";
import { credentialAccount, credentialAccounts, listConfiguredCredentialIds, manualDataAccounts, prepareDeleteCredential, prepareSaveCredential } from "@/lib/credentials";
import { getDatabase, getUserIdentity } from "@/lib/db";
import { prepareArchiveApiCatalogProducts } from "@/lib/product-catalog";
import { earnCheckAccounts } from "@/lib/platform-display";
import { isLocalDevelopmentRequest, isSameOriginMutation, privateResponseHeaders } from "@/lib/request-security";
import { prepareDeleteSyncCache, privateCacheKey } from "@/lib/sync-cache";
import { prepareDailyRefreshMarker, prepareRefreshCommitGuard, releaseRefresh, supersedeRefreshForCredentialChange } from "@/lib/refresh-control";

export const dynamic = "force-dynamic";

function compareSourceLabels(left: { label: string }, right: { label: string }) {
  return left.label.localeCompare(right.label, "en");
}

export async function GET(request: Request) {
  const identity = await getUserIdentity(request);
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  const localChecks = new URL(request.url).searchParams.get("scope") === "earn";
  if (localChecks && !isLocalDevelopmentRequest(request)) {
    return NextResponse.json({ error: "仅支持本地检测。" }, { status: 400, headers: privateResponseHeaders });
  }
  const db = await getDatabase();
  const configuredIds = new Set(await listConfiguredCredentialIds(db, identity.userId));
  const sources = localChecks ? earnCheckAccounts : credentialAccounts.toSorted(compareSourceLabels);
  return NextResponse.json({
    sources: sources.map((account) => ({
      ...account,
      configured: configuredIds.has(account.id),
    })),
    manualSources: localChecks ? [] : manualDataAccounts.toSorted(compareSourceLabels),
  }, { headers: privateResponseHeaders });
}

export async function PUT(request: Request) {
  const identity = await getUserIdentity(request);
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  if (!isSameOriginMutation(request)) return NextResponse.json({ error: "请求来源无效。" }, { status: 403, headers: privateResponseHeaders });

  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "配置格式不正确。" }, { status: 400, headers: privateResponseHeaders }); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "配置格式不正确。" }, { status: 400, headers: privateResponseHeaders });
  }
  const candidate = body as Partial<{ accountId: unknown; apiKey: unknown; apiSecret: unknown; passphrase: unknown }>;
  const id = typeof candidate.accountId === "string" ? candidate.accountId : "";
  const account = isLocalDevelopmentRequest(request)
    ? earnCheckAccounts.find((item) => item.id === id) ?? credentialAccount(id)
    : credentialAccount(id);
  if (!account) return NextResponse.json({ error: "不支持该账户。" }, { status: 400, headers: privateResponseHeaders });

  const apiKey = cleanSecret(candidate.apiKey);
  const apiSecret = cleanSecret(candidate.apiSecret);
  const passphrase = cleanSecret(candidate.passphrase);
  if (!apiKey || !apiSecret || apiKey.length > 512 || apiSecret.length > 1024) {
    return NextResponse.json({ error: "请填写有效的 API Key 和 Secret。" }, { status: 400, headers: privateResponseHeaders });
  }
  if (account.requiresPassphrase && (!passphrase || passphrase.length > 512)) {
    return NextResponse.json({ error: "该平台还需要 Passphrase。" }, { status: 400, headers: privateResponseHeaders });
  }

  const db = await getDatabase();
  const { userId } = identity;
  if (account.id === "coinbase") {
    // Diagnostic keys do not change products, refresh locks or daily markers.
    try {
      await (await prepareSaveCredential(db, userId, account.id, { apiKey, apiSecret })).run();
      return NextResponse.json({ saved: true, accountId: account.id }, { headers: privateResponseHeaders });
    } catch {
      return NextResponse.json({ error: "加密保存失败，请检查本地加密配置。" }, { status: 500, headers: privateResponseHeaders });
    }
  }
  const token = await supersedeRefreshForCredentialChange(db, userId);
  if (!token) return NextResponse.json({ error: "API 配置正在更新，请稍后重试。" }, { status: 409, headers: privateResponseHeaders });
  try {
    const save = await prepareSaveCredential(db, userId, account.id, {
      apiKey,
      apiSecret,
      passphrase: account.requiresPassphrase ? passphrase : undefined,
    });
    await db.batch([
      prepareRefreshCommitGuard(db, userId, token),
      save,
      prepareDeleteSyncCache(db, userId, privateCacheKey),
      prepareDailyRefreshMarker(db, userId, token, null),
    ]);
  } finally {
    await releaseRefresh(db, userId, token);
  }
  return NextResponse.json({ saved: true, accountId: account.id }, { headers: privateResponseHeaders });
}

export async function DELETE(request: Request) {
  const identity = await getUserIdentity(request);
  if (!identity) return NextResponse.json({ error: "请先登录。" }, { status: 401, headers: privateResponseHeaders });
  if (!isSameOriginMutation(request)) return NextResponse.json({ error: "请求来源无效。" }, { status: 403, headers: privateResponseHeaders });
  const id = new URL(request.url).searchParams.get("accountId") ?? "";
  const localAccount = isLocalDevelopmentRequest(request) && earnCheckAccounts.find((item) => item.id === "coinbase" && item.id === id);
  if (localAccount) {
    await prepareDeleteCredential(await getDatabase(), identity.userId, localAccount.id).run();
    return NextResponse.json({ deleted: true, accountId: localAccount.id }, { headers: privateResponseHeaders });
  }
  const account = credentialAccount(id);
  if (!account) return NextResponse.json({ error: "不支持该账户。" }, { status: 400, headers: privateResponseHeaders });
  const db = await getDatabase();
  const { userId } = identity;
  const token = await supersedeRefreshForCredentialChange(db, userId);
  if (!token) return NextResponse.json({ error: "API 配置正在更新，请稍后重试。" }, { status: 409, headers: privateResponseHeaders });
  try {
    await db.batch([
      prepareRefreshCommitGuard(db, userId, token),
      prepareDeleteCredential(db, userId, account.id),
      prepareArchiveApiCatalogProducts(db, userId, account.id),
      prepareDeleteSyncCache(db, userId, privateCacheKey),
      prepareDailyRefreshMarker(db, userId, token, null),
    ]);
  } finally {
    await releaseRefresh(db, userId, token);
  }
  return NextResponse.json({ deleted: true, accountId: account.id }, { headers: privateResponseHeaders });
}

function cleanSecret(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
