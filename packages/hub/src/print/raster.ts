// Native Thai ESC/POS raster renderer using @resvg/resvg-js (HarfBuzz shaping) + bundled IBM Plex Sans Thai.
// Produces pure standard ESC/POS GS v 0 monochrome bitmap slices — works on ANY 58/80mm thermal printer
// over TCP/LAN or USB without needing built-in Thai ROM fonts or an external Windows Print Bridge.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { EscPos, displayWidth, wrap } from './escpos.ts';
import type { TicketLine } from './tickets.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = path.resolve(__dirname, '../../assets/fonts');
const FONT_FILES = [
  path.join(FONTS_DIR, 'IBMPlexSansThai-Regular.ttf'),
  path.join(FONTS_DIR, 'IBMPlexSansThai-Bold.ttf'),
];
const FONT_FAMILY = 'IBM Plex Sans Thai';

const TWO_COL_RE = /^(\s*\S.*?)\s{2,}(\S.*)$/;
const DASH_SEP_RE = /^-{8,}$/;
const EQ_SEP_RE = /^={8,}$/;
const SLICE_HEIGHT = 128;

const SAFE_LOGO_DATA_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

export interface RasterRenderOptions {
  widthChars: number;
  fontSize?: number;
  logoDataUrl?: string;
  qr?: string;
  qrFooter?: string;
  drawer?: boolean;
}

// Decompose Thai SARA AM (U+0E33) into NIKHAHIT (U+0E4D) + SARA AA (U+0E32) so SVG text layout
// assigns proper advance width to SARA AA and never overlaps the following glyph in @resvg/resvg-js.
// When a tone mark (U+0E48..U+0E4B) precedes U+0E33 (e.g. น้ำ), reorder to base + ํ + tone + า.
export function normalizeThaiForSvg(text: string): string {
  return text.replace(/([\u0e48-\u0e4b])\u0e33/g, '\u0e4d$1\u0e32').replace(/\u0e33/g, '\u0e4d\u0e32');
}

// Strip illegal XML 1.0 ASCII control characters (0x00..0x08, 0x0B, 0x0C, 0x0E..0x1F, 0x7F)
// so untrusted user notes or names can never crash @resvg/resvg-js XML parsing.
// eslint-disable-next-line no-control-regex
const INVALID_XML_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function escapeXml(text: string): string {
  return normalizeThaiForSvg(text.replace(INVALID_XML_CTRL_RE, ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function estimateTextPx(text: string, fontSize: number, bold: boolean): number {
  // Thai + ASCII average advance in IBM Plex Sans Thai is ~0.56em (regular) / ~0.59em (bold).
  const factor = bold ? 0.59 : 0.56;
  return displayWidth(text) * fontSize * factor;
}

function renderTextBlockToEscPos(
  lines: TicketLine[],
  widthPx: number,
  baseFontPx: number,
  out: EscPos,
  logoDataUrl?: string,
): void {
  const hasLogo = typeof logoDataUrl === 'string' && SAFE_LOGO_DATA_RE.test(logoDataUrl.trim());
  if (lines.length === 0 && !hasLogo) return;

  const scale = widthPx / 576;
  const padX = Math.max(4, Math.round(8 * scale));
  const contentW = widthPx - padX * 2;
  const elements: string[] = [];
  let curY = 8;

  if (hasLogo) {
    const logoSize = Math.round(widthPx * 0.44);
    const logoX = Math.round((widthPx - logoSize) / 2);
    elements.push(
      `<image href="${logoDataUrl!.trim()}" x="${logoX}" y="${curY}" width="${logoSize}" height="${logoSize}" preserveAspectRatio="xMidYMid meet" />`,
    );
    curY += logoSize + 10;
  }

  for (const ln of lines) {
    const trimmed = ln.text.trim();
    if (DASH_SEP_RE.test(trimmed)) {
      const h = Math.ceil(20 * scale);
      const ly = curY + Math.round(h / 2);
      elements.push(
        `<line x1="${padX}" y1="${ly}" x2="${widthPx - padX}" y2="${ly}" stroke="#000" stroke-width="2" stroke-dasharray="8 6" />`,
      );
      curY += h;
      continue;
    }
    if (EQ_SEP_RE.test(trimmed)) {
      const h = Math.ceil(20 * scale);
      const ly = curY + Math.round(h / 2);
      elements.push(
        `<line x1="${padX}" y1="${ly}" x2="${widthPx - padX}" y2="${ly}" stroke="#000" stroke-width="3" />`,
      );
      curY += h;
      continue;
    }

    let sz = Math.round(baseFontPx * scale);
    let bold = !!ln.bold;
    if (ln.big) {
      sz = Math.round(baseFontPx * 1.55 * scale);
      bold = true;
    } else if (ln.tall) {
      sz = Math.round(baseFontPx * 1.3 * scale);
      bold = true;
    } else if (bold) {
      sz = Math.round((baseFontPx + 2) * scale);
    }

    if (!trimmed) {
      curY += Math.max(8, Math.round(sz * 0.7));
      continue;
    }

    const weight = bold ? 700 : 400;
    const twoCol = !ln.center ? TWO_COL_RE.exec(ln.text) : null;
    if (twoCol) {
      const left = twoCol[1]!;
      const right = twoCol[2]!;
      let fitSz = sz;
      while (fitSz > 16 && estimateTextPx(left, fitSz, bold) + estimateTextPx(right, fitSz, bold) + 14 > contentW) {
        fitSz -= 2;
      }
      const rowH = Math.ceil(fitSz * 1.52);
      const baseline = curY + Math.round(fitSz * 1.12);
      elements.push(
        `<text x="${padX}" y="${baseline}" font-size="${fitSz}" font-weight="${weight}" text-anchor="start" fill="#000">${escapeXml(left)}</text>`,
      );
      elements.push(
        `<text x="${widthPx - padX}" y="${baseline}" font-size="${fitSz}" font-weight="${weight}" text-anchor="end" fill="#000">${escapeXml(right)}</text>`,
      );
      curY += rowH;
      continue;
    }

    const maxChars = Math.max(8, Math.floor(contentW / (sz * (bold ? 0.59 : 0.56))));
    const rowH = Math.ceil(sz * 1.52);
    // Preserve right-aligned overflow lines generated by escpos row() (e.g. "long dish\n        120").
    const rawSubLines = ln.text.split('\n');
    for (const sub of rawSubLines) {
      if (!ln.center && rawSubLines.length > 1 && /^\s{4,}\S+$/.test(sub)) {
        const baseline = curY + Math.round(sz * 1.12);
        elements.push(
          `<text x="${widthPx - padX}" y="${baseline}" font-size="${sz}" font-weight="${weight}" text-anchor="end" fill="#000">${escapeXml(sub.trim())}</text>`,
        );
        curY += rowH;
        continue;
      }
      const wrapped = wrap(sub, maxChars);
      const x = ln.center ? Math.round(widthPx / 2) : padX;
      const anchor = ln.center ? 'middle' : 'start';
      for (const part of wrapped) {
        const baseline = curY + Math.round(sz * 1.12);
        elements.push(
          `<text x="${x}" y="${baseline}" font-size="${sz}" font-weight="${weight}" text-anchor="${anchor}" fill="#000">${escapeXml(part)}</text>`,
        );
        curY += rowH;
      }
    }
  }

  const heightPx = curY + 8;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">` +
    `<rect width="100%" height="100%" fill="#ffffff" />` +
    `<g font-family="${FONT_FAMILY}">${elements.join('')}</g>` +
    `</svg>`;

  const resvg = new Resvg(svg, {
    background: '#ffffff',
    fitTo: { mode: 'width', value: widthPx },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: FONT_FAMILY,
    },
  });
  const rendered = resvg.render();
  const w = rendered.width;
  const h = rendered.height;
  const pixels = rendered.pixels; // RGBA
  const widthBytes = Math.ceil(w / 8);

  out.align('center');
  for (let y0 = 0; y0 < h; y0 += SLICE_HEIGHT) {
    const sliceH = Math.min(SLICE_HEIGHT, h - y0);
    const bitmap = new Uint8Array(widthBytes * sliceH);
    for (let dy = 0; dy < sliceH; dy++) {
      const py = y0 + dy;
      const rowPixelOffset = py * w * 4;
      const rowByteOffset = dy * widthBytes;
      for (let bx = 0; bx < widthBytes; bx++) {
        let byteVal = 0;
        const xBase = bx * 8;
        for (let bit = 0; bit < 8; bit++) {
          const x = xBase + bit;
          if (x < w) {
            const idx = rowPixelOffset + x * 4;
            const lum = (pixels[idx]! + pixels[idx + 1]! + pixels[idx + 2]!) / 3;
            if (lum < 145) byteVal |= 1 << (7 - bit);
          }
        }
        bitmap[rowByteOffset + bx] = byteVal;
      }
    }
    out.rasterImage(widthBytes, sliceH, bitmap, 0);
  }
}

export function renderLinesRaster(lines: TicketLine[], opts: RasterRenderOptions): Uint8Array {
  const widthPx = opts.widthChars >= 40 ? 576 : 384;
  const baseFontPx = Math.max(18, Math.min(40, Math.round(opts.fontSize ?? 30)));
  const out = new EscPos(21).init();

  renderTextBlockToEscPos(lines, widthPx, baseFontPx, out, opts.logoDataUrl);

  if (opts.qr) {
    out.align('center').feed(1).qr(opts.qr, 5).feed(1);
    if (opts.qrFooter) {
      renderTextBlockToEscPos([{ text: opts.qrFooter, center: true }], widthPx, Math.max(20, baseFontPx - 4), out);
    }
  }

  out.feed(3).cut();
  if (opts.drawer) out.drawer();
  return out.bytes();
}
