// Demo config for development. In production this data arrives from the cloud (§4 downstream).
import type { DatabaseSync } from 'node:sqlite';
import { ulid } from '@pos/shared';
import { one, transaction } from './db.ts';
import { hashPassword } from './password.ts';

const V = 1;

// Development credentials. Change them before the store goes live.
const STAFF: [username: string, name: string, password: string, role: string][] = [
  ['owner', 'เจ้าของร้าน', 'owner1234', 'owner'],
  ['manager', 'ผู้จัดการ', 'manager1234', 'manager'],
  ['cashier', 'แคชเชียร์', 'cashier1234', 'cashier'],
  ['employee', 'พนักงาน', 'employee1234', 'employee'],
  ['kitchen', 'ครัว', 'kitchen1234', 'kitchen'],
];

const MENU: [th: string, en: string, baht: number, category: string, station: string][] = [
  ['ผัดไทยกุ้งสด', 'Pad Thai with Shrimp', 60, 'อาหารจานเดียว', 'kitchen'],
  ['ข้าวผัดกุ้ง', 'Shrimp Fried Rice', 70, 'อาหารจานเดียว', 'kitchen'],
  ['ข้าวกะเพราหมูสับไข่ดาว', 'Pork Basil Rice with Fried Egg', 65, 'อาหารจานเดียว', 'kitchen'],
  ['ต้มยำกุ้ง', 'Tom Yum Goong', 120, 'กับข้าว', 'kitchen'],
  ['ส้มตำไทย', 'Som Tam Thai', 50, 'กับข้าว', 'kitchen'],
  ['ไก่ทอดหาดใหญ่', 'Hat Yai Fried Chicken', 80, 'กับข้าว', 'kitchen'],
  ['ข้าวสวย', 'Steamed Rice', 15, 'กับข้าว', 'kitchen'],
  ['น้ำเปล่า', 'Water', 15, 'เครื่องดื่ม', 'bar'],
  ['ชาเย็น', 'Thai Iced Tea', 35, 'เครื่องดื่ม', 'bar'],
  ['กาแฟเย็น', 'Iced Coffee', 45, 'เครื่องดื่ม', 'bar'],
  ['โค้ก', 'Coke', 20, 'เครื่องดื่ม', 'bar'],
  ['ข้าวเหนียวมะม่วง', 'Mango Sticky Rice', 90, 'ของหวาน', 'dessert'],
];

const MODIFIERS: [name: string, baht: number][] = [
  ['ไข่ดาว', 10],
  ['ไข่เจียว', 15],
  ['พิเศษ', 15],
  ['เผ็ดน้อย', 0],
  ['ไม่ใส่ผัก', 0],
  ['หวานน้อย', 0],
];

// No tables are seeded: the shop builds its own floor plan from the POS (POS_DESIGN.md §6.2b).

export function seedIfEmpty(db: DatabaseSync): boolean {
  const staffCount = one<{ c: number }>(db.prepare('SELECT COUNT(*) AS c FROM staff'))!.c;
  if (staffCount > 0) return false;

  transaction(db, () => {
    const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    setSetting.run('config_version', String(V));
    setSetting.run('vat_rate_bp', '700');
    setSetting.run('service_charge_rate_bp', '0');

    const insStaff = db.prepare(
      'INSERT INTO staff (id, username, name, password_hash, role, config_version) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const [username, name, password, role] of STAFF) {
      insStaff.run(ulid(), username, name, hashPassword(password), role, V);
    }

    const insCat = db.prepare('INSERT INTO menu_categories (id, name, sort_order, active) VALUES (?, ?, ?, 1)');
    const seenCats = new Set<string>();
    let catSeq = 1;
    for (const [, , , category] of MENU) {
      if (!seenCats.has(category)) {
        seenCats.add(category);
        insCat.run(ulid(), category, catSeq++);
      }
    }

    const insMenu = db.prepare(
      'INSERT INTO menu_items (id, name_th, name_en, price_satang, category, station, sort_order, config_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const itemSeq = new Map<string, number>();
    for (const [th, en, baht, category, station] of MENU) {
      const seq = (itemSeq.get(category) ?? 0) + 1;
      itemSeq.set(category, seq);
      insMenu.run(ulid(), th, en, baht * 100, category, station, seq, V);
    }

    const insMod = db.prepare(
      'INSERT INTO menu_modifiers (id, menu_item_id, name, price_delta_satang, active) VALUES (?, NULL, ?, ?, 1)',
    );
    for (const [name, baht] of MODIFIERS) {
      insMod.run(ulid(), name, baht * 100);
    }
  });
  return true;
}
