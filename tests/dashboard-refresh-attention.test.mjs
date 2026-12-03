import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/load-ts.mjs";

const { newlyUnreadAttentionProducts } = moduleLoader()("@/lib/dashboard-refresh-attention");

test("marks each existing product once when refresh returns new unread attention", () => {
  const before = { productIds: new Set(["attention", "ordinary", "gone", "read"]), eventIds: new Set(["old-event"]) };
  const currentProductIds = new Set(["attention", "ordinary", "added", "read"]);
  const incoming = [
    { id: "new-alert", productId: "attention", attention: true },
    { id: "second-alert", productId: "attention", attention: true },
    { id: "old-event", productId: "ordinary", attention: true },
    { id: "ordinary-change", productId: "ordinary" },
    { id: "already-read", productId: "read", attention: true, readAt: "2026-12-03T00:00:00Z" },
    { id: "removed-product-alert", productId: "gone", attention: true },
    { id: "new-product-alert", productId: "added", attention: true },
  ];
  assert.deepEqual([...newlyUnreadAttentionProducts(before, incoming, currentProductIds)], ["attention"]);
});
