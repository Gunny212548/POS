-- Local hub schema. Mirrors POS_DESIGN.md §3 (local subset) plus hub-internal tables.

-- === CONFIG (cloud -> local, read-only on hub) ===

CREATE TABLE IF NOT EXISTS settings (
  key             TEXT PRIMARY KEY,
  value           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staff (
  id              TEXT PRIMARY KEY,
  username        TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  role            TEXT NOT NULL,               -- owner | manager | cashier | employee | kitchen
  config_version  INTEGER NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS menu_categories (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS menu_items (
  id              TEXT PRIMARY KEY,
  name_th         TEXT NOT NULL,
  name_en         TEXT NOT NULL,
  price_satang    INTEGER NOT NULL,
  category        TEXT NOT NULL,
  station         TEXT NOT NULL DEFAULT 'kitchen',
  image_url       TEXT,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  config_version  INTEGER NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS menu_modifiers (
  id                  TEXT PRIMARY KEY,
  menu_item_id        TEXT REFERENCES menu_items(id), -- NULL = available on all menu items
  name                TEXT NOT NULL,
  price_delta_satang  INTEGER NOT NULL DEFAULT 0,
  active              INTEGER NOT NULL DEFAULT 1
);

-- === LIVE OPERATIONAL STATE + TABLE LAYOUT (transactional, local -> cloud) ===

CREATE TABLE IF NOT EXISTS dining_tables (
  id              TEXT PRIMARY KEY,
  label           TEXT NOT NULL,
  zone            TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
-- dining_tables_label_idx is created in migrate(), after an older table has grown its `active` column.

CREATE TABLE IF NOT EXISTS table_state (
  table_id        TEXT PRIMARY KEY REFERENCES dining_tables(id),
  status          TEXT NOT NULL DEFAULT 'free',
  order_id        TEXT,
  reserved_name   TEXT,
  reserved_phone  TEXT,
  reserved_time   TEXT,
  reserved_guests INTEGER,
  reserved_note   TEXT,
  updated_by      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_availability (
  menu_item_id    TEXT PRIMARY KEY,
  available       INTEGER NOT NULL DEFAULT 1,
  updated_by      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id                     TEXT PRIMARY KEY,
  order_no               TEXT NOT NULL UNIQUE,
  status                 TEXT NOT NULL,
  table_id               TEXT REFERENCES dining_tables(id),
  guest_count            INTEGER,
  business_day           TEXT NOT NULL,
  opened_by              TEXT NOT NULL,
  opened_at              TEXT NOT NULL,
  closed_at              TEXT,
  subtotal_satang        INTEGER NOT NULL DEFAULT 0,
  discount_satang        INTEGER NOT NULL DEFAULT 0,
  service_charge_rate_bp INTEGER NOT NULL DEFAULT 0,
  service_charge_satang  INTEGER NOT NULL DEFAULT 0,
  vat_rate_bp            INTEGER NOT NULL DEFAULT 0,
  vat_inclusive          INTEGER NOT NULL DEFAULT 1,
  vat_satang             INTEGER NOT NULL DEFAULT 0,
  total_satang           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status);
CREATE INDEX IF NOT EXISTS orders_business_day_idx ON orders(business_day);

CREATE TABLE IF NOT EXISTS order_discounts (
  id              TEXT PRIMARY KEY,
  order_id        TEXT NOT NULL REFERENCES orders(id),
  order_item_id   TEXT REFERENCES order_items(id),
  kind            TEXT NOT NULL,
  value_bp        INTEGER,
  amount_satang   INTEGER NOT NULL,
  reason          TEXT NOT NULL,
  actor_id        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  id                 TEXT PRIMARY KEY,
  order_id           TEXT NOT NULL REFERENCES orders(id),
  menu_item_id       TEXT NOT NULL,
  name_th            TEXT,                        -- snapshot at order time (§6.1)
  name_en            TEXT,                        -- snapshot at order time (§6.1)
  qty                INTEGER NOT NULL,
  unit_price_satang  INTEGER NOT NULL,
  kitchen_status     TEXT NOT NULL DEFAULT 'queued',
  station            TEXT NOT NULL,
  note               TEXT,
  sent_at            TEXT                          -- NULL = draft, not yet sent to the kitchen
);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items(order_id);

CREATE TABLE IF NOT EXISTS item_modifiers (
  id                  TEXT PRIMARY KEY,
  order_item_id       TEXT NOT NULL REFERENCES order_items(id),
  name                TEXT NOT NULL,
  price_delta_satang  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS item_modifiers_item_idx ON item_modifiers(order_item_id);

CREATE TABLE IF NOT EXISTS payments (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id),
  shift_id         TEXT REFERENCES shifts(id),
  type             TEXT NOT NULL DEFAULT 'sale',
  method           TEXT NOT NULL,
  amount_satang    INTEGER NOT NULL,
  tendered_satang  INTEGER,
  idempotency_key  TEXT NOT NULL UNIQUE,
  verified_mode    TEXT NOT NULL DEFAULT 'auto',
  slip_image_url   TEXT,
  sync_status      TEXT NOT NULL DEFAULT 'pending',
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments(order_id);

CREATE TABLE IF NOT EXISTS receipts (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id),
  receipt_no       TEXT NOT NULL,
  kind             TEXT NOT NULL,                 -- abbreviated | full | copy
  issued_at        TEXT NOT NULL,
  actor_id         TEXT NOT NULL,
  payload          TEXT NOT NULL                  -- JSON snapshot of ReceiptPayload
);
CREATE INDEX IF NOT EXISTS receipts_order_idx ON receipts(order_id);

CREATE TABLE IF NOT EXISTS shifts (
  id                   TEXT PRIMARY KEY,
  opened_by            TEXT NOT NULL,
  opened_at            TEXT NOT NULL,
  opening_cash_satang  INTEGER NOT NULL,
  closed_by            TEXT,
  closed_at            TEXT,
  expected_cash_satang INTEGER,
  counted_cash_satang  INTEGER,
  difference_satang    INTEGER,
  note                 TEXT,
  z_report             TEXT                       -- JSON snapshot of ZReport on close
);

CREATE TABLE IF NOT EXISTS paid_outs (
  id               TEXT PRIMARY KEY,
  shift_id         TEXT NOT NULL REFERENCES shifts(id),
  amount_satang    INTEGER NOT NULL,
  reason           TEXT NOT NULL,
  actor_id         TEXT NOT NULL,
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS paid_outs_shift_idx ON paid_outs(shift_id);

-- === INVENTORY & RECIPES (§6.6) ===

CREATE TABLE IF NOT EXISTS ingredients (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  unit                 TEXT NOT NULL,
  low_stock_threshold  REAL NOT NULL DEFAULT 0,
  active               INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS recipes (
  menu_item_id   TEXT NOT NULL REFERENCES menu_items(id),
  ingredient_id  TEXT NOT NULL REFERENCES ingredients(id),
  qty_per_unit   REAL NOT NULL,
  PRIMARY KEY (menu_item_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id             TEXT PRIMARY KEY,
  ingredient_id  TEXT NOT NULL REFERENCES ingredients(id),
  delta          REAL NOT NULL,
  kind           TEXT NOT NULL,                 -- sale | purchase | waste | count
  ref            TEXT,
  actor_id       TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS stock_movements_ing_idx ON stock_movements(ingredient_id, id);

CREATE TABLE IF NOT EXISTS events (
  id               TEXT PRIMARY KEY,
  type             TEXT NOT NULL,
  aggregate_id     TEXT NOT NULL,
  payload          TEXT NOT NULL,
  actor_id         TEXT NOT NULL,
  terminal_id      TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL UNIQUE,
  sync_status      TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX IF NOT EXISTS events_sync_idx ON events(sync_status, id);

-- === HUB-INTERNAL ===

CREATE TABLE IF NOT EXISTS order_counters (
  business_day    TEXT PRIMARY KEY,
  next            INTEGER NOT NULL
);

-- Logged-in terminals. Local only: never synced, and cleared when a device logs out.
CREATE TABLE IF NOT EXISTS sessions (
  token           TEXT PRIMARY KEY,
  staff_id        TEXT NOT NULL REFERENCES staff(id),
  terminal_id     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL
);
