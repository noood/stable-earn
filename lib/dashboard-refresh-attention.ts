import type { ProductChangeEvent } from "./domain";

export type RefreshAttentionSnapshot = {
  productIds: ReadonlySet<string>;
  eventIds: ReadonlySet<string>;
};

export function newlyUnreadAttentionProducts(before: RefreshAttentionSnapshot, incomingEvents: readonly ProductChangeEvent[], currentProductIds: ReadonlySet<string>) {
  return new Set(incomingEvents.filter((event) => event.attention && !event.readAt
    && !before.eventIds.has(event.id)
    && before.productIds.has(event.productId)
    && currentProductIds.has(event.productId)).map((event) => event.productId));
}
