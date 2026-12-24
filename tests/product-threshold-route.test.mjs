import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";
import { sqliteDb } from "./helpers/sqlite-db.mjs";

test("product thresholds are validated, private, and isolated by account", async () => {
  const db = sqliteDb();
  let user = null;
  const load = moduleLoader({
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/db": { getDatabase: async () => db, getUserId: async () => user },
  });
  const route = load("@/app/private/api/product-threshold/route");
  const url = "https://stable.test/private/api/product-threshold";
  const read = () => route.GET(new Request(url));
  const put = (productThreshold, origin = "https://stable.test") => route.PUT(new Request(url, {
    method: "PUT", headers: { origin }, body: JSON.stringify({ productThreshold }),
  }));

  assert.equal((await read()).status, 401);
  assert.equal((await put(5)).status, 401);
  user = "alice";
  const initial = await read();
  assert.equal(initial.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await initial.json(), { productThreshold: 6 });
  assert.equal((await put(5, "https://other.stable.test")).status, 403);
  for (const invalid of ["5", -1, null, undefined, {}]) assert.equal((await put(invalid)).status, 400);
  assert.equal((await put(5.25)).status, 200);
  user = "bob";
  assert.deepEqual(await (await read()).json(), { productThreshold: 6 });
  assert.equal((await put(0)).status, 200);
  assert.deepEqual(await (await read()).json(), { productThreshold: 0 });
  user = "alice";
  assert.deepEqual(await (await read()).json(), { productThreshold: 5.25 });
  db.sqlite.close();
});
