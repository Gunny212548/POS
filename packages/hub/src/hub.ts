import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import {
  buildPromptPayPayload,
  DEFAULT_RECEIPT_TEMPLATE,
  computeTotals,
  hasPermission,
  isRole,
  lineTotal,
  resolvePercentDiscount,
  roundDiv,
  ulid,
  type ActiveSessionInfo,
  type DiningTable,
  type DiscountKind,
  type FullTaxCustomer,
  type IngredientView,
  type InventorySnapshot,
  type KitchenStatus,
  type MenuCategory,
  type MenuItem,
  type MenuModifier,
  type ModifierInput,
  type OrderDiscountView,
  type OrderHistoryEntry,
  type OrderItemView,
  type OrderStatus,
  type OrderView,
  type PaidOutView,
  type PaymentMethod,
  type PaymentType,
  type PaymentView,
  type PreBillView,
  type PrinterSetting,
  type ReceiptKind,
  type ReceiptPayload,
  type ReceiptTemplate,
  type ReceiptView,
  type RecipeEntry,
  type Role,
  type SalesReport,
  type ShiftView,
  type Snapshot,
  type Staff,
  type StaffMember,
  type StockMovementKind,
  type StockMovementView,
  type StoreInfo,
  type StoreSettings,
  type TableState,
  type TableStatus,
  type Ticket,
  type TicketItem,
  type VerifiedMode,
  type ZReport,
} from '@pos/shared';
import { many, one, transaction } from './db.ts';
import { businessDay } from './business-day.ts';
import {
  burnVerify,
  burnVerifyAsync,
  hashPassword,
  hashSessionToken,
  MAX_PASSWORD_LENGTH,
  newSessionToken,
  verifyPassword,
  verifyPasswordAsync,
} from './password.ts';
import { loadPrinters } from './print/printer.ts';

export class HubError extends Error {}

export interface Actor {
  staff: Staff;
  terminal_id: string;
}

export interface OpenOrderCmd {
  idempotency_key: string;
  table_id: string | null;
  guest_count: number | null;
}

export interface SetGuestsCmd {
  idempotency_key: string;
  order_id: string;
  guest_count: number;
}

export interface VoidOrderCmd {
  idempotency_key: string;
  order_id: string;
  reason?: string;
}

export interface AddTableCmd {
  idempotency_key: string;
  label: string;
  zone: string | null;
}

export interface RemoveTableCmd {
  idempotency_key: string;
  table_id: string;
}

export interface AddItemCmd {
  idempotency_key: string;
  order_id: string;
  menu_item_id: string;
  qty: number;
  modifiers: ModifierInput[];
  note?: string;
}

export interface RemoveItemCmd {
  idempotency_key: string;
  order_item_id: string;
}

export interface SendOrderCmd {
  idempotency_key: string;
  order_id: string;
}

export interface VoidItemCmd {
  idempotency_key: string;
  order_item_id: string;
  reason: string;
}

export type SettableKitchenStatus = 'queued' | 'cooking' | 'served';

export interface SetKitchenStatusCmd {
  idempotency_key: string;
  order_item_ids: string[];
  status: SettableKitchenStatus;
}

export interface RecordPaymentCmd {
  idempotency_key: string;
  order_id: string;
  method: PaymentMethod;
  amount_satang: number;
  tendered_satang?: number;
  verified_mode?: VerifiedMode;
  slip_image_url?: string;
}

export interface CloseOrderCmd {
  idempotency_key: string;
  order_id: string;
}

export interface ReprintReceiptCmd {
  idempotency_key: string;
  order_id: string;
}

export interface OpenShiftCmd {
  idempotency_key: string;
  opening_cash_satang: number;
}

export interface CloseShiftCmd {
  idempotency_key: string;
  counted_cash_satang: number;
  note?: string;
}

export interface PaidOutCmd {
  idempotency_key: string;
  amount_satang: number;
  reason: string;
}

export interface OpenDrawerCmd {
  idempotency_key: string;
  reason?: string;
}

export interface MoveTableCmd {
  idempotency_key: string;
  order_id: string;
  to_table_id: string;
}

export interface MergeOrdersCmd {
  idempotency_key: string;
  source_order_id: string;
  target_order_id: string;
}

export interface ApplyDiscountCmd {
  idempotency_key: string;
  order_id: string;
  order_item_id?: string;
  kind: DiscountKind;
  value_bp?: number;
  amount_satang?: number;
  reason: string;
}

export interface RemoveDiscountCmd {
  idempotency_key: string;
  discount_id: string;
}

export interface SetItemAvailabilityCmd {
  idempotency_key: string;
  menu_item_id: string;
  available: boolean;
}

export interface AddMenuItemCmd {
  idempotency_key: string;
  name_th: string;
  name_en: string;
  price_satang: number;
  category: string;
  station: string;
  image_url?: string | null;
  sort_order?: number;
  options?: ModifierInput[];
}

export interface UpdateMenuItemCmd {
  idempotency_key: string;
  menu_item_id: string;
  name_th: string;
  name_en: string;
  price_satang: number;
  category: string;
  station: string;
  image_url?: string | null;
  sort_order?: number;
  options?: ModifierInput[];
}

export interface ReserveTableCmd {
  idempotency_key: string;
  table_id: string;
  name: string;
  phone?: string;
  time?: string;
  guests?: number;
  note?: string;
}

export interface CancelReservationCmd {
  idempotency_key: string;
  table_id: string;
}

export interface IssueFullTaxCmd {
  idempotency_key: string;
  order_id: string;
  customer: FullTaxCustomer;
}

export interface RemoveMenuItemCmd {
  idempotency_key: string;
  menu_item_id: string;
}

export interface ReorderMenuItemsCmd {
  idempotency_key: string;
  category: string;
  item_ids: string[];
}

export interface AddCategoryCmd {
  idempotency_key: string;
  name: string;
}

export interface RenameCategoryCmd {
  idempotency_key: string;
  category_id: string;
  name: string;
}

export interface RemoveCategoryCmd {
  idempotency_key: string;
  category_id: string;
}

export interface ReorderCategoriesCmd {
  idempotency_key: string;
  category_ids: string[];
}

export interface AddModifierCmd {
  idempotency_key: string;
  menu_item_id: string | null;
  name: string;
  price_delta_satang: number;
}

export interface RemoveModifierCmd {
  idempotency_key: string;
  modifier_id: string;
}

export interface UpdateStoreSettingsCmd {
  idempotency_key: string;
  settings: StoreSettings;
}

function stripControlChars(value: string, keepNewline: boolean): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 10 && keepNewline) {
      out += '\n';
    } else if (code >= 32 && code !== 127) {
      out += value[i];
    }
  }
  return out;
}

function cleanMultilineText(value: unknown, fallback: string, maxLen: number, maxLines: number): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = stripControlChars(value.replace(/\r\n?/g, '\n'), true)
    .split('\n')
    .slice(0, maxLines)
    .map((line) => line.trim())
    .join('\n')
    .trim();
  return cleaned.slice(0, maxLen);
}

function normalizeReceiptTemplate(raw: unknown): ReceiptTemplate {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_RECEIPT_TEMPLATE };
  const r = raw as Partial<ReceiptTemplate>;
  const title =
    typeof r.title === 'string'
      ? stripControlChars(r.title, false).trim().slice(0, 60)
      : DEFAULT_RECEIPT_TEMPLATE.title;
  return {
    title,
    header_text: cleanMultilineText(r.header_text, DEFAULT_RECEIPT_TEMPLATE.header_text, 400, 8),
    footer_text: cleanMultilineText(r.footer_text, DEFAULT_RECEIPT_TEMPLATE.footer_text, 400, 8),
    show_logo: typeof r.show_logo === 'boolean' ? r.show_logo : DEFAULT_RECEIPT_TEMPLATE.show_logo,
    show_tax_id: typeof r.show_tax_id === 'boolean' ? r.show_tax_id : DEFAULT_RECEIPT_TEMPLATE.show_tax_id,
    show_pos_id: typeof r.show_pos_id === 'boolean' ? r.show_pos_id : DEFAULT_RECEIPT_TEMPLATE.show_pos_id,
    show_vat: typeof r.show_vat === 'boolean' ? r.show_vat : DEFAULT_RECEIPT_TEMPLATE.show_vat,
    show_cashier: typeof r.show_cashier === 'boolean' ? r.show_cashier : DEFAULT_RECEIPT_TEMPLATE.show_cashier,
    print_order_slip:
      typeof r.print_order_slip === 'boolean'
        ? r.print_order_slip
        : (DEFAULT_RECEIPT_TEMPLATE.print_order_slip ?? true),
  };
}

export interface AddStaffCmd {
  idempotency_key: string;
  username: string;
  name: string;
  password: string;
  role: Role;
}

export interface UpdateStaffCmd {
  idempotency_key: string;
  staff_id: string;
  name: string;
  role: Role;
  active: boolean;
  password?: string;
}

export interface RefundPaymentCmd {
  idempotency_key: string;
  order_id: string;
  method: PaymentMethod;
  amount_satang: number;
  reason: string;
}

export interface AddIngredientCmd {
  idempotency_key: string;
  name: string;
  unit: string;
  low_stock_threshold: number;
  initial_qty?: number;
}

export interface UpdateIngredientCmd {
  idempotency_key: string;
  ingredient_id: string;
  name: string;
  unit: string;
  low_stock_threshold: number;
}

export interface RemoveIngredientCmd {
  idempotency_key: string;
  ingredient_id: string;
}

export interface SetRecipeCmd {
  idempotency_key: string;
  menu_item_id: string;
  items: { ingredient_id: string; qty_per_unit: number }[];
}

export interface AdjustStockCmd {
  idempotency_key: string;
  ingredient_id: string;
  kind: 'purchase' | 'waste' | 'count';
  qty: number;
  ref?: string;
}

interface StaffRow {
  id: string;
  username: string;
  name: string;
  role: Role;
  password_hash: string;
}

interface OrderRow {
  id: string;
  order_no: string;
  status: OrderStatus;
  table_id: string | null;
  guest_count: number | null;
  business_day: string;
  opened_by: string;
  opened_at: string;
  closed_at: string | null;
  subtotal_satang: number;
  discount_satang: number;
  service_charge_rate_bp: number;
  service_charge_satang: number;
  vat_rate_bp: number;
  vat_inclusive: number;
  vat_satang: number;
  total_satang: number;
}

interface OrderItemRow {
  id: string;
  menu_item_id: string;
  name_th: string | null;
  name_en: string | null;
  qty: number;
  unit_price_satang: number;
  kitchen_status: KitchenStatus;
  station: string;
  note: string | null;
  sent_at: string | null;
}

interface ModifierRow {
  order_item_id: string;
  name: string;
  price_delta_satang: number;
}

interface ItemStateRow {
  id: string;
  order_id: string;
  station: string;
  kitchen_status: KitchenStatus;
  sent_at: string | null;
}

interface PaymentRow {
  id: string;
  order_id: string;
  type: PaymentType;
  method: PaymentMethod;
  amount_satang: number;
  tendered_satang: number | null;
  verified_mode: VerifiedMode;
  slip_image_url: string | null;
  created_at: string;
}

interface ReceiptRow {
  id: string;
  order_id: string;
  receipt_no: string;
  kind: ReceiptKind;
  issued_at: string;
  actor_id: string;
  payload: string;
}

interface ShiftRow {
  id: string;
  opened_by: string;
  opened_at: string;
  opening_cash_satang: number;
  closed_by: string | null;
  closed_at: string | null;
  expected_cash_satang: number | null;
  counted_cash_satang: number | null;
  difference_satang: number | null;
  note: string | null;
  z_report: string | null;
}

const SETTABLE_STATUSES: SettableKitchenStatus[] = ['queued', 'cooking', 'served'];
const ALLOWED_METHODS: PaymentMethod[] = ['cash', 'promptpay_static', 'promptpay_dynamic', 'edc'];

// Every login session has a fixed absolute lifetime (default 8 hours, configurable 1-24h by admin).
export const DEFAULT_SESSION_TTL_HOURS = 8;
export const MIN_SESSION_TTL_HOURS = 1;
export const MAX_SESSION_TTL_HOURS = 24;
export const SESSION_TTL_MS = DEFAULT_SESSION_TTL_HOURS * 3600_000;

export interface SessionInfo {
  staff: Staff;
  created_at: string;
  expires_at: string;
  expires_in_ms: number;
}
const MAX_SATANG = 100_000_000; // 1,000,000 THB per payment / shift cash / paid-out
const MAX_ORDER_SATANG = 1_000_000_000; // 10,000,000 THB per order
const MAX_INVENTORY_QTY = 1_000_000_000;
const MAX_ITEMS_PER_ORDER = 500;
const MAX_STATIONS_QUERY = 20;
const MAX_KITCHEN_STATUS_IDS = 200;

function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(', ');
}

const INVISIBLE_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(value, false).replace(INVISIBLE_UNICODE_RE, '').trim().slice(0, maxLen);
}

function normalizeModifierKey(value: string): string {
  return stripControlChars(value, false).replace(INVISIBLE_UNICODE_RE, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

const MAX_GUESTS = 99;
const BLOCKED_PRINTER_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '0.0.0.0',
  '::',
]);
const HOSTNAME_RE =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function parseStrictIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    // Reject octal/leading-zero ("0177") or non-digit octets
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + 255.255.255.255
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  if (addr.includes('%')) return null; // Reject zone identifiers
  // Expand trailing embedded IPv4 if present (e.g. ::ffff:169.254.169.254)
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = parseStrictIpv4Octets(addr.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  const tokens = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (tokens.length !== 8) return null;
  const groups: number[] = [];
  for (const t of tokens) {
    if (!/^[0-9a-f]{1,4}$/.test(t)) return null;
    groups.push(parseInt(t, 16));
  }
  return groups;
}

function isBlockedIpv6(host: string): boolean {
  const g = parseIpv6Groups(host);
  if (!g) return true;
  // Unspecified ::
  if (g.every((v) => v === 0)) return true;
  // Link-local fe80::/10
  if ((g[0]! & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((g[0]! & 0xff00) === 0xff00) return true;
  // IPv4-mapped ::ffff:a.b.c.d (including expanded 0:0:0:0:0:ffff:a9fe:a9fe) and IPv4-compatible ::a.b.c.d
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  const isV4Compat =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && (g[6] !== 0 || g[7]! > 1);
  if (isV4Mapped || isV4Compat) {
    const octets: [number, number, number, number] = [
      (g[6]! >>> 8) & 0xff,
      g[6]! & 0xff,
      (g[7]! >>> 8) & 0xff,
      g[7]! & 0xff,
    ];
    if (isBlockedIpv4(octets)) return true;
  }
  return false;
}

function isAmbiguousNumericHost(host: string): boolean {
  // Block single-label decimal/hex/octal IPs (e.g. 2852039166, 0xa9fea9fe, 025177524776) and dotted octal/hex forms
  const labels = host.split('.');
  if (labels.every((l) => /^(0x[0-9a-f]+|\d+)$/i.test(l))) {
    return parseStrictIpv4Octets(host) === null;
  }
  return false;
}

function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower === '::1') return true;
  const v4 = parseStrictIpv4Octets(lower);
  if (v4 && v4[0] === 127) return true;
  const g = isIP(lower) === 6 ? parseIpv6Groups(lower) : null;
  if (
    g &&
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0 &&
    g[6] === 0 &&
    g[7] === 1
  ) {
    return true;
  }
  if (
    g &&
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0xffff &&
    ((g[6]! >>> 8) & 0xff) === 127
  ) {
    return true;
  }
  return false;
}

export function isValidPrinterHost(host: string): boolean {
  if (!host || host.length > 253) return false;
  const lower = host.toLowerCase();
  if (BLOCKED_PRINTER_HOSTS.has(lower)) return false;
  if (lower.endsWith('.internal') || lower.endsWith('.metadata')) return false;
  if (isAmbiguousNumericHost(lower)) return false;
  const ipVer = isIP(lower);
  if (ipVer === 4) {
    const octets = parseStrictIpv4Octets(lower);
    return octets !== null && !isBlockedIpv4(octets);
  }
  if (ipVer === 6) {
    return !isBlockedIpv6(lower);
  }
  return HOSTNAME_RE.test(host);
}

const IDENTITY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;

function isValidIdentityId(id: string): boolean {
  return IDENTITY_ID_RE.test(id);
}

export function normalizeCloudSyncUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 256) throw new HubError('Cloud Sync URL ยาวเกินไป (สูงสุด 256 ตัวอักษร)');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HubError('Cloud Sync URL ไม่ถูกต้อง (ต้องขึ้นต้นด้วย https://)');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new HubError('Cloud Sync URL ต้องใช้โปรโตคอล https:// เท่านั้น');
  }
  if (parsed.username || parsed.password) {
    throw new HubError('ห้ามใส่ชื่อผู้ใช้หรือรหัสผ่านใน Cloud Sync URL');
  }
  if (parsed.search || parsed.hash) {
    throw new HubError('Cloud Sync URL ต้องไม่มี query string หรือ fragment');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!isValidPrinterHost(host)) {
    throw new HubError('Host ของ Cloud Sync URL ไม่ได้รับอนุญาต');
  }
  // Enforce HTTPS for all remote hosts so API keys and store events are never sent in cleartext.
  if (parsed.protocol === 'http:' && !isLoopbackHost(host)) {
    throw new HubError('Cloud Sync URL ภายนอกต้องใช้ https:// เท่านั้น');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function isValidCalendarDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const year = Number(iso.slice(0, 4));
  if (year < 2000 || year > 2100) return false;
  const d = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

function requireGuestCount(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_GUESTS) {
    throw new HubError('ต้องระบุจำนวนลูกค้า (1-99 คน)');
  }
  return value as number;
}

export class Hub {
  readonly db: DatabaseSync;
  readonly now: () => Date;

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  login(username: string, password: string): Staff | null {
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      username.length > 64 ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      return null;
    }
    const row = one<StaffRow>(
      this.db.prepare('SELECT id, username, name, role, password_hash FROM staff WHERE username = ? AND active = 1'),
      username.trim().toLowerCase(),
    );
    if (!row) {
      burnVerify(password);
      return null;
    }
    if (!verifyPassword(password, row.password_hash)) return null;
    return { id: row.id, username: row.username, name: row.name, role: row.role };
  }

  async loginAsync(username: string, password: string): Promise<Staff | null> {
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      username.length > 64 ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      return null;
    }
    const row = one<StaffRow>(
      this.db.prepare('SELECT id, username, name, role, password_hash FROM staff WHERE username = ? AND active = 1'),
      username.trim().toLowerCase(),
    );
    if (!row) {
      await burnVerifyAsync(password);
      return null;
    }
    if (!(await verifyPasswordAsync(password, row.password_hash))) return null;
    return { id: row.id, username: row.username, name: row.name, role: row.role };
  }

  hasIdempotencyKey(key: string): boolean {
    if (typeof key !== 'string' || !key) return false;
    return one<{ id: string }>(this.db.prepare('SELECT id FROM events WHERE idempotency_key = ?'), key) !== undefined;
  }

  sessionTtlHours(): number {
    const raw = Number(this.settingStr('session_ttl_hours', String(DEFAULT_SESSION_TTL_HOURS)));
    if (Number.isInteger(raw) && raw >= MIN_SESSION_TTL_HOURS && raw <= MAX_SESSION_TTL_HOURS) {
      return raw;
    }
    return DEFAULT_SESSION_TTL_HOURS;
  }

  sessionTtlMs(): number {
    return this.sessionTtlHours() * 3600_000;
  }

  // A terminal stays logged in across reloads by holding this token instead of the password.
  // Only the SHA-256 hash of the token is stored in SQLite.
  createSession(staff_id: string, terminal_id: string): string {
    this.pruneExpiredSessions();
    const token = newSessionToken();
    const tokenHash = hashSessionToken(token);
    const at = this.now().toISOString();
    this.db
      .prepare('INSERT INTO sessions (token, staff_id, terminal_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash, staff_id, terminal_id, at, at);
    return token;
  }

  resumeSessionDetails(token: string, touch = true): SessionInfo | null {
    if (typeof token !== 'string' || !token || token.length > 256) return null;
    const tokenHash = hashSessionToken(token);
    const row = one<Omit<StaffRow, 'password_hash'> & { created_at: string; last_seen_at: string }>(
      this.db.prepare(
        `SELECT s.id, s.username, s.name, s.role, ss.created_at, ss.last_seen_at
         FROM sessions ss JOIN staff s ON s.id = ss.staff_id
         WHERE ss.token = ? AND s.active = 1`,
      ),
      tokenHash,
    );
    if (!row) return null;
    const now = this.now();
    const nowMs = now.getTime();
    const createdMs = Date.parse(row.created_at);
    const expiresAtMs = createdMs + this.sessionTtlMs();
    if (!Number.isFinite(createdMs) || nowMs >= expiresAtMs) {
      this.endSession(token);
      return null;
    }
    if (touch) {
      this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token = ?').run(now.toISOString(), tokenHash);
    }
    return {
      staff: { id: row.id, username: row.username, name: row.name, role: row.role },
      created_at: row.created_at,
      expires_at: new Date(expiresAtMs).toISOString(),
      expires_in_ms: Math.max(0, expiresAtMs - nowMs),
    };
  }

  resumeSession(token: string): Staff | null {
    return this.resumeSessionDetails(token, true)?.staff ?? null;
  }

  pruneExpiredSessions(): number {
    const nowMs = this.now().getTime();
    const ttlMs = this.sessionTtlMs();
    const rows = many<{ token: string; created_at: string }>(this.db.prepare('SELECT token, created_at FROM sessions'));
    let removed = 0;
    const del = this.db.prepare('DELETE FROM sessions WHERE token = ?');
    for (const r of rows) {
      const createdMs = Date.parse(r.created_at);
      if (!Number.isFinite(createdMs) || nowMs - createdMs >= ttlMs) {
        del.run(r.token);
        removed += 1;
      }
    }
    return removed;
  }

  listActiveSessions(actor: Actor, currentToken: string): ActiveSessionInfo[] {
    if (actor.staff.role !== 'owner') throw new HubError('permission denied: owner only');
    this.pruneExpiredSessions();
    const currentHash = hashSessionToken(currentToken);
    const ttlMs = this.sessionTtlMs();
    const rows = many<{
      token: string;
      staff_id: string;
      staff_name: string;
      username: string;
      role: Role;
      terminal_id: string;
      created_at: string;
      last_seen_at: string;
    }>(
      this.db.prepare(
        `SELECT ss.token, ss.staff_id, s.name AS staff_name, s.username, s.role,
                ss.terminal_id, ss.created_at, ss.last_seen_at
         FROM sessions ss
         JOIN staff s ON s.id = ss.staff_id
         WHERE s.active = 1
         ORDER BY ss.created_at DESC`,
      ),
    );
    return rows.map((r) => {
      const expiresAtMs = Date.parse(r.created_at) + ttlMs;
      return {
        id: r.token.slice(0, 16),
        staff_id: r.staff_id,
        staff_name: r.staff_name,
        username: r.username,
        role: r.role,
        terminal_id: r.terminal_id,
        created_at: r.created_at,
        last_seen_at: r.last_seen_at,
        expires_at: new Date(expiresAtMs).toISOString(),
        is_current: r.token === currentHash,
      };
    });
  }

  revokeSession(
    actor: Actor,
    currentToken: string,
    cmd: { idempotency_key: string; session_id: string },
  ): { sessions: ActiveSessionInfo[]; revokedHashes: string[] } {
    if (actor.staff.role !== 'owner') throw new HubError('permission denied: owner only');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const sid = typeof cmd.session_id === 'string' ? cmd.session_id.trim() : '';
    if (!/^[0-9a-f]{16}$/i.test(sid)) throw new HubError('รหัสเซสชันไม่ถูกต้อง');
    const revokedHashes: string[] = [];
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['session.revoked'])) return;
      const matches = many<{ token: string; staff_id: string; terminal_id: string }>(
        this.db.prepare('SELECT token, staff_id, terminal_id FROM sessions WHERE substr(token, 1, 16) = ?'),
        sid,
      );
      if (matches.length === 0) throw new HubError('ไม่พบเซสชันที่ต้องการยกเลิก');
      const del = this.db.prepare('DELETE FROM sessions WHERE token = ?');
      for (const m of matches) {
        del.run(m.token);
        revokedHashes.push(m.token);
      }
      this.appendEvent(
        'session.revoked',
        matches[0]!.staff_id,
        {
          session_id: sid,
          target_staff_id: matches[0]!.staff_id,
          target_terminal_id: matches[0]!.terminal_id,
        },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
    });
    return { sessions: this.listActiveSessions(actor, currentToken), revokedHashes };
  }

  revokeAllSessions(
    actor: Actor,
    currentToken: string,
    cmd: { idempotency_key: string; include_self?: boolean },
  ): { sessions: ActiveSessionInfo[]; revokedHashes: string[] } {
    if (actor.staff.role !== 'owner') throw new HubError('permission denied: owner only');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const includeSelf = cmd.include_self === true;
    const currentHash = hashSessionToken(currentToken);
    const revokedHashes: string[] = [];
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['sessions.revoked_all'])) return;
      const targets = includeSelf
        ? many<{ token: string }>(this.db.prepare('SELECT token FROM sessions'))
        : many<{ token: string }>(this.db.prepare('SELECT token FROM sessions WHERE token != ?'), currentHash);
      const del = this.db.prepare('DELETE FROM sessions WHERE token = ?');
      for (const t of targets) {
        del.run(t.token);
        revokedHashes.push(t.token);
      }
      this.appendEvent(
        'sessions.revoked_all',
        'sessions',
        { include_self: includeSelf, count: revokedHashes.length },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
    });
    return { sessions: this.listActiveSessions(actor, currentToken), revokedHashes };
  }

  endSession(token: string): void {
    const raw = String(token);
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(hashSessionToken(raw));
  }

  private receiptTemplate(): ReceiptTemplate {
    const raw = this.settingStr('receipt_template', '');
    if (!raw) return { ...DEFAULT_RECEIPT_TEMPLATE };
    try {
      return normalizeReceiptTemplate(JSON.parse(raw));
    } catch {
      return { ...DEFAULT_RECEIPT_TEMPLATE };
    }
  }

  private requirePromptPaySlip(): boolean {
    return this.settingStr('require_promptpay_slip', '1') !== '0';
  }

  storeInfo(): StoreInfo {
    return {
      store_name: this.settingStr('store_name', 'ร้านอาหาร POS'),
      store_logo: this.settingStr('store_logo', ''),
      receipt_template: this.receiptTemplate(),
      tax_id: this.settingStr('tax_id', '0105500000000'),
      pos_machine_code: this.settingStr('pos_machine_code', 'E010000000001'),
      promptpay_id: this.settingStr('promptpay_id', ''),
      require_promptpay_slip: this.requirePromptPaySlip(),
      vat_rate_bp: this.settingInt('vat_rate_bp'),
      service_charge_rate_bp: this.settingInt('service_charge_rate_bp'),
    };
  }

  itemAvailability(): Record<string, boolean> {
    const rows = many<{ menu_item_id: string; available: number }>(
      this.db.prepare('SELECT menu_item_id, available FROM item_availability'),
    );
    const out: Record<string, boolean> = {};
    for (const r of rows) out[r.menu_item_id] = r.available === 1;
    return out;
  }

  snapshot(role: Role = 'owner'): Snapshot {
    const isKitchen = role === 'kitchen';
    const canSeeShift = role === 'owner' || role === 'manager' || role === 'cashier';
    const activeShiftRow = isKitchen ? undefined : this.activeShiftRow();
    const openIds = isKitchen
      ? []
      : many<{ id: string }>(this.db.prepare("SELECT id FROM orders WHERE status = 'open' ORDER BY id"));
    return {
      config_version: this.settingInt('config_version'),
      store_info: this.storeInfo(),
      menu_categories: this.listCategories(),
      menu_items: this.listMenu(),
      menu_modifiers: this.listModifiers(),
      item_availability: this.itemAvailability(),
      dining_tables: isKitchen ? [] : this.listTables(),
      table_state: isKitchen
        ? []
        : many<TableState>(
            this.db.prepare(
              'SELECT table_id, status, order_id, reserved_name, reserved_phone, reserved_time, reserved_guests, reserved_note FROM table_state',
            ),
          ).map((r) => this.formatTableState(r)),
      open_orders: openIds.map((r) => this.getOrder(r.id)),
      active_shift: canSeeShift && activeShiftRow ? this.buildShiftView(activeShiftRow) : null,
      shift_open: activeShiftRow !== undefined,
    };
  }

  listCategories(): MenuCategory[] {
    return many<MenuCategory>(
      this.db.prepare('SELECT id, name, sort_order FROM menu_categories WHERE active = 1 ORDER BY sort_order, name'),
    );
  }

  listMenu(): MenuItem[] {
    return many<MenuItem>(
      this.db.prepare(
        `SELECT m.id, m.name_th, m.name_en, m.price_satang, m.category, m.station, m.image_url, m.sort_order
         FROM menu_items m
         LEFT JOIN menu_categories c ON c.name = m.category AND c.active = 1
         WHERE m.active = 1
         ORDER BY COALESCE(c.sort_order, 999999), m.category, m.sort_order, m.name_th`,
      ),
    );
  }

  addMenuItem(actor: Actor, cmd: AddMenuItemCmd): MenuItem[] {
    return this.executeMenu(actor, cmd.idempotency_key, () => {
      const m = this.validateMenuFields(cmd);
      const opts = cmd.options !== undefined ? this.validateMenuOptions(cmd.options) : [];
      this.ensureCategory(m.category);
      let sortOrder = m.sort_order;
      if (cmd.sort_order === undefined) {
        const maxOrder = one<{ m: number | null }>(
          this.db.prepare('SELECT MAX(sort_order) AS m FROM menu_items WHERE category = ? AND active = 1'),
          m.category,
        );
        sortOrder = (maxOrder?.m ?? 0) + 1;
      }
      const id = ulid();
      const at = this.now().toISOString();
      const nextVer = this.bumpConfigVersion();
      this.appendEvent(
        'menu.added',
        id,
        { menu_item_id: id, ...m, sort_order: sortOrder, ...(opts.length > 0 ? { options: opts } : {}) },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO menu_items (id, name_th, name_en, price_satang, category, station, image_url, sort_order, config_version, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
        )
        .run(id, m.name_th, m.name_en, m.price_satang, m.category, m.station, m.image_url, sortOrder, nextVer);
      if (opts.length > 0) {
        const insMod = this.db.prepare(
          'INSERT INTO menu_modifiers (id, menu_item_id, name, price_delta_satang, active) VALUES (?, ?, ?, ?, 1)',
        );
        for (const o of opts) insMod.run(ulid(), id, o.name, o.price_delta_satang);
      }
    });
  }

  updateMenuItem(actor: Actor, cmd: UpdateMenuItemCmd): MenuItem[] {
    return this.executeMenu(actor, cmd.idempotency_key, () => {
      const existing = one<{ id: string; sort_order: number }>(
        this.db.prepare('SELECT id, sort_order FROM menu_items WHERE id = ? AND active = 1'),
        String(cmd.menu_item_id),
      );
      if (!existing) throw new HubError('ไม่พบรายการเมนู');
      const m = this.validateMenuFields({
        ...cmd,
        sort_order: cmd.sort_order !== undefined ? cmd.sort_order : existing.sort_order,
      });
      const opts = cmd.options !== undefined ? this.validateMenuOptions(cmd.options) : undefined;
      this.ensureCategory(m.category);
      const at = this.now().toISOString();
      const nextVer = this.bumpConfigVersion();
      this.appendEvent(
        'menu.updated',
        existing.id,
        { menu_item_id: existing.id, ...m, ...(opts !== undefined ? { options: opts } : {}) },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'UPDATE menu_items SET name_th = ?, name_en = ?, price_satang = ?, category = ?, station = ?, image_url = ?, sort_order = ?, config_version = ? WHERE id = ?',
        )
        .run(
          m.name_th,
          m.name_en,
          m.price_satang,
          m.category,
          m.station,
          m.image_url,
          m.sort_order,
          nextVer,
          existing.id,
        );
      if (opts !== undefined) {
        this.db.prepare('UPDATE menu_modifiers SET active = 0 WHERE menu_item_id = ?').run(existing.id);
        const insMod = this.db.prepare(
          'INSERT INTO menu_modifiers (id, menu_item_id, name, price_delta_satang, active) VALUES (?, ?, ?, ?, 1)',
        );
        for (const o of opts) insMod.run(ulid(), existing.id, o.name, o.price_delta_satang);
      }
    });
  }

  // Soft delete: past order_items still reference menu_item_id, so the row survives.
  removeMenuItem(actor: Actor, cmd: RemoveMenuItemCmd): MenuItem[] {
    return this.executeMenu(actor, cmd.idempotency_key, () => {
      const existing = one<{ id: string; name_th: string }>(
        this.db.prepare('SELECT id, name_th FROM menu_items WHERE id = ? AND active = 1'),
        String(cmd.menu_item_id),
      );
      if (!existing) throw new HubError('ไม่พบรายการเมนู');
      const at = this.now().toISOString();
      const nextVer = this.bumpConfigVersion();
      this.appendEvent(
        'menu.removed',
        existing.id,
        { menu_item_id: existing.id, name_th: existing.name_th },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db.prepare('UPDATE menu_items SET active = 0, config_version = ? WHERE id = ?').run(nextVer, existing.id);
      this.db.prepare('UPDATE menu_modifiers SET active = 0 WHERE menu_item_id = ?').run(existing.id);
      this.db.prepare('DELETE FROM item_availability WHERE menu_item_id = ?').run(existing.id);
      this.db.prepare('DELETE FROM recipes WHERE menu_item_id = ?').run(existing.id);
    });
  }

  reorderMenuItems(actor: Actor, cmd: ReorderMenuItemsCmd): MenuItem[] {
    return this.executeMenu(actor, cmd.idempotency_key, () => {
      const category = typeof cmd.category === 'string' ? cmd.category.trim() : '';
      if (!category) throw new HubError('กรุณาระบุหมวดหมู่');
      if (category.length > 40) throw new HubError('ชื่อหมวดหมู่ยาวเกินไป');
      if (!Array.isArray(cmd.item_ids) || cmd.item_ids.length === 0 || cmd.item_ids.length > 500) {
        throw new HubError('รายการลำดับเมนูไม่ถูกต้อง');
      }
      const ids: string[] = [];
      const seen = new Set<string>();
      for (const rawId of cmd.item_ids) {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!id || seen.has(id)) throw new HubError('รายการลำดับเมนูไม่ถูกต้อง');
        seen.add(id);
        ids.push(id);
      }
      const checkStmt = this.db.prepare('SELECT id FROM menu_items WHERE id = ? AND active = 1');
      for (const id of ids) {
        if (!one<{ id: string }>(checkStmt, id)) throw new HubError('ไม่พบรายการเมนู');
      }
      this.ensureCategory(category);
      const existingInCat = many<{ id: string }>(
        this.db.prepare('SELECT id FROM menu_items WHERE category = ? AND active = 1 ORDER BY sort_order, name_th'),
        category,
      );
      const orderedIds = [...ids, ...existingInCat.map((r) => r.id).filter((id) => !seen.has(id))];
      const at = this.now().toISOString();
      const nextVer = this.bumpConfigVersion();
      this.appendEvent('menu.reordered', category, { category, item_ids: orderedIds }, actor, cmd.idempotency_key, at);
      const upd = this.db.prepare(
        'UPDATE menu_items SET category = ?, sort_order = ?, config_version = ? WHERE id = ? AND active = 1',
      );
      for (let i = 0; i < orderedIds.length; i++) {
        upd.run(category, i + 1, nextVer, orderedIds[i]!);
      }
    });
  }

  addCategory(actor: Actor, cmd: AddCategoryCmd): MenuCategory[] {
    return this.executeCategory(actor, cmd.idempotency_key, () => {
      const name = this.validateCategoryName(cmd.name);
      const dup = one<{ id: string }>(
        this.db.prepare('SELECT id FROM menu_categories WHERE name = ? AND active = 1'),
        name,
      );
      if (dup) throw new HubError('มีหมวดหมู่นี้อยู่แล้ว');
      const maxRow = one<{ m: number | null }>(
        this.db.prepare('SELECT MAX(sort_order) AS m FROM menu_categories WHERE active = 1'),
      );
      const sortOrder = (maxRow?.m ?? 0) + 1;
      const id = ulid();
      const at = this.now().toISOString();
      this.bumpConfigVersion();
      this.appendEvent(
        'category.added',
        id,
        { category_id: id, name, sort_order: sortOrder },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare('INSERT INTO menu_categories (id, name, sort_order, active) VALUES (?, ?, ?, 1)')
        .run(id, name, sortOrder);
    });
  }

  renameCategory(actor: Actor, cmd: RenameCategoryCmd): MenuCategory[] {
    return this.executeCategory(actor, cmd.idempotency_key, () => {
      const existing = one<{ id: string; name: string }>(
        this.db.prepare('SELECT id, name FROM menu_categories WHERE id = ? AND active = 1'),
        String(cmd.category_id),
      );
      if (!existing) throw new HubError('ไม่พบหมวดหมู่');
      const name = this.validateCategoryName(cmd.name);
      if (name === existing.name) return;
      const dup = one<{ id: string }>(
        this.db.prepare('SELECT id FROM menu_categories WHERE name = ? AND active = 1 AND id != ?'),
        name,
        existing.id,
      );
      if (dup) throw new HubError('มีหมวดหมู่นี้อยู่แล้ว');
      const at = this.now().toISOString();
      const nextVer = this.bumpConfigVersion();
      this.appendEvent(
        'category.renamed',
        existing.id,
        { category_id: existing.id, old_name: existing.name, name },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db.prepare('UPDATE menu_categories SET name = ? WHERE id = ?').run(name, existing.id);
      this.db
        .prepare('UPDATE menu_items SET category = ?, config_version = ? WHERE category = ? AND active = 1')
        .run(name, nextVer, existing.name);
    });
  }

  removeCategory(actor: Actor, cmd: RemoveCategoryCmd): MenuCategory[] {
    return this.executeCategory(actor, cmd.idempotency_key, () => {
      const existing = one<{ id: string; name: string }>(
        this.db.prepare('SELECT id, name FROM menu_categories WHERE id = ? AND active = 1'),
        String(cmd.category_id),
      );
      if (!existing) throw new HubError('ไม่พบหมวดหมู่');
      const count = one<{ c: number }>(
        this.db.prepare('SELECT COUNT(*) AS c FROM menu_items WHERE category = ? AND active = 1'),
        existing.name,
      )!.c;
      if (count > 0) throw new HubError('ยังมีรายการอาหารอยู่ในหมวดนี้ กรุณาย้ายหรือลบเมนูออกก่อน');
      const at = this.now().toISOString();
      this.bumpConfigVersion();
      this.appendEvent(
        'category.removed',
        existing.id,
        { category_id: existing.id, name: existing.name },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db.prepare('UPDATE menu_categories SET active = 0 WHERE id = ?').run(existing.id);
    });
  }

  reorderCategories(actor: Actor, cmd: ReorderCategoriesCmd): MenuCategory[] {
    return this.executeCategory(actor, cmd.idempotency_key, () => {
      if (!Array.isArray(cmd.category_ids) || cmd.category_ids.length === 0 || cmd.category_ids.length > 200) {
        throw new HubError('รายการลำดับหมวดหมู่ไม่ถูกต้อง');
      }
      const ids: string[] = [];
      const seen = new Set<string>();
      for (const rawId of cmd.category_ids) {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!id || seen.has(id)) throw new HubError('รายการลำดับหมวดหมู่ไม่ถูกต้อง');
        seen.add(id);
        ids.push(id);
      }
      const checkStmt = this.db.prepare('SELECT id FROM menu_categories WHERE id = ? AND active = 1');
      for (const id of ids) {
        if (!one<{ id: string }>(checkStmt, id)) throw new HubError('ไม่พบหมวดหมู่');
      }
      const allActive = many<{ id: string }>(
        this.db.prepare('SELECT id FROM menu_categories WHERE active = 1 ORDER BY sort_order, name'),
      );
      const orderedIds = [...ids, ...allActive.map((r) => r.id).filter((id) => !seen.has(id))];
      const at = this.now().toISOString();
      this.bumpConfigVersion();
      this.appendEvent(
        'category.reordered',
        'menu_categories',
        { category_ids: orderedIds },
        actor,
        cmd.idempotency_key,
        at,
      );
      const upd = this.db.prepare('UPDATE menu_categories SET sort_order = ? WHERE id = ? AND active = 1');
      for (let i = 0; i < orderedIds.length; i++) {
        upd.run(i + 1, orderedIds[i]!);
      }
    });
  }

  // === MENU MODIFIERS ===

  listModifiers(): MenuModifier[] {
    return many<MenuModifier>(
      this.db.prepare(
        'SELECT id, menu_item_id, name, price_delta_satang FROM menu_modifiers WHERE active = 1 ORDER BY id',
      ),
    );
  }

  addModifier(actor: Actor, cmd: AddModifierCmd): MenuModifier[] {
    if (!hasPermission(actor.staff, 'manage_menu')) throw new HubError('permission denied: manage_menu');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['modifier.added'])) return;
      const name = sanitizeText(cmd.name, 40);
      if (!name) throw new HubError('กรุณากรอกชื่อตัวเลือกเสริม');
      if (typeof cmd.name === 'string' && cmd.name.trim().length > 40) throw new HubError('ชื่อตัวเลือกเสริมยาวเกินไป');
      if (
        !Number.isInteger(cmd.price_delta_satang) ||
        cmd.price_delta_satang < 0 ||
        cmd.price_delta_satang > 10_000_000
      ) {
        throw new HubError('ราคาตัวเลือกเสริมไม่ถูกต้อง');
      }
      const menuItemId = cmd.menu_item_id ? String(cmd.menu_item_id) : null;
      if (menuItemId !== null) {
        const exists = one(this.db.prepare('SELECT id FROM menu_items WHERE id = ? AND active = 1'), menuItemId);
        if (!exists) throw new HubError('ไม่พบรายการเมนูที่ระบุ');
      }
      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent(
        'modifier.added',
        id,
        { modifier_id: id, menu_item_id: menuItemId, name, price_delta_satang: cmd.price_delta_satang },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO menu_modifiers (id, menu_item_id, name, price_delta_satang, active) VALUES (?, ?, ?, ?, 1)',
        )
        .run(id, menuItemId, name, cmd.price_delta_satang);
    });
    return this.listModifiers();
  }

  removeModifier(actor: Actor, cmd: RemoveModifierCmd): MenuModifier[] {
    if (!hasPermission(actor.staff, 'manage_menu')) throw new HubError('permission denied: manage_menu');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['modifier.removed'])) return;
      const existing = one<{ id: string; name: string }>(
        this.db.prepare('SELECT id, name FROM menu_modifiers WHERE id = ? AND active = 1'),
        String(cmd.modifier_id),
      );
      if (!existing) throw new HubError('ไม่พบตัวเลือกเสริม');
      this.appendEvent(
        'modifier.removed',
        existing.id,
        { modifier_id: existing.id, name: existing.name },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('UPDATE menu_modifiers SET active = 0 WHERE id = ?').run(existing.id);
    });
    return this.listModifiers();
  }

  // === STORE SETTINGS & PRINTERS ===

  getStoreIdentity(): { tenant_id: string; store_id: string } {
    return {
      tenant_id: this.settingStr('tenant_id', 'tenant-1'),
      store_id: this.settingStr('store_id', 'store-1'),
    };
  }

  // Internal helper for SyncWorker; never expose api_key over WebSocket or HTTP.
  getCloudSyncConfig(): { tenant_id: string; store_id: string; cloud_url: string; api_key: string } {
    return {
      tenant_id: this.settingStr('tenant_id', 'tenant-1'),
      store_id: this.settingStr('store_id', 'store-1'),
      cloud_url: this.settingStr('cloud_sync_url', ''),
      api_key: this.settingStr('cloud_sync_api_key', ''),
    };
  }

  getStoreSettings(actor: Actor): StoreSettings {
    if (!hasPermission(actor.staff, 'manage_settings')) throw new HubError('permission denied: manage_settings');
    const hasWebhookSecret = this.settingStr('promptpay_webhook_secret', '').trim().length > 0;
    const hasCloudSyncApiKey = this.settingStr('cloud_sync_api_key', '').trim().length > 0;
    return {
      store_name: this.settingStr('store_name', 'ร้านอาหาร POS'),
      store_logo: this.settingStr('store_logo', ''),
      receipt_template: this.receiptTemplate(),
      tax_id: this.settingStr('tax_id', '0105500000000'),
      pos_machine_code: this.settingStr('pos_machine_code', 'E010000000001'),
      receipt_prefix: this.settingStr('receipt_prefix', 'ABB'),
      promptpay_id: this.settingStr('promptpay_id', ''),
      require_promptpay_slip: this.requirePromptPaySlip(),
      vat_rate_bp: this.settingInt('vat_rate_bp'),
      service_charge_rate_bp: this.settingInt('service_charge_rate_bp'),
      printers: loadPrinters(this.db),
      tenant_id: this.settingStr('tenant_id', 'tenant-1'),
      store_id: this.settingStr('store_id', 'store-1'),
      cloud_sync_url: this.settingStr('cloud_sync_url', ''),
      // Never return plaintext API key or webhook secret over WebSocket.
      cloud_sync_api_key: '',
      cloud_sync_api_key_set: hasCloudSyncApiKey,
      session_ttl_hours: this.sessionTtlHours(),
      promptpay_webhook_secret: '',
      promptpay_webhook_secret_set: hasWebhookSecret,
    };
  }

  updateStoreSettings(actor: Actor, cmd: UpdateStoreSettingsCmd): { settings: StoreSettings; store_info: StoreInfo } {
    if (!hasPermission(actor.staff, 'manage_settings')) throw new HubError('permission denied: manage_settings');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const s = cmd.settings;
    if (!s || typeof s !== 'object') throw new HubError('ข้อมูลการตั้งค่าไม่ถูกต้อง');

    const store_name = sanitizeText(s.store_name, 81);
    if (!store_name || store_name.length > 80) throw new HubError('กรุณากรอกชื่อร้าน (ไม่เกิน 80 ตัวอักษร)');
    const tax_id = typeof s.tax_id === 'string' ? s.tax_id.replace(/\D/g, '') : '';
    if (tax_id.length !== 13) throw new HubError('เลขประจำตัวผู้เสียภาษีต้องมี 13 หลัก');
    const pos_machine_code = sanitizeText(s.pos_machine_code, 41);
    if (!pos_machine_code || pos_machine_code.length > 40) throw new HubError('กรุณากรอกรหัสเครื่อง POS (ภ.พ.06)');
    const receipt_prefix = typeof s.receipt_prefix === 'string' ? s.receipt_prefix.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{1,8}$/.test(receipt_prefix)) throw new HubError('คำนำหน้าเลขใบเสร็จต้องเป็น A-Z หรือ 0-9 (1-8 ตัว)');
    const promptpay_id = typeof s.promptpay_id === 'string' ? s.promptpay_id.trim() : '';
    if (promptpay_id) {
      try {
        buildPromptPayPayload(promptpay_id);
      } catch {
        throw new HubError('รหัสพร้อมเพย์ไม่ถูกต้อง (ใช้เบอร์โทร 10 หลัก หรือเลขผู้เสียภาษี 13 หลัก)');
      }
    }
    if (!Number.isInteger(s.vat_rate_bp) || s.vat_rate_bp < 0 || s.vat_rate_bp > 5000) {
      throw new HubError('อัตรา VAT ไม่ถูกต้อง');
    }
    if (
      !Number.isInteger(s.service_charge_rate_bp) ||
      s.service_charge_rate_bp < 0 ||
      s.service_charge_rate_bp > 5000
    ) {
      throw new HubError('อัตราค่าบริการไม่ถูกต้อง');
    }
    if (!Array.isArray(s.printers)) throw new HubError('รายการเครื่องพิมพ์ไม่ถูกต้อง');
    if (s.printers.length > 20) throw new HubError('กำหนดเครื่องพิมพ์ได้สูงสุด 20 เครื่อง');
    const printers: PrinterSetting[] = s.printers.map((p) => {
      const host = typeof p?.host === 'string' ? p.host.trim() : '';
      if (!isValidPrinterHost(host)) throw new HubError('IP/Host ของเครื่องพิมพ์ไม่ถูกต้อง');
      const port = Number(p.port ?? 9100);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HubError('Port เครื่องพิมพ์ไม่ถูกต้อง');
      const width = Number(p.width ?? 32);
      if (!Number.isInteger(width) || width < 24 || width > 64) throw new HubError('ความกว้างกระดาษไม่ถูกต้อง');
      const codepage = Number(p.codepage ?? 21);
      if (!Number.isInteger(codepage) || codepage < 0 || codepage > 255) throw new HubError('Codepage ไม่ถูกต้อง');
      const station = typeof p.station === 'string' && p.station.trim() ? p.station.trim().slice(0, 40) : null;
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 40) : (station ?? host);
      const entry: PrinterSetting = { name, station, host, port, codepage, width };
      if (p.print_mode !== undefined) {
        if (p.print_mode !== 'raster' && p.print_mode !== 'text') {
          throw new HubError('โหมดพิมพ์ภาษาไทยไม่ถูกต้อง');
        }
        entry.print_mode = p.print_mode;
      }
      if (p.font_size !== undefined) {
        const fontSize = Number(p.font_size);
        if (!Number.isInteger(fontSize) || fontSize < 18 || fontSize > 40) {
          throw new HubError('ขนาดตัวอักษรต้องอยู่ระหว่าง 18-40');
        }
        entry.font_size = fontSize;
      }
      return entry;
    });

    const existingTenantId = this.settingStr('tenant_id', 'tenant-1');
    const existingStoreId = this.settingStr('store_id', 'store-1');
    const existingCloudUrl = this.settingStr('cloud_sync_url', '');
    const tenant_id =
      s.tenant_id === undefined ? existingTenantId : typeof s.tenant_id === 'string' ? s.tenant_id.trim() : '';
    if (!isValidIdentityId(tenant_id)) {
      throw new HubError('รหัสองค์กร (tenant_id) ต้องเป็น A-Z, a-z, 0-9, -, _ (1-40 ตัวอักษร)');
    }
    const store_id =
      s.store_id === undefined ? existingStoreId : typeof s.store_id === 'string' ? s.store_id.trim() : '';
    if (!isValidIdentityId(store_id)) {
      throw new HubError('รหัสสาขา (store_id) ต้องเป็น A-Z, a-z, 0-9, -, _ (1-40 ตัวอักษร)');
    }
    const cloud_sync_url =
      s.cloud_sync_url === undefined
        ? existingCloudUrl
        : typeof s.cloud_sync_url === 'string'
          ? normalizeCloudSyncUrl(s.cloud_sync_url)
          : (() => {
              throw new HubError('Cloud Sync URL ไม่ถูกต้อง');
            })();
    const existingCloudKey = this.settingStr('cloud_sync_api_key', '');
    const incomingCloudKey = typeof s.cloud_sync_api_key === 'string' ? s.cloud_sync_api_key.trim() : '';
    if (incomingCloudKey.length > 256) throw new HubError('Cloud Sync API Key ยาวเกินไป (สูงสุด 256 ตัวอักษร)');
    const clearCloudKey = s.clear_cloud_sync_api_key === true;
    const cloudKeyChanged = clearCloudKey || incomingCloudKey.length > 0;
    const cloudIdentityChanged =
      tenant_id !== existingTenantId || store_id !== existingStoreId || cloud_sync_url !== existingCloudUrl;
    if ((cloudIdentityChanged || cloudKeyChanged) && actor.staff.role !== 'owner') {
      throw new HubError('เฉพาะเจ้าของร้านเท่านั้นที่แก้ไขข้อมูลเชื่อมต่อ Cloud / รหัสสาขาได้');
    }
    const nextCloudKey = clearCloudKey ? '' : incomingCloudKey.length > 0 ? incomingCloudKey : existingCloudKey;

    const existingRequireSlip = this.requirePromptPaySlip();
    const nextRequireSlip =
      s.require_promptpay_slip === undefined ? existingRequireSlip : Boolean(s.require_promptpay_slip);
    if (nextRequireSlip !== existingRequireSlip && actor.staff.role !== 'owner') {
      throw new HubError('เฉพาะเจ้าของร้านเท่านั้นที่แก้ไขการบังคับถ่ายสลิปพร้อมเพย์ได้');
    }
    const existingTtlHours = this.sessionTtlHours();
    const nextTtlHours = s.session_ttl_hours === undefined ? existingTtlHours : s.session_ttl_hours;
    if (
      !Number.isInteger(nextTtlHours) ||
      nextTtlHours < MIN_SESSION_TTL_HOURS ||
      nextTtlHours > MAX_SESSION_TTL_HOURS
    ) {
      throw new HubError(`อายุเซสชันต้องเป็นจำนวนเต็ม ${MIN_SESSION_TTL_HOURS}-${MAX_SESSION_TTL_HOURS} ชั่วโมง`);
    }
    if (nextTtlHours !== existingTtlHours && actor.staff.role !== 'owner') {
      throw new HubError('เฉพาะเจ้าของร้านเท่านั้นที่แก้ไขระยะเวลาหมดอายุเซสชันได้');
    }
    const existingSecret = this.settingStr('promptpay_webhook_secret', '');
    const incomingSecret = typeof s.promptpay_webhook_secret === 'string' ? s.promptpay_webhook_secret.trim() : '';
    if (incomingSecret.length > 256) throw new HubError('Webhook Secret ยาวเกินไป (สูงสุด 256 ตัวอักษร)');
    const clearSecret = s.clear_promptpay_webhook_secret === true;
    const webhookSecretChanged = clearSecret || incomingSecret.length > 0;
    if (webhookSecretChanged && actor.staff.role !== 'owner') {
      throw new HubError('เฉพาะเจ้าของร้านเท่านั้นที่แก้ไข PromptPay Webhook Secret ได้');
    }
    const nextSecret = clearSecret ? '' : incomingSecret.length > 0 ? incomingSecret : existingSecret;
    const existingLogo = this.settingStr('store_logo', '');
    let nextLogo = existingLogo;
    if (s.store_logo !== undefined) {
      if (typeof s.store_logo !== 'string') throw new HubError('ไฟล์โลโก้ร้านไม่ถูกต้อง');
      const trimmedLogo = s.store_logo.trim();
      if (trimmedLogo.length > 200_000) throw new HubError('รูปโลโก้ร้านมีขนาดใหญ่เกินไป');
      if (trimmedLogo && !/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmedLogo)) {
        throw new HubError('รองรับเฉพาะไฟล์รูปภาพ PNG, JPG หรือ WebP เท่านั้น');
      }
      nextLogo = trimmedLogo;
    }
    const storeLogoChanged = nextLogo !== existingLogo;

    const existingTemplate = this.receiptTemplate();
    const nextTemplate =
      s.receipt_template !== undefined ? normalizeReceiptTemplate(s.receipt_template) : existingTemplate;
    const nextTemplateJson = JSON.stringify(nextTemplate);
    const prevTemplateJson = JSON.stringify(existingTemplate);
    const receiptTemplateChanged = prevTemplateJson !== nextTemplateJson;

    const prevPrintersJson = this.settingStr('printers', '[]');
    const nextPrintersJson = JSON.stringify(printers);
    const printersChanged = prevPrintersJson !== nextPrintersJson;

    const normalized: StoreSettings = {
      store_name,
      store_logo: nextLogo,
      receipt_template: nextTemplate,
      tax_id,
      pos_machine_code,
      receipt_prefix,
      promptpay_id,
      require_promptpay_slip: nextRequireSlip,
      vat_rate_bp: s.vat_rate_bp,
      service_charge_rate_bp: s.service_charge_rate_bp,
      printers,
      tenant_id,
      store_id,
      cloud_sync_url,
      session_ttl_hours: nextTtlHours,
    };

    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['settings.updated'])) return;
      const at = this.now().toISOString();
      // Omit secrets and large base64 images from event log payload; record boolean change flags for auditability.
      this.appendEvent(
        'settings.updated',
        'store',
        {
          store_name: normalized.store_name,
          store_logo_changed: storeLogoChanged,
          receipt_template_changed: receiptTemplateChanged,
          tax_id: normalized.tax_id,
          pos_machine_code: normalized.pos_machine_code,
          receipt_prefix: normalized.receipt_prefix,
          promptpay_id: normalized.promptpay_id,
          require_promptpay_slip: nextRequireSlip,
          vat_rate_bp: normalized.vat_rate_bp,
          service_charge_rate_bp: normalized.service_charge_rate_bp,
          tenant_id: normalized.tenant_id,
          store_id: normalized.store_id,
          cloud_sync_url: normalized.cloud_sync_url,
          cloud_sync_api_key_changed: cloudKeyChanged,
          session_ttl_hours: normalized.session_ttl_hours,
          printers_changed: printersChanged,
          webhook_secret_changed: webhookSecretChanged,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      const set = this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      set.run('store_name', normalized.store_name);
      if (storeLogoChanged) {
        set.run('store_logo', nextLogo);
      }
      if (receiptTemplateChanged || s.receipt_template !== undefined) {
        set.run('receipt_template', nextTemplateJson);
      }
      set.run('tax_id', normalized.tax_id);
      set.run('pos_machine_code', normalized.pos_machine_code);
      set.run('receipt_prefix', normalized.receipt_prefix);
      set.run('promptpay_id', normalized.promptpay_id);
      set.run('require_promptpay_slip', nextRequireSlip ? '1' : '0');
      set.run('vat_rate_bp', String(normalized.vat_rate_bp));
      set.run('service_charge_rate_bp', String(normalized.service_charge_rate_bp));
      set.run('printers', nextPrintersJson);
      set.run('tenant_id', normalized.tenant_id ?? 'tenant-1');
      set.run('store_id', normalized.store_id ?? 'store-1');
      set.run('cloud_sync_url', normalized.cloud_sync_url ?? '');
      set.run('session_ttl_hours', String(nextTtlHours));
      if (cloudKeyChanged) {
        set.run('cloud_sync_api_key', nextCloudKey);
      }
      if (webhookSecretChanged) {
        set.run('promptpay_webhook_secret', nextSecret);
      }
    });

    return { settings: this.getStoreSettings(actor), store_info: this.storeInfo() };
  }

  // PromptPay automatic payment confirmation webhook (POS_DESIGN.md §6, §11 step 10).
  // Fail-closed: rejects all webhook calls unless promptpay_webhook_secret is configured and HMAC-SHA256 matches.
  // When X-Webhook-Timestamp is provided, enforces a ±5 minute replay window.
  confirmPromptPayWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    payload: { idempotency_key: string; order_id: string; amount_satang: number; charge_id?: string },
    timestampHeader?: string,
  ): OrderView {
    const secret = this.settingStr('promptpay_webhook_secret', '').trim();
    if (!secret) {
      throw new HubError('webhook secret not configured');
    }
    if (timestampHeader !== undefined) {
      const trimmedTs = timestampHeader.trim();
      const tsMs = /^\d{10,13}$/.test(trimmedTs)
        ? trimmedTs.length === 10
          ? Number(trimmedTs) * 1000
          : Number(trimmedTs)
        : Date.parse(trimmedTs);
      if (!Number.isFinite(tsMs) || Math.abs(this.now().getTime() - tsMs) > 5 * 60_000) {
        throw new HubError('invalid webhook timestamp');
      }
    }
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const provided = (signatureHeader ?? '').replace(/^sha256=/, '').trim();
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new HubError('invalid webhook signature');
    }
    if (!payload || typeof payload !== 'object') {
      throw new HubError('invalid webhook payload');
    }
    const webhookActor: Actor = {
      staff: { id: 'system:promptpay', username: 'promptpay', name: 'PromptPay Webhook', role: 'cashier' },
      terminal_id: 'psp-webhook',
    };
    const chargeId = typeof payload.charge_id === 'string' ? sanitizeText(payload.charge_id, 80) : undefined;
    const res = this.recordPaymentInternal(
      webhookActor,
      {
        idempotency_key: payload.idempotency_key,
        order_id: payload.order_id,
        method: 'promptpay_dynamic',
        amount_satang: payload.amount_satang,
      },
      'auto',
      chargeId,
    );
    return res.order;
  }

  // === STAFF MANAGEMENT ===

  listStaff(actor: Actor): StaffMember[] {
    if (!hasPermission(actor.staff, 'manage_staff')) throw new HubError('permission denied: manage_staff');
    const rows = many<{ id: string; username: string; name: string; role: Role; active: number }>(
      this.db.prepare('SELECT id, username, name, role, active FROM staff ORDER BY active DESC, role, username'),
    );
    return rows.map((r) => ({ id: r.id, username: r.username, name: r.name, role: r.role, active: r.active === 1 }));
  }

  addStaff(actor: Actor, cmd: AddStaffCmd): StaffMember[] {
    if (!hasPermission(actor.staff, 'manage_staff')) throw new HubError('permission denied: manage_staff');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['staff.added'])) return;
      const username = typeof cmd.username === 'string' ? cmd.username.trim().toLowerCase() : '';
      if (!/^[a-z0-9._-]{2,32}$/.test(username)) {
        throw new HubError('ชื่อผู้ใช้ต้องเป็นตัวอักษรอังกฤษหรือตัวเลข 2-32 ตัวอักษร');
      }
      const name = sanitizeText(cmd.name, 61);
      if (!name || name.length > 60) throw new HubError('กรุณากรอกชื่อพนักงาน');
      const password = typeof cmd.password === 'string' ? cmd.password : '';
      if (password.trim().length < 4 || password.length > MAX_PASSWORD_LENGTH) {
        throw new HubError('รหัสผ่านต้องมี 4-128 ตัวอักษรและไม่ใช่ช่องว่างล้วน');
      }
      if (!isRole(cmd.role)) throw new HubError('บทบาทพนักงานไม่ถูกต้อง');
      if (cmd.role === 'owner' && actor.staff.role !== 'owner') {
        throw new HubError('เฉพาะเจ้าของร้านเท่านั้นที่สร้างบัญชีเจ้าของร้านได้');
      }
      const clash = one(this.db.prepare('SELECT id FROM staff WHERE username = ?'), username);
      if (clash) throw new HubError(`มีชื่อผู้ใช้ "${username}" อยู่แล้ว`);

      const id = ulid();
      const at = this.now().toISOString();
      const ver = this.bumpConfigVersion();
      // Never log raw password or hash in events.
      this.appendEvent(
        'staff.added',
        id,
        { staff_id: id, username, name, role: cmd.role },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO staff (id, username, name, password_hash, role, config_version, active) VALUES (?, ?, ?, ?, ?, ?, 1)',
        )
        .run(id, username, name, hashPassword(password), cmd.role, ver);
    });
    return this.listStaff(actor);
  }

  updateStaff(actor: Actor, cmd: UpdateStaffCmd): StaffMember[] {
    if (!hasPermission(actor.staff, 'manage_staff')) throw new HubError('permission denied: manage_staff');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['staff.updated'])) return;
      const existing = one<{ id: string; username: string; role: Role; active: number }>(
        this.db.prepare('SELECT id, username, role, active FROM staff WHERE id = ?'),
        String(cmd.staff_id),
      );
      if (!existing) throw new HubError('ไม่พบพนักงาน');
      const name = sanitizeText(cmd.name, 61);
      if (!name || name.length > 60) throw new HubError('กรุณากรอกชื่อพนักงาน');
      if (!isRole(cmd.role)) throw new HubError('บทบาทพนักงานไม่ถูกต้อง');
      const active = Boolean(cmd.active);
      if (actor.staff.role !== 'owner' && (existing.role === 'owner' || cmd.role === 'owner')) {
        throw new HubError('เฉพาะเจ้าของร้านเท่านั้นที่แก้ไขบัญชีเจ้าของร้านได้');
      }
      if (existing.id === actor.staff.id && !active) {
        throw new HubError('ไม่สามารถปิดใช้งานบัญชีของตัวเองได้');
      }
      if (existing.role === 'owner' && existing.active === 1 && (!active || cmd.role !== 'owner')) {
        const otherOwners = one<{ c: number }>(
          this.db.prepare("SELECT COUNT(*) AS c FROM staff WHERE role = 'owner' AND active = 1 AND id != ?"),
          existing.id,
        )!.c;
        if (otherOwners === 0) throw new HubError('ต้องมีเจ้าของร้านที่เปิดใช้งานอย่างน้อย 1 คน');
      }
      const password = typeof cmd.password === 'string' && cmd.password.length > 0 ? cmd.password : null;
      if (password !== null && (password.trim().length < 4 || password.length > MAX_PASSWORD_LENGTH)) {
        throw new HubError('รหัสผ่านใหม่ต้องมี 4-128 ตัวอักษรและไม่ใช่ช่องว่างล้วน');
      }

      const at = this.now().toISOString();
      const ver = this.bumpConfigVersion();
      this.appendEvent(
        'staff.updated',
        existing.id,
        { staff_id: existing.id, name, role: cmd.role, active, password_changed: password !== null },
        actor,
        cmd.idempotency_key,
        at,
      );
      if (password !== null) {
        this.db
          .prepare(
            'UPDATE staff SET name = ?, role = ?, active = ?, password_hash = ?, config_version = ? WHERE id = ?',
          )
          .run(name, cmd.role, active ? 1 : 0, hashPassword(password), ver, existing.id);
      } else {
        this.db
          .prepare('UPDATE staff SET name = ?, role = ?, active = ?, config_version = ? WHERE id = ?')
          .run(name, cmd.role, active ? 1 : 0, ver, existing.id);
      }
      if (!active || cmd.role !== existing.role || password !== null) {
        this.db.prepare('DELETE FROM sessions WHERE staff_id = ?').run(existing.id);
      }
    });
    return this.listStaff(actor);
  }

  // === ORDER HISTORY & REFUNDS ===

  listHistory(actor: Actor, dayInput?: string): { business_day: string; entries: OrderHistoryEntry[] } {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    const day =
      typeof dayInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dayInput) ? dayInput : businessDay(this.now());
    const rows = many<{ id: string; table_id: string | null }>(
      this.db.prepare(
        "SELECT id, table_id FROM orders WHERE business_day = ? AND status IN ('closed', 'voided') ORDER BY closed_at DESC, id DESC",
      ),
      day,
    );
    const entries: OrderHistoryEntry[] = rows.map((r) => {
      const order = this.getOrder(r.id);
      const table = r.table_id
        ? one<{ label: string }>(this.db.prepare('SELECT label FROM dining_tables WHERE id = ?'), r.table_id)
        : undefined;
      const receipt = one<{ receipt_no: string }>(
        this.db.prepare(
          "SELECT receipt_no FROM receipts WHERE order_id = ? AND kind = 'abbreviated' ORDER BY id LIMIT 1",
        ),
        r.id,
      );
      const refunded_satang = order.payments
        .filter((p) => p.type === 'refund')
        .reduce((s, p) => s + p.amount_satang, 0);
      return {
        order,
        table_label: table?.label ?? null,
        receipt_no: receipt?.receipt_no ?? null,
        refunded_satang,
      };
    });
    return { business_day: day, entries };
  }

  refundPayment(actor: Actor, cmd: RefundPaymentCmd): { order: OrderView; openDrawer: boolean } {
    if (!hasPermission(actor.staff, 'refund')) throw new HubError('permission denied: refund');
    let openDrawer = false;
    const order = this.execute(cmd.idempotency_key, ['payment.refunded'], () => {
      const o = one<{ id: string; status: OrderStatus; total_satang: number }>(
        this.db.prepare('SELECT id, status, total_satang FROM orders WHERE id = ?'),
        String(cmd.order_id),
      );
      if (!o) throw new HubError('unknown order');
      if (o.status !== 'closed') throw new HubError('คืนเงินได้เฉพาะบิลที่ปิดแล้วเท่านั้น');
      if (!ALLOWED_METHODS.includes(cmd.method)) throw new HubError('วิธีคืนเงินไม่ถูกต้อง');
      const reason = typeof cmd.reason === 'string' ? cmd.reason.trim().slice(0, 200) : '';
      if (!reason) throw new HubError('ต้องระบุเหตุผลการคืนเงิน');
      if (!Number.isSafeInteger(cmd.amount_satang) || cmd.amount_satang < 1 || cmd.amount_satang > MAX_SATANG) {
        throw new HubError('ยอดคืนเงินต้องมากกว่า 0');
      }

      const alreadyRefunded = one<{ s: number }>(
        this.db.prepare(
          "SELECT COALESCE(SUM(amount_satang), 0) AS s FROM payments WHERE order_id = ? AND type = 'refund'",
        ),
        o.id,
      )!.s;
      const refundable = o.total_satang - alreadyRefunded;
      if (cmd.amount_satang > refundable) {
        throw new HubError('ยอดคืนเงินเกินยอดคงเหลือที่คืนได้');
      }
      const activeShift = this.activeShiftRow();
      if (cmd.method === 'cash') {
        if (!activeShift) throw new HubError('กรุณาเปิดกะก่อนคืนเงินสด');
        openDrawer = true;
      }

      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent(
        'payment.refunded',
        o.id,
        {
          payment_id: id,
          order_id: o.id,
          type: 'refund',
          method: cmd.method,
          amount_satang: cmd.amount_satang,
          reason,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          `INSERT INTO payments (id, order_id, shift_id, type, method, amount_satang, tendered_satang, idempotency_key, verified_mode, created_at)
           VALUES (?, ?, ?, 'refund', ?, ?, NULL, ?, 'manual_verified', ?)`,
        )
        .run(id, o.id, activeShift?.id ?? null, cmd.method, cmd.amount_satang, cmd.idempotency_key, at);
      return o.id;
    });
    return { order, openDrawer };
  }

  listTables(): DiningTable[] {
    const rows = many<DiningTable>(
      this.db.prepare('SELECT id, label, zone FROM dining_tables WHERE active = 1 ORDER BY zone, label'),
    );
    return rows.sort((a, b) => {
      const z = (a.zone ?? '').localeCompare(b.zone ?? '', undefined, { numeric: true });
      return z !== 0 ? z : a.label.localeCompare(b.label, undefined, { numeric: true });
    });
  }

  addTable(actor: Actor, cmd: AddTableCmd): DiningTable[] {
    return this.executeTables(actor, cmd.idempotency_key, () => {
      const label = typeof cmd.label === 'string' ? cmd.label.trim() : '';
      if (!label) throw new HubError('ต้องตั้งชื่อโต๊ะ');
      if (label.length > 20) throw new HubError('ชื่อโต๊ะยาวเกินไป');
      const zone = typeof cmd.zone === 'string' && cmd.zone.trim() ? cmd.zone.trim().slice(0, 10) : null;
      const clash = one(this.db.prepare('SELECT id FROM dining_tables WHERE label = ? AND active = 1'), label);
      if (clash) throw new HubError(`มีโต๊ะชื่อ "${label}" อยู่แล้ว`);

      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent('table.added', id, { table_id: id, label, zone }, actor, cmd.idempotency_key, at);
      this.db
        .prepare('INSERT INTO dining_tables (id, label, zone, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, label, zone, at, at);
    });
  }

  // Soft delete: closed orders still point at the row, so it must survive.
  removeTable(actor: Actor, cmd: RemoveTableCmd): DiningTable[] {
    return this.executeTables(actor, cmd.idempotency_key, () => {
      const row = one<{ id: string; label: string }>(
        this.db.prepare('SELECT id, label FROM dining_tables WHERE id = ? AND active = 1'),
        String(cmd.table_id),
      );
      if (!row) throw new HubError('unknown table');
      if (this.getTableState(row.id).status !== 'free') throw new HubError(`โต๊ะ ${row.label} ยังไม่ว่าง ลบไม่ได้`);

      const at = this.now().toISOString();
      this.appendEvent('table.removed', row.id, { table_id: row.id, label: row.label }, actor, cmd.idempotency_key, at);
      this.db.prepare('UPDATE dining_tables SET active = 0, updated_at = ? WHERE id = ?').run(at, row.id);
      this.db.prepare('DELETE FROM table_state WHERE table_id = ?').run(row.id);
    });
  }

  reserveTable(actor: Actor, cmd: ReserveTableCmd): TableState {
    this.requireFloorRole(actor);
    this.requireIdempotencyKey(cmd.idempotency_key);
    const table = one<{ id: string; label: string }>(
      this.db.prepare('SELECT id, label FROM dining_tables WHERE id = ? AND active = 1'),
      String(cmd.table_id),
    );
    if (!table) throw new HubError('ไม่พบโต๊ะนี้');
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['table.reserved'])) return;
      const st = this.getTableState(table.id);
      if (st.status !== 'free') throw new HubError(`โต๊ะ ${table.label} ไม่ว่าง ไม่สามารถจองได้`);
      const name = sanitizeText(cmd.name, 60);
      if (!name) throw new HubError('กรุณากรอกชื่อผู้จอง');
      const phone = sanitizeText(cmd.phone, 30) || null;
      const time = sanitizeText(cmd.time, 30) || null;
      const guests =
        typeof cmd.guests === 'number' && Number.isInteger(cmd.guests) && cmd.guests >= 1 && cmd.guests <= 99
          ? cmd.guests
          : null;
      const note = sanitizeText(cmd.note, 120) || null;
      const at = this.now().toISOString();
      this.appendEvent(
        'table.reserved',
        table.id,
        { table_id: table.id, label: table.label, name, phone, time, guests, note },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          `INSERT INTO table_state (table_id, status, order_id, reserved_name, reserved_phone, reserved_time, reserved_guests, reserved_note, updated_by, updated_at)
           VALUES (?, 'reserved', NULL, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(table_id) DO UPDATE SET
             status = 'reserved', order_id = NULL,
             reserved_name = excluded.reserved_name, reserved_phone = excluded.reserved_phone,
             reserved_time = excluded.reserved_time, reserved_guests = excluded.reserved_guests,
             reserved_note = excluded.reserved_note,
             updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        )
        .run(table.id, name, phone, time, guests, note, actor.staff.id, at);
    });
    return this.getTableState(table.id);
  }

  cancelReservation(actor: Actor, cmd: CancelReservationCmd): TableState {
    this.requireFloorRole(actor);
    this.requireIdempotencyKey(cmd.idempotency_key);
    const table = one<{ id: string; label: string }>(
      this.db.prepare('SELECT id, label FROM dining_tables WHERE id = ? AND active = 1'),
      String(cmd.table_id),
    );
    if (!table) throw new HubError('ไม่พบโต๊ะนี้');
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['table.reservation_cancelled'])) return;
      const st = this.getTableState(table.id);
      if (st.status !== 'reserved') throw new HubError(`โต๊ะ ${table.label} ไม่ได้อยู่ในสถานะจอง`);
      const at = this.now().toISOString();
      this.appendEvent(
        'table.reservation_cancelled',
        table.id,
        { table_id: table.id, label: table.label },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.setTableState(table.id, 'free', null, actor, at);
    });
    return this.getTableState(table.id);
  }

  openOrder(actor: Actor, cmd: OpenOrderCmd): OrderView {
    this.requireFloorRole(actor);
    return this.execute(cmd.idempotency_key, ['order.opened'], () => {
      if (cmd.table_id !== null) {
        if (typeof cmd.table_id !== 'string') throw new HubError('table_id must be a string or null');
        const table = one(this.db.prepare('SELECT id FROM dining_tables WHERE id = ? AND active = 1'), cmd.table_id);
        if (!table) throw new HubError('unknown table');
        const state = this.getTableState(cmd.table_id);
        if (state.status !== 'free' && state.status !== 'reserved') throw new HubError(`table is ${state.status}`);
      }
      const guest_count = cmd.table_id === null ? null : requireGuestCount(cmd.guest_count);

      const now = this.now();
      const { id, order_no, day } = this.nextOrderIdentity(now);
      const opened_at = now.toISOString();
      const vat_rate_bp = this.settingInt('vat_rate_bp');
      const service_charge_rate_bp = this.settingInt('service_charge_rate_bp');

      this.appendEvent(
        'order.opened',
        id,
        {
          order_id: id,
          order_no,
          table_id: cmd.table_id,
          guest_count,
          business_day: day,
          vat_rate_bp,
          service_charge_rate_bp,
          vat_inclusive: 1,
        },
        actor,
        cmd.idempotency_key,
        opened_at,
      );
      this.db
        .prepare(
          `INSERT INTO orders (id, order_no, status, table_id, guest_count, business_day, opened_by, opened_at, service_charge_rate_bp, vat_rate_bp, vat_inclusive)
           VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(
          id,
          order_no,
          cmd.table_id,
          guest_count,
          day,
          actor.staff.id,
          opened_at,
          service_charge_rate_bp,
          vat_rate_bp,
        );
      if (cmd.table_id !== null) this.setTableState(cmd.table_id, 'seated', id, actor, opened_at);
      return id;
    });
  }

  setGuests(actor: Actor, cmd: SetGuestsCmd): OrderView {
    this.requireFloorRole(actor);
    return this.execute(cmd.idempotency_key, ['order.guests_changed'], () => {
      const order = this.requireOpenOrder(cmd.order_id);
      const row = one<{ table_id: string | null }>(
        this.db.prepare('SELECT table_id FROM orders WHERE id = ?'),
        order.id,
      )!;
      if (row.table_id === null) throw new HubError('ออเดอร์กลับบ้านไม่มีจำนวนลูกค้า');
      const guest_count = requireGuestCount(cmd.guest_count);

      this.appendEvent(
        'order.guests_changed',
        order.id,
        { order_id: order.id, guest_count },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('UPDATE orders SET guest_count = ? WHERE id = ?').run(guest_count, order.id);
      return order.id;
    });
  }

  voidOrder(actor: Actor, cmd: VoidOrderCmd): OrderView {
    this.requireFloorRole(actor);
    return this.execute(cmd.idempotency_key, ['order.voided'], () => {
      const order = this.requireOpenOrder(cmd.order_id);
      const payCount = one<{ c: number }>(
        this.db.prepare('SELECT COUNT(*) AS c FROM payments WHERE order_id = ?'),
        order.id,
      )!.c;
      if (payCount > 0) throw new HubError('มีการชำระเงินแล้ว ไม่สามารถยกเลิกบิลได้');

      const sentItems = many<{ id: string; qty: number; unit_price_satang: number }>(
        this.db.prepare(
          "SELECT id, qty, unit_price_satang FROM order_items WHERE order_id = ? AND sent_at IS NOT NULL AND kitchen_status != 'voided'",
        ),
        order.id,
      );
      const reason = sanitizeText(cmd.reason, 200);
      if (sentItems.length > 0) {
        if (!hasPermission(actor.staff, 'void')) throw new HubError('permission denied: void');
        if (!reason) throw new HubError('ต้องระบุเหตุผลในการยกเลิกบิลที่ส่งครัวแล้ว');
      }
      const orderDiscountCount = one<{ c: number }>(
        this.db.prepare('SELECT COUNT(*) AS c FROM order_discounts WHERE order_id = ?'),
        order.id,
      )!.c;
      if (orderDiscountCount > 0 && !hasPermission(actor.staff, 'discount')) {
        throw new HubError('บิลนี้มีส่วนลดอยู่ กรุณาลบส่วนลดหรือให้ผู้จัดการดำเนินการ');
      }
      const orderMods = this.modifiersForOrder(order.id);
      const voidedSentSatang = sentItems.reduce((sum, si) => {
        const modDelta = (orderMods.get(si.id) ?? []).reduce((ms, m) => ms + m.price_delta_satang, 0);
        return sum + si.qty * (si.unit_price_satang + modDelta);
      }, 0);

      const row = one<{ table_id: string | null }>(
        this.db.prepare('SELECT table_id FROM orders WHERE id = ?'),
        order.id,
      )!;
      const at = this.now().toISOString();
      this.appendEvent(
        'order.voided',
        order.id,
        {
          order_id: order.id,
          reason: reason || 'cancelled',
          voided_sent_count: sentItems.length,
          voided_sent_satang: voidedSentSatang,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db.prepare('DELETE FROM order_discounts WHERE order_id = ?').run(order.id);
      this.db.prepare("UPDATE order_items SET kitchen_status = 'voided' WHERE order_id = ?").run(order.id);
      this.db.prepare("UPDATE orders SET status = 'voided', closed_at = ? WHERE id = ?").run(at, order.id);
      this.recompute(order.id);
      if (row.table_id) this.releaseOrReassignTable(row.table_id, order.id, actor, at);
      return order.id;
    });
  }

  // Adds a draft line; it reaches the kitchen only on sendOrder().
  addItem(actor: Actor, cmd: AddItemCmd): OrderView {
    this.requireFloorRole(actor);
    return this.execute(cmd.idempotency_key, ['item.added'], () => {
      const order = this.requireOpenOrder(cmd.order_id);
      const existingCount = one<{ c: number }>(
        this.db.prepare("SELECT COUNT(*) AS c FROM order_items WHERE order_id = ? AND kitchen_status != 'voided'"),
        order.id,
      )!.c;
      if (existingCount >= MAX_ITEMS_PER_ORDER) {
        throw new HubError(`บิลนี้มีรายการอาหารครบจำนวนสูงสุด (${MAX_ITEMS_PER_ORDER} รายการ) แล้ว`);
      }
      const item = one<{ id: string; name_th: string; name_en: string; price_satang: number; station: string }>(
        this.db.prepare(
          'SELECT id, name_th, name_en, price_satang, station FROM menu_items WHERE id = ? AND active = 1',
        ),
        String(cmd.menu_item_id),
      );
      if (!item) throw new HubError('unknown menu item');
      const avail = one<{ available: number }>(
        this.db.prepare('SELECT available FROM item_availability WHERE menu_item_id = ?'),
        item.id,
      );
      if (avail && avail.available === 0) throw new HubError(`"${item.name_th}" หมดชั่วคราว`);

      if (!Number.isInteger(cmd.qty) || cmd.qty < 1) throw new HubError('qty must be a positive integer');
      if (cmd.qty > 999) throw new HubError('จำนวนต่อรายการต้องไม่เกิน 999');
      if (!Array.isArray(cmd.modifiers)) throw new HubError('modifiers must be an array');
      if (cmd.modifiers.length > 20) throw new HubError('เลือกตัวเลือกเสริมได้สูงสุด 20 รายการ');
      const catalogMods = many<{ menu_item_id: string | null; name: string; price_delta_satang: number }>(
        this.db.prepare(
          'SELECT menu_item_id, name, price_delta_satang FROM menu_modifiers WHERE active = 1 AND (menu_item_id IS NULL OR menu_item_id = ?)',
        ),
        item.id,
      );
      // Item-specific modifier overrides global modifier of the same normalized name.
      const catalogByName = new Map<string, { name: string; price_delta_satang: number }>();
      for (const cm of catalogMods) {
        if (cm.menu_item_id === null) {
          catalogByName.set(normalizeModifierKey(cm.name), {
            name: sanitizeText(cm.name, 60),
            price_delta_satang: cm.price_delta_satang,
          });
        }
      }
      for (const cm of catalogMods) {
        if (cm.menu_item_id !== null) {
          catalogByName.set(normalizeModifierKey(cm.name), {
            name: sanitizeText(cm.name, 60),
            price_delta_satang: cm.price_delta_satang,
          });
        }
      }
      const modifiers: { name: string; price_delta_satang: number }[] = [];
      for (const m of cmd.modifiers) {
        if (
          typeof m?.name !== 'string' ||
          !m.name.trim() ||
          m.name.trim().length > 60 ||
          !Number.isSafeInteger(m.price_delta_satang) ||
          m.price_delta_satang < 0 ||
          m.price_delta_satang > 10_000_000
        ) {
          throw new HubError('invalid modifier');
        }
        // Strictly allow only active catalog modifiers (prevents ฿0 add-on fraud via zero-width chars or fake names).
        const catalogEntry = catalogByName.get(normalizeModifierKey(m.name));
        if (!catalogEntry) {
          throw new HubError(`ไม่พบตัวเลือกเสริม "${sanitizeText(m.name, 40)}" ในระบบ กรุณาใส่รายละเอียดในช่องหมายเหตุ`);
        }
        modifiers.push({ name: catalogEntry.name, price_delta_satang: catalogEntry.price_delta_satang });
      }
      const note = sanitizeText(cmd.note, 200) || null;
      const id = ulid();
      const created_at = this.now().toISOString();

      this.appendEvent(
        'item.added',
        order.id,
        {
          order_id: order.id,
          order_item_id: id,
          menu_item_id: item.id,
          name_th: item.name_th,
          name_en: item.name_en,
          qty: cmd.qty,
          unit_price_satang: item.price_satang,
          station: item.station,
          note,
          modifiers,
        },
        actor,
        cmd.idempotency_key,
        created_at,
      );
      this.db
        .prepare(
          'INSERT INTO order_items (id, order_id, menu_item_id, name_th, name_en, qty, unit_price_satang, station, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, order.id, item.id, item.name_th, item.name_en, cmd.qty, item.price_satang, item.station, note);
      const insMod = this.db.prepare(
        'INSERT INTO item_modifiers (id, order_item_id, name, price_delta_satang) VALUES (?, ?, ?, ?)',
      );
      for (const m of modifiers) insMod.run(ulid(), id, m.name, m.price_delta_satang);
      this.recompute(order.id);
      return order.id;
    });
  }

  // Drafts can be removed freely; sent items must be voided (permission + reason).
  removeItem(actor: Actor, cmd: RemoveItemCmd): OrderView {
    this.requireFloorRole(actor);
    return this.execute(cmd.idempotency_key, ['item.removed'], () => {
      const row = this.itemState(cmd.order_item_id);
      const order = this.requireOpenOrder(row.order_id);
      if (row.sent_at !== null) throw new HubError('item already sent to kitchen; void it instead');
      const orderDiscountCount = one<{ c: number }>(
        this.db.prepare('SELECT COUNT(*) AS c FROM order_discounts WHERE order_id = ? AND order_item_id IS NULL'),
        order.id,
      )!.c;
      if (orderDiscountCount > 0 && !hasPermission(actor.staff, 'discount')) {
        throw new HubError('บิลนี้มีส่วนลดอยู่ กรุณาลบส่วนลดหรือให้ผู้จัดการดำเนินการ');
      }
      this.appendEvent(
        'item.removed',
        order.id,
        { order_id: order.id, order_item_id: row.id },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('DELETE FROM order_discounts WHERE order_item_id = ?').run(row.id);
      this.db.prepare('DELETE FROM item_modifiers WHERE order_item_id = ?').run(row.id);
      this.db.prepare('DELETE FROM order_items WHERE id = ?').run(row.id);
      this.recompute(order.id);
      this.assertNotOverpaid(order.id);
      return order.id;
    });
  }

  // Sends every draft line to the kitchen; returns the tickets created by this send.
  sendOrder(actor: Actor, cmd: SendOrderCmd): { order: OrderView; tickets: Ticket[] } {
    this.requireFloorRole(actor);
    let sentAt: string | null = null;
    const order = this.execute(cmd.idempotency_key, ['order.sent'], () => {
      const o = this.requireOpenOrder(cmd.order_id);
      const drafts = many<{ id: string; station: string }>(
        this.db.prepare(
          "SELECT id, station FROM order_items WHERE order_id = ? AND sent_at IS NULL AND kitchen_status != 'voided' ORDER BY id",
        ),
        o.id,
      );
      if (drafts.length === 0) throw new HubError('nothing to send');
      const sent_at = this.now().toISOString();
      this.appendEvent(
        'order.sent',
        o.id,
        {
          order_id: o.id,
          order_item_ids: drafts.map((d) => d.id),
          stations: [...new Set(drafts.map((d) => d.station))],
        },
        actor,
        cmd.idempotency_key,
        sent_at,
      );
      this.db
        .prepare(`UPDATE order_items SET sent_at = ? WHERE id IN (${placeholders(drafts.length)})`)
        .run(sent_at, ...drafts.map((d) => d.id));
      sentAt = sent_at;
      return o.id;
    });
    const tickets = sentAt === null ? [] : this.getTickets(order.id).filter((t) => t.sent_at === sentAt);
    return { order, tickets };
  }

  voidItem(actor: Actor, cmd: VoidItemCmd): OrderView {
    this.requireFloorRole(actor);
    if (!hasPermission(actor.staff, 'void')) throw new HubError('permission denied: void');
    return this.execute(cmd.idempotency_key, ['item.voided'], () => {
      const reason = typeof cmd.reason === 'string' ? cmd.reason.trim().slice(0, 200) : '';
      if (!reason) throw new HubError('reason required');
      const row = this.itemState(cmd.order_item_id);
      const order = this.requireOpenOrder(row.order_id);
      if (row.kitchen_status === 'voided') throw new HubError('item already voided');
      if (row.sent_at === null) throw new HubError('item not sent yet; remove it instead');

      this.appendEvent(
        'item.voided',
        order.id,
        { order_id: order.id, order_item_id: row.id, reason },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('DELETE FROM order_discounts WHERE order_item_id = ?').run(row.id);
      this.db.prepare("UPDATE order_items SET kitchen_status = 'voided' WHERE id = ?").run(row.id);
      this.recompute(order.id);
      this.assertNotOverpaid(order.id);
      return order.id;
    });
  }

  setKitchenStatus(actor: Actor, cmd: SetKitchenStatusCmd): OrderView {
    return this.execute(cmd.idempotency_key, ['item.status_changed'], () => {
      if (!SETTABLE_STATUSES.includes(cmd.status)) throw new HubError('invalid kitchen status');
      const ids = Array.isArray(cmd.order_item_ids) ? [...new Set(cmd.order_item_ids.map(String))] : [];
      if (ids.length === 0) throw new HubError('order_item_ids required');
      if (ids.length > MAX_KITCHEN_STATUS_IDS) throw new HubError('order_item_ids exceeds maximum batch size');
      const rows = many<ItemStateRow>(
        this.db.prepare(
          `SELECT id, order_id, station, kitchen_status, sent_at FROM order_items WHERE id IN (${placeholders(ids.length)})`,
        ),
        ...ids,
      );
      if (rows.length !== ids.length) throw new HubError('unknown order item');
      const orderIds = new Set(rows.map((r) => r.order_id));
      if (orderIds.size !== 1) throw new HubError('items must belong to one order');
      const order = this.requireOpenOrder(rows[0]!.order_id);
      if (rows.some((r) => r.sent_at === null)) throw new HubError('item not sent yet');
      if (rows.some((r) => r.kitchen_status === 'voided')) throw new HubError('item is voided');

      this.appendEvent(
        'item.status_changed',
        order.id,
        { order_id: order.id, order_item_ids: ids, status: cmd.status },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db
        .prepare(`UPDATE order_items SET kitchen_status = ? WHERE id IN (${placeholders(ids.length)})`)
        .run(cmd.status, ...ids);
      return order.id;
    });
  }

  // === PAYMENTS & CLOSE BILL (POS_DESIGN.md §6, §6.1) ===

  // Client-initiated payments can NEVER spoof verified_mode = 'auto' on PromptPay.
  recordPayment(actor: Actor, cmd: RecordPaymentCmd): { order: OrderView; openDrawer: boolean } {
    const verified: VerifiedMode = cmd.method === 'cash' ? 'auto' : 'manual_verified';
    return this.recordPaymentInternal(actor, cmd, verified);
  }

  private recordPaymentInternal(
    actor: Actor,
    cmd: RecordPaymentCmd,
    verifiedMode: VerifiedMode,
    chargeId?: string,
  ): { order: OrderView; openDrawer: boolean } {
    this.requireFloorRole(actor);
    if (!hasPermission(actor.staff, 'take_payment')) throw new HubError('permission denied: take_payment');
    let openDrawer = false;
    const order = this.execute(cmd.idempotency_key, ['payment.recorded'], () => {
      const o = this.requireOpenOrder(cmd.order_id);
      if (!ALLOWED_METHODS.includes(cmd.method)) throw new HubError('วิธีชำระเงินไม่ถูกต้อง');
      if (!Number.isSafeInteger(cmd.amount_satang) || cmd.amount_satang < 1 || cmd.amount_satang > MAX_SATANG) {
        throw new HubError('ยอดชำระต้องมากกว่า 0');
      }
      const view = this.getOrder(o.id);
      if (cmd.amount_satang > view.due_satang) {
        throw new HubError('ยอดชำระเกินยอดคงเหลือ');
      }

      let tendered: number | null = null;
      const verified: VerifiedMode = cmd.method === 'cash' ? 'auto' : verifiedMode;
      const activeShift = this.activeShiftRow();
      if (cmd.method === 'cash') {
        if (!activeShift) throw new HubError('กรุณาเปิดกะก่อนรับชำระด้วยเงินสด');
        tendered = cmd.tendered_satang ?? cmd.amount_satang;
        if (!Number.isSafeInteger(tendered) || tendered < cmd.amount_satang || tendered > MAX_SATANG) {
          throw new HubError('เงินที่รับมาต้องไม่น้อยกว่ายอดชำระ');
        }
        openDrawer = true;
      }

      let slipImageUrl: string | null = null;
      if (cmd.slip_image_url !== undefined && cmd.slip_image_url !== null && cmd.slip_image_url !== '') {
        if (typeof cmd.slip_image_url !== 'string') throw new HubError('รูปสลิปโอนเงินไม่ถูกต้อง');
        const trimmedSlip = cmd.slip_image_url.trim();
        if (trimmedSlip.length > 350_000) throw new HubError('รูปสลิปโอนเงินมีขนาดใหญ่เกินไป');
        if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmedSlip)) {
          throw new HubError('รองรับเฉพาะรูปสลิปประเภท JPG, PNG หรือ WebP เท่านั้น');
        }
        slipImageUrl = trimmedSlip;
      }
      if (
        cmd.method === 'promptpay_static' &&
        verified === 'manual_verified' &&
        this.requirePromptPaySlip() &&
        !slipImageUrl
      ) {
        throw new HubError('กรุณาถ่ายรูปสลิปการโอนก่อนยืนยันการชำระเงิน');
      }

      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent(
        'payment.recorded',
        o.id,
        {
          payment_id: id,
          order_id: o.id,
          type: 'sale',
          method: cmd.method,
          amount_satang: cmd.amount_satang,
          tendered_satang: tendered,
          verified_mode: verified,
          ...(slipImageUrl ? { has_slip_image: true } : {}),
          ...(chargeId ? { charge_id: chargeId } : {}),
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          `INSERT INTO payments (id, order_id, shift_id, type, method, amount_satang, tendered_satang, idempotency_key, verified_mode, slip_image_url, created_at)
           VALUES (?, ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          o.id,
          activeShift?.id ?? null,
          cmd.method,
          cmd.amount_satang,
          tendered,
          cmd.idempotency_key,
          verified,
          slipImageUrl,
          at,
        );
      return o.id;
    });
    return { order, openDrawer };
  }

  closeOrder(actor: Actor, cmd: CloseOrderCmd): { order: OrderView; receipt: ReceiptView } {
    this.requireFloorRole(actor);
    if (!hasPermission(actor.staff, 'take_payment')) throw new HubError('permission denied: take_payment');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['order.closed']);
    if (prior) {
      return { order: this.getOrder(prior.aggregate_id), receipt: this.getReceiptForOrder(prior.aggregate_id)! };
    }

    let receiptId = '';
    const orderId = transaction(this.db, () => {
      const o = this.requireOpenOrder(cmd.order_id);
      const view = this.getOrder(o.id);
      const activeItems = view.items.filter((i) => i.kitchen_status !== 'voided');
      if (activeItems.length === 0) throw new HubError('ไม่มีรายการอาหารในบิล (ใช้ยกเลิกบิลแทน)');
      if (activeItems.some((i) => i.sent_at === null)) {
        throw new HubError('ยังมีรายการที่ยังไม่ส่งครัว กรุณาส่งครัวหรือลบก่อนปิดบิล');
      }
      // Money conservation invariant (§3)
      if (view.paid_satang !== view.total_satang) {
        throw new HubError('ยอดชำระยังไม่ครบตามยอดสุทธิ');
      }

      const at = this.now().toISOString();
      const prefix = this.settingStr('receipt_prefix', 'ABB');
      const nextCounter = this.settingInt('receipt_counter') + 1;
      this.db
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('receipt_counter', ?)")
        .run(String(nextCounter));
      const receipt_no = `${prefix}${String(nextCounter).padStart(8, '0')}`;

      const table = view.table_id
        ? one<{ label: string }>(this.db.prepare('SELECT label FROM dining_tables WHERE id = ?'), view.table_id)
        : undefined;
      const store = this.storeInfo();
      const payload: ReceiptPayload = {
        store_name: store.store_name,
        tax_id: store.tax_id,
        pos_machine_code: store.pos_machine_code,
        order_no: view.order_no,
        table_label: table?.label ?? null,
        guest_count: view.guest_count,
        items: activeItems.map((i) => ({
          name_th: i.name_th,
          qty: i.qty,
          line_satang: i.line_satang,
          modifiers: i.modifiers,
        })),
        subtotal_satang: view.subtotal_satang,
        discount_satang: view.discount_satang,
        service_charge_rate_bp: view.service_charge_rate_bp,
        service_charge_satang: view.service_charge_satang,
        vat_rate_bp: view.vat_rate_bp,
        vat_satang: view.vat_satang,
        total_satang: view.total_satang,
        payments: view.payments
          .filter((p) => p.type === 'sale')
          .map((p) => ({
            method: p.method,
            amount_satang: p.amount_satang,
            tendered_satang: p.tendered_satang,
            change_satang: p.change_satang,
          })),
        cashier_name: actor.staff.name,
      };

      receiptId = ulid();
      this.appendEvent(
        'order.closed',
        o.id,
        {
          order_id: o.id,
          receipt_id: receiptId,
          receipt_no,
          total_satang: view.total_satang,
          vat_satang: view.vat_satang,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO receipts (id, order_id, receipt_no, kind, issued_at, actor_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(receiptId, o.id, receipt_no, 'abbreviated', at, actor.staff.id, JSON.stringify(payload));
      this.db.prepare("UPDATE orders SET status = 'closed', closed_at = ? WHERE id = ?").run(at, o.id);
      if (view.table_id) this.releaseOrReassignTable(view.table_id, o.id, actor, at);
      this.deductInventoryForOrder(o.id, view.order_no, activeItems, actor, cmd.idempotency_key, at);
      return o.id;
    });

    return { order: this.getOrder(orderId), receipt: this.getReceipt(receiptId) };
  }

  // === SALES REPORTS & VAT ภ.พ.30 (§6.1, §6.2b) ===

  salesReport(actor: Actor, fromInput?: string, toInput?: string): SalesReport {
    if (!hasPermission(actor.staff, 'view_reports')) throw new HubError('permission denied: view_reports');
    const today = businessDay(this.now());
    const from_day = typeof fromInput === 'string' && isValidCalendarDate(fromInput) ? fromInput : today;
    const to_day = typeof toInput === 'string' && isValidCalendarDate(toInput) ? toInput : from_day;
    const [start, end] = from_day <= to_day ? [from_day, to_day] : [to_day, from_day];

    const shiftIsoDate = (isoDay: string, deltaDays: number): string => {
      const d = new Date(`${isoDay}T00:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + deltaDays);
      return d.toISOString().slice(0, 10);
    };
    const spanDays = Math.max(
      1,
      Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000) + 1,
    );
    if (spanDays > 366) throw new HubError('ช่วงวันที่รายงานต้องไม่เกิน 366 วัน');
    const prevStart = shiftIsoDate(start, -spanDays);
    const prevEnd = shiftIsoDate(start, -1);

    // Business day runs 05:00+07:00 (= previous UTC day 22:00Z) to next day 04:59:59.999+07:00 (= same UTC day 21:59:59.999Z)
    const windowStartUtc = `${shiftIsoDate(start, -1)}T22:00:00.000Z`;
    const windowEndUtc = `${end}T21:59:59.999Z`;

    const closedOrders = many<{
      id: string;
      business_day: string;
      table_id: string | null;
      table_zone: string | null;
      guest_count: number | null;
      opened_by: string;
      opened_at: string;
      closed_at: string | null;
      subtotal_satang: number;
      discount_satang: number;
      service_charge_satang: number;
      vat_satang: number;
      total_satang: number;
    }>(
      this.db.prepare(
        `SELECT o.id, o.business_day, o.table_id, dt.zone AS table_zone, o.guest_count,
                o.opened_by, o.opened_at, o.closed_at,
                o.subtotal_satang, o.discount_satang, o.service_charge_satang, o.vat_satang, o.total_satang
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id = o.table_id
         WHERE o.status = 'closed' AND o.business_day >= ? AND o.business_day <= ?
         ORDER BY o.business_day, o.opened_at`,
      ),
      start,
      end,
    );

    const prevSummary = one<{ order_count: number; guest_count: number; net_sales_satang: number }>(
      this.db.prepare(
        `SELECT COUNT(*) AS order_count,
                COALESCE(SUM(COALESCE(guest_count, 0)), 0) AS guest_count,
                COALESCE(SUM(total_satang), 0) AS net_sales_satang
         FROM orders WHERE status = 'closed' AND business_day >= ? AND business_day <= ?`,
      ),
      prevStart,
      prevEnd,
    )!;

    const liveOpen = one<{ c: number; s: number }>(
      this.db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(total_satang), 0) AS s FROM orders WHERE status = 'open'"),
    )!;

    const voided_order_count = one<{ c: number }>(
      this.db.prepare(
        `SELECT COUNT(*) AS c FROM orders
         WHERE status = 'voided' AND business_day >= ? AND business_day <= ?
           AND NOT EXISTS (
             SELECT 1 FROM events e
             WHERE e.type = 'order.merged' AND json_extract(e.payload, '$.source_order_id') = orders.id
           )`,
      ),
      start,
      end,
    )!.c;

    const paymentRows = many<{
      business_day: string;
      method: string;
      type: PaymentType;
      verified_mode: string;
      tx_count: number;
      s: number;
    }>(
      this.db.prepare(
        `SELECT o.business_day, p.method, p.type, p.verified_mode, COUNT(*) AS tx_count, COALESCE(SUM(p.amount_satang), 0) AS s
         FROM payments p JOIN orders o ON o.id = p.order_id
         WHERE o.status = 'closed' AND o.business_day >= ? AND o.business_day <= ?
         GROUP BY o.business_day, p.method, p.type, p.verified_mode`,
      ),
      start,
      end,
    );

    const sales_by_method: Record<string, number> = {};
    const payMap = new Map<
      string,
      {
        method: string;
        tx_count: number;
        sale_satang: number;
        refund_satang: number;
        net_satang: number;
        auto_satang: number;
        manual_satang: number;
      }
    >();
    const refundByDay = new Map<string, number>();
    let refund_total_satang = 0;
    let refund_count = 0;
    for (const r of paymentRows) {
      const pm = payMap.get(r.method) ?? {
        method: r.method,
        tx_count: 0,
        sale_satang: 0,
        refund_satang: 0,
        net_satang: 0,
        auto_satang: 0,
        manual_satang: 0,
      };
      if (r.type === 'sale') {
        sales_by_method[r.method] = (sales_by_method[r.method] ?? 0) + r.s;
        pm.tx_count += r.tx_count;
        pm.sale_satang += r.s;
        pm.net_satang += r.s;
        if (r.verified_mode === 'auto') pm.auto_satang += r.s;
        else pm.manual_satang += r.s;
      } else {
        sales_by_method[r.method] = (sales_by_method[r.method] ?? 0) - r.s;
        pm.refund_satang += r.s;
        pm.net_satang -= r.s;
        refund_total_satang += r.s;
        refund_count += r.tx_count;
        refundByDay.set(r.business_day, (refundByDay.get(r.business_day) ?? 0) + r.s);
      }
      payMap.set(r.method, pm);
    }

    const dailyMap = new Map<
      string,
      {
        business_day: string;
        order_count: number;
        guest_count: number;
        gross_sales_satang: number;
        discount_satang: number;
        net_sales_satang: number;
        vat_satang: number;
        refund_satang: number;
      }
    >();
    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      order_count: 0,
      guest_count: 0,
      sales_satang: 0,
    }));
    const zoneMap = new Map<string, { zone: string; order_count: number; guest_count: number; sales_satang: number }>();

    let guest_count = 0;
    let gross_sales_satang = 0;
    let discount_total_satang = 0;
    let service_charge_total_satang = 0;
    let net_sales_satang = 0;
    let vat_total_satang = 0;
    let dineInOrders = 0;
    let dineInGuests = 0;
    let dineInSales = 0;
    let takeawayOrders = 0;
    let takeawaySales = 0;
    let totalDiningMs = 0;
    let diningDurationCount = 0;

    // Staff directory for attribution
    const staffRows = many<{ id: string; name: string; role: string }>(
      this.db.prepare('SELECT id, name, role FROM staff'),
    );
    const staffDirectory = new Map(staffRows.map((s) => [s.id, s]));
    const staffStatsMap = new Map<
      string,
      {
        staff_id: string;
        name: string;
        role: string;
        order_count: number;
        guest_count: number;
        sales_satang: number;
        discount_count: number;
        discount_satang: number;
        void_count: number;
        void_satang: number;
      }
    >();
    const getStaffStat = (id: string) => {
      const existing = staffStatsMap.get(id);
      if (existing) return existing;
      const info = staffDirectory.get(id);
      const created = {
        staff_id: id,
        name: info?.name ?? (id.startsWith('guest:') ? 'ลูกค้าสั่งเอง (QR)' : id),
        role: info?.role ?? (id.startsWith('guest:') ? 'guest' : 'staff'),
        order_count: 0,
        guest_count: 0,
        sales_satang: 0,
        discount_count: 0,
        discount_satang: 0,
        void_count: 0,
        void_satang: 0,
      };
      staffStatsMap.set(id, created);
      return created;
    };

    for (const o of closedOrders) {
      const g = o.guest_count ?? 0;
      guest_count += g;
      gross_sales_satang += o.subtotal_satang;
      discount_total_satang += o.discount_satang;
      service_charge_total_satang += o.service_charge_satang;
      net_sales_satang += o.total_satang;
      vat_total_satang += o.vat_satang;

      if (o.table_id === null) {
        takeawayOrders++;
        takeawaySales += o.total_satang;
      } else {
        dineInOrders++;
        dineInGuests += g;
        dineInSales += o.total_satang;
        if (o.closed_at) {
          const durMs = Date.parse(o.closed_at) - Date.parse(o.opened_at);
          if (durMs >= 0 && durMs <= 86_400_000) {
            totalDiningMs += durMs;
            diningDurationCount++;
          }
        }
      }

      const zoneLabel = o.table_id === null ? 'สั่งกลับบ้าน' : o.table_zone?.trim() ? `หมวด ${o.table_zone.trim()}` : 'อื่นๆ';
      const zStat = zoneMap.get(zoneLabel) ?? { zone: zoneLabel, order_count: 0, guest_count: 0, sales_satang: 0 };
      zStat.order_count++;
      zStat.guest_count += g;
      zStat.sales_satang += o.total_satang;
      zoneMap.set(zoneLabel, zStat);

      const openedMs = Date.parse(o.opened_at);
      if (!Number.isNaN(openedMs)) {
        const bkkHour = new Date(openedMs + 7 * 3_600_000).getUTCHours();
        const bucket = hourly[bkkHour]!;
        bucket.order_count++;
        bucket.guest_count += g;
        bucket.sales_satang += o.total_satang;
      }

      const stStat = getStaffStat(o.opened_by);
      stStat.order_count++;
      stStat.guest_count += g;
      stStat.sales_satang += o.total_satang;

      const d = dailyMap.get(o.business_day) ?? {
        business_day: o.business_day,
        order_count: 0,
        guest_count: 0,
        gross_sales_satang: 0,
        discount_satang: 0,
        net_sales_satang: 0,
        vat_satang: 0,
        refund_satang: refundByDay.get(o.business_day) ?? 0,
      };
      d.order_count++;
      d.guest_count += g;
      d.gross_sales_satang += o.subtotal_satang;
      d.discount_satang += o.discount_satang;
      d.net_sales_satang += o.total_satang;
      d.vat_satang += o.vat_satang;
      dailyMap.set(o.business_day, d);
    }

    // Items sold (non-voided on closed orders)
    const itemRows = many<{
      id: string;
      menu_item_id: string;
      name_th: string | null;
      category: string | null;
      station: string;
      qty: number;
      unit_price_satang: number;
    }>(
      this.db.prepare(
        `SELECT oi.id, oi.menu_item_id, COALESCE(oi.name_th, mi.name_th) AS name_th,
                mi.category, oi.station, oi.qty, oi.unit_price_satang
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         WHERE o.status = 'closed' AND o.business_day >= ? AND o.business_day <= ? AND oi.kitchen_status != 'voided'`,
      ),
      start,
      end,
    );
    const modSumRows = many<{ order_item_id: string; s: number }>(
      this.db.prepare(
        `SELECT im.order_item_id, COALESCE(SUM(im.price_delta_satang), 0) AS s
         FROM item_modifiers im
         JOIN order_items oi ON oi.id = im.order_item_id
         JOIN orders o ON o.id = oi.order_id
         WHERE o.business_day >= ? AND o.business_day <= ?
         GROUP BY im.order_item_id`,
      ),
      start,
      end,
    );
    const modSums = new Map(modSumRows.map((m) => [m.order_item_id, m.s]));

    const topMap = new Map<
      string,
      { menu_item_id: string; name_th: string; category: string; station: string; qty: number; sales_satang: number }
    >();
    const catMap = new Map<string, { category: string; qty: number; menuIds: Set<string>; sales_satang: number }>();
    const stationMap = new Map<string, { station: string; qty: number; sales_satang: number }>();
    let total_items_sold = 0;

    for (const r of itemRows) {
      const lineAmt = r.qty * (r.unit_price_satang + (modSums.get(r.id) ?? 0));
      const cat = r.category?.trim() || 'อื่นๆ';
      total_items_sold += r.qty;

      const cur = topMap.get(r.menu_item_id) ?? {
        menu_item_id: r.menu_item_id,
        name_th: r.name_th ?? '(ลบแล้ว)',
        category: cat,
        station: r.station,
        qty: 0,
        sales_satang: 0,
      };
      cur.qty += r.qty;
      cur.sales_satang += lineAmt;
      topMap.set(r.menu_item_id, cur);

      const catCur = catMap.get(cat) ?? { category: cat, qty: 0, menuIds: new Set<string>(), sales_satang: 0 };
      catCur.qty += r.qty;
      catCur.menuIds.add(r.menu_item_id);
      catCur.sales_satang += lineAmt;
      catMap.set(cat, catCur);

      const stCur = stationMap.get(r.station) ?? { station: r.station, qty: 0, sales_satang: 0 };
      stCur.qty += r.qty;
      stCur.sales_satang += lineAmt;
      stationMap.set(r.station, stCur);
    }

    // Discounts audit (closed orders in date range)
    const discountRows = many<{ reason: string; actor_id: string; amount_satang: number }>(
      this.db.prepare(
        `SELECT od.reason, od.actor_id, od.amount_satang
         FROM order_discounts od
         JOIN orders o ON o.id = od.order_id
         WHERE o.status = 'closed' AND o.business_day >= ? AND o.business_day <= ?`,
      ),
      start,
      end,
    );
    const discountReasonMap = new Map<string, { reason: string; count: number; amount_satang: number }>();
    for (const dr of discountRows) {
      const key = dr.reason.trim() || 'ไม่ระบุเหตุผล';
      const cur = discountReasonMap.get(key) ?? { reason: key, count: 0, amount_satang: 0 };
      cur.count++;
      cur.amount_satang += dr.amount_satang;
      discountReasonMap.set(key, cur);

      const st = getStaffStat(dr.actor_id);
      st.discount_count++;
      st.discount_satang += dr.amount_satang;
    }

    // Voided items & voided whole orders (with sent items) audit
    const voidEvents = many<{ type: string; actor_id: string; payload: string }>(
      this.db.prepare(
        `SELECT e.type, e.actor_id, e.payload
         FROM events e
         JOIN orders o ON o.id = e.aggregate_id
         WHERE e.type IN ('item.voided', 'order.voided') AND o.business_day >= ? AND o.business_day <= ?`,
      ),
      start,
      end,
    );
    const voidedItemsRows = many<{ id: string; qty: number; unit_price_satang: number }>(
      this.db.prepare(
        `SELECT oi.id, oi.qty, oi.unit_price_satang
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.business_day >= ? AND o.business_day <= ? AND oi.kitchen_status = 'voided'`,
      ),
      start,
      end,
    );
    const voidedItemValueMap = new Map<string, number>();
    for (const vi of voidedItemsRows) {
      voidedItemValueMap.set(vi.id, vi.qty * (vi.unit_price_satang + (modSums.get(vi.id) ?? 0)));
    }
    const voidReasonMap = new Map<string, { reason: string; count: number; amount_satang: number }>();
    let voided_items_count = 0;
    let voided_items_satang = 0;
    for (const ev of voidEvents) {
      if (ev.type === 'item.voided') {
        const p = JSON.parse(ev.payload) as { order_item_id?: string; reason?: string };
        const amt = p.order_item_id ? (voidedItemValueMap.get(p.order_item_id) ?? 0) : 0;
        const reason = p.reason?.trim() || 'ไม่ระบุเหตุผล';
        voided_items_count++;
        voided_items_satang += amt;

        const cur = voidReasonMap.get(reason) ?? { reason, count: 0, amount_satang: 0 };
        cur.count++;
        cur.amount_satang += amt;
        voidReasonMap.set(reason, cur);

        const st = getStaffStat(ev.actor_id);
        st.void_count++;
        st.void_satang += amt;
      } else if (ev.type === 'order.voided') {
        const p = JSON.parse(ev.payload) as {
          reason?: string;
          voided_sent_count?: number;
          voided_sent_satang?: number;
        };
        const sentCnt = p.voided_sent_count ?? 0;
        const amt = p.voided_sent_satang ?? 0;
        if (sentCnt <= 0 && amt <= 0) continue;
        const reason = p.reason?.trim() || 'ยกเลิกทั้งบิล';
        voided_items_count += sentCnt;
        voided_items_satang += amt;

        const cur = voidReasonMap.get(reason) ?? { reason, count: 0, amount_satang: 0 };
        cur.count += sentCnt || 1;
        cur.amount_satang += amt;
        voidReasonMap.set(reason, cur);

        const st = getStaffStat(ev.actor_id);
        st.void_count += sentCnt || 1;
        st.void_satang += amt;
      }
    }

    // Shifts & paid-outs in the business-day window
    const shiftRows = many<{
      closed_at: string | null;
      expected_cash_satang: number | null;
      counted_cash_satang: number | null;
      difference_satang: number | null;
    }>(
      this.db.prepare(
        `SELECT closed_at, expected_cash_satang, counted_cash_satang, difference_satang
         FROM shifts WHERE opened_at >= ? AND opened_at <= ?`,
      ),
      windowStartUtc,
      windowEndUtc,
    );
    let closed_shift_count = 0;
    let total_expected_cash_satang = 0;
    let total_counted_cash_satang = 0;
    let total_difference_satang = 0;
    for (const sh of shiftRows) {
      if (sh.closed_at !== null) {
        closed_shift_count++;
        total_expected_cash_satang += sh.expected_cash_satang ?? 0;
        total_counted_cash_satang += sh.counted_cash_satang ?? 0;
        total_difference_satang += sh.difference_satang ?? 0;
      }
    }

    const paidOutAgg = one<{ c: number; s: number }>(
      this.db.prepare(
        'SELECT COUNT(*) AS c, COALESCE(SUM(amount_satang), 0) AS s FROM paid_outs WHERE created_at >= ? AND created_at <= ?',
      ),
      windowStartUtc,
      windowEndUtc,
    )!;

    // Live inventory stock alert snapshot
    const invRows = many<{ low_stock_threshold: number; stock_qty: number }>(
      this.db.prepare(
        `SELECT i.low_stock_threshold,
                COALESCE((SELECT SUM(delta) FROM stock_movements sm WHERE sm.ingredient_id = i.id), 0) AS stock_qty
         FROM ingredients i WHERE i.active = 1`,
      ),
    );
    const low_stock_count = invRows.filter(
      (i) => i.low_stock_threshold > 0 && i.stock_qty <= i.low_stock_threshold,
    ).length;

    return {
      from_day: start,
      to_day: end,
      order_count: closedOrders.length,
      voided_order_count,
      open_order_count: liveOpen.c,
      open_sales_satang: liveOpen.s,
      guest_count,
      total_items_sold,
      avg_order_satang: closedOrders.length > 0 ? roundDiv(net_sales_satang, closedOrders.length) : 0,
      spend_per_head_satang: guest_count > 0 ? roundDiv(net_sales_satang, guest_count) : 0,
      avg_dining_minutes:
        diningDurationCount > 0 ? roundDiv(Math.round(totalDiningMs / 60_000), diningDurationCount) : 0,
      gross_sales_satang,
      discount_total_satang,
      discount_count: discountRows.length,
      service_charge_total_satang,
      net_sales_satang,
      pre_vat_sales_satang: net_sales_satang - vat_total_satang,
      vat_total_satang,
      refund_total_satang,
      refund_count,
      net_after_refund_satang: net_sales_satang - refund_total_satang,
      voided_items_count,
      voided_items_satang,
      paid_outs_count: paidOutAgg.c,
      paid_outs_satang: paidOutAgg.s,
      low_stock_count,
      total_ingredients_count: invRows.length,
      previous_period: {
        from_day: prevStart,
        to_day: prevEnd,
        net_sales_satang: prevSummary.net_sales_satang,
        order_count: prevSummary.order_count,
        guest_count: prevSummary.guest_count,
      },
      channels: {
        dine_in: {
          order_count: dineInOrders,
          guest_count: dineInGuests,
          sales_satang: dineInSales,
          avg_order_satang: dineInOrders > 0 ? roundDiv(dineInSales, dineInOrders) : 0,
        },
        takeaway: {
          order_count: takeawayOrders,
          sales_satang: takeawaySales,
          avg_order_satang: takeawayOrders > 0 ? roundDiv(takeawaySales, takeawayOrders) : 0,
        },
      },
      shifts: {
        shift_count: shiftRows.length,
        closed_shift_count,
        total_expected_cash_satang,
        total_counted_cash_satang,
        total_difference_satang,
      },
      sales_by_method,
      payment_breakdown: [...payMap.values()].sort((a, b) => b.net_satang - a.net_satang),
      daily: [...dailyMap.values()].sort((a, b) => a.business_day.localeCompare(b.business_day)),
      hourly,
      top_items: [...topMap.values()].sort((a, b) => b.sales_satang - a.sales_satang).slice(0, 50),
      by_category: [...catMap.values()]
        .map((c) => ({
          category: c.category,
          qty: c.qty,
          item_count: c.menuIds.size,
          sales_satang: c.sales_satang,
        }))
        .sort((a, b) => b.sales_satang - a.sales_satang),
      by_station: [...stationMap.values()].sort((a, b) => b.sales_satang - a.sales_satang),
      by_zone: [...zoneMap.values()].sort((a, b) => b.sales_satang - a.sales_satang),
      by_staff: [...staffStatsMap.values()].sort((a, b) => b.sales_satang - a.sales_satang),
      discounts_by_reason: [...discountReasonMap.values()].sort((a, b) => b.amount_satang - a.amount_satang),
      voids_by_reason: [...voidReasonMap.values()].sort((a, b) => b.amount_satang - a.amount_satang),
    };
  }

  // === INVENTORY & RECIPES (§6.6) ===

  getInventory(actor: Actor): InventorySnapshot {
    if (!hasPermission(actor.staff, 'manage_inventory')) throw new HubError('permission denied: manage_inventory');
    const rows = many<{ id: string; name: string; unit: string; low_stock_threshold: number; stock_qty: number }>(
      this.db.prepare(
        `SELECT i.id, i.name, i.unit, i.low_stock_threshold,
                COALESCE((SELECT SUM(delta) FROM stock_movements sm WHERE sm.ingredient_id = i.id), 0) AS stock_qty
         FROM ingredients i WHERE i.active = 1 ORDER BY i.name`,
      ),
    );
    const ingredients: IngredientView[] = rows.map((r) => {
      const stock_qty = Math.round(r.stock_qty * 1000) / 1000;
      return {
        id: r.id,
        name: r.name,
        unit: r.unit,
        low_stock_threshold: r.low_stock_threshold,
        stock_qty,
        low_stock: r.low_stock_threshold > 0 && stock_qty <= r.low_stock_threshold,
      };
    });
    const recipes = many<RecipeEntry>(
      this.db.prepare(
        `SELECT r.menu_item_id, r.ingredient_id, r.qty_per_unit
         FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
         WHERE i.active = 1 ORDER BY r.menu_item_id, r.ingredient_id`,
      ),
    );
    const recent_movements = many<StockMovementView>(
      this.db.prepare(
        `SELECT sm.id, sm.ingredient_id, i.name AS ingredient_name, i.unit, sm.delta, sm.kind, sm.ref,
                COALESCE(s.name, sm.actor_id) AS actor_name, sm.created_at
         FROM stock_movements sm
         JOIN ingredients i ON i.id = sm.ingredient_id
         LEFT JOIN staff s ON s.id = sm.actor_id
         ORDER BY sm.id DESC LIMIT 50`,
      ),
    );
    return { ingredients, recipes, recent_movements };
  }

  addIngredient(actor: Actor, cmd: AddIngredientCmd): InventorySnapshot {
    if (!hasPermission(actor.staff, 'manage_inventory')) throw new HubError('permission denied: manage_inventory');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['ingredient.added'])) return;
      const name = typeof cmd.name === 'string' ? cmd.name.trim() : '';
      if (!name || name.length > 60) throw new HubError('กรุณากรอกชื่อวัตถุดิบ');
      const unit = typeof cmd.unit === 'string' ? cmd.unit.trim() : '';
      if (!unit || unit.length > 20) throw new HubError('กรุณาระบุหน่วยนับ (เช่น กรัม, กก., ฟอง)');
      if (
        typeof cmd.low_stock_threshold !== 'number' ||
        !Number.isFinite(cmd.low_stock_threshold) ||
        cmd.low_stock_threshold < 0 ||
        cmd.low_stock_threshold > MAX_INVENTORY_QTY
      ) {
        throw new HubError('จุดแจ้งเตือนสต็อกต่ำไม่ถูกต้อง');
      }
      if (
        cmd.initial_qty !== undefined &&
        (typeof cmd.initial_qty !== 'number' ||
          !Number.isFinite(cmd.initial_qty) ||
          cmd.initial_qty < 0 ||
          cmd.initial_qty > MAX_INVENTORY_QTY)
      ) {
        throw new HubError('จำนวนตั้งต้นไม่ถูกต้อง');
      }
      const threshold = Math.round(cmd.low_stock_threshold * 1000) / 1000;
      const initial =
        cmd.initial_qty !== undefined && cmd.initial_qty > 0 ? Math.round(cmd.initial_qty * 1000) / 1000 : 0;

      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent(
        'ingredient.added',
        id,
        { ingredient_id: id, name, unit, low_stock_threshold: threshold, initial_qty: initial },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare('INSERT INTO ingredients (id, name, unit, low_stock_threshold, active) VALUES (?, ?, ?, ?, 1)')
        .run(id, name, unit, threshold);
      if (initial > 0) {
        this.db
          .prepare(
            "INSERT INTO stock_movements (id, ingredient_id, delta, kind, ref, actor_id, created_at) VALUES (?, ?, ?, 'count', 'ตั้งต้น', ?, ?)",
          )
          .run(ulid(), id, initial, actor.staff.id, at);
      }
    });
    return this.getInventory(actor);
  }

  updateIngredient(actor: Actor, cmd: UpdateIngredientCmd): InventorySnapshot {
    if (!hasPermission(actor.staff, 'manage_inventory')) throw new HubError('permission denied: manage_inventory');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['ingredient.updated'])) return;
      const existing = one<{ id: string }>(
        this.db.prepare('SELECT id FROM ingredients WHERE id = ? AND active = 1'),
        String(cmd.ingredient_id),
      );
      if (!existing) throw new HubError('ไม่พบวัตถุดิบ');
      const name = typeof cmd.name === 'string' ? cmd.name.trim() : '';
      if (!name || name.length > 60) throw new HubError('กรุณากรอกชื่อวัตถุดิบ');
      const unit = typeof cmd.unit === 'string' ? cmd.unit.trim() : '';
      if (!unit || unit.length > 20) throw new HubError('กรุณาระบุหน่วยนับ');
      if (
        typeof cmd.low_stock_threshold !== 'number' ||
        !Number.isFinite(cmd.low_stock_threshold) ||
        cmd.low_stock_threshold < 0 ||
        cmd.low_stock_threshold > MAX_INVENTORY_QTY
      ) {
        throw new HubError('จุดแจ้งเตือนสต็อกต่ำไม่ถูกต้อง');
      }
      const threshold = Math.round(cmd.low_stock_threshold * 1000) / 1000;
      this.appendEvent(
        'ingredient.updated',
        existing.id,
        { ingredient_id: existing.id, name, unit, low_stock_threshold: threshold },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db
        .prepare('UPDATE ingredients SET name = ?, unit = ?, low_stock_threshold = ? WHERE id = ?')
        .run(name, unit, threshold, existing.id);
    });
    return this.getInventory(actor);
  }

  removeIngredient(actor: Actor, cmd: RemoveIngredientCmd): InventorySnapshot {
    if (!hasPermission(actor.staff, 'manage_inventory')) throw new HubError('permission denied: manage_inventory');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['ingredient.removed'])) return;
      const existing = one<{ id: string; name: string }>(
        this.db.prepare('SELECT id, name FROM ingredients WHERE id = ? AND active = 1'),
        String(cmd.ingredient_id),
      );
      if (!existing) throw new HubError('ไม่พบวัตถุดิบ');
      this.appendEvent(
        'ingredient.removed',
        existing.id,
        { ingredient_id: existing.id, name: existing.name },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('UPDATE ingredients SET active = 0 WHERE id = ?').run(existing.id);
      this.db.prepare('DELETE FROM recipes WHERE ingredient_id = ?').run(existing.id);
    });
    return this.getInventory(actor);
  }

  setRecipe(actor: Actor, cmd: SetRecipeCmd): InventorySnapshot {
    if (!hasPermission(actor.staff, 'manage_inventory')) throw new HubError('permission denied: manage_inventory');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['recipe.updated'])) return;
      const menu = one<{ id: string }>(
        this.db.prepare('SELECT id FROM menu_items WHERE id = ? AND active = 1'),
        String(cmd.menu_item_id),
      );
      if (!menu) throw new HubError('ไม่พบรายการเมนู');
      if (!Array.isArray(cmd.items) || cmd.items.length > 100) throw new HubError('ข้อมูลสูตรอาหารไม่ถูกต้อง');

      const seen = new Set<string>();
      const cleaned: { ingredient_id: string; qty_per_unit: number }[] = [];
      for (const r of cmd.items) {
        if (!r || typeof r !== 'object') throw new HubError('ข้อมูลสูตรอาหารไม่ถูกต้อง');
        const ing = one<{ id: string }>(
          this.db.prepare('SELECT id FROM ingredients WHERE id = ? AND active = 1'),
          String(r.ingredient_id),
        );
        if (!ing) throw new HubError('ไม่พบวัตถุดิบในสูตร');
        if (seen.has(ing.id)) throw new HubError('ห้ามใส่วัตถุดิบซ้ำในสูตรเดียวกัน');
        seen.add(ing.id);
        if (
          typeof r.qty_per_unit !== 'number' ||
          !Number.isFinite(r.qty_per_unit) ||
          r.qty_per_unit <= 0 ||
          r.qty_per_unit > MAX_INVENTORY_QTY
        ) {
          throw new HubError('ปริมาณวัตถุดิบในสูตรต้องมากกว่า 0');
        }
        cleaned.push({ ingredient_id: ing.id, qty_per_unit: Math.round(r.qty_per_unit * 1000) / 1000 });
      }

      this.appendEvent(
        'recipe.updated',
        menu.id,
        { menu_item_id: menu.id, items: cleaned },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('DELETE FROM recipes WHERE menu_item_id = ?').run(menu.id);
      const ins = this.db.prepare('INSERT INTO recipes (menu_item_id, ingredient_id, qty_per_unit) VALUES (?, ?, ?)');
      for (const c of cleaned) ins.run(menu.id, c.ingredient_id, c.qty_per_unit);
    });
    return this.getInventory(actor);
  }

  adjustStock(actor: Actor, cmd: AdjustStockCmd): InventorySnapshot {
    if (!hasPermission(actor.staff, 'manage_inventory')) throw new HubError('permission denied: manage_inventory');
    this.requireIdempotencyKey(cmd.idempotency_key);
    transaction(this.db, () => {
      if (this.findPriorEvent(cmd.idempotency_key, ['stock.adjusted'])) return;
      const ing = one<{ id: string }>(
        this.db.prepare('SELECT id FROM ingredients WHERE id = ? AND active = 1'),
        String(cmd.ingredient_id),
      );
      if (!ing) throw new HubError('ไม่พบวัตถุดิบ');
      const allowedKinds: StockMovementKind[] = ['purchase', 'waste', 'count'];
      if (!allowedKinds.includes(cmd.kind)) throw new HubError('ประเภทการปรับสต็อกไม่ถูกต้อง');
      if (typeof cmd.qty !== 'number' || !Number.isFinite(cmd.qty) || cmd.qty < 0 || cmd.qty > MAX_INVENTORY_QTY) {
        throw new HubError('จำนวนไม่ถูกต้อง');
      }
      if ((cmd.kind === 'purchase' || cmd.kind === 'waste') && cmd.qty <= 0) {
        throw new HubError('จำนวนต้องมากกว่า 0');
      }
      const q = Math.round(cmd.qty * 1000) / 1000;
      const cur = one<{ s: number }>(
        this.db.prepare('SELECT COALESCE(SUM(delta), 0) AS s FROM stock_movements WHERE ingredient_id = ?'),
        ing.id,
      )!.s;
      const delta = cmd.kind === 'purchase' ? q : cmd.kind === 'waste' ? -q : Math.round((q - cur) * 1000) / 1000;
      const ref = typeof cmd.ref === 'string' && cmd.ref.trim() ? cmd.ref.trim().slice(0, 80) : null;
      const at = this.now().toISOString();
      this.appendEvent(
        'stock.adjusted',
        ing.id,
        { ingredient_id: ing.id, kind: cmd.kind, delta, ref },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO stock_movements (id, ingredient_id, delta, kind, ref, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(ulid(), ing.id, delta, cmd.kind, ref, actor.staff.id, at);
    });
    return this.getInventory(actor);
  }

  private deductInventoryForOrder(
    orderId: string,
    orderNo: string,
    activeItems: OrderItemView[],
    actor: Actor,
    closeKey: string,
    at: string,
  ): void {
    const totals = new Map<string, number>();
    const recipeStmt = this.db.prepare(
      `SELECT r.ingredient_id, r.qty_per_unit FROM recipes r
       JOIN ingredients i ON i.id = r.ingredient_id
       WHERE r.menu_item_id = ? AND i.active = 1`,
    );
    for (const item of activeItems) {
      const recs = many<{ ingredient_id: string; qty_per_unit: number }>(recipeStmt, item.menu_item_id);
      for (const r of recs) {
        const deduct = Math.round(item.qty * r.qty_per_unit * 1000) / 1000;
        totals.set(r.ingredient_id, Math.round(((totals.get(r.ingredient_id) ?? 0) + deduct) * 1000) / 1000);
      }
    }
    if (totals.size === 0) return;

    const deductions = [...totals.entries()].map(([ingredient_id, qty]) => ({ ingredient_id, delta: -qty }));
    this.appendEvent(
      'stock.deducted',
      orderId,
      { order_id: orderId, order_no: orderNo, deductions },
      actor,
      `${closeKey}:stock`,
      at,
    );
    const ins = this.db.prepare(
      "INSERT INTO stock_movements (id, ingredient_id, delta, kind, ref, actor_id, created_at) VALUES (?, ?, ?, 'sale', ?, ?, ?)",
    );
    for (const d of deductions) {
      ins.run(ulid(), d.ingredient_id, d.delta, `#${orderNo}`, actor.staff.id, at);
    }
  }

  printReceipt(actor: Actor, cmd: ReprintReceiptCmd): { receipt: ReceiptView; shouldPrint: boolean } {
    if (!hasPermission(actor.staff, 'take_payment')) throw new HubError('permission denied: take_payment');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['receipt.printed']);
    if (prior) {
      const parsed = JSON.parse(prior.payload) as { receipt_id: string };
      return { receipt: this.getReceipt(parsed.receipt_id), shouldPrint: false };
    }

    const orig = one<ReceiptRow>(
      this.db.prepare("SELECT * FROM receipts WHERE order_id = ? AND kind = 'abbreviated' ORDER BY id LIMIT 1"),
      String(cmd.order_id),
    );
    if (!orig) throw new HubError('ไม่พบใบเสร็จของบิลนี้');

    const at = this.now().toISOString();
    transaction(this.db, () => {
      this.appendEvent(
        'receipt.printed',
        orig.order_id,
        { order_id: orig.order_id, receipt_id: orig.id, receipt_no: orig.receipt_no },
        actor,
        cmd.idempotency_key,
        at,
      );
    });
    return { receipt: this.getReceipt(orig.id), shouldPrint: true };
  }

  reprintReceipt(actor: Actor, cmd: ReprintReceiptCmd): ReceiptView {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['receipt.reprinted']);
    if (prior) {
      const parsed = JSON.parse(prior.payload) as { receipt_id: string };
      return this.getReceipt(parsed.receipt_id);
    }

    const orig = one<ReceiptRow>(
      this.db.prepare("SELECT * FROM receipts WHERE order_id = ? AND kind = 'abbreviated' ORDER BY id LIMIT 1"),
      String(cmd.order_id),
    );
    if (!orig) throw new HubError('ไม่พบใบเสร็จของบิลนี้');

    const copyId = ulid();
    const at = this.now().toISOString();
    transaction(this.db, () => {
      this.appendEvent(
        'receipt.reprinted',
        orig.order_id,
        { order_id: orig.order_id, receipt_id: copyId, receipt_no: orig.receipt_no },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO receipts (id, order_id, receipt_no, kind, issued_at, actor_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(copyId, orig.order_id, orig.receipt_no, 'copy', at, actor.staff.id, orig.payload);
    });
    return this.getReceipt(copyId);
  }

  // Full tax invoice (ใบกำกับภาษีเต็มรูป — POS_DESIGN.md §6.1)
  issueFullTaxInvoice(actor: Actor, cmd: IssueFullTaxCmd): ReceiptView {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['receipt.full_tax_issued']);
    if (prior) {
      const parsed = JSON.parse(prior.payload) as { receipt_id: string };
      return this.getReceipt(parsed.receipt_id);
    }

    const orig = one<ReceiptRow>(
      this.db.prepare("SELECT * FROM receipts WHERE order_id = ? AND kind = 'abbreviated' ORDER BY id LIMIT 1"),
      String(cmd.order_id),
    );
    if (!orig) throw new HubError('ไม่พบใบกำกับภาษีอย่างย่อของบิลนี้');
    const existingFull = one<{ id: string }>(
      this.db.prepare("SELECT id FROM receipts WHERE order_id = ? AND kind = 'full' LIMIT 1"),
      orig.order_id,
    );
    if (existingFull) throw new HubError('บิลนี้ได้ออกใบกำกับภาษีเต็มรูปไปแล้ว');
    const refunded = one<{ s: number }>(
      this.db.prepare(
        "SELECT COALESCE(SUM(amount_satang), 0) AS s FROM payments WHERE order_id = ? AND type = 'refund'",
      ),
      orig.order_id,
    )!.s;
    if (refunded > 0) throw new HubError('บิลนี้มีการคืนเงินแล้ว ไม่สามารถออกใบกำกับภาษีเต็มรูปได้');

    const name = sanitizeText(cmd.customer?.name, 120);
    if (!name) throw new HubError('กรุณากรอกชื่อผู้ซื้อ / บริษัท');
    const address = sanitizeText(cmd.customer?.address, 240);
    if (!address) throw new HubError('กรุณากรอกที่อยู่ผู้ซื้อ');
    const tax_id = typeof cmd.customer?.tax_id === 'string' ? cmd.customer.tax_id.replace(/\D/g, '') : '';
    if (!/^\d{13}$/.test(tax_id)) throw new HubError('เลขประจำตัวผู้เสียภาษีลูกค้าต้องเป็นตัวเลข 13 หลัก');
    const branch = sanitizeText(cmd.customer?.branch, 40) || 'สำนักงานใหญ่';

    const origPayload = JSON.parse(orig.payload) as ReceiptPayload;
    const fullPayload: ReceiptPayload = {
      ...origPayload,
      cashier_name: actor.staff.name,
      supersedes_receipt_no: orig.receipt_no,
      customer: { name, address, tax_id, branch },
    };

    const receiptId = ulid();
    const at = this.now().toISOString();
    transaction(this.db, () => {
      const existingCounter = one<{ value: string }>(
        this.db.prepare("SELECT value FROM settings WHERE key = 'full_tax_counter'"),
      );
      const nextCounter = (existingCounter ? Number(existingCounter.value) : 0) + 1;
      this.db
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('full_tax_counter', ?)")
        .run(String(nextCounter));
      const receipt_no = `FT${String(nextCounter).padStart(8, '0')}`;

      this.appendEvent(
        'receipt.full_tax_issued',
        orig.order_id,
        {
          order_id: orig.order_id,
          receipt_id: receiptId,
          receipt_no,
          supersedes_receipt_no: orig.receipt_no,
          customer: fullPayload.customer,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO receipts (id, order_id, receipt_no, kind, issued_at, actor_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(receiptId, orig.order_id, receipt_no, 'full', at, actor.staff.id, JSON.stringify(fullPayload));
    });
    return this.getReceipt(receiptId);
  }

  printPreBill(actor: Actor, cmd: { idempotency_key: string; order_id: string }): PreBillView {
    this.requireFloorRole(actor);
    this.requireIdempotencyKey(cmd.idempotency_key);
    const o = this.requireOpenOrder(cmd.order_id);
    const view = this.getOrder(o.id);
    const activeItems = view.items.filter((i) => i.kitchen_status !== 'voided');
    if (activeItems.length === 0) {
      throw new HubError('ไม่มีรายการอาหารในบิลสำหรับพิมพ์ใบเรียกเก็บเงิน');
    }

    const store = this.storeInfo();
    const tableRow = view.table_id
      ? one<{ label: string }>(this.db.prepare('SELECT label FROM dining_tables WHERE id = ?'), view.table_id)
      : undefined;

    let promptpay_payload: string | null = null;
    if (store.promptpay_id && view.due_satang > 0) {
      try {
        promptpay_payload = buildPromptPayPayload(store.promptpay_id, view.due_satang);
      } catch {
        promptpay_payload = null;
      }
    }

    const at = this.now().toISOString();
    const prior = this.findPriorEvent(cmd.idempotency_key, ['order.prebill_printed']);
    if (!prior) {
      transaction(this.db, () => {
        this.appendEvent(
          'order.prebill_printed',
          view.id,
          { order_id: view.id, order_no: view.order_no, total_satang: view.total_satang, due_satang: view.due_satang },
          actor,
          cmd.idempotency_key,
          at,
        );
      });
    }

    return {
      order_id: view.id,
      order_no: view.order_no,
      store_name: store.store_name,
      table_label: tableRow?.label ?? null,
      guest_count: view.guest_count,
      issued_at: at,
      staff_name: actor.staff.name,
      items: activeItems.map((i) => ({
        name_th: i.name_th,
        qty: i.qty,
        line_satang: i.line_satang,
        modifiers: i.modifiers,
      })),
      subtotal_satang: view.subtotal_satang,
      discount_satang: view.discount_satang,
      service_charge_rate_bp: view.service_charge_rate_bp,
      service_charge_satang: view.service_charge_satang,
      vat_rate_bp: view.vat_rate_bp,
      vat_satang: view.vat_satang,
      total_satang: view.total_satang,
      paid_satang: view.paid_satang,
      due_satang: view.due_satang,
      promptpay_id: store.promptpay_id,
      promptpay_payload,
    };
  }

  getReceipt(id: string): ReceiptView {
    const r = one<ReceiptRow>(this.db.prepare('SELECT * FROM receipts WHERE id = ?'), id);
    if (!r) throw new HubError('unknown receipt');
    return {
      id: r.id,
      order_id: r.order_id,
      receipt_no: r.receipt_no,
      kind: r.kind,
      issued_at: r.issued_at,
      actor_id: r.actor_id,
      payload: JSON.parse(r.payload) as ReceiptPayload,
    };
  }

  getReceiptForOrder(order_id: string): ReceiptView | null {
    const r = one<ReceiptRow>(
      this.db.prepare("SELECT * FROM receipts WHERE order_id = ? AND kind = 'abbreviated' ORDER BY id LIMIT 1"),
      order_id,
    );
    return r ? this.getReceipt(r.id) : null;
  }

  // === SHIFTS & CASH DRAWER (POS_DESIGN.md §6.2) ===

  getActiveShift(): ShiftView | null {
    const row = this.activeShiftRow();
    return row ? this.buildShiftView(row) : null;
  }

  openShift(actor: Actor, cmd: OpenShiftCmd): ShiftView {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    this.requireIdempotencyKey(cmd.idempotency_key);
    if (
      !Number.isSafeInteger(cmd.opening_cash_satang) ||
      cmd.opening_cash_satang < 0 ||
      cmd.opening_cash_satang > MAX_SATANG
    ) {
      throw new HubError('ยอดเงินเปิดกะไม่ถูกต้อง');
    }

    const shiftId = transaction(this.db, () => {
      const prior = this.findPriorEvent(cmd.idempotency_key, ['shift.opened']);
      if (prior) return prior.aggregate_id;
      if (this.activeShiftRow()) throw new HubError('มีกะที่เปิดอยู่แล้ว กรุณาปิดกะเดิมก่อน');

      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent(
        'shift.opened',
        id,
        { shift_id: id, opening_cash_satang: cmd.opening_cash_satang },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare('INSERT INTO shifts (id, opened_by, opened_at, opening_cash_satang) VALUES (?, ?, ?, ?)')
        .run(id, actor.staff.id, at, cmd.opening_cash_satang);
      return id;
    });
    const row = one<ShiftRow>(this.db.prepare('SELECT * FROM shifts WHERE id = ?'), shiftId)!;
    return this.buildShiftView(row);
  }

  paidOut(actor: Actor, cmd: PaidOutCmd): { shift: ShiftView; openDrawer: boolean } {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['drawer.paid_out']);
    if (prior) {
      const row = one<ShiftRow>(this.db.prepare('SELECT * FROM shifts WHERE id = ?'), prior.aggregate_id)!;
      // Never re-kick the physical cash drawer on idempotent replay.
      return { shift: this.buildShiftView(row), openDrawer: false };
    }

    const shift = this.activeShiftRow();
    if (!shift) throw new HubError('ยังไม่ได้เปิดกะ');
    if (!Number.isSafeInteger(cmd.amount_satang) || cmd.amount_satang < 1 || cmd.amount_satang > MAX_SATANG) {
      throw new HubError('จำนวนเงินนำออกต้องมากกว่า 0');
    }
    const reason = typeof cmd.reason === 'string' ? cmd.reason.trim().slice(0, 200) : '';
    if (!reason) throw new HubError('ต้องระบุเหตุผลการนำเงินออก');

    const id = ulid();
    const at = this.now().toISOString();
    transaction(this.db, () => {
      this.appendEvent(
        'drawer.paid_out',
        shift.id,
        { paid_out_id: id, shift_id: shift.id, amount_satang: cmd.amount_satang, reason },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO paid_outs (id, shift_id, amount_satang, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(id, shift.id, cmd.amount_satang, reason, actor.staff.id, at);
    });
    return { shift: this.getActiveShift()!, openDrawer: true };
  }

  openDrawer(actor: Actor, cmd: OpenDrawerCmd): { openDrawer: boolean } {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['drawer.opened']);
    if (prior) return { openDrawer: false };

    const shift = this.activeShiftRow();
    if (!shift) throw new HubError('กรุณาเปิดกะก่อนเปิดลิ้นชัก');

    const reason = typeof cmd.reason === 'string' && cmd.reason.trim() ? cmd.reason.trim().slice(0, 200) : 'manual';
    const at = this.now().toISOString();
    transaction(this.db, () => {
      this.appendEvent('drawer.opened', shift.id, { shift_id: shift.id, reason }, actor, cmd.idempotency_key, at);
    });
    return { openDrawer: true };
  }

  closeShift(actor: Actor, cmd: CloseShiftCmd): ZReport {
    if (!hasPermission(actor.staff, 'open_drawer')) throw new HubError('permission denied: open_drawer');
    this.requireIdempotencyKey(cmd.idempotency_key);
    if (
      !Number.isSafeInteger(cmd.counted_cash_satang) ||
      cmd.counted_cash_satang < 0 ||
      cmd.counted_cash_satang > MAX_SATANG
    ) {
      throw new HubError('ยอดเงินสดที่นับได้ไม่ถูกต้อง');
    }

    return transaction(this.db, () => {
      const prior = this.findPriorEvent(cmd.idempotency_key, ['shift.closed']);
      if (prior) {
        const r = one<{ z_report: string }>(
          this.db.prepare('SELECT z_report FROM shifts WHERE id = ?'),
          prior.aggregate_id,
        )!;
        return JSON.parse(r.z_report) as ZReport;
      }

      const shift = this.activeShiftRow();
      if (!shift) throw new HubError('ไม่มีกะที่เปิดอยู่');

      const at = this.now().toISOString();
      const note = typeof cmd.note === 'string' && cmd.note.trim() ? cmd.note.trim().slice(0, 200) : null;
      const view = this.buildShiftView(shift, at);
      const difference = cmd.counted_cash_satang - view.expected_cash_satang;

      const closedOrders = many<{
        id: string;
        order_no: string;
        guest_count: number | null;
        subtotal_satang: number;
        discount_satang: number;
        total_satang: number;
        vat_satang: number;
      }>(
        this.db.prepare(
          "SELECT id, order_no, guest_count, subtotal_satang, discount_satang, total_satang, vat_satang FROM orders WHERE status = 'closed' AND closed_at >= ? AND closed_at <= ?",
        ),
        shift.opened_at,
        at,
      );

      // Reconcile sales_by_method against the closed orders of this shift (plus refunds recorded in this shift)
      // so payments recorded slightly before shift open on orders closed during this shift never skew Z-Report totals.
      const sales_by_method: Record<string, number> = {};
      if (closedOrders.length > 0) {
        const closedIds = closedOrders.map((o) => o.id);
        const closedOrderSales = many<{ method: string; s: number }>(
          this.db.prepare(
            `SELECT method, COALESCE(SUM(amount_satang), 0) AS s FROM payments
             WHERE type = 'sale' AND order_id IN (${placeholders(closedIds.length)})
             GROUP BY method`,
          ),
          ...closedIds,
        );
        for (const r of closedOrderSales) {
          sales_by_method[r.method] = (sales_by_method[r.method] ?? 0) + r.s;
        }
      }
      const shiftRefunds = many<{ method: string; s: number }>(
        this.db.prepare(
          `SELECT method, COALESCE(SUM(amount_satang), 0) AS s FROM payments
           WHERE type = 'refund' AND (shift_id = ? OR (shift_id IS NULL AND created_at >= ? AND created_at <= ?))
           GROUP BY method`,
        ),
        shift.id,
        shift.opened_at,
        at,
      );
      for (const r of shiftRefunds) {
        sales_by_method[r.method] = (sales_by_method[r.method] ?? 0) - r.s;
      }

      const voidEvents = many<{ type: string; aggregate_id: string; payload: string; actor_name: string }>(
        this.db.prepare(
          `SELECT e.type, e.aggregate_id, e.payload, COALESCE(s.name, e.actor_id) AS actor_name
           FROM events e LEFT JOIN staff s ON s.id = e.actor_id
           WHERE e.type IN ('item.voided', 'order.voided') AND e.created_at >= ? AND e.created_at <= ? ORDER BY e.id`,
        ),
        shift.opened_at,
        at,
      );
      const voids: ZReport['voids'] = [];
      for (const ev of voidEvents) {
        if (ev.type === 'item.voided') {
          const p = JSON.parse(ev.payload) as { order_id: string; order_item_id: string; reason: string };
          const ord = one<{ order_no: string }>(
            this.db.prepare('SELECT order_no FROM orders WHERE id = ?'),
            p.order_id,
          );
          const it = one<{ name_th: string | null; qty: number; unit_price_satang: number }>(
            this.db.prepare(
              'SELECT COALESCE(oi.name_th, mi.name_th) AS name_th, oi.qty, oi.unit_price_satang FROM order_items oi LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id WHERE oi.id = ?',
            ),
            p.order_item_id,
          );
          const modDelta = one<{ s: number }>(
            this.db.prepare(
              'SELECT COALESCE(SUM(price_delta_satang), 0) AS s FROM item_modifiers WHERE order_item_id = ?',
            ),
            p.order_item_id,
          )!.s;
          voids.push({
            order_no: ord?.order_no ?? '-',
            item_name: it?.name_th ?? '-',
            amount_satang: it ? it.qty * (it.unit_price_satang + modDelta) : 0,
            reason: p.reason,
            actor_name: ev.actor_name,
          });
        } else if (ev.type === 'order.voided') {
          const p = JSON.parse(ev.payload) as {
            order_id: string;
            reason: string;
            voided_sent_count?: number;
            voided_sent_satang?: number;
          };
          if (!p.voided_sent_count && !p.voided_sent_satang) continue;
          const ord = one<{ order_no: string }>(
            this.db.prepare('SELECT order_no FROM orders WHERE id = ?'),
            p.order_id,
          );
          voids.push({
            order_no: ord?.order_no ?? '-',
            item_name: `ยกเลิกทั้งบิล (${p.voided_sent_count ?? 0} รายการ)`,
            amount_satang: p.voided_sent_satang ?? 0,
            reason: p.reason,
            actor_name: ev.actor_name,
          });
        }
      }

      const discountRows = many<{ order_no: string; amount_satang: number; reason: string; actor_name: string }>(
        this.db.prepare(
          `SELECT o.order_no, d.amount_satang, d.reason, COALESCE(s.name, d.actor_id) AS actor_name
           FROM order_discounts d
           JOIN orders o ON o.id = d.order_id
           LEFT JOIN staff s ON s.id = d.actor_id
           WHERE o.status = 'closed' AND o.closed_at >= ? AND o.closed_at <= ?
           ORDER BY d.id`,
        ),
        shift.opened_at,
        at,
      );

      const report: ZReport = {
        shift_id: shift.id,
        store_name: this.storeInfo().store_name,
        opened_by_name: view.opened_by_name,
        closed_by_name: actor.staff.name,
        opened_at: shift.opened_at,
        closed_at: at,
        order_count: closedOrders.length,
        guest_count: closedOrders.reduce((s, o) => s + (o.guest_count ?? 0), 0),
        gross_sales_satang: closedOrders.reduce((s, o) => s + o.subtotal_satang, 0),
        discount_total_satang: closedOrders.reduce((s, o) => s + o.discount_satang, 0),
        net_sales_satang: closedOrders.reduce((s, o) => s + o.total_satang, 0),
        vat_total_satang: closedOrders.reduce((s, o) => s + o.vat_satang, 0),
        sales_by_method,
        opening_cash_satang: shift.opening_cash_satang,
        cash_sales_satang: view.cash_sales_satang,
        cash_refunds_satang: view.cash_refunds_satang,
        paid_outs_satang: view.paid_outs_satang,
        expected_cash_satang: view.expected_cash_satang,
        counted_cash_satang: cmd.counted_cash_satang,
        difference_satang: difference,
        voids,
        discounts: discountRows,
        paid_outs: view.paid_outs,
        note,
      };

      this.appendEvent(
        'shift.closed',
        shift.id,
        {
          shift_id: shift.id,
          expected_cash_satang: view.expected_cash_satang,
          counted_cash_satang: cmd.counted_cash_satang,
          difference_satang: difference,
          note,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          `UPDATE shifts SET closed_by = ?, closed_at = ?, expected_cash_satang = ?, counted_cash_satang = ?, difference_satang = ?, note = ?, z_report = ?
           WHERE id = ?`,
        )
        .run(
          actor.staff.id,
          at,
          view.expected_cash_satang,
          cmd.counted_cash_satang,
          difference,
          note,
          JSON.stringify(report),
          shift.id,
        );
      return report;
    });
  }

  // === DISCOUNTS (POS_DESIGN.md §6.4) ===

  applyDiscount(actor: Actor, cmd: ApplyDiscountCmd): OrderView {
    this.requireFloorRole(actor);
    if (!hasPermission(actor.staff, 'discount')) throw new HubError('permission denied: discount');
    return this.execute(cmd.idempotency_key, ['discount.applied'], () => {
      const reason = typeof cmd.reason === 'string' ? cmd.reason.trim().slice(0, 200) : '';
      if (!reason) throw new HubError('ต้องระบุเหตุผลการให้ส่วนลด');
      const o = this.requireOpenOrder(cmd.order_id);
      const view = this.getOrder(o.id);

      const itemLevelDiscountsTotal = view.discounts
        .filter((d) => d.order_item_id !== null)
        .reduce((s, d) => s + d.amount_satang, 0);

      let base = Math.max(0, view.subtotal_satang - itemLevelDiscountsTotal);
      let orderItemId: string | null = null;
      let itemRemaining = 0;
      if (cmd.order_item_id) {
        const it = view.items.find((i) => i.id === cmd.order_item_id && i.kitchen_status !== 'voided');
        if (!it) throw new HubError('ไม่พบรายการอาหารสำหรับลดราคา');
        const alreadyOnItem = view.discounts
          .filter((d) => d.order_item_id === it.id)
          .reduce((s, d) => s + d.amount_satang, 0);
        itemRemaining = it.line_satang - alreadyOnItem;
        if (itemRemaining <= 0) throw new HubError('รายการนี้ลดราคาเต็มจำนวนแล้ว');
        base = itemRemaining;
        orderItemId = it.id;
      }
      if (base <= 0) throw new HubError('ยอดรวมเป็น 0 ไม่สามารถให้ส่วนลดได้');

      let amount_satang: number;
      let value_bp: number | null = null;
      if (cmd.kind === 'percent') {
        if (!Number.isInteger(cmd.value_bp) || cmd.value_bp! < 1 || cmd.value_bp! > 10000) {
          throw new HubError('เปอร์เซ็นต์ส่วนลดต้องอยู่ระหว่าง 0.01% ถึง 100%');
        }
        value_bp = cmd.value_bp!;
        amount_satang = resolvePercentDiscount(base, value_bp);
      } else if (cmd.kind === 'amount') {
        if (!Number.isSafeInteger(cmd.amount_satang) || cmd.amount_satang! < 1 || cmd.amount_satang! > MAX_SATANG) {
          throw new HubError('จำนวนเงินส่วนลดต้องมากกว่า 0');
        }
        amount_satang = cmd.amount_satang!;
      } else {
        throw new HubError('ประเภทส่วนลดไม่ถูกต้อง');
      }

      if (amount_satang <= 0) throw new HubError('จำนวนส่วนลดต้องมากกว่า 0');
      if (orderItemId !== null && amount_satang > itemRemaining) {
        throw new HubError('ส่วนลดรายการเกินราคาของรายการอาหารนี้');
      }
      if (view.discount_satang + amount_satang > view.subtotal_satang) {
        throw new HubError('ส่วนลดรวมเกินยอดรวมอาหาร');
      }

      const id = ulid();
      const at = this.now().toISOString();
      this.appendEvent(
        'discount.applied',
        o.id,
        {
          discount_id: id,
          order_id: o.id,
          order_item_id: orderItemId,
          kind: cmd.kind,
          value_bp,
          amount_satang,
          reason,
        },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db
        .prepare(
          'INSERT INTO order_discounts (id, order_id, order_item_id, kind, value_bp, amount_satang, reason, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, o.id, orderItemId, cmd.kind, value_bp, amount_satang, reason, actor.staff.id);
      this.recompute(o.id);
      this.assertNotOverpaid(o.id);
      return o.id;
    });
  }

  removeDiscount(actor: Actor, cmd: RemoveDiscountCmd): OrderView {
    this.requireFloorRole(actor);
    if (!hasPermission(actor.staff, 'discount')) throw new HubError('permission denied: discount');
    return this.execute(cmd.idempotency_key, ['discount.removed'], () => {
      const d = one<{ id: string; order_id: string }>(
        this.db.prepare('SELECT id, order_id FROM order_discounts WHERE id = ?'),
        String(cmd.discount_id),
      );
      if (!d) throw new HubError('ไม่พบรายการส่วนลด');
      const o = this.requireOpenOrder(d.order_id);

      this.appendEvent(
        'discount.removed',
        o.id,
        { discount_id: d.id, order_id: o.id },
        actor,
        cmd.idempotency_key,
        this.now().toISOString(),
      );
      this.db.prepare('DELETE FROM order_discounts WHERE id = ?').run(d.id);
      this.recompute(o.id);
      return o.id;
    });
  }

  // === TABLE OPERATIONS (POS_DESIGN.md §6.3) ===

  moveTable(actor: Actor, cmd: MoveTableCmd): { order: OrderView; affected_table_ids: string[] } {
    this.requireFloorRole(actor);
    const affected = new Set<string>();
    const order = this.execute(cmd.idempotency_key, ['order.moved_table'], () => {
      const o = this.requireOpenOrder(cmd.order_id);
      const row = one<{ table_id: string | null }>(this.db.prepare('SELECT table_id FROM orders WHERE id = ?'), o.id)!;
      if (!row.table_id) throw new HubError('ออเดอร์กลับบ้านไม่สามารถย้ายโต๊ะได้');
      if (row.table_id === cmd.to_table_id) throw new HubError('อยู่โต๊ะนี้อยู่แล้ว');

      const target = one<{ id: string }>(
        this.db.prepare('SELECT id FROM dining_tables WHERE id = ? AND active = 1'),
        String(cmd.to_table_id),
      );
      if (!target) throw new HubError('ไม่พบโต๊ะปลายทาง');
      if (this.getTableState(target.id).status !== 'free') throw new HubError('โต๊ะปลายทางไม่ว่าง');

      const at = this.now().toISOString();
      this.appendEvent(
        'order.moved_table',
        o.id,
        { order_id: o.id, from_table_id: row.table_id, to_table_id: target.id },
        actor,
        cmd.idempotency_key,
        at,
      );
      this.db.prepare('UPDATE orders SET table_id = ? WHERE id = ?').run(target.id, o.id);
      this.releaseOrReassignTable(row.table_id, o.id, actor, at);
      this.setTableState(target.id, 'seated', o.id, actor, at);
      affected.add(row.table_id);
      affected.add(target.id);
      return o.id;
    });
    return { order, affected_table_ids: [...affected] };
  }

  mergeOrders(
    actor: Actor,
    cmd: MergeOrdersCmd,
  ): { source: OrderView; target: OrderView; affected_table_ids: string[] } {
    this.requireFloorRole(actor);
    this.requireIdempotencyKey(cmd.idempotency_key);
    const prior = this.findPriorEvent(cmd.idempotency_key, ['order.merged']);
    if (prior) {
      const p = JSON.parse(prior.payload) as { source_order_id: string; target_order_id: string };
      return {
        source: this.getOrder(p.source_order_id),
        target: this.getOrder(p.target_order_id),
        affected_table_ids: [],
      };
    }

    const affected = new Set<string>();
    transaction(this.db, () => {
      if (cmd.source_order_id === cmd.target_order_id) throw new HubError('ไม่สามารถรวมบิลเดียวกันได้');
      const src = this.requireOpenOrder(cmd.source_order_id);
      const tgt = this.requireOpenOrder(cmd.target_order_id);

      const srcPay = one<{ c: number }>(
        this.db.prepare('SELECT COUNT(*) AS c FROM payments WHERE order_id = ?'),
        src.id,
      )!.c;
      if (srcPay > 0) throw new HubError('บิลต้นทางมีการชำระเงินแล้ว ไม่สามารถรวมได้');

      const srcRow = one<{ table_id: string | null; guest_count: number | null }>(
        this.db.prepare('SELECT table_id, guest_count FROM orders WHERE id = ?'),
        src.id,
      )!;
      const tgtRow = one<{ table_id: string | null; guest_count: number | null }>(
        this.db.prepare('SELECT table_id, guest_count FROM orders WHERE id = ?'),
        tgt.id,
      )!;

      const itemsToMove = many<{ id: string }>(
        this.db.prepare("SELECT id FROM order_items WHERE order_id = ? AND kitchen_status != 'voided'"),
        src.id,
      );
      const removedDiscounts = many<{ id: string; amount_satang: number }>(
        this.db.prepare('SELECT id, amount_satang FROM order_discounts WHERE order_id = ?'),
        src.id,
      );
      if (removedDiscounts.length > 0 && !hasPermission(actor.staff, 'discount')) {
        throw new HubError('บิลต้นทางมีส่วนลดอยู่ กรุณาลบส่วนลดหรือให้ผู้จัดการดำเนินการ');
      }
      const at = this.now().toISOString();
      this.appendEvent(
        'order.merged',
        tgt.id,
        {
          source_order_id: src.id,
          target_order_id: tgt.id,
          moved_item_ids: itemsToMove.map((i) => i.id),
          removed_discount_ids: removedDiscounts.map((d) => d.id),
        },
        actor,
        cmd.idempotency_key,
        at,
      );

      // Discounts do not follow items across merge (§6.3).
      this.db.prepare('DELETE FROM order_discounts WHERE order_id = ?').run(src.id);
      if (itemsToMove.length > 0) {
        this.db
          .prepare(`UPDATE order_items SET order_id = ? WHERE id IN (${placeholders(itemsToMove.length)})`)
          .run(tgt.id, ...itemsToMove.map((i) => i.id));
      }
      if (tgtRow.table_id !== null && srcRow.guest_count) {
        const nextGuests = Math.min(MAX_GUESTS, (tgtRow.guest_count ?? 0) + srcRow.guest_count);
        this.db.prepare('UPDATE orders SET guest_count = ? WHERE id = ?').run(nextGuests, tgt.id);
      }
      this.db.prepare("UPDATE orders SET status = 'voided', closed_at = ? WHERE id = ?").run(at, src.id);
      this.recompute(src.id);
      this.recompute(tgt.id);

      if (srcRow.table_id) {
        this.releaseOrReassignTable(srcRow.table_id, src.id, actor, at);
        affected.add(srcRow.table_id);
      }
      if (tgtRow.table_id) affected.add(tgtRow.table_id);
    });

    return {
      source: this.getOrder(cmd.source_order_id),
      target: this.getOrder(cmd.target_order_id),
      affected_table_ids: [...affected],
    };
  }

  // === ITEM AVAILABILITY / "86" (POS_DESIGN.md §1, §11 step 7) ===

  setItemAvailability(actor: Actor, cmd: SetItemAvailabilityCmd): { menu_item_id: string; available: boolean } {
    this.requireFloorRole(actor);
    if (!hasPermission(actor.staff, 'open_drawer') && !hasPermission(actor.staff, 'manage_menu')) {
      throw new HubError('permission denied: open_drawer');
    }
    this.requireIdempotencyKey(cmd.idempotency_key);
    const item = one<{ id: string }>(
      this.db.prepare('SELECT id FROM menu_items WHERE id = ? AND active = 1'),
      String(cmd.menu_item_id),
    );
    if (!item) throw new HubError('unknown menu item');

    const prior = this.findPriorEvent(cmd.idempotency_key, ['item.availability_changed']);
    if (!prior) {
      const at = this.now().toISOString();
      const availInt = cmd.available ? 1 : 0;
      transaction(this.db, () => {
        this.appendEvent(
          'item.availability_changed',
          item.id,
          { menu_item_id: item.id, available: Boolean(cmd.available) },
          actor,
          cmd.idempotency_key,
          at,
        );
        this.db
          .prepare(
            `INSERT INTO item_availability (menu_item_id, available, updated_by, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(menu_item_id) DO UPDATE SET available = excluded.available, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
          )
          .run(item.id, availInt, actor.staff.id, at);
      });
    }
    const current = one<{ available: number }>(
      this.db.prepare('SELECT available FROM item_availability WHERE menu_item_id = ?'),
      item.id,
    );
    return { menu_item_id: item.id, available: current ? current.available === 1 : true };
  }

  // === QUERIES ===

  getOrder(id: string): OrderView {
    const o = one<OrderRow>(this.db.prepare('SELECT * FROM orders WHERE id = ?'), id);
    if (!o) throw new HubError('unknown order');
    const itemRows = many<OrderItemRow>(
      this.db.prepare(
        `SELECT oi.id, oi.menu_item_id,
                COALESCE(oi.name_th, mi.name_th) AS name_th,
                COALESCE(oi.name_en, mi.name_en) AS name_en,
                oi.qty, oi.unit_price_satang, oi.kitchen_status, oi.station, oi.note, oi.sent_at
         FROM order_items oi LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         WHERE oi.order_id = ? ORDER BY oi.id`,
      ),
      id,
    );
    const modsByItem = this.modifiersForOrder(id);
    const items: OrderItemView[] = itemRows.map((r) => {
      const modifiers = modsByItem.get(r.id) ?? [];
      return {
        id: r.id,
        menu_item_id: r.menu_item_id,
        name_th: r.name_th ?? '(deleted item)',
        name_en: r.name_en ?? '(deleted item)',
        qty: r.qty,
        unit_price_satang: r.unit_price_satang,
        kitchen_status: r.kitchen_status,
        station: r.station,
        note: r.note,
        modifiers,
        line_satang: lineTotal({ qty: r.qty, unit_price_satang: r.unit_price_satang, modifiers }),
        sent_at: r.sent_at,
      };
    });

    const discounts = many<OrderDiscountView>(
      this.db.prepare(
        'SELECT id, order_id, order_item_id, kind, value_bp, amount_satang, reason, actor_id FROM order_discounts WHERE order_id = ? ORDER BY id',
      ),
      id,
    );

    const paymentRows = many<PaymentRow>(
      this.db.prepare(
        'SELECT id, order_id, type, method, amount_satang, tendered_satang, verified_mode, slip_image_url, created_at FROM payments WHERE order_id = ? ORDER BY id',
      ),
      id,
    );
    const payments: PaymentView[] = paymentRows.map((p) => ({
      ...p,
      change_satang: p.tendered_satang !== null ? Math.max(0, p.tendered_satang - p.amount_satang) : 0,
    }));
    const paid_satang = payments.reduce((sum, p) => sum + (p.type === 'sale' ? p.amount_satang : -p.amount_satang), 0);
    const due_satang = Math.max(0, o.total_satang - paid_satang);

    return {
      id: o.id,
      order_no: o.order_no,
      status: o.status,
      table_id: o.table_id,
      guest_count: o.guest_count,
      business_day: o.business_day,
      opened_by: o.opened_by,
      opened_at: o.opened_at,
      closed_at: o.closed_at,
      subtotal_satang: o.subtotal_satang,
      discount_satang: o.discount_satang,
      service_charge_rate_bp: o.service_charge_rate_bp,
      service_charge_satang: o.service_charge_satang,
      vat_rate_bp: o.vat_rate_bp,
      vat_inclusive: o.vat_inclusive === 1,
      vat_satang: o.vat_satang,
      total_satang: o.total_satang,
      paid_satang,
      due_satang,
      items,
      discounts,
      payments,
    };
  }

  // Every sent item of the order grouped into tickets by (station, send time), voided ones included
  // so the kitchen sees what to stop cooking.
  getTickets(order_id: string): Ticket[] {
    const o = one<{ id: string; order_no: string; table_id: string | null }>(
      this.db.prepare('SELECT id, order_no, table_id FROM orders WHERE id = ?'),
      order_id,
    );
    if (!o) throw new HubError('unknown order');
    const table = o.table_id
      ? one<{ label: string }>(this.db.prepare('SELECT label FROM dining_tables WHERE id = ?'), o.table_id)
      : undefined;
    const rows = many<OrderItemRow>(
      this.db.prepare(
        `SELECT oi.id, oi.menu_item_id,
                COALESCE(oi.name_th, mi.name_th) AS name_th,
                COALESCE(oi.name_en, mi.name_en) AS name_en,
                oi.qty, oi.unit_price_satang, oi.kitchen_status, oi.station, oi.note, oi.sent_at
         FROM order_items oi LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         WHERE oi.order_id = ? AND oi.sent_at IS NOT NULL ORDER BY oi.id`,
      ),
      order_id,
    );
    const modsByItem = this.modifiersForOrder(order_id);
    const tickets = new Map<string, Ticket>();
    for (const r of rows) {
      const key = `${o.id}:${r.station}:${r.sent_at}`;
      let t = tickets.get(key);
      if (!t) {
        t = {
          key,
          order_id: o.id,
          order_no: o.order_no,
          table_label: table?.label ?? null,
          station: r.station,
          sent_at: r.sent_at!,
          items: [],
        };
        tickets.set(key, t);
      }
      const item: TicketItem = {
        id: r.id,
        qty: r.qty,
        name_th: r.name_th ?? '(deleted item)',
        note: r.note,
        modifiers: modsByItem.get(r.id) ?? [],
        kitchen_status: r.kitchen_status,
      };
      t.items.push(item);
    }
    return [...tickets.values()].sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  }

  // Tickets with work left, for the stations a KDS screen is watching.
  activeTickets(stations: string[]): Ticket[] {
    const cleanStations = [
      ...new Set(stations.filter((s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 40)),
    ].slice(0, MAX_STATIONS_QUERY);
    if (cleanStations.length === 0) return [];
    const orderIds = many<{ order_id: string }>(
      this.db.prepare(
        `SELECT DISTINCT oi.order_id FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'open' AND oi.sent_at IS NOT NULL AND oi.kitchen_status IN ('queued', 'cooking')
           AND oi.station IN (${placeholders(cleanStations.length)})
         ORDER BY oi.order_id`,
      ),
      ...cleanStations,
    );
    return orderIds
      .flatMap((r) => this.getTickets(r.order_id))
      .filter(
        (t) =>
          cleanStations.includes(t.station) &&
          t.items.some((i) => i.kitchen_status === 'queued' || i.kitchen_status === 'cooking'),
      )
      .sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  }

  getTableState(table_id: string): TableState {
    const row = one<TableState>(
      this.db.prepare(
        'SELECT table_id, status, order_id, reserved_name, reserved_phone, reserved_time, reserved_guests, reserved_note FROM table_state WHERE table_id = ?',
      ),
      table_id,
    );
    return row ? this.formatTableState(row) : { table_id, status: 'free', order_id: null };
  }

  private formatTableState(row: TableState): TableState {
    if (row.status !== 'reserved') {
      return { table_id: row.table_id, status: row.status, order_id: row.order_id };
    }
    return {
      table_id: row.table_id,
      status: row.status,
      order_id: row.order_id,
      reserved_name: row.reserved_name ?? null,
      reserved_phone: row.reserved_phone ?? null,
      reserved_time: row.reserved_time ?? null,
      reserved_guests: row.reserved_guests ?? null,
      reserved_note: row.reserved_note ?? null,
    };
  }

  // === INTERNAL HELPERS ===

  private requireFloorRole(actor: Actor): void {
    if (actor.staff.role === 'kitchen') {
      throw new HubError('สิทธิ์ครัวใช้งานได้เฉพาะหน้าจอครัว');
    }
  }

  // Guards money conservation (§3): never let an order's total fall below what has already been paid.
  private assertNotOverpaid(order_id: string): void {
    const view = this.getOrder(order_id);
    if (view.total_satang < view.paid_satang) {
      throw new HubError('ยอดสุทธิใหม่ต่ำกว่ายอดที่ชำระไปแล้ว ไม่สามารถทำรายการได้');
    }
  }

  private nextOrderIdentity(now: Date): { id: string; order_no: string; day: string } {
    const day = businessDay(now);
    const seq = one<{ next: number }>(
      this.db.prepare(
        'INSERT INTO order_counters (business_day, next) VALUES (?, 1) ON CONFLICT(business_day) DO UPDATE SET next = next + 1 RETURNING next',
      ),
      day,
    )!.next;
    const order_no = `${day.slice(5, 7)}${day.slice(8, 10)}-${String(seq).padStart(3, '0')}`;
    return { id: ulid(), order_no, day };
  }

  private activeShiftRow(): ShiftRow | undefined {
    return one<ShiftRow>(this.db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1'));
  }

  private buildShiftView(row: ShiftRow, untilIso?: string): ShiftView {
    const end = row.closed_at ?? untilIso ?? this.now().toISOString();
    const opener = one<{ name: string }>(this.db.prepare('SELECT name FROM staff WHERE id = ?'), row.opened_by);
    const pays = many<{ method: PaymentMethod; type: PaymentType; s: number }>(
      this.db.prepare(
        `SELECT method, type, COALESCE(SUM(amount_satang), 0) AS s FROM payments
         WHERE shift_id = ? OR (shift_id IS NULL AND created_at >= ? AND created_at <= ?)
         GROUP BY method, type`,
      ),
      row.id,
      row.opened_at,
      end,
    );
    let cash_sales_satang = 0;
    let cash_refunds_satang = 0;
    let promptpay_sales_satang = 0;
    for (const p of pays) {
      if (p.method === 'cash') {
        if (p.type === 'sale') cash_sales_satang += p.s;
        else cash_refunds_satang += p.s;
      } else if (p.method === 'promptpay_static' || p.method === 'promptpay_dynamic') {
        if (p.type === 'sale') promptpay_sales_satang += p.s;
        else promptpay_sales_satang -= p.s;
      }
    }
    const paid_outs = many<PaidOutView>(
      this.db.prepare(
        `SELECT p.id, p.amount_satang, p.reason, p.actor_id, COALESCE(s.name, p.actor_id) AS actor_name, p.created_at
         FROM paid_outs p LEFT JOIN staff s ON s.id = p.actor_id
         WHERE p.shift_id = ? ORDER BY p.id`,
      ),
      row.id,
    );
    const paid_outs_satang = paid_outs.reduce((s, p) => s + p.amount_satang, 0);
    const expected_cash_satang =
      row.expected_cash_satang ?? row.opening_cash_satang + cash_sales_satang - cash_refunds_satang - paid_outs_satang;

    return {
      id: row.id,
      opened_by: row.opened_by,
      opened_by_name: opener?.name ?? row.opened_by,
      opened_at: row.opened_at,
      opening_cash_satang: row.opening_cash_satang,
      closed_by: row.closed_by,
      closed_at: row.closed_at,
      cash_sales_satang,
      cash_refunds_satang,
      promptpay_sales_satang,
      paid_outs_satang,
      expected_cash_satang,
      counted_cash_satang: row.counted_cash_satang,
      difference_satang: row.difference_satang,
      note: row.note,
      paid_outs,
    };
  }

  // Release the table if no other open order remains on it; otherwise point to it.
  private releaseOrReassignTable(table_id: string, leavingOrderId: string, actor: Actor, at: string): void {
    const other = one<{ id: string }>(
      this.db.prepare("SELECT id FROM orders WHERE table_id = ? AND status = 'open' AND id != ? ORDER BY id LIMIT 1"),
      table_id,
      leavingOrderId,
    );
    if (other) {
      this.setTableState(table_id, 'seated', other.id, actor, at);
    } else {
      this.setTableState(table_id, 'free', null, actor, at);
    }
  }

  private requireIdempotencyKey(key: unknown): asserts key is string {
    if (typeof key !== 'string' || !key || key.length > 128 || key.includes(':')) {
      throw new HubError('idempotency_key required');
    }
  }

  private findPriorEvent(
    key: string,
    expectedTypes: string[],
  ): { id: string; type: string; aggregate_id: string; payload: string } | undefined {
    const prior = one<{ id: string; type: string; aggregate_id: string; payload: string }>(
      this.db.prepare('SELECT id, type, aggregate_id, payload FROM events WHERE idempotency_key = ?'),
      key,
    );
    if (!prior) return undefined;
    if (!expectedTypes.includes(prior.type)) {
      throw new HubError('idempotency_key conflict');
    }
    return prior;
  }

  // Idempotent command wrapper: a replayed key returns the current projection without re-applying.
  private execute(key: string, expectedTypes: string[], fn: () => string): OrderView {
    this.requireIdempotencyKey(key);
    const prior = this.findPriorEvent(key, expectedTypes);
    if (prior) return this.getOrder(prior.aggregate_id);
    const orderId = transaction(this.db, fn);
    return this.getOrder(orderId);
  }

  private executeTables(actor: Actor, key: string, fn: () => void): DiningTable[] {
    if (!hasPermission(actor.staff, 'manage_tables')) throw new HubError('permission denied: manage_tables');
    this.requireIdempotencyKey(key);
    transaction(this.db, () => {
      const prior = this.findPriorEvent(key, ['table.added', 'table.removed']);
      if (!prior) fn();
    });
    return this.listTables();
  }

  private static readonly MENU_EVENT_TYPES = [
    'menu.added',
    'menu.updated',
    'menu.removed',
    'menu.reordered',
    'category.added',
    'category.renamed',
    'category.removed',
    'category.reordered',
  ] as const;

  private executeMenu(actor: Actor, key: string, fn: () => void): MenuItem[] {
    if (!hasPermission(actor.staff, 'manage_menu')) throw new HubError('permission denied: manage_menu');
    this.requireIdempotencyKey(key);
    transaction(this.db, () => {
      const prior = this.findPriorEvent(key, [...Hub.MENU_EVENT_TYPES]);
      if (!prior) fn();
    });
    return this.listMenu();
  }

  private executeCategory(actor: Actor, key: string, fn: () => void): MenuCategory[] {
    if (!hasPermission(actor.staff, 'manage_menu')) throw new HubError('permission denied: manage_menu');
    this.requireIdempotencyKey(key);
    transaction(this.db, () => {
      const prior = this.findPriorEvent(key, [...Hub.MENU_EVENT_TYPES]);
      if (!prior) fn();
    });
    return this.listCategories();
  }

  private validateCategoryName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw new HubError('กรุณากรอกชื่อหมวดหมู่');
    if (name.length > 40) throw new HubError('ชื่อหมวดหมู่ยาวเกินไป');
    return name;
  }

  private ensureCategory(name: string): string {
    const existing = one<{ id: string }>(
      this.db.prepare('SELECT id FROM menu_categories WHERE name = ? AND active = 1'),
      name,
    );
    if (existing) return existing.id;
    const maxRow = one<{ m: number | null }>(
      this.db.prepare('SELECT MAX(sort_order) AS m FROM menu_categories WHERE active = 1'),
    );
    const id = ulid();
    this.db
      .prepare('INSERT INTO menu_categories (id, name, sort_order, active) VALUES (?, ?, ?, 1)')
      .run(id, name, (maxRow?.m ?? 0) + 1);
    return id;
  }

  private validateMenuFields(cmd: {
    name_th: string;
    name_en: string;
    price_satang: number;
    category: string;
    station: string;
    image_url?: string | null;
    sort_order?: number;
  }): {
    name_th: string;
    name_en: string;
    price_satang: number;
    category: string;
    station: string;
    image_url: string | null;
    sort_order: number;
  } {
    const name_th = sanitizeText(cmd.name_th, 81);
    if (!name_th) throw new HubError('กรุณากรอกชื่อเมนู');
    if (name_th.length > 80) throw new HubError('ชื่อเมนูยาวเกินไป');
    const name_en = sanitizeText(cmd.name_en, 80) || name_th;
    if (!Number.isSafeInteger(cmd.price_satang) || cmd.price_satang < 0 || cmd.price_satang > MAX_SATANG) {
      throw new HubError('ราคาเมนูไม่ถูกต้อง');
    }
    const category = sanitizeText(cmd.category, 41);
    if (!category) throw new HubError('กรุณาระบุหมวดหมู่');
    if (category.length > 40) throw new HubError('ชื่อหมวดหมู่ยาวเกินไป');
    const station = sanitizeText(cmd.station, 40);
    if (!station) throw new HubError('กรุณาระบุสถานีครัว');
    let image_url: string | null = null;
    if (typeof cmd.image_url === 'string' && cmd.image_url.trim()) {
      const trimmed = cmd.image_url.trim();
      if (trimmed.length > 200_000) throw new HubError('รูปภาพเมนูมีขนาดใหญ่เกินไป');
      const isHttpsUrl = /^https:\/\/[^\s"'<>]+$/i.test(trimmed);
      const isStrictDataUrl = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed);
      if (!isHttpsUrl && !isStrictDataUrl) {
        throw new HubError('ลิงก์หรือไฟล์รูปภาพไม่ถูกต้อง');
      }
      image_url = trimmed;
    }
    const sort_order =
      typeof cmd.sort_order === 'number' && Number.isFinite(cmd.sort_order)
        ? Math.max(0, Math.min(9999, Math.round(cmd.sort_order)))
        : 0;
    return { name_th, name_en, price_satang: cmd.price_satang, category, station, image_url, sort_order };
  }

  private validateMenuOptions(raw: ModifierInput[]): ModifierInput[] {
    if (!Array.isArray(raw)) throw new HubError('รายการตัวเลือกเฉพาะเมนูไม่ถูกต้อง');
    if (raw.length > 30) throw new HubError('เพิ่มตัวเลือกเฉพาะเมนูได้สูงสุด 30 รายการ');
    const seen = new Set<string>();
    const out: ModifierInput[] = [];
    for (const o of raw) {
      if (!o || typeof o !== 'object') throw new HubError('ข้อมูลตัวเลือกไม่ถูกต้อง');
      const name = typeof o.name === 'string' ? o.name.trim() : '';
      if (!name) throw new HubError('กรุณากรอกชื่อตัวเลือกเฉพาะเมนู');
      if (name.length > 40) throw new HubError('ชื่อตัวเลือกยาวเกินไป (ไม่เกิน 40 ตัวอักษร)');
      if (
        !Number.isSafeInteger(o.price_delta_satang) ||
        o.price_delta_satang < 0 ||
        o.price_delta_satang > 10_000_000
      ) {
        throw new HubError('ราคาเพิ่มของตัวเลือกไม่ถูกต้อง');
      }
      const key = name.toLowerCase();
      if (seen.has(key)) throw new HubError(`มีตัวเลือก "${name}" ซ้ำกันในเมนูนี้`);
      seen.add(key);
      out.push({ name, price_delta_satang: o.price_delta_satang });
    }
    return out;
  }

  private bumpConfigVersion(): number {
    const next = this.settingInt('config_version') + 1;
    this.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('config_version', ?)").run(String(next));
    return next;
  }

  private appendEvent(
    type: string,
    aggregate_id: string,
    payload: Record<string, unknown>,
    actor: Actor,
    idempotency_key: string,
    created_at: string,
  ): void {
    this.db
      .prepare(
        'INSERT INTO events (id, type, aggregate_id, payload, actor_id, terminal_id, created_at, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        ulid(),
        type,
        aggregate_id,
        JSON.stringify(payload),
        actor.staff.id,
        actor.terminal_id,
        created_at,
        idempotency_key,
      );
  }

  private recompute(order_id: string): void {
    const rates = one<{ service_charge_rate_bp: number; vat_rate_bp: number }>(
      this.db.prepare('SELECT service_charge_rate_bp, vat_rate_bp FROM orders WHERE id = ?'),
      order_id,
    )!;
    const items = many<{ id: string; qty: number; unit_price_satang: number }>(
      this.db.prepare(
        "SELECT id, qty, unit_price_satang FROM order_items WHERE order_id = ? AND kitchen_status != 'voided'",
      ),
      order_id,
    );
    const mods = this.modifiersForOrder(order_id);
    const lines = items.map((i) => ({
      qty: i.qty,
      unit_price_satang: i.unit_price_satang,
      modifiers: mods.get(i.id) ?? [],
    }));
    const rawSubtotal = lines.reduce((sum, l) => sum + lineTotal(l), 0);
    if (!Number.isSafeInteger(rawSubtotal) || rawSubtotal > MAX_ORDER_SATANG) {
      throw new HubError('ยอดรวมบิลเกินขีดจำกัดที่รองรับ');
    }

    // Recompute order-level percent discounts whenever items change so removing/voiding items cannot turn a small % discount into 100% off.
    const discounts = many<{
      id: string;
      order_item_id: string | null;
      kind: DiscountKind;
      value_bp: number | null;
      amount_satang: number;
    }>(
      this.db.prepare(
        'SELECT id, order_item_id, kind, value_bp, amount_satang FROM order_discounts WHERE order_id = ?',
      ),
      order_id,
    );
    const itemLevelTotal = discounts.filter((d) => d.order_item_id !== null).reduce((s, d) => s + d.amount_satang, 0);
    const orderBase = Math.max(0, rawSubtotal - itemLevelTotal);
    let rawDiscount = itemLevelTotal;
    const updDisc = this.db.prepare('UPDATE order_discounts SET amount_satang = ? WHERE id = ?');
    for (const d of discounts) {
      if (d.order_item_id !== null) continue;
      if (d.kind === 'percent' && d.value_bp !== null) {
        const nextAmt = resolvePercentDiscount(orderBase, d.value_bp);
        if (nextAmt !== d.amount_satang) updDisc.run(nextAmt, d.id);
        rawDiscount += nextAmt;
      } else {
        rawDiscount += d.amount_satang;
      }
    }
    if (rawDiscount > rawSubtotal) {
      throw new HubError('ส่วนลดรวมเกินยอดรวมอาหาร กรุณาลบส่วนลดก่อน');
    }
    const t = computeTotals(lines, rawDiscount, rates);
    this.db
      .prepare(
        'UPDATE orders SET subtotal_satang = ?, discount_satang = ?, service_charge_satang = ?, vat_satang = ?, total_satang = ? WHERE id = ?',
      )
      .run(t.subtotal_satang, t.discount_satang, t.service_charge_satang, t.vat_satang, t.total_satang, order_id);
  }

  private modifiersForOrder(order_id: string): Map<string, ModifierInput[]> {
    const rows = many<ModifierRow>(
      this.db.prepare(
        `SELECT order_item_id, name, price_delta_satang FROM item_modifiers
         WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?) ORDER BY id`,
      ),
      order_id,
    );
    const byItem = new Map<string, ModifierInput[]>();
    for (const m of rows) {
      const list = byItem.get(m.order_item_id) ?? [];
      list.push({ name: m.name, price_delta_satang: m.price_delta_satang });
      byItem.set(m.order_item_id, list);
    }
    return byItem;
  }

  private itemState(order_item_id: string): ItemStateRow {
    const row = one<ItemStateRow>(
      this.db.prepare('SELECT id, order_id, station, kitchen_status, sent_at FROM order_items WHERE id = ?'),
      String(order_item_id),
    );
    if (!row) throw new HubError('unknown order item');
    return row;
  }

  private requireOpenOrder(order_id: string): { id: string } {
    const o = one<{ id: string; status: OrderStatus }>(
      this.db.prepare('SELECT id, status FROM orders WHERE id = ?'),
      String(order_id),
    );
    if (!o) throw new HubError('unknown order');
    if (o.status !== 'open') throw new HubError(`order is ${o.status}`);
    return o;
  }

  private setTableState(
    table_id: string,
    status: TableStatus,
    order_id: string | null,
    actor: Actor,
    at: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO table_state (table_id, status, order_id, reserved_name, reserved_phone, reserved_time, reserved_guests, reserved_note, updated_by, updated_at)
         VALUES (?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)
         ON CONFLICT(table_id) DO UPDATE SET
           status = excluded.status, order_id = excluded.order_id,
           reserved_name = NULL, reserved_phone = NULL, reserved_time = NULL, reserved_guests = NULL, reserved_note = NULL,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(table_id, status, order_id, actor.staff.id, at);
  }

  private settingInt(key: string): number {
    const row = one<{ value: string }>(this.db.prepare('SELECT value FROM settings WHERE key = ?'), key);
    if (!row) throw new HubError(`missing setting ${key}`);
    return Number(row.value);
  }

  private settingStr(key: string, fallback: string): string {
    const row = one<{ value: string }>(this.db.prepare('SELECT value FROM settings WHERE key = ?'), key);
    return row ? row.value : fallback;
  }
}
