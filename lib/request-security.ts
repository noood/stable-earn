export function isSameOriginMutation(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  return origin === new URL(request.url).origin;
}

/** A same-origin browser GET often omits Origin. Reject missing or conflicting evidence. */
export function isSameOriginDiagnostic(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  if (request.method === "GET" && !request.headers.has("origin")) return site === "same-origin";
  return isSameOriginMutation(request);
}

/**
 * Development-only fixtures are safe to use on a local loopback origin.
 * Checking the hostname as well as NODE_ENV prevents an accidentally
 * misconfigured public deployment from inheriting the local auth bypass.
 */
export function isLocalDevelopmentRequest(request: Request) {
  if (process.env.NODE_ENV !== "development") return false;
  const hostname = new URL(request.url).hostname.toLowerCase();
  return hostname === "localhost"
    || hostname === "127.0.0.1"
    || hostname === "[::1]"
    || hostname === "::1";
}

export const securityResponseHeaders = {
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
} as const;

export const privateResponseHeaders = {
  ...securityResponseHeaders,
  "Cache-Control": "private, no-store",
} as const;
