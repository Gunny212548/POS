import { useEffect, useState } from 'react';
import {
  formatBaht,
  hasPermission,
  PAYMENT_METHOD_LABELS,
  ROLE_LABELS,
  type OrderHistoryEntry,
  type PaymentMethod,
} from '@pos/shared';
import {
  errorMessage,
  fetchHistory,
  issueFullTaxInvoice,
  logout,
  refundPayment,
  reprintReceipt,
  type HubState,
} from '../hub.ts';
import { IconCamera, IconLogout, IconMenu, IconPrinter, IconReceipt, IconX } from '../Icons.tsx';
import { Toast } from '../Toast.tsx';

const timeFmt = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function parseBahtToSatang(text: string): number | null {
  const cleaned = text.trim().replace(/,/g, '');
  if (!cleaned) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [b, s = ''] = cleaned.split('.');
  return Number(b) * 100 + Number(s.padEnd(2, '0'));
}

function isPromptPaySale(p: OrderHistoryEntry['order']['payments'][number]): boolean {
  return p.type === 'sale' && (p.method === 'promptpay_static' || p.method === 'promptpay_dynamic');
}

type HistoryFilter = 'all' | 'pp_manual' | 'pp_auto';

export function History({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [selectedDay, setSelectedDay] = useState<string>('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [detail, setDetail] = useState<OrderHistoryEntry | null>(null);
  const [slipZoom, setSlipZoom] = useState<string | null>(null);
  const [refundSheet, setRefundSheet] = useState<{
    entry: OrderHistoryEntry;
    method: PaymentMethod;
    amount: string;
    reason: string;
  } | null>(null);
  const [fullTaxSheet, setFullTaxSheet] = useState<{
    entry: OrderHistoryEntry;
    name: string;
    tax_id: string;
    branch: string;
    address: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (hub.conn === 'ready') fetchHistory(selectedDay || undefined);
  }, [hub.conn, selectedDay]);

  const canRefund = hub.staff !== null && hasPermission(hub.staff, 'refund');
  const canIssueFullTax = hub.staff !== null && hasPermission(hub.staff, 'open_drawer');
  const entries = hub.historyEntries;
  const closedEntries = entries.filter((e) => e.order.status === 'closed');
  const voidedCount = entries.filter((e) => e.order.status === 'voided').length;
  const netSales = closedEntries.reduce((s, e) => s + e.order.total_satang, 0);
  const totalRefunded = closedEntries.reduce((s, e) => s + e.refunded_satang, 0);

  const manualPpCount = entries.filter((e) =>
    e.order.payments.some((p) => isPromptPaySale(p) && p.verified_mode === 'manual_verified'),
  ).length;
  const autoPpCount = entries.filter((e) =>
    e.order.payments.some((p) => isPromptPaySale(p) && p.verified_mode === 'auto'),
  ).length;
  const visibleEntries = entries.filter((e) => {
    if (filter === 'pp_manual') {
      return e.order.payments.some((p) => isPromptPaySale(p) && p.verified_mode === 'manual_verified');
    }
    if (filter === 'pp_auto') {
      return e.order.payments.some((p) => isPromptPaySale(p) && p.verified_mode === 'auto');
    }
    return true;
  });

  const handleReprint = async (orderId: string) => {
    setBusy(true);
    try {
      await reprintReceipt(orderId);
      setDetail(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const openFullTax = (entry: OrderHistoryEntry) => {
    setDetail(null);
    setFullTaxSheet({ entry, name: '', tax_id: '', branch: 'สำนักงานใหญ่', address: '' });
  };

  const confirmFullTax = async () => {
    if (!fullTaxSheet) return;
    setBusy(true);
    try {
      await issueFullTaxInvoice(fullTaxSheet.entry.order.id, {
        name: fullTaxSheet.name,
        tax_id: fullTaxSheet.tax_id,
        branch: fullTaxSheet.branch,
        address: fullTaxSheet.address,
      });
      setFullTaxSheet(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const openRefund = (entry: OrderHistoryEntry) => {
    const remaining = entry.order.total_satang - entry.refunded_satang;
    const str = (remaining / 100).toFixed(remaining % 100 === 0 ? 0 : 2);
    setDetail(null);
    setRefundSheet({ entry, method: 'cash', amount: str, reason: '' });
  };

  const confirmRefund = async () => {
    if (!refundSheet) return;
    const satang = parseBahtToSatang(refundSheet.amount);
    if (satang === null || satang <= 0) {
      setErr('กรุณากรอกยอดคืนเงินให้ถูกต้อง');
      return;
    }
    setBusy(true);
    try {
      await refundPayment(refundSheet.entry.order.id, refundSheet.method, satang, refundSheet.reason);
      setRefundSheet(null);
      setInfo('บันทึกการคืนเงินเรียบร้อยแล้ว');
      fetchHistory(selectedDay || undefined);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        <div className="topbar-title">
          <h1>ประวัติบิล / คืนเงิน</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          <input
            type="date"
            className="date-input"
            value={selectedDay || hub.historyDay}
            onChange={(e) => setSelectedDay(e.target.value)}
            aria-label="เลือกวันทำการ"
          />
          <span className="staff-tag hide-narrow">
            {hub.staff?.name}
            {hub.staff && ` · ${ROLE_LABELS[hub.staff.role]}`}
          </span>
          <button className="icon-btn hide-desktop" onClick={logout} title="ออกจากระบบ" aria-label="ออกจากระบบ">
            <IconLogout size={18} />
          </button>
        </div>
      </header>

      <main className="page-body avail-page">
        <section className="kpi-strip">
          <div className="kpi-card accent">
            <span className="kpi-label">บิลที่ปิดแล้ว</span>
            <strong className="kpi-val num">{closedEntries.length} บิล</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">ยอดขายสุทธิ</span>
            <strong className="kpi-val num">฿{formatBaht(netSales)}</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">ยอดคืนเงิน</span>
            <strong className="kpi-val num">฿{formatBaht(totalRefunded)}</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">บิลยกเลิก</span>
            <strong className="kpi-val num">{voidedCount} บิล</strong>
          </div>
        </section>

        <div className="seg-control" role="tablist" aria-label="กรองประวัติการชำระเงิน">
          <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
            ทั้งหมด ({entries.length})
          </button>
          <button className={filter === 'pp_manual' ? 'active' : ''} onClick={() => setFilter('pp_manual')}>
            พร้อมเพย์ ตรวจสลิปเอง ({manualPpCount})
          </button>
          <button className={filter === 'pp_auto' ? 'active' : ''} onClick={() => setFilter('pp_auto')}>
            พร้อมเพย์ อัตโนมัติ ({autoPpCount})
          </button>
        </div>

        {visibleEntries.length === 0 ? (
          <div className="empty-card">
            <p>
              {entries.length === 0
                ? `ไม่มีประวัติบิลในวันทำการ ${selectedDay || hub.historyDay || 'วันนี้'}`
                : 'ไม่พบบิลที่ตรงกับตัวกรองที่เลือก'}
            </p>
          </div>
        ) : (
          <div className="avail-list">
            {visibleEntries.map((entry) => {
              const o = entry.order;
              const isVoided = o.status === 'voided';
              const hasManualPp = o.payments.some((p) => isPromptPaySale(p) && p.verified_mode === 'manual_verified');
              const hasAutoPp = o.payments.some((p) => isPromptPaySale(p) && p.verified_mode === 'auto');
              const hasSlip = o.payments.some((p) => Boolean(p.slip_image_url));
              return (
                <button key={o.id} className="history-row" onClick={() => setDetail(entry)}>
                  <div className="hr-left">
                    <div className="hr-title">
                      <strong>{entry.receipt_no ?? `#${o.order_no}`}</strong>
                      <span className="muted">{entry.table_label ? `โต๊ะ ${entry.table_label}` : 'กลับบ้าน'}</span>
                      {isVoided && <span className="badge voided">ยกเลิก</span>}
                      {hasAutoPp && <span className="badge served">พร้อมเพย์อัตโนมัติ</span>}
                      {hasManualPp && <span className="badge queued">ตรวจสลิปเอง</span>}
                      {hasSlip && (
                        <span className="badge served slip-tag">
                          <IconCamera size={11} /> มีสลิป
                        </span>
                      )}
                      {entry.refunded_satang > 0 && (
                        <span className="badge cooking">คืนเงิน ฿{formatBaht(entry.refunded_satang)}</span>
                      )}
                    </div>
                    <small className="muted num">
                      ออเดอร์ #{o.order_no}
                      {o.closed_at ? ` · ${timeFmt.format(new Date(o.closed_at))} น.` : ''} ·{' '}
                      {o.items.filter((i) => i.kitchen_status !== 'voided').length} รายการ
                    </small>
                  </div>
                  <div className="hr-right num">
                    <strong className={isVoided ? 'muted' : ''}>฿{formatBaht(o.total_satang)}</strong>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </main>

      {/* Order detail sheet */}
      {detail && (
        <div className="sheet-backdrop" onClick={() => setDetail(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>
                {detail.receipt_no ?? `บิล #${detail.order.order_no}`}{' '}
                <span className="muted">({detail.table_label ? `โต๊ะ ${detail.table_label}` : 'กลับบ้าน'})</span>
              </b>
              <small className="muted">
                สถานะ: {detail.order.status === 'closed' ? 'ปิดบิลแล้ว' : 'ยกเลิกบิล'} · ออเดอร์ #{detail.order.order_no}
              </small>
            </div>

            <div className="kv-list">
              {detail.order.items.map((it) => (
                <div key={it.id} className={it.kitchen_status === 'voided' ? 'muted' : ''}>
                  <span>
                    {it.qty}× {it.name_th}
                    {it.modifiers.length > 0 && ` (${it.modifiers.map((m) => `+${m.name}`).join(', ')})`}
                    {it.kitchen_status === 'voided' ? ' [ยกเลิก]' : ''}
                  </span>
                  <strong className="num">฿{formatBaht(it.line_satang)}</strong>
                </div>
              ))}
            </div>

            <div className="kv-list">
              {detail.order.discount_satang > 0 && (
                <div>
                  <span>ส่วนลด</span>
                  <strong className="num discount-amt">−฿{formatBaht(detail.order.discount_satang)}</strong>
                </div>
              )}
              <div>
                <span>ยอดสุทธิ</span>
                <strong className="num">฿{formatBaht(detail.order.total_satang)}</strong>
              </div>
              {detail.order.payments.map((p) => (
                <div key={p.id}>
                  <span>
                    {p.type === 'refund' ? 'คืนเงิน: ' : 'ชำระ: '}
                    {PAYMENT_METHOD_LABELS[p.method] ?? p.method}
                    {isPromptPaySale(p) && (p.verified_mode === 'auto' ? ' (ยืนยันอัตโนมัติ)' : ' (ตรวจสลิปเอง)')}
                  </span>
                  <strong className={`num ${p.type === 'refund' ? 'discount-amt' : ''}`}>
                    {p.type === 'refund' ? '−' : ''}฿{formatBaht(p.amount_satang)}
                  </strong>
                </div>
              ))}
            </div>

            {detail.order.payments.some((p) => p.slip_image_url) && (
              <div className="slip-history-box">
                <strong>รูปสลิปโอนเงินที่แนบไว้ (แตะเพื่อขยาย)</strong>
                <div className="slip-history-grid">
                  {detail.order.payments
                    .filter((p) => p.slip_image_url)
                    .map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="slip-thumb-btn"
                        onClick={() => setSlipZoom(p.slip_image_url!)}
                      >
                        <img className="slip-thumb" src={p.slip_image_url!} alt="สลิปโอนเงิน" />
                        <span className="num">฿{formatBaht(p.amount_satang)}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            <div className="row wrap-row">
              {detail.receipt_no && (
                <button className="btn-outline" onClick={() => void handleReprint(detail.order.id)} disabled={busy}>
                  <IconPrinter size={17} />
                  <span>พิมพ์สำเนาใบเสร็จ</span>
                </button>
              )}
              {canIssueFullTax && detail.receipt_no && detail.order.status === 'closed' && (
                <button className="btn-outline" onClick={() => openFullTax(detail)} disabled={busy}>
                  <IconReceipt size={17} />
                  <span>ออกใบกำกับภาษีเต็มรูป</span>
                </button>
              )}
              {canRefund &&
                detail.order.status === 'closed' &&
                detail.order.total_satang - detail.refunded_satang > 0 && (
                  <button className="btn-danger" onClick={() => openRefund(detail)} disabled={busy}>
                    คืนเงิน (Refund)
                  </button>
                )}
              <button className="btn-primary" onClick={() => setDetail(null)}>
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}

      {slipZoom && (
        <div className="slip-lightbox" onClick={() => setSlipZoom(null)}>
          <button
            type="button"
            className="icon-btn slip-lightbox-close"
            onClick={() => setSlipZoom(null)}
            aria-label="ปิด"
          >
            <IconX size={20} />
          </button>
          <img src={slipZoom} alt="สลิปโอนเงินขยายใหญ่" onClick={(e) => e.stopPropagation()} />
        </div>
      )}

      {/* Full tax invoice sheet */}
      {fullTaxSheet && (
        <div className="sheet-backdrop" onClick={() => setFullTaxSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ออกใบกำกับภาษีเต็มรูป</b>
              <small className="muted num">
                อ้างอิงใบเสร็จอย่างย่อ {fullTaxSheet.entry.receipt_no} · ยอด ฿
                {formatBaht(fullTaxSheet.entry.order.total_satang)}
              </small>
            </div>
            <label className="field">
              <span>ชื่อผู้ซื้อ / ชื่อบริษัท *</span>
              <input
                placeholder="เช่น บริษัท ตัวอย่าง จำกัด"
                value={fullTaxSheet.name}
                onChange={(e) => setFullTaxSheet({ ...fullTaxSheet, name: e.target.value })}
                autoFocus
              />
            </label>
            <div className="form-2col">
              <label className="field">
                <span>เลขประจำตัวผู้เสียภาษี 13 หลัก *</span>
                <input
                  className="num"
                  inputMode="numeric"
                  maxLength={13}
                  placeholder="01055xxxxxxxx"
                  value={fullTaxSheet.tax_id}
                  onChange={(e) => setFullTaxSheet({ ...fullTaxSheet, tax_id: e.target.value.replace(/\D/g, '') })}
                />
              </label>
              <label className="field">
                <span>สาขา</span>
                <input
                  placeholder="สำนักงานใหญ่"
                  value={fullTaxSheet.branch}
                  onChange={(e) => setFullTaxSheet({ ...fullTaxSheet, branch: e.target.value })}
                />
              </label>
            </div>
            <label className="field">
              <span>ที่อยู่ผู้ซื้อ *</span>
              <input
                placeholder="เลขที่ ถนน แขวง เขต จังหวัด รหัสไปรษณีย์"
                value={fullTaxSheet.address}
                onChange={(e) => setFullTaxSheet({ ...fullTaxSheet, address: e.target.value })}
              />
            </label>
            <div className="row">
              <button className="btn-outline" onClick={() => setFullTaxSheet(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={() => void confirmFullTax()}
                disabled={
                  busy || !fullTaxSheet.name.trim() || fullTaxSheet.tax_id.length !== 13 || !fullTaxSheet.address.trim()
                }
              >
                ออกใบกำกับภาษีเต็มรูป
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Refund sheet */}
      {refundSheet && (
        <div className="sheet-backdrop" onClick={() => setRefundSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>คืนเงินบิล #{refundSheet.entry.order.order_no}</b>
              <small className="muted num">
                คืนได้สูงสุด ฿{formatBaht(refundSheet.entry.order.total_satang - refundSheet.entry.refunded_satang)}
              </small>
            </div>
            <div className="seg-control">
              <button
                className={refundSheet.method === 'cash' ? 'active' : ''}
                onClick={() => setRefundSheet({ ...refundSheet, method: 'cash' })}
              >
                คืนเป็นเงินสด
              </button>
              <button
                className={refundSheet.method === 'promptpay_static' ? 'active' : ''}
                onClick={() => setRefundSheet({ ...refundSheet, method: 'promptpay_static' })}
              >
                โอนคืนพร้อมเพย์
              </button>
            </div>
            <label className="field">
              <span>จำนวนเงินที่คืน (บาท)</span>
              <input
                className="num input-lg"
                inputMode="decimal"
                value={refundSheet.amount}
                onChange={(e) => setRefundSheet({ ...refundSheet, amount: e.target.value })}
              />
            </label>
            <input
              placeholder="เหตุผลการคืนเงิน (จำเป็น)"
              value={refundSheet.reason}
              onChange={(e) => setRefundSheet({ ...refundSheet, reason: e.target.value })}
              autoFocus
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setRefundSheet(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-danger"
                onClick={() => void confirmRefund()}
                disabled={busy || !refundSheet.amount.trim() || !refundSheet.reason.trim()}
              >
                ยืนยันคืนเงิน
              </button>
            </div>
          </div>
        </div>
      )}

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
