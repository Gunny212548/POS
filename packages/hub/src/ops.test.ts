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
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-2' };
  const tables = hub.addTable(admin, { idempotency_key: ulid(), label: 'A1', zone: 'A' });
  return { hub, admin, waiter, table: tables[0]!, menu: hub.listMenu() };
}

test('inventory & recipes auto-deduct on order.closed, not on item.added, and flag low stock', () => {
  const { hub, admin, waiter, table, menu } = setup();
  assert.throws(() => hub.getInventory(waiter), HubError);

  const inv1 = hub.addIngredient(admin, {
    idempotency_key: ulid(),
    name: 'กุ้งสด',
    unit: 'กรัม',
    low_stock_threshold: 500,
    initial_qty: 700,
  });
  const shrimp = inv1.ingredients[0]!;
  assert.equal(shrimp.stock_qty, 700);
  assert.equal(shrimp.low_stock, false);

  const tomYum = menu.find((m) => m.name_th === 'ต้มยำกุ้ง')!;
  hub.setRecipe(admin, {
    idempotency_key: ulid(),
    menu_item_id: tomYum.id,
    items: [{ ingredient_id: shrimp.id, qty_per_unit: 150 }],
  });

  // Add 2 Tom Yum (300g) -> stock NOT deducted yet
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: tomYum.id, qty: 2, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o.id });
  assert.equal(hub.getInventory(admin).ingredients[0]!.stock_qty, 700);

  // Pay & close -> deducts 300g -> remaining 400g <= 500g threshold -> low_stock = true!
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: tomYum.price_satang * 2,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  hub.closeOrder(admin, { idempotency_key: ulid(), order_id: o.id });

  const afterClose = hub.getInventory(admin);
  assert.equal(afterClose.ingredients[0]!.stock_qty, 400);
  assert.equal(afterClose.ingredients[0]!.low_stock, true);

  // Purchase +500g -> 900g (not low), waste -100g -> 800g, count 750g -> delta -50g
  hub.adjustStock(admin, {
    idempotency_key: ulid(),
    ingredient_id: shrimp.id,
    kind: 'purchase',
    qty: 500,
    ref: 'ตลาดเช้า',
  });
  hub.adjustStock(admin, { idempotency_key: ulid(), ingredient_id: shrimp.id, kind: 'waste', qty: 100, ref: 'เสีย' });
  const afterCount = hub.adjustStock(admin, {
    idempotency_key: ulid(),
    ingredient_id: shrimp.id,
    kind: 'count',
    qty: 750,
  });
  assert.equal(afterCount.ingredients[0]!.stock_qty, 750);
  assert.equal(afterCount.ingredients[0]!.low_stock, false);
});

test('salesReport computes VAT ภ.พ.30, spend per head, payment breakdown, and top items', () => {
  const { hub, admin, waiter, table, menu } = setup();
  assert.throws(() => hub.salesReport(waiter), HubError);

  const item1 = menu.find((m) => m.price_satang === 12000)!;
  const item2 = menu.find((m) => m.price_satang === 6000)!;

  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: table.id, guest_count: 3 });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item1.id, qty: 2, modifiers: [] });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item2.id, qty: 1, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o.id });
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: 30000,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  hub.closeOrder(admin, { idempotency_key: ulid(), order_id: o.id });

  const rep = hub.salesReport(admin, '2026-09-13', '2026-09-13');
  assert.equal(rep.order_count, 1);
  assert.equal(rep.guest_count, 3);
  assert.equal(rep.net_sales_satang, 30000);
  assert.equal(rep.spend_per_head_satang, 10000); // 300 / 3 = 100 baht
  assert.equal(rep.sales_by_method['promptpay_static'], 30000);
  assert.equal(rep.top_items[0]!.menu_item_id, item1.id);
  assert.equal(rep.daily.length, 1);
  assert.equal(rep.daily[0]!.vat_satang, rep.vat_total_satang);
  assert.equal(rep.pre_vat_sales_satang + rep.vat_total_satang, rep.net_sales_satang);
  assert.equal(rep.total_items_sold, 3);
  assert.equal(rep.channels.dine_in.order_count, 1);
  assert.equal(rep.channels.takeaway.order_count, 0);
  assert.equal(rep.by_zone[0]!.zone, 'หมวด A');
  assert.equal(rep.by_staff[0]!.staff_id, admin.staff.id);
  assert.equal(rep.hourly.length, 24);
  assert.equal(
    rep.hourly.reduce((s, h) => s + h.sales_satang, 0),
    30000,
  );
  assert.ok(rep.by_category.length >= 1);
  assert.ok(rep.by_station.length >= 1);
  assert.equal(rep.payment_breakdown[0]!.method, 'promptpay_static');
  assert.equal(rep.previous_period.from_day, '2026-09-12');
  assert.equal(rep.previous_period.to_day, '2026-09-12');
});

test('salesReport tracks takeaway, discounts, voids, shifts, and paid-outs', () => {
  const { hub, admin, table, menu } = setup();
  hub.openShift(admin, { idempotency_key: ulid(), opening_cash_satang: 100000 });
  hub.paidOut(admin, { idempotency_key: ulid(), amount_satang: 5000, reason: 'ซื้อน้ำแข็ง' });

  const item1 = menu.find((m) => m.price_satang === 12000)!;
  const item2 = menu.find((m) => m.price_satang === 6000)!;

  // Dine-in order with a voided item + discount
  const dineIn = hub.openOrder(admin, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: dineIn.id, menu_item_id: item1.id, qty: 2, modifiers: [] });
  const afterVoidAdd = hub.addItem(admin, {
    idempotency_key: ulid(),
    order_id: dineIn.id,
    menu_item_id: item2.id,
    qty: 1,
    modifiers: [],
  });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: dineIn.id });
  const voidTarget = afterVoidAdd.items.find((i) => i.menu_item_id === item2.id)!;
  hub.voidItem(admin, { idempotency_key: ulid(), order_item_id: voidTarget.id, reason: 'ลูกค้าเปลี่ยนใจ' });
  hub.applyDiscount(admin, {
    idempotency_key: ulid(),
    order_id: dineIn.id,
    kind: 'amount',
    amount_satang: 2000,
    reason: 'โปรเปิดร้าน',
  });
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: dineIn.id,
    method: 'cash',
    amount_satang: 22000,
    tendered_satang: 30000,
  });
  hub.closeOrder(admin, { idempotency_key: ulid(), order_id: dineIn.id });

  // Takeaway order
  const takeaway = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: takeaway.id, menu_item_id: item2.id, qty: 1, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: takeaway.id });
  hub.recordPayment(admin, {
    idempotency_key: ulid(),
    order_id: takeaway.id,
    method: 'promptpay_static',
    amount_satang: 6000,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  hub.closeOrder(admin, { idempotency_key: ulid(), order_id: takeaway.id });

  // Close shift with exact expected cash (1000 + 220 - 50 = 1170 baht)
  hub.closeShift(admin, { idempotency_key: ulid(), counted_cash_satang: 117000 });

  const rep = hub.salesReport(admin, '2026-09-13', '2026-09-13');
  assert.equal(rep.order_count, 2);
  assert.equal(rep.channels.dine_in.order_count, 1);
  assert.equal(rep.channels.dine_in.sales_satang, 22000);
  assert.equal(rep.channels.takeaway.order_count, 1);
  assert.equal(rep.channels.takeaway.sales_satang, 6000);
  assert.equal(rep.discount_count, 1);
  assert.equal(rep.discount_total_satang, 2000);
  assert.equal(rep.discounts_by_reason[0]!.reason, 'โปรเปิดร้าน');
  assert.equal(rep.voided_items_count, 1);
  assert.equal(rep.voided_items_satang, 6000);
  assert.equal(rep.voids_by_reason[0]!.reason, 'ลูกค้าเปลี่ยนใจ');
  assert.equal(rep.paid_outs_count, 1);
  assert.equal(rep.paid_outs_satang, 5000);
  assert.equal(rep.shifts.closed_shift_count, 1);
  assert.equal(rep.shifts.total_difference_satang, 0);
  assert.equal(rep.by_staff[0]!.discount_count, 1);
  assert.equal(rep.by_staff[0]!.void_count, 1);
});

test('table reservations, waiter payment restriction, full tax invoice, and menu image/sort_order', () => {
  const { hub, admin, waiter, table, menu } = setup();

  // 1. Reserve table -> cancel -> reserve again -> seat directly from reserved
  const res1 = hub.reserveTable(waiter, {
    idempotency_key: ulid(),
    table_id: table.id,
    name: 'คุณสมชาย',
    phone: '0811112222',
    time: '19:00',
    guests: 4,
    note: 'ริมหน้าต่าง',
  });
  assert.equal(res1.status, 'reserved');
  assert.equal(res1.reserved_name, 'คุณสมชาย');
  assert.equal(res1.reserved_guests, 4);

  const cancelled = hub.cancelReservation(waiter, { idempotency_key: ulid(), table_id: table.id });
  assert.equal(cancelled.status, 'free');
  assert.equal(cancelled.reserved_name, undefined);

  hub.reserveTable(waiter, { idempotency_key: ulid(), table_id: table.id, name: 'คุณมานี', guests: 2 });
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  assert.equal(hub.getTableState(table.id).status, 'seated');
  assert.equal(hub.getTableState(table.id).reserved_name, undefined);

  // 2. Waiter can record PromptPay payment and close order at table, but cannot void sent items
  const item = menu.find((m) => m.price_satang === 12000)!;
  const afterAdd = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: item.id,
    qty: 1,
    modifiers: [],
  });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  assert.throws(
    () =>
      hub.voidItem(waiter, {
        idempotency_key: ulid(),
        order_item_id: afterAdd.items[0]!.id,
        reason: 'test',
      }),
    /void/,
  );

  // Waiter records payment and closes order -> abbreviated receipt issued
  hub.recordPayment(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    method: 'promptpay_static',
    amount_satang: 12000,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  const closed = hub.closeOrder(waiter, { idempotency_key: ulid(), order_id: order.id });

  // 3. Full tax invoice supersedes abbreviated receipt with gap-free FT number
  const fullTax = hub.issueFullTaxInvoice(admin, {
    idempotency_key: ulid(),
    order_id: order.id,
    customer: {
      name: 'บริษัท ตัวอย่าง จำกัด',
      tax_id: '0105566778899',
      branch: 'สำนักงานใหญ่',
      address: '123 ถนนสุขุมวิท กรุงเทพฯ 10110',
    },
  });
  assert.equal(fullTax.kind, 'full');
  assert.equal(fullTax.receipt_no, 'FT00000001');
  assert.equal(fullTax.payload.supersedes_receipt_no, closed.receipt.receipt_no);
  assert.equal(fullTax.payload.customer?.tax_id, '0105566778899');

  // 4. Menu image_url & sort_order
  const updatedMenu = hub.addMenuItem(admin, {
    idempotency_key: ulid(),
    name_th: 'เมนูแนะนำพิเศษ',
    name_en: 'Special',
    price_satang: 9900,
    category: 'อาหารจานเดียว',
    station: 'kitchen',
    image_url: 'data:image/jpeg;base64,/9j/4AAQ',
    sort_order: 1,
  });
  const added = updatedMenu.find((m) => m.name_th === 'เมนูแนะนำพิเศษ')!;
  assert.equal(added.image_url, 'data:image/jpeg;base64,/9j/4AAQ');
  assert.equal(added.sort_order, 1);
});
