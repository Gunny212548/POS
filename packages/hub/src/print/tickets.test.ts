import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PreBillView, Ticket } from '@pos/shared';
import { kitchenTicket, preBillTicket, renderLines } from './tickets.ts';

const ticket: Ticket = {
  key: 'o1:kitchen:2026-09-13T13:42:00.000Z',
  order_id: 'o1',
  order_no: '0913-007',
  table_label: 'A1',
  station: 'kitchen',
  sent_at: '2026-09-13T06:42:00.000Z',
  items: [
    {
      id: 'i1',
      qty: 2,
      name_th: 'ต้มยำกุ้ง',
      note: 'เผ็ดน้อย',
      modifiers: [{ name: 'extra shot', price_delta_satang: 1500 }],
      kitchen_status: 'queued',
    },
    { id: 'i2', qty: 1, name_th: 'ข้าวสวย', note: null, modifiers: [], kitchen_status: 'queued' },
    { id: 'i3', qty: 1, name_th: 'ยกเลิกแล้ว', note: null, modifiers: [], kitchen_status: 'voided' },
  ],
};

test('kitchen ticket lists station, order, table, Bangkok time and non-voided items', () => {
  const lines = kitchenTicket(ticket, 32);
  assert.deepEqual(
    lines.map((l) => l.text),
    [
      '[ ครัว ]',
      'โต๊ะ A1',
      'ออเดอร์ #0913-007      เวลา 13:42',
      '-'.repeat(32),
      '[ ] 2 x ต้มยำกุ้ง',
      '    + extra shot',
      '    * เผ็ดน้อย',
      '[ ] 1 x ข้าวสวย',
      '-'.repeat(32),
      'รวม 3 รายการ',
    ],
  );
  assert.equal(lines[0]!.big, true);
  assert.equal(lines[4]!.tall, true);
  assert.equal(lines[6]!.bold, true);
});

test('takeaway tickets say กลับบ้าน', () => {
  const lines = kitchenTicket({ ...ticket, table_label: null }, 32);
  assert.match(lines[1]!.text, /กลับบ้าน$/);
});

test('renderLines produces ESC/POS with init, size changes and a cut', () => {
  const bytes = renderLines(kitchenTicket(ticket, 32), 21);
  assert.deepEqual([...bytes.slice(0, 5)], [0x1b, 0x40, 0x1b, 0x74, 21]);
  assert.deepEqual([...bytes.slice(-4)], [0x1d, 0x56, 0x42, 0x00]);
  assert.ok(bytes.includes(0xa1));
});

test('preBillTicket formats non-tax check-bill and renderLines encodes ESC/POS QR', () => {
  const prebill: PreBillView = {
    order_id: 'o1',
    order_no: '0913-007',
    store_name: 'ร้านทดสอบ',
    table_label: 'A1',
    guest_count: 2,
    issued_at: '2026-09-13T06:42:00.000Z',
    staff_name: 'สมชาย',
    items: [
      { name_th: 'ข้าวผัดกุ้ง', qty: 2, line_satang: 17000, modifiers: [{ name: 'ไข่ดาว', price_delta_satang: 1500 }] },
    ],
    subtotal_satang: 17000,
    discount_satang: 0,
    service_charge_rate_bp: 0,
    service_charge_satang: 0,
    vat_rate_bp: 700,
    vat_satang: 1112,
    total_satang: 17000,
    paid_satang: 0,
    due_satang: 17000,
    promptpay_id: '0812345678',
    promptpay_payload: '00020101021229370016A000000677010111011300668123456785802TH53037645406170.006304ABCD',
  };
  const lines = preBillTicket(prebill, 32);
  assert.ok(lines.some((l) => l.text.includes('ใบเรียกเก็บเงิน')));
  assert.ok(lines.some((l) => l.text.includes('ไม่ใช่ใบเสร็จรับเงิน')));
  const bytes = renderLines(lines, 21, { qr: prebill.promptpay_payload! });
  // Contains ESC/POS GS ( k QR model 2 command bytes: 0x1d, 0x28, 0x6b
  let hasGsParenK = false;
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes[i] === 0x1d && bytes[i + 1] === 0x28 && bytes[i + 2] === 0x6b) {
      hasGsParenK = true;
      break;
    }
  }
  assert.equal(hasGsParenK, true);
});
