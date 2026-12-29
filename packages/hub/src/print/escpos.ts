// Minimal ESC/POS byte builder for 58/80mm thermal printers, Thai via TIS-620.

const ESC = 0x1b;
const GS = 0x1d;

// U+0E01..U+0E5B map 1:1 onto 0xA1..0xFB in TIS-620.
// Strip ASCII control bytes (0x00..0x1F, 0x7F) so untrusted text can never inject ESC/GS printer commands (e.g. drawer kick).
export function encodeTis620(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || cp === 0x7f) out.push(0x20);
    else if (cp < 0x80) out.push(cp);
    else if (cp >= 0x0e01 && cp <= 0x0e5b) out.push(cp - 0x0e01 + 0xa1);
    else out.push(0x3f);
  }
  return out;
}

// Thai combining marks (upper/lower vowels, tone marks) occupy no column.
const ZERO_WIDTH = /[ัิ-ฺ็-๎]/g;

export function displayWidth(text: string): number {
  return text.replace(ZERO_WIDTH, '').length;
}

export function padEnd(text: string, width: number): string {
  const pad = width - displayWidth(text);
  return pad > 0 ? text + ' '.repeat(pad) : text;
}

export function padStart(text: string, width: number): string {
  const pad = width - displayWidth(text);
  return pad > 0 ? ' '.repeat(pad) + text : text;
}

// Two columns: left text padded, right text right-aligned on the same row.
export function row(left: string, right: string, width: number): string {
  const gap = width - displayWidth(left) - displayWidth(right);
  return gap >= 1 ? left + ' '.repeat(gap) + right : left + '\n' + padStart(right, width);
}

// Greedy word wrap on spaces; a single overlong token is split by display width.
export function wrap(text: string, width: number): string[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (displayWidth(candidate) <= safeWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (displayWidth(line) > safeWidth) {
        let cut = 0;
        let w = 0;
        for (const ch of line) {
          const cw = ZERO_WIDTH.test(ch) ? 0 : 1;
          ZERO_WIDTH.lastIndex = 0;
          if (w + cw > safeWidth) break;
          w += cw;
          cut += ch.length;
        }
        if (cut === 0) {
          // Consume at least one code point to guarantee forward progress
          const first = line.codePointAt(0);
          cut = first !== undefined && first > 0xffff ? 2 : 1;
        }
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

export type Align = 'left' | 'center' | 'right';

export class EscPos {
  private readonly buf: number[] = [];
  private readonly codepage: number;

  constructor(codepage: number) {
    this.codepage = codepage;
  }

  init(): this {
    this.buf.push(ESC, 0x40, ESC, 0x74, this.codepage);
    return this;
  }

  text(s: string): this {
    this.buf.push(...encodeTis620(s), 0x0a);
    return this;
  }

  align(a: Align): this {
    this.buf.push(ESC, 0x61, a === 'left' ? 0 : a === 'center' ? 1 : 2);
    return this;
  }

  bold(on: boolean): this {
    this.buf.push(ESC, 0x45, on ? 1 : 0);
    return this;
  }

  // Character size multipliers 1..8; (2, 2) is the usual "big" header.
  size(w: number, h: number): this {
    const sw = Math.max(1, Math.min(8, Math.floor(w)));
    const sh = Math.max(1, Math.min(8, Math.floor(h)));
    this.buf.push(GS, 0x21, ((sw - 1) << 4) | (sh - 1));
    return this;
  }

  feed(lines = 1): this {
    const n = Math.max(0, Math.min(255, Math.floor(lines)));
    this.buf.push(ESC, 0x64, n);
    return this;
  }

  cut(): this {
    this.buf.push(GS, 0x56, 0x42, 0x00);
    return this;
  }

  // Native ESC/POS QR Code (Model 2) via GS ( k — supported by Epson/Star/Xprinter/Rongta.
  qr(data: string, moduleSize = 5): this {
    const payload = Buffer.from(data, 'utf8');
    if (payload.length === 0 || payload.length > 2000) {
      throw new RangeError(`invalid QR payload length: ${payload.length}`);
    }
    const size = Math.max(2, Math.min(8, Math.floor(moduleSize)));
    const storeLen = payload.length + 3;
    const pL = storeLen & 0xff;
    const pH = (storeLen >> 8) & 0xff;
    // Select QR model 2
    this.buf.push(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
    // Set module size (dots per module)
    this.buf.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, size);
    // Set error correction level M (0x31)
    this.buf.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
    // Store symbol data in symbol storage area (loop avoids call-stack spread overflow)
    this.buf.push(GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30);
    for (let i = 0; i < payload.length; i++) this.buf.push(payload[i]!);
    // Print symbol data
    this.buf.push(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
    return this;
  }

  // ESC/POS raster bit image (GS v 0) — for printers without built-in Thai TIS-620 fonts.
  rasterImage(widthBytes: number, height: number, bitmap: Uint8Array, mode = 0): this {
    if (
      !Number.isInteger(widthBytes) ||
      !Number.isInteger(height) ||
      widthBytes <= 0 ||
      widthBytes > 1024 ||
      height <= 0 ||
      height > 4096 ||
      bitmap.length < widthBytes * height
    ) {
      throw new Error('invalid raster bitmap dimensions');
    }
    const xL = widthBytes & 0xff;
    const xH = (widthBytes >> 8) & 0xff;
    const yL = height & 0xff;
    const yH = (height >> 8) & 0xff;
    this.buf.push(GS, 0x76, 0x30, mode & 0x03, xL, xH, yL, yH);
    for (let i = 0; i < widthBytes * height; i++) this.buf.push(bitmap[i]!);
    return this;
  }

  // Kick drawer on pin 2: ESC p m t1 t2.
  drawer(): this {
    this.buf.push(ESC, 0x70, 0x00, 0x19, 0xfa);
    return this;
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}
