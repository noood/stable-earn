import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

test("production always renders real metrics without mounting the local simulator", () => {
  const load = moduleLoader({}, {
    process: { env: { NODE_ENV: "production" } },
    window: { location: { hostname: "localhost", search: "?motionLab=1" } },
  });
  const { MetricMotionLab } = load("@/app/components/dashboard/metric-motion-lab");
  const calls = [];
  const result = MetricMotionLab({ scope: "USDT", total: "930.00", disabled: false, children: (...args) => {
    calls.push(args); return "actual metrics";
  } });
  assert.equal(result, "actual metrics");
  assert.deepEqual(calls, [[]]);
});
