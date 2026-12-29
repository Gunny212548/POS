import { useEffect } from 'react';
import { ROLE_LABELS, type Role, type Staff } from '@pos/shared';
import {
  IconBox,
  IconChart,
  IconGrid,
  IconKitchen,
  IconLogout,
  IconReceipt,
  IconSettings,
  IconUsers,
  IconUtensils,
  IconWallet,
  IconX,
} from './Icons.tsx';

export type NavTab =
  'tables' | 'kds' | 'shift' | 'history' | 'availability' | 'inventory' | 'reports' | 'staff' | 'settings';

interface NavActions {
  active: NavTab;
  storeName?: string;
  storeLogo?: string;
  staff: Staff;
  shiftOpen: boolean;
  sessionExpiresAtMs?: number | null;
  onNavigate: (tab: NavTab) => void;
  onLogout: () => void;
}

function formatExpiryTime(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
}

interface DrawerProps extends NavActions {
  open: boolean;
  onClose: () => void;
}

const ALL_ITEMS: {
  id: NavTab;
  label: string;
  short: string;
  Icon: typeof IconGrid;
  roles?: Role[];
  mobilePrimary?: boolean;
}[] = [
  { id: 'tables', label: 'ผังโต๊ะ', short: 'โต๊ะ', Icon: IconGrid, mobilePrimary: true },
  { id: 'kds', label: 'จอครัว (KDS)', short: 'ครัว', Icon: IconKitchen, roles: ['owner', 'manager'] },
  {
    id: 'shift',
    label: 'กะ / ลิ้นชักเงิน',
    short: 'กะเงิน',
    Icon: IconWallet,
    roles: ['owner', 'manager', 'cashier'],
    mobilePrimary: true,
  },
  {
    id: 'history',
    label: 'ประวัติบิล / คืนเงิน',
    short: 'บิลเก่า',
    Icon: IconReceipt,
    roles: ['owner', 'manager', 'cashier'],
    mobilePrimary: true,
  },
  {
    id: 'availability',
    label: 'จัดการเมนูอาหาร',
    short: 'เมนู',
    Icon: IconUtensils,
    roles: ['owner', 'manager', 'cashier'],
    mobilePrimary: true,
  },
  { id: 'inventory', label: 'สต็อก / สูตรอาหาร', short: 'สต็อก', Icon: IconBox, roles: ['owner', 'manager'] },
  { id: 'reports', label: 'Dashboard / สรุปยอดทั้งหมด', short: 'Dashboard', Icon: IconChart, roles: ['owner', 'manager'] },
  { id: 'staff', label: 'จัดการพนักงาน', short: 'พนักงาน', Icon: IconUsers, roles: ['owner', 'manager'] },
  { id: 'settings', label: 'ตั้งค่าร้าน / เครื่องพิมพ์', short: 'ตั้งค่า', Icon: IconSettings, roles: ['owner', 'manager'] },
];

function navItemsFor(role: Role) {
  return ALL_ITEMS.filter((item) => !item.roles || item.roles.includes(role));
}

export function NavRail(props: NavActions) {
  const items = navItemsFor(props.staff.role);

  return (
    <aside className="nav-rail" aria-label="แถบนำทางหลัก">
      <div className="rail-brand" title={props.storeName ?? 'POS'}>
        {props.storeLogo ? (
          <img className="brand-logo" src={props.storeLogo} alt={props.storeName ?? 'POS'} />
        ) : (
          <span className="brand-mark" aria-hidden="true">
            <span className="bm-a" />
            <span className="bm-b" />
            <span className="bm-c" />
          </span>
        )}
      </div>
      <nav className="rail-items">
        {items.map(({ id, label, short, Icon }) => (
          <button
            key={id}
            className={`rail-item ${props.active === id ? 'active' : ''}`}
            onClick={() => props.onNavigate(id)}
            title={label}
          >
            <span className="rail-icon-wrap">
              <Icon size={20} />
              {id === 'shift' && <span className={`mini-dot ${props.shiftOpen ? 'on' : 'off'}`} />}
            </span>
            <span>{short}</span>
          </button>
        ))}
      </nav>
      <div className="rail-footer">
        <div
          className="rail-avatar"
          title={(() => {
            const exp = formatExpiryTime(props.sessionExpiresAtMs);
            return `${props.staff.name} (${ROLE_LABELS[props.staff.role]})${exp ? ` · หมดอายุ ${exp}` : ''}`;
          })()}
        >
          {props.staff.name.slice(0, 1)}
        </div>
        <button className="rail-logout" onClick={props.onLogout} title="ออกจากระบบ" aria-label="ออกจากระบบ">
          <IconLogout size={19} />
        </button>
      </div>
    </aside>
  );
}

export function BottomNav(props: Pick<NavActions, 'active' | 'staff' | 'shiftOpen' | 'onNavigate'>) {
  const items = navItemsFor(props.staff.role).filter((i) => i.mobilePrimary);

  return (
    <nav className="bottom-nav" aria-label="เมนูหลักด้านล่าง">
      {items.map(({ id, short, Icon }) => (
        <button
          key={id}
          className={`bnav-item ${props.active === id ? 'active' : ''}`}
          onClick={() => props.onNavigate(id)}
        >
          <span className="rail-icon-wrap">
            <Icon size={20} />
            {id === 'shift' && <span className={`mini-dot ${props.shiftOpen ? 'on' : 'off'}`} />}
          </span>
          <span>{short}</span>
        </button>
      ))}
    </nav>
  );
}

export function Sidebar(props: DrawerProps) {
  const { open, onClose } = props;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const items = navItemsFor(props.staff.role);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <nav className="drawer" onClick={(e) => e.stopPropagation()} aria-label="เมนูนำทาง">
        <div className="drawer-head">
          <div className="drawer-brand">
            {props.storeLogo ? (
              <img className="brand-logo sm" src={props.storeLogo} alt={props.storeName ?? 'POS'} />
            ) : (
              <span className="brand-mark sm" aria-hidden="true">
                <span className="bm-a" />
                <span className="bm-b" />
                <span className="bm-c" />
              </span>
            )}
            <div>
              <strong>{props.storeName ?? 'POS'}</strong>
              <small>ระบบขายหน้าร้าน</small>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="ปิดเมนู">
            <IconX size={18} />
          </button>
        </div>

        <div className="drawer-list">
          {items.map(({ id, label, Icon }) => (
            <button
              key={id}
              className={`drawer-item ${props.active === id ? 'active' : ''}`}
              onClick={() => {
                onClose();
                props.onNavigate(id);
              }}
            >
              <Icon size={19} />
              <span>{label}</span>
              {id === 'shift' && (
                <span className={`pill-xs ${props.shiftOpen ? 'ok' : 'warn'}`}>{props.shiftOpen ? 'เปิดอยู่' : 'ปิด'}</span>
              )}
            </button>
          ))}
        </div>

        <div className="drawer-foot">
          <div className="drawer-user">
            <div className="rail-avatar">{props.staff.name.slice(0, 1)}</div>
            <div>
              <b>{props.staff.name}</b>
              <small>
                {ROLE_LABELS[props.staff.role]}
                {(() => {
                  const exp = formatExpiryTime(props.sessionExpiresAtMs);
                  return exp ? ` · หมดอายุ ${exp}` : '';
                })()}
              </small>
            </div>
          </div>
          <button
            className="drawer-item danger-text"
            onClick={() => {
              onClose();
              props.onLogout();
            }}
          >
            <IconLogout size={18} />
            <span>ออกจากระบบ</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
