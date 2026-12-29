import { useSyncExternalStore } from 'react';
import {
  computeTotals,
  lineTotal,
  ticketIsActive,
  ulid,
  type ActiveSessionInfo,
  type ClientFrame,
  type DiningTable,
  type DiscountKind,
  type DiscoveredPrinter,
  type FullTaxCustomer,
  type InventorySnapshot,
  type MenuCategory,
  type MenuItem,
  type MenuModifier,
  type ModifierInput,
  type OrderHistoryEntry,
  type OrderItemView,
  type OrderView,
  type PaymentMethod,
  type PreBillView,
  type ReceiptView,
  type Role,
  type SalesReport,
  type ServerFrame,
  type ShiftView,
  type Staff,
  type StaffMember,
  type StoreInfo,
  type StoreSettings,
  type SystemStatus,
  type TableState,
  type Ticket,
  type VerifiedMode,
  type ZReport,
} from '@pos/shared';
import {
  applyOfflineQueueToSnapshot,
  cancelLocalItem,
  cancelLocalOrder,
  clearFailedOfflineQueue,
  clearOfflineQueue,
  clearOfflineSnapshot,
  enqueueOffline,
  loadFailedOfflineQueue,
  loadOfflineQueue,
  loadOfflineSnapshot,
  recordFailedOffline,
  removeFailedOffline,
  removeOfflineByKey,
  saveOfflineQueue,
  saveOfflineSnapshot,
  type FailedOfflineEntry,
  type OfflineCommandFrame,
  type OfflineQueueEntry,
  type OfflineSnapshotCache,
} from './offline-queue.ts';

export type ConnStatus = 'connecting' | 'offline' | 'unauthenticated' | 'ready';

export interface HubState {
  conn: ConnStatus;
  staff: Staff | null;
  loginError: string | null;
  loggingIn: boolean;
  sessionExpiresAtMs: number | null;
  storeInfo: StoreInfo | null;
  storeSettings: StoreSettings | null;
  systemStatus: SystemStatus | null;
  activeSessions: ActiveSessionInfo[];
  discoveredPrinters: DiscoveredPrinter[] | null;
  discoveringPrinters: boolean;
  lastPrinterTest: { id: number; station: string; ok: boolean; message: string } | null;
  offlineQueue: OfflineQueueEntry[];
  offlineQueueCount: number;
  failedOfflineQueue: FailedOfflineEntry[];
  offlineCachedAt: string | null;
  syncNotice: string | null;
  hubError: string | null;
  lastRemappedOrder: { from: string; to: string } | null;
  staffList: StaffMember[];
  historyDay: string;
  historyEntries: OrderHistoryEntry[];
  salesReport: SalesReport | null;
  inventory: InventorySnapshot | null;
  categories: MenuCategory[];
  menu: MenuItem[];
  modifiers: MenuModifier[];
  availability: Record<string, boolean>;
  tables: DiningTable[];
  tableState: Record<string, TableState>;
  orders: Record<string, OrderView>;
  tickets: Record<string, Ticket>;
  activeShift: ShiftView | null;
  shiftOpen: boolean;
  lastReceipt: ReceiptView | null;
  lastReceiptPrinted: boolean;
  lastPreBill: PreBillView | null;
  lastZReport: ZReport | null;
}

type Command = Exclude<
  ClientFrame,
  {
    type:
      | 'auth.cookie'
      | 'auth.login'
      | 'auth.token'
      | 'auth.logout'
      | 'kds.subscribe'
      | 'settings.get'
      | 'staff.list'
      | 'history.list'
      | 'report.sales'
      | 'inventory.get'
      | 'system.status'
      | 'sessions.list'
      | 'printer.test'
      | 'ping';
  }
>;
type CommandInput = { [K in Command['type']]: Omit<Extract<Command, { type: K }>, 'idempotency_key'> }[Command['type']];

const TERMINAL_KEY = 'pos.terminal_id';
const LEGACY_TOKEN_KEY = 'pos.token';
const SESSION_EXPIRES_AT_KEY = 'pos.token_expires_at';
const USERNAME_KEY = 'pos.username';
const SESSION_EXPIRED_MESSAGE = 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่';

function storage(get: () => string | null, set: () => void): string | null {
  try {
    const v = get();
    if (v !== null) return v;
    set();
    return get();
  } catch {
    return null;
  }
}

const terminalId =
  storage(
    () => localStorage.getItem(TERMINAL_KEY),
    () => localStorage.setItem(TERMINAL_KEY, ulid()),
  ) ?? ulid();

// Session tokens live strictly in the HttpOnly `pos_session` cookie (never in JS/localStorage).
// We store only the non-secret client-domain expiry timestamp for offline / iPad wake-up checks.
let localExpiresAtMs: number | null = null;
let expiredBeforeLoad = false;
try {
  localStorage.removeItem(LEGACY_TOKEN_KEY);
  const rawExp = localStorage.getItem(SESSION_EXPIRES_AT_KEY);
  if (rawExp !== null) {
    const parsed = Number(rawExp);
    if (Number.isFinite(parsed)) {
      if (Date.now() >= parsed) {
        expiredBeforeLoad = true;
        localStorage.removeItem(SESSION_EXPIRES_AT_KEY);
      } else {
        localExpiresAtMs = parsed;
      }
    } else {
      localStorage.removeItem(SESSION_EXPIRES_AT_KEY);
    }
  }
} catch {
  // private mode etc.
}

export function rememberedUsername(): string {
  try {
    return localStorage.getItem(USERNAME_KEY) ?? '';
  } catch {
    return '';
  }
}

const initialQueue = loadOfflineQueue();
const initialFailed = loadFailedOfflineQueue();
const initialSnapshot =
  localExpiresAtMs !== null && Date.now() < localExpiresAtMs ? loadOfflineSnapshot(Date.now()) : null;
const initialHydrated = initialSnapshot !== null ? applyOfflineQueueToSnapshot(initialSnapshot, initialQueue) : null;

let state: HubState = {
  conn: 'connecting',
  staff: initialSnapshot?.staff ?? null,
  loginError: null,
  loggingIn: false,
  sessionExpiresAtMs: localExpiresAtMs,
  storeInfo: initialSnapshot?.storeInfo ?? null,
  storeSettings: null,
  systemStatus: null,
  activeSessions: [],
  discoveredPrinters: null,
  discoveringPrinters: false,
  lastPrinterTest: null,
  offlineQueue: initialQueue,
  offlineQueueCount: initialQueue.length,
  failedOfflineQueue: initialFailed,
  offlineCachedAt: initialSnapshot?.saved_at ?? null,
  syncNotice: null,
  hubError: null,
  lastRemappedOrder: null,
  staffList: [],
  historyDay: '',
  historyEntries: [],
  salesReport: null,
  inventory: null,
  categories: initialSnapshot?.categories ?? [],
  menu: initialSnapshot?.menu ?? [],
  modifiers: initialSnapshot?.modifiers ?? [],
  availability: initialSnapshot?.availability ?? {},
  tables: initialSnapshot?.tables ?? [],
  tableState: initialHydrated?.tableState ?? {},
  orders: initialHydrated?.orders ?? {},
  tickets: {},
  activeShift: initialSnapshot?.activeShift ?? null,
  shiftOpen: initialSnapshot?.shiftOpen ?? initialSnapshot?.activeShift != null,
  lastReceipt: null,
  lastReceiptPrinted: true,
  lastPreBill: null,
  lastZReport: null,
};

const listeners = new Set<() => void>();
function set(patch: Partial<HubState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

const PING_INTERVAL_MS = 10_000;
const PONG_TIMEOUT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 5_000;

let ws: WebSocket | null = null;
let retries = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let pongTimer: ReturnType<typeof setTimeout> | null = null;
let snapshotSaveTimer: ReturnType<typeof setTimeout> | null = null;
let suppressReconnect = false;
let kdsStations: string[] | null = null;
let sessionExpiryTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<
  string,
  {
    resolve: (orderId: string) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    fallbackInput?: CommandInput;
  }
>();

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (pongTimer !== null) {
    clearTimeout(pongTimer);
    pongTimer = null;
  }
}

function startHeartbeat(socket: WebSocket): void {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws !== socket || socket.readyState !== WebSocket.OPEN) {
      stopHeartbeat();
      return;
    }
    if (pongTimer !== null) return;
    try {
      socket.send(JSON.stringify({ type: 'ping' }));
    } catch {
      socket.close();
      return;
    }
    pongTimer = setTimeout(() => {
      pongTimer = null;
      if (ws === socket) {
        // Zombie / half-open Wi-Fi socket detected; drop immediately into offline mode & reconnect.
        socket.close();
      }
    }, PONG_TIMEOUT_MS);
  }, PING_INTERVAL_MS);
}

function schedulePersistSnapshot(): void {
  if (!state.staff || localExpiresAtMs === null || Date.now() >= localExpiresAtMs) return;
  if (snapshotSaveTimer !== null) return;
  snapshotSaveTimer = setTimeout(() => {
    snapshotSaveTimer = null;
    if (!state.staff || localExpiresAtMs === null || Date.now() >= localExpiresAtMs) return;
    // Persist only server-backed orders (exclude local-* optimistic orders; those are re-applied from offlineQueue).
    const serverOrders: Record<string, OrderView> = {};
    for (const [id, o] of Object.entries(state.orders)) {
      if (!id.startsWith('local-')) serverOrders[id] = o;
    }
    const serverTableState: Record<string, TableState> = {};
    for (const [tid, ts] of Object.entries(state.tableState)) {
      if (ts.order_id && ts.order_id.startsWith('local-')) {
        serverTableState[tid] = { table_id: tid, status: 'free', order_id: null };
      } else {
        serverTableState[tid] = ts;
      }
    }
    const snap: OfflineSnapshotCache = {
      version: 1,
      saved_at: new Date().toISOString(),
      expires_at_ms: localExpiresAtMs,
      staff: state.staff,
      storeInfo: state.storeInfo,
      categories: state.categories,
      menu: state.menu,
      modifiers: state.modifiers,
      availability: state.availability,
      tables: state.tables,
      tableState: serverTableState,
      orders: serverOrders,
      activeShift: state.activeShift,
      shiftOpen: state.shiftOpen,
    };
    saveOfflineSnapshot(snap);
    set({ offlineCachedAt: snap.saved_at });
  }, 200);
}

function clearSessionExpiryTimer(): void {
  if (sessionExpiryTimer !== null) {
    clearTimeout(sessionExpiryTimer);
    sessionExpiryTimer = null;
  }
}

function clearCookieOnHub(): void {
  void fetch(`${hubHttpBase()}/api/auth/logout`, {
    method: 'POST',
    credentials: 'same-origin',
  }).catch(() => {
    // Hub may be offline; browser Max-Age and server TTL still enforce expiry.
  });
}

function expireSessionLocally(): void {
  if (!state.staff && localExpiresAtMs === null) return;
  const hadLiveSocket = ws?.readyState === WebSocket.OPEN;
  if (hadLiveSocket) {
    sendRaw({ type: 'auth.logout' });
  }
  clearCookieOnHub();
  clearSessionState(SESSION_EXPIRED_MESSAGE, hadLiveSocket ? 'unauthenticated' : 'offline');
  if (ws) {
    suppressReconnect = true;
    ws.close();
  }
}

function scheduleSessionExpiry(expiresInMs: number): void {
  clearSessionExpiryTimer();
  const remaining = Math.max(0, expiresInMs);
  localExpiresAtMs = Date.now() + remaining;
  set({ sessionExpiresAtMs: localExpiresAtMs });
  try {
    localStorage.setItem(SESSION_EXPIRES_AT_KEY, String(localExpiresAtMs));
  } catch {
    // ignore
  }
  if (remaining <= 0) {
    expireSessionLocally();
    return;
  }
  sessionExpiryTimer = setTimeout(expireSessionLocally, remaining);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (localExpiresAtMs !== null && Date.now() >= localExpiresAtMs) {
      expireSessionLocally();
      return;
    }
    if (!suppressReconnect && (!ws || ws.readyState !== WebSocket.OPEN)) {
      reconnectNow();
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (!suppressReconnect && (!ws || ws.readyState !== WebSocket.OPEN)) {
      reconnectNow();
    }
  });
}

if (localExpiresAtMs !== null && Date.now() < localExpiresAtMs && initialSnapshot !== null) {
  scheduleSessionExpiry(localExpiresAtMs - Date.now());
}

function hubUrl(): string {
  const env = import.meta.env.VITE_HUB_WS as string | undefined;
  if (env) return env;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

export function hubHttpBase(): string {
  const env = import.meta.env.VITE_HUB_WS as string | undefined;
  if (env)
    return env
      .replace(/^ws(s?):/, 'http$1:')
      .replace(/\/ws\/?$/, '')
      .replace(/\/$/, '');
  return '';
}

let replaying = false;

async function replayOfflineQueue(staffId: string): Promise<void> {
  if (replaying) return;
  const allEntries = loadOfflineQueue();
  if (allEntries.length === 0) return;
  // Never replay offline commands queued by a different user on a shared terminal.
  const initial = allEntries.filter((e) => e.staff_id === staffId);
  if (initial.length !== allEntries.length) {
    saveOfflineQueue(initial);
    set({ offlineQueue: initial, offlineQueueCount: initial.length });
  }
  if (initial.length === 0) return;
  replaying = true;
  const orderIdMap = new Map<string, string>();
  let synced = 0;
  let failed = 0;
  try {
    for (const entry of initial) {
      if (!ws || ws.readyState !== WebSocket.OPEN) break;
      const frame = remapOfflineFrame(entry.frame, orderIdMap);
      try {
        const orderId = await sendLiveCommand(frame);
        if (entry.temp_order_id && orderId) {
          orderIdMap.set(entry.temp_order_id, orderId);
          set({ lastRemappedOrder: { from: entry.temp_order_id, to: orderId } });
        }
        const remaining = removeOfflineByKey(entry.idempotency_key);
        set({ offlineQueue: remaining, offlineQueueCount: remaining.length });
        synced += 1;
      } catch (e) {
        // If connection dropped mid-replay, stop immediately and keep the entry in the pending queue.
        if (!ws || ws.readyState !== WebSocket.OPEN) break;
        // Non-network rejection (e.g. table already taken): preserve in failed dead-letter queue so staff never lose order details.
        console.warn('offline replay failed for entry', entry.idempotency_key, e);
        const remappedEntry: OfflineQueueEntry = { ...entry, frame };
        const failedList = recordFailedOffline(remappedEntry, errorMessage(e));
        const remaining = removeOfflineByKey(entry.idempotency_key);
        set({
          offlineQueue: remaining,
          offlineQueueCount: remaining.length,
          failedOfflineQueue: failedList,
        });
        failed += 1;
      }
    }
    if (synced > 0 && failed === 0) {
      set({ syncNotice: `ซิงก์คำสั่งออฟไลน์ขึ้น Hub สำเร็จ ${synced} รายการ` });
    } else if (synced > 0 && failed > 0) {
      set({ syncNotice: `ซิงก์สำเร็จ ${synced} รายการ (ไม่สำเร็จ ${failed} รายการ — กดดูคิวออฟไลน์)` });
    } else if (failed > 0) {
      set({ syncNotice: `ซิงก์คำสั่งออฟไลน์ไม่สำเร็จ ${failed} รายการ — กดดูรายละเอียดเพื่อจัดการ` });
    }
  } finally {
    replaying = false;
  }
}

function remapOfflineFrame(frame: OfflineCommandFrame, orderIdMap: Map<string, string>): OfflineCommandFrame {
  if ('order_id' in frame && orderIdMap.has(frame.order_id)) {
    return { ...frame, order_id: orderIdMap.get(frame.order_id)! };
  }
  return frame;
}

function sendLiveCommand(
  frame: ClientFrame & { idempotency_key: string },
  offlineFallbackInput?: CommandInput,
): Promise<string> {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    if (offlineFallbackInput) {
      const offline = tryHandleOfflineCommand(offlineFallbackInput, frame.idempotency_key);
      if (offline) return offline;
    }
    return Promise.reject(new Error('ขาดการเชื่อมต่อกับ hub'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(frame.idempotency_key);
      if (ws) ws.close();
      if (offlineFallbackInput) {
        const offline = tryHandleOfflineCommand(offlineFallbackInput, frame.idempotency_key);
        if (offline) {
          offline.then(resolve, reject);
          return;
        }
      }
      reject(new Error('หมดเวลาเชื่อมต่อกับ Hub (กรุณาตรวจสอบ Wi-Fi)'));
    }, COMMAND_TIMEOUT_MS);
    pending.set(frame.idempotency_key, { resolve, reject, timer, fallbackInput: offlineFallbackInput });
    sendRaw(frame);
  });
}

function recomputeLocalOrder(order: OrderView): OrderView {
  const activeLines = order.items
    .filter((i) => i.kitchen_status !== 'voided')
    .map((i) => ({ qty: i.qty, unit_price_satang: i.unit_price_satang, modifiers: i.modifiers }));
  const subtotal = activeLines.reduce((sum, l) => sum + lineTotal(l), 0);
  const safeDiscount = Math.min(Math.max(0, order.discount_satang), subtotal);
  const totals = computeTotals(activeLines, safeDiscount, {
    service_charge_rate_bp: order.service_charge_rate_bp,
    vat_rate_bp: order.vat_rate_bp,
  });
  return {
    ...order,
    ...totals,
    due_satang: Math.max(0, totals.total_satang - order.paid_satang),
  };
}

function tableLabelFor(tableId: string | null | undefined): string | null {
  if (!tableId) return null;
  return state.tables.find((t) => t.id === tableId)?.label ?? tableId;
}

function orderLabelFor(order: OrderView): string {
  const tbl = tableLabelFor(order.table_id);
  return tbl ? `โต๊ะ ${tbl}` : order.order_no;
}

function tryHandleOfflineCommand(input: CommandInput, idempotency_key: string): Promise<string> | null {
  if (!state.staff) return null;
  if (localExpiresAtMs !== null && Date.now() >= localExpiresAtMs) {
    expireSessionLocally();
    return Promise.reject(new Error(SESSION_EXPIRED_MESSAGE));
  }
  const nowIso = new Date().toISOString();

  if (input.type === 'order.open') {
    if (input.table_id) {
      const ts = state.tableState[input.table_id];
      if (ts && ts.status === 'seated') {
        return Promise.reject(new Error('โต๊ะนี้มีลูกค้าแล้ว'));
      }
    }
    const tempOrderId = `local-${ulid()}`;
    const vatRate = state.storeInfo?.vat_rate_bp ?? state.storeSettings?.vat_rate_bp ?? 700;
    const scRate = state.storeInfo?.service_charge_rate_bp ?? state.storeSettings?.service_charge_rate_bp ?? 0;
    const newOrder: OrderView = {
      id: tempOrderId,
      order_no: `OFF-${tempOrderId.slice(-4)}`,
      status: 'open',
      table_id: input.table_id,
      guest_count: input.guest_count,
      business_day: nowIso.slice(0, 10),
      opened_by: state.staff.id,
      opened_at: nowIso,
      closed_at: null,
      subtotal_satang: 0,
      discount_satang: 0,
      service_charge_rate_bp: scRate,
      service_charge_satang: 0,
      vat_rate_bp: vatRate,
      vat_inclusive: true,
      vat_satang: 0,
      total_satang: 0,
      paid_satang: 0,
      due_satang: 0,
      items: [],
      discounts: [],
      payments: [],
    };
    const tbl = tableLabelFor(input.table_id);
    const summary = tbl ? `เปิดโต๊ะ ${tbl} (${input.guest_count ?? 1} ท่าน)` : `เปิดออเดอร์กลับบ้าน (${newOrder.order_no})`;
    const frame: OfflineCommandFrame = { ...input, idempotency_key };
    const entry: OfflineQueueEntry = {
      idempotency_key,
      staff_id: state.staff.id,
      frame,
      temp_order_id: tempOrderId,
      summary,
      queued_at: nowIso,
    };
    const queue = enqueueOffline(entry);
    const nextTables = { ...state.tableState };
    if (input.table_id) {
      nextTables[input.table_id] = { table_id: input.table_id, status: 'seated', order_id: tempOrderId };
    }
    set({
      orders: { ...state.orders, [tempOrderId]: newOrder },
      tableState: nextTables,
      offlineQueue: queue,
      offlineQueueCount: queue.length,
    });
    return Promise.resolve(tempOrderId);
  }

  if (input.type === 'order.void' && input.order_id.startsWith('local-')) {
    const order = state.orders[input.order_id];
    if (!order) return Promise.reject(new Error('ไม่พบออเดอร์ออฟไลน์ที่จะยกเลิก'));
    const { queue } = cancelLocalOrder(input.order_id);
    const nextOrders = { ...state.orders };
    delete nextOrders[input.order_id];
    const nextTables = { ...state.tableState };
    if (order.table_id && nextTables[order.table_id]?.order_id === input.order_id) {
      nextTables[order.table_id] = { table_id: order.table_id, status: 'free', order_id: null };
    }
    set({
      orders: nextOrders,
      tableState: nextTables,
      offlineQueue: queue,
      offlineQueueCount: queue.length,
    });
    return Promise.resolve(input.order_id);
  }

  if (input.type === 'item.add') {
    const order = state.orders[input.order_id];
    const menuItem = state.menu.find((m) => m.id === input.menu_item_id);
    if (!order || !menuItem) return Promise.reject(new Error('ไม่พบออเดอร์หรือเมนูในแคชออฟไลน์'));
    if (state.availability[menuItem.id] === false) return Promise.reject(new Error('เมนูนี้หมดชั่วคราว'));
    const tempItemId = `local-item-${ulid()}`;
    const mods = input.modifiers ?? [];
    const newItem: OrderItemView = {
      id: tempItemId,
      menu_item_id: menuItem.id,
      name_th: menuItem.name_th,
      name_en: menuItem.name_en,
      qty: input.qty,
      unit_price_satang: menuItem.price_satang,
      kitchen_status: 'queued',
      station: menuItem.station,
      note: input.note ?? null,
      modifiers: mods,
      line_satang: lineTotal({ qty: input.qty, unit_price_satang: menuItem.price_satang, modifiers: mods }),
      sent_at: null,
    };
    const updated = recomputeLocalOrder({ ...order, items: [...order.items, newItem] });
    const frame: OfflineCommandFrame = { ...input, idempotency_key };
    const modText = mods.length > 0 ? ` (${mods.map((m) => m.name).join(', ')})` : '';
    const queue = enqueueOffline({
      idempotency_key,
      staff_id: state.staff.id,
      frame,
      temp_item_id: tempItemId,
      summary: `เพิ่ม ${menuItem.name_th}${modText} x${input.qty} — ${orderLabelFor(order)}`,
      queued_at: nowIso,
    });
    set({
      orders: { ...state.orders, [order.id]: updated },
      offlineQueue: queue,
      offlineQueueCount: queue.length,
    });
    return Promise.resolve(order.id);
  }

  if (input.type === 'item.remove') {
    let targetOrder: OrderView | null = null;
    let targetItem: OrderItemView | null = null;
    for (const o of Object.values(state.orders)) {
      const found = o.items.find((i) => i.id === input.order_item_id && i.sent_at === null);
      if (found) {
        targetOrder = o;
        targetItem = found;
        break;
      }
    }
    if (!targetOrder || !targetItem) return Promise.reject(new Error('ไม่พบรายการที่ลบได้ในโหมดออฟไลน์'));
    const updated = recomputeLocalOrder({
      ...targetOrder,
      items: targetOrder.items.filter((i) => i.id !== input.order_item_id),
    });
    // If removing an item that was itself added while offline, cancel its queued item.add instead of queueing a remove.
    const { cancelled, queue: afterCancel } = cancelLocalItem(input.order_item_id);
    const queue = cancelled
      ? afterCancel
      : enqueueOffline({
          idempotency_key,
          staff_id: state.staff.id,
          frame: { ...input, idempotency_key },
          summary: `ลบ ${targetItem.name_th} — ${orderLabelFor(targetOrder)}`,
          queued_at: nowIso,
        });
    set({
      orders: { ...state.orders, [targetOrder.id]: updated },
      offlineQueue: queue,
      offlineQueueCount: queue.length,
    });
    return Promise.resolve(targetOrder.id);
  }

  if (input.type === 'order.set_guests') {
    const order = state.orders[input.order_id];
    if (!order) return Promise.reject(new Error('ไม่พบออเดอร์ในแคชออฟไลน์'));
    const updated: OrderView = { ...order, guest_count: input.guest_count };
    const queue = enqueueOffline({
      idempotency_key,
      staff_id: state.staff.id,
      frame: { ...input, idempotency_key },
      summary: `เปลี่ยนจำนวนลูกค้าเป็น ${input.guest_count} ท่าน — ${orderLabelFor(order)}`,
      queued_at: nowIso,
    });
    set({
      orders: { ...state.orders, [order.id]: updated },
      offlineQueue: queue,
      offlineQueueCount: queue.length,
    });
    return Promise.resolve(order.id);
  }

  if (input.type === 'order.send') {
    const order = state.orders[input.order_id];
    if (!order) return Promise.reject(new Error('ไม่พบออเดอร์ในแคชออฟไลน์'));
    const drafts = order.items.filter((i) => i.sent_at === null && i.kitchen_status !== 'voided');
    if (drafts.length === 0) return Promise.reject(new Error('ไม่มีรายการใหม่สำหรับส่งเข้าครัว'));
    const updated: OrderView = {
      ...order,
      items: order.items.map((i) => (i.sent_at === null ? { ...i, sent_at: nowIso } : i)),
    };
    const queue = enqueueOffline({
      idempotency_key,
      staff_id: state.staff.id,
      frame: { ...input, idempotency_key },
      summary: `ส่งครัว ${drafts.length} รายการ — ${orderLabelFor(order)}`,
      queued_at: nowIso,
    });
    set({
      orders: { ...state.orders, [order.id]: updated },
      offlineQueue: queue,
      offlineQueueCount: queue.length,
    });
    return Promise.resolve(order.id);
  }

  return null;
}

function sendRaw(frame: ClientFrame): void {
  ws?.send(JSON.stringify(frame));
}

export function reconnectNow(): void {
  retries = 0;
  connect();
}

export function connect(): void {
  clearReconnectTimer();
  stopHeartbeat();
  suppressReconnect = false;
  if (ws) {
    const prev = ws;
    ws = null;
    prev.close();
  }
  set({ conn: 'connecting' });
  const socket = new WebSocket(hubUrl());
  ws = socket;
  socket.onopen = () => {
    if (ws !== socket) return;
    retries = 0;
    if (localExpiresAtMs !== null && Date.now() >= localExpiresAtMs) {
      clearCookieOnHub();
      clearSessionState(SESSION_EXPIRED_MESSAGE, 'unauthenticated');
      suppressReconnect = true;
      socket.close();
      return;
    }
    sendRaw({ type: 'auth.cookie', terminal_id: terminalId });
  };
  socket.onmessage = (ev) => {
    if (ws !== socket) return;
    if (pongTimer !== null) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
    try {
      handle(JSON.parse(ev.data) as ServerFrame, socket);
    } catch {
      console.warn('ignored malformed WS frame from hub');
    }
  };
  socket.onerror = () => socket.close();
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    stopHeartbeat();
    const inflight = [...pending.entries()];
    pending.clear();
    for (const [key, p] of inflight) {
      clearTimeout(p.timer);
      if (p.fallbackInput && !suppressReconnect) {
        const offline = tryHandleOfflineCommand(p.fallbackInput, key);
        if (offline) {
          offline.then(p.resolve, p.reject);
          continue;
        }
      }
      p.reject(new Error('ขาดการเชื่อมต่อกับ hub'));
    }
    if (suppressReconnect) return;
    set({ conn: 'offline', discoveringPrinters: false });
    reconnectTimer = setTimeout(connect, Math.min(5000, 1000 * 2 ** retries++));
  };
}

function clearSessionState(loginError: string | null, nextConn?: ConnStatus): void {
  clearSessionExpiryTimer();
  stopHeartbeat();
  if (snapshotSaveTimer !== null) {
    clearTimeout(snapshotSaveTimer);
    snapshotSaveTimer = null;
  }
  localExpiresAtMs = null;
  forgetExpiryMetadata();
  clearOfflineSnapshot();
  clearOfflineQueue();
  clearFailedOfflineQueue();
  kdsStations = null;
  set({
    conn: nextConn ?? (ws && ws.readyState === WebSocket.OPEN ? 'unauthenticated' : 'offline'),
    staff: null,
    loginError,
    loggingIn: false,
    sessionExpiresAtMs: null,
    storeInfo: null,
    storeSettings: null,
    systemStatus: null,
    activeSessions: [],
    discoveredPrinters: null,
    discoveringPrinters: false,
    lastPrinterTest: null,
    offlineQueue: [],
    offlineQueueCount: 0,
    failedOfflineQueue: [],
    offlineCachedAt: null,
    syncNotice: null,
    hubError: null,
    lastRemappedOrder: null,
    staffList: [],
    historyDay: '',
    historyEntries: [],
    salesReport: null,
    inventory: null,
    categories: [],
    menu: [],
    modifiers: [],
    availability: {},
    tables: [],
    tableState: {},
    orders: {},
    tickets: {},
    activeShift: null,
    shiftOpen: false,
    lastReceipt: null,
    lastReceiptPrinted: true,
    lastPreBill: null,
    lastZReport: null,
  });
}

function handle(f: ServerFrame, socket: WebSocket): void {
  switch (f.type) {
    case 'pong':
      break;
    case 'auth.ok': {
      const s = f.snapshot;
      expiredBeforeLoad = false;
      try {
        localStorage.setItem(USERNAME_KEY, f.staff.username);
      } catch {
        // ignore
      }
      const expiresInMs =
        typeof f.expires_in_ms === 'number' && Number.isFinite(f.expires_in_ms)
          ? f.expires_in_ms
          : Math.max(0, Date.parse(f.expires_at) - Date.now());
      scheduleSessionExpiry(expiresInMs);
      startHeartbeat(socket);
      set({
        conn: 'ready',
        staff: f.staff,
        loginError: null,
        loggingIn: false,
        storeInfo: s.store_info,
        categories: s.menu_categories ?? [],
        menu: s.menu_items,
        modifiers: s.menu_modifiers,
        availability: s.item_availability,
        tables: s.dining_tables,
        tableState: Object.fromEntries(s.table_state.map((t) => [t.table_id, t])),
        orders: Object.fromEntries(s.open_orders.map((o) => [o.id, o])),
        activeShift: s.active_shift,
        shiftOpen: typeof s.shift_open === 'boolean' ? s.shift_open : s.active_shift !== null,
      });
      schedulePersistSnapshot();
      if (kdsStations) sendRaw({ type: 'kds.subscribe', stations: kdsStations });
      void replayOfflineQueue(f.staff.id);
      break;
    }
    case 'auth.required': {
      const notice = expiredBeforeLoad ? SESSION_EXPIRED_MESSAGE : state.loginError;
      expiredBeforeLoad = false;
      clearSessionState(notice, 'unauthenticated');
      if (ws) {
        suppressReconnect = true;
        ws.close();
      }
      break;
    }
    case 'auth.error':
      expiredBeforeLoad = false;
      clearCookieOnHub();
      clearSessionState(f.message, 'unauthenticated');
      if (ws) {
        suppressReconnect = true;
        ws.close();
      }
      break;
    case 'ack': {
      const entry = pending.get(f.idempotency_key);
      if (entry) {
        clearTimeout(entry.timer);
        entry.resolve(f.order_id ?? '');
        pending.delete(f.idempotency_key);
      }
      break;
    }
    case 'error':
      if (f.idempotency_key && pending.has(f.idempotency_key)) {
        const entry = pending.get(f.idempotency_key)!;
        clearTimeout(entry.timer);
        entry.reject(new Error(f.message));
        pending.delete(f.idempotency_key);
      } else {
        set({
          ...(state.discoveringPrinters ? { discoveringPrinters: false } : {}),
          hubError: f.message,
        });
        console.warn('hub error', f.message);
      }
      break;
    case 'order.state': {
      const orders = { ...state.orders };
      if (f.order.status === 'open') orders[f.order.id] = f.order;
      else delete orders[f.order.id];
      set({ orders });
      schedulePersistSnapshot();
      break;
    }
    case 'table.state':
      set({ tableState: { ...state.tableState, [f.table.table_id]: f.table } });
      schedulePersistSnapshot();
      break;
    case 'tables.updated':
      set({ tables: f.tables });
      schedulePersistSnapshot();
      break;
    case 'kds.snapshot':
      set({ tickets: Object.fromEntries(f.tickets.map((t) => [t.key, t])) });
      break;
    case 'ticket.update': {
      const tickets = { ...state.tickets };
      if (ticketIsActive(f.ticket)) tickets[f.ticket.key] = f.ticket;
      else delete tickets[f.ticket.key];
      set({ tickets });
      break;
    }
    case 'receipt.issued':
      set({ lastReceipt: f.receipt, lastReceiptPrinted: f.printed !== false });
      break;
    case 'order.prebill_issued':
      set({ lastPreBill: f.prebill });
      break;
    case 'shift.state':
      set({ activeShift: f.shift, shiftOpen: f.shift !== null });
      schedulePersistSnapshot();
      break;
    case 'shift.status':
      set({ shiftOpen: f.open });
      schedulePersistSnapshot();
      break;
    case 'shift.zreport':
      set({ lastZReport: f.report });
      break;
    case 'availability.updated':
      set({ availability: { ...state.availability, [f.menu_item_id]: f.available } });
      schedulePersistSnapshot();
      break;
    case 'menu.updated':
      set({ menu: f.menu_items, categories: f.menu_categories ?? state.categories });
      schedulePersistSnapshot();
      break;
    case 'modifiers.updated':
      set({ modifiers: f.modifiers });
      schedulePersistSnapshot();
      break;
    case 'settings.data':
      set({ storeSettings: f.settings });
      break;
    case 'store.updated':
      set({ storeInfo: f.store_info });
      schedulePersistSnapshot();
      break;
    case 'staff.data':
      set({ staffList: f.staff });
      break;
    case 'history.data':
      set({ historyDay: f.business_day, historyEntries: f.entries });
      break;
    case 'report.sales_data':
      set({ salesReport: f.report });
      break;
    case 'inventory.data':
      set({ inventory: f.inventory });
      break;
    case 'system.status_data':
      set({ systemStatus: f.status });
      break;
    case 'sessions.data':
      set({ activeSessions: f.sessions });
      break;
    case 'printer.discovered':
      set({ discoveredPrinters: f.printers, discoveringPrinters: false });
      break;
    case 'printer.test_result':
      set({
        lastPrinterTest: {
          id: Date.now(),
          station: f.station,
          ok: f.ok,
          message: f.message,
        },
      });
      break;
  }
}

function forgetExpiryMetadata(): void {
  try {
    localStorage.removeItem(LEGACY_TOKEN_KEY);
    localStorage.removeItem(SESSION_EXPIRES_AT_KEY);
  } catch {
    // ignore
  }
}

export async function login(username: string, password: string): Promise<void> {
  if (state.loggingIn) return;
  set({ loginError: null, loggingIn: true });
  try {
    const res = await fetch(`${hubHttpBase()}/api/auth/login`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terminal_id: terminalId, username, password }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      expires_in_ms?: number;
    };
    if (!res.ok || !data.ok) {
      set({
        loggingIn: false,
        loginError: data.message ?? 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง',
      });
      return;
    }
    if (typeof data.expires_in_ms === 'number' && Number.isFinite(data.expires_in_ms)) {
      scheduleSessionExpiry(data.expires_in_ms);
    }
    // Reconnect WS so the new HTTP upgrade handshake automatically sends the fresh HttpOnly cookie.
    connect();
  } catch {
    set({
      loggingIn: false,
      loginError: 'เชื่อมต่อ Hub ไม่ได้ กรุณาลองใหม่อีกครั้ง',
    });
  }
}

export async function renewSession(password: string): Promise<void> {
  if (!state.staff) throw new Error('ยังไม่ได้เข้าสู่ระบบ');
  const res = await fetch(`${hubHttpBase()}/api/auth/login`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      terminal_id: terminalId,
      username: state.staff.username,
      password,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    expires_in_ms?: number;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message ?? 'รหัสผ่านไม่ถูกต้อง');
  }
  if (typeof data.expires_in_ms === 'number' && Number.isFinite(data.expires_in_ms)) {
    scheduleSessionExpiry(data.expires_in_ms);
  }
  // Reconnect WS in the background to bind the freshly rotated HttpOnly cookie without leaving the current screen.
  connect();
}

export async function downloadBackup(filename?: string): Promise<void> {
  const qs = filename ? `?file=${encodeURIComponent(filename)}` : '';
  const res = await fetch(`${hubHttpBase()}/api/admin/backup${qs}`, {
    method: 'GET',
    credentials: 'same-origin',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(data.message ?? 'ดาวน์โหลดไฟล์สำรองข้อมูลไม่สำเร็จ');
  }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const nameMatch = /filename="([^"]+)"/i.exec(cd);
  const downloadName = nameMatch?.[1] ?? filename ?? 'hub-backup.db';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = downloadName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function logout(): void {
  if (ws?.readyState === WebSocket.OPEN) sendRaw({ type: 'auth.logout' });
  clearCookieOnHub();
  clearSessionState(null, 'unauthenticated');
  if (ws) {
    suppressReconnect = true;
    ws.close();
  }
}

export function clearReceipt(): void {
  set({ lastReceipt: null, lastReceiptPrinted: true });
}

export function clearPreBill(): void {
  set({ lastPreBill: null });
}

export function clearZReport(): void {
  set({ lastZReport: null });
}

// Subscribes this terminal to kitchen tickets; re-sent automatically after a reconnect.
export function kdsSubscribe(stations: string[]): void {
  kdsStations = stations;
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'kds.subscribe', stations });
}

export function fetchStoreSettings(): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'settings.get' });
}

export function fetchStaffList(): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'staff.list' });
}

export function fetchHistory(business_day?: string): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'history.list', business_day });
}

export function fetchSalesReport(from_day?: string, to_day?: string): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'report.sales', from_day, to_day });
}

export function fetchInventory(): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'inventory.get' });
}

export function fetchSystemStatus(): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'system.status' });
}

export function fetchActiveSessions(): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'sessions.list' });
}

export function testPrinter(station: string): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') sendRaw({ type: 'printer.test', station });
}

export function discoverPrinters(): void {
  if (ws?.readyState === WebSocket.OPEN && state.conn === 'ready') {
    set({ discoveringPrinters: true });
    sendRaw({ type: 'printer.discover' });
  }
}

export function clearPrinterTest(): void {
  set({ lastPrinterTest: null });
}

export function clearSyncNotice(): void {
  set({ syncNotice: null });
}

export function clearHubError(): void {
  set({ hubError: null });
}

export function clearRemappedOrder(): void {
  set({ lastRemappedOrder: null });
}

export function dismissFailedOffline(idempotencyKey: string): void {
  const next = removeFailedOffline(idempotencyKey);
  set({ failedOfflineQueue: next });
}

export function clearFailedOffline(): void {
  clearFailedOfflineQueue();
  set({ failedOfflineQueue: [] });
}

export async function retryFailedOffline(idempotencyKey: string): Promise<void> {
  const entry = state.failedOfflineQueue.find((e) => e.idempotency_key === idempotencyKey);
  if (!entry) return;
  const remainingFailed = removeFailedOffline(idempotencyKey);
  const queued = enqueueOffline({
    idempotency_key: entry.idempotency_key,
    staff_id: entry.staff_id,
    frame: entry.frame,
    temp_order_id: entry.temp_order_id,
    temp_item_id: entry.temp_item_id,
    summary: entry.summary,
    queued_at: entry.queued_at,
  });
  set({
    failedOfflineQueue: remainingFailed,
    offlineQueue: queued,
    offlineQueueCount: queued.length,
  });
  if (state.staff && ws?.readyState === WebSocket.OPEN && state.conn === 'ready') {
    await replayOfflineQueue(state.staff.id);
  }
}

export function discardQueuedOffline(idempotencyKey: string): void {
  const remaining = removeOfflineByKey(idempotencyKey);
  const cached = loadOfflineSnapshot(Date.now());
  if (cached && state.staff && cached.staff.id === state.staff.id) {
    const hydrated = applyOfflineQueueToSnapshot(cached, remaining);
    set({
      offlineQueue: remaining,
      offlineQueueCount: remaining.length,
      orders: hydrated.orders,
      tableState: hydrated.tableState,
    });
  } else {
    set({ offlineQueue: remaining, offlineQueueCount: remaining.length });
  }
}

function command(input: CommandInput): Promise<string> {
  const idempotency_key = ulid();
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    const offline = tryHandleOfflineCommand(input, idempotency_key);
    if (offline) return offline;
    return Promise.reject(new Error('โหมดออฟไลน์: คำสั่งนี้ต้องเชื่อมต่อกับ Hub (รับออเดอร์และส่งครัวรอซิงก์ได้เท่านั้น)'));
  }
  return sendLiveCommand({ ...input, idempotency_key } as ClientFrame & { idempotency_key: string }, input);
}

export const openOrder = (table_id: string | null, guest_count: number | null) =>
  command({ type: 'order.open', table_id, guest_count });

export const setGuests = (order_id: string, guest_count: number) =>
  command({ type: 'order.set_guests', order_id, guest_count });

export const voidOrder = (order_id: string, reason?: string) => command({ type: 'order.void', order_id, reason });

export const addTable = (label: string, zone: string | null) => command({ type: 'table.add', label, zone });

export const removeTable = (table_id: string) => command({ type: 'table.remove', table_id });

export const reserveTable = (input: {
  table_id: string;
  name: string;
  phone?: string;
  time?: string;
  guests?: number;
  note?: string;
}) => command({ type: 'table.reserve', ...input });

export const cancelReservation = (table_id: string) => command({ type: 'table.cancel_reserve', table_id });

export const addItem = (
  order_id: string,
  menu_item_id: string,
  qty: number,
  modifiers: ModifierInput[] = [],
  note?: string,
) => command({ type: 'item.add', order_id, menu_item_id, qty, modifiers, note });

export const removeItem = (order_item_id: string) => command({ type: 'item.remove', order_item_id });

export const sendOrder = (order_id: string) => command({ type: 'order.send', order_id });

export const voidItem = (order_item_id: string, reason: string) =>
  command({ type: 'item.void', order_item_id, reason });

export const setKitchenStatus = (order_item_ids: string[], status: 'queued' | 'cooking' | 'served') =>
  command({ type: 'kitchen.set_status', order_item_ids, status });

export const recordPayment = (
  order_id: string,
  method: PaymentMethod,
  amount_satang: number,
  tendered_satang?: number,
  verified_mode?: VerifiedMode,
  slip_image_url?: string,
) =>
  command({
    type: 'payment.record',
    order_id,
    method,
    amount_satang,
    tendered_satang,
    verified_mode,
    ...(slip_image_url ? { slip_image_url } : {}),
  });

export const closeOrder = (order_id: string, print_receipt = false) =>
  command({ type: 'order.close', order_id, print_receipt });

export const printPreBill = (order_id: string) => command({ type: 'order.prebill', order_id });

export const printReceipt = (order_id: string) => command({ type: 'receipt.print', order_id });

export const reprintReceipt = (order_id: string) => command({ type: 'receipt.reprint', order_id });

export const issueFullTaxInvoice = (order_id: string, customer: FullTaxCustomer) =>
  command({ type: 'receipt.issue_full_tax', order_id, customer });

export const refundPayment = (order_id: string, method: PaymentMethod, amount_satang: number, reason: string) =>
  command({ type: 'payment.refund', order_id, method, amount_satang, reason });

export const openShift = (opening_cash_satang: number) => command({ type: 'shift.open', opening_cash_satang });

export const closeShift = (counted_cash_satang: number, note?: string) =>
  command({ type: 'shift.close', counted_cash_satang, note });

export const paidOut = (amount_satang: number, reason: string) =>
  command({ type: 'drawer.paid_out', amount_satang, reason });

export const openDrawer = (reason?: string) => command({ type: 'drawer.open', reason });

export const moveTable = (order_id: string, to_table_id: string) =>
  command({ type: 'order.move_table', order_id, to_table_id });

export const mergeOrders = (source_order_id: string, target_order_id: string) =>
  command({ type: 'order.merge', source_order_id, target_order_id });

export const applyDiscount = (
  order_id: string,
  kind: DiscountKind,
  reason: string,
  opts: { value_bp?: number; amount_satang?: number; order_item_id?: string },
) => command({ type: 'discount.apply', order_id, kind, reason, ...opts });

export const removeDiscount = (discount_id: string) => command({ type: 'discount.remove', discount_id });

export const setItemAvailability = (menu_item_id: string, available: boolean) =>
  command({ type: 'item.set_availability', menu_item_id, available });

export const addMenuItem = (input: {
  name_th: string;
  name_en: string;
  price_satang: number;
  category: string;
  station: string;
  image_url?: string | null;
  sort_order?: number;
  options?: ModifierInput[];
}) => command({ type: 'menu.add', ...input });

export const updateMenuItem = (input: {
  menu_item_id: string;
  name_th: string;
  name_en: string;
  price_satang: number;
  category: string;
  station: string;
  image_url?: string | null;
  sort_order?: number;
  options?: ModifierInput[];
}) => command({ type: 'menu.update', ...input });

export const removeMenuItem = (menu_item_id: string) => command({ type: 'menu.remove', menu_item_id });

export const reorderMenuItems = (category: string, item_ids: string[]) =>
  command({ type: 'menu.reorder', category, item_ids });

export const addCategory = (name: string) => command({ type: 'category.add', name });

export const renameCategory = (category_id: string, name: string) =>
  command({ type: 'category.rename', category_id, name });

export const removeCategory = (category_id: string) => command({ type: 'category.remove', category_id });

export const reorderCategories = (category_ids: string[]) => command({ type: 'category.reorder', category_ids });

export const addModifier = (menu_item_id: string | null, name: string, price_delta_satang: number) =>
  command({ type: 'modifier.add', menu_item_id, name, price_delta_satang });

export const removeModifier = (modifier_id: string) => command({ type: 'modifier.remove', modifier_id });

export const updateStoreSettings = (settings: StoreSettings) => command({ type: 'settings.update', settings });

export const addStaff = (input: { username: string; name: string; password: string; role: Role }) =>
  command({ type: 'staff.add', ...input });

export const updateStaff = (input: {
  staff_id: string;
  name: string;
  role: Role;
  active: boolean;
  password?: string;
}) => command({ type: 'staff.update', ...input });

export const addIngredient = (input: {
  name: string;
  unit: string;
  low_stock_threshold: number;
  initial_qty?: number;
}) => command({ type: 'ingredient.add', ...input });

export const updateIngredient = (input: {
  ingredient_id: string;
  name: string;
  unit: string;
  low_stock_threshold: number;
}) => command({ type: 'ingredient.update', ...input });

export const removeIngredient = (ingredient_id: string) => command({ type: 'ingredient.remove', ingredient_id });

export const setRecipe = (menu_item_id: string, items: { ingredient_id: string; qty_per_unit: number }[]) =>
  command({ type: 'recipe.set', menu_item_id, items });

export const adjustStock = (input: {
  ingredient_id: string;
  kind: 'purchase' | 'waste' | 'count';
  qty: number;
  ref?: string;
}) => command({ type: 'stock.adjust', ...input });

export const createBackup = () => command({ type: 'backup.create' });

export const revokeSession = (session_id: string) => command({ type: 'session.revoke', session_id });

export const revokeAllSessions = (include_self = false) => command({ type: 'sessions.revoke_all', include_self });

export function useHub(): HubState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
