import { useState } from 'react';
import {
  buildPromptPayPayload,
  formatBaht,
  hasPermission,
  PAYMENT_METHOD_LABELS,
  stationLabel,
  type DiscountKind,
  type KitchenStatus,
  type MenuItem,
  type MenuModifier,
  type OrderItemView,
} from '@pos/shared';
import {
  addItem,
  applyDiscount,
  closeOrder,
  errorMessage,
  mergeOrders,
  moveTable,
  printPreBill,
  recordPayment,
  removeDiscount,
  removeItem,
  sendOrder,
  setGuests,
  voidItem,
  voidOrder,
  type HubState,
} from '../hub.ts';
import {
  IconCamera,
  IconCart,
  IconCash,
  IconCheck,
  IconChevronLeft,
  IconCompactGrid,
  IconList,
  IconMenu,
  IconMinus,
  IconMore,
  IconPlus,
  IconPrinter,
  IconQr,
  IconSearch,
  IconSend,
  IconTag,
  IconTrash,
  IconUsers,
  IconX,
} from '../Icons.tsx';
import { QrCode } from '../QrCode.tsx';
import { Toast } from '../Toast.tsx';
import { compressImageFile } from '../image.ts';

interface Props {
  hub: HubState;
  orderId: string;
  onBack: () => void;
  onOpenOrder: (id: string) => void;
  onGoShift: () => void;
  onMenu: () => void;
}

interface Sheet {
  item: MenuItem;
  qty: number;
  selectedModIds: string[];
  note: string;
}

type PayTab = 'cash' | 'promptpay';

const STATUS_LABEL: Record<KitchenStatus, string> = {
  queued: 'รอครัว',
  cooking: 'กำลังทำ',
  served: 'เสิร์ฟแล้ว',
  voided: 'ยกเลิก',
};

interface OptionGroup {
  key: string;
  label: string;
  options: { mod: MenuModifier; label: string }[];
}

function groupItemOptions(mods: MenuModifier[]): OptionGroup[] {
  const map = new Map<string, OptionGroup>();
  for (const mod of mods) {
    const colonIdx = mod.name.indexOf(':');
    const hasGroup = colonIdx > 0 && colonIdx < mod.name.length - 1;
    const key = hasGroup ? mod.name.slice(0, colonIdx).trim() : '';
    const label = hasGroup ? mod.name.slice(colonIdx + 1).trim() : mod.name;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        label: key || 'รายละเอียด / ตัวเลือกของเมนูนี้',
        options: [],
      };
      map.set(key, group);
    }
    group.options.push({ mod, label });
  }
  return [...map.values()];
}

function compressSlipImage(file: File, maxDim = 800): Promise<string> {
  return compressImageFile(file, {
    maxDim,
    mime: 'image/jpeg',
    quality: 0.72,
    fallbackQuality: 0.52,
    maxDataUrlLength: 320_000,
    fillBackground: '#ffffff',
    errorLabel: 'รูปสลิป',
  });
}

function parseBahtToSatang(text: string): number | null {
  const cleaned = text.trim().replace(/,/g, '');
  if (!cleaned) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [b, s = ''] = cleaned.split('.');
  return Number(b) * 100 + Number(s.padEnd(2, '0'));
}

export function Order({ hub, orderId, onBack, onOpenOrder, onGoShift, onMenu }: Props) {
  const order = hub.orders[orderId];
  const [cat, setCat] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [menuView, setMenuView] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('pos.order.menuView') === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [mobilePane, setMobilePane] = useState<'menu' | 'cart'>('menu');
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [voiding, setVoiding] = useState<{ itemId: string; reason: string } | null>(null);
  const [guestSheet, setGuestSheet] = useState<number | null>(null);
  const [paySheet, setPaySheet] = useState<{
    tab: PayTab;
    amount: string;
    tendered: string;
    slipImage: string | null;
  } | null>(null);
  const [slipBusy, setSlipBusy] = useState(false);
  const [slipZoom, setSlipZoom] = useState<string | null>(null);
  const [discountSheet, setDiscountSheet] = useState<{ kind: DiscountKind; value: string; reason: string } | null>(
    null,
  );
  const [actionsOpen, setActionsOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [voidOrderSheet, setVoidOrderSheet] = useState<{ reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!order) {
    return (
      <main className="page-body">
        <div className="empty-card">
          <p>ไม่พบออเดอร์ (อาจปิดบิลหรือยกเลิกแล้ว)</p>
          <button className="btn-primary" onClick={onBack}>
            กลับผังโต๊ะ
          </button>
        </div>
      </main>
    );
  }

  const categoryOrder = hub.categories.map((c) => c.name);
  const categories = [
    ...categoryOrder.filter((name) => hub.menu.some((m) => m.category === name)),
    ...[...new Set(hub.menu.map((m) => m.category))].filter((name) => !categoryOrder.includes(name)),
  ];
  const activeCat = cat === 'ALL' || categories.includes(cat) ? cat : 'ALL';
  const q = query.trim().toLowerCase();
  const items = hub.menu.filter((m) => {
    const matchCat = activeCat === 'ALL' || m.category === activeCat;
    const matchQuery = !q || m.name_th.toLowerCase().includes(q) || m.name_en.toLowerCase().includes(q);
    return matchCat && matchQuery;
  });
  const groupedItems = categories
    .map((category) => ({ category, items: items.filter((m) => m.category === category) }))
    .filter((group) => group.items.length > 0);

  const table = order.table_id ? hub.tables.find((t) => t.id === order.table_id) : null;
  const canPay = hub.staff !== null && hasPermission(hub.staff, 'take_payment');
  const canVoid = hub.staff !== null && hasPermission(hub.staff, 'void');
  const canDiscount = hub.staff !== null && hasPermission(hub.staff, 'discount');
  const canShift = hub.staff !== null && hasPermission(hub.staff, 'open_drawer');
  const drafts = order.items.filter((i) => i.sent_at === null);
  const sent = order.items.filter((i) => i.sent_at !== null);
  const activeItems = order.items.filter((i) => i.kitchen_status !== 'voided');
  const activeQtyCount = activeItems.reduce((s, i) => s + i.qty, 0);
  const orderedQtyByMenu = new Map<string, number>();
  for (const it of activeItems) {
    orderedQtyByMenu.set(it.menu_item_id, (orderedQtyByMenu.get(it.menu_item_id) ?? 0) + it.qty);
  }

  const switchMenuView = (next: 'grid' | 'list') => {
    setMenuView(next);
    try {
      localStorage.setItem('pos.order.menuView', next);
    } catch {
      // ignore storage errors
    }
  };

  const freeTables = hub.tables.filter((t) => {
    if (t.id === order.table_id) return false;
    const st = hub.tableState[t.id];
    return !st || st.status === 'free';
  });
  const otherOpenOrders = Object.values(hub.orders).filter((o) => o.status === 'open' && o.id !== order.id);

  const run = async (fn: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    try {
      await fn();
      then?.();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmAdd = () => {
    if (!sheet) return;
    const mods = hub.modifiers
      .filter((m) => sheet.selectedModIds.includes(m.id))
      .map((m) => ({ name: m.name, price_delta_satang: m.price_delta_satang }));
    void run(
      () => addItem(order.id, sheet.item.id, sheet.qty, mods, sheet.note.trim() || undefined),
      () => setSheet(null),
    );
  };

  const openItemSheet = (m: MenuItem) => {
    const groups = groupItemOptions(hub.modifiers.filter((mod) => mod.menu_item_id === m.id));
    setSheet({
      item: m,
      qty: 1,
      selectedModIds: groups.map((g) => g.options[0]!.mod.id),
      note: '',
    });
  };

  const selectItemOption = (groupKey: string, modId: string) => {
    if (!sheet) return;
    const groupModIds = new Set((itemOptionGroups.find((g) => g.key === groupKey)?.options ?? []).map((o) => o.mod.id));
    const next = sheet.selectedModIds.filter((id) => !groupModIds.has(id));
    next.push(modId);
    setSheet({ ...sheet, selectedModIds: next });
  };

  const itemOptions: MenuModifier[] = sheet ? hub.modifiers.filter((m) => m.menu_item_id === sheet.item.id) : [];
  const itemOptionGroups = groupItemOptions(itemOptions);
  const sheetUnitSatang = sheet
    ? sheet.item.price_satang +
      hub.modifiers.filter((m) => sheet.selectedModIds.includes(m.id)).reduce((s, m) => s + m.price_delta_satang, 0)
    : 0;

  const confirmVoid = () => {
    if (!voiding) return;
    void run(
      () => voidItem(voiding.itemId, voiding.reason),
      () => setVoiding(null),
    );
  };

  const confirmGuests = () => {
    if (guestSheet === null) return;
    void run(
      () => setGuests(order.id, guestSheet),
      () => setGuestSheet(null),
    );
  };

  const openPaySheet = () => {
    if (drafts.length > 0) {
      setErr('ยังมีรายการที่ยังไม่ส่งครัว กรุณาส่งครัวหรือลบก่อนชำระเงิน');
      return;
    }
    if (activeItems.length === 0) {
      setErr('ไม่มีรายการอาหารในบิล');
      return;
    }
    const dueStr = (order.due_satang / 100).toFixed(order.due_satang % 100 === 0 ? 0 : 2);
    setPaySheet({ tab: 'cash', amount: dueStr, tendered: '0', slipImage: null });
  };

  const handleSlipFile = (file: File | undefined, input?: HTMLInputElement) => {
    if (!file || !paySheet) return;
    setSlipBusy(true);
    void compressSlipImage(file)
      .then((dataUrl) => {
        setPaySheet((prev) => (prev ? { ...prev, slipImage: dataUrl } : prev));
      })
      .catch((e) => setErr(errorMessage(e)))
      .finally(() => {
        setSlipBusy(false);
        if (input) input.value = '';
      });
  };

  const requireSlip = hub.storeInfo?.require_promptpay_slip !== false;

  const confirmPayment = async () => {
    if (!paySheet) return;
    const amountSatang = order.due_satang;
    if (amountSatang <= 0) {
      setErr('ไม่มียอดคงเหลือให้ชำระ');
      return;
    }
    let tenderedSatang: number | undefined;
    if (paySheet.tab === 'cash') {
      const t = parseBahtToSatang(paySheet.tendered);
      if (t === null || t < amountSatang) {
        setErr('ยอดเงินที่รับมาต้องไม่น้อยกว่ายอดชำระ');
        return;
      }
      tenderedSatang = t;
    } else if (requireSlip && !paySheet.slipImage) {
      setErr('กรุณาถ่ายรูปสลิปการโอนของลูกค้าก่อนกดยืนยัน');
      return;
    }

    setBusy(true);
    try {
      const method = paySheet.tab === 'cash' ? 'cash' : 'promptpay_static';
      await recordPayment(
        order.id,
        method,
        amountSatang,
        tenderedSatang,
        paySheet.tab === 'promptpay' ? 'manual_verified' : 'auto',
        paySheet.tab === 'promptpay' ? (paySheet.slipImage ?? undefined) : undefined,
      );
      if (amountSatang >= order.due_satang) {
        await closeOrder(order.id, false);
        setPaySheet(null);
        onBack();
      } else {
        const nextDue = order.due_satang - amountSatang;
        const nextStr = (nextDue / 100).toFixed(nextDue % 100 === 0 ? 0 : 2);
        setPaySheet({ ...paySheet, amount: nextStr, tendered: nextStr, slipImage: null });
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmCloseOnly = async () => {
    setBusy(true);
    try {
      await closeOrder(order.id, false);
      setPaySheet(null);
      onBack();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmDiscount = () => {
    if (!discountSheet) return;
    const scaled = parseBahtToSatang(discountSheet.value);
    if (scaled === null || scaled <= 0) {
      setErr('กรอกจำนวนส่วนลดให้ถูกต้อง');
      return;
    }
    const opts = discountSheet.kind === 'percent' ? { value_bp: scaled } : { amount_satang: scaled };
    void run(
      () => applyDiscount(order.id, discountSheet.kind, discountSheet.reason, opts),
      () => setDiscountSheet(null),
    );
  };

  const confirmVoidOrder = () => {
    if (!voidOrderSheet) return;
    void run(
      () => voidOrder(order.id, voidOrderSheet.reason.trim() || undefined),
      () => {
        setVoidOrderSheet(null);
        onBack();
      },
    );
  };

  const payAmountSatang = order.due_satang;
  const payAmountValid = payAmountSatang > 0;
  const payTenderedParsed = paySheet ? parseBahtToSatang(paySheet.tendered) : null;
  const payTenderedSatang = payTenderedParsed ?? 0;
  const payCashValid = payTenderedParsed !== null && payTenderedParsed >= payAmountSatang;
  const changePreview = Math.max(0, payTenderedSatang - payAmountSatang);
  let promptPayPayload: string | null = null;
  if (paySheet?.tab === 'promptpay' && hub.storeInfo?.promptpay_id && payAmountValid) {
    try {
      promptPayPayload = buildPromptPayPayload(hub.storeInfo.promptpay_id, payAmountSatang);
    } catch {
      promptPayPayload = null;
    }
  }

  const menuCard = (m: MenuItem) => {
    const soldOut = hub.availability[m.id] === false;
    const itemOpts = hub.modifiers.filter((mod) => mod.menu_item_id === m.id);
    const optGroups = groupItemOptions(itemOpts);
    const optSummary =
      optGroups.length > 1
        ? `เลือก ${optGroups.map((g) => g.label).join(' · ')}`
        : itemOpts.length <= 3
          ? itemOpts.map((o) => o.name).join(' / ')
          : `${itemOpts
              .slice(0, 3)
              .map((o) => o.name)
              .join(' / ')} +${itemOpts.length - 3}`;
    const inOrderQty = orderedQtyByMenu.get(m.id) ?? 0;

    if (menuView === 'list') {
      return (
        <button
          key={m.id}
          className={`menu-list-row st-${m.station} ${soldOut ? 'soldout' : ''} ${inOrderQty > 0 ? 'in-order' : ''}`}
          disabled={soldOut}
          onClick={() => openItemSheet(m)}
        >
          {m.image_url && (
            <img
              className="mc-list-thumb"
              src={m.image_url}
              alt={m.name_th}
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          )}
          <div className="mc-list-main">
            <div className="mc-list-title">
              <span className="mc-name">{m.name_th}</span>
              {soldOut && <span className="mc-sold">หมด</span>}
            </div>
            {itemOpts.length > 0 && <div className="mc-opts">{optSummary}</div>}
          </div>
          <div className="mc-list-right">
            {inOrderQty > 0 && <span className="mc-qty-badge num">{inOrderQty}×</span>}
            <span className="mc-price num">฿{formatBaht(m.price_satang)}</span>
          </div>
        </button>
      );
    }

    return (
      <button
        key={m.id}
        className={`menu-card st-${m.station} ${soldOut ? 'soldout' : ''} ${m.image_url ? 'has-img' : ''} ${inOrderQty > 0 ? 'in-order' : ''}`}
        disabled={soldOut}
        onClick={() => openItemSheet(m)}
      >
        {inOrderQty > 0 && <span className="mc-qty-badge mc-qty-float num">{inOrderQty}×</span>}
        {m.image_url && (
          <img className="mc-img" src={m.image_url} alt={m.name_th} loading="lazy" referrerPolicy="no-referrer" />
        )}
        <div className="mc-head">
          <span className="mc-station">{stationLabel(m.station)}</span>
          {soldOut && <span className="mc-sold">หมด</span>}
        </div>
        <div className="mc-name">{m.name_th}</div>
        {itemOpts.length > 0 ? <div className="mc-opts">{optSummary}</div> : <div className="mc-en">{m.name_en}</div>}
        <div className="mc-price num">฿{formatBaht(m.price_satang)}</div>
      </button>
    );
  };

  const line = (it: OrderItemView) => (
    <div key={it.id} className={`cart-line ${it.kitchen_status === 'voided' ? 'voided' : ''}`}>
      <span className="cl-qty num">{it.qty}×</span>
      <div className="cl-info">
        <div className="cl-name">{it.name_th}</div>
        {it.modifiers.map((m, mi) => (
          <span key={`${m.name}-${mi}`} className="cl-note">
            + {m.name}
          </span>
        ))}
        {it.note && <span className="cl-note">“{it.note}”</span>}
        {it.sent_at !== null && <span className={`badge ${it.kitchen_status}`}>{STATUS_LABEL[it.kitchen_status]}</span>}
      </div>
      <div className="cl-right">
        <span className="cl-price num">฿{formatBaht(it.line_satang)}</span>
        {it.sent_at === null ? (
          <button className="text-btn danger" onClick={() => run(() => removeItem(it.id))} disabled={busy}>
            ลบ
          </button>
        ) : (
          canVoid &&
          it.kitchen_status !== 'voided' && (
            <button className="text-btn danger" onClick={() => setVoiding({ itemId: it.id, reason: '' })}>
              ยกเลิก
            </button>
          )
        )}
      </div>
    </div>
  );

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        <button className="btn-ghost sm" onClick={onBack}>
          <IconChevronLeft size={18} />
          <span>ผังโต๊ะ</span>
        </button>
        <div className="topbar-title">
          <h1>{table ? `โต๊ะ ${table.label}` : 'สั่งกลับบ้าน'}</h1>
          <span className="order-no-tag num">#{order.order_no}</span>
          {table && order.guest_count !== null && (
            <button className="guest-chip" onClick={() => setGuestSheet(order.guest_count)}>
              <IconUsers size={14} />
              <span>{order.guest_count} ท่าน</span>
            </button>
          )}
        </div>
        <div className="topbar-actions">
          <button
            className="btn-outline sm"
            onClick={() => void run(() => printPreBill(order.id))}
            disabled={busy || activeItems.length === 0}
            title="พิมพ์ใบเรียกเก็บเงิน (เช็คบิล)"
          >
            <IconPrinter size={15} />
            <span className="hide-narrow">เรียกเก็บเงิน</span>
          </button>
          {canDiscount && (
            <button
              className="btn-outline sm"
              onClick={() => setDiscountSheet({ kind: 'percent', value: '', reason: '' })}
            >
              <IconTag size={15} />
              <span className="hide-narrow">ส่วนลด</span>
            </button>
          )}
          <button className="btn-outline sm" onClick={() => setActionsOpen(true)}>
            <IconMore size={16} />
            <span className="hide-narrow">จัดการ</span>
          </button>
          <span className={`dot ${hub.conn}`} />
        </div>
      </header>

      <div className={`register-layout pane-${mobilePane}`}>
        {/* Menu catalog panel */}
        <section className="menu-panel">
          <div className="menu-toolbar">
            <div className="menu-search-row">
              <div className="search-box">
                <IconSearch size={16} />
                <input
                  type="search"
                  placeholder="ค้นหาเมนูอาหาร / เครื่องดื่ม…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="ค้นหาเมนู"
                />
                {query && (
                  <button className="search-clear" onClick={() => setQuery('')} aria-label="ล้างคำค้นหา">
                    <IconX size={15} />
                  </button>
                )}
              </div>
              <div className="menu-view-toggle" role="group" aria-label="รูปแบบแสดงเมนู">
                <button
                  type="button"
                  className={menuView === 'grid' ? 'active' : ''}
                  onClick={() => switchMenuView('grid')}
                  title="มุมมองตาราง"
                  aria-label="มุมมองตาราง"
                >
                  <IconCompactGrid size={16} />
                </button>
                <button
                  type="button"
                  className={menuView === 'list' ? 'active' : ''}
                  onClick={() => switchMenuView('list')}
                  title="มุมมองรายการ"
                  aria-label="มุมมองรายการ"
                >
                  <IconList size={16} />
                </button>
              </div>
            </div>
          </div>

          <div className="menu-body">
            <nav className="menu-cat-rail" aria-label="หมวดหมู่เมนู">
              <button className={`cat-rail-btn ${activeCat === 'ALL' ? 'active' : ''}`} onClick={() => setCat('ALL')}>
                <span className="cat-rail-name">ทั้งหมด</span>
                <span className="cat-rail-count num">{hub.menu.length}</span>
              </button>
              {categories.map((c) => {
                const count = hub.menu.filter((m) => m.category === c).length;
                return (
                  <button
                    key={c}
                    className={`cat-rail-btn ${activeCat === c ? 'active' : ''}`}
                    onClick={() => setCat(c)}
                  >
                    <span className="cat-rail-name">{c}</span>
                    <span className="cat-rail-count num">{count}</span>
                  </button>
                );
              })}
            </nav>

            <div className="menu-scroll">
              {items.length === 0 ? (
                <p className="muted menu-empty">ไม่พบเมนูที่ค้นหา</p>
              ) : activeCat === 'ALL' ? (
                groupedItems.map((group) => (
                  <section key={group.category} className="menu-cat-section">
                    <div className="menu-cat-head">
                      <h3>{group.category}</h3>
                      <span className="menu-cat-count num">{group.items.length} รายการ</span>
                    </div>
                    <div className={menuView === 'list' ? 'menu-list' : 'menu-grid'}>{group.items.map(menuCard)}</div>
                  </section>
                ))
              ) : (
                <div className={menuView === 'list' ? 'menu-list' : 'menu-grid'}>{items.map(menuCard)}</div>
              )}
            </div>
          </div>
        </section>

        {/* Register cart / bill panel */}
        <aside className="cart-panel">
          <div className="cart-head-mobile">
            <button className="btn-ghost sm" onClick={() => setMobilePane('menu')}>
              <IconChevronLeft size={18} />
              <span>กลับเลือกเมนู</span>
            </button>
            <strong>รายการในบิล ({activeQtyCount})</strong>
          </div>

          <div className="cart-lines">
            {order.items.length === 0 && (
              <div className="cart-empty">
                <IconCart size={28} />
                <p>ยังไม่มีรายการอาหาร</p>
                <small>แตะเมนูด้านซ้ายเพื่อเพิ่มลงบิล</small>
              </div>
            )}

            {drafts.length > 0 && (
              <div className="cart-group">
                <div className="cart-group-title draft">
                  <span>ยังไม่ส่งครัว</span>
                  <span className="pill-xs warn">{drafts.length}</span>
                </div>
                {drafts.map(line)}
              </div>
            )}

            {sent.length > 0 && (
              <div className="cart-group">
                <div className="cart-group-title">
                  <span>ส่งครัวแล้ว</span>
                  <span className="pill-xs">{sent.length}</span>
                </div>
                {sent.map(line)}
              </div>
            )}

            {order.discounts.length > 0 && (
              <div className="cart-group">
                <div className="cart-group-title">
                  <span>ส่วนลด</span>
                </div>
                {order.discounts.map((d) => (
                  <div key={d.id} className="cart-line compact">
                    <div className="cl-info">
                      <span className="cl-name">
                        {d.reason}
                        {d.kind === 'percent' && d.value_bp ? ` (${d.value_bp / 100}%)` : ''}
                      </span>
                    </div>
                    <div className="cl-right">
                      <span className="cl-price num discount-amt">−฿{formatBaht(d.amount_satang)}</span>
                      {canDiscount && (
                        <button
                          className="text-btn danger"
                          onClick={() => run(() => removeDiscount(d.id))}
                          disabled={busy}
                        >
                          ลบ
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {order.payments.length > 0 && (
              <div className="cart-group">
                <div className="cart-group-title">
                  <span>ชำระแล้วบางส่วน</span>
                </div>
                {order.payments.map((p) => (
                  <div key={p.id} className="cart-line compact">
                    <div className="cl-info">
                      <span className="cl-name">{PAYMENT_METHOD_LABELS[p.method] ?? p.method}</span>
                    </div>
                    <div className="cl-right">
                      <span className="cl-price num">฿{formatBaht(p.amount_satang)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="cart-footer">
            <div className="totals-rows">
              <div>
                <span>รวมอาหาร</span>
                <span className="num">฿{formatBaht(order.subtotal_satang)}</span>
              </div>
              {order.discount_satang > 0 && (
                <div className="discount-row">
                  <span>ส่วนลด</span>
                  <span className="num">−฿{formatBaht(order.discount_satang)}</span>
                </div>
              )}
              {order.service_charge_satang > 0 && (
                <div>
                  <span>ค่าบริการ {order.service_charge_rate_bp / 100}%</span>
                  <span className="num">฿{formatBaht(order.service_charge_satang)}</span>
                </div>
              )}
              <div className="grand-row">
                <span>{order.paid_satang > 0 ? 'คงเหลือชำระ' : 'ยอดสุทธิ'}</span>
                <span className="num">
                  ฿{formatBaht(order.paid_satang > 0 ? order.due_satang : order.total_satang)}
                </span>
              </div>
              <div className="vat-row">
                <span>ราคารวม VAT {order.vat_rate_bp / 100}% แล้ว</span>
                <span className="num">฿{formatBaht(order.vat_satang)}</span>
              </div>
            </div>

            <div className={`cart-cta-row ${canPay ? '' : 'single'}`}>
              <button
                className="btn-primary lg"
                onClick={() => run(() => sendOrder(order.id))}
                disabled={busy || drafts.length === 0}
              >
                <IconSend size={18} />
                <span>ส่งครัว{drafts.length > 0 ? ` (${drafts.length})` : ''}</span>
              </button>
              {canPay ? (
                <button
                  className="btn-checkout lg"
                  onClick={openPaySheet}
                  disabled={busy || activeItems.length === 0 || drafts.length > 0}
                >
                  <span>ชำระเงิน</span>
                </button>
              ) : (
                <button
                  className="btn-outline lg"
                  onClick={() => run(() => printPreBill(order.id))}
                  disabled={busy || activeItems.length === 0}
                >
                  <IconPrinter size={18} />
                  <span>เช็คบิล</span>
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* Mobile sticky bottom cart bar when browsing menu */}
      {mobilePane === 'menu' && (
        <div className="mobile-cart-bar">
          <button className="mcb-summary" onClick={() => setMobilePane('cart')}>
            <span className="mcb-count num">{activeQtyCount}</span>
            <div className="mcb-text">
              <strong>ดูรายการในบิล</strong>
              <small>{drafts.length > 0 ? `รอส่งครัว ${drafts.length} รายการ` : 'ส่งครัวครบแล้ว'}</small>
            </div>
            <strong className="mcb-total num">฿{formatBaht(order.due_satang)}</strong>
          </button>
          {drafts.length > 0 ? (
            <button className="btn-primary mcb-act" onClick={() => run(() => sendOrder(order.id))} disabled={busy}>
              ส่งครัว
            </button>
          ) : canPay ? (
            <button className="btn-checkout mcb-act" onClick={openPaySheet} disabled={busy || activeItems.length === 0}>
              ชำระเงิน
            </button>
          ) : (
            <button
              className="btn-outline mcb-act"
              onClick={() => run(() => printPreBill(order.id))}
              disabled={busy || activeItems.length === 0}
            >
              เช็คบิล
            </button>
          )}
        </div>
      )}

      {/* Add item sheet */}
      {sheet && (
        <div className="sheet-backdrop" onClick={() => setSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>{sheet.item.name_th}</b>
              <small className="muted num">
                {sheet.item.name_en} · ฿{formatBaht(sheet.item.price_satang)}
              </small>
            </div>
            <div className="stepper">
              <button
                className="stepper-btn"
                onClick={() => setSheet({ ...sheet, qty: Math.max(1, sheet.qty - 1) })}
                aria-label="ลดจำนวน"
              >
                <IconMinus size={20} />
              </button>
              <div className="stepper-val">
                <span className="num">{sheet.qty}</span>
                <small>จำนวน</small>
              </div>
              <button
                className="stepper-btn"
                onClick={() => setSheet({ ...sheet, qty: sheet.qty + 1 })}
                aria-label="เพิ่มจำนวน"
              >
                <IconPlus size={20} />
              </button>
            </div>
            {itemOptionGroups.map((group) => (
              <div key={group.key || '_default'} className="field">
                <span>{group.label} (เลือก 1 อย่าง)</span>
                <div className="chips" role="radiogroup" aria-label={group.label}>
                  {group.options.map(({ mod, label }) => {
                    const active = sheet.selectedModIds.includes(mod.id);
                    const isSingleGroup = itemOptionGroups.length === 1;
                    const totalOptSatang = sheet.item.price_satang + mod.price_delta_satang;
                    return (
                      <button
                        key={mod.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`chip ${active ? 'active' : ''}`}
                        onClick={() => selectItemOption(group.key, mod.id)}
                      >
                        {isSingleGroup
                          ? `${label} · ฿${formatBaht(totalOptSatang)}`
                          : mod.price_delta_satang > 0
                            ? `${label} +฿${formatBaht(mod.price_delta_satang)}`
                            : label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <input
              placeholder="หมายเหตุ เช่น ไม่ใส่ผัก, เผ็ดน้อย, หวานน้อย"
              value={sheet.note}
              onChange={(e) => setSheet({ ...sheet, note: e.target.value })}
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setSheet(null)}>
                ยกเลิก
              </button>
              <button className="btn-primary" onClick={confirmAdd} disabled={busy}>
                เพิ่มลงบิล · ฿{formatBaht(sheetUnitSatang * sheet.qty)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void item sheet */}
      {voiding && (
        <div className="sheet-backdrop" onClick={() => setVoiding(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ยกเลิกรายการอาหาร</b>
              <small className="muted">ระบบจะบันทึกชื่อผู้ทำรายการและแจ้งจอครัวทันที</small>
            </div>
            <input
              placeholder="ระบุเหตุผล (จำเป็น)"
              value={voiding.reason}
              onChange={(e) => setVoiding({ ...voiding, reason: e.target.value })}
              autoFocus
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setVoiding(null)}>
                ปิด
              </button>
              <button className="btn-danger" onClick={confirmVoid} disabled={busy || !voiding.reason.trim()}>
                ยืนยันยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Guest count sheet */}
      {guestSheet !== null && (
        <div className="sheet-backdrop" onClick={() => setGuestSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>แก้ไขจำนวนลูกค้า</b>
            </div>
            <div className="stepper">
              <button className="stepper-btn" onClick={() => setGuestSheet(Math.max(1, guestSheet - 1))}>
                <IconMinus size={20} />
              </button>
              <div className="stepper-val">
                <span className="num">{guestSheet}</span>
                <small>ท่าน</small>
              </div>
              <button className="stepper-btn" onClick={() => setGuestSheet(Math.min(99, guestSheet + 1))}>
                <IconPlus size={20} />
              </button>
            </div>
            <div className="row">
              <button className="btn-outline" onClick={() => setGuestSheet(null)}>
                ยกเลิก
              </button>
              <button className="btn-primary" onClick={confirmGuests} disabled={busy}>
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment & Close Bill sheet */}
      {paySheet && (
        <div className="sheet-backdrop" onClick={() => setPaySheet(null)}>
          <div className="sheet pay-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="pay-header">
              <div>
                <b>ชำระเงินบิล #{order.order_no}</b>
                <small className="muted">{table ? `โต๊ะ ${table.label}` : 'สั่งกลับบ้าน'}</small>
              </div>
              <div className="pay-due-box">
                <small>ยอดคงเหลือ</small>
                <strong className="num">฿{formatBaht(order.due_satang)}</strong>
              </div>
            </div>

            {order.due_satang === 0 ? (
              <div className="row">
                <button className="btn-outline" onClick={() => setPaySheet(null)}>
                  ปิด
                </button>
                <button className="btn-checkout" onClick={() => void confirmCloseOnly()} disabled={busy}>
                  ปิดบิลและออกใบเสร็จ
                </button>
              </div>
            ) : (
              <>
                <div className="seg-control">
                  <button
                    className={paySheet.tab === 'cash' ? 'active' : ''}
                    onClick={() => setPaySheet({ ...paySheet, tab: 'cash' })}
                  >
                    <IconCash size={18} />
                    <span>เงินสด</span>
                  </button>
                  <button
                    className={paySheet.tab === 'promptpay' ? 'active' : ''}
                    onClick={() => setPaySheet({ ...paySheet, tab: 'promptpay' })}
                  >
                    <IconQr size={18} />
                    <span>พร้อมเพย์ QR</span>
                  </button>
                </div>

                {paySheet.tab === 'cash' && !hub.shiftOpen && (
                  <div className="warn-box">
                    <span>
                      {canShift
                        ? 'ยังไม่ได้เปิดกะ — ต้องเปิดกะก่อนรับเงินสด'
                        : 'ยังไม่ได้เปิดกะ — กรุณาแจ้งแคชเชียร์หรือผู้จัดการเปิดกะก่อนรับเงินสด'}
                    </span>
                    {canShift && (
                      <button
                        className="btn-primary sm"
                        onClick={() => {
                          setPaySheet(null);
                          onGoShift();
                        }}
                      >
                        ไปเปิดกะ
                      </button>
                    )}
                  </div>
                )}

                <div className="pay-due-box">
                  <span>ยอดที่ต้องชำระ</span>
                  <strong className="num">฿{formatBaht(payAmountSatang)}</strong>
                </div>

                {paySheet.tab === 'cash' ? (
                  <>
                    <label className="field">
                      <span>รับเงินสดมา (บาท)</span>
                      <input
                        className="num input-lg"
                        inputMode="decimal"
                        value={paySheet.tendered}
                        onFocus={(e) => {
                          if (e.currentTarget.value === '0') e.currentTarget.select();
                        }}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const cleaned =
                            raw.length > 1 && raw.startsWith('0') && !raw.startsWith('0.')
                              ? raw.replace(/^0+/, '') || '0'
                              : raw;
                          setPaySheet({ ...paySheet, tendered: cleaned });
                        }}
                      />
                    </label>
                    <div className="chips">
                      <button
                        className="chip"
                        onClick={() =>
                          setPaySheet({
                            ...paySheet,
                            tendered: (payAmountSatang / 100).toFixed(payAmountSatang % 100 === 0 ? 0 : 2),
                          })
                        }
                      >
                        พอดี
                      </button>
                      {[100, 500, 1000].map((v) => (
                        <button
                          key={v}
                          className="chip"
                          onClick={() => setPaySheet({ ...paySheet, tendered: String(v) })}
                        >
                          ฿{v}
                        </button>
                      ))}
                    </div>
                    <div className="change-box">
                      <span>เงินทอน</span>
                      <strong className="num">฿{formatBaht(changePreview)}</strong>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="qr-box">
                      {promptPayPayload ? (
                        <>
                          <div className="qr-badge">PromptPay</div>
                          <QrCode value={promptPayPayload} size={164} />
                          <div className="qr-amount num">฿{formatBaht(payAmountSatang)}</div>
                          <small className="muted">พร้อมเพย์ {hub.storeInfo?.promptpay_id}</small>
                        </>
                      ) : (
                        <p className="error">ยังไม่ได้ตั้งค่า PromptPay ID หรือยอดไม่ถูกต้อง</p>
                      )}
                    </div>

                    <div className={`slip-capture-box ${paySheet.slipImage ? 'has-slip' : ''}`}>
                      <div className="slip-capture-head">
                        <strong>หลักฐานสลิปโอนเงิน *</strong>
                        {paySheet.slipImage ? (
                          <span className="pill-xs ok">
                            <IconCheck size={12} /> แนบสลิปแล้ว
                          </span>
                        ) : (
                          <span className="pill-xs warn">ต้องถ่ายก่อนยืนยัน</span>
                        )}
                      </div>

                      {paySheet.slipImage ? (
                        <div className="slip-preview-row">
                          <button
                            type="button"
                            className="slip-thumb-btn"
                            onClick={() => setSlipZoom(paySheet.slipImage)}
                            title="แตะเพื่อดูรูปใหญ่"
                          >
                            <img className="slip-thumb" src={paySheet.slipImage} alt="สลิปโอนเงิน" />
                          </button>
                          <div className="slip-preview-actions">
                            <label className="btn-outline sm upload-btn">
                              <IconCamera size={15} />
                              <span>{slipBusy ? 'กำลังประมวลผล…' : 'ถ่ายใหม่'}</span>
                              <input
                                type="file"
                                accept="image/*"
                                capture="environment"
                                hidden
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  handleSlipFile(f, e.currentTarget);
                                }}
                              />
                            </label>
                            <button
                              type="button"
                              className="btn-ghost sm danger"
                              onClick={() => setPaySheet({ ...paySheet, slipImage: null })}
                            >
                              <IconTrash size={14} />
                              <span>ลบ</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="slip-capture-actions">
                          <label className="btn-primary sm upload-btn">
                            <IconCamera size={16} />
                            <span>{slipBusy ? 'กำลังประมวลผล…' : 'ถ่ายรูปสลิปโอนเงิน'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              hidden
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                handleSlipFile(f, e.currentTarget);
                              }}
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  </>
                )}

                <div className="row">
                  <button className="btn-outline" onClick={() => setPaySheet(null)}>
                    ยกเลิก
                  </button>
                  <button
                    className="btn-checkout"
                    disabled={
                      busy ||
                      slipBusy ||
                      !payAmountValid ||
                      (paySheet.tab === 'cash' && (!hub.shiftOpen || !payCashValid)) ||
                      (paySheet.tab === 'promptpay' && requireSlip && !paySheet.slipImage)
                    }
                    onClick={() => void confirmPayment()}
                  >
                    {paySheet.tab === 'promptpay'
                      ? paySheet.slipImage || !requireSlip
                        ? 'ยืนยันรับเงิน (สลิปถูกต้อง)'
                        : 'ถ่ายรูปสลิปก่อนยืนยัน'
                      : !payCashValid
                        ? 'กรอกยอดรับเงินสดให้ครบ'
                        : 'รับเงิน & ปิดบิล'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {slipZoom && (
        <div className="slip-lightbox" onClick={() => setSlipZoom(null)}>
          <button
            type="button"
            className="icon-btn slip-lightbox-close"
            onClick={() => setSlipZoom(null)}
            aria-label="ปิด"
          >
            <IconX size={20} />
          </button>
          <img src={slipZoom} alt="สลิปโอนเงินขยายใหญ่" onClick={(e) => e.stopPropagation()} />
        </div>
      )}

      {/* Discount sheet */}
      {discountSheet && (
        <div className="sheet-backdrop" onClick={() => setDiscountSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>เพิ่มส่วนลด</b>
            </div>
            <div className="seg-control">
              <button
                className={discountSheet.kind === 'percent' ? 'active' : ''}
                onClick={() => setDiscountSheet({ ...discountSheet, kind: 'percent' })}
              >
                เปอร์เซ็นต์ (%)
              </button>
              <button
                className={discountSheet.kind === 'amount' ? 'active' : ''}
                onClick={() => setDiscountSheet({ ...discountSheet, kind: 'amount' })}
              >
                จำนวนเงิน (บาท)
              </button>
            </div>
            <input
              inputMode="decimal"
              placeholder={discountSheet.kind === 'percent' ? 'เช่น 10 สำหรับลด 10%' : 'จำนวนเงิน (บาท)'}
              value={discountSheet.value}
              onChange={(e) => setDiscountSheet({ ...discountSheet, value: e.target.value })}
              autoFocus
            />
            <input
              placeholder="เหตุผลการให้ส่วนลด (จำเป็น)"
              value={discountSheet.reason}
              onChange={(e) => setDiscountSheet({ ...discountSheet, reason: e.target.value })}
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setDiscountSheet(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={confirmDiscount}
                disabled={busy || !discountSheet.value.trim() || !discountSheet.reason.trim()}
              >
                ใช้ส่วนลด
              </button>
            </div>
          </div>
        </div>
      )}

      {/* More actions sheet */}
      {actionsOpen && (
        <div className="sheet-backdrop" onClick={() => setActionsOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>จัดการบิล #{order.order_no}</b>
            </div>
            <div className="stack">
              <button
                className="list-action-btn"
                onClick={() => {
                  setActionsOpen(false);
                  void run(() => printPreBill(order.id));
                }}
                disabled={busy || activeItems.length === 0}
              >
                <span>พิมพ์ใบเรียกเก็บเงิน (Pre-bill)</span>
                <small className="muted">ใบแจ้งค่าอาหารพร้อม QR พร้อมเพย์</small>
              </button>
              {order.table_id && (
                <button
                  className="list-action-btn"
                  onClick={() => {
                    setActionsOpen(false);
                    setMoveOpen(true);
                  }}
                >
                  <span>ย้ายโต๊ะ</span>
                  <small className="muted">เปลี่ยนไปโต๊ะว่างอื่น</small>
                </button>
              )}
              <button
                className="list-action-btn"
                onClick={() => {
                  setActionsOpen(false);
                  setMergeOpen(true);
                }}
                disabled={otherOpenOrders.length === 0 || order.paid_satang > 0}
              >
                <span>รวมบิล</span>
                <small className="muted">ย้ายรายการไปรวมกับบิลอื่น</small>
              </button>
              <button
                className="btn-danger"
                onClick={() => {
                  setActionsOpen(false);
                  setVoidOrderSheet({ reason: '' });
                }}
                disabled={order.paid_satang > 0}
              >
                ยกเลิกบิลนี้
              </button>
            </div>
            <button className="btn-outline" onClick={() => setActionsOpen(false)}>
              ปิด
            </button>
          </div>
        </div>
      )}

      {/* Move table sheet */}
      {moveOpen && (
        <div className="sheet-backdrop" onClick={() => setMoveOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ย้ายไปโต๊ะว่าง</b>
            </div>
            {freeTables.length === 0 ? (
              <p className="muted">ไม่มีโต๊ะว่างในขณะนี้</p>
            ) : (
              <div className="mini-grid">
                {freeTables.map((t) => (
                  <button
                    key={t.id}
                    className="btn-outline"
                    onClick={() =>
                      void run(
                        () => moveTable(order.id, t.id),
                        () => setMoveOpen(false),
                      )
                    }
                    disabled={busy}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
            <button className="btn-outline" onClick={() => setMoveOpen(false)}>
              ปิด
            </button>
          </div>
        </div>
      )}

      {/* Merge order sheet */}
      {mergeOpen && (
        <div className="sheet-backdrop" onClick={() => setMergeOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>เลือกบิลปลายทางที่จะรวมเข้าด้วยกัน</b>
            </div>
            <div className="stack">
              {otherOpenOrders.map((o) => {
                const tLabel = o.table_id ? hub.tables.find((t) => t.id === o.table_id)?.label : null;
                return (
                  <button
                    key={o.id}
                    className="list-action-btn"
                    onClick={() =>
                      void run(
                        () => mergeOrders(order.id, o.id),
                        () => {
                          setMergeOpen(false);
                          onOpenOrder(o.id);
                        },
                      )
                    }
                    disabled={busy}
                  >
                    <span>
                      {tLabel ? `โต๊ะ ${tLabel}` : 'กลับบ้าน'} · #{o.order_no}
                    </span>
                    <strong className="num">฿{formatBaht(o.total_satang)}</strong>
                  </button>
                );
              })}
            </div>
            <button className="btn-outline" onClick={() => setMergeOpen(false)}>
              ปิด
            </button>
          </div>
        </div>
      )}

      {/* Void order confirmation sheet */}
      {voidOrderSheet && (
        <div className="sheet-backdrop" onClick={() => setVoidOrderSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ยกเลิกบิล #{order.order_no}</b>
              <small className="muted">โต๊ะจะถูกปล่อยว่างและบิลจะถูกบันทึกเป็นยกเลิก</small>
            </div>
            <input
              placeholder={sent.some((i) => i.kitchen_status !== 'voided') ? 'ระบุเหตุผล (จำเป็น)' : 'เหตุผล (ไม่บังคับ)'}
              value={voidOrderSheet.reason}
              onChange={(e) => setVoidOrderSheet({ reason: e.target.value })}
              autoFocus
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setVoidOrderSheet(null)}>
                ปิด
              </button>
              <button
                className="btn-danger"
                onClick={confirmVoidOrder}
                disabled={busy || (sent.some((i) => i.kitchen_status !== 'voided') && !voidOrderSheet.reason.trim())}
              >
                ยืนยันยกเลิกบิล
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast message={err} onDone={() => setErr(null)} />
    </>
  );
}
