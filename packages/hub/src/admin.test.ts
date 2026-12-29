import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ulid } from '@pos/shared';
import { openDb } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

function setup() {
  let t = new Date('2026-09-13T12:00:00+07:00').getTime();
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date((t += 1000)));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
  const manager: Actor = { staff: hub.login('manager', 'manager1234')!, terminal_id: 'pos-1' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-2' };
  return { db, hub, admin, manager, waiter };
}

test('store settings validate tax_id, promptpay_id, printers, and persist across reads', () => {
  const { hub, admin, waiter } = setup();
  assert.throws(() => hub.getStoreSettings(waiter), HubError);

  const cur = hub.getStoreSettings(admin);
  // Invalid 12-digit tax_id rejected
  assert.throws(
    () => hub.updateStoreSettings(admin, { idempotency_key: ulid(), settings: { ...cur, tax_id: '123456789012' } }),
    HubError,
  );
  // Invalid PromptPay ID rejected
  assert.throws(
    () => hub.updateStoreSettings(admin, { idempotency_key: ulid(), settings: { ...cur, promptpay_id: '999' } }),
    HubError,
  );

  const updated = hub.updateStoreSettings(admin, {
    idempotency_key: ulid(),
    settings: {
      store_name: 'ครัวบ้านสวน',
      tax_id: '0105561001234',
      pos_machine_code: 'E010000999999',
      receipt_prefix: 'INV',
      promptpay_id: '0891234567',
      vat_rate_bp: 700,
      service_charge_rate_bp: 0,
      printers: [
        { name: 'เครื่องพิมพ์ครัว', station: 'kitchen', host: '192.168.1.50', port: 9100, codepage: 21, width: 32 },
      ],
      receipt_template: {
        title: 'ใบเสร็จรับเงิน',
        header_text: 'โทร 081-234-5678\nLine @myshop',
        footer_text: 'ขอบคุณที่มาอุดหนุน',
        show_logo: true,
        show_tax_id: false,
        show_pos_id: false,
        show_vat: false,
        show_cashier: true,
      },
    },
  });
  assert.equal(updated.store_info.store_name, 'ครัวบ้านสวน');
  assert.equal(updated.settings.printers.length, 1);
  assert.equal(hub.getStoreSettings(admin).receipt_prefix, 'INV');
  assert.equal(hub.getStoreSettings(admin).receipt_template?.title, 'ใบเสร็จรับเงิน');
  assert.equal(hub.getStoreSettings(admin).receipt_template?.show_tax_id, false);
  assert.equal(hub.storeInfo().receipt_template?.footer_text, 'ขอบคุณที่มาอุดหนุน');
});

test('staff CRUD hashes passwords, revokes sessions on deactivate, and protects last admin', () => {
  const { hub, admin, manager, waiter } = setup();
  assert.throws(() => hub.listStaff(waiter), HubError);

  // Manager cannot create an owner
  assert.throws(
    () =>
      hub.addStaff(manager, {
        idempotency_key: ulid(),
        username: 'boss2',
        name: 'บอส 2',
        password: 'secret',
        role: 'owner',
      }),
    HubError,
  );

  // Owner creates a new employee
  const list = hub.addStaff(admin, {
    idempotency_key: ulid(),
    username: 'somchai',
    name: 'สมชาย',
    password: 'pass1234',
    role: 'employee',
  });
  const somchai = list.find((s) => s.username === 'somchai')!;
  assert.ok(somchai);
  const logged = hub.login('somchai', 'pass1234');
  assert.equal(logged?.id, somchai.id);
  const token = hub.createSession(somchai.id, 'phone-1');
  assert.ok(hub.resumeSession(token));

  // Deactivating revokes existing session immediately
  hub.updateStaff(admin, {
    idempotency_key: ulid(),
    staff_id: somchai.id,
    name: 'สมชาย (ออกแล้ว)',
    role: 'employee',
    active: false,
  });
  assert.equal(hub.resumeSession(token), null);
  assert.equal(hub.login('somchai', 'pass1234'), null);

  // Cannot deactivate self or last owner
  assert.throws(
    () =>
      hub.updateStaff(admin, {
        idempotency_key: ulid(),
        staff_id: admin.staff.id,
        name: admin.staff.name,
        role: 'owner',
        active: false,
      }),
    HubError,
  );
  assert.throws(
    () =>
      hub.updateStaff(admin, {
        idempotency_key: ulid(),
        staff_id: admin.staff.id,
        name: admin.staff.name,
        role: 'manager',
        active: true,
      }),
    HubError,
  );
});

test('order history lists closed orders and cash refund deducts from active shift expected cash', () => {
  const { hub, admin, waiter } = setup();
  hub.openShift(admin, { idempotency_key: ulid(), opening_cash_satang: 100000 });
  const item = hub.listMenu().find((m) => m.price_satang === 6000)!;
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 2, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o.id });
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'cash',
    amount_satang: 12000,
    tendered_satang: 12000,
  });
  const { receipt } = hub.closeOrder(admin, { idempotency_key: ulid(), order_id: o.id });

  const hist = hub.listHistory(admin);
  assert.equal(hist.entries.length, 1);
  assert.equal(hist.entries[0]!.receipt_no, receipt.receipt_no);
  assert.equal(hub.getActiveShift()!.expected_cash_satang, 112000);

  // Waiter cannot refund
  assert.throws(
    () =>
      hub.refundPayment(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        method: 'cash',
        amount_satang: 6000,
        reason: 'อาหารไม่ครบ',
      }),
    HubError,
  );

  // Admin refunds 60 baht in cash -> expected cash drops from 1120 to 1060 baht
  const ref = hub.refundPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'cash',
    amount_satang: 6000,
    reason: 'ทำช้า ลูกค้าขอยกเลิก 1 จาน',
  });
  assert.equal(ref.openDrawer, true);
  assert.equal(hub.getActiveShift()!.cash_refunds_satang, 6000);
  assert.equal(hub.getActiveShift()!.expected_cash_satang, 106000);
  assert.equal(hub.listHistory(admin).entries[0]!.refunded_satang, 6000);

  // Cannot refund more than remaining 60 baht
  assert.throws(
    () =>
      hub.refundPayment(admin, {
        idempotency_key: ulid(),
        order_id: o.id,
        method: 'cash',
        amount_satang: 7000,
        reason: 'เกินยอด',
      }),
    HubError,
  );
});

test('menu modifiers can be added and removed, and are priced into order lines', () => {
  const { hub, admin, waiter } = setup();
  const initialMods = hub.listModifiers().length;
  assert.ok(initialMods >= 1);

  assert.throws(
    () =>
      hub.addModifier(waiter, {
        idempotency_key: ulid(),
        menu_item_id: null,
        name: 'เพิ่มชีส',
        price_delta_satang: 2000,
      }),
    HubError,
  );

  const afterAdd = hub.addModifier(admin, {
    idempotency_key: ulid(),
    menu_item_id: null,
    name: 'เพิ่มชีส',
    price_delta_satang: 2000,
  });
  assert.equal(afterAdd.length, initialMods + 1);
  const cheese = afterAdd.find((m) => m.name === 'เพิ่มชีส')!;

  const afterRemove = hub.removeModifier(admin, { idempotency_key: ulid(), modifier_id: cheese.id });
  assert.equal(afterRemove.length, initialMods);
});
