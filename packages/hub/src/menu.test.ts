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
  const manager: Actor = { staff: hub.login('manager', 'manager1234')!, terminal_id: 'pos-1' };
  const cashier: Actor = { staff: hub.login('cashier', 'cashier1234')!, terminal_id: 'pos-1' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-2' };
  return { hub, admin, manager, cashier, waiter };
}

test('admin and manager can add, update, and soft-delete menu items', () => {
  const { hub, admin, manager } = setup();
  const initialCount = hub.listMenu().length;

  const afterAdd = hub.addMenuItem(admin, {
    idempotency_key: ulid(),
    name_th: 'ข้าวหมูกรอบ',
    name_en: 'Crispy Pork Rice',
    price_satang: 7500,
    category: 'อาหารจานเดียว',
    station: 'kitchen',
  });
  assert.equal(afterAdd.length, initialCount + 1);
  const created = afterAdd.find((m) => m.name_th === 'ข้าวหมูกรอบ')!;
  assert.equal(created.price_satang, 7500);

  // Order the item before editing/deleting to verify snapshots are untouched
  const order = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(admin, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: created.id,
    qty: 1,
    modifiers: [],
  });

  // Manager updates name & price
  const afterUpdate = hub.updateMenuItem(manager, {
    idempotency_key: ulid(),
    menu_item_id: created.id,
    name_th: 'ข้าวหมูกรอบพิเศษ',
    name_en: 'Special Crispy Pork',
    price_satang: 9500,
    category: 'อาหารจานเดียว',
    station: 'kitchen',
  });
  assert.equal(afterUpdate.find((m) => m.id === created.id)!.price_satang, 9500);

  // Existing order MUST retain the original snapshot name & price (§3 invariant)
  const orderSnap = hub.getOrder(order.id);
  assert.equal(orderSnap.items[0]!.name_th, 'ข้าวหมูกรอบ');
  assert.equal(orderSnap.items[0]!.unit_price_satang, 7500);

  // Soft delete hides from active menu but keeps existing order intact
  const afterRemove = hub.removeMenuItem(admin, { idempotency_key: ulid(), menu_item_id: created.id });
  assert.equal(afterRemove.length, initialCount);
  assert.equal(hub.getOrder(order.id).items[0]!.name_th, 'ข้าวหมูกรอบ');
});

test('menu management enforces manage_menu permission and idempotency', () => {
  const { hub, admin, cashier, waiter } = setup();
  const cmd = {
    idempotency_key: ulid(),
    name_th: 'ชาเขียวเย็น',
    name_en: '',
    price_satang: 4000,
    category: 'เครื่องดื่ม',
    station: 'bar',
  };

  assert.throws(() => hub.addMenuItem(waiter, cmd), HubError);
  assert.throws(() => hub.addMenuItem(cashier, cmd), HubError);

  const first = hub.addMenuItem(admin, cmd);
  const replay = hub.addMenuItem(admin, cmd);
  assert.equal(first.length, replay.length);
  const item = first.find((m) => m.name_th === 'ชาเขียวเย็น')!;
  assert.equal(item.name_en, 'ชาเขียวเย็น');

  assert.throws(() => hub.removeMenuItem(waiter, { idempotency_key: ulid(), menu_item_id: item.id }), HubError);
});

test('menu items can define inline options (e.g. ข้าวเปล่า: จาน / โถ) on create, update, and clean up on remove', () => {
  const { hub, admin } = setup();

  const afterAdd = hub.addMenuItem(admin, {
    idempotency_key: ulid(),
    name_th: 'ข้าวเปล่า',
    name_en: 'Plain Rice',
    price_satang: 1500,
    category: 'กับข้าว',
    station: 'kitchen',
    options: [
      { name: 'จาน', price_delta_satang: 0 },
      { name: 'โถ', price_delta_satang: 6500 },
    ],
  });
  const rice = afterAdd.find((m) => m.name_th === 'ข้าวเปล่า')!;
  const riceOpts = hub.listModifiers().filter((mod) => mod.menu_item_id === rice.id);
  assert.deepEqual(
    riceOpts.map((o) => [o.name, o.price_delta_satang]),
    [
      ['จาน', 0],
      ['โถ', 6500],
    ],
  );

  // Ordering with 'โถ' prices at 15 + 65 = 80 baht
  const order = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  const ordered = hub.addItem(admin, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: rice.id,
    qty: 1,
    modifiers: [{ name: 'โถ', price_delta_satang: 6500 }],
  });
  assert.equal(ordered.total_satang, 8000);

  // Updating options replaces the active item-specific options atomically
  hub.updateMenuItem(admin, {
    idempotency_key: ulid(),
    menu_item_id: rice.id,
    name_th: 'ข้าวเปล่า',
    name_en: 'Plain Rice',
    price_satang: 1500,
    category: 'กับข้าว',
    station: 'kitchen',
    options: [
      { name: 'จาน', price_delta_satang: 0 },
      { name: 'โถเล็ก', price_delta_satang: 4500 },
      { name: 'โถใหญ่', price_delta_satang: 6500 },
    ],
  });
  const updatedOpts = hub.listModifiers().filter((mod) => mod.menu_item_id === rice.id);
  assert.deepEqual(
    updatedOpts.map((o) => [o.name, o.price_delta_satang]),
    [
      ['จาน', 0],
      ['โถเล็ก', 4500],
      ['โถใหญ่', 6500],
    ],
  );

  // Duplicate option names rejected
  assert.throws(
    () =>
      hub.updateMenuItem(admin, {
        idempotency_key: ulid(),
        menu_item_id: rice.id,
        name_th: 'ข้าวเปล่า',
        name_en: 'Plain Rice',
        price_satang: 1500,
        category: 'กับข้าว',
        station: 'kitchen',
        options: [
          { name: 'จาน', price_delta_satang: 0 },
          { name: 'จาน', price_delta_satang: 500 },
        ],
      }),
    /ซ้ำ/,
  );

  // Soft-deleting the menu item also deactivates its item-specific options
  hub.removeMenuItem(admin, { idempotency_key: ulid(), menu_item_id: rice.id });
  assert.equal(hub.listModifiers().filter((mod) => mod.menu_item_id === rice.id).length, 0);
});

test('category CRUD and reordering control menu category & item display order', () => {
  const { hub, admin, waiter } = setup();

  // Waiter cannot manage categories or reorder
  assert.throws(() => hub.addCategory(waiter, { idempotency_key: ulid(), name: 'เซตพิเศษ' }), HubError);

  // Add a brand-new empty category
  const afterAdd = hub.addCategory(admin, { idempotency_key: ulid(), name: 'เซตพิเศษ' });
  const special = afterAdd.find((c) => c.name === 'เซตพิเศษ')!;
  assert.ok(special);

  // Duplicate active category name rejected
  assert.throws(() => hub.addCategory(admin, { idempotency_key: ulid(), name: 'เซตพิเศษ' }), /มีหมวดหมู่นี้อยู่แล้ว/);

  // Reorder categories: move 'เซตพิเศษ' to the very top
  const reorderedIds = [special.id, ...afterAdd.filter((c) => c.id !== special.id).map((c) => c.id)];
  const afterReorder = hub.reorderCategories(admin, { idempotency_key: ulid(), category_ids: reorderedIds });
  assert.equal(afterReorder[0]!.name, 'เซตพิเศษ');
  assert.equal(afterReorder[0]!.sort_order, 1);

  // Add two items into the new category and verify reorderMenuItems changes their order
  hub.addMenuItem(admin, {
    idempotency_key: ulid(),
    name_th: 'เซต A',
    name_en: 'Set A',
    price_satang: 19900,
    category: 'เซตพิเศษ',
    station: 'kitchen',
  });
  hub.addMenuItem(admin, {
    idempotency_key: ulid(),
    name_th: 'เซต B',
    name_en: 'Set B',
    price_satang: 24900,
    category: 'เซตพิเศษ',
    station: 'kitchen',
  });
  const setItems = hub.listMenu().filter((m) => m.category === 'เซตพิเศษ');
  assert.deepEqual(
    setItems.map((m) => m.name_th),
    ['เซต A', 'เซต B'],
  );

  // Move Set B ahead of Set A
  const afterItemReorder = hub.reorderMenuItems(admin, {
    idempotency_key: ulid(),
    category: 'เซตพิเศษ',
    item_ids: [setItems[1]!.id, setItems[0]!.id],
  });
  assert.deepEqual(
    afterItemReorder.filter((m) => m.category === 'เซตพิเศษ').map((m) => m.name_th),
    ['เซต B', 'เซต A'],
  );
  // Because 'เซตพิเศษ' is category #1, its items come first in listMenu()
  assert.equal(afterItemReorder[0]!.name_th, 'เซต B');

  // Cannot delete a non-empty category
  assert.throws(
    () => hub.removeCategory(admin, { idempotency_key: ulid(), category_id: special.id }),
    /ยังมีรายการอาหาร/,
  );

  // Rename category updates both category record and active items in it
  hub.renameCategory(admin, { idempotency_key: ulid(), category_id: special.id, name: 'โปรโมชั่น' });
  assert.ok(hub.listCategories().some((c) => c.id === special.id && c.name === 'โปรโมชั่น'));
  assert.equal(hub.listMenu().filter((m) => m.category === 'โปรโมชั่น').length, 2);
  assert.equal(hub.listMenu().filter((m) => m.category === 'เซตพิเศษ').length, 0);

  // Move both items to another category via reorderMenuItems, then delete the now-empty category
  const drinkCat = hub.listCategories().find((c) => c.name === 'เครื่องดื่ม')!;
  const promoItems = hub.listMenu().filter((m) => m.category === 'โปรโมชั่น');
  hub.reorderMenuItems(admin, {
    idempotency_key: ulid(),
    category: drinkCat.name,
    item_ids: promoItems.map((m) => m.id),
  });
  assert.equal(hub.listMenu().filter((m) => m.category === 'โปรโมชั่น').length, 0);

  const afterRemoveCat = hub.removeCategory(admin, { idempotency_key: ulid(), category_id: special.id });
  assert.ok(!afterRemoveCat.some((c) => c.id === special.id));
});
