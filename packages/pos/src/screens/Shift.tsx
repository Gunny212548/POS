import { useState } from 'react';
import { formatBaht, hasPermission, PAYMENT_METHOD_LABELS, ROLE_LABELS, type ZReport } from '@pos/shared';
import {
  clearZReport,
  closeShift,
  errorMessage,
  logout,
  openDrawer,
  openShift,
  paidOut,
  type HubState,
} from '../hub.ts';
import { IconLogout, IconMenu, IconWallet } from '../Icons.tsx';
import { Toast } from '../Toast.tsx';

const dtFmt = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'short',
  timeStyle: 'short',
});

function parseBahtToSatang(text: string): number | null {
  const cleaned = text.trim().replace(/,/g, '');
  if (!cleaned) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [b, s = ''] = cleaned.split('.');
  return Number(b) * 100 + Number(s.padEnd(2, '0'));
}

export function Shift({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [openingInput, setOpeningInput] = useState('1000');
  const [paidOutSheet, setPaidOutSheet] = useState<{ amount: string; reason: string } | null>(null);
  const [closeSheet, setCloseSheet] = useState<{ counted: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const shift = hub.activeShift;
  const canDrawer = hub.staff !== null && hasPermission(hub.staff, 'open_drawer');

  const run = async (fn: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    try {
      await fn();
      then?.();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenShift = () => {
    const satang = parseBahtToSatang(openingInput);
    if (satang === null) {
      setErr('กรอกยอดเงินสดเปิดกะให้ถูกต้อง');
      return;
    }
    void run(() => openShift(satang));
  };

  const handlePaidOut = () => {
    if (!paidOutSheet) return;
    const satang = parseBahtToSatang(paidOutSheet.amount);
    if (satang === null || satang <= 0) {
      setErr('กรอกจำนวนเงินนำออกให้ถูกต้อง');
      return;
    }
    void run(
      () => paidOut(satang, paidOutSheet.reason),
      () => setPaidOutSheet(null),
    );
  };

  const handleCloseShift = () => {
    if (!closeSheet) return;
    const satang = parseBahtToSatang(closeSheet.counted);
    if (satang === null) {
      setErr('กรอกยอดเงินสดที่นับได้ให้ถูกต้อง');
      return;
    }
    void run(
      () => closeShift(satang, closeSheet.note.trim() || undefined),
      () => setCloseSheet(null),
    );
  };

  const countedPreview = closeSheet ? parseBahtToSatang(closeSheet.counted) : null;
  const diffPreview = shift && countedPreview !== null ? countedPreview - shift.expected_cash_satang : null;

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        <div className="topbar-title">
          <h1>กะ / ลิ้นชักเงิน</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          <span className="staff-tag hide-narrow">
            {hub.staff?.name}
            {hub.staff && ` · ${ROLE_LABELS[hub.staff.role]}`}
          </span>
          <button className="icon-btn hide-desktop" onClick={logout} title="ออกจากระบบ" aria-label="ออกจากระบบ">
            <IconLogout size={18} />
          </button>
        </div>
      </header>

      <main className="page-body shift-page">
        {!shift ? (
          <section className="surface-card shift-open-card">
            <div className="shift-icon-badge">
              <IconWallet size={26} />
            </div>
            <h2>ยังไม่ได้เปิดกะ</h2>
            <p className="muted">กรุณาเปิดกะและระบุเงินสดทอนเริ่มต้นก่อนรับชำระด้วยเงินสดหรือเปิดลิ้นชัก</p>
            <label className="field">
              <span>เงินสดตั้งต้นในลิ้นชัก (บาท)</span>
              <input
                className="num input-lg"
                inputMode="decimal"
                value={openingInput}
                onChange={(e) => setOpeningInput(e.target.value)}
                placeholder="0"
              />
            </label>
            <div className="chips">
              {['0', '500', '1000', '2000'].map((v) => (
                <button
                  key={v}
                  className={`chip ${openingInput === v ? 'active' : ''}`}
                  onClick={() => setOpeningInput(v)}
                >
                  ฿{Number(v).toLocaleString('en-US')}
                </button>
              ))}
            </div>
            <button className="btn-primary lg" onClick={handleOpenShift} disabled={busy}>
              เปิดกะใหม่
            </button>
          </section>
        ) : (
          <>
            <section className="surface-card shift-hero">
              <div className="shift-head">
                <div>
                  <span className="badge served">กะกำลังเปิดอยู่</span>
                  <h2>เงินสดที่ควรมีในลิ้นชัก</h2>
                  <small className="muted">
                    เปิดโดย {shift.opened_by_name} · {dtFmt.format(new Date(shift.opened_at))}
                  </small>
                </div>
                <strong className="shift-hero-val num">฿{formatBaht(shift.expected_cash_satang)}</strong>
              </div>

              <div className="shift-metrics">
                <div className="sm-box">
                  <span>เงินสดเปิดกะ</span>
                  <strong className="num">฿{formatBaht(shift.opening_cash_satang)}</strong>
                </div>
                <div className="sm-box">
                  <span>ยอดขายเงินสด</span>
                  <strong className="num">฿{formatBaht(shift.cash_sales_satang)}</strong>
                </div>
                <div className="sm-box">
                  <span>ยอดขายพร้อมเพย์</span>
                  <strong className="num">฿{formatBaht(shift.promptpay_sales_satang)}</strong>
                </div>
                {shift.cash_refunds_satang > 0 && (
                  <div className="sm-box">
                    <span>คืนเงินสด</span>
                    <strong className="num discount-amt">−฿{formatBaht(shift.cash_refunds_satang)}</strong>
                  </div>
                )}
                <div className="sm-box">
                  <span>นำเงินออก</span>
                  <strong className="num">−฿{formatBaht(shift.paid_outs_satang)}</strong>
                </div>
              </div>

              <div className="row wrap-row">
                {canDrawer && (
                  <>
                    <button
                      className="btn-outline"
                      onClick={() =>
                        void run(
                          () => openDrawer('manual'),
                          () => setInfo('ส่งคำสั่งเปิดลิ้นชักแล้ว'),
                        )
                      }
                      disabled={busy}
                    >
                      เปิดลิ้นชัก
                    </button>
                    <button
                      className="btn-outline"
                      onClick={() => setPaidOutSheet({ amount: '', reason: '' })}
                      disabled={busy}
                    >
                      นำเงินออก (Paid-out)
                    </button>
                  </>
                )}
                <button
                  className="btn-danger"
                  onClick={() =>
                    setCloseSheet({
                      counted: (shift.expected_cash_satang / 100).toFixed(
                        shift.expected_cash_satang % 100 === 0 ? 0 : 2,
                      ),
                      note: '',
                    })
                  }
                  disabled={busy}
                >
                  ปิดกะ &amp; นับเงิน
                </button>
              </div>
            </section>

            {shift.paid_outs.length > 0 && (
              <section className="surface-card">
                <h3>รายการนำเงินออกระหว่างกะ</h3>
                <div className="kv-list">
                  {shift.paid_outs.map((p) => (
                    <div key={p.id}>
                      <span>
                        {p.reason} <small className="muted">({p.actor_name})</small>
                      </span>
                      <strong className="num discount-amt">−฿{formatBaht(p.amount_satang)}</strong>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>

      {paidOutSheet && (
        <div className="sheet-backdrop" onClick={() => setPaidOutSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>นำเงินออกจากลิ้นชัก (Paid-out)</b>
              <small className="muted">บันทึกเป็นค่าใช้จ่ายย่อยและหักจากยอดเงินสดในลิ้นชัก</small>
            </div>
            <input
              className="num input-lg"
              inputMode="decimal"
              placeholder="จำนวนเงิน (บาท)"
              value={paidOutSheet.amount}
              onChange={(e) => setPaidOutSheet({ ...paidOutSheet, amount: e.target.value })}
              autoFocus
            />
            <input
              placeholder="เหตุผล เช่น ซื้อน้ำแข็ง, แลกเงินทอน"
              value={paidOutSheet.reason}
              onChange={(e) => setPaidOutSheet({ ...paidOutSheet, reason: e.target.value })}
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setPaidOutSheet(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={handlePaidOut}
                disabled={busy || !paidOutSheet.amount.trim() || !paidOutSheet.reason.trim()}
              >
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {closeSheet && shift && (
        <div className="sheet-backdrop" onClick={() => setCloseSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ปิดกะและนับเงินสด</b>
              <small className="muted">ตรวจสอบยอดเงินสดจริงในลิ้นชักก่อนออก Z-Report</small>
            </div>
            <div className="kv-list">
              <div>
                <span>เงินสดที่ควรมี</span>
                <strong className="num">฿{formatBaht(shift.expected_cash_satang)}</strong>
              </div>
              {diffPreview !== null && (
                <div>
                  <span>ผลต่าง (เกิน / ขาด)</span>
                  <strong className={`num ${diffPreview < 0 ? 'error' : ''}`}>
                    {diffPreview > 0 ? '+' : ''}฿{formatBaht(diffPreview)}
                  </strong>
                </div>
              )}
            </div>
            <input
              className="num input-lg"
              inputMode="decimal"
              placeholder="ยอดเงินสดที่นับได้จริง (บาท)"
              value={closeSheet.counted}
              onChange={(e) => setCloseSheet({ ...closeSheet, counted: e.target.value })}
              autoFocus
            />
            <input
              placeholder="หมายเหตุ (ถ้ามี)"
              value={closeSheet.note}
              onChange={(e) => setCloseSheet({ ...closeSheet, note: e.target.value })}
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setCloseSheet(null)}>
                ยกเลิก
              </button>
              <button className="btn-danger" onClick={handleCloseShift} disabled={busy || !closeSheet.counted.trim()}>
                ยืนยันปิดกะ
              </button>
            </div>
          </div>
        </div>
      )}

      {hub.lastZReport && <ZReportModal report={hub.lastZReport} onClose={clearZReport} />}
      <Toast
        message={err ?? info}
        onDone={() => {
          setErr(null);
          setInfo(null);
        }}
      />
    </>
  );
}

function ZReportModal({ report, onClose }: { report: ZReport; onClose: () => void }) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet receipt-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="receipt-paper">
          <div className="receipt-center">
            <b>{report.store_name}</b>
            <div>รายงานปิดกะ (Z-Report)</div>
            <small>
              {dtFmt.format(new Date(report.opened_at))} – {dtFmt.format(new Date(report.closed_at))}
            </small>
          </div>
          <hr />
          <div className="receipt-row">
            <span>จำนวนบิล / ลูกค้า</span>
            <span className="num">
              {report.order_count} บิล / {report.guest_count} ท่าน
            </span>
          </div>
          <div className="receipt-row">
            <span>ยอดขายก่อนลด</span>
            <span className="num">฿{formatBaht(report.gross_sales_satang)}</span>
          </div>
          <div className="receipt-row">
            <span>ส่วนลดรวม</span>
            <span className="num">−฿{formatBaht(report.discount_total_satang)}</span>
          </div>
          <div className="receipt-row receipt-total">
            <span>ยอดขายสุทธิ</span>
            <span className="num">฿{formatBaht(report.net_sales_satang)}</span>
          </div>
          <div className="receipt-row">
            <span>VAT รวม</span>
            <span className="num">฿{formatBaht(report.vat_total_satang)}</span>
          </div>
          <hr />
          {Object.entries(report.sales_by_method).map(([m, amt]) => (
            <div key={m} className="receipt-row">
              <span>{PAYMENT_METHOD_LABELS[m as keyof typeof PAYMENT_METHOD_LABELS] ?? m}</span>
              <span className="num">฿{formatBaht(amt)}</span>
            </div>
          ))}
          <hr />
          <div className="receipt-row">
            <span>เงินสดเปิดกะ</span>
            <span className="num">฿{formatBaht(report.opening_cash_satang)}</span>
          </div>
          <div className="receipt-row">
            <span>ขายเงินสด</span>
            <span className="num">฿{formatBaht(report.cash_sales_satang)}</span>
          </div>
          {report.cash_refunds_satang > 0 && (
            <div className="receipt-row">
              <span>คืนเงินสด</span>
              <span className="num">−฿{formatBaht(report.cash_refunds_satang)}</span>
            </div>
          )}
          {report.paid_outs_satang > 0 && (
            <div className="receipt-row">
              <span>นำเงินออก</span>
              <span className="num">−฿{formatBaht(report.paid_outs_satang)}</span>
            </div>
          )}
          <div className="receipt-row">
            <span>เงินสดที่ควรมี</span>
            <span className="num">฿{formatBaht(report.expected_cash_satang)}</span>
          </div>
          <div className="receipt-row">
            <span>เงินสดที่นับได้</span>
            <span className="num">฿{formatBaht(report.counted_cash_satang)}</span>
          </div>
          <div className="receipt-row receipt-total">
            <span>ผลต่าง</span>
            <span className="num">
              {report.difference_satang > 0 ? '+' : ''}฿{formatBaht(report.difference_satang)}
            </span>
          </div>
          {report.voids.length > 0 && (
            <>
              <hr />
              <small>รายการยกเลิก ({report.voids.length})</small>
              {report.voids.map((v, i) => (
                <div key={i} className="receipt-row">
                  <span>
                    #{v.order_no} {v.item_name} ({v.reason})
                  </span>
                  <span className="num">฿{formatBaht(v.amount_satang)}</span>
                </div>
              ))}
            </>
          )}
          {report.note && (
            <>
              <hr />
              <small>หมายเหตุ: {report.note}</small>
            </>
          )}
        </div>
        <button className="btn-primary" onClick={onClose}>
          ปิดรายงาน
        </button>
      </div>
    </div>
  );
}
