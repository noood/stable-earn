import type { D1Database } from "@cloudflare/workers-types";
import { minimumOpportunityApr } from "./opportunity-policy";

export function isProductThreshold(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export async function loadProductThreshold(db: D1Database, userId: string) {
  const row = await db.prepare("SELECT minimum_apr FROM product_threshold_settings WHERE user_id = ?")
    .bind(userId).first<{ minimum_apr: number }>();
  return row?.minimum_apr ?? minimumOpportunityApr;
}

export async function saveProductThreshold(db: D1Database, userId: string, threshold: number) {
  await db.prepare(`INSERT INTO product_threshold_settings (user_id, minimum_apr) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET minimum_apr = excluded.minimum_apr`).bind(userId, threshold).run();
}
