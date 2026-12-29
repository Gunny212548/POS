import { formatBaht, type PreBillView } from '@pos/shared';
import { IconPrinter } from './Icons.tsx';
import { QrCode } from './QrCode.tsx';

interface Props {
  prebill: PreBillView;
  storeLogo?: string;
  onReprint: () => void;
  onClose: () => void;
  busy?: boolean;
}

const dtFmt = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'short',
  timeStyle: 'short',
});

export function PreBillModal({ prebill, storeLogo, onReprint, onClose, busy }: Props) {
  return (
    <div className="sheet-backdrop print-slip-backdrop" onClick={onClose}>
      <div className="sheet receipt-sheet print-slip-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle no-print" />
        <div className="receipt-paper print-slip">
          <div className="receipt-center">
            {storeLogo && <img className="receipt-logo" src={storeLogo} alt={prebill.store_name} />}
            <b>{prebill.store_name}</b>
            <div>ใบแจ้งค่าอาหาร / ใบเรียกเก็บเงิน</div>
            <small>(ไม่ใช่ใบเสร็จรับเงิน / ใบกำกับภาษี)</small>
          </div>
          <hr />
          <div className="receipt-row">
            <strong>{prebill.table_label ? `โต๊ะ ${prebill.table_label}` : 'สั่งกลับบ้าน'}</strong>
            <span>{prebill.guest_count ? `${prebill.guest_count} ท่าน` : ''}</span>
          </div>
          <div className="receipt-row">
            <span>ออเดอร์ #{prebill.order_no}</span>
            <span className="num">{dtFmt.format(new Date(prebill.issued_at))}</span>
          </div>
          <hr />
          {prebill.items.map((it, idx) => (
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
            <span>รวมอาหาร</span>
            <span className="num">{formatBaht(prebill.subtotal_satang)}</span>
          </div>
          {prebill.discount_satang > 0 && (
            <div className="receipt-row">
              <span>ส่วนลด</span>
              <span className="num">−{formatBaht(prebill.discount_satang)}</span>
            </div>
          )}
          {prebill.service_charge_satang > 0 && (
            <div className="receipt-row">
              <span>ค่าบริการ {prebill.service_charge_rate_bp / 100}%</span>
              <span className="num">{formatBaht(prebill.service_charge_satang)}</span>
            </div>
          )}
          <div className="receipt-row receipt-total">
            <span>ยอดรวมสุทธิ</span>
            <span className="num">฿{formatBaht(prebill.total_satang)}</span>
          </div>
          {prebill.paid_satang > 0 && (
            <>
              <div className="receipt-row">
                <span>ชำระแล้ว</span>
                <span className="num">−฿{formatBaht(prebill.paid_satang)}</span>
              </div>
              <div className="receipt-row receipt-total">
                <span>ยอดคงเหลือชำระ</span>
                <span className="num">฿{formatBaht(prebill.due_satang)}</span>
              </div>
            </>
          )}
          <div className="receipt-center">
            <small className="num">
              ราคารวมภาษีมูลค่าเพิ่มแล้ว (VAT {prebill.vat_rate_bp / 100}% = ฿{formatBaht(prebill.vat_satang)})
            </small>
          </div>
          {prebill.promptpay_payload && prebill.due_satang > 0 && (
            <>
              <hr />
              <div className="prebill-qr">
                <b>สแกนจ่ายพร้อมเพย์ (PromptPay)</b>
                <QrCode value={prebill.promptpay_payload} size={168} />
                <span className="num">
                  ยอดชำระ ฿{formatBaht(prebill.due_satang)}
                  {prebill.promptpay_id ? ` · ${prebill.promptpay_id}` : ''}
                </span>
              </div>
            </>
          )}
          <hr />
          <div className="receipt-center">
            <small>พนักงาน: {prebill.staff_name}</small>
            <div>กรุณาตรวจสอบรายการก่อนชำระเงิน</div>
          </div>
        </div>
        <div className="row wrap-row no-print">
          <button className="btn-outline" onClick={onReprint} disabled={busy}>
            <IconPrinter size={17} />
            <span>ส่งพิมพ์เครื่องร้าน</span>
          </button>
          <button className="btn-outline" onClick={() => window.print()}>
            <IconPrinter size={17} />
            <span>พิมพ์เบราว์เซอร์</span>
          </button>
          <button className="btn-primary" onClick={onClose}>
            ปิด
          </button>
        </div>
      </div>
    </div>
  );
}
