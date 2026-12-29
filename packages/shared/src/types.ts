export type Role = 'owner' | 'manager' | 'cashier' | 'employee' | 'kitchen';
export type Permission =
  | 'take_payment'
  | 'void'
  | 'discount'
  | 'refund'
  | 'open_drawer'
  | 'manage_tables'
  | 'manage_menu'
  | 'manage_staff'
  | 'manage_settings'
  | 'manage_inventory'
  | 'view_reports';

export const ROLES: Role[] = ['owner', 'manager', 'cashier', 'employee', 'kitchen'];

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'เจ้าของร้าน',
  manager: 'ผู้จัดการ',
  cashier: 'แคชเชียร์',
  employee: 'พนักงาน',
  kitchen: 'ครัว',
};

// Permissions derive from the role alone — there are no per-user grants (POS_DESIGN.md §5).
const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = Object.freeze({
  owner: Object.freeze([
    'take_payment',
    'void',
    'discount',
    'refund',
    'open_drawer',
    'manage_tables',
    'manage_menu',
    'manage_staff',
    'manage_settings',
    'manage_inventory',
    'view_reports',
  ] as const),
  manager: Object.freeze([
    'take_payment',
    'void',
    'discount',
    'refund',
    'open_drawer',
    'manage_tables',
    'manage_menu',
    'manage_staff',
    'manage_settings',
    'manage_inventory',
    'view_reports',
  ] as const),
  cashier: Object.freeze(['take_payment', 'open_drawer'] as const),
  employee: Object.freeze(['take_payment'] as const),
  kitchen: Object.freeze([] as const),
});

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as string[]).includes(value);
}

export function permissionsFor(role: Role): readonly Permission[] {
  return Object.hasOwn(ROLE_PERMISSIONS, role) ? [...ROLE_PERMISSIONS[role]] : [];
}

export interface Staff {
  id: string;
  username: string;
  name: string;
  role: Role;
}

export function hasPermission(staff: Staff, p: Permission): boolean {
  if (!staff || !Object.hasOwn(ROLE_PERMISSIONS, staff.role)) return false;
  return staff.role === 'owner' || ROLE_PERMISSIONS[staff.role].includes(p);
}

export interface MenuCategory {
  id: string;
  name: string;
  sort_order: number;
}

export interface MenuItem {
  id: string;
  name_th: string;
  name_en: string;
  price_satang: number;
  category: string;
  station: string;
  image_url?: string | null;
  sort_order?: number;
}

export interface MenuModifier {
  id: string;
  menu_item_id: string | null;
  name: string;
  price_delta_satang: number;
}

export interface StaffMember {
  id: string;
  username: string;
  name: string;
  role: Role;
  active: boolean;
}

export type PrinterMode = 'raster' | 'text';

export interface DiscoveredPrinter {
  host: string;
  port: number;
  latency_ms: number;
}

export interface PrinterSetting {
  name: string;
  station: string | null;
  host: string;
  port: number;
  codepage: number;
  width: number;
  print_mode?: PrinterMode;
  font_size?: number;
}

export interface ReceiptTemplate {
  title: string;
  header_text: string;
  footer_text: string;
  show_logo: boolean;
  show_tax_id: boolean;
  show_pos_id: boolean;
  show_vat: boolean;
  show_cashier: boolean;
  print_order_slip?: boolean;
}

export const DEFAULT_RECEIPT_TEMPLATE: ReceiptTemplate = Object.freeze({
  title: 'ใบเสร็จ',
  header_text: '',
  footer_text: 'ขอบคุณที่ใช้บริการ',
  show_logo: true,
  show_tax_id: true,
  show_pos_id: true,
  show_vat: true,
  show_cashier: true,
  print_order_slip: true,
});

export interface StoreSettings {
  store_name: string;
  store_logo?: string;
  receipt_template?: ReceiptTemplate;
  tax_id: string;
  pos_machine_code: string;
  receipt_prefix: string;
  promptpay_id: string;
  /** Require a validated transfer slip photo when manually recording PromptPay payments (owner-only to change). */
  require_promptpay_slip?: boolean;
  vat_rate_bp: number;
  service_charge_rate_bp: number;
  printers: PrinterSetting[];
  /** Multi-tenant organization ID (admin-only to change). */
  tenant_id?: string;
  /** Branch / store ID within the tenant (admin-only to change). */
  store_id?: string;
  /** Cloud API base URL for upstream event sync (empty = disabled, admin-only). */
  cloud_sync_url?: string;
  /** Write-only: send a non-empty value to set/rotate; never returned in plaintext from Hub. */
  cloud_sync_api_key?: string;
  /** Read-only indicator returned by Hub showing whether a Cloud Sync API key is configured. */
  cloud_sync_api_key_set?: boolean;
  /** Set true on update to explicitly remove the stored Cloud Sync API key. */
  clear_cloud_sync_api_key?: boolean;
  /** Session lifetime in hours (1-24, default 8; admin-only to change). */
  session_ttl_hours?: number;
  /** Write-only: send a non-empty value to set/rotate; never returned in plaintext from Hub. */
  promptpay_webhook_secret?: string;
  /** Read-only indicator returned by Hub showing whether a webhook secret is configured. */
  promptpay_webhook_secret_set?: boolean;
  /** Set true on update to explicitly remove the stored webhook secret. */
  clear_promptpay_webhook_secret?: boolean;
}

export interface SyncEventRecord {
  id: string;
  type: string;
  aggregate_id: string;
  payload: unknown;
  actor_id: string;
  terminal_id: string;
  created_at: string;
  idempotency_key: string;
}

export interface SyncEventsBatchRequest {
  schema_version: 1;
  tenant_id: string;
  store_id: string;
  events: SyncEventRecord[];
}

export interface SyncEventsBatchResponse {
  ok: boolean;
  acked_ids: string[];
  received?: number;
}

export interface SyncStatus {
  enabled: boolean;
  tenant_id: string;
  store_id: string;
  cloud_url: string;
  api_key_set: boolean;
  pending_events: number;
  acked_events: number;
  in_flight: boolean;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
}

export interface ActiveSessionInfo {
  id: string;
  staff_id: string;
  staff_name: string;
  username: string;
  role: Role;
  terminal_id: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface BackupInfo {
  filename: string;
  size_bytes: number;
  created_at: string;
}

export interface SystemStatus {
  backups: BackupInfo[];
  sync?: SyncStatus;
}

export interface OrderHistoryEntry {
  order: OrderView;
  table_label: string | null;
  receipt_no: string | null;
  refunded_satang: number;
}

export interface SalesReportDaily {
  business_day: string;
  order_count: number;
  guest_count: number;
  gross_sales_satang: number;
  discount_satang: number;
  net_sales_satang: number;
  vat_satang: number;
  refund_satang: number;
}

export interface SalesReportHourly {
  hour: number; // 0..23 Bangkok local time (+07:00)
  order_count: number;
  guest_count: number;
  sales_satang: number;
}

export interface SalesReportItem {
  menu_item_id: string;
  name_th: string;
  category: string;
  station: string;
  qty: number;
  sales_satang: number;
}

export interface SalesReportCategory {
  category: string;
  qty: number;
  item_count: number;
  sales_satang: number;
}

export interface SalesReportStation {
  station: string;
  qty: number;
  sales_satang: number;
}

export interface SalesReportZone {
  zone: string;
  order_count: number;
  guest_count: number;
  sales_satang: number;
}

export interface SalesReportPayment {
  method: string;
  tx_count: number;
  sale_satang: number;
  refund_satang: number;
  net_satang: number;
  auto_satang: number;
  manual_satang: number;
}

export interface SalesReportStaff {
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

export interface SalesReportReason {
  reason: string;
  count: number;
  amount_satang: number;
}

export interface SalesReport {
  from_day: string;
  to_day: string;
  order_count: number;
  voided_order_count: number;
  open_order_count: number;
  open_sales_satang: number;
  guest_count: number;
  total_items_sold: number;
  avg_order_satang: number;
  spend_per_head_satang: number;
  avg_dining_minutes: number;
  gross_sales_satang: number;
  discount_total_satang: number;
  discount_count: number;
  service_charge_total_satang: number;
  net_sales_satang: number;
  pre_vat_sales_satang: number;
  vat_total_satang: number;
  refund_total_satang: number;
  refund_count: number;
  net_after_refund_satang: number;
  voided_items_count: number;
  voided_items_satang: number;
  paid_outs_count: number;
  paid_outs_satang: number;
  low_stock_count: number;
  total_ingredients_count: number;
  previous_period: {
    from_day: string;
    to_day: string;
    net_sales_satang: number;
    order_count: number;
    guest_count: number;
  };
  channels: {
    dine_in: {
      order_count: number;
      guest_count: number;
      sales_satang: number;
      avg_order_satang: number;
    };
    takeaway: {
      order_count: number;
      sales_satang: number;
      avg_order_satang: number;
    };
  };
  shifts: {
    shift_count: number;
    closed_shift_count: number;
    total_expected_cash_satang: number;
    total_counted_cash_satang: number;
    total_difference_satang: number;
  };
  sales_by_method: Record<string, number>;
  payment_breakdown: SalesReportPayment[];
  daily: SalesReportDaily[];
  hourly: SalesReportHourly[];
  top_items: SalesReportItem[];
  by_category: SalesReportCategory[];
  by_station: SalesReportStation[];
  by_zone: SalesReportZone[];
  by_staff: SalesReportStaff[];
  discounts_by_reason: SalesReportReason[];
  voids_by_reason: SalesReportReason[];
}

export interface IngredientView {
  id: string;
  name: string;
  unit: string;
  low_stock_threshold: number;
  stock_qty: number;
  low_stock: boolean;
}

export interface RecipeEntry {
  menu_item_id: string;
  ingredient_id: string;
  qty_per_unit: number;
}

export type StockMovementKind = 'sale' | 'purchase' | 'waste' | 'count';

export interface StockMovementView {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  delta: number;
  kind: StockMovementKind;
  ref: string | null;
  actor_name: string;
  created_at: string;
}

export interface InventorySnapshot {
  ingredients: IngredientView[];
  recipes: RecipeEntry[];
  recent_movements: StockMovementView[];
}

export interface DiningTable {
  id: string;
  label: string;
  zone: string | null;
}

export type TableStatus = 'free' | 'seated' | 'reserved';

export interface TableState {
  table_id: string;
  status: TableStatus;
  order_id: string | null;
  reserved_name?: string | null;
  reserved_phone?: string | null;
  reserved_time?: string | null;
  reserved_guests?: number | null;
  reserved_note?: string | null;
}

export interface ModifierInput {
  name: string;
  price_delta_satang: number;
}

export type KitchenStatus = 'queued' | 'cooking' | 'served' | 'voided';
export type OrderStatus = 'open' | 'closed' | 'voided';

const STATION_LABELS: Record<string, string> = { kitchen: 'ครัว', bar: 'บาร์', dessert: 'ของหวาน' };

export function stationLabel(station: string): string {
  return Object.hasOwn(STATION_LABELS, station) ? STATION_LABELS[station]! : station;
}

export interface OrderItemView {
  id: string;
  menu_item_id: string;
  name_th: string;
  name_en: string;
  qty: number;
  unit_price_satang: number;
  kitchen_status: KitchenStatus;
  station: string;
  note: string | null;
  modifiers: ModifierInput[];
  line_satang: number;
  sent_at: string | null;
}

export type PaymentMethod = 'cash' | 'promptpay_static' | 'promptpay_dynamic' | 'edc';
export type PaymentType = 'sale' | 'refund';
export type VerifiedMode = 'auto' | 'manual_verified';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'เงินสด',
  promptpay_static: 'พร้อมเพย์',
  promptpay_dynamic: 'พร้อมเพย์',
  edc: 'บัตรเครดิต',
};

export interface PaymentView {
  id: string;
  order_id: string;
  type: PaymentType;
  method: PaymentMethod;
  amount_satang: number;
  tendered_satang: number | null;
  change_satang: number;
  verified_mode: VerifiedMode;
  slip_image_url?: string | null;
  created_at: string;
}

export type DiscountKind = 'percent' | 'amount';

export interface OrderDiscountView {
  id: string;
  order_id: string;
  order_item_id: string | null;
  kind: DiscountKind;
  value_bp: number | null;
  amount_satang: number;
  reason: string;
  actor_id: string;
}

export interface OrderView {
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
  vat_inclusive: boolean;
  vat_satang: number;
  total_satang: number;
  paid_satang: number;
  due_satang: number;
  items: OrderItemView[];
  discounts: OrderDiscountView[];
  payments: PaymentView[];
}

export interface ReceiptLine {
  name_th: string;
  qty: number;
  line_satang: number;
  modifiers: ModifierInput[];
}

export interface FullTaxCustomer {
  name: string;
  address: string;
  tax_id: string;
  branch?: string;
}

export interface ReceiptPayload {
  store_name: string;
  tax_id: string;
  pos_machine_code: string;
  order_no: string;
  table_label: string | null;
  guest_count: number | null;
  items: ReceiptLine[];
  subtotal_satang: number;
  discount_satang: number;
  service_charge_rate_bp: number;
  service_charge_satang: number;
  vat_rate_bp: number;
  vat_satang: number;
  total_satang: number;
  payments: {
    method: PaymentMethod;
    amount_satang: number;
    tendered_satang: number | null;
    change_satang: number;
  }[];
  cashier_name: string;
  supersedes_receipt_no?: string;
  customer?: FullTaxCustomer;
}

export type ReceiptKind = 'abbreviated' | 'full' | 'copy';

export interface ReceiptView {
  id: string;
  order_id: string;
  receipt_no: string;
  kind: ReceiptKind;
  issued_at: string;
  actor_id: string;
  payload: ReceiptPayload;
}

export interface PreBillView {
  order_id: string;
  order_no: string;
  store_name: string;
  table_label: string | null;
  guest_count: number | null;
  issued_at: string;
  staff_name: string;
  items: ReceiptLine[];
  subtotal_satang: number;
  discount_satang: number;
  service_charge_rate_bp: number;
  service_charge_satang: number;
  vat_rate_bp: number;
  vat_satang: number;
  total_satang: number;
  paid_satang: number;
  due_satang: number;
  promptpay_id: string;
  promptpay_payload: string | null;
}

export interface PaidOutView {
  id: string;
  amount_satang: number;
  reason: string;
  actor_id: string;
  actor_name: string;
  created_at: string;
}

export interface ShiftView {
  id: string;
  opened_by: string;
  opened_by_name: string;
  opened_at: string;
  opening_cash_satang: number;
  closed_by: string | null;
  closed_at: string | null;
  cash_sales_satang: number;
  cash_refunds_satang: number;
  promptpay_sales_satang: number;
  paid_outs_satang: number;
  expected_cash_satang: number;
  counted_cash_satang: number | null;
  difference_satang: number | null;
  note: string | null;
  paid_outs: PaidOutView[];
}

export interface ZReport {
  shift_id: string;
  store_name: string;
  opened_by_name: string;
  closed_by_name: string;
  opened_at: string;
  closed_at: string;
  order_count: number;
  guest_count: number;
  gross_sales_satang: number;
  discount_total_satang: number;
  net_sales_satang: number;
  vat_total_satang: number;
  sales_by_method: Record<string, number>;
  opening_cash_satang: number;
  cash_sales_satang: number;
  cash_refunds_satang: number;
  paid_outs_satang: number;
  expected_cash_satang: number;
  counted_cash_satang: number;
  difference_satang: number;
  voids: { order_no: string; item_name: string; amount_satang: number; reason: string; actor_name: string }[];
  discounts: { order_no: string; amount_satang: number; reason: string; actor_name: string }[];
  paid_outs: PaidOutView[];
  note: string | null;
}

export interface StoreInfo {
  store_name: string;
  store_logo?: string;
  receipt_template?: ReceiptTemplate;
  tax_id: string;
  pos_machine_code: string;
  promptpay_id: string;
  require_promptpay_slip?: boolean;
  vat_rate_bp?: number;
  service_charge_rate_bp?: number;
}

// One kitchen ticket = the items of one order, for one station, sent together.
export interface TicketItem {
  id: string;
  qty: number;
  name_th: string;
  note: string | null;
  modifiers: ModifierInput[];
  kitchen_status: KitchenStatus;
}

export interface Ticket {
  key: string;
  order_id: string;
  order_no: string;
  table_label: string | null;
  station: string;
  sent_at: string;
  items: TicketItem[];
}

export function ticketIsActive(t: Ticket): boolean {
  return t.items.some((i) => i.kitchen_status === 'queued' || i.kitchen_status === 'cooking');
}

export interface Snapshot {
  config_version: number;
  store_info: StoreInfo;
  menu_categories: MenuCategory[];
  menu_items: MenuItem[];
  menu_modifiers: MenuModifier[];
  item_availability: Record<string, boolean>;
  dining_tables: DiningTable[];
  table_state: TableState[];
  open_orders: OrderView[];
  active_shift: ShiftView | null;
  shift_open?: boolean;
}

// Hub <-> terminal WebSocket frames (POS_DESIGN.md §5)

export type ClientFrame =
  | { type: 'auth.cookie'; terminal_id: string }
  | { type: 'auth.login'; terminal_id: string; username: string; password: string }
  | { type: 'auth.token'; terminal_id: string; token: string }
  | { type: 'auth.logout' }
  | { type: 'order.open'; idempotency_key: string; table_id: string | null; guest_count: number | null }
  | { type: 'order.set_guests'; idempotency_key: string; order_id: string; guest_count: number }
  | { type: 'order.void'; idempotency_key: string; order_id: string; reason?: string }
  | { type: 'table.add'; idempotency_key: string; label: string; zone: string | null }
  | { type: 'table.remove'; idempotency_key: string; table_id: string }
  | {
      type: 'table.reserve';
      idempotency_key: string;
      table_id: string;
      name: string;
      phone?: string;
      time?: string;
      guests?: number;
      note?: string;
    }
  | { type: 'table.cancel_reserve'; idempotency_key: string; table_id: string }
  | {
      type: 'item.add';
      idempotency_key: string;
      order_id: string;
      menu_item_id: string;
      qty: number;
      modifiers: ModifierInput[];
      note?: string;
    }
  | { type: 'item.remove'; idempotency_key: string; order_item_id: string }
  | { type: 'order.send'; idempotency_key: string; order_id: string }
  | { type: 'item.void'; idempotency_key: string; order_item_id: string; reason: string }
  | {
      type: 'kitchen.set_status';
      idempotency_key: string;
      order_item_ids: string[];
      status: 'queued' | 'cooking' | 'served';
    }
  | { type: 'kds.subscribe'; stations: string[] }
  | {
      type: 'payment.record';
      idempotency_key: string;
      order_id: string;
      method: PaymentMethod;
      amount_satang: number;
      tendered_satang?: number;
      verified_mode?: VerifiedMode;
      slip_image_url?: string;
    }
  | { type: 'order.close'; idempotency_key: string; order_id: string; print_receipt?: boolean }
  | { type: 'order.prebill'; idempotency_key: string; order_id: string }
  | { type: 'receipt.print'; idempotency_key: string; order_id: string }
  | { type: 'receipt.reprint'; idempotency_key: string; order_id: string }
  | { type: 'receipt.issue_full_tax'; idempotency_key: string; order_id: string; customer: FullTaxCustomer }
  | { type: 'shift.open'; idempotency_key: string; opening_cash_satang: number }
  | { type: 'shift.close'; idempotency_key: string; counted_cash_satang: number; note?: string }
  | { type: 'drawer.paid_out'; idempotency_key: string; amount_satang: number; reason: string }
  | { type: 'drawer.open'; idempotency_key: string; reason?: string }
  | { type: 'order.move_table'; idempotency_key: string; order_id: string; to_table_id: string }
  | { type: 'order.merge'; idempotency_key: string; source_order_id: string; target_order_id: string }
  | {
      type: 'discount.apply';
      idempotency_key: string;
      order_id: string;
      order_item_id?: string;
      kind: DiscountKind;
      value_bp?: number;
      amount_satang?: number;
      reason: string;
    }
  | { type: 'discount.remove'; idempotency_key: string; discount_id: string }
  | { type: 'item.set_availability'; idempotency_key: string; menu_item_id: string; available: boolean }
  | {
      type: 'menu.add';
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
  | {
      type: 'menu.update';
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
  | { type: 'menu.remove'; idempotency_key: string; menu_item_id: string }
  | { type: 'menu.reorder'; idempotency_key: string; category: string; item_ids: string[] }
  | { type: 'category.add'; idempotency_key: string; name: string }
  | { type: 'category.rename'; idempotency_key: string; category_id: string; name: string }
  | { type: 'category.remove'; idempotency_key: string; category_id: string }
  | { type: 'category.reorder'; idempotency_key: string; category_ids: string[] }
  | {
      type: 'modifier.add';
      idempotency_key: string;
      menu_item_id: string | null;
      name: string;
      price_delta_satang: number;
    }
  | { type: 'modifier.remove'; idempotency_key: string; modifier_id: string }
  | { type: 'settings.get' }
  | {
      type: 'settings.update';
      idempotency_key: string;
      settings: StoreSettings;
    }
  | { type: 'staff.list' }
  | {
      type: 'staff.add';
      idempotency_key: string;
      username: string;
      name: string;
      password: string;
      role: Role;
    }
  | {
      type: 'staff.update';
      idempotency_key: string;
      staff_id: string;
      name: string;
      role: Role;
      active: boolean;
      password?: string;
    }
  | { type: 'history.list'; business_day?: string }
  | {
      type: 'payment.refund';
      idempotency_key: string;
      order_id: string;
      method: PaymentMethod;
      amount_satang: number;
      reason: string;
    }
  | { type: 'report.sales'; from_day?: string; to_day?: string }
  | { type: 'inventory.get' }
  | {
      type: 'ingredient.add';
      idempotency_key: string;
      name: string;
      unit: string;
      low_stock_threshold: number;
      initial_qty?: number;
    }
  | {
      type: 'ingredient.update';
      idempotency_key: string;
      ingredient_id: string;
      name: string;
      unit: string;
      low_stock_threshold: number;
    }
  | { type: 'ingredient.remove'; idempotency_key: string; ingredient_id: string }
  | {
      type: 'recipe.set';
      idempotency_key: string;
      menu_item_id: string;
      items: { ingredient_id: string; qty_per_unit: number }[];
    }
  | {
      type: 'stock.adjust';
      idempotency_key: string;
      ingredient_id: string;
      kind: 'purchase' | 'waste' | 'count';
      qty: number;
      ref?: string;
    }
  | { type: 'system.status' }
  | { type: 'backup.create'; idempotency_key: string }
  | { type: 'sync.flush'; idempotency_key: string }
  | { type: 'sessions.list' }
  | { type: 'session.revoke'; idempotency_key: string; session_id: string }
  | { type: 'sessions.revoke_all'; idempotency_key: string; include_self?: boolean }
  | { type: 'printer.test'; station: string }
  | { type: 'printer.discover' }
  | { type: 'ping' };

export type ServerFrame =
  | { type: 'pong'; server_time: string }
  | { type: 'auth.ok'; staff: Staff; token?: string; expires_at: string; expires_in_ms: number; snapshot: Snapshot }
  | { type: 'auth.required' }
  | { type: 'auth.error'; message: string; retry_after_s?: number }
  | { type: 'ack'; idempotency_key: string; order_id?: string }
  | { type: 'order.state'; order: OrderView }
  | { type: 'table.state'; table: TableState }
  | { type: 'tables.updated'; tables: DiningTable[] }
  | { type: 'kds.snapshot'; tickets: Ticket[] }
  | { type: 'ticket.update'; ticket: Ticket }
  | { type: 'receipt.issued'; receipt: ReceiptView; printed?: boolean }
  | { type: 'order.prebill_issued'; prebill: PreBillView }
  | { type: 'shift.state'; shift: ShiftView | null }
  | { type: 'shift.status'; open: boolean }
  | { type: 'shift.zreport'; report: ZReport }
  | { type: 'availability.updated'; menu_item_id: string; available: boolean }
  | { type: 'menu.updated'; menu_items: MenuItem[]; menu_categories: MenuCategory[] }
  | { type: 'modifiers.updated'; modifiers: MenuModifier[] }
  | { type: 'settings.data'; settings: StoreSettings }
  | { type: 'store.updated'; store_info: StoreInfo }
  | { type: 'staff.data'; staff: StaffMember[] }
  | { type: 'history.data'; business_day: string; entries: OrderHistoryEntry[] }
  | { type: 'report.sales_data'; report: SalesReport }
  | { type: 'inventory.data'; inventory: InventorySnapshot }
  | { type: 'system.status_data'; status: SystemStatus }
  | { type: 'sessions.data'; sessions: ActiveSessionInfo[] }
  | { type: 'printer.discovered'; printers: DiscoveredPrinter[] }
  | { type: 'printer.test_result'; station: string; ok: boolean; message: string }
  | { type: 'error'; idempotency_key?: string; message: string };
