import { useCallback, useEffect, useState } from 'react';
import type { Role } from '@pos/shared';
import {
  clearHubError,
  clearPreBill,
  clearReceipt,
  clearRemappedOrder,
  clearSyncNotice,
  errorMessage,
  logout,
  printPreBill,
  printReceipt,
  reconnectNow,
  renewSession,
  reprintReceipt,
  useHub,
  type ConnStatus,
} from './hub.ts';
import { Login } from './screens/Login.tsx';
import { Tables } from './screens/Tables.tsx';
import { Order } from './screens/Order.tsx';
import { Kds } from './screens/Kds.tsx';
import { Shift } from './screens/Shift.tsx';
import { MenuAvailability } from './screens/MenuAvailability.tsx';
import { History } from './screens/History.tsx';
import { StaffScreen } from './screens/Staff.tsx';
import { Settings } from './screens/Settings.tsx';
import { Reports } from './screens/Reports.tsx';
import { Inventory } from './screens/Inventory.tsx';
import { BottomNav, NavRail, Sidebar, type NavTab } from './Sidebar.tsx';
import { ReceiptModal } from './ReceiptModal.tsx';
import { PreBillModal } from './PreBillModal.tsx';
import { OfflineQueueSheet } from './OfflineQueueSheet.tsx';
import { Toast } from './Toast.tsx';

type Screen =
  | { name: 'tables' }
  | { name: 'order'; id: string }
  | { name: 'kds' }
  | { name: 'shift' }
  | { name: 'history' }
  | { name: 'availability' }
  | { name: 'inventory' }
  | { name: 'reports' }
  | { name: 'staff' }
  | { name: 'settings' };

const BANNER: Partial<Record<ConnStatus, string>> = {
  connecting: 'กำลังเชื่อมต่อกับเซิร์ฟเวอร์หน้าร้าน (Hub)…',
  offline: 'ขาดการเชื่อมต่อกับ Hub — กำลังเชื่อมต่อใหม่อัตโนมัติ',
};

function screenToPath(s: Screen): string {
  switch (s.name) {
    case 'tables':
      return '/tables';
    case 'order':
      return `/order/${encodeURIComponent(s.id)}`;
    case 'kds':
      return '/kitchen';
    case 'shift':
      return '/shift';
    case 'history':
      return '/history';
    case 'availability':
      return '/menu';
    case 'inventory':
      return '/inventory';
    case 'reports':
      return '/reports';
    case 'staff':
      return '/staff';
    case 'settings':
      return '/settings';
  }
}

function parsePath(pathname: string): Screen {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/tables') return { name: 'tables' };
  if (clean === '/kitchen' || clean === '/kds') return { name: 'kds' };
  if (clean === '/shift') return { name: 'shift' };
  if (clean === '/history') return { name: 'history' };
  if (clean === '/menu') return { name: 'availability' };
  if (clean === '/inventory') return { name: 'inventory' };
  if (clean === '/reports') return { name: 'reports' };
  if (clean === '/staff') return { name: 'staff' };
  if (clean === '/settings') return { name: 'settings' };
  const orderMatch = /^\/order\/([^/]+)$/.exec(clean);
  if (orderMatch) {
    try {
      return { name: 'order', id: decodeURIComponent(orderMatch[1]!) };
    } catch {
      return { name: 'tables' };
    }
  }
  return { name: 'tables' };
}

const ALLOWED_SCREENS_BY_ROLE: Record<Role, readonly Screen['name'][]> = {
  owner: ['tables', 'order', 'kds', 'shift', 'history', 'availability', 'inventory', 'reports', 'staff', 'settings'],
  manager: ['tables', 'order', 'kds', 'shift', 'history', 'availability', 'inventory', 'reports', 'staff', 'settings'],
  cashier: ['tables', 'order', 'shift', 'history', 'availability'],
  employee: ['tables', 'order'],
  kitchen: ['kds'],
};

function enforceRoleScreen(screen: Screen, role: Role): Screen {
  if (role === 'kitchen') return { name: 'kds' };
  const allowed = ALLOWED_SCREENS_BY_ROLE[role];
  return allowed && allowed.includes(screen.name) ? screen : { name: 'tables' };
}

const SESSION_WARN_MS = 15 * 60_000;

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
}

export function App() {
  const hub = useHub();
  const [rawScreen, setRawScreen] = useState<Screen>(() => parsePath(location.pathname));
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [reprinting, setReprinting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [renewOpen, setRenewOpen] = useState(false);
  const [renewPassword, setRenewPassword] = useState('');
  const [renewBusy, setRenewBusy] = useState(false);
  const [renewErr, setRenewErr] = useState<string | null>(null);
  const [offlineSheetOpen, setOfflineSheetOpen] = useState(false);

  useEffect(() => {
    if (!hub.staff || hub.sessionExpiresAtMs === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [hub.staff, hub.sessionExpiresAtMs]);

  const navigate = useCallback((next: Screen, replace = false) => {
    setRawScreen(next);
    const target = screenToPath(next);
    if (location.pathname !== target) {
      if (replace) history.replaceState(null, '', target);
      else history.pushState(null, '', target);
    }
  }, []);

  useEffect(() => {
    const onPop = () => setRawScreen(parsePath(location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const role = hub.staff?.role;
  const screen: Screen = role ? enforceRoleScreen(rawScreen, role) : rawScreen;

  useEffect(() => {
    if (!role) return;
    const expected = screenToPath(screen);
    if (location.pathname !== expected) {
      history.replaceState(null, '', expected);
    }
  }, [role, screen]);

  useEffect(() => {
    if (!hub.lastRemappedOrder) return;
    if (screen.name === 'order' && screen.id === hub.lastRemappedOrder.from) {
      navigate({ name: 'order', id: hub.lastRemappedOrder.to }, true);
    }
    clearRemappedOrder();
  }, [hub.lastRemappedOrder, screen, navigate]);

  if (!hub.staff) return <Login hub={hub} />;

  const remainingMs = hub.sessionExpiresAtMs !== null ? hub.sessionExpiresAtMs - nowMs : null;
  const showExpiryWarn = remainingMs !== null && remainingMs > 0 && remainingMs <= SESSION_WARN_MS;
  const remainingMins = remainingMs !== null ? Math.max(1, Math.ceil(remainingMs / 60_000)) : 0;

  const submitRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewPassword || renewBusy) return;
    setRenewBusy(true);
    setRenewErr(null);
    try {
      await renewSession(renewPassword);
      setRenewOpen(false);
      setRenewPassword('');
      setInfo('ต่ออายุเซสชันเรียบร้อยแล้ว');
    } catch (e) {
      setRenewErr(errorMessage(e));
    } finally {
      setRenewBusy(false);
    }
  };

  const sessionWarnBanner = showExpiryWarn && hub.sessionExpiresAtMs !== null && (
    <div className="banner session-warn" role="status">
      <span>
        เซสชันจะหมดอายุในอีก {remainingMins} นาที (เวลา {formatClock(hub.sessionExpiresAtMs)})
      </span>
      <button
        type="button"
        className="btn-primary sm"
        onClick={() => {
          setRenewErr(null);
          setRenewPassword('');
          setRenewOpen(true);
        }}
      >
        ต่ออายุเซสชัน
      </button>
    </div>
  );

  const renewSheet = renewOpen && (
    <div className="sheet-backdrop" onClick={() => !renewBusy && setRenewOpen(false)}>
      <form className="sheet" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void submitRenew(e)}>
        <div className="sheet-handle" />
        <div className="sheet-title">
          <b>ต่ออายุเซสชันการใช้งาน</b>
          <small className="muted">
            กรอกรหัสผ่านของ {hub.staff.name} ({hub.staff.username}) เพื่อรับ Cookie ใหม่โดยไม่หลุดจากหน้านี้
          </small>
        </div>
        <label className="field">
          <span>รหัสผ่าน</span>
          <input
            type="password"
            placeholder="กรอกรหัสผ่านเพื่อยืนยัน"
            value={renewPassword}
            onChange={(e) => setRenewPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus
          />
        </label>
        {renewErr && (
          <div className="alert-error" role="alert">
            {renewErr}
          </div>
        )}
        <div className="row wrap-row">
          <button type="button" className="btn-outline" disabled={renewBusy} onClick={() => setRenewOpen(false)}>
            ยกเลิก
          </button>
          <button type="submit" className="btn-primary" disabled={renewBusy || !renewPassword}>
            {renewBusy ? 'กำลังยืนยัน…' : 'ยืนยันต่ออายุ'}
          </button>
        </div>
      </form>
    </div>
  );

  const failedCount = hub.failedOfflineQueue.length;
  const banner =
    hub.conn === 'offline'
      ? hub.offlineQueueCount > 0
        ? `โหมดออฟไลน์สำรอง — ยังสั่งอาหารต่อได้ (รอซิงก์ ${hub.offlineQueueCount} รายการ)`
        : 'ขาดการเชื่อมต่อกับ Hub — โหมดออฟไลน์สำรองยังรับออเดอร์ต่อได้'
      : hub.offlineQueueCount > 0
        ? `กำลังซิงก์คำสั่งออฟไลน์ ${hub.offlineQueueCount} รายการขึ้น Hub…`
        : failedCount > 0
          ? `มีคำสั่งออฟไลน์ซิงก์ไม่สำเร็จ ${failedCount} รายการ`
          : BANNER[hub.conn];

  const connBannerEl = banner && (
    <div
      className={`banner ${failedCount > 0 && hub.conn === 'ready' ? 'banner-danger' : 'banner-offline'}`}
      role="status"
    >
      <span className="banner-text">
        <span className={`dot ${hub.conn}`} />
        {banner}
      </span>
      <span className="banner-actions">
        {(hub.offlineQueueCount > 0 || failedCount > 0) && (
          <button type="button" className="btn-outline sm" onClick={() => setOfflineSheetOpen(true)}>
            ดูคิว ({hub.offlineQueueCount + failedCount})
          </button>
        )}
        {hub.conn === 'offline' && (
          <button type="button" className="btn-primary sm" onClick={reconnectNow}>
            เชื่อมต่อใหม่
          </button>
        )}
      </span>
    </div>
  );

  // Kitchen role is strictly locked to /kitchen — no floor navigation.
  if (hub.staff.role === 'kitchen') {
    return (
      <div className="app-shell">
        <div className="screen">
          {connBannerEl}
          {sessionWarnBanner}
          <Kds hub={hub} />
        </div>
        {offlineSheetOpen && <OfflineQueueSheet hub={hub} onClose={() => setOfflineSheetOpen(false)} />}
        {renewSheet}
        <Toast
          message={err ?? hub.hubError ?? info ?? hub.syncNotice}
          onDone={() => {
            setErr(null);
            setInfo(null);
            if (hub.hubError) clearHubError();
            if (hub.syncNotice) clearSyncNotice();
          }}
        />
      </div>
    );
  }

  const onMenu = () => setSidebarOpen(true);
  const onNavTab = (tab: NavTab) => navigate({ name: tab });
  const activeNav: NavTab = screen.name === 'order' ? 'tables' : screen.name;
  const showBottomNav = screen.name !== 'order' && hub.staff.role !== 'employee';

  const handlePrintOriginalReceipt = async () => {
    if (!hub.lastReceipt) return;
    setReprinting(true);
    try {
      await printReceipt(hub.lastReceipt.order_id);
      setInfo('ส่งใบเสร็จไปที่เครื่องพิมพ์แล้ว');
      clearReceipt();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setReprinting(false);
    }
  };

  const handleReprint = async () => {
    if (!hub.lastReceipt) return;
    setReprinting(true);
    try {
      await reprintReceipt(hub.lastReceipt.order_id);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setReprinting(false);
    }
  };

  const handleReprintPreBill = async () => {
    if (!hub.lastPreBill) return;
    setReprinting(true);
    try {
      await printPreBill(hub.lastPreBill.order_id);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setReprinting(false);
    }
  };

  const storeLogo = hub.storeInfo?.store_logo || '/logo.png';
  const navProps = {
    active: activeNav,
    storeName: hub.storeInfo?.store_name,
    storeLogo,
    staff: hub.staff,
    shiftOpen: hub.shiftOpen,
    sessionExpiresAtMs: hub.sessionExpiresAtMs,
    onNavigate: onNavTab,
    onLogout: logout,
  };

  return (
    <div className="app-shell">
      <NavRail {...navProps} />
      <div className={`screen ${showBottomNav ? 'has-bnav' : ''}`}>
        {connBannerEl}
        {sessionWarnBanner}
        {screen.name === 'kds' ? (
          <Kds hub={hub} onMenu={onMenu} />
        ) : screen.name === 'order' ? (
          <Order
            hub={hub}
            orderId={screen.id}
            onBack={() => navigate({ name: 'tables' })}
            onOpenOrder={(id) => navigate({ name: 'order', id })}
            onGoShift={() => navigate({ name: 'shift' })}
            onMenu={onMenu}
          />
        ) : screen.name === 'shift' ? (
          <Shift hub={hub} onMenu={onMenu} />
        ) : screen.name === 'history' ? (
          <History hub={hub} onMenu={onMenu} />
        ) : screen.name === 'availability' ? (
          <MenuAvailability hub={hub} onMenu={onMenu} />
        ) : screen.name === 'inventory' ? (
          <Inventory hub={hub} onMenu={onMenu} />
        ) : screen.name === 'reports' ? (
          <Reports hub={hub} onMenu={onMenu} />
        ) : screen.name === 'staff' ? (
          <StaffScreen hub={hub} onMenu={onMenu} />
        ) : screen.name === 'settings' ? (
          <Settings hub={hub} onMenu={onMenu} />
        ) : (
          <Tables
            hub={hub}
            onOpen={(id) => navigate({ name: 'order', id })}
            onGoShift={() => navigate({ name: 'shift' })}
            onMenu={onMenu}
          />
        )}
      </div>
      {showBottomNav && (
        <BottomNav active={activeNav} staff={hub.staff} shiftOpen={hub.shiftOpen} onNavigate={onNavTab} />
      )}
      <Sidebar {...navProps} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      {hub.lastReceipt && (
        <ReceiptModal
          receipt={hub.lastReceipt}
          printed={hub.lastReceiptPrinted}
          storeLogo={hub.storeInfo?.store_logo || undefined}
          template={hub.storeInfo?.receipt_template}
          onPrintOriginal={() => void handlePrintOriginalReceipt()}
          onReprint={() => void handleReprint()}
          onClose={clearReceipt}
          busy={reprinting}
        />
      )}
      {hub.lastPreBill && (
        <PreBillModal
          prebill={hub.lastPreBill}
          storeLogo={hub.storeInfo?.store_logo || undefined}
          onReprint={() => void handleReprintPreBill()}
          onClose={clearPreBill}
          busy={reprinting}
        />
      )}
      {offlineSheetOpen && <OfflineQueueSheet hub={hub} onClose={() => setOfflineSheetOpen(false)} />}
      {renewSheet}
      <Toast
        message={err ?? hub.hubError ?? info ?? hub.syncNotice}
        onDone={() => {
          setErr(null);
          setInfo(null);
          if (hub.hubError) clearHubError();
          if (hub.syncNotice) clearSyncNotice();
        }}
      />
    </div>
  );
}
