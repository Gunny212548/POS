import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ulid } from '@pos/shared';
import { openDb } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

function setup() {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date('2026-09-13T12:00:00+07:00'));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
  const cashier: Actor = { staff: hub.login('cashier', 'cashier1234')!, terminal_id: 'pos-c' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-2' };
  hub.addTable(admin, { idempotency_key: ulid(), label: 'A1', zone: 'A' });
  const tables = hub.addTable(admin, { idempotency_key: ulid(), label: 'A2', zone: 'A' });
  const menu = hub.snapshot().menu_items;
  return { hub, admin, cashier, waiter, t1: tables[0]!, t2: tables[1]!, menu };
}

test('moveTable moves order to free table and frees old table', () => {
  const { hub, waiter, t1, t2 } = setup();
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: t1.id, guest_count: 3 });
  const moved = hub.moveTable(waiter, { idempotency_key: ulid(), order_id: o.id, to_table_id: t2.id });
  assert.equal(moved.order.table_id, t2.id);
  assert.equal(hub.getTableState(t1.id).status, 'free');
  assert.equal(hub.getTableState(t2.id).status, 'seated');
  assert.equal(hub.getTableState(t2.id).order_id, o.id);
});

test('mergeOrders moves items to target, voids source, and frees source table', () => {
  const { hub, waiter, t1, t2, menu } = setup();
  const o1 = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: t1.id, guest_count: 2 });
  const o2 = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: t2.id, guest_count: 3 });
  hub.addItem(waiter, { idempotency_key: ulid(), order_id: o1.id, menu_item_id: menu[0]!.id, qty: 1, modifiers: [] });
  hub.addItem(waiter, { idempotency_key: ulid(), order_id: o2.id, menu_item_id: menu[1]!.id, qty: 2, modifiers: [] });

  const merged = hub.mergeOrders(waiter, {
    idempotency_key: ulid(),
    source_order_id: o1.id,
    target_order_id: o2.id,
  });
  assert.equal(merged.source.status, 'voided');
  assert.equal(hub.getTableState(t1.id).status, 'free');
  assert.equal(merged.target.items.length, 2);
  assert.equal(merged.target.guest_count, 5);
  assert.equal(merged.target.subtotal_satang, menu[0]!.price_satang + menu[1]!.price_satang * 2);
});

test('discounts enforce permission, reason, and recompute totals', () => {
  const { hub, admin, waiter, t1, menu } = setup();
  const item = menu.find((m) => m.price_satang === 12000)!;
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: t1.id, guest_count: 2 });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 1, modifiers: [] });

  // Waiter cannot apply discount
  assert.throws(
    () =>
      hub.applyDiscount(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        kind: 'percent',
        value_bp: 1000,
        reason: 'เพื่อนเจ้าของร้าน',
      }),
    HubError,
  );

  // 10% off 120 baht = 12 baht
  const d1 = hub.applyDiscount(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    kind: 'percent',
    value_bp: 1000,
    reason: 'VIP 10%',
  });
  assert.equal(d1.discount_satang, 1200);
  assert.equal(d1.total_satang, 10800);

  // Remove discount
  const removed = hub.removeDiscount(admin, { idempotency_key: ulid(), discount_id: d1.discounts[0]!.id });
  assert.equal(removed.discount_satang, 0);
  assert.equal(removed.total_satang, 12000);
});

test('item availability ("86") blocks ordering sold-out items and requires cashier+ role', () => {
  const { hub, cashier, waiter, t1, menu } = setup();
  const item = menu[0]!;
  // Employee cannot 86 items (POS_DESIGN.md §5)
  assert.throws(
    () => hub.setItemAvailability(waiter, { idempotency_key: ulid(), menu_item_id: item.id, available: false }),
    /permission denied/,
  );

  hub.setItemAvailability(cashier, { idempotency_key: ulid(), menu_item_id: item.id, available: false });
  assert.equal(hub.snapshot().item_availability[item.id], false);

  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: t1.id, guest_count: 1 });
  assert.throws(
    () =>
      hub.addItem(waiter, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 1, modifiers: [] }),
    HubError,
  );

  hub.setItemAvailability(cashier, { idempotency_key: ulid(), menu_item_id: item.id, available: true });
  const ok = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: item.id,
    qty: 1,
    modifiers: [],
  });
  assert.equal(ok.items.length, 1);
});
