import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { bindings, defineConfig, triggers, type WorkerConfig } from "cf/config";
import { experimental_readRawConfig } from "wrangler";

// Keep one source of truth for local development, D1 commands and deployment.
const root = import.meta.dirname;
const local = resolve(root, "wrangler.local.jsonc");
const config = resolve(root, process.env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH
  ?? (existsSync(local) ? local : "wrangler.jsonc"));
const { rawConfig: source } = experimental_readRawConfig({ config }, { useRedirectIfAvailable: false });
if (!source.name || !source.main || !source.compatibility_date) {
  throw new Error("Expected a Worker name, entrypoint and compatibility date");
}
// Reject unsupported top-level options instead of silently removing a binding or route.
const supportedFields = new Set([
  "$schema", "name", "account_id", "compatibility_date", "compatibility_flags", "main", "workers_dev",
  "preview_urls", "triggers", "queues", "vars", "secrets", "assets", "d1_databases", "observability",
]);
const unsupported = Object.keys(source).filter((key) => !supportedFields.has(key));
if (unsupported.length) throw new Error(`Unsupported Worker settings: ${unsupported.join(", ")}`);
const env: NonNullable<WorkerConfig["env"]> = {};
for (const [name, value] of Object.entries(source.vars ?? {})) {
  env[name] = typeof value === "string" ? bindings.text(value) : bindings.json(value);
}
for (const name of source.secrets?.required ?? []) env[name] = bindings.secret();
for (const database of source.d1_databases ?? []) {
  env[database.binding] = bindings.d1({ id: database.database_id, name: database.database_name });
}
for (const producer of source.queues?.producers ?? []) {
  env[producer.binding] = bindings.queue({ name: producer.queue, deliveryDelay: producer.delivery_delay });
}
if (source.assets?.binding) env[source.assets.binding] = bindings.assets();

const sampling = source.observability;
export default defineConfig({
  accountId: source.account_id,
  worker: {
    name: process.env.STABLE_EARN_DEPLOY_WORKER_NAME || source.name,
    entrypoint: resolve(dirname(config), source.main),
    compatibilityDate: source.compatibility_date,
    compatibilityFlags: source.compatibility_flags,
    workersDev: source.workers_dev,
    previewUrls: source.preview_urls,
    observability: sampling && {
      enabled: sampling.enabled,
      headSamplingRate: sampling.head_sampling_rate,
      redactQueryString: sampling.redact_query_string,
      issues: sampling.issues,
      logs: sampling.logs && {
        enabled: sampling.logs.enabled, headSamplingRate: sampling.logs.head_sampling_rate,
        invocationLogs: sampling.logs.invocation_logs, persist: sampling.logs.persist,
        destinations: sampling.logs.destinations,
      },
      traces: sampling.traces && {
        enabled: sampling.traces.enabled, headSamplingRate: sampling.traces.head_sampling_rate,
        persist: sampling.traces.persist, destinations: sampling.traces.destinations,
      },
    },
    assets: source.assets && {
      notFoundHandling: source.assets.not_found_handling,
      htmlHandling: source.assets.html_handling,
      runWorkerFirst: source.assets.run_worker_first,
    },
    env,
    triggers: [
      ...(source.triggers?.crons ?? []).map((schedule) => triggers.scheduled({ schedule })),
      ...(source.queues?.consumers ?? []).map((queue) => triggers.queue({
        name: queue.queue,
        maxBatchSize: queue.max_batch_size,
        maxBatchTimeout: queue.max_batch_timeout,
        maxConcurrency: queue.max_concurrency ?? undefined,
        visibilityTimeoutMs: queue.visibility_timeout_ms,
        maxRetries: queue.max_retries,
        retryDelay: queue.retry_delay,
        deadLetterQueue: queue.dead_letter_queue,
      })),
    ],
  },
});
