import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const { plainDecimalText } = moduleLoader()("@/lib/input-number-text.ts");

test("small amounts never turn into exponent notation", () => {
  assert.equal(plainDecimalText(0.0000005, 8), "0.0000005");
  assert.equal(plainDecimalText(0.00000001, 8), "0.00000001");
  assert.equal(String(0.0000005), "5e-7", "documents why String() is not used");
});

test("ordinary amounts keep their value and lose only trailing zeros", () => {
  assert.equal(plainDecimalText(41.25, 8), "41.25");
  assert.equal(plainDecimalText(100, 8), "100");
  assert.equal(plainDecimalText(10, 2), "10");
  assert.equal(plainDecimalText(0.1 + 0.2, 8), "0.3");
  assert.equal(plainDecimalText(1234567.891, 8), "1234567.891");
});

test("zero and non-finite input produce stable text", () => {
  assert.equal(plainDecimalText(0, 8), "0");
  assert.equal(plainDecimalText(Number.NaN, 8), "");
  assert.equal(plainDecimalText(Number.POSITIVE_INFINITY, 8), "");
});
