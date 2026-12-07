import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const { readMotionDuration } = moduleLoader()("@/app/components/css-time");

test("motion durations use milliseconds in both development and minified styles", () => {
  for (const [time, expected] of [["400ms", 400], [" .4s ", 400], ["600ms", 600], [".6s", 600], ["480ms", 480], [".48s", 480], [".16s", 160], ["1.2s", 1_200]]) {
    assert.equal(readMotionDuration({ getPropertyValue: () => time }, "--motion-value-roll"), expected);
  }
});

test("missing or invalid motion durations do not start a timed animation", () => {
  for (const time of ["", "400", "nans", "-1s"]) {
    assert.equal(readMotionDuration({ getPropertyValue: () => time }, "--motion-value-roll"), 0);
  }
});
