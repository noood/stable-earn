CREATE TABLE IF NOT EXISTS product_threshold_settings (
  user_id TEXT PRIMARY KEY,
  minimum_apr REAL NOT NULL CHECK (minimum_apr >= 0)
);
