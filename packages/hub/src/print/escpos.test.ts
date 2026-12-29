import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EscPos, displayWidth, encodeTis620, padEnd, row, wrap } from './escpos.ts';

test('TIS-620 maps Thai and passes ASCII through', () => {
  assert.deepEqual(encodeTis620('ก'), [0xa1]);
  assert.deepEqual(encodeTis620('๙'), [0xf9]);
  assert.deepEqual(encodeTis620('A1'), [0x41, 0x31]);
  assert.deepEqual(encodeTis620('€'), [0x3f]);
});

test('display width ignores combining marks', () => {
  assert.equal(displayWidth('ต้มยำกุ้ง'), 6);
  assert.equal(displayWidth('ข้าวสวย'), 6);
  assert.equal(displayWidth('Pad Thai'), 8);
});

test('padEnd and row use display width', () => {
  assert.equal(padEnd('ต้มยำกุ้ง', 8), 'ต้มยำกุ้ง  ');
  assert.equal(row('ต้มยำกุ้ง', '120', 12), 'ต้มยำกุ้ง   120');
  assert.equal(row('ชื่อยาวมากๆๆๆ', '9,999', 12), 'ชื่อยาวมากๆๆๆ\n       9,999');
});

test('wrap breaks on spaces and splits long tokens by width', () => {
  assert.deepEqual(wrap('ไม่ใส่ผัก เผ็ดน้อย', 8), ['ไม่ใส่ผัก', 'เผ็ดน้อย']);
  assert.deepEqual(wrap('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(wrap('a\nb', 4), ['a', 'b']);
});

test('builder emits init with codepage, text, cut', () => {
  const b = new EscPos(21).init().align('center').size(2, 2).text('ครัว').size(1, 1).cut().bytes();
  assert.deepEqual([...b.slice(0, 5)], [0x1b, 0x40, 0x1b, 0x74, 21]);
  assert.deepEqual([...b.slice(5, 8)], [0x1b, 0x61, 1]);
  assert.deepEqual([...b.slice(8, 11)], [0x1d, 0x21, 0x11]);
  assert.deepEqual([...b.slice(-4)], [0x1d, 0x56, 0x42, 0x00]);
});

test('rasterImage emits GS v 0 header and bitmap bytes', () => {
  const bmp = new Uint8Array([0xff, 0x00, 0xaa, 0x55]);
  const b = new EscPos(21).rasterImage(2, 2, bmp).bytes();
  assert.deepEqual([...b], [0x1d, 0x76, 0x30, 0, 2, 0, 2, 0, 0xff, 0x00, 0xaa, 0x55]);
});
