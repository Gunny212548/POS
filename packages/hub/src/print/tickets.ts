import {
  DEFAULT_RECEIPT_TEMPLATE,
  formatBaht,
  PAYMENT_METHOD_LABELS,
  stationLabel,
  type PreBillView,
  type ReceiptTemplate,
  type ReceiptView,
  type Ticket,
  type ZReport,
} from '@pos/shared';
import { EscPos, row, wrap } from './escpos.ts';

export interface TicketLine {
  text: string;
  big?: boolean;
  tall?: boolean;
  bold?: boolean;
  center?: boolean;
}

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

// Per-station order ticket (ใบสั่งแยกตามสถานี: ครัว / บาร์ / ของหวาน) — printed & cut separately per station.
export function kitchenTicket(ticket: Ticket, width: number): TicketLine[] {
  const activeItems = ticket.items.filter((i) => i.kitchen_status !== 'voided');
  if (activeItems.length === 0) return [];
  const sep = '-'.repeat(width);
  const totalQty = activeItems.reduce((s, it) => s + it.qty, 0);
  const lines: TicketLine[] = [
    { text: `[ ${stationLabel(ticket.station)} ]`, big: true, bold: true, center: true },
    { text: ticket.table_label ? `โต๊ะ ${ticket.table_label}` : 'สั่งกลับบ้าน', big: true, bold: true, center: true },
    {
      text: row(`ออเดอร์ #${ticket.order_no}`, `เวลา ${timeFmt.format(new Date(ticket.sent_at))}`, width),
      bold: true,
    },
    { text: sep },
  ];
  for (const item of activeItems) {
    const [first, ...rest] = wrap(`[ ] ${item.qty} x ${item.name_th}`, width);
    lines.push({ text: first!, tall: true, bold: true });
    for (const l of rest) lines.push({ text: `    ${l}`, tall: true });
    for (const m of item.modifiers) for (const l of wrap(`+ ${m.name}`, width - 4)) lines.push({ text: `    ${l}` });
    if (item.note) {
      const cleanNote = item.note.replace(/[\r\n]+/g, ' ').trim();
      if (cleanNote) for (const l of wrap(`* ${cleanNote}`, width - 4)) lines.push({ text: `    ${l}`, bold: true });
    }
  }
  lines.push({ text: sep }, { text: `รวม ${totalQty} รายการ`, bold: true, center: true });
  return lines;
}

// Combined table order slip (ใบรายการอาหารรวม 1 ใบ) for the counter/receipt printer to check & attach when serving.
export function orderSummaryTicket(tickets: Ticket[], width: number): TicketLine[] {
  const activeTickets = tickets
    .map((t) => ({ ...t, items: t.items.filter((i) => i.kitchen_status !== 'voided') }))
    .filter((t) => t.items.length > 0);
  if (activeTickets.length === 0) return [];

  const first = activeTickets[0]!;
  const sep = '-'.repeat(width);
  const multiStation = activeTickets.length > 1;
  const totalQty = activeTickets.reduce((s, t) => s + t.items.reduce((is, it) => is + it.qty, 0), 0);

  const lines: TicketLine[] = [
    { text: first.table_label ? `โต๊ะ ${first.table_label}` : 'สั่งกลับบ้าน', big: true, bold: true, center: true },
    { text: 'ใบรายการอาหาร (รวม)', bold: true, center: true },
    { text: row(`ออเดอร์ #${first.order_no}`, `เวลา ${timeFmt.format(new Date(first.sent_at))}`, width), bold: true },
    { text: sep },
  ];

  for (const ticket of activeTickets) {
    if (multiStation) {
      lines.push({ text: `[ ${stationLabel(ticket.station)} ]`, bold: true });
    }
    for (const item of ticket.items) {
      const [head, ...rest] = wrap(`[ ] ${item.qty} x ${item.name_th}`, width);
      lines.push({ text: head!, tall: true, bold: true });
      for (const l of rest) lines.push({ text: `    ${l}`, tall: true });
      for (const m of item.modifiers) {
        for (const l of wrap(`+ ${m.name}`, width - 4)) lines.push({ text: `    ${l}` });
      }
      if (item.note) {
        const cleanNote = item.note.replace(/[\r\n]+/g, ' ').trim();
        if (cleanNote) {
          for (const l of wrap(`* ${cleanNote}`, width - 4)) lines.push({ text: `    ${l}`, bold: true });
        }
      }
    }
  }

  lines.push({ text: sep }, { text: `รวม ${totalQty} รายการ`, bold: true, center: true });
  return lines;
}

// Receipt / Abbreviated or Full tax invoice (ใบเสร็จ / ใบกำกับภาษีเต็มรูป) formatted per POS_DESIGN.md §6.1.
export function abbreviatedTaxInvoice(receipt: ReceiptView, width: number, template?: ReceiptTemplate): TicketLine[] {
  const tpl: ReceiptTemplate = { ...DEFAULT_RECEIPT_TEMPLATE, ...template };
  const p = receipt.payload;
  const isFull = receipt.kind === 'full';
  const sep = '-'.repeat(width);
  const lines: TicketLine[] = [{ text: p.store_name, bold: true, center: true }];
  if (isFull) {
    lines.push({ text: 'ใบกำกับภาษี / ใบเสร็จรับเงิน (เต็มรูป)', bold: true, center: true });
  } else if (tpl.title.trim()) {
    lines.push({ text: tpl.title.trim(), bold: true, center: true });
  }
  if (receipt.kind === 'copy') {
    lines.push({ text: '*** สำเนา ***', bold: true, center: true });
  }
  if (!isFull) {
    for (const rawLine of tpl.header_text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      for (const wrapped of wrap(line, width)) {
        lines.push({ text: wrapped, center: true });
      }
    }
  }
  if ((isFull || tpl.show_tax_id) && p.tax_id) {
    lines.push({ text: `เลขประจำตัวผู้เสียภาษี ${p.tax_id}`, center: true });
  }
  if ((isFull || tpl.show_pos_id) && p.pos_machine_code) {
    lines.push({ text: `POS ID: ${p.pos_machine_code}`, center: true });
  }
  lines.push(
    { text: sep },
    { text: row(`เลขที่: ${receipt.receipt_no}`, p.table_label ? `โต๊ะ ${p.table_label}` : 'กลับบ้าน', width) },
    { text: row(`ออเดอร์ #${p.order_no}`, dateTimeFmt.format(new Date(receipt.issued_at)), width) },
  );
  if (isFull && p.supersedes_receipt_no) {
    lines.push({ text: row('อ้างอิงใบเสร็จเดิม', p.supersedes_receipt_no, width) });
  }
  if (isFull && p.customer) {
    lines.push({ text: sep });
    for (const w of wrap(`ผู้ซื้อ: ${p.customer.name} (${p.customer.branch || 'สำนักงานใหญ่'})`, width)) {
      lines.push({ text: w, bold: true });
    }
    lines.push({ text: `เลขประจำตัวผู้เสียภาษี: ${p.customer.tax_id}` });
    for (const w of wrap(`ที่อยู่: ${p.customer.address}`, width)) {
      lines.push({ text: w });
    }
  }
  lines.push({ text: sep });

  for (const item of p.items) {
    lines.push({ text: row(`${item.qty} ${item.name_th}`, formatBaht(item.line_satang), width) });
    for (const m of item.modifiers) {
      lines.push({ text: `  + ${m.name}` });
    }
  }

  lines.push({ text: sep });
  lines.push({ text: row('รวม', formatBaht(p.subtotal_satang), width) });
  if (p.discount_satang > 0) {
    lines.push({ text: row('ส่วนลด', `-${formatBaht(p.discount_satang)}`, width) });
  }
  if (p.service_charge_satang > 0) {
    lines.push({
      text: row(`ค่าบริการ ${p.service_charge_rate_bp / 100}%`, formatBaht(p.service_charge_satang), width),
    });
  }
  if (isFull) {
    const preVatSatang = p.total_satang - p.vat_satang;
    lines.push({ text: row('มูลค่าก่อน VAT', formatBaht(preVatSatang), width) });
    lines.push({ text: row(`ภาษีมูลค่าเพิ่ม ${p.vat_rate_bp / 100}%`, formatBaht(p.vat_satang), width) });
  }
  lines.push({ text: row('ยอดสุทธิ', `฿${formatBaht(p.total_satang)}`, width), bold: true });
  if (!isFull && tpl.show_vat) {
    lines.push({ text: 'ราคารวมภาษีมูลค่าเพิ่มแล้ว', center: true });
    lines.push({ text: row(`VAT ${p.vat_rate_bp / 100}%`, formatBaht(p.vat_satang), width) });
  }
  lines.push({ text: sep });

  for (const pay of p.payments) {
    const label = PAYMENT_METHOD_LABELS[pay.method] ?? pay.method;
    if (pay.method === 'cash' && pay.tendered_satang !== null) {
      lines.push({ text: row(`${label} (รับมา)`, formatBaht(pay.tendered_satang), width) });
      if (pay.change_satang > 0) {
        lines.push({ text: row('เงินทอน', formatBaht(pay.change_satang), width), bold: true });
      }
    } else {
      lines.push({ text: row(label, formatBaht(pay.amount_satang), width) });
    }
  }

  const footerLines = isFull
    ? ['ขอบคุณที่ใช้บริการ']
    : tpl.footer_text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
  if (isFull || tpl.show_cashier || footerLines.length > 0) {
    lines.push({ text: sep });
    if (isFull || tpl.show_cashier) {
      lines.push({ text: `พนักงาน: ${p.cashier_name}` });
    }
    for (const rawLine of footerLines) {
      for (const wrapped of wrap(rawLine, width)) {
        lines.push({ text: wrapped, center: true });
      }
    }
  }
  return lines;
}

export function zReportTicket(report: ZReport, width: number): TicketLine[] {
  const sep = '-'.repeat(width);
  const lines: TicketLine[] = [
    { text: report.store_name, bold: true, center: true },
    { text: 'รายงานปิดกะ (Z-REPORT)', bold: true, center: true },
    { text: sep },
    { text: `เปิดกะ: ${dateTimeFmt.format(new Date(report.opened_at))} (${report.opened_by_name})` },
    { text: `ปิดกะ: ${dateTimeFmt.format(new Date(report.closed_at))} (${report.closed_by_name})` },
    { text: row('จำนวนบิล', String(report.order_count), width) },
    { text: row('จำนวนลูกค้า', String(report.guest_count), width) },
    { text: sep },
    { text: row('ยอดขายก่อนลด', formatBaht(report.gross_sales_satang), width) },
    { text: row('ส่วนลดรวม', `-${formatBaht(report.discount_total_satang)}`, width) },
    { text: row('ยอดขายสุทธิ', formatBaht(report.net_sales_satang), width), bold: true },
    { text: row('VAT รวม', formatBaht(report.vat_total_satang), width) },
    { text: sep },
  ];

  for (const [method, amount] of Object.entries(report.sales_by_method)) {
    const label = PAYMENT_METHOD_LABELS[method as keyof typeof PAYMENT_METHOD_LABELS] ?? method;
    lines.push({ text: row(label, formatBaht(amount), width) });
  }

  lines.push(
    { text: sep },
    { text: row('เงินสดเปิดกะ', formatBaht(report.opening_cash_satang), width) },
    { text: row('ขายเงินสด', formatBaht(report.cash_sales_satang), width) },
    { text: row('คืนเงินสด', `-${formatBaht(report.cash_refunds_satang)}`, width) },
    { text: row('นำเงินออก', `-${formatBaht(report.paid_outs_satang)}`, width) },
    { text: row('เงินสดที่ควรมี', formatBaht(report.expected_cash_satang), width), bold: true },
    { text: row('เงินสดที่นับได้', formatBaht(report.counted_cash_satang), width) },
    { text: row('ผลต่าง', formatBaht(report.difference_satang), width), bold: true },
  );

  if (report.note) {
    lines.push({ text: sep }, { text: `หมายเหตุ: ${report.note}` });
  }
  lines.push({ text: sep });
  return lines;
}

// Pre-bill / Check-bill (ใบแจ้งค่าอาหาร / ใบเรียกเก็บเงิน) — NOT a tax invoice, no receipt_no.
export function preBillTicket(prebill: PreBillView, width: number): TicketLine[] {
  const sep = '-'.repeat(width);
  const lines: TicketLine[] = [
    { text: prebill.store_name, bold: true, center: true },
    { text: 'ใบแจ้งค่าอาหาร / ใบเรียกเก็บเงิน', bold: true, center: true },
    { text: '(ไม่ใช่ใบเสร็จรับเงิน / ใบกำกับภาษี)', center: true },
    { text: sep },
    {
      text: row(
        prebill.table_label ? `โต๊ะ ${prebill.table_label}` : 'สั่งกลับบ้าน',
        prebill.guest_count ? `${prebill.guest_count} ท่าน` : '',
        width,
      ),
      bold: true,
    },
    { text: row(`ออเดอร์ #${prebill.order_no}`, dateTimeFmt.format(new Date(prebill.issued_at)), width) },
    { text: sep },
  ];

  for (const item of prebill.items) {
    lines.push({ text: row(`${item.qty} ${item.name_th}`, formatBaht(item.line_satang), width) });
    for (const m of item.modifiers) {
      lines.push({ text: `  + ${m.name}` });
    }
  }

  lines.push({ text: sep });
  lines.push({ text: row('รวมอาหาร', formatBaht(prebill.subtotal_satang), width) });
  if (prebill.discount_satang > 0) {
    lines.push({ text: row('ส่วนลด', `-${formatBaht(prebill.discount_satang)}`, width) });
  }
  if (prebill.service_charge_satang > 0) {
    lines.push({
      text: row(`ค่าบริการ ${prebill.service_charge_rate_bp / 100}%`, formatBaht(prebill.service_charge_satang), width),
    });
  }
  lines.push({ text: row('ยอดรวมสุทธิ', `฿${formatBaht(prebill.total_satang)}`, width), bold: true });
  if (prebill.paid_satang > 0) {
    lines.push({ text: row('ชำระแล้ว', `-${formatBaht(prebill.paid_satang)}`, width) });
    lines.push({ text: row('ยอดคงเหลือชำระ', `฿${formatBaht(prebill.due_satang)}`, width), bold: true });
  }
  lines.push({ text: `ราคารวม VAT ${prebill.vat_rate_bp / 100}% (฿${formatBaht(prebill.vat_satang)})`, center: true });
  lines.push({ text: sep });
  if (prebill.promptpay_payload && prebill.due_satang > 0) {
    lines.push({ text: 'สแกนจ่ายพร้อมเพย์ (PromptPay)', bold: true, center: true });
    lines.push({ text: `ยอดชำระ ฿${formatBaht(prebill.due_satang)}`, center: true });
  }
  lines.push({ text: `พนักงาน: ${prebill.staff_name}` }, { text: 'กรุณาตรวจสอบรายการก่อนชำระเงิน', center: true });
  return lines;
}

export function renderLines(
  lines: TicketLine[],
  codepage: number,
  opts: { drawer?: boolean; qr?: string; qrFooter?: string } = {},
): Uint8Array {
  const p = new EscPos(codepage).init();
  for (const l of lines) {
    p.align(l.center ? 'center' : 'left')
      .bold(!!l.bold)
      .size(l.big ? 2 : 1, l.big || l.tall ? 2 : 1)
      .text(l.text);
  }
  if (opts.qr) {
    p.size(1, 1).bold(false).align('center').feed(1).qr(opts.qr, 5).feed(1);
    if (opts.qrFooter) p.text(opts.qrFooter);
  }
  p.size(1, 1).bold(false).feed(3).cut();
  if (opts.drawer) p.drawer();
  return p.bytes();
}
