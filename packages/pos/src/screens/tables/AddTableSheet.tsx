import { useMemo, useState } from 'react';
import type { DiningTable } from '@pos/shared';

const ZONE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

interface AddTableSheetProps {
  initialLetter: string;
  existingTables: DiningTable[];
  busy: boolean;
  onAddSingle: (label: string, zone: string) => Promise<void>;
  onAddBatch: (items: { label: string; zone: string }[]) => Promise<void>;
  onError: (msg: string) => void;
  onClose: () => void;
}

function nextTableNumber(tables: DiningTable[], letter: string): number {
  let max = 0;
  for (const t of tables) {
    if (t.zone?.trim() !== letter) continue;
    const lbl = t.label.trim();
    if (!lbl.startsWith(letter)) continue;
    const suffix = lbl.slice(letter.length);
    if (/^\d+$/.test(suffix)) {
      const n = Number(suffix);
      if (n > max) max = n;
    }
  }
  return Math.min(999, max + 1);
}

export function AddTableSheet({
  initialLetter,
  existingTables,
  busy,
  onAddSingle,
  onAddBatch,
  onError,
  onClose,
}: AddTableSheetProps) {
  const [mode, setMode] = useState<'single' | 'batch'>('single');
  const [letter, setLetter] = useState<string>(initialLetter || 'A');
  const [singleNum, setSingleNum] = useState<string>(() =>
    String(nextTableNumber(existingTables, initialLetter || 'A')),
  );
  const [rangeStart, setRangeStart] = useState<string>(() =>
    String(nextTableNumber(existingTables, initialLetter || 'A')),
  );
  const [rangeEnd, setRangeEnd] = useState<string>(() =>
    String(Math.min(999, nextTableNumber(existingTables, initialLetter || 'A') + 9)),
  );

  const existingLabels = useMemo(() => new Set(existingTables.map((t) => t.label.trim())), [existingTables]);

  const handleSelectLetter = (nextLetter: string) => {
    setLetter(nextLetter);
    const nextNum = nextTableNumber(existingTables, nextLetter);
    setSingleNum(String(nextNum));
    setRangeStart(String(nextNum));
    setRangeEnd(String(Math.min(999, nextNum + 9)));
  };

  const batchPreview = useMemo(() => {
    const start = Number(rangeStart);
    const end = Number(rangeEnd);
    if (!/^\d+$/.test(rangeStart) || !/^\d+$/.test(rangeEnd))
      return { valid: false, toCreate: [] as string[], skipped: 0 };
    if (start < 1 || end > 999 || end < start) return { valid: false, toCreate: [] as string[], skipped: 0 };
    if (end - start + 1 > 50) return { valid: false, toCreate: [] as string[], skipped: 0, tooMany: true };
    const toCreate: string[] = [];
    let skipped = 0;
    for (let i = start; i <= end; i++) {
      const lbl = `${letter}${i}`;
      if (existingLabels.has(lbl)) skipped++;
      else toCreate.push(lbl);
    }
    return { valid: true, toCreate, skipped, tooMany: false };
  }, [letter, rangeStart, rangeEnd, existingLabels]);

  const submitSingle = () => {
    const num = singleNum.trim();
    if (!/^\d+$/.test(num)) {
      onError('กรอกหมายเลขโต๊ะเป็นตัวเลข');
      return;
    }
    const n = Number(num);
    if (n < 1 || n > 999) {
      onError('หมายเลขโต๊ะต้องอยู่ระหว่าง 1 ถึง 999');
      return;
    }
    void onAddSingle(letter + num, letter);
  };

  const submitBatch = () => {
    if (batchPreview.tooMany) {
      onError('เพิ่มได้ครั้งละไม่เกิน 50 โต๊ะ');
      return;
    }
    if (!batchPreview.valid || batchPreview.toCreate.length === 0) {
      onError('ไม่มีหมายเลขโต๊ะใหม่ในช่วงที่เลือก');
      return;
    }
    void onAddBatch(batchPreview.toCreate.map((label) => ({ label, zone: letter })));
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-title">
          <b>เพิ่มโต๊ะใหม่</b>
          <small className="muted">เลือกหมวดตัวอักษรแล้วกรอกหมายเลขโต๊ะ</small>
        </div>

        <div className="seg-control">
          <button className={mode === 'single' ? 'active' : ''} onClick={() => setMode('single')} type="button">
            เพิ่มทีละโต๊ะ
          </button>
          <button className={mode === 'batch' ? 'active' : ''} onClick={() => setMode('batch')} type="button">
            เพิ่มหลายโต๊ะพร้อมกัน
          </button>
        </div>

        <div className="chips zone-letter-grid" role="radiogroup" aria-label="เลือกหมวดโต๊ะ">
          {ZONE_LETTERS.map((l) => (
            <button
              key={l}
              type="button"
              className={`chip ${letter === l ? 'active' : ''}`}
              onClick={() => handleSelectLetter(l)}
            >
              {l}
            </button>
          ))}
        </div>

        {mode === 'single' ? (
          <>
            <input
              placeholder="หมายเลขโต๊ะ เช่น 1, 2, 10"
              inputMode="numeric"
              maxLength={3}
              value={singleNum}
              onChange={(e) => setSingleNum(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && singleNum.trim() && !busy) submitSingle();
              }}
              autoFocus
            />
            <div className="add-preview">
              ชื่อโต๊ะที่จะสร้าง: <strong>{letter + (singleNum || '?')}</strong>
            </div>
            <div className="row">
              <button className="btn-outline" onClick={onClose} type="button">
                ยกเลิก
              </button>
              <button className="btn-primary" onClick={submitSingle} disabled={busy || !singleNum.trim()} type="button">
                เพิ่มโต๊ะ
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="form-2col">
              <label className="field">
                <span>ตั้งแต่หมายเลข</span>
                <input
                  inputMode="numeric"
                  maxLength={3}
                  value={rangeStart}
                  onChange={(e) => setRangeStart(e.target.value.replace(/\D/g, ''))}
                />
              </label>
              <label className="field">
                <span>ถึงหมายเลข (สูงสุด 50 โต๊ะ/ครั้ง)</span>
                <input
                  inputMode="numeric"
                  maxLength={3}
                  value={rangeEnd}
                  onChange={(e) => setRangeEnd(e.target.value.replace(/\D/g, ''))}
                />
              </label>
            </div>
            <div className="add-preview">
              {batchPreview.tooMany ? (
                <span className="error">เพิ่มได้ครั้งละไม่เกิน 50 โต๊ะ</span>
              ) : batchPreview.valid && batchPreview.toCreate.length > 0 ? (
                <>
                  สร้าง <strong>{batchPreview.toCreate.length} โต๊ะ</strong> ({batchPreview.toCreate[0]} –{' '}
                  {batchPreview.toCreate[batchPreview.toCreate.length - 1]})
                  {batchPreview.skipped > 0 && <small className="muted"> · ข้ามโต๊ะที่มีอยู่แล้ว {batchPreview.skipped}</small>}
                </>
              ) : (
                <span className="muted">ระบุช่วงหมายเลขโต๊ะที่ถูกต้อง</span>
              )}
            </div>
            <div className="row">
              <button className="btn-outline" onClick={onClose} type="button">
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={submitBatch}
                disabled={busy || !batchPreview.valid || batchPreview.toCreate.length === 0}
                type="button"
              >
                เพิ่ม {batchPreview.toCreate.length > 0 ? `${batchPreview.toCreate.length} โต๊ะ` : 'โต๊ะ'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
