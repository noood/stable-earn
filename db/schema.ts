import { historySchemaStatements } from "@/lib/product-history-schema";

export const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS refresh_control (
    user_id TEXT PRIMARY KEY,
    daily_day TEXT,
    scheduled_done_at INTEGER,
    lease_token TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS holdings (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0 CHECK (amount >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_holdings_user_id
    ON holdings (user_id)`,
  `CREATE TABLE IF NOT EXISTS holding_positions (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    position_key TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0 CHECK (amount >= 0),
    purchase_at TEXT,
    redeem_at TEXT,
    source TEXT NOT NULL CHECK (source IN ('api', 'manual')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id, position_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_holding_positions_user_id
    ON holding_positions (user_id)`,
  `CREATE TABLE IF NOT EXISTS product_overrides (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    confirmed_apr REAL CHECK (confirmed_apr IS NULL OR (confirmed_apr >= 0 AND confirmed_apr <= 10000)),
    purchase_date TEXT,
    eligibility_confirmed INTEGER,
    product_kind_override TEXT CHECK (product_kind_override IS NULL OR product_kind_override IN ('flexible', 'fixed', 'limited')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_product_overrides_user_id
    ON product_overrides (user_id)`,
  `CREATE TABLE IF NOT EXISTS product_override_limits (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    first_tier_limit REAL CHECK (first_tier_limit IS NULL OR first_tier_limit > 0),
    first_tier_unlimited INTEGER CHECK (first_tier_unlimited IN (0, 1))
      CHECK (first_tier_unlimited IS NOT 1 OR first_tier_limit IS NULL),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_product_override_limits_user_id
    ON product_override_limits (user_id)`,
  `CREATE TABLE IF NOT EXISTS product_override_terms (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    term_days REAL CHECK (term_days IS NULL OR (term_days > 0 AND term_days <= 3650)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_product_override_terms_user_id
    ON product_override_terms (user_id)`,
  `CREATE TABLE IF NOT EXISTS user_products (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    asset TEXT NOT NULL CHECK (asset IN ('USDT', 'USDC', 'USDGO', 'BTC')),
    product_kind TEXT NOT NULL CHECK (product_kind IN ('flexible', 'fixed', 'limited')),
    term_days REAL CHECK (term_days IS NULL OR (term_days > 0 AND term_days <= 3650)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_products_user_id
    ON user_products (user_id)`,
  `CREATE TABLE IF NOT EXISTS hidden_seed_products (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_hidden_seed_products_user_id
    ON hidden_seed_products (user_id)`,
  `CREATE TABLE IF NOT EXISTS exchange_credentials (
    user_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    iv TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, account_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_exchange_credentials_user_id
    ON exchange_credentials (user_id)`,
  `CREATE TABLE IF NOT EXISTS wallet_configs (
    user_id TEXT PRIMARY KEY,
    address TEXT NOT NULL CHECK (
      length(address) = 42 AND substr(address, 1, 2) = '0x'
      AND substr(address, 3) NOT GLOB '*[^0-9a-f]*'
      AND address != '0x0000000000000000000000000000000000000000'
    ),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS coinbase_lending_wallet_configs (
    user_id TEXT PRIMARY KEY,
    address TEXT NOT NULL CHECK (
      length(address) = 42 AND substr(address, 1, 2) = '0x'
      AND substr(address, 3) NOT GLOB '*[^0-9a-f]*'
      AND address != '0x0000000000000000000000000000000000000000'
    ),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS product_threshold_settings (
    user_id TEXT PRIMARY KEY,
    minimum_apr REAL NOT NULL CHECK (minimum_apr >= 0)
  )`,
  `CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY,
    manual_refresh_cooldown_minutes INTEGER NOT NULL DEFAULT 30
      CHECK (manual_refresh_cooldown_minutes IN (0, 30)),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS capability_probe_cooldowns (
    user_id TEXT PRIMARY KEY,
    cooldown_until INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS rate_snapshots (
    product_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sync_snapshots (
    owner_id TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    payload TEXT,
    updated_at TEXT,
    last_attempt_at TEXT,
    last_manual_at TEXT,
    last_error TEXT,
    PRIMARY KEY (owner_id, cache_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_snapshots_updated_at
    ON sync_snapshots (updated_at)`,
  `CREATE TABLE IF NOT EXISTS product_change_events (
    owner_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    change_type TEXT NOT NULL CHECK (change_type IN ('rate', 'capacity', 'holding', 'maturity', 'availability')),
    title TEXT NOT NULL,
    before_value TEXT,
    after_value TEXT,
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('定时刷新', '手动刷新', '每日首次打开', '手动编辑')),
    attention INTEGER NOT NULL DEFAULT 0 CHECK (attention IN (0, 1)),
    read_at TEXT,
    PRIMARY KEY (owner_id, event_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_product_change_events_owner_product_time
    ON product_change_events (owner_id, product_id, observed_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_product_change_events_owner_time
    ON product_change_events (owner_id, observed_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_product_change_events_unread_attention
    ON product_change_events (owner_id, product_id, observed_at DESC)
    WHERE attention = 1 AND read_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS product_catalog (
    owner_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    -- Removed by drizzle/0012 after aliases are captured. Kept here so a
    -- fresh pre-migration database can run the ordered migrations safely.
    canonical_product_id TEXT NOT NULL,
    identity_key TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    archived_at TEXT,
    PRIMARY KEY (owner_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_product_catalog_owner_identity
    ON product_catalog (owner_id, identity_key)`,
  `CREATE INDEX IF NOT EXISTS idx_product_catalog_owner_status
    ON product_catalog (owner_id, status)`,
  `CREATE TABLE IF NOT EXISTS product_identity_aliases (
    owner_id TEXT NOT NULL,
    alias TEXT NOT NULL,
    product_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, alias)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_product_identity_aliases_product
    ON product_identity_aliases (owner_id, product_id)`,
  `CREATE TABLE IF NOT EXISTS hidden_products (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_hidden_products_user_id
    ON hidden_products (user_id)`,
  ...historySchemaStatements,
] as const;
