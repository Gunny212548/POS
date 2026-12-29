import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ulid } from '@pos/shared';
import { openDb, many } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

function setup(at = '2026-09-13T20:30:00+07:00') {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  let now = new Date(at);
  const hub = new Hub(db, () => now);
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'T1' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'T2' };
  for (const label of ['A1', 'A2']) hub.addTable(admin, { idempotency_key: ulid(), label, zone: label[0]! });
  const snap = hub.snapshot();
  const menu = (en: string) => snap.menu_items.find((m) => m.name_en === en)!.id;
  const table = (label: string) => hub.listTables().find((t) => t.label === label)!.id;
  return { db, hub, admin, waiter, menu, table, setNow: (s: string) => (now = new Date(s)) };
}

test('order_no sequences per business day, including past midnight', () => {
  const { hub, waiter, setNow } = setup();
  const a = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const b = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  assert.equal(a.order_no, '0913-001');
  assert.equal(b.order_no, '0913-002');
  assert.equal(a.business_day, '2026-09-13');

  setNow('2026-09-14T01:30:00+07:00');
  const c = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  assert.equal(c.order_no, '0913-003');
  assert.equal(c.business_day, '2026-09-13');

  setNow('2026-09-14T05:00:00+07:00');
  const d = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  assert.equal(d.order_no, '0914-001');
});

test('totals are VAT-inclusive and recomputed on every mutation', () => {
  const { hub, waiter, menu } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  assert.equal(order.vat_rate_bp, 700);
  assert.equal(order.vat_inclusive, true);

  hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: menu('Pad Thai with Shrimp'),
    qty: 2,
    modifiers: [],
  });
  const after = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: menu('Thai Iced Tea'),
    qty: 1,
    modifiers: [],
    note: 'หวานน้อย',
  });

  assert.equal(after.subtotal_satang, 15500);
  assert.equal(after.total_satang, 15500);
  assert.equal(after.vat_satang, 1014);
  assert.equal(after.items.length, 2);
  assert.equal(after.items[0]!.line_satang, 12000);
  assert.equal(after.items[1]!.note, 'หวานน้อย');
  assert.equal(after.items[1]!.station, 'bar');
});

test('modifiers are snapshotted on the item and priced into the line', () => {
  const { hub, admin, waiter, menu } = setup();
  hub.addModifier(admin, { idempotency_key: ulid(), menu_item_id: null, name: 'extra shot', price_delta_satang: 1500 });
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const v = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: menu('Iced Coffee'),
    qty: 1,
    modifiers: [{ name: 'extra shot', price_delta_satang: 1500 }],
  });
  assert.deepEqual(v.items[0]!.modifiers, [{ name: 'extra shot', price_delta_satang: 1500 }]);
  assert.equal(v.items[0]!.line_satang, 6000);
  assert.equal(v.total_satang, 6000);
});

test('unit price is a snapshot: later menu edits do not touch the order', () => {
  const { db, hub, waiter, menu } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const id = menu('Coke');
  hub.addItem(waiter, { idempotency_key: ulid(), order_id: order.id, menu_item_id: id, qty: 1, modifiers: [] });
  db.prepare('UPDATE menu_items SET price_satang = 9900 WHERE id = ?').run(id);
  assert.equal(hub.getOrder(order.id).total_satang, 2000);
});

test('void requires permission and a reason, then recomputes', () => {
  const { hub, admin, waiter, menu } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const v = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: menu('Tom Yum Goong'),
    qty: 1,
    modifiers: [],
  });
  const itemId = v.items[0]!.id;
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });

  assert.throws(
    () => hub.voidItem(waiter, { idempotency_key: ulid(), order_item_id: itemId, reason: 'wrong table' }),
    (e: unknown) => e instanceof HubError && /permission/.test(e.message),
  );
  assert.throws(
    () => hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: itemId, reason: '  ' }),
    (e: unknown) => e instanceof HubError && /reason/.test(e.message),
  );

  const voided = hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: itemId, reason: 'wrong table' });
  assert.equal(voided.items[0]!.kitchen_status, 'voided');
  assert.equal(voided.total_satang, 0);
  assert.throws(
    () => hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: itemId, reason: 'again' }),
    /already voided/,
  );
});

test('replaying an idempotency key is a no-op', () => {
  const { hub, waiter, menu } = setup();
  const key = ulid();
  const a = hub.openOrder(waiter, { idempotency_key: key, table_id: null, guest_count: null });
  const b = hub.openOrder(waiter, { idempotency_key: key, table_id: null, guest_count: null });
  assert.equal(a.id, b.id);
  assert.equal(a.order_no, b.order_no);

  const addKey = ulid();
  hub.addItem(waiter, { idempotency_key: addKey, order_id: a.id, menu_item_id: menu('Water'), qty: 1, modifiers: [] });
  const again = hub.addItem(waiter, {
    idempotency_key: addKey,
    order_id: a.id,
    menu_item_id: menu('Water'),
    qty: 1,
    modifiers: [],
  });
  assert.equal(again.items.length, 1);
  assert.equal(again.total_satang, 1500);
});

test('opening on a table seats it; a seated table cannot be opened again', () => {
  const { hub, waiter, table } = setup();
  const a1 = table('A1');
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: 2 });
  assert.deepEqual(hub.getTableState(a1), { table_id: a1, status: 'seated', order_id: order.id });
  assert.throws(() => hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: 2 }), /seated/);
  assert.throws(
    () => hub.openOrder(waiter, { idempotency_key: ulid(), table_id: 'nope', guest_count: 2 }),
    /unknown table/,
  );
  assert.equal(hub.snapshot().open_orders.length, 1);
});

test('input validation', () => {
  const { hub, waiter, menu } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const base = {
    order_id: order.id,
    menu_item_id: menu('Water'),
    modifiers: [] as { name: string; price_delta_satang: number }[],
  };
  assert.throws(() => hub.addItem(waiter, { idempotency_key: ulid(), ...base, qty: 0 }), /qty/);
  assert.throws(() => hub.addItem(waiter, { idempotency_key: ulid(), ...base, qty: 1.5 }), /qty/);
  assert.throws(
    () => hub.addItem(waiter, { idempotency_key: ulid(), ...base, qty: 1, menu_item_id: 'x' }),
    /unknown menu item/,
  );
  assert.throws(
    () => hub.addItem(waiter, { idempotency_key: ulid(), ...base, qty: 1, order_id: 'x' }),
    /unknown order/,
  );
  assert.throws(
    () =>
      hub.addItem(waiter, {
        idempotency_key: ulid(),
        ...base,
        qty: 1,
        modifiers: [{ name: '', price_delta_satang: 1 }],
      }),
    /modifier/,
  );
  assert.throws(
    () => hub.openOrder(waiter, { idempotency_key: '', table_id: null, guest_count: null }),
    /idempotency_key/,
  );
});

test('every mutation is an event stamped with actor and terminal', () => {
  const { db, hub, admin, waiter, menu } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const v = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: menu('Water'),
    qty: 1,
    modifiers: [],
  });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: v.items[0]!.id, reason: 'spilled' });

  const events = many<{ type: string; actor_id: string; terminal_id: string; payload: string; sync_status: string }>(
    db.prepare(
      'SELECT type, actor_id, terminal_id, payload, sync_status FROM events WHERE aggregate_id = ? ORDER BY id',
    ),
    order.id,
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ['order.opened', 'item.added', 'order.sent', 'item.voided'],
  );
  assert.deepEqual(
    events.map((e) => e.terminal_id),
    ['T2', 'T2', 'T2', 'T1'],
  );
  assert.equal(events[3]!.actor_id, admin.staff.id);
  assert.equal(JSON.parse(events[3]!.payload).reason, 'spilled');
  assert.ok(events.every((e) => e.sync_status === 'pending'));
});

test('a failed command leaves no partial state', () => {
  const { db, hub, waiter, table } = setup();
  const a1 = table('A1');
  hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: 2 });
  const before = many(db.prepare('SELECT id FROM events')).length;
  assert.throws(() => hub.openOrder(waiter, { idempotency_key: ulid(), table_id: a1, guest_count: 2 }));
  assert.equal(many(db.prepare('SELECT id FROM events')).length, before);
  assert.equal(many(db.prepare('SELECT id FROM orders')).length, 1);
});
