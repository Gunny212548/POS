import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ulid } from '@pos/shared';
import { openDb, many, migrate, one } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

function setup() {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date('2026-09-13T20:30:00+07:00'));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'T1' };
  const manager: Actor = { staff: hub.login('manager', 'manager1234')!, terminal_id: 'T2' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'T3' };
  for (const label of ['A1', 'A2', 'B1']) hub.addTable(admin, { idempotency_key: ulid(), label, zone: label[0]! });
  const table = (label: string) => hub.listTables().find((t) => t.label === label)!.id;
  return { db, hub, admin, manager, waiter, table };
}

test('seating a table requires a guest count', () => {
  const { hub, waiter, table } = setup();
  const a1 = table('A1');
  assert.throws(
    () => hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: null }),
    (e: unknown) => e instanceof HubError && /จำนวนลูกค้า/.test(e.message),
  );
  for (const bad of [0, -1, 1.5, 100, '2']) {
    assert.throws(
      () => hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: bad as number }),
      /จำนวนลูกค้า/,
    );
  }
  assert.equal(hub.getTableState(a1).status, 'free');

  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: 4 });
  assert.equal(order.guest_count, 4);
  assert.equal(hub.getTableState(a1).status, 'seated');
});

test('takeaway orders carry no guest count and cannot set one', () => {
  const { hub, waiter } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  assert.equal(order.guest_count, null);
  assert.throws(() => hub.setGuests(waiter, { idempotency_key: ulid(), order_id: order.id, guest_count: 2 }), /กลับบ้าน/);
});

test('guest count is editable afterwards and logged as an event', () => {
  const { db, hub, waiter, table } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table('A1'), guest_count: 2 });
  const grown = hub.setGuests(waiter, { idempotency_key: ulid(), order_id: order.id, guest_count: 5 });
  assert.equal(grown.guest_count, 5);
  assert.throws(() => hub.setGuests(waiter, { idempotency_key: ulid(), order_id: order.id, guest_count: 0 }), /1-99/);

  const ev = one<{ payload: string }>(db.prepare("SELECT payload FROM events WHERE type = 'order.guests_changed'"))!;
  assert.equal(JSON.parse(ev.payload).guest_count, 5);
});

test('adding a table appends an event and shows up on the floor plan', () => {
  const { db, hub, admin } = setup();
  const before = hub.listTables().length;
  const tables = hub.addTable(admin, { idempotency_key: ulid(), label: 'C1', zone: 'ชั้น 2' });
  assert.equal(tables.length, before + 1);
  const added = tables.find((t) => t.label === 'C1')!;
  assert.equal(added.zone, 'ชั้น 2');

  const ev = one<{ payload: string; actor_id: string }>(
    db.prepare("SELECT payload, actor_id FROM events WHERE type = 'table.added' AND aggregate_id = ?"),
    added.id,
  )!;
  assert.equal(JSON.parse(ev.payload).label, 'C1');
  assert.equal(ev.actor_id, admin.staff.id);
});

test('table labels are trimmed, required, and unique among active tables', () => {
  const { hub, admin } = setup();
  assert.throws(() => hub.addTable(admin, { idempotency_key: ulid(), label: '   ', zone: null }), /ตั้งชื่อโต๊ะ/);
  assert.throws(() => hub.addTable(admin, { idempotency_key: ulid(), label: 'A1', zone: null }), /มีโต๊ะชื่อ "A1"/);
  assert.throws(() => hub.addTable(admin, { idempotency_key: ulid(), label: 'x'.repeat(21), zone: null }), /ยาวเกินไป/);

  const tables = hub.addTable(admin, { idempotency_key: ulid(), label: '  C9  ', zone: '  ' });
  const added = tables.find((t) => t.label === 'C9')!;
  assert.equal(added.zone, null);
});

test('removing a table is a soft delete and frees the label for reuse', () => {
  const { db, hub, admin } = setup();
  const c1 = hub.addTable(admin, { idempotency_key: ulid(), label: 'C1', zone: null }).find((t) => t.label === 'C1')!;
  const after = hub.removeTable(admin, { idempotency_key: ulid(), table_id: c1.id });
  assert.ok(!after.some((t) => t.label === 'C1'));

  const row = one<{ active: number }>(db.prepare('SELECT active FROM dining_tables WHERE id = ?'), c1.id)!;
  assert.equal(row.active, 0, 'row must survive so past orders still resolve');

  const reused = hub.addTable(admin, { idempotency_key: ulid(), label: 'C1', zone: null });
  assert.ok(reused.some((t) => t.label === 'C1'));
});

test('a seated table cannot be removed, and a removed table cannot be seated', () => {
  const { hub, admin, waiter, table } = setup();
  const a1 = table('A1');
  hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: 2 });
  assert.throws(() => hub.removeTable(admin, { idempotency_key: ulid(), table_id: a1 }), /ยังไม่ว่าง/);

  const b1 = table('B1');
  hub.removeTable(admin, { idempotency_key: ulid(), table_id: b1 });
  assert.throws(
    () => hub.openOrder(waiter, { idempotency_key: ulid(), table_id: b1, guest_count: 2 }),
    /unknown table/,
  );
  assert.throws(() => hub.removeTable(admin, { idempotency_key: ulid(), table_id: b1 }), /unknown table/);
});

test('managing tables needs the manage_tables permission', () => {
  const { hub, manager, waiter, table } = setup();
  assert.throws(
    () => hub.addTable(waiter, { idempotency_key: ulid(), label: 'Z1', zone: null }),
    /permission denied: manage_tables/,
  );
  assert.throws(
    () => hub.removeTable(waiter, { idempotency_key: ulid(), table_id: table('A1') }),
    /permission denied: manage_tables/,
  );
  assert.ok(hub.addTable(manager, { idempotency_key: ulid(), label: 'Z1', zone: null }).some((t) => t.label === 'Z1'));
});

test('table commands are idempotent on replay', () => {
  const { db, hub, admin } = setup();
  const key = ulid();
  const first = hub.addTable(admin, { idempotency_key: key, label: 'C1', zone: null });
  const replay = hub.addTable(admin, { idempotency_key: key, label: 'C1', zone: null });
  assert.deepEqual(first, replay);
  const added = many(
    db.prepare("SELECT id FROM events WHERE type = 'table.added' AND json_extract(payload, '$.label') = 'C1'"),
  );
  assert.equal(added.length, 1);
});

test('an existing database file opens after the layout change', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pos-migrate-'));
  const file = join(dir, 'hub.db');
  try {
    const legacy = openDb(file);
    legacy.exec('DROP INDEX IF EXISTS dining_tables_label_idx');
    legacy.exec('DROP TABLE dining_tables');
    legacy.exec(
      'CREATE TABLE dining_tables (id TEXT PRIMARY KEY, label TEXT NOT NULL, zone TEXT, config_version INTEGER NOT NULL)',
    );
    legacy
      .prepare('INSERT INTO dining_tables (id, label, zone, config_version) VALUES (?, ?, ?, 1)')
      .run('t1', 'A1', 'ในร้าน');
    legacy.close();

    // Reopening runs schema.sql then migrate() — the order that broke once.
    const reopened = openDb(file);
    try {
      const list = new Hub(reopened).listTables();
      assert.equal(list.length, 1);
      assert.equal(list[0]!.id, 't1');
      assert.equal(list[0]!.label, 'A1');
      assert.equal(list[0]!.zone, 'ในร้าน');
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy config-owned dining_tables migrate to hub-owned layout', () => {
  const db = openDb(':memory:');
  db.exec('DROP INDEX IF EXISTS dining_tables_label_idx');
  db.exec('DROP TABLE dining_tables');
  db.exec(
    'CREATE TABLE dining_tables (id TEXT PRIMARY KEY, label TEXT NOT NULL, zone TEXT, config_version INTEGER NOT NULL)',
  );
  db.prepare('INSERT INTO dining_tables (id, label, zone, config_version) VALUES (?, ?, ?, 1)').run(
    't1',
    'A1',
    'ในร้าน',
  );

  migrate(db);

  const cols = many<{ name: string }>(db.prepare('PRAGMA table_info(dining_tables)')).map((c) => c.name);
  assert.ok(cols.includes('active') && cols.includes('created_at'));
  assert.ok(!cols.includes('config_version'));

  const hub = new Hub(db);
  const list = hub.listTables();
  assert.equal(list.length, 1);
  assert.equal(list[0]!.id, 't1');
  assert.equal(list[0]!.label, 'A1');
  assert.equal(list[0]!.zone, 'ในร้าน');
  assert.equal(many(db.prepare("SELECT name FROM sqlite_master WHERE name = 'dining_tables_new'")).length, 0);
});
