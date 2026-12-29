import { formatBaht } from '@pos/shared';
import { IconBag, IconChevronRight, IconPlus } from '../../Icons.tsx';
import type { ZoneSummary } from './types.ts';

interface ZoneOverviewGridProps {
  zones: ZoneSummary[];
  takeawayCount: number;
  takeawaySalesSatang: number;
  takeawayUnsentCount: number;
  editMode: boolean;
  onSelectZone: (zoneKey: string) => void;
  onSelectTakeaway: () => void;
  onAddNew: () => void;
}

export function ZoneOverviewGrid({
  zones,
  takeawayCount,
  takeawaySalesSatang,
  takeawayUnsentCount,
  editMode,
  onSelectZone,
  onSelectTakeaway,
  onAddNew,
}: ZoneOverviewGridProps) {
  return (
    <div className="zone-cards-grid">
      {zones.map((z) => {
        const pct = z.totalCount > 0 ? Math.round((z.seatedCount / z.totalCount) * 100) : 0;
        const hasSeated = z.seatedCount > 0;
        const hasAlert = z.unsentCount > 0;

        return (
          <button
            key={z.key}
            type="button"
            className={`zone-card ${hasSeated ? 'has-seated' : ''} ${z.unsentCount > 0 ? 'has-warn' : ''}`}
            onClick={() => onSelectZone(z.key)}
            aria-label={`${z.label} ว่าง ${z.freeCount} โต๊ะ กำลังทาน ${z.seatedCount} จาก ${z.totalCount} โต๊ะ`}
          >
            <div className="zc-head">
              <div className="zc-title-group">
                <span className={`zc-badge ${hasSeated ? 'seated' : ''}`}>{z.shortCode}</span>
                <div className="zc-title-text">
                  <strong>{z.label}</strong>
                  <small className="num">{z.totalCount} โต๊ะ</small>
                </div>
              </div>
              <IconChevronRight size={18} className="zc-arrow" />
            </div>

            <div className="zc-progress" aria-hidden="true">
              <div className="zc-progress-fill" style={{ width: `${pct}%` }} />
            </div>

            <div className="zc-stats">
              <span className="zc-stat-free">
                ว่าง <strong className="num">{z.freeCount}</strong>
              </span>
              <span className={`zc-stat-seated ${hasSeated ? 'active' : ''}`}>
                กำลังทาน <strong className="num">{z.seatedCount}</strong>
              </span>
            </div>

            {(hasAlert || z.reservedCount > 0 || z.activeSalesSatang > 0) && (
              <div className="zc-foot">
                <div className="zc-alerts">
                  {z.unsentCount > 0 && <span className="tc-pill warn">{z.unsentCount} รอส่งครัว</span>}
                  {z.reservedCount > 0 && <span className="tc-pill reserved">จอง {z.reservedCount}</span>}
                </div>
                {z.activeSalesSatang > 0 && <span className="zc-sales num">฿{formatBaht(z.activeSalesSatang)}</span>}
              </div>
            )}
          </button>
        );
      })}

      {/* Takeaway category card */}
      <button
        type="button"
        className={`zone-card takeaway-zone ${takeawayCount > 0 ? 'has-seated' : ''} ${takeawayUnsentCount > 0 ? 'has-warn' : ''}`}
        onClick={onSelectTakeaway}
        aria-label={`สั่งกลับบ้าน ${takeawayCount} บิลค้าง`}
      >
        <div className="zc-head">
          <div className="zc-title-group">
            <span className="zc-badge takeaway">
              <IconBag size={18} />
            </span>
            <div className="zc-title-text">
              <strong>สั่งกลับบ้าน</strong>
              <small className="num">{takeawayCount > 0 ? `${takeawayCount} บิลค้าง` : 'ไม่มีบิลค้าง'}</small>
            </div>
          </div>
          <IconChevronRight size={18} className="zc-arrow" />
        </div>

        <div className="zc-foot">
          <div className="zc-alerts">
            {takeawayUnsentCount > 0 ? (
              <span className="tc-pill warn">{takeawayUnsentCount} รอส่งครัว</span>
            ) : (
              <span className="muted zc-takeaway-hint">แตะเพื่อดูหรือเปิดบิลกลับบ้าน</span>
            )}
          </div>
          {takeawaySalesSatang > 0 && <span className="zc-sales num">฿{formatBaht(takeawaySalesSatang)}</span>}
        </div>
      </button>

      {editMode && (
        <button type="button" className="zone-card add-zone" onClick={onAddNew}>
          <IconPlus size={22} />
          <span>เพิ่มโต๊ะ / หมวดใหม่</span>
        </button>
      )}
    </div>
  );
}
