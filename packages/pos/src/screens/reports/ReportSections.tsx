import { useMemo, useState } from 'react';
import { formatBaht, PAYMENT_METHOD_LABELS, ROLE_LABELS, stationLabel, type Role, type SalesReport } from '@pos/shared';
import { BarChart, type BarDatum } from './BarChart.tsx';
import { BreakdownBars } from './BreakdownBars.tsx';

function pctDelta(current: number, previous: number): { text: string; dir: 'up' | 'down' | 'flat' } | null {
  if (previous <= 0 && current <= 0) return null;
  if (previous <= 0) return { text: 'ใหม่', dir: 'up' };
  const pct = Math.round(((current - previous) / previous) * 1000) / 10;
  if (pct > 0) return { text: `+${pct}%`, dir: 'up' };
  if (pct < 0) return { text: `${pct}%`, dir: 'down' };
  return { text: '0%', dir: 'flat' };
}

function DeltaBadge({ current, previous, label }: { current: number; previous: number; label: string }) {
  const d = pctDelta(current, previous);
  if (!d) return null;
  return (
    <span className={`delta-badge ${d.dir}`} title={label}>
      {d.text}
    </span>
  );
}

function methodLabel(method: string): string {
  return PAYMENT_METHOD_LABELS[method as keyof typeof PAYMENT_METHOD_LABELS] ?? method;
}

function roleLabel(role: string): string {
  if (role === 'guest') return 'QR ลูกค้า';
  return ROLE_LABELS[role as Role] ?? role;
}

export function HeroKpiGrid({ rep }: { rep: SalesReport }) {
  const prevLabel = `เทียบกับช่วงก่อนหน้า (${rep.previous_period.from_day} – ${rep.previous_period.to_day})`;
  const avgItemsPerOrder = rep.order_count > 0 ? (rep.total_items_sold / rep.order_count).toFixed(1) : '0.0';
  const avgGuestsPerTable =
    rep.channels.dine_in.order_count > 0
      ? (rep.channels.dine_in.guest_count / rep.channels.dine_in.order_count).toFixed(1)
      : '0.0';
  const totalLeakage = rep.discount_total_satang + rep.refund_total_satang + rep.voided_items_satang;

  return (
    <>
      {/* Live status ribbon */}
      {(rep.open_order_count > 0 || rep.low_stock_count > 0) && (
        <div className="live-status-strip">
          {rep.open_order_count > 0 && (
            <div className="live-pill ok">
              <span className="mini-dot on" />
              <span>
                บิลเปิดอยู่ขณะนี้ <strong className="num">{rep.open_order_count} บิล</strong> (฿
                <strong className="num">{formatBaht(rep.open_sales_satang)}</strong> — ยังไม่รวมในยอดปิดบิล)
              </span>
            </div>
          )}
          {rep.low_stock_count > 0 && (
            <div className="live-pill warn">
              <span className="mini-dot off" />
              <span>
                วัตถุดิบใกล้หมด <strong className="num">{rep.low_stock_count}</strong> /{' '}
                <span className="num">{rep.total_ingredients_count}</span> รายการ
              </span>
            </div>
          )}
        </div>
      )}

      <section className="report-kpi-grid" aria-label="ตัวชี้วัดหลัก">
        <div className="kpi-card accent">
          <div className="kpi-head">
            <span className="kpi-label">ยอดขายสุทธิ (ปิดบิลแล้ว)</span>
            <DeltaBadge
              current={rep.net_sales_satang}
              previous={rep.previous_period.net_sales_satang}
              label={prevLabel}
            />
          </div>
          <strong className="kpi-val num">฿{formatBaht(rep.net_sales_satang)}</strong>
          <small className="kpi-sub num">
            ก่อนลด ฿{formatBaht(rep.gross_sales_satang)} · รับสุทธิหลังคืน ฿{formatBaht(rep.net_after_refund_satang)}
          </small>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">จำนวนบิล / ลูกค้า</span>
            <DeltaBadge current={rep.order_count} previous={rep.previous_period.order_count} label={prevLabel} />
          </div>
          <strong className="kpi-val num">
            {rep.order_count} <small>บิล · {rep.guest_count} ท่าน</small>
          </strong>
          <small className="kpi-sub num">
            เฉลี่ย {avgGuestsPerTable} ท่าน/โต๊ะ · บิลยกเลิก {rep.voided_order_count}
          </small>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">ยอดเฉลี่ยต่อบิล / ต่อหัว</span>
          </div>
          <strong className="kpi-val num">
            ฿{formatBaht(rep.avg_order_satang)} <small>/บิล</small>
          </strong>
          <small className="kpi-sub num">
            ต่อหัว ฿{formatBaht(rep.spend_per_head_satang)}
            {rep.avg_dining_minutes > 0 ? ` · นั่งเฉลี่ย ${rep.avg_dining_minutes} นาที` : ''}
          </small>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">จำนวนรายการอาหารที่ขาย</span>
          </div>
          <strong className="kpi-val num">
            {rep.total_items_sold} <small>จาน/แก้ว</small>
          </strong>
          <small className="kpi-sub num">
            เฉลี่ย {avgItemsPerOrder} รายการ/บิล · {rep.top_items.length} เมนูที่ขายได้
          </small>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">ภาษีมูลค่าเพิ่ม VAT 7% (ภ.พ.30)</span>
          </div>
          <strong className="kpi-val num">฿{formatBaht(rep.vat_total_satang)}</strong>
          <small className="kpi-sub num">ฐานภาษีก่อน VAT ฿{formatBaht(rep.pre_vat_sales_satang)}</small>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">ส่วนลด · คืนเงิน · ยกเลิกรายการ</span>
          </div>
          <strong className={`kpi-val num ${totalLeakage > 0 ? 'discount-amt' : ''}`}>
            ฿{formatBaht(totalLeakage)}
          </strong>
          <small className="kpi-sub num">
            ลด ฿{formatBaht(rep.discount_total_satang)} ({rep.discount_count}) · คืน ฿
            {formatBaht(rep.refund_total_satang)} · ยกเลิก {rep.voided_items_count}
          </small>
        </div>
      </section>
    </>
  );
}

export function SalesChartsSection({ rep }: { rep: SalesReport }) {
  const dailyData: BarDatum[] = useMemo(
    () =>
      rep.daily.map((d) => ({
        key: d.business_day,
        label: d.business_day.slice(5), // MM-DD
        valueSatang: d.net_sales_satang,
        subLabel: `${d.order_count} บิล`,
      })),
    [rep.daily],
  );

  // Trim completely empty leading/trailing hours while keeping at least 08:00..22:00 window
  const { hourlyData, peakHour } = useMemo(() => {
    let firstActive = 23;
    let lastActive = 0;
    let peak = rep.hourly[0]!;
    for (const h of rep.hourly) {
      if (h.sales_satang > 0 || h.order_count > 0) {
        if (h.hour < firstActive) firstActive = h.hour;
        if (h.hour > lastActive) lastActive = h.hour;
      }
      if (h.sales_satang > peak.sales_satang) peak = h;
    }
    const startH = firstActive <= lastActive ? Math.min(firstActive, 9) : 9;
    const endH = firstActive <= lastActive ? Math.max(lastActive, 21) : 21;
    const slice: BarDatum[] = [];
    for (let h = startH; h <= endH; h++) {
      const bucket = rep.hourly[h]!;
      slice.push({
        key: String(h),
        label: `${String(h).padStart(2, '0')}`,
        valueSatang: bucket.sales_satang,
        subLabel: `${bucket.order_count} บิล · ${bucket.guest_count} ท่าน`,
      });
    }
    return { hourlyData: slice, peakHour: peak.sales_satang > 0 ? peak : null };
  }, [rep.hourly]);

  return (
    <div className={rep.daily.length > 1 ? 'report-2col' : 'stack'}>
      {rep.daily.length > 1 && (
        <section className="surface-card">
          <div className="card-head-row">
            <div>
              <h3>แนวโน้มยอดขายรายวัน</h3>
              <small className="muted">
                {rep.from_day} ถึง {rep.to_day} ({rep.daily.length} วันทำการ)
              </small>
            </div>
          </div>
          <BarChart data={dailyData} emptyText="ยังไม่มีข้อมูลยอดขายรายวัน" accent="primary" ariaLabel="กราฟยอดขายรายวัน" />
        </section>
      )}

      <section className="surface-card">
        <div className="card-head-row">
          <div>
            <h3>ยอดขายตามช่วงเวลา (Peak Hours)</h3>
            <small className="muted">แยกตามชั่วโมงเปิดบิล (เวลาไทย)</small>
          </div>
          {peakHour && (
            <span className="peak-pill num">
              ขายดีสุด {String(peakHour.hour).padStart(2, '0')}:00–{String((peakHour.hour + 1) % 24).padStart(2, '0')}
              :00 (฿{formatBaht(peakHour.sales_satang)})
            </span>
          )}
        </div>
        <BarChart
          data={hourlyData}
          emptyText="ยังไม่มีข้อมูลยอดขายรายชั่วโมงในช่วงเวลานี้"
          accent="checkout"
          ariaLabel="กราฟยอดขายรายชั่วโมง"
        />
      </section>
    </div>
  );
}

export function ChannelsAndPaymentsSection({ rep }: { rep: SalesReport }) {
  const channelItems = [
    {
      key: 'dine_in',
      label: 'ทานที่ร้าน (Dine-in)',
      subLabel: `${rep.channels.dine_in.order_count} บิล · ${rep.channels.dine_in.guest_count} ท่าน · เฉลี่ย ฿${formatBaht(rep.channels.dine_in.avg_order_satang)}/บิล`,
      valueSatang: rep.channels.dine_in.sales_satang,
      tone: 'primary' as const,
    },
    {
      key: 'takeaway',
      label: 'สั่งกลับบ้าน (Takeaway)',
      subLabel: `${rep.channels.takeaway.order_count} บิล · เฉลี่ย ฿${formatBaht(rep.channels.takeaway.avg_order_satang)}/บิล`,
      valueSatang: rep.channels.takeaway.sales_satang,
      tone: 'checkout' as const,
    },
  ].filter((c) => c.valueSatang > 0 || rep.order_count > 0);

  const paymentItems = rep.payment_breakdown.map((p) => {
    const parts = [`${p.tx_count} รายการ`];
    if (p.method.startsWith('promptpay')) {
      if (p.auto_satang > 0) parts.push(`อัตโนมัติ ฿${formatBaht(p.auto_satang)}`);
      if (p.manual_satang > 0) parts.push(`ตรวจสลิปเอง ฿${formatBaht(p.manual_satang)}`);
    }
    if (p.refund_satang > 0) parts.push(`คืนเงิน −฿${formatBaht(p.refund_satang)}`);
    return {
      key: p.method,
      label: methodLabel(p.method),
      subLabel: parts.join(' · '),
      valueSatang: p.net_satang,
      tone: p.method === 'cash' ? ('primary' as const) : ('checkout' as const),
    };
  });

  return (
    <div className="report-2col">
      <section className="surface-card">
        <h3>ช่องทางการขาย (ทานที่ร้าน vs กลับบ้าน)</h3>
        <BreakdownBars items={channelItems} emptyText="ยังไม่มีข้อมูลช่องทางการขาย" totalBaseSatang={rep.net_sales_satang} />
        <div className="kv-list compact-kv">
          <div>
            <span>ยอดขายก่อนส่วนลด (Gross)</span>
            <strong className="num">฿{formatBaht(rep.gross_sales_satang)}</strong>
          </div>
          <div>
            <span>ส่วนลดรวม ({rep.discount_count} ครั้ง)</span>
            <strong className="num discount-amt">−฿{formatBaht(rep.discount_total_satang)}</strong>
          </div>
          {rep.service_charge_total_satang > 0 && (
            <div>
              <span>ค่าบริการ (Service Charge)</span>
              <strong className="num">฿{formatBaht(rep.service_charge_total_satang)}</strong>
            </div>
          )}
          <div>
            <span>คืนเงินรวม ({rep.refund_count} ครั้ง)</span>
            <strong className="num discount-amt">−฿{formatBaht(rep.refund_total_satang)}</strong>
          </div>
        </div>
      </section>

      <section className="surface-card">
        <h3>ช่องทางการชำระเงิน</h3>
        <BreakdownBars
          items={paymentItems}
          emptyText="ยังไม่มีรายการรับชำระเงินในช่วงเวลานี้"
          totalBaseSatang={rep.net_after_refund_satang}
        />
      </section>
    </div>
  );
}

export function MenuAnalyticsSection({ rep }: { rep: SalesReport }) {
  const [sortBy, setSortBy] = useState<'sales' | 'qty'>('sales');
  const [catFilter, setCatFilter] = useState<string>('ALL');

  const categories = useMemo(() => rep.by_category.map((c) => c.category), [rep.by_category]);

  const sortedItems = useMemo(() => {
    const filtered = catFilter === 'ALL' ? rep.top_items : rep.top_items.filter((i) => i.category === catFilter);
    return [...filtered].sort((a, b) => (sortBy === 'sales' ? b.sales_satang - a.sales_satang : b.qty - a.qty));
  }, [rep.top_items, sortBy, catFilter]);

  return (
    <div className="stack">
      <div className="report-2col">
        <section className="surface-card">
          <h3>ยอดขายตามหมวดหมู่อาหาร</h3>
          <BreakdownBars
            items={rep.by_category.map((c) => ({
              key: c.category,
              label: c.category,
              subLabel: `${c.qty} จาน/แก้ว · ${c.item_count} เมนู`,
              valueSatang: c.sales_satang,
              tone: 'primary',
            }))}
            emptyText="ยังไม่มีข้อมูลหมวดหมู่อาหาร"
          />
        </section>

        <section className="surface-card">
          <h3>ยอดขายตามสเตชันครัว</h3>
          <BreakdownBars
            items={rep.by_station.map((s) => ({
              key: s.station,
              label: stationLabel(s.station),
              subLabel: `${s.qty} รายการ`,
              valueSatang: s.sales_satang,
              tone: s.station === 'bar' ? 'checkout' : s.station === 'dessert' ? 'warn' : 'primary',
            }))}
            emptyText="ยังไม่มีข้อมูลสเตชันครัว"
          />
        </section>
      </div>

      <section className="surface-card">
        <div className="card-head-row wrap-row">
          <div>
            <h3>อันดับเมนูขายดี (Top {sortedItems.length})</h3>
            <small className="muted">เรียงตามยอดขายหรือจำนวนที่สั่ง (ไม่รวมรายการที่ยกเลิก)</small>
          </div>
          <div className="seg-control compact-seg">
            <button type="button" className={sortBy === 'sales' ? 'active' : ''} onClick={() => setSortBy('sales')}>
              ตามยอดขาย (฿)
            </button>
            <button type="button" className={sortBy === 'qty' ? 'active' : ''} onClick={() => setSortBy('qty')}>
              ตามจำนวน (จาน)
            </button>
          </div>
        </div>

        {categories.length > 1 && (
          <div className="chips">
            <button
              type="button"
              className={`chip ${catFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setCatFilter('ALL')}
            >
              ทุกหมวด
            </button>
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                className={`chip ${catFilter === c ? 'active' : ''}`}
                onClick={() => setCatFilter(c)}
              >
                {c}
              </button>
            ))}
          </div>
        )}

        {sortedItems.length === 0 ? (
          <p className="muted">ยังไม่มีข้อมูลการขายเมนูในช่วงเวลานี้</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>เมนู</th>
                  <th>หมวดหมู่</th>
                  <th>สเตชัน</th>
                  <th className="num">จำนวน</th>
                  <th className="num">ยอดขาย</th>
                  <th className="num">สัดส่วน</th>
                </tr>
              </thead>
              <tbody>
                {sortedItems.slice(0, 25).map((it, idx) => {
                  const share =
                    rep.gross_sales_satang > 0 ? Math.round((it.sales_satang / rep.gross_sales_satang) * 1000) / 10 : 0;
                  return (
                    <tr key={it.menu_item_id}>
                      <td className="num muted">{idx + 1}</td>
                      <td>
                        <strong>{it.name_th}</strong>
                      </td>
                      <td className="muted">{it.category}</td>
                      <td>
                        <span className="pill-xs">{stationLabel(it.station)}</span>
                      </td>
                      <td className="num">{it.qty}</td>
                      <td className="num">
                        <strong>฿{formatBaht(it.sales_satang)}</strong>
                      </td>
                      <td className="num muted">{share}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function ZonesAndStaffSection({ rep }: { rep: SalesReport }) {
  return (
    <div className="report-2col">
      <section className="surface-card">
        <h3>ยอดขายตามหมวดโต๊ะ / โซน</h3>
        <BreakdownBars
          items={rep.by_zone.map((z) => ({
            key: z.zone,
            label: z.zone,
            subLabel: `${z.order_count} บิล${z.guest_count > 0 ? ` · ${z.guest_count} ท่าน` : ''}`,
            valueSatang: z.sales_satang,
            tone: z.zone === 'สั่งกลับบ้าน' ? 'checkout' : 'primary',
          }))}
          emptyText="ยังไม่มีข้อมูลยอดขายตามหมวดโต๊ะ"
          totalBaseSatang={rep.net_sales_satang}
        />
      </section>

      <section className="surface-card">
        <h3>สรุปยอดและกิจกรรมตามพนักงาน</h3>
        {rep.by_staff.length === 0 ? (
          <p className="muted">ยังไม่มีข้อมูลพนักงานในช่วงเวลานี้</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>พนักงาน</th>
                  <th className="num">บิล</th>
                  <th className="num">ยอดขาย</th>
                  <th className="num">ส่วนลด</th>
                  <th className="num">ยกเลิก</th>
                </tr>
              </thead>
              <tbody>
                {rep.by_staff.map((st) => (
                  <tr key={st.staff_id}>
                    <td>
                      <strong>{st.name}</strong>
                      <div>
                        <small className="muted">{roleLabel(st.role)}</small>
                      </div>
                    </td>
                    <td className="num">{st.order_count}</td>
                    <td className="num">
                      <strong>฿{formatBaht(st.sales_satang)}</strong>
                    </td>
                    <td className="num">
                      {st.discount_count > 0 ? (
                        <span className="discount-amt">
                          ฿{formatBaht(st.discount_satang)} ({st.discount_count})
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num">
                      {st.void_count > 0 ? (
                        <span className="discount-amt">
                          ฿{formatBaht(st.void_satang)} ({st.void_count})
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function TaxAndAuditSection({ rep }: { rep: SalesReport }) {
  const diff = rep.shifts.total_difference_satang;

  return (
    <div className="stack">
      {/* Cash drawer / Shift reconciliation + Audit */}
      <div className="report-3col">
        <section className="surface-card">
          <h3>สรุปกะและลิ้นชักเงินสด</h3>
          <div className="kv-list">
            <div>
              <span>จำนวนกะที่เปิด / ปิด</span>
              <strong className="num">
                {rep.shifts.shift_count} / {rep.shifts.closed_shift_count} กะ
              </strong>
            </div>
            <div>
              <span>เงินสดคาดหวังรวม (กะที่ปิด)</span>
              <strong className="num">฿{formatBaht(rep.shifts.total_expected_cash_satang)}</strong>
            </div>
            <div>
              <span>เงินสดนับจริงรวม</span>
              <strong className="num">฿{formatBaht(rep.shifts.total_counted_cash_satang)}</strong>
            </div>
            <div>
              <span>ผลต่างเงินสด (เกิน/ขาด)</span>
              <strong className={`num ${diff < 0 ? 'discount-amt' : diff > 0 ? 'positive-amt' : ''}`}>
                {diff > 0 ? '+' : ''}฿{formatBaht(diff)}
              </strong>
            </div>
            <div>
              <span>เบิกจ่ายเงินสด ({rep.paid_outs_count} ครั้ง)</span>
              <strong className="num discount-amt">−฿{formatBaht(rep.paid_outs_satang)}</strong>
            </div>
          </div>
        </section>

        <section className="surface-card">
          <h3>ตรวจสอบส่วนลดตามเหตุผล</h3>
          {rep.discounts_by_reason.length === 0 ? (
            <p className="muted">ไม่มีการให้ส่วนลดในช่วงเวลานี้</p>
          ) : (
            <div className="kv-list">
              {rep.discounts_by_reason.map((r) => (
                <div key={r.reason}>
                  <span>
                    {r.reason} <small className="muted num">({r.count} ครั้ง)</small>
                  </span>
                  <strong className="num discount-amt">−฿{formatBaht(r.amount_satang)}</strong>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="surface-card">
          <h3>ตรวจสอบการยกเลิกรายการ</h3>
          {rep.voids_by_reason.length === 0 ? (
            <p className="muted">ไม่มีการยกเลิกรายการที่ส่งครัวในช่วงเวลานี้</p>
          ) : (
            <div className="kv-list">
              {rep.voids_by_reason.map((r) => (
                <div key={r.reason}>
                  <span>
                    {r.reason} <small className="muted num">({r.count} ครั้ง)</small>
                  </span>
                  <strong className="num discount-amt">฿{formatBaht(r.amount_satang)}</strong>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Daily VAT ภ.พ.30 table */}
      <section className="surface-card">
        <div className="card-head-row">
          <div>
            <h3>ตารางสรุปรายวันสำหรับยื่นภาษี (ภ.พ.30)</h3>
            <small className="muted">
              ราคารวมภาษีมูลค่าเพิ่ม 7% แล้ว — ฐานภาษี ฿{formatBaht(rep.pre_vat_sales_satang)} + VAT ฿
              {formatBaht(rep.vat_total_satang)} = ฿{formatBaht(rep.net_sales_satang)}
            </small>
          </div>
        </div>
        {rep.daily.length === 0 ? (
          <p className="muted">ไม่มีบิลปิดในช่วงวันที่เลือก</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>วันทำการ</th>
                  <th className="num">บิล</th>
                  <th className="num">ลูกค้า</th>
                  <th className="num">ก่อนลด</th>
                  <th className="num">ส่วนลด</th>
                  <th className="num">ยอดขายสุทธิ</th>
                  <th className="num">ฐานก่อน VAT</th>
                  <th className="num">VAT 7%</th>
                  <th className="num">คืนเงิน</th>
                </tr>
              </thead>
              <tbody>
                {rep.daily.map((d) => (
                  <tr key={d.business_day}>
                    <td className="num">{d.business_day}</td>
                    <td className="num">{d.order_count}</td>
                    <td className="num">{d.guest_count}</td>
                    <td className="num">฿{formatBaht(d.gross_sales_satang)}</td>
                    <td className="num discount-amt">
                      {d.discount_satang > 0 ? `−฿${formatBaht(d.discount_satang)}` : '—'}
                    </td>
                    <td className="num">
                      <strong>฿{formatBaht(d.net_sales_satang)}</strong>
                    </td>
                    <td className="num">฿{formatBaht(d.net_sales_satang - d.vat_satang)}</td>
                    <td className="num">฿{formatBaht(d.vat_satang)}</td>
                    <td className="num discount-amt">
                      {d.refund_satang > 0 ? `−฿${formatBaht(d.refund_satang)}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="table-total-row">
                  <td>รวมทั้งหมด</td>
                  <td className="num">{rep.order_count}</td>
                  <td className="num">{rep.guest_count}</td>
                  <td className="num">฿{formatBaht(rep.gross_sales_satang)}</td>
                  <td className="num discount-amt">
                    {rep.discount_total_satang > 0 ? `−฿${formatBaht(rep.discount_total_satang)}` : '—'}
                  </td>
                  <td className="num">฿{formatBaht(rep.net_sales_satang)}</td>
                  <td className="num">฿{formatBaht(rep.pre_vat_sales_satang)}</td>
                  <td className="num">฿{formatBaht(rep.vat_total_satang)}</td>
                  <td className="num discount-amt">
                    {rep.refund_total_satang > 0 ? `−฿${formatBaht(rep.refund_total_satang)}` : '—'}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
