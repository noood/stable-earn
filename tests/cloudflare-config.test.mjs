import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";

test("Cloudflare build keeps the public Wrangler bindings and sync triggers", async () => {
  const config = resolve(import.meta.dirname, "../wrangler.jsonc");
  const source = JSON.parse(readFileSync(config, "utf8"));
  // Always select the checked-in example, even on a developer machine.
  process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH = config;
  delete process.env.STABLE_EARN_DEPLOY_WORKER_NAME;
  const { default: output } = await import("../cloudflare.config.ts");
  const { worker } = JSON.parse(JSON.stringify(output));
  assert.equal(output.accountId, source.account_id);
  assert.equal(worker.name, source.name);
  assert.equal(worker.entrypoint, resolve(import.meta.dirname, "..", source.main));
  assert.equal(worker.compatibilityDate, source.compatibility_date);
  assert.deepEqual(worker.compatibilityFlags, source.compatibility_flags);
  assert.equal(worker.workersDev, source.workers_dev);
  assert.equal(worker.observability.enabled, source.observability.enabled);
  assert.equal(worker.assets.notFoundHandling, source.assets.not_found_handling);
  assert.deepEqual(worker.env.ASSETS, { type: "assets" });
  for (const [name, value] of Object.entries(source.vars)) {
    assert.deepEqual(worker.env[name], { type: "text", value });
  }
  for (const name of source.secrets.required) assert.deepEqual(worker.env[name], { type: "secret" });
  const [db] = source.d1_databases;
  assert.deepEqual(worker.env.DB, { type: "d1", id: db.database_id, name: db.database_name });
  const [producer] = source.queues.producers;
  assert.deepEqual(worker.env.SYNC_QUEUE, { type: "queue", name: producer.queue });
  const [consumer] = source.queues.consumers;
  assert.deepEqual(worker.triggers, [
    ...source.triggers.crons.map((schedule) => ({ type: "scheduled", schedule })),
    {
      type: "queue", name: consumer.queue,
      maxBatchSize: consumer.max_batch_size, maxBatchTimeout: consumer.max_batch_timeout,
      maxConcurrency: consumer.max_concurrency, maxRetries: consumer.max_retries,
      retryDelay: consumer.retry_delay,
    },
  ]);
});

test("an explicit deploy configuration keeps its own bindings and Worker name", async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), "stable-earn-cloudflare-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = resolve(directory, "deployment.jsonc");
  writeFileSync(config, JSON.stringify({
    name: "test-default",
    main: "worker.ts",
    account_id: "0123456789abcdef0123456789abcdef",
    compatibility_date: "2026-05-22",
    vars: { TEAM_DOMAIN: "https://access.example.invalid" },
    d1_databases: [{
      binding: "DB",
      database_name: "test-database",
      database_id: "00000000-0000-4000-8000-000000000001",
    }],
  }));

  process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH = config;
  process.env.STABLE_EARN_DEPLOY_WORKER_NAME = "test-override";
  const { default: output } = await import("../cloudflare.config.ts?explicit-deploy");

  assert.equal(output.accountId, "0123456789abcdef0123456789abcdef");
  assert.equal(output.worker.name, "test-override");
  assert.equal(output.worker.entrypoint, resolve(directory, "worker.ts"));
  assert.deepEqual(output.worker.env, {
    TEAM_DOMAIN: { type: "text", value: "https://access.example.invalid" },
    DB: { type: "d1", id: "00000000-0000-4000-8000-000000000001", name: "test-database" },
  });
  assert.deepEqual(output.worker.triggers, []);
});
