import { useEffect, useRef, useState } from 'react';
import { ROLE_LABELS, stationLabel, type KitchenStatus, type Ticket } from '@pos/shared';
import { errorMessage, kdsSubscribe, logout, setKitchenStatus, type HubState } from '../hub.ts';
import { IconCheck, IconClock, IconLogout, IconMenu, IconVolume, IconVolumeOff } from '../Icons.tsx';
import {
  isAudioUnlocked,
  isSoundMuted,
  playKdsNewTicketSound,
  setSoundMuted,
  subscribeAudioState,
  unlockAudio,
} from '../sound.ts';
import { Toast } from '../Toast.tsx';

const STATIONS_KEY = 'pos.kds.stations';
const NEXT: Record<KitchenStatus, 'cooking' | 'served' | null> = {
  queued: 'cooking',
  cooking: 'served',
  served: null,
  voided: null,
};

const ITEM_STATE_LABEL: Record<KitchenStatus, string> = {
  queued: 'รอทำ',
  cooking: 'กำลังทำ',
  served: 'เสร็จ',
  voided: 'ยกเลิก',
};

const clockFmt = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function loadStations(available: string[]): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STATIONS_KEY) ?? 'null');
    if (Array.isArray(saved)) return saved.filter((s) => available.includes(s));
  } catch {
    // ignore
  }
  return available;
}

function elapsed(sinceIso: string, now: number): { text: string; level: '' | 'warn' | 'late' } {
  const s = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 1000));
  const text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return { text, level: s >= 1200 ? 'late' : s >= 600 ? 'warn' : '' };
}

export function Kds({ hub, onMenu }: { hub: HubState; onMenu?: () => void }) {
  const available = [...new Set(hub.menu.map((m) => m.station))];
  const availableKey = available.join(',');
  const [stations, setStations] = useState<string[]>(() => loadStations(available));
  const [now, setNow] = useState(() => Date.now());
  const [muted, setMuted] = useState(() => isSoundMuted());
  const [audioUnlocked, setAudioUnlocked] = useState(() => isAudioUnlocked());
  const [err, setErr] = useState<string | null>(null);
  const seenTicketKeysRef = useRef<Set<string> | null>(null);
  const userToggledRef = useRef(false);

  // Auto-populate stations once menu snapshot arrives if initial mount had empty menu or stale saved stations.
  useEffect(() => {
    if (available.length === 0 || userToggledRef.current) return;
    setStations((cur) => {
      const valid = cur.filter((s) => available.includes(s));
      if (valid.length > 0) return cur;
      const loaded = loadStations(available);
      return loaded.length > 0 ? loaded : available;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableKey]);

  useEffect(() => subscribeAudioState(() => setAudioUnlocked(isAudioUnlocked())), []);

  useEffect(() => {
    kdsSubscribe(stations);
    if (stations.length > 0) {
      try {
        localStorage.setItem(STATIONS_KEY, JSON.stringify(stations));
      } catch {
        // ignore
      }
    }
  }, [stations, hub.conn]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const tickets = Object.values(hub.tickets)
    .filter((t) => stations.includes(t.station))
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at));

  // Play kitchen chime whenever a brand-new ticket enters the subscribed station queue
  useEffect(() => {
    const keys = new Set(tickets.map((t) => t.key));
    if (seenTicketKeysRef.current === null) {
      seenTicketKeysRef.current = keys;
      return;
    }
    let hasNew = false;
    for (const k of keys) {
      if (!seenTicketKeysRef.current.has(k)) {
        hasNew = true;
        break;
      }
    }
    seenTicketKeysRef.current = keys;
    if (hasNew && !muted) playKdsNewTicketSound();
  }, [tickets, muted]);

  const toggleSound = () => {
    const next = !muted;
    setMuted(next);
    setSoundMuted(next);
    if (!next) {
      unlockAudio();
      playKdsNewTicketSound(true);
    }
  };

  const enableAudio = () => {
    setMuted(false);
    setSoundMuted(false);
    unlockAudio();
    playKdsNewTicketSound(true);
  };

  const toggleStation = (s: string) => {
    userToggledRef.current = true;
    setStations((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  };

  const update = (ids: string[], status: 'queued' | 'cooking' | 'served') =>
    setKitchenStatus(ids, status).catch((e) => setErr(errorMessage(e)));

  const bump = (t: Ticket) =>
    update(
      t.items.filter((i) => i.kitchen_status === 'queued' || i.kitchen_status === 'cooking').map((i) => i.id),
      'served',
    );

  return (
    <>
      <header className="topbar kds-topbar">
        {onMenu && (
          <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
            <IconMenu size={20} />
          </button>
        )}
        <div className="topbar-title">
          <h1>จอครัว (KDS)</h1>
          <span className="kds-count num">{tickets.length} บิลค้าง</span>
        </div>
        <div className="topbar-actions">
          <button
            className="icon-btn"
            onClick={toggleSound}
            title={muted ? 'ปิดเสียงเตือนอยู่ — กดเพื่อเปิด' : 'เปิดเสียงเตือนออเดอร์เข้า'}
            aria-label={muted ? 'เปิดเสียงเตือน' : 'ปิดเสียงเตือน'}
          >
            {muted ? <IconVolumeOff size={18} /> : <IconVolume size={18} />}
          </button>
          <span className="kds-clock num hide-narrow">
            <IconClock size={15} />
            {clockFmt.format(new Date(now))}
          </span>
          <span className={`dot ${hub.conn}`} />
          <span className="staff-tag hide-narrow">
            {hub.staff?.name}
            {hub.staff && ` · ${ROLE_LABELS[hub.staff.role]}`}
          </span>
          <button className="btn-outline sm" onClick={logout}>
            <IconLogout size={16} />
            <span>ออก</span>
          </button>
        </div>
      </header>

      <div className="kds-toolbar">
        <span className="kds-toolbar-label">สถานี:</span>
        <nav className="chips" aria-label="เลือกสถานีครัว">
          {available.map((s) => (
            <button key={s} className={`chip ${stations.includes(s) ? 'active' : ''}`} onClick={() => toggleStation(s)}>
              {stationLabel(s)}
            </button>
          ))}
        </nav>
        {!muted && !audioUnlocked && (
          <button type="button" className="btn-primary sm" onClick={enableAudio}>
            <IconVolume size={15} />
            <span>แตะเพื่อเปิดเสียงเตือน</span>
          </button>
        )}
      </div>

      <main className="kds-grid">
        {tickets.length === 0 && (
          <div className="empty-card kds-empty">
            <IconCheck size={32} />
            <p>ไม่มีออเดอร์ค้างในสถานีที่เลือก</p>
          </div>
        )}
        {tickets.map((t) => {
          const e = elapsed(t.sent_at, now);
          return (
            <article key={t.key} className={`ticket-card ${e.level}`}>
              <header className="ticket-head">
                <div className="ticket-title">
                  <strong>{t.table_label ? `โต๊ะ ${t.table_label}` : 'กลับบ้าน'}</strong>
                  <span className="muted">#{t.order_no}</span>
                  {stations.length > 1 && <span className="station-pill">{stationLabel(t.station)}</span>}
                </div>
                <span className="ticket-timer num">{e.text}</span>
              </header>
              <ul className="ticket-items">
                {t.items.map((i) => {
                  const next = NEXT[i.kitchen_status];
                  return (
                    <li key={i.id} className={i.kitchen_status}>
                      <button
                        type="button"
                        className="ticket-item-btn"
                        disabled={!next}
                        onClick={() => next && update([i.id], next)}
                      >
                        <span className="t-qty num">{i.qty}×</span>
                        <span className="t-name">
                          <span>{i.name_th}</span>
                          {i.modifiers.map((m) => (
                            <small key={m.name}>+ {m.name}</small>
                          ))}
                          {i.note && <small className="t-note">* {i.note}</small>}
                        </span>
                        <span className={`badge ${i.kitchen_status}`}>{ITEM_STATE_LABEL[i.kitchen_status]}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="ticket-foot">
                <button className="btn-primary full" onClick={() => bump(t)}>
                  <IconCheck size={18} />
                  <span>เสร็จทั้งหมด</span>
                </button>
              </div>
            </article>
          );
        })}
      </main>

      <Toast message={err} onDone={() => setErr(null)} />
    </>
  );
}
