import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ulid } from '@pos/shared';
import { openDb, many, migrate } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

function setup() {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  let now = new Date('2026-09-13T20:30:00+07:00');
  const hub = new Hub(db, () => now);
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'T1' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'T2' };
  const cook: Actor = { staff: hub.login('kitchen', 'kitchen1234')!, terminal_id: 'KDS' };
  hub.addTable(admin, { idempotency_key: ulid(), label: 'A1', zone: 'A' });
  const snap = hub.snapshot();
  const menu = (en: string) => snap.menu_items.find((m) => m.name_en === en)!.id;
  const table = (label: string) => hub.listTables().find((t) => t.label === label)!.id;
  const add = (order_id: string, en: string, qty = 1) =>
    hub.addItem(waiter, { idempotency_key: ulid(), order_id, menu_item_id: menu(en), qty, modifiers: [] });
  const tick = (ms: number) => (now = new Date(now.getTime() + ms));
  return { db, hub, admin, waiter, cook, menu, table, add, tick };
}

test('items start as drafts and reach the kitchen only on send', () => {
  const { hub, waiter, table, add } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table('A1'), guest_count: 2 });
  add(order.id, 'Tom Yum Goong', 2);
  const v = add(order.id, 'Thai Iced Tea');
  assert.ok(v.items.every((i) => i.sent_at === null));
  assert.deepEqual(hub.getTickets(order.id), []);
  assert.deepEqual(hub.activeTickets(['kitchen', 'bar']), []);

  const { order: sent, tickets } = hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  assert.ok(sent.items.every((i) => i.sent_at !== null));
  assert.deepEqual(
    tickets.map((t) => [t.station, t.table_label, t.items.map((i) => `${i.qty}x${i.name_th}`)]),
    [
      ['kitchen', 'A1', ['2xต้มยำกุ้ง']],
      ['bar', 'A1', ['1xชาเย็น']],
    ],
  );
  assert.equal(hub.activeTickets(['kitchen']).length, 1);
  assert.equal(hub.activeTickets(['bar']).length, 1);
  assert.equal(hub.activeTickets(['dessert']).length, 0);
});

test('a second send creates separate tickets; sending nothing is an error', () => {
  const { hub, waiter, add, tick } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  add(order.id, 'Water');
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  assert.throws(() => hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id }), /nothing to send/);

  tick(60_000);
  add(order.id, 'Coke');
  const { tickets } = hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  assert.equal(tickets.length, 1);
  assert.deepEqual(
    tickets[0]!.items.map((i) => i.name_th),
    ['โค้ก'],
  );
  assert.equal(hub.getTickets(order.id).length, 2);
  assert.equal(hub.activeTickets(['bar']).length, 2);
});

test('drafts can be removed without permission; sent items must be voided', () => {
  const { hub, admin, waiter, add } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const draft = add(order.id, 'Coke').items[0]!;
  const removed = hub.removeItem(waiter, { idempotency_key: ulid(), order_item_id: draft.id });
  assert.equal(removed.items.length, 0);
  assert.equal(removed.total_satang, 0);

  const sentItem = add(order.id, 'Coke').items[0]!;
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  assert.throws(
    () => hub.removeItem(waiter, { idempotency_key: ulid(), order_item_id: sentItem.id }),
    /void it instead/,
  );

  const draft2 = add(order.id, 'Water').items.find((i) => i.sent_at === null)!;
  assert.throws(
    () => hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: draft2.id, reason: 'x' }),
    /remove it instead/,
  );

  const voided = hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: sentItem.id, reason: 'spilled' });
  assert.equal(voided.items.find((i) => i.id === sentItem.id)!.kitchen_status, 'voided');
  const ticket = hub.getTickets(order.id)[0]!;
  assert.equal(ticket.items[0]!.kitchen_status, 'voided');
  assert.equal(hub.activeTickets(['bar']).length, 0);
});

test('kitchen status moves queued → cooking → served and clears the ticket', () => {
  const { hub, waiter, cook, add } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  add(order.id, 'Tom Yum Goong');
  add(order.id, 'Steamed Rice');
  const { tickets } = hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  const [a, b] = tickets[0]!.items.map((i) => i.id);

  hub.setKitchenStatus(cook, { idempotency_key: ulid(), order_item_ids: [a!], status: 'cooking' });
  let t = hub.activeTickets(['kitchen'])[0]!;
  assert.deepEqual(
    t.items.map((i) => i.kitchen_status),
    ['cooking', 'queued'],
  );

  hub.setKitchenStatus(cook, { idempotency_key: ulid(), order_item_ids: [a!, b!], status: 'served' });
  assert.equal(hub.activeTickets(['kitchen']).length, 0);
  t = hub.getTickets(order.id)[0]!;
  assert.deepEqual(
    t.items.map((i) => i.kitchen_status),
    ['served', 'served'],
  );
  assert.equal(hub.getOrder(order.id).items[0]!.kitchen_status, 'served');
});

test('kitchen status validation', () => {
  const { hub, waiter, cook, add } = setup();
  const o1 = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const o2 = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const draft = add(o1.id, 'Coke').items[0]!;
  assert.throws(
    () => hub.setKitchenStatus(cook, { idempotency_key: ulid(), order_item_ids: [draft.id], status: 'cooking' }),
    /not sent/,
  );
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o1.id });
  const other = add(o2.id, 'Coke').items[0]!;
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o2.id });
  assert.throws(
    () =>
      hub.setKitchenStatus(cook, { idempotency_key: ulid(), order_item_ids: [draft.id, other.id], status: 'served' }),
    /one order/,
  );
  assert.throws(
    () => hub.setKitchenStatus(cook, { idempotency_key: ulid(), order_item_ids: ['nope'], status: 'served' }),
    /unknown order item/,
  );
  assert.throws(
    () => hub.setKitchenStatus(cook, { idempotency_key: ulid(), order_item_ids: [], status: 'served' }),
    /required/,
  );
  assert.throws(
    () =>
      hub.setKitchenStatus(cook, {
        idempotency_key: ulid(),
        order_item_ids: [draft.id],
        status: 'voided' as unknown as 'served',
      }),
    (e: unknown) => e instanceof HubError && /invalid kitchen status/.test(e.message),
  );
});

test('send is idempotent and logs one event with the item ids', () => {
  const { db, hub, waiter, add } = setup();
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  add(order.id, 'Coke');
  const key = ulid();
  const first = hub.sendOrder(waiter, { idempotency_key: key, order_id: order.id });
  const replay = hub.sendOrder(waiter, { idempotency_key: key, order_id: order.id });
  assert.equal(first.tickets.length, 1);
  assert.deepEqual(replay.tickets, []);
  const events = many<{ type: string; payload: string }>(
    db.prepare("SELECT type, payload FROM events WHERE type = 'order.sent'"),
  );
  assert.equal(events.length, 1);
  assert.deepEqual(JSON.parse(events[0]!.payload).stations, ['bar']);
});

test('migration adds sent_at to a pre-existing database and treats old items as sent', () => {
  const db = openDb(':memory:');
  db.exec('DROP TABLE order_items');
  db.exec(`CREATE TABLE order_items (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL, menu_item_id TEXT NOT NULL, qty INTEGER NOT NULL,
    unit_price_satang INTEGER NOT NULL, kitchen_status TEXT NOT NULL DEFAULT 'queued', station TEXT NOT NULL, note TEXT)`);
  db.prepare(
    "INSERT INTO orders (id, order_no, status, business_day, opened_by, opened_at) VALUES ('o', '0101-001', 'open', '2026-01-01', 's', '2026-01-01T00:00:00Z')",
  ).run();
  db.prepare(
    "INSERT INTO order_items (id, order_id, menu_item_id, qty, unit_price_satang, station) VALUES ('i', 'o', 'm', 1, 100, 'kitchen')",
  ).run();

  migrate(db);

  assert.ok(many<{ name: string }>(db.prepare('PRAGMA table_info(order_items)')).some((c) => c.name === 'sent_at'));
  assert.equal(
    many<{ sent_at: string }>(db.prepare('SELECT sent_at FROM order_items'))[0]!.sent_at,
    '2026-01-01T00:00:00Z',
  );
});

test('kitchen role is restricted to kitchen operations only', () => {
  const { hub, cook, menu, table } = setup();
  assert.throws(
    () => hub.openOrder(cook, { idempotency_key: ulid(), table_id: table('A1'), guest_count: 2 }),
    HubError,
  );
  assert.throws(() => hub.openShift(cook, { idempotency_key: ulid(), opening_cash_satang: 10000 }), HubError);
  assert.throws(
    () => hub.setItemAvailability(cook, { idempotency_key: ulid(), menu_item_id: menu('Coke'), available: false }),
    HubError,
  );
});
