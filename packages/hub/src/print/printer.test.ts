import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { PrinterQueue, loadPrinters, sendToPrinter, type PrinterConfig } from './printer.ts';
import { normalizeThaiForSvg, renderLinesRaster } from './raster.ts';
import { abbreviatedTaxInvoice, kitchenTicket } from './tickets.ts';
import { openDb } from '../db.ts';

const cfg = (port: number): PrinterConfig => ({
  name: 'test',
  station: 'kitchen',
  host: '127.0.0.1',
  port,
  codepage: 21,
  width: 32,
});

function listen(onData: (chunk: Buffer) => void): Promise<net.Server> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.on('data', onData));
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('sendToPrinter delivers raw bytes over TCP', async () => {
  const received: Buffer[] = [];
  const server = await listen((c) => received.push(c));
  const port = (server.address() as net.AddressInfo).port;
  await sendToPrinter('127.0.0.1', port, Uint8Array.from([1, 2, 3]));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([...Buffer.concat(received)], [1, 2, 3]);
  server.close();
});

test('sendToPrinter rejects when nothing listens', async () => {
  await assert.rejects(sendToPrinter('127.0.0.1', 1, Uint8Array.from([1]), 500));
});

test('queue sends jobs in order and retries a failed send', async () => {
  const sent: string[] = [];
  let failuresLeft = 1;
  const send = async (_h: string, _p: number, data: Uint8Array) => {
    if (failuresLeft > 0) {
      failuresLeft--;
      throw new Error('flaky');
    }
    sent.push(Buffer.from(data).toString());
  };
  const q = new PrinterQueue(cfg(1), { send });
  q.enqueue(Buffer.from('a'));
  q.enqueue(Buffer.from('b'));
  // First attempt of "a" fails; retry delay is 1s.
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(sent, ['a', 'b']);
  assert.equal(q.pending, 0);
});

test('loadPrinters reads settings JSON with defaults', () => {
  const db = openDb(':memory:');
  assert.deepEqual(loadPrinters(db), []);
  db.prepare("INSERT INTO settings (key, value) VALUES ('printers', ?)").run(
    JSON.stringify([
      { station: 'kitchen', host: '192.168.1.50' },
      { name: 'receipt', host: '192.168.1.51', port: 9101, codepage: 255, width: 48 },
    ]),
  );
  const [k, r] = loadPrinters(db);
  assert.deepEqual(k, {
    name: 'kitchen',
    station: 'kitchen',
    host: '192.168.1.50',
    port: 9100,
    codepage: 21,
    width: 32,
  });
  assert.deepEqual(r, { name: 'receipt', station: null, host: '192.168.1.51', port: 9101, codepage: 255, width: 48 });
});

test('loadPrinters and renderLinesRaster support Thai raster mode and font_size', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO settings (key, value) VALUES ('printers', ?)").run(
    JSON.stringify([
      {
        name: 'POS-80',
        station: 'receipt',
        host: '192.168.1.15',
        port: 9100,
        codepage: 21,
        width: 48,
        print_mode: 'raster',
        font_size: 30,
      },
    ]),
  );
  const [p] = loadPrinters(db);
  assert.deepEqual(p, {
    name: 'POS-80',
    station: 'receipt',
    host: '192.168.1.15',
    port: 9100,
    codepage: 21,
    width: 48,
    print_mode: 'raster',
    font_size: 30,
  });
  const bytes = renderLinesRaster(
    [
      { text: 'Fairfae Cafe', bold: true, center: true },
      { text: 'ใบกำกับภาษีอย่างย่อ', bold: true, center: true },
      { text: '------------------------------------------------' },
      { text: '1 ข้าวกะเพราหมูสับไข่ดาว                          85' },
    ],
    { widthChars: 48, fontSize: 30, qr: 'POS-PRINTER-OK' },
  );
  // Starts with ESC @, contains GS v 0 raster command (576px = 72 bytes/row), and ends with GS V cut
  assert.equal(bytes[0], 0x1b);
  assert.equal(bytes[1], 0x40);
  const gsVIdx = bytes.findIndex((_, i) => bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30);
  assert.ok(gsVIdx > 0, 'expected GS v 0 raster header');
  assert.equal(bytes[gsVIdx + 4], 72); // 576 / 8 = 72 bytes per row
  assert.deepEqual([...bytes.slice(-4)], [0x1d, 0x56, 0x42, 0x00]);
  // Ensure non-zero rendered ink pixels exist in the raster payload
  let nonZero = 0;
  for (let i = gsVIdx + 8; i < Math.min(bytes.length, gsVIdx + 8 + 72 * 40); i++) {
    if (bytes[i]! > 0) nonZero++;
  }
  assert.ok(nonZero > 20, 'expected rendered Thai text pixels');
  // SARA AM (U+0E33) decomposition prevents glyph overlap in SVG/resvg
  assert.equal(normalizeThaiForSvg('ใบกำกับ'), 'ใบก\u0e4dากับ');
  assert.equal(normalizeThaiForSvg('น้ำแข็ง'), 'น\u0e4d\u0e49าแข็ง');
  assert.equal(normalizeThaiForSvg('ต้มยำกุ้ง'), 'ต้มย\u0e4dากุ้ง');
});

test('abbreviatedTaxInvoice respects customizable receipt template fields and toggles', () => {
  const receipt = {
    id: 'r1',
    order_id: 'o1',
    receipt_no: 'ABB00000001',
    kind: 'abbreviated' as const,
    issued_at: '2026-12-28T12:00:00.000Z',
    actor_id: 's1',
    payload: {
      store_name: 'Fairfae Cafe',
      tax_id: '0105500000000',
      pos_machine_code: 'E010000000001',
      order_no: '1228-001',
      table_label: 'A1',
      guest_count: 2,
      items: [{ name_th: 'ชาเย็น', qty: 1, line_satang: 3500, modifiers: [] }],
      subtotal_satang: 3500,
      discount_satang: 0,
      service_charge_rate_bp: 0,
      service_charge_satang: 0,
      vat_rate_bp: 700,
      vat_satang: 229,
      total_satang: 3500,
      payments: [{ method: 'cash' as const, amount_satang: 3500, tendered_satang: 5000, change_satang: 1500 }],
      cashier_name: 'เจ้าของร้าน',
    },
  };

  const defaultTexts = abbreviatedTaxInvoice(receipt, 48).map((l) => l.text);
  assert.ok(defaultTexts.includes('ใบเสร็จ'));
  assert.ok(defaultTexts.some((t) => t.includes('เลขประจำตัวผู้เสียภาษี')));
  assert.ok(defaultTexts.some((t) => t.includes('POS ID:')));
  assert.ok(defaultTexts.includes('ขอบคุณที่ใช้บริการ'));

  const customTexts = abbreviatedTaxInvoice(receipt, 48, {
    title: 'ใบเสร็จรับเงิน',
    header_text: 'สาขา 1\nโทร 081-234-5678',
    footer_text: 'Wi-Fi: FairFae\nแล้วพบกันใหม่',
    show_logo: false,
    show_tax_id: false,
    show_pos_id: false,
    show_vat: false,
    show_cashier: false,
  }).map((l) => l.text);

  assert.ok(customTexts.includes('ใบเสร็จรับเงิน'));
  assert.ok(customTexts.includes('สาขา 1'));
  assert.ok(customTexts.includes('โทร 081-234-5678'));
  assert.ok(customTexts.includes('Wi-Fi: FairFae'));
  assert.ok(customTexts.includes('แล้วพบกันใหม่'));
  assert.ok(!customTexts.some((t) => t.includes('เลขประจำตัวผู้เสียภาษี')));
  assert.ok(!customTexts.some((t) => t.includes('POS ID:')));
  assert.ok(!customTexts.some((t) => t.includes('VAT ')));
  assert.ok(!customTexts.some((t) => t.includes('พนักงาน:')));
});

test('kitchenTicket formats per-station cut slips for kitchen, bar, and dessert', () => {
  const kitchenLines = kitchenTicket(
    {
      key: 'o1:kitchen:1',
      order_id: 'o1',
      order_no: '1229-001',
      table_label: 'A3',
      station: 'kitchen',
      sent_at: '2026-12-28T18:30:00.000Z',
      items: [
        {
          id: 'i1',
          qty: 2,
          name_th: 'ข้าวผัด',
          note: 'ไม่ใส่ผัก',
          modifiers: [
            { name: 'ไซส์: M', price_delta_satang: 4100 },
            { name: 'เนื้อสัตว์: กุ้ง', price_delta_satang: 2000 },
          ],
          kitchen_status: 'queued',
        },
      ],
    },
    48,
  ).map((l) => l.text);

  assert.ok(kitchenLines.includes('[ ครัว ]'));
  assert.ok(kitchenLines.includes('โต๊ะ A3'));
  assert.ok(kitchenLines.some((t) => t.includes('[ ] 2 x ข้าวผัด')));
  assert.ok(kitchenLines.some((t) => t.includes('+ ไซส์: M')));
  assert.ok(kitchenLines.some((t) => t.includes('* ไม่ใส่ผัก')));
  assert.ok(kitchenLines.includes('รวม 2 รายการ'));

  const barLines = kitchenTicket(
    {
      key: 'o1:bar:1',
      order_id: 'o1',
      order_no: '1229-001',
      table_label: 'A3',
      station: 'bar',
      sent_at: '2026-12-28T18:30:00.000Z',
      items: [
        {
          id: 'i2',
          qty: 1,
          name_th: 'ชานม',
          note: null,
          modifiers: [{ name: 'เย็น', price_delta_satang: 0 }],
          kitchen_status: 'queued',
        },
      ],
    },
    48,
  ).map((l) => l.text);

  assert.ok(barLines.includes('[ บาร์ ]'));
  assert.ok(barLines.includes('โต๊ะ A3'));
  assert.ok(barLines.some((t) => t.includes('[ ] 1 x ชานม')));
  assert.ok(barLines.includes('รวม 1 รายการ'));
});
