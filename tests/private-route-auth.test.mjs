import assert from "node:assert/strict";
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const apiRoot = resolve(repoRoot, "app/private/api");
const mutating = new Set(["PUT", "POST", "DELETE", "PATCH"]);
const httpMethods = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "DELETE", "PATCH"];

function routeFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === "route.ts" ? [path] : [];
  });
}

// Policy exceptions must be explicit. Every route under app/private/api
// currently requires an identity for every method and same-origin evidence for
// mutating ones, so this table is intentionally empty. (The logout route lives
// outside app/private/api and is covered by logout-route.test.mjs.)
// Shape: { "relative/route/path/route.ts": { METHOD: { unauthenticated?: status, crossSite?: status } } }
const exceptions = {};

function exportedMethods(file) {
  const source = readFileSync(file, "utf8");
  return httpMethods.filter((method) => new RegExp(`export\\s+(async\\s+)?function\\s+${method}\\b`).test(source)
    || new RegExp(`export\\s+const\\s+${method}\\b`).test(source));
}

function loadRoute(file, identity) {
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "cloudflare:workers": { env: {} },
    "@/lib/db": {
      // An unauthenticated or cross-site request must be rejected before any storage access.
      getDatabase: async () => { throw new Error("database touched before auth/origin check"); },
      getUserIdentity: async () => identity,
      getUserId: async () => identity?.userId ?? null,
      isScheduledSyncEnabled: () => true,
    },
    "@/lib/local-preview": { isLocalPreviewRequest: () => false },
  });
  return load(`@/${relative(repoRoot, file).split(sep).join("/")}`);
}

const files = routeFiles(apiRoot).sort();
const urlFor = (file) => `https://stable.example/private/api/${relative(apiRoot, file).split(sep).slice(0, -1).join("/")}`;

test("route discovery finds the private API routes", () => {
  // Review additions and removals by name so intentional diagnostic cleanup
  // does not leave a stale route-count threshold in the auth suite.
  assert.deepEqual(files.map((file) => relative(apiRoot, file).split(sep).join("/")), [
    "catalog-audit/route.ts",
    "credentials/route.ts",
    "diagnostics/binance-locked-products/route.ts",
    "diagnostics/binance-usdc-tiers/route.ts",
    "diagnostics/bitget-products/route.ts",
    "diagnostics/platform-capabilities/route.ts",
    "holdings/route.ts",
    "product-history/route.ts",
    "product-threshold/route.ts",
    "products/route.ts",
    "session/route.ts",
    "wallet/route.ts",
  ]);
  for (const file of files) assert.ok(exportedMethods(file).length > 0, `${file} exports no HTTP handler`);
});

for (const file of files) {
  const rel = relative(apiRoot, file).split(sep).join("/");
  for (const method of exportedMethods(file)) {
    const exception = exceptions[rel]?.[method];

    test(`${rel} ${method} rejects a request without an identity`, async () => {
      const route = loadRoute(file, null);
      const response = await route[method](new Request(urlFor(file), {
        method,
        headers: { origin: "https://stable.example", "content-type": "application/json" },
        ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
      }));
      assert.equal(response.status, exception?.unauthenticated ?? 401);
    });

    if (method === "GET" && rel.startsWith("diagnostics/")) {
      test(`${rel} GET requires unambiguous same-origin evidence before accessing storage`, async () => {
        const route = loadRoute(file, { userId: "user" });
        for (const headers of [
          {}, { "sec-fetch-site": "none" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "cross-site" },
          { origin: "null" }, { origin: "https://other.stable.example" },
          { "sec-fetch-site": "same-origin", origin: "https://other.stable.example" },
          { "sec-fetch-site": "same-site", origin: "https://stable.example" },
        ]) {
          const response = await route.GET(new Request(urlFor(file), { headers }));
          assert.equal(response.status, 403, JSON.stringify(headers));
          assert.equal(response.headers.get("cache-control"), "private, no-store");
        }
      });
    }
    if (!mutating.has(method)) continue;
    test(`${rel} ${method} rejects cross-site and origin-less requests`, async () => {
      const route = loadRoute(file, { userId: "user", email: "user@example.test" });
      for (const headers of [{ origin: "https://attacker.example" }, { origin: "null" }, {}]) {
        const response = await route[method](new Request(urlFor(file), {
          method,
          headers: { ...headers, "content-type": "application/json" },
          body: "{}",
        }));
        assert.equal(response.status, exception?.crossSite ?? 403, JSON.stringify(headers));
      }
    });
  }
}

test("private API routes are never statically cached", () => {
  const missing = files.filter((file) => !/export const dynamic = "force-dynamic";/.test(readFileSync(file, "utf8")))
    .map((file) => relative(apiRoot, file));
  assert.deepEqual(missing, []);
});
