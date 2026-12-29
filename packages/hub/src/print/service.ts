import {
  DEFAULT_RECEIPT_TEMPLATE,
  type PreBillView,
  type ReceiptTemplate,
  type ReceiptView,
  type Ticket,
  type ZReport,
} from '@pos/shared';
import { EscPos } from './escpos.ts';
import { PrinterQueue, sendToPrinter, type PrinterConfig } from './printer.ts';
import { renderLinesRaster } from './raster.ts';
import {
  abbreviatedTaxInvoice,
  kitchenTicket,
  orderSummaryTicket,
  preBillTicket,
  renderLines,
  zReportTicket,
  type TicketLine,
} from './tickets.ts';

function encodeTicket(
  config: PrinterConfig,
  lines: TicketLine[],
  opts: { drawer?: boolean; qr?: string; qrFooter?: string; logoDataUrl?: string } = {},
): Uint8Array {
  if (config.print_mode !== 'text') {
    return renderLinesRaster(lines, {
      widthChars: config.width,
      fontSize: config.font_size,
      logoDataUrl: opts.logoDataUrl,
      qr: opts.qr,
      qrFooter: opts.qrFooter,
      drawer: opts.drawer,
    });
  }
  return renderLines(lines, config.codepage, opts);
}

function buildTestTicket(config: PrinterConfig, station: string, logoDataUrl?: string): Uint8Array {
  const sep = '-'.repeat(config.width);
  const lines: TicketLine[] = [
    { text: 'POS TEST', big: true, center: true },
    { text: `ทดสอบพิมพ์ภาษาไทย (${station})`, center: true, bold: true },
    { text: 'กขคงจฉชซ น้ำแข็ง ฿123.45 0123456789', center: true },
    { text: sep },
  ];
  return encodeTicket(config, lines, { qr: 'POS-PRINTER-OK', logoDataUrl });
}

export class PrintService {
  private readonly byStation = new Map<string, PrinterQueue>();
  private receiptQueue: PrinterQueue | null = null;
  private readonly warned = new Set<string>();
  private logoDataUrl: string;
  private receiptTemplate: ReceiptTemplate;

  constructor(printers: PrinterConfig[], logoDataUrl = '', receiptTemplate?: ReceiptTemplate) {
    this.logoDataUrl = logoDataUrl;
    this.receiptTemplate = { ...DEFAULT_RECEIPT_TEMPLATE, ...receiptTemplate };
    this.reload(printers);
  }

  setLogo(logoDataUrl: string): void {
    this.logoDataUrl = logoDataUrl;
  }

  setReceiptTemplate(receiptTemplate?: ReceiptTemplate): void {
    this.receiptTemplate = { ...DEFAULT_RECEIPT_TEMPLATE, ...receiptTemplate };
  }

  reload(printers: PrinterConfig[]): void {
    for (const q of this.byStation.values()) q.stop();
    this.receiptQueue?.stop();
    this.byStation.clear();
    this.receiptQueue = null;
    this.warned.clear();
    for (const p of printers) {
      const q = new PrinterQueue(p);
      if (p.station) {
        const prev = this.byStation.get(p.station);
        if (prev && prev !== this.receiptQueue) prev.stop();
        this.byStation.set(p.station, q);
      }
      if (p.station === 'receipt' || p.station === null) {
        if (!this.receiptQueue) this.receiptQueue = q;
      }
    }
  }

  get stations(): string[] {
    return [...this.byStation.keys()];
  }

  printTickets(tickets: Ticket[]): void {
    if (tickets.length === 0) return;

    // 1. Send each station's ticket (ครัว / บาร์ / ของหวาน) separately to its dedicated station printer.
    for (const t of tickets) {
      const dedicated = this.byStation.get(t.station);
      if (dedicated && dedicated !== this.receiptQueue) {
        const lines = kitchenTicket(t, dedicated.config.width);
        if (lines.length > 0) dedicated.enqueue(encodeTicket(dedicated.config, lines));
      } else if (!this.receiptQueue && !this.warned.has(t.station)) {
        this.warned.add(t.station);
        console.warn(`no printer configured for station "${t.station}"; kitchen tickets go to KDS only`);
      }
    }

    // 2. Print ONE combined order slip (ใบรายการอาหารรวม ไม่แยกใบ) at the counter/receipt printer to attach when serving.
    if (this.receiptQueue && this.receiptTemplate.print_order_slip !== false) {
      const summaryLines = orderSummaryTicket(tickets, this.receiptQueue.config.width);
      if (summaryLines.length > 0) {
        this.receiptQueue.enqueue(encodeTicket(this.receiptQueue.config, summaryLines));
      }
    }
  }

  printReceipt(receipt: ReceiptView): void {
    if (!this.receiptQueue) return;
    const q = this.receiptQueue;
    const showLogo = receipt.kind === 'full' || this.receiptTemplate.show_logo;
    q.enqueue(
      encodeTicket(q.config, abbreviatedTaxInvoice(receipt, q.config.width, this.receiptTemplate), {
        logoDataUrl: showLogo && this.logoDataUrl ? this.logoDataUrl : undefined,
      }),
    );
  }

  printPreBill(prebill: PreBillView): void {
    if (!this.receiptQueue) return;
    const q = this.receiptQueue;
    q.enqueue(
      encodeTicket(q.config, preBillTicket(prebill, q.config.width), {
        logoDataUrl: this.logoDataUrl || undefined,
        qr: prebill.promptpay_payload && prebill.due_satang > 0 ? prebill.promptpay_payload : undefined,
        qrFooter: prebill.promptpay_id ? `PromptPay: ${prebill.promptpay_id}` : undefined,
      }),
    );
  }

  printZReport(report: ZReport): void {
    if (!this.receiptQueue) return;
    const q = this.receiptQueue;
    q.enqueue(encodeTicket(q.config, zReportTicket(report, q.config.width)));
  }

  openDrawer(): void {
    if (!this.receiptQueue) return;
    const q = this.receiptQueue;
    q.enqueue(new EscPos(q.config.codepage).init().drawer().bytes());
  }

  private resolveQueue(station: string): PrinterQueue | null {
    return station === 'receipt'
      ? (this.receiptQueue ?? this.byStation.get(station) ?? null)
      : (this.byStation.get(station) ?? null);
  }

  printTest(station: string): boolean {
    const q = this.resolveQueue(station);
    if (!q) return false;
    q.enqueue(buildTestTicket(q.config, station, this.logoDataUrl || undefined));
    return true;
  }

  async testPrinterLive(
    station: string,
  ): Promise<{ ok: true; name: string; host: string; port: number } | { ok: false; error: string }> {
    const q = this.resolveQueue(station);
    if (!q) {
      return { ok: false, error: `ไม่พบเครื่องพิมพ์สำหรับสถานี "${station}" (กดบันทึกก่อนทดสอบ)` };
    }
    try {
      const bytes = buildTestTicket(q.config, station, this.logoDataUrl || undefined);
      await sendToPrinter(q.config.host, q.config.port, bytes, 4000);
      return { ok: true, name: q.config.name, host: q.config.host, port: q.config.port };
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        error: `เชื่อมต่อ ${q.config.name} (${q.config.host}:${q.config.port}) ไม่สำเร็จ: ${detail}`,
      };
    }
  }
}
