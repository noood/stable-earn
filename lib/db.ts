import { env } from "cloudflare:workers";
import type { D1Database } from "@cloudflare/workers-types";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { schemaStatements } from "@/db/schema";
import { isLocalDevelopmentRequest } from "./request-security";
import { currentStartupTiming } from "./startup-timing";
import type { SyncJob } from "./private-sync/queued-refresh";

type RuntimeEnv = Cloudflare.Env & {
  DB?: D1Database;
  POLICY_AUD?: string;
  TEAM_DOMAIN?: string;
  SCHEDULED_SYNC_ENABLED?: string;
  SYNC_QUEUE?: Queue<SyncJob>;
};

type UserIdentity = { userId: string; email: string };

// Cache only a completed check. A pending D1 promise belongs to the request
// that created it and must not hold up other concurrent Worker requests.
const initializedDatabases = new WeakSet<D1Database>();
let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let jwksIssuer: string | null = null;

export async function getDatabase() {
  const db = (env as RuntimeEnv).DB;
  if (!db) throw new Error("D1 binding DB is not configured");

  if (!initializedDatabases.has(db)) {
    const timing = currentStartupTiming();
    if (timing) await timing.measure("database_init_wait", () => initializeDatabase(db));
    else await initializeDatabase(db);
    initializedDatabases.add(db);
  }

  return db;
}

async function initializeDatabase(db: D1Database) {
  const timing = currentStartupTiming();
  async function checkMarker() {
    let marker: { version: unknown } | null;
    try {
      marker = await db.prepare("SELECT version FROM product_history_meta WHERE singleton = 1").bind().first<{ version: unknown }>();
    } catch (error) {
      if (!isMissingHistoryMetaTable(error)) throw error;
      marker = null;
    }
    if (marker?.version === 1) return true;
    // A newer/unknown schema must never be bootstrapped with this version's DDL.
    if (marker !== null) throw new Error("Unsupported database schema version");
    return false;
  }
  if (await (timing ? timing.measure("database_init_marker", checkMarker) : checkMarker())) return;
  async function initializeSchema() {
    const results = await db.batch(schemaStatements.map((statement) => db.prepare(statement)));
    if (!Array.isArray(results) || results.length !== schemaStatements.length || results.some((result) => result?.success !== true)) {
      throw new Error("Database schema initialization failed");
    }
  }
  if (timing) await timing.measure("database_init_schema", initializeSchema);
  else await initializeSchema();
}

function isMissingHistoryMetaTable(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (/\bno such table:\s*(?:main\.)?product_history_meta(?:\s*:\s*SQLITE_ERROR)?\s*$/i.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

export function isScheduledSyncEnabled() {
  return (env as RuntimeEnv).SCHEDULED_SYNC_ENABLED?.trim().toLowerCase() !== "false";
}

export function getSyncQueue() {
  return (env as RuntimeEnv).SYNC_QUEUE;
}

export async function getUserId(request: Request) {
  return (await getUserIdentity(request))?.userId ?? null;
}

export async function getUserIdentity(request: Request): Promise<UserIdentity | null> {
  if (isLocalDevelopmentRequest(request)) {
    return { userId: "local-owner", email: "local@stable-earn.test" };
  }

  const accessJwt = request.headers.get("cf-access-jwt-assertion")?.trim();
  if (!accessJwt) return null;

  const runtime = env as RuntimeEnv;
  const issuer = normalizeIssuer(runtime.TEAM_DOMAIN);
  const audience = runtime.POLICY_AUD?.trim();
  if (!issuer || !audience) return null;

  try {
    const keys = accessSigningKeys(issuer);
    const timing = currentStartupTiming();
    timing?.record("auth_keys_cached", keys.fresh ? 1 : 0);
    timing?.record("auth_keys_loading", keys.reloading ? 1 : 0);
    const { payload } = await jwtVerify(accessJwt, timing
      ? (header, token) => timing.measure("auth_keys", () => keys(header, token))
      : keys, {
      algorithms: ["RS256"],
      issuer,
      audience,
    });
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    return email ? { userId: `cloudflare:${email}`, email } : null;
  } catch {
    return null;
  }
}

function accessSigningKeys(issuer: string) {
  if (!jwks || jwksIssuer !== issuer) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
      [customFetch]: (url, options) => {
        const timing = currentStartupTiming();
        return timing ? timing.measure("auth_keys_fetch", () => fetch(url, options)) : fetch(url, options);
      },
    });
    jwksIssuer = issuer;
  }
  return jwks;
}

function normalizeIssuer(value: string | undefined) {
  const candidate = value?.trim().replace(/\/+$/, "");
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}
