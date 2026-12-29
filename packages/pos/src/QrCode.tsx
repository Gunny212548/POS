import { useMemo } from 'react';
import { encodeQrMatrix } from '@pos/shared';

export function QrCode({ value, size = 220 }: { value: string; size?: number }) {
  const matrix = useMemo(() => {
    try {
      return encodeQrMatrix(value);
    } catch {
      return null;
    }
  }, [value]);
  if (!matrix) return <p className="error">ไม่สามารถสร้าง QR Code ได้</p>;
  const n = matrix.length;
  const quiet = 2;
  const dim = n + quiet * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${dim} ${dim}`}
      shapeRendering="crispEdges"
      className="qr-svg"
      role="img"
      aria-label="PromptPay QR"
    >
      <rect width={dim} height={dim} fill="#ffffff" />
      {matrix.map((row, r) =>
        row.map((dark, c) =>
          dark ? <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#111827" /> : null,
        ),
      )}
    </svg>
  );
}
