import { useEffect, useState } from 'react';
import { PAYMENT_METHOD_LABELS, ROLE_LABELS } from '@pos/shared';
import { fetchSalesReport, logout, type HubState } from '../hub.ts';
import { IconDownload, IconLogout, IconMenu, IconRefresh } from '../Icons.tsx';
import {
  ChannelsAndPaymentsSection,
  HeroKpiGrid,
  MenuAnalyticsSection,
  SalesChartsSection,
  TaxAndAuditSection,
  ZonesAndStaffSection,
} from './reports/ReportSections.tsx';

type DatePreset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'year' | 'custom';
type ReportTab = 'all' | 'sales' | 'menu' | 'ops' | 'tax';

function bangkokDateOffset(daysOffset: number): string {
  const now = new Date(Date.now() + 7 * 3600_000 - 5 * 3600_000 + daysOffset * 86_400_000);
  return now.toISOString().slice(0, 10);
}

function monthStartBangkok(): string {
  const today = bangkokDateOffset(0);
  return `${today.slice(0, 8)}01`;
}

function yearStartBangkok(): string {
  const today = bangkokDateOffset(0);
  return `${today.slice(0, 5)}01-01`;
}

function csvCell(v: string | number): string {
  // Collapse embedded CR/LF so untrusted text cannot split CSV rows into new formula lines.
  let s = String(v).replace(/[\r\n]+/g, ' ');
  // Neutralize CSV/Excel formula injection (=, +, -, @, |, tab) even with leading spaces.
  if (typeof v === 'string' && /^\s*[=+\-@|\t]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s.trim())) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function Reports({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [fromDay, setFromDay] = useState(() => bangkokDateOffset(0));
  const [toDay, setToDay] = useState(() => bangkokDateOffset(0));
  const [activePreset, setActivePreset] = useState<DatePreset>('today');
  const [activeTab, setActiveTab] = useState<ReportTab>('all');

  useEffect(() => {
    if (hub.conn === 'ready') fetchSalesReport(fromDay, toDay);
  }, [hub.conn, fromDay, toDay]);

  const rep = hub.salesReport;

  const applyPreset = (preset: Exclude<DatePreset, 'custom'>) => {
    const today = bangkokDateOffset(0);
    setActivePreset(preset);
    if (preset === 'today') {
      setFromDay(today);
      setToDay(today);
    } else if (preset === 'yesterday') {
      const y = bangkokDateOffset(-1);
      setFromDay(y);
      setToDay(y);
    } else if (preset === '7d') {
      setFromDay(bangkokDateOffset(-6));
      setToDay(today);
    } else if (preset === '30d') {
      setFromDay(bangkokDateOffset(-29));
      setToDay(today);
    } else if (preset === 'month') {
      setFromDay(monthStartBangkok());
      setToDay(today);
    } else {
      setFromDay(yearStartBangkok());
      setToDay(today);
    }
  };

  const exportCsv = () => {
    if (!rep) return;
    const rows: (string | number)[][] = [
      ['สรุปยอดขายและสถิติทั้งหมด', `${rep.from_day} ถึง ${rep.to_day}`],
      [],
      ['ตัวชี้วัด', 'ค่า'],
      ['ยอดขายก่อนส่วนลด (บาท)', (rep.gross_sales_satang / 100).toFixed(2)],
      ['ส่วนลดรวม (บาท)', (rep.discount_total_satang / 100).toFixed(2)],
      ['ยอดขายสุทธิ (บาท)', (rep.net_sales_satang / 100).toFixed(2)],
      ['ฐานภาษีก่อน VAT (บาท)', (rep.pre_vat_sales_satang / 100).toFixed(2)],
      ['ภาษี VAT 7% (บาท)', (rep.vat_total_satang / 100).toFixed(2)],
      ['คืนเงินรวม (บาท)', (rep.refund_total_satang / 100).toFixed(2)],
      ['ยอดรับสุทธิหลังคืนเงิน (บาท)', (rep.net_after_refund_satang / 100).toFixed(2)],
      ['จำนวนบิลปิด', rep.order_count],
      ['จำนวนลูกค้า (ท่าน)', rep.guest_count],
      ['เฉลี่ยต่อบิล (บาท)', (rep.avg_order_satang / 100).toFixed(2)],
      ['เฉลี่ยต่อหัว (บาท)', (rep.spend_per_head_satang / 100).toFixed(2)],
      ['จำนวนรายการที่ขาย (จาน/แก้ว)', rep.total_items_sold],
      ['บิลยกเลิก', rep.voided_order_count],
      ['รายการยกเลิกหลังส่งครัว', rep.voided_items_count],
      ['เบิกจ่ายลิ้นชัก (บาท)', (rep.paid_outs_satang / 100).toFixed(2)],
      [],
      ['สรุปการชำระเงิน', 'จำนวนรายการ', 'รับชำระ (บาท)', 'คืนเงิน (บาท)', 'สุทธิ (บาท)'],
      ...rep.payment_breakdown.map((p) => [
        PAYMENT_METHOD_LABELS[p.method as keyof typeof PAYMENT_METHOD_LABELS] ?? p.method,
        p.tx_count,
        (p.sale_satang / 100).toFixed(2),
        (p.refund_satang / 100).toFixed(2),
        (p.net_satang / 100).toFixed(2),
      ]),
      [],
      ['สรุปรายวันสำหรับ ภ.พ.30'],
      [
        'วันทำการ',
        'จำนวนบิล',
        'จำนวนลูกค้า',
        'ก่อนลด (บาท)',
        'ส่วนลด (บาท)',
        'ยอดขายสุทธิ (บาท)',
        'ฐานก่อน VAT (บาท)',
        'ภาษี VAT 7% (บาท)',
        'คืนเงิน (บาท)',
      ],
      ...rep.daily.map((d) => [
        d.business_day,
        d.order_count,
        d.guest_count,
        (d.gross_sales_satang / 100).toFixed(2),
        (d.discount_satang / 100).toFixed(2),
        (d.net_sales_satang / 100).toFixed(2),
        ((d.net_sales_satang - d.vat_satang) / 100).toFixed(2),
        (d.vat_satang / 100).toFixed(2),
        (d.refund_satang / 100).toFixed(2),
      ]),
      [],
      ['อันดับเมนูขายดี', 'หมวดหมู่', 'จำนวน', 'ยอดขาย (บาท)'],
      ...rep.top_items.map((it) => [it.name_th, it.category, it.qty, (it.sales_satang / 100).toFixed(2)]),
    ];
    // UTF-8 BOM so Thai renders cleanly in Excel
    const csv = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pos-summary-${rep.from_day}-to-${rep.to_day}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        <div className="topbar-title">
          <h1>สรุปยอดและสถิติทั้งหมด</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          <button
            className="btn-outline sm"
            onClick={() => fetchSalesReport(fromDay, toDay)}
            disabled={hub.conn !== 'ready'}
            title="รีเฟรชข้อมูลสถิติ"
          >
            <IconRefresh size={15} />
            <span className="hide-xs">รีเฟรช</span>
          </button>
          <button className="btn-outline sm" onClick={exportCsv} disabled={!rep}>
            <IconDownload size={16} />
            <span className="hide-xs">Export CSV</span>
          </button>
          <span className="staff-tag hide-narrow">
            {hub.staff?.name}
            {hub.staff && ` · ${ROLE_LABELS[hub.staff.role]}`}
          </span>
          <button className="icon-btn hide-desktop" onClick={logout} title="ออกจากระบบ" aria-label="ออกจากระบบ">
            <IconLogout size={18} />
          </button>
        </div>
      </header>

      {/* Sticky filter & section tabs bar */}
      <div className="reports-toolbar">
        <div className="report-controls">
          <div className="chips report-presets" role="group" aria-label="เลือกช่วงเวลา">
            {(
              [
                ['today', 'วันนี้'],
                ['yesterday', 'เมื่อวาน'],
                ['7d', '7 วัน'],
                ['30d', '30 วัน'],
                ['month', 'เดือนนี้'],
                ['year', 'ปีนี้'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`chip ${activePreset === key ? 'active' : ''}`}
                onClick={() => applyPreset(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="date-range">
            <input
              type="date"
              className="date-input"
              aria-label="ตั้งแต่วันที่"
              value={fromDay}
              onChange={(e) => {
                setFromDay(e.target.value);
                setActivePreset('custom');
              }}
            />
            <span className="muted">ถึง</span>
            <input
              type="date"
              className="date-input"
              aria-label="ถึงวันที่"
              value={toDay}
              onChange={(e) => {
                setToDay(e.target.value);
                setActivePreset('custom');
              }}
            />
          </div>
        </div>

        <nav className="report-tabs" aria-label="หมวดหมู่สถิติ">
          {(
            [
              ['all', 'ภาพรวมทั้งหมด'],
              ['sales', 'การขาย & เวลา'],
              ['menu', 'เมนู & หมวดหมู่'],
              ['ops', 'โซน & พนักงาน'],
              ['tax', 'ภาษี & ตรวจสอบ'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`report-tab ${activeTab === id ? 'active' : ''}`}
              onClick={() => setActiveTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      <main className="page-body reports-page">
        {!rep ? (
          <div className="empty-card">
            <p>กำลังโหลดข้อมูลสรุปยอดและสถิติ…</p>
          </div>
        ) : (
          <>
            <HeroKpiGrid rep={rep} />

            {(activeTab === 'all' || activeTab === 'sales') && (
              <>
                <SalesChartsSection rep={rep} />
                <ChannelsAndPaymentsSection rep={rep} />
              </>
            )}

            {(activeTab === 'all' || activeTab === 'menu') && <MenuAnalyticsSection rep={rep} />}

            {(activeTab === 'all' || activeTab === 'ops') && <ZonesAndStaffSection rep={rep} />}

            {(activeTab === 'all' || activeTab === 'tax') && <TaxAndAuditSection rep={rep} />}
          </>
        )}
      </main>
    </>
  );
}
