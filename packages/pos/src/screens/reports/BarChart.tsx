import { formatBaht } from '@pos/shared';

export interface BarDatum {
  key: string;
  label: string;
  valueSatang: number;
  subLabel?: string;
}

interface BarChartProps {
  data: BarDatum[];
  emptyText: string;
  accent?: 'primary' | 'checkout';
  ariaLabel: string;
}

export function BarChart({ data, emptyText, accent = 'primary', ariaLabel }: BarChartProps) {
  const maxVal = data.reduce((m, d) => Math.max(m, d.valueSatang), 0);
  if (data.length === 0 || maxVal <= 0) {
    return <p className="muted chart-empty">{emptyText}</p>;
  }

  const peakIndex = data.findIndex((d) => d.valueSatang === maxVal);

  return (
    <div className="bar-chart" role="img" aria-label={ariaLabel}>
      <div className="bc-cols">
        {data.map((d, idx) => {
          const pct = Math.max(d.valueSatang > 0 ? 4 : 0, Math.round((d.valueSatang / maxVal) * 100));
          const isPeak = idx === peakIndex && d.valueSatang > 0;
          return (
            <div
              key={d.key}
              className={`bc-col ${isPeak ? 'peak' : ''}`}
              title={`${d.label}: ฿${formatBaht(d.valueSatang)}${d.subLabel ? ` (${d.subLabel})` : ''}`}
            >
              <span className="bc-val num">{d.valueSatang > 0 ? formatCompactBaht(d.valueSatang) : ''}</span>
              <div className="bc-track">
                <div className={`bc-fill ${accent} ${isPeak ? 'peak' : ''}`} style={{ height: `${pct}%` }} />
              </div>
              <span className="bc-label num">{d.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function formatCompactBaht(satang: number): string {
  const baht = satang / 100;
  if (baht >= 1_000_000) return `${(baht / 1_000_000).toFixed(1)}M`;
  if (baht >= 10_000) return `${(baht / 1_000).toFixed(1)}k`;
  if (baht >= 1_000) return `${(baht / 1_000).toFixed(1)}k`;
  return String(Math.round(baht));
}
