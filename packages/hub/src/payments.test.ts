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
  const cashier: Actor = { staff: hub.login('cashier', 'cashier1234')!, terminal_id: 'pos-1' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-2' };
  const tables = hub.addTable(admin, { idempotency_key: ulid(), label: 'A1', zone: 'A' });
  const snap = hub.snapshot();
  return { db, hub, admin, cashier, waiter, table: tables[0]!, menu: snap.menu_items };
}

test('cash payment requires an open shift and computes change', () => {
  const { hub, cashier, table, menu } = setup();
  const order = hub.openOrder(cashier, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  const padThai = menu.find((m) => m.price_satang === 6000)!;
  hub.addItem(cashier, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: padThai.id,
    qty: 2,
    modifiers: [],
  });
  hub.sendOrder(cashier, { idempotency_key: ulid(), order_id: order.id });

  // No shift open yet -> cash rejected
  assert.throws(
    () =>
      hub.recordPayment(cashier, {
        idempotency_key: ulid(),
        order_id: order.id,
        method: 'cash',
        amount_satang: 12000,
        tendered_satang: 20000,
      }),
    HubError,
  );

  // Open shift -> cash accepted with change
  hub.openShift(cashier, { idempotency_key: ulid(), opening_cash_satang: 100000 });
  const res = hub.recordPayment(cashier, {
    idempotency_key: ulid(),
    order_id: order.id,
    method: 'cash',
    amount_satang: 12000,
    tendered_satang: 20000,
  });
  assert.equal(res.openDrawer, true);
  assert.equal(res.order.paid_satang, 12000);
  assert.equal(res.order.due_satang, 0);
  assert.equal(res.order.payments[0]!.change_satang, 8000);
});

test('closeOrder enforces drafts, conservation invariant, issues gap-free receipt_no, and frees table', () => {
  const { db, hub, cashier, table, menu } = setup();
  const order = hub.openOrder(cashier, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  const item = menu[0]!;
  hub.addItem(cashier, { idempotency_key: ulid(), order_id: order.id, menu_item_id: item.id, qty: 1, modifiers: [] });

  // Cannot close with unsent draft
  assert.throws(() => hub.closeOrder(cashier, { idempotency_key: ulid(), order_id: order.id }), HubError);

  hub.sendOrder(cashier, { idempotency_key: ulid(), order_id: order.id });

  // Cannot close unpaid
  assert.throws(() => hub.closeOrder(cashier, { idempotency_key: ulid(), order_id: order.id }), HubError);

  // Pay via PromptPay (works even without shift open; requires validated slip photo by default)
  const paid = hub.recordPayment(cashier, {
    idempotency_key: ulid(),
    order_id: order.id,
    method: 'promptpay_static',
    amount_satang: item.price_satang,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  assert.equal(paid.openDrawer, false);
  assert.equal(paid.order.payments[0]!.verified_mode, 'manual_verified');

  // Rename menu item BEFORE close to prove item name snapshot on addItem
  db.prepare('UPDATE menu_items SET name_th = ? WHERE id = ?').run('ชื่อใหม่หลังสั่ง', item.id);

  const { order: closed, receipt } = hub.closeOrder(cashier, { idempotency_key: ulid(), order_id: order.id });
  assert.equal(closed.status, 'closed');
  assert.equal(hub.getTableState(table.id).status, 'free');
  assert.equal(receipt.receipt_no, 'ABB00000001');
  assert.equal(receipt.kind, 'abbreviated');
  assert.equal(receipt.payload.items[0]!.name_th, item.name_th);

  // Reprint produces a copy with the exact same receipt_no
  const copy = hub.reprintReceipt(cashier, { idempotency_key: ulid(), order_id: order.id });
  assert.equal(copy.kind, 'copy');
  assert.equal(copy.receipt_no, receipt.receipt_no);
});

test('voidOrder frees table; requires void permission if items were sent', () => {
  const { hub, admin, waiter, table, menu } = setup();
  const o1 = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 1 });
  // Empty order can be voided by waiter
  const v1 = hub.voidOrder(waiter, { idempotency_key: ulid(), order_id: o1.id });
  assert.equal(v1.status, 'voided');
  assert.equal(hub.getTableState(table.id).status, 'free');

  const o2 = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  hub.addItem(waiter, { idempotency_key: ulid(), order_id: o2.id, menu_item_id: menu[0]!.id, qty: 1, modifiers: [] });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o2.id });

  // Waiter cannot void sent order
  assert.throws(() => hub.voidOrder(waiter, { idempotency_key: ulid(), order_id: o2.id, reason: 'ผิดโต๊ะ' }), HubError);
  // Admin can void with reason
  const v2 = hub.voidOrder(admin, { idempotency_key: ulid(), order_id: o2.id, reason: 'ลูกค้ายกเลิก' });
  assert.equal(v2.status, 'voided');
  assert.equal(hub.getTableState(table.id).status, 'free');
});

test('cannot void an item if doing so makes total fall below already-paid amount', () => {
  const { hub, admin, table, menu } = setup();
  const item = menu.find((m) => m.price_satang === 6000)!;
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  const a1 = hub.addItem(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: item.id,
    qty: 2,
    modifiers: [],
  });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o.id });
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: 10000,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });

  // Voiding the 120 baht line would drop total to 0 < paid 100 -> rejected and rolled back!
  assert.throws(
    () => hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: a1.items[0]!.id, reason: 'ผิดรายการ' }),
    HubError,
  );
  assert.equal(hub.getOrder(o.id).items[0]!.kitchen_status, 'queued');
  assert.equal(hub.getOrder(o.id).total_satang, 12000);
});

test('printPreBill generates check-bill with PromptPay QR without consuming receipt_no or closing order', () => {
  const { db, hub, admin, waiter, table, menu } = setup();
  const item = menu.find((m) => m.price_satang === 6000)!;
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: item.id,
    qty: 2,
    modifiers: [],
  });

  const pbKey = ulid();
  const prebill = hub.printPreBill(waiter, { idempotency_key: pbKey, order_id: o.id });
  assert.equal(prebill.order_id, o.id);
  assert.equal(prebill.table_label, 'A1');
  assert.equal(prebill.guest_count, 2);
  assert.equal(prebill.due_satang, 12000);
  assert.ok(prebill.promptpay_payload && prebill.promptpay_payload.startsWith('000201'));

  // Replaying same idempotency_key does not duplicate events
  hub.printPreBill(waiter, { idempotency_key: pbKey, order_id: o.id });
  const evCount = (
    db.prepare("SELECT COUNT(*) AS c FROM events WHERE type = 'order.prebill_printed'").get() as { c: number }
  ).c;
  assert.equal(evCount, 1);

  // Order stays open and no receipt_no was consumed
  assert.equal(hub.getOrder(o.id).status, 'open');
  const rcptCount = (db.prepare('SELECT COUNT(*) AS c FROM receipts').get() as { c: number }).c;
  assert.equal(rcptCount, 0);

  // Subsequent close still starts at receipt 0001
  hub.openShift(admin, { idempotency_key: ulid(), opening_cash_satang: 0 });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o.id });
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'cash',
    amount_satang: 12000,
    tendered_satang: 20000,
  });
  const closed = hub.closeOrder(admin, { idempotency_key: ulid(), order_id: o.id });
  assert.equal(closed.receipt.receipt_no, 'ABB00000001');
});

test('PromptPay payment persists validated transfer slip photo and rejects unsafe data URLs', () => {
  const { hub, admin, waiter } = setup();
  const item = hub.listMenu()[0]!;
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(waiter, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 1, modifiers: [] });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o.id });
  const total = hub.getOrder(o.id).total_satang;

  // Rejects non-image / XSS slip URLs
  assert.throws(
    () =>
      hub.recordPayment(admin, {
        idempotency_key: ulid(),
        order_id: o.id,
        method: 'promptpay_static',
        amount_satang: total,
        slip_image_url: 'data:image/svg+xml;base64,PHN2Zy8+',
      }),
    HubError,
  );

  const slipData = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const res = hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: total,
    slip_image_url: slipData,
  });
  assert.equal(res.order.payments[0]?.slip_image_url, slipData);
  assert.equal(hub.getOrder(o.id).payments[0]?.slip_image_url, slipData);

  // Closing order issues abbreviated receipt; on-demand printReceipt prints original without creating a copy and is idempotent
  const closed = hub.closeOrder(waiter, { idempotency_key: ulid(), order_id: o.id });
  const printKey = ulid();
  const firstPrint = hub.printReceipt(waiter, { idempotency_key: printKey, order_id: o.id });
  assert.equal(firstPrint.shouldPrint, true);
  assert.equal(firstPrint.receipt.id, closed.receipt.id);
  assert.equal(firstPrint.receipt.kind, 'abbreviated');

  const replayPrint = hub.printReceipt(waiter, { idempotency_key: printKey, order_id: o.id });
  assert.equal(replayPrint.shouldPrint, false);
  assert.equal(replayPrint.receipt.id, closed.receipt.id);
});
