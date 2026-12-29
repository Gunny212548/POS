import {
  DEFAULT_RECEIPT_TEMPLATE,
  formatBaht,
  PAYMENT_METHOD_LABELS,
  type ReceiptTemplate,
  type ReceiptView,
} from '@pos/shared';
import { IconCheck, IconPrinter } from './Icons.tsx';

interface Props {
  receipt: ReceiptView;
  printed?: boolean;
  storeLogo?: string;
  template?: ReceiptTemplate;
  onPrintOriginal?: () => void;
  onReprint: () => void;
  onClose: () => void;
  busy?: boolean;
}

const dtFmt = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'short',
  timeStyle: 'short',
});

export function ReceiptModal({
  receipt,
  printed = true,
  storeLogo,
  template,
  onPrintOriginal,
  onReprint,
  onClose,
  busy,
}: Props) {
  const tpl: ReceiptTemplate = { ...DEFAULT_RECEIPT_TEMPLATE, ...template };
  const p = receipt.payload;
  const isFull = receipt.kind === 'full';
  const preVatSatang = p.total_satang - p.vat_satang;
  const askPrint = !isFull && !printed && Boolean(onPrintOriginal);
  const totalChangeSatang = p.payments.reduce((sum, pay) => sum + Math.max(0, pay.change_satang), 0);
  const headerLines = tpl.header_text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const footerLines = tpl.footer_text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  return (
    <div className="sheet-backdrop print-slip-backdrop" onClick={onClose}>
      <div className="sheet receipt-sheet print-slip-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle no-print" />
        {askPrint && (
          <div className="receipt-paid-banner no-print">
            <div className="receipt-paid-head">
              <span className="receipt-paid-icon">
                <IconCheck size={18} />
              </span>
              <div>
                <b>ชำระเงินเรียบร้อยแล้ว</b>
                <small>ลูกค้าต้องการรับใบเสร็จหรือไม่?</small>
              </div>
            </div>
            {totalChangeSatang > 0 && (
              <div className="receipt-paid-change">
                <span>เงินทอน</span>
                <strong className="num">฿{formatBaht(totalChangeSatang)}</strong>
              </div>
            )}
          </div>
        )}
        <div className={`receipt-paper print-slip ${isFull ? 'full-tax' : ''}`}>
          <div className="receipt-center">
            {storeLogo && (isFull || tpl.show_logo) && (
              <img className="receipt-logo" src={storeLogo} alt={p.store_name} />
            )}
            <b>{p.store_name}</b>
            {isFull ? (
              <div>ใบกำกับภาษี / ใบเสร็จรับเงิน (เต็มรูป)</div>
            ) : tpl.title.trim() ? (
              <div>{tpl.title.trim()}</div>
            ) : null}
            {receipt.kind === 'copy' && <div className="receipt-copy">*** สำเนา ***</div>}
            {!isFull && headerLines.map((line, i) => <small key={i}>{line}</small>)}
            {(isFull || tpl.show_tax_id) && p.tax_id && <small>เลขประจำตัวผู้เสียภาษี {p.tax_id}</small>}
            {(isFull || tpl.show_pos_id) && p.pos_machine_code && <small>POS ID: {p.pos_machine_code}</small>}
          </div>
          <hr />
          <div className="receipt-row">
            <span>เลขที่ {receipt.receipt_no}</span>
            <span>{p.table_label ? `โต๊ะ ${p.table_label}` : 'กลับบ้าน'}</span>
          </div>
          <div className="receipt-row">
            <span>ออเดอร์ #{p.order_no}</span>
            <span className="num">{dtFmt.format(new Date(receipt.issued_at))}</span>
          </div>
          {isFull && p.supersedes_receipt_no && (
            <div className="receipt-row">
              <span>อ้างอิงใบเสร็จ</span>
              <span className="num">{p.supersedes_receipt_no}</span>
            </div>
          )}

          {isFull && p.customer && (
            <>
              <hr />
              <div className="full-tax-customer">
                <div>
                  <strong>ผู้ซื้อ:</strong> {p.customer.name} ({p.customer.branch || 'สำนักงานใหญ่'})
                </div>
                <div>
                  <strong>เลขประจำตัวผู้เสียภาษี:</strong> <span className="num">{p.customer.tax_id}</span>
                </div>
                <div>
                  <strong>ที่อยู่:</strong> {p.customer.address}
                </div>
              </div>
            </>
          )}

          <hr />
          {p.items.map((it, idx) => (
            <div key={idx}>
              <div className="receipt-row">
                <span>
                  {it.qty}× {it.name_th}
                </span>
                <span className="num">{formatBaht(it.line_satang)}</span>
              </div>
              {it.modifiers.map((m, mi) => (
                <div key={mi} className="receipt-row" style={{ paddingLeft: 14, opacity: 0.8 }}>
                  <small>+ {m.name}</small>
                </div>
              ))}
            </div>
          ))}
          <hr />
          <div className="receipt-row">
            <span>รวม</span>
            <span className="num">{formatBaht(p.subtotal_satang)}</span>
          </div>
          {p.discount_satang > 0 && (
            <div className="receipt-row">
              <span>ส่วนลด</span>
              <span className="num">−{formatBaht(p.discount_satang)}</span>
            </div>
          )}
          {p.service_charge_satang > 0 && (
            <div className="receipt-row">
              <span>ค่าบริการ {p.service_charge_rate_bp / 100}%</span>
              <span className="num">{formatBaht(p.service_charge_satang)}</span>
            </div>
          )}
          {isFull && (
            <>
              <div className="receipt-row">
                <span>มูลค่าสินค้าก่อนภาษีมูลค่าเพิ่ม</span>
                <span className="num">฿{formatBaht(preVatSatang)}</span>
              </div>
              <div className="receipt-row">
                <span>ภาษีมูลค่าเพิ่ม {p.vat_rate_bp / 100}%</span>
                <span className="num">฿{formatBaht(p.vat_satang)}</span>
              </div>
            </>
          )}
          <div className="receipt-row receipt-total">
            <span>ยอดสุทธิ</span>
            <span className="num">฿{formatBaht(p.total_satang)}</span>
          </div>
          {!isFull && tpl.show_vat && (
            <div className="receipt-center">
              <small className="num">
                ราคารวมภาษีมูลค่าเพิ่มแล้ว (VAT {p.vat_rate_bp / 100}% = ฿{formatBaht(p.vat_satang)})
              </small>
            </div>
          )}
          <hr />
          {p.payments.map((pay, idx) => (
            <div key={idx}>
              <div className="receipt-row">
                <span>{PAYMENT_METHOD_LABELS[pay.method] ?? pay.method}</span>
                <span className="num">฿{formatBaht(pay.tendered_satang ?? pay.amount_satang)}</span>
              </div>
              {pay.change_satang > 0 && (
                <div className="receipt-row">
                  <span>เงินทอน</span>
                  <span className="num">฿{formatBaht(pay.change_satang)}</span>
                </div>
              )}
            </div>
          ))}
          {(isFull || tpl.show_cashier || footerLines.length > 0) && (
            <>
              <hr />
              <div className="receipt-center">
                {(isFull || tpl.show_cashier) && <small>ผู้รับเงิน: {p.cashier_name}</small>}
                {isFull ? <div>ขอบคุณที่ใช้บริการ</div> : footerLines.map((line, i) => <div key={i}>{line}</div>)}
              </div>
            </>
          )}
        </div>
        <div className="row wrap-row no-print">
          {askPrint ? (
            <>
              <button className="btn-outline" onClick={onClose} disabled={busy}>
                ไม่รับใบเสร็จ
              </button>
              <button className="btn-checkout" onClick={onPrintOriginal} disabled={busy}>
                <IconPrinter size={17} />
                <span>{busy ? 'กำลังส่งพิมพ์…' : 'รับใบเสร็จ (พิมพ์)'}</span>
              </button>
            </>
          ) : isFull ? (
            <>
              <button className="btn-outline" onClick={() => window.print()}>
                <IconPrinter size={17} />
                <span>พิมพ์ใบกำกับภาษี</span>
              </button>
              <button className="btn-primary" onClick={onClose}>
                เสร็จสิ้น
              </button>
            </>
          ) : (
            <>
              <button className="btn-outline" onClick={onReprint} disabled={busy}>
                <IconPrinter size={17} />
                <span>พิมพ์ซ้ำ (สำเนา)</span>
              </button>
              <button className="btn-primary" onClick={onClose}>
                เสร็จสิ้น
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
