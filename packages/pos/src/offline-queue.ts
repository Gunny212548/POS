// Local offline command queue, snapshot cache, and dead-letter queue for POS Degraded Mode (POS_DESIGN.md §4 & §7).
// Persists non-secret catalog/order snapshot + offline-safe ordering commands in localStorage
// so iPad/tablet terminals survive Wi-Fi drops and full page reloads, then replay idempotently on reconnect.

import {
  computeTotals,
  lineTotal,
  type ClientFrame,
  type DiningTable,
  type MenuCategory,
  type MenuItem,
  type MenuModifier,
  type OrderItemView,
  type OrderView,
  type ShiftView,
  type Staff,
  type StoreInfo,
  type TableState,
} from '@pos/shared';

export type OfflineCommandFrame = Extract<
  ClientFrame,
  { type: 'order.open' | 'item.add' | 'item.remove' | 'order.send' | 'order.set_guests' }
>;

export interface OfflineQueueEntry {
  idempotency_key: string;
  staff_id: string;
  frame: OfflineCommandFrame;
  /** Temporary client-side order_id created for an offline `order.open`. */
  temp_order_id?: string;
  /** Temporary client-side order_item_id created for an offline `item.add`. */
  temp_item_id?: string;
  /** Human-readable Thai summary shown in the Offline Queue Inspector. */
  summary?: string;
  queued_at: string;
}

export interface FailedOfflineEntry extends OfflineQueueEntry {
  error_message: string;
  failed_at: string;
}

export interface OfflineSnapshotCache {
  version: 1;
  saved_at: string;
  expires_at_ms: number;
  staff: Staff;
  storeInfo: StoreInfo | null;
  categories: MenuCategory[];
  menu: MenuItem[];
  modifiers: MenuModifier[];
  availability: Record<string, boolean>;
  tables: DiningTable[];
  tableState: Record<string, TableState>;
  orders: Record<string, OrderView>;
  activeShift: ShiftView | null;
  shiftOpen?: boolean;
}

const QUEUE_KEY = 'pos.offline_queue.v1';
const FAILED_KEY = 'pos.offline_failed.v1';
const SNAPSHOT_KEY = 'pos.offline_snapshot.v1';

const ALLOWED_OFFLINE_TYPES = new Set<OfflineCommandFrame['type']>([
  'order.open',
  'item.add',
  'item.remove',
  'order.send',
  'order.set_guests',
]);

function isValidOfflineFrame(frame: unknown): frame is OfflineCommandFrame {
  if (!frame || typeof frame !== 'object') return false;
  const f = frame as Record<string, unknown>;
  if (typeof f.type !== 'string' || !ALLOWED_OFFLINE_TYPES.has(f.type as OfflineCommandFrame['type'])) return false;
  if (typeof f.idempotency_key !== 'string' || !f.idempotency_key || f.idempotency_key.length > 128) return false;
  return true;
}

function isValidEntry(entry: unknown): entry is OfflineQueueEntry {
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.idempotency_key !== 'string' || !e.idempotency_key) return false;
  if (typeof e.staff_id !== 'string' || !e.staff_id) return false;
  if (typeof e.queued_at !== 'string') return false;
  if (!isValidOfflineFrame(e.frame)) return false;
  return e.frame.idempotency_key === e.idempotency_key;
}

function isValidFailedEntry(entry: unknown): entry is FailedOfflineEntry {
  if (!isValidEntry(entry)) return false;
  const e = entry as unknown as Record<string, unknown>;
  return typeof e.error_message === 'string' && typeof e.failed_at === 'string';
}

export function loadOfflineQueue(): OfflineQueueEntry[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // Strictly validate runtime frame type allowlist & staff_id binding to block localStorage command injection.
    const valid = parsed.filter(isValidEntry);
    if (valid.length !== parsed.length) saveOfflineQueue(valid);
    return valid;
  } catch {
    return [];
  }
}

export function saveOfflineQueue(entries: OfflineQueueEntry[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function enqueueOffline(entry: OfflineQueueEntry): OfflineQueueEntry[] {
  const queue = [...loadOfflineQueue(), entry];
  saveOfflineQueue(queue);
  return queue;
}

export function removeOfflineByKey(idempotencyKey: string): OfflineQueueEntry[] {
  const queue = loadOfflineQueue().filter((e) => e.idempotency_key !== idempotencyKey);
  saveOfflineQueue(queue);
  return queue;
}

export function cancelLocalItem(tempItemId: string): { cancelled: boolean; queue: OfflineQueueEntry[] } {
  const prev = loadOfflineQueue();
  const next = prev.filter((e) => e.temp_item_id !== tempItemId);
  if (next.length === prev.length) return { cancelled: false, queue: prev };
  saveOfflineQueue(next);
  return { cancelled: true, queue: next };
}

export function cancelLocalOrder(tempOrderId: string): { cancelled: boolean; queue: OfflineQueueEntry[] } {
  const prev = loadOfflineQueue();
  const itemIds = new Set<string>();
  for (const e of prev) {
    if (e.frame.type === 'item.add' && e.frame.order_id === tempOrderId && e.temp_item_id) {
      itemIds.add(e.temp_item_id);
    }
  }
  const next = prev.filter((e) => {
    if (e.temp_order_id === tempOrderId) return false;
    if ('order_id' in e.frame && e.frame.order_id === tempOrderId) return false;
    if (e.frame.type === 'item.remove' && itemIds.has(e.frame.order_item_id)) return false;
    return true;
  });
  if (next.length === prev.length) return { cancelled: false, queue: prev };
  saveOfflineQueue(next);
  return { cancelled: true, queue: next };
}

export function clearOfflineQueue(): void {
  saveOfflineQueue([]);
}

// === Failed / Conflict Dead-Letter Queue ===

export function loadFailedOfflineQueue(): FailedOfflineEntry[] {
  try {
    const raw = localStorage.getItem(FAILED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(isValidFailedEntry);
    if (valid.length !== parsed.length) saveFailedOfflineQueue(valid);
    return valid;
  } catch {
    return [];
  }
}

export function saveFailedOfflineQueue(entries: FailedOfflineEntry[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(FAILED_KEY);
    else localStorage.setItem(FAILED_KEY, JSON.stringify(entries.slice(-50)));
  } catch {
    // ignore
  }
}

export function recordFailedOffline(entry: OfflineQueueEntry, errorMessage: string): FailedOfflineEntry[] {
  const existing = loadFailedOfflineQueue().filter((e) => e.idempotency_key !== entry.idempotency_key);
  const next: FailedOfflineEntry[] = [
    ...existing,
    {
      ...entry,
      error_message: errorMessage,
      failed_at: new Date().toISOString(),
    },
  ];
  saveFailedOfflineQueue(next);
  return next;
}

export function removeFailedOffline(idempotencyKey: string): FailedOfflineEntry[] {
  const next = loadFailedOfflineQueue().filter((e) => e.idempotency_key !== idempotencyKey);
  saveFailedOfflineQueue(next);
  return next;
}

export function clearFailedOfflineQueue(): void {
  saveFailedOfflineQueue([]);
}

// === Non-Secret Offline Snapshot Cache (enables full page reloads while Hub is offline) ===

export function loadOfflineSnapshot(nowMs = Date.now()): OfflineSnapshotCache | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSnapshotCache> | null;
    if (!parsed || parsed.version !== 1 || !parsed.staff || typeof parsed.expires_at_ms !== 'number') {
      localStorage.removeItem(SNAPSHOT_KEY);
      return null;
    }
    if (nowMs >= parsed.expires_at_ms) {
      localStorage.removeItem(SNAPSHOT_KEY);
      return null;
    }
    return {
      version: 1,
      saved_at: typeof parsed.saved_at === 'string' ? parsed.saved_at : new Date(nowMs).toISOString(),
      expires_at_ms: parsed.expires_at_ms,
      staff: parsed.staff,
      storeInfo: parsed.storeInfo ?? null,
      categories: Array.isArray(parsed.categories) ? parsed.categories : [],
      menu: Array.isArray(parsed.menu) ? parsed.menu : [],
      modifiers: Array.isArray(parsed.modifiers) ? parsed.modifiers : [],
      availability: parsed.availability && typeof parsed.availability === 'object' ? parsed.availability : {},
      tables: Array.isArray(parsed.tables) ? parsed.tables : [],
      tableState: parsed.tableState && typeof parsed.tableState === 'object' ? parsed.tableState : {},
      orders: parsed.orders && typeof parsed.orders === 'object' ? parsed.orders : {},
      activeShift: parsed.activeShift ?? null,
      shiftOpen: typeof parsed.shiftOpen === 'boolean' ? parsed.shiftOpen : parsed.activeShift != null,
    };
  } catch {
    return null;
  }
}

export function saveOfflineSnapshot(snapshot: OfflineSnapshotCache): void {
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function clearOfflineSnapshot(): void {
  try {
    localStorage.removeItem(SNAPSHOT_KEY);
  } catch {
    // ignore
  }
}

function recomputeOrder(order: OrderView): OrderView {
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

/**
 * Re-applies locally queued offline entries onto a cached snapshot so reloading Safari
 * while disconnected from the Hub preserves every local order, item, and sent state.
 */
export function applyOfflineQueueToSnapshot(
  snapshot: OfflineSnapshotCache,
  queue: OfflineQueueEntry[],
): { orders: Record<string, OrderView>; tableState: Record<string, TableState> } {
  const orders: Record<string, OrderView> = { ...snapshot.orders };
  const tableState: Record<string, TableState> = { ...snapshot.tableState };
  const vatRate = snapshot.storeInfo?.vat_rate_bp ?? 700;
  const scRate = snapshot.storeInfo?.service_charge_rate_bp ?? 0;

  for (const entry of queue) {
    if (entry.staff_id !== snapshot.staff.id) continue;
    const f = entry.frame;
    if (f.type === 'order.open' && entry.temp_order_id) {
      const id = entry.temp_order_id;
      orders[id] = {
        id,
        order_no: `OFF-${id.slice(-4)}`,
        status: 'open',
        table_id: f.table_id ?? null,
        guest_count: f.guest_count ?? null,
        business_day: entry.queued_at.slice(0, 10),
        opened_by: entry.staff_id,
        opened_at: entry.queued_at,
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
      if (f.table_id) {
        tableState[f.table_id] = { table_id: f.table_id, status: 'seated', order_id: id };
      }
    } else if (f.type === 'item.add') {
      const order = orders[f.order_id];
      const menuItem = snapshot.menu.find((m) => m.id === f.menu_item_id);
      if (!order || !menuItem) continue;
      const mods = f.modifiers ?? [];
      const item: OrderItemView = {
        id: entry.temp_item_id ?? `local-item-${entry.idempotency_key}`,
        menu_item_id: menuItem.id,
        name_th: menuItem.name_th,
        name_en: menuItem.name_en,
        qty: f.qty,
        unit_price_satang: menuItem.price_satang,
        kitchen_status: 'queued',
        station: menuItem.station,
        note: f.note ?? null,
        modifiers: mods,
        line_satang: lineTotal({ qty: f.qty, unit_price_satang: menuItem.price_satang, modifiers: mods }),
        sent_at: null,
      };
      orders[order.id] = recomputeOrder({ ...order, items: [...order.items, item] });
    } else if (f.type === 'item.remove') {
      for (const [oid, o] of Object.entries(orders)) {
        if (o.items.some((i) => i.id === f.order_item_id && i.sent_at === null)) {
          orders[oid] = recomputeOrder({ ...o, items: o.items.filter((i) => i.id !== f.order_item_id) });
          break;
        }
      }
    } else if (f.type === 'order.set_guests') {
      const order = orders[f.order_id];
      if (order) orders[order.id] = { ...order, guest_count: f.guest_count };
    } else if (f.type === 'order.send') {
      const order = orders[f.order_id];
      if (order) {
        orders[order.id] = {
          ...order,
          items: order.items.map((i) => (i.sent_at === null ? { ...i, sent_at: entry.queued_at } : i)),
        };
      }
    }
  }

  return { orders, tableState };
}

export function describeOfflineEntry(entry: OfflineQueueEntry): string {
  if (entry.summary) return entry.summary;
  const f = entry.frame;
  switch (f.type) {
    case 'order.open':
      return f.table_id ? `เปิดออเดอร์โต๊ะ (${f.guest_count ?? 1} ท่าน)` : 'เปิดออเดอร์กลับบ้าน';
    case 'item.add':
      return `เพิ่มรายการอาหาร x${f.qty}`;
    case 'item.remove':
      return 'ลบรายการอาหาร (ยังไม่ส่งครัว)';
    case 'order.send':
      return 'ส่งออเดอร์เข้าครัว';
    case 'order.set_guests':
      return `เปลี่ยนจำนวนลูกค้าเป็น ${f.guest_count} ท่าน`;
  }
}
