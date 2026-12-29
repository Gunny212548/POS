import { useState } from 'react';
import {
  clearFailedOffline,
  discardQueuedOffline,
  dismissFailedOffline,
  reconnectNow,
  retryFailedOffline,
  type HubState,
} from './hub.ts';
import { describeOfflineEntry } from './offline-queue.ts';

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function OfflineQueueSheet({ hub, onClose }: { hub: HubState; onClose: () => void }) {
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const handleRetry = async (key: string) => {
    setBusyKey(key);
    try {
      await retryFailedOffline(key);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-title">
          <b>สถานะโหมดออฟไลน์และคิวรอซิงก์</b>
          <small className="muted">
            {hub.conn === 'ready'
              ? 'เชื่อมต่อ Hub ปกติ'
              : hub.conn === 'connecting'
                ? 'กำลังเชื่อมต่อ Hub…'
                : 'ขาดการเชื่อมต่อ Hub — รับออเดอร์และส่งครัวรอซิงก์ได้'}
            {hub.offlineCachedAt ? ` · แคชล่าสุด ${formatTime(hub.offlineCachedAt)}` : ''}
          </small>
        </div>

        <div className="offline-section">
          <div className="offline-section-head">
            <b>รอซิงก์ขึ้น Hub ({hub.offlineQueue.length})</b>
            {hub.conn !== 'ready' && (
              <button type="button" className="btn-outline sm" onClick={reconnectNow}>
                เชื่อมต่อใหม่ตอนนี้
              </button>
            )}
          </div>
          {hub.offlineQueue.length === 0 ? (
            <p className="muted offline-empty">ไม่มีรายการค้างส่ง</p>
          ) : (
            <div className="offline-list">
              {hub.offlineQueue.map((entry) => (
                <div key={entry.idempotency_key} className="offline-item">
                  <div className="offline-item-body">
                    <b>{describeOfflineEntry(entry)}</b>
                    <small className="muted">บันทึกเมื่อ {formatTime(entry.queued_at)}</small>
                  </div>
                  <button
                    type="button"
                    className="btn-outline sm"
                    onClick={() => discardQueuedOffline(entry.idempotency_key)}
                  >
                    ยกเลิก
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {hub.failedOfflineQueue.length > 0 && (
          <div className="offline-section">
            <div className="offline-section-head">
              <b className="offline-failed-title">ซิงก์ไม่สำเร็จ / ขัดแย้ง ({hub.failedOfflineQueue.length})</b>
              <button type="button" className="btn-outline sm" onClick={clearFailedOffline}>
                ล้างทั้งหมด
              </button>
            </div>
            <div className="offline-list">
              {hub.failedOfflineQueue.map((entry) => (
                <div key={entry.idempotency_key} className="offline-item failed">
                  <div className="offline-item-body">
                    <b>{describeOfflineEntry(entry)}</b>
                    <small className="offline-error-text">สาเหตุ: {entry.error_message}</small>
                    <small className="muted">
                      สั่งเมื่อ {formatTime(entry.queued_at)} · ล้มเหลวเมื่อ {formatTime(entry.failed_at)}
                    </small>
                  </div>
                  <div className="offline-item-actions">
                    <button
                      type="button"
                      className="btn-primary sm"
                      disabled={busyKey === entry.idempotency_key}
                      onClick={() => void handleRetry(entry.idempotency_key)}
                    >
                      {busyKey === entry.idempotency_key ? 'กำลังส่ง…' : 'ลองใหม่'}
                    </button>
                    <button
                      type="button"
                      className="btn-outline sm"
                      onClick={() => dismissFailedOffline(entry.idempotency_key)}
                    >
                      ลบ
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="row wrap-row">
          <button type="button" className="btn-primary" onClick={onClose}>
            ปิดหน้าต่าง
          </button>
        </div>
      </div>
    </div>
  );
}
