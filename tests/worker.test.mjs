import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

function loadWorker({ flag } = {}) {
  const env = flag === undefined ? {} : { SCHEDULED_SYNC_ENABLED: flag };
  const calls = { enqueue: [], consume: [], split: [] };
  const load = moduleLoader({
    "cloudflare:workers": { env },
    jose: {},
    "vinext/server/fetch-handler": {
      __esModule: true,
      default: {
        fetch: async () => new Response("body", {
          status: 201,
          statusText: "Created",
          headers: { "X-Frame-Options": "SAMEORIGIN", "Content-Type": "text/plain", "Set-Cookie": "a=1" },
        }),
      },
    },
    "@/lib/scheduled-sync": {
      enqueueScheduledRefresh: async (...args) => { calls.enqueue.push(args); },
      consumeScheduledRefresh: async (batch) => { calls.consume.push(batch); return "consumed"; },
    },
    "@/lib/private-sync/queued-refresh": {
      consumeSplitRefresh: async (...args) => { calls.split.push(args); return "split"; },
    },
  });
  return { worker: load("@/worker").default, calls };
}

const waitUntil = () => {
  const promises = [];
  return { context: { waitUntil: (promise) => promises.push(promise) }, promises };
};
const messages = () => {
  const acked = [];
  return { acked, batch: { messages: [1, 2].map((id) => ({ id, ack: () => acked.push(id) })) } };
};

test("fetch wraps every response with the security headers, overriding upstream values", async () => {
  const { worker } = loadWorker();
  const response = await worker.fetch(new Request("https://stable.example/"), {}, {});
  assert.equal(response.status, 201);
  assert.equal(response.statusText, "Created");
  assert.equal(await response.text(), "body");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  // Unrelated upstream headers survive.
  assert.equal(response.headers.get("content-type"), "text/plain");
  assert.equal(response.headers.get("set-cookie"), "a=1");
});

test("with SCHEDULED_SYNC_ENABLED=false the cron does nothing and queued jobs are acked without running", () => {
  for (const flag of ["false", " FALSE "]) {
    const { worker, calls } = loadWorker({ flag });
    const { context, promises } = waitUntil();
    worker.scheduled({ scheduledTime: 1 }, { SYNC_QUEUE: {} }, context);
    assert.equal(promises.length, 0);
    assert.equal(calls.enqueue.length, 0);

    const { batch, acked } = messages();
    assert.equal(worker.queue(batch, {}), undefined);
    assert.deepEqual(acked, [1, 2]);
    assert.equal(calls.consume.length, 0);
  }
});

test("scheduled sync stays enabled when the flag is unset or anything other than false", async () => {
  for (const flag of [undefined, "", "true", "0"]) {
    const { worker, calls } = loadWorker({ flag });
    const { context, promises } = waitUntil();
    const queue = { name: "queue" };
    worker.scheduled({ scheduledTime: 42 }, { SYNC_QUEUE: queue }, context);
    assert.equal(promises.length, 1);
    await promises[0];
    assert.deepEqual(calls.enqueue, [[queue, 42]]);

    const { batch, acked } = messages();
    assert.equal(await worker.queue(batch, {}), "consumed");
    assert.equal(acked.length, 0);
    assert.deepEqual(calls.consume, [batch]);
  }
});

test("manual split work still reaches the queue consumer with cron paused", async () => {
  const { worker, calls } = loadWorker({ flag: "false" });
  const queue = { name: "queue" };
  const message = { body: { type: "split-refresh", trigger: "manual" } };
  assert.equal(await worker.queue({ messages: [message] }, { SYNC_QUEUE: queue }), "split");
  assert.deepEqual(calls.split, [[message, queue]]);
  assert.equal(calls.consume.length, 0);
});
