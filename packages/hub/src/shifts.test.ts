import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ulid } from '@pos/shared';
import { openDb } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

function setup() {
  let time = new Date('2026-09-13T09:00:00+07:00').getTime();
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date((time += 1000)));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
  const cashier: Actor = { staff: hub.login('cashier', 'cashier1234')!, terminal_id: 'pos-1' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-2' };
  const menu = hub.snapshot().menu_items;
  return { hub, admin, cashier, waiter, menu };
}

test('shift lifecycle: open, cash + PromptPay sales, paid-out, close with Z-report math', () => {
  const { hub, cashier, waiter, menu } = setup();
  const shift = hub.openShift(cashier, { idempotency_key: ulid(), opening_cash_satang: 100000 });
  assert.equal(shift.opening_cash_satang, 100000);
  assert.equal(shift.expected_cash_satang, 100000);

  // Only one open shift allowed
  assert.throws(() => hub.openShift(cashier, { idempotency_key: ulid(), opening_cash_satang: 50000 }), HubError);

  // Cash order: 60 baht
  const item60 = menu.find((m) => m.price_satang === 6000)!;
  const o1 = hub.openOrder(cashier, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(cashier, { idempotency_key: ulid(), order_id: o1.id, menu_item_id: item60.id, qty: 1, modifiers: [] });
  hub.sendOrder(cashier, { idempotency_key: ulid(), order_id: o1.id });
  hub.recordPayment(cashier, {
    idempotency_key: ulid(),
    order_id: o1.id,
    method: 'cash',
    amount_satang: 6000,
    tendered_satang: 10000,
  });
  hub.closeOrder(cashier, { idempotency_key: ulid(), order_id: o1.id });

  // PromptPay order: 70 baht
  const item70 = menu.find((m) => m.price_satang === 7000)!;
  const o2 = hub.openOrder(cashier, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(cashier, { idempotency_key: ulid(), order_id: o2.id, menu_item_id: item70.id, qty: 1, modifiers: [] });
  hub.sendOrder(cashier, { idempotency_key: ulid(), order_id: o2.id });
  hub.recordPayment(cashier, {
    idempotency_key: ulid(),
    order_id: o2.id,
    method: 'promptpay_static',
    amount_satang: 7000,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  hub.closeOrder(cashier, { idempotency_key: ulid(), order_id: o2.id });

  // Waiter cannot paid-out or open drawer
  assert.throws(
    () => hub.paidOut(waiter, { idempotency_key: ulid(), amount_satang: 2000, reason: 'ซื้อน้ำแข็ง' }),
    HubError,
  );
  assert.throws(() => hub.openDrawer(waiter, { idempotency_key: ulid() }), HubError);

  // Cashier paid-out 20 baht
  const { shift: updated, openDrawer } = hub.paidOut(cashier, {
    idempotency_key: ulid(),
    amount_satang: 2000,
    reason: 'ซื้อน้ำแข็ง',
  });
  assert.equal(openDrawer, true);
  assert.equal(updated.paid_outs_satang, 2000);
  // Expected cash = 1000 + 60 - 20 = 1040 baht = 104000 satang
  assert.equal(updated.expected_cash_satang, 104000);

  // Close shift with 1035 baht counted -> -5 baht short
  const z = hub.closeShift(cashier, { idempotency_key: ulid(), counted_cash_satang: 103500, note: 'ขาด 5 บาท' });
  assert.equal(z.order_count, 2);
  assert.equal(z.net_sales_satang, 13000);
  assert.equal(z.expected_cash_satang, 104000);
  assert.equal(z.counted_cash_satang, 103500);
  assert.equal(z.difference_satang, -500);
  assert.equal(hub.getActiveShift(), null);

  // Waiter cannot open a cash shift
  assert.throws(() => hub.openShift(waiter, { idempotency_key: ulid(), opening_cash_satang: 50000 }), HubError);
});
