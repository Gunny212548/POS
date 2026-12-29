import { readFileSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { ulid } from '@pos/shared';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

const DEFAULT_SETTINGS: [string, string][] = [
  ['tenant_id', 'tenant-1'],
  ['store_id', 'store-1'],
  ['cloud_sync_url', ''],
  ['cloud_sync_api_key', ''],
  ['store_name', 'ร้านอาหาร POS'],
  ['tax_id', '0105500000000'],
  ['pos_machine_code', 'E010000000001'],
  ['receipt_prefix', 'ABB'],
  ['receipt_counter', '0'],
  ['promptpay_id', '0812345678'],
  ['require_promptpay_slip', '1'],
  ['session_ttl_hours', '8'],
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Migrations for databases created before a schema change. Exported for tests; openDb runs it.
export function migrate(db: DatabaseSync): void {
  const itemCols = many<{ name: string }>(db.prepare('PRAGMA table_info(order_items)'));
  if (!itemCols.some((c) => c.name === 'sent_at')) {
    db.exec('ALTER TABLE order_items ADD COLUMN sent_at TEXT');
    db.exec('UPDATE order_items SET sent_at = (SELECT opened_at FROM orders WHERE orders.id = order_items.order_id)');
  }
  if (!itemCols.some((c) => c.name === 'name_th')) {
    db.exec('ALTER TABLE order_items ADD COLUMN name_th TEXT');
    db.exec('ALTER TABLE order_items ADD COLUMN name_en TEXT');
    db.exec(
      `UPDATE order_items SET
         name_th = (SELECT name_th FROM menu_items WHERE menu_items.id = order_items.menu_item_id),
         name_en = (SELECT name_en FROM menu_items WHERE menu_items.id = order_items.menu_item_id)`,
    );
  }

  const discountCols = many<{ name: string }>(db.prepare('PRAGMA table_info(order_discounts)'));
  if (!discountCols.some((c) => c.name === 'order_item_id')) {
    db.exec('ALTER TABLE order_discounts ADD COLUMN order_item_id TEXT REFERENCES order_items(id)');
  }

  // PIN login → username + password. The old PIN hash carries over as the password hash,
  // so a PIN of 1234 becomes the password 1234 under the username matching the role.
  const staffCols = many<{ name: string }>(db.prepare('PRAGMA table_info(staff)'));
  if (staffCols.some((c) => c.name === 'pin_hash')) {
    // Build the replacement under a temporary name and rename it into place. Renaming `staff`
    // itself would make SQLite rewrite the foreign key in `sessions` to follow the temporary
    // name, leaving it dangling as soon as that table is dropped.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        db.exec(`CREATE TABLE staff_new (
        id              TEXT PRIMARY KEY,
        username        TEXT NOT NULL UNIQUE,
        name            TEXT NOT NULL,
        password_hash   TEXT NOT NULL,
        role            TEXT NOT NULL,
        config_version  INTEGER NOT NULL,
        active          INTEGER NOT NULL DEFAULT 1
      )`);
        db.exec(`INSERT INTO staff_new (id, username, name, password_hash, role, config_version, active)
        SELECT id,
               CASE role WHEN 'admin' THEN 'owner' WHEN 'waiter' THEN 'employee' ELSE role END,
               name, pin_hash,
               CASE role WHEN 'admin' THEN 'owner' WHEN 'waiter' THEN 'employee' ELSE role END,
               config_version, active
        FROM staff`);
        db.exec('DROP TABLE staff');
        db.exec('ALTER TABLE staff_new RENAME TO staff');
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }

  // Migrate legacy role names: admin -> owner, waiter -> employee.
  db.exec(`UPDATE staff SET role = 'owner' WHERE role = 'admin'`);
  db.exec(`UPDATE staff SET role = 'employee' WHERE role = 'waiter'`);
  db.exec(`UPDATE staff SET name = 'เจ้าของร้าน' WHERE role = 'owner' AND name = 'ผู้ดูแลระบบ'`);
  db.exec(`UPDATE staff SET name = 'พนักงาน' WHERE role = 'employee' AND name = 'พนักงานเสิร์ฟ'`);

  if (!many<{ name: string }>(db.prepare('PRAGMA table_info(orders)')).some((c) => c.name === 'guest_count')) {
    db.exec('ALTER TABLE orders ADD COLUMN guest_count INTEGER');
  }

  // Table layout moved from cloud config to hub-owned transactional data.
  const tableCols = many<{ name: string }>(db.prepare('PRAGMA table_info(dining_tables)'));
  if (tableCols.length > 0 && !tableCols.some((c) => c.name === 'active')) {
    const now = new Date().toISOString();
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        db.exec(`CREATE TABLE dining_tables_new (
        id          TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        zone        TEXT,
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`);
        db.prepare(
          `INSERT INTO dining_tables_new (id, label, zone, active, created_at, updated_at)
         SELECT id, label, zone, 1, ?, ? FROM dining_tables`,
        ).run(now, now);
        db.exec('DROP TABLE dining_tables');
        db.exec('ALTER TABLE dining_tables_new RENAME TO dining_tables');
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }

  // Menu images & sort order for existing DBs
  const menuCols = many<{ name: string }>(db.prepare('PRAGMA table_info(menu_items)'));
  if (menuCols.length > 0 && !menuCols.some((c) => c.name === 'image_url')) {
    db.exec('ALTER TABLE menu_items ADD COLUMN image_url TEXT');
  }
  if (menuCols.length > 0 && !menuCols.some((c) => c.name === 'sort_order')) {
    db.exec('ALTER TABLE menu_items ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
  }

  // Table reservation details on transactional table_state
  const tsCols = many<{ name: string }>(db.prepare('PRAGMA table_info(table_state)'));
  if (tsCols.length > 0 && !tsCols.some((c) => c.name === 'reserved_name')) {
    db.exec('ALTER TABLE table_state ADD COLUMN reserved_name TEXT');
    db.exec('ALTER TABLE table_state ADD COLUMN reserved_phone TEXT');
    db.exec('ALTER TABLE table_state ADD COLUMN reserved_time TEXT');
    db.exec('ALTER TABLE table_state ADD COLUMN reserved_guests INTEGER');
    db.exec('ALTER TABLE table_state ADD COLUMN reserved_note TEXT');
  }

  // Payment transfer slip photo & shift attribution for PromptPay verification / Z-Report accuracy
  const payCols = many<{ name: string }>(db.prepare('PRAGMA table_info(payments)'));
  if (payCols.length > 0 && !payCols.some((c) => c.name === 'slip_image_url')) {
    db.exec('ALTER TABLE payments ADD COLUMN slip_image_url TEXT');
  }
  if (payCols.length > 0 && !payCols.some((c) => c.name === 'shift_id')) {
    db.exec('ALTER TABLE payments ADD COLUMN shift_id TEXT REFERENCES shifts(id)');
  }

  // Purge any legacy unhashed session tokens so sessions strictly hold SHA-256 hex hashes only (blocks Pass-the-Hash).
  db.exec("DELETE FROM sessions WHERE length(token) != 64 OR token GLOB '*[^0-9a-f]*'");

  // Backfill store / receipt settings for existing DBs without overwriting configured values.
  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of DEFAULT_SETTINGS) insSetting.run(k, v);

  // Indexes over migrated columns must come last: schema.sql runs before this and would fail
  // against a database whose table has not grown the column yet.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS dining_tables_label_idx ON dining_tables(label) WHERE active = 1');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS menu_categories_name_idx ON menu_categories(name) WHERE active = 1');

  // Backfill menu_categories for existing databases that already have active menu_items.
  const existingCats = many<{ category: string }>(
    db.prepare(
      `SELECT DISTINCT m.category
       FROM menu_items m
       LEFT JOIN menu_categories c ON c.name = m.category AND c.active = 1
       WHERE m.active = 1 AND c.id IS NULL
       ORDER BY m.category`,
    ),
  );
  if (existingCats.length > 0) {
    const maxRow = one<{ m: number | null }>(
      db.prepare('SELECT MAX(sort_order) AS m FROM menu_categories WHERE active = 1'),
    );
    let nextOrder = (maxRow?.m ?? 0) + 1;
    const insCat = db.prepare('INSERT INTO menu_categories (id, name, sort_order, active) VALUES (?, ?, ?, 1)');
    for (const row of existingCats) {
      insCat.run(ulid(), row.category, nextOrder++);
    }
  }
}

// node:sqlite yields null-prototype rows; spread them into plain objects.
export function one<T>(stmt: StatementSync, ...params: (string | number | null)[]): T | undefined {
  const row = stmt.get(...params);
  return row === undefined ? undefined : ({ ...row } as T);
}

export function many<T>(stmt: StatementSync, ...params: (string | number | null)[]): T[] {
  return stmt.all(...params).map((row) => ({ ...row }) as T);
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
