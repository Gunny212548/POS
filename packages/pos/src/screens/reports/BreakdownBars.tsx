import { formatBaht } from '@pos/shared';

export interface ShareItem {
  key: string;
  label: string;
  subLabel?: string;
  valueSatang: number;
  tone?: 'primary' | 'checkout' | 'warn' | 'neutral';
}

interface BreakdownBarsProps {
  items: ShareItem[];
  emptyText: string;
  totalBaseSatang?: number;
}

export function BreakdownBars({ items, emptyText, totalBaseSatang }: BreakdownBarsProps) {
  if (items.length === 0) {
    return <p className="muted chart-empty">{emptyText}</p>;
  }

  const total = totalBaseSatang ?? items.reduce((sum, i) => sum + Math.max(0, i.valueSatang), 0);

  return (
    <div className="share-list">
      {items.map((item) => {
        const pct =
          total > 0 ? Math.max(0, Math.min(100, Math.round((Math.max(0, item.valueSatang) / total) * 100))) : 0;
        return (
          <div key={item.key} className="share-row">
            <div className="share-row-top">
              <div className="share-row-label">
                <strong>{item.label}</strong>
                {item.subLabel && <small className="muted">{item.subLabel}</small>}
              </div>
              <div className="share-row-val num">
                <strong>฿{formatBaht(item.valueSatang)}</strong>
                <small className="muted">{pct}%</small>
              </div>
            </div>
            <div className="share-track" aria-hidden="true">
              <div className={`share-fill ${item.tone ?? 'primary'}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
