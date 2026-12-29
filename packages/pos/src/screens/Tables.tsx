import { useEffect, useMemo, useState } from 'react';
import { formatBaht, hasPermission, ROLE_LABELS, type DiningTable, type OrderView } from '@pos/shared';
import {
  addTable,
  cancelReservation,
  errorMessage,
  logout,
  openOrder,
  removeTable,
  reserveTable,
  type HubState,
} from '../hub.ts';
import {
  IconBag,
  IconCalendar,
  IconCheck,
  IconChevronLeft,
  IconCompactGrid,
  IconEdit,
  IconGrid,
  IconLogout,
  IconMenu,
  IconMinus,
  IconPlus,
  IconSearch,
  IconX,
} from '../Icons.tsx';
import { Toast } from '../Toast.tsx';
import { AddTableSheet } from './tables/AddTableSheet.tsx';
import { TableCard, TakeawayCard } from './tables/TableCard.tsx';
import type { StatusFilter, TableViewModel, ViewDensity, ZoneSummary } from './tables/types.ts';
import { ZoneOverviewGrid } from './tables/ZoneOverviewGrid.tsx';

type FloorView = { kind: 'zones' } | { kind: 'zone'; key: string } | { kind: 'takeaway' } | { kind: 'attention' };

interface SeatSheet {
  table: DiningTable;
  mode: 'seat' | 'reserve';
  guests: number;
  resName: string;
  resPhone: string;
  resTime: string;
  resNote: string;
}

interface ReservedSheet {
  vm: TableViewModel;
  guests: number;
}

const DENSITY_STORAGE_KEY = 'pos_tables_density';
const AUTO_COMPACT_ZONE_TABLES = 24;

function readSavedDensity(): ViewDensity | null {
  try {
    const v = localStorage.getItem(DENSITY_STORAGE_KEY);
    return v === 'compact' || v === 'standard' ? v : null;
  } catch {
    return null;
  }
}

function normalizeQuery(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, '');
}

function matchesStatusFilter(vm: TableViewModel, filter: StatusFilter): boolean {
  if (filter === 'free') return vm.free;
  if (filter === 'seated') return vm.seated;
  if (filter === 'attention') return vm.needsAttention;
  return true;
}

function matchesTableQuery(vm: TableViewModel, normQuery: string): boolean {
  if (!normQuery) return true;
  if (normalizeQuery(vm.table.label).includes(normQuery)) return true;
  const normZone = normalizeQuery(vm.table.zone ? `หมวด${vm.table.zone}` : 'อื่นๆ');
  if (normZone.includes(normQuery)) return true;
  return vm.orders.some((o) => normalizeQuery(o.order_no).includes(normQuery));
}

export function Tables({
  hub,
  onOpen,
  onGoShift,
  onMenu,
}: {
  hub: HubState;
  onOpen: (orderId: string) => void;
  onGoShift: () => void;
  onMenu: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [view, setView] = useState<FloorView>({ kind: 'zones' });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [userDensity, setUserDensity] = useState<ViewDensity | null>(() => readSavedDensity());

  const [seat, setSeat] = useState<SeatSheet | null>(null);
  const [reservedSheet, setReservedSheet] = useState<ReservedSheet | null>(null);
  const [addSheetLetter, setAddSheetLetter] = useState<string | null>(null);

  const openOrders = useMemo(() => Object.values(hub.orders).filter((o) => o.status === 'open'), [hub.orders]);

  const takeaways = useMemo(
    () => openOrders.filter((o) => o.table_id === null).sort((a, b) => a.order_no.localeCompare(b.order_no)),
    [openOrders],
  );

  const takeawaySalesSatang = useMemo(() => takeaways.reduce((sum, o) => sum + o.total_satang, 0), [takeaways]);

  const takeawayUnsentCount = useMemo(
    () => takeaways.filter((o) => o.items.some((i) => i.sent_at === null)).length,
    [takeaways],
  );

  const ordersByTable = useMemo(() => {
    const map = new Map<string, OrderView[]>();
    for (const o of openOrders) {
      if (!o.table_id) continue;
      const list = map.get(o.table_id);
      if (list) list.push(o);
      else map.set(o.table_id, [o]);
    }
    return map;
  }, [openOrders]);

  const { allTableVms, zoneSummaries } = useMemo(() => {
    const vms: TableViewModel[] = [];
    const grouped = new Map<string, TableViewModel[]>();
    const others: TableViewModel[] = [];

    for (const t of hub.tables) {
      const z = t.zone?.trim() ?? '';
      const zoneKey = z || 'OTHERS';
      const st = hub.tableState[t.id];
      const orders = ordersByTable.get(t.id) ?? [];
      const primaryOrder = orders[0] ?? (st?.order_id ? hub.orders[st.order_id] : undefined);
      const seated = st?.status === 'seated' || orders.length > 0;
      const reserved = !seated && st?.status === 'reserved';
      const free = !seated && !reserved;
      const unsent = orders.some((o) => o.items.some((i) => i.sent_at === null));
      const totalSatang = orders.reduce((s, o) => s + o.total_satang, 0);
      const guestCount = primaryOrder?.guest_count ?? null;

      const vm: TableViewModel = {
        table: t,
        zoneKey,
        state: st,
        orders,
        primaryOrder,
        seated,
        free,
        reserved,
        unsent,
        needsAttention: unsent,
        totalSatang,
        guestCount,
      };
      vms.push(vm);

      if (!z) {
        others.push(vm);
      } else {
        const list = grouped.get(z);
        if (list) list.push(vm);
        else grouped.set(z, [vm]);
      }
    }

    const buildSummary = (
      key: string,
      shortCode: string,
      label: string,
      list: TableViewModel[],
      isOthers = false,
    ): ZoneSummary => {
      let seatedCount = 0;
      let reservedCount = 0;
      let freeCount = 0;
      let attentionCount = 0;
      let unsentCount = 0;
      let activeSalesSatang = 0;
      for (const vm of list) {
        if (vm.seated) seatedCount++;
        if (vm.reserved) reservedCount++;
        if (vm.free) freeCount++;
        if (vm.needsAttention) attentionCount++;
        if (vm.unsent) unsentCount++;
        activeSalesSatang += vm.totalSatang;
      }
      return {
        key,
        shortCode,
        label,
        isOthers,
        tables: list,
        totalCount: list.length,
        seatedCount,
        reservedCount,
        freeCount,
        attentionCount,
        unsentCount,
        activeSalesSatang,
      };
    };

    const sortedKeys = [...grouped.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const summaries: ZoneSummary[] = sortedKeys.map((k) => buildSummary(k, k, `หมวด ${k}`, grouped.get(k) ?? []));
    if (others.length > 0) {
      summaries.push(buildSummary('OTHERS', 'อื่นๆ', 'อื่นๆ', others, true));
    }

    return { allTableVms: vms, zoneSummaries: summaries };
  }, [hub.tables, hub.tableState, hub.orders, ordersByTable]);

  // Global operational summary
  const seatedTableCount = useMemo(() => allTableVms.filter((vm) => vm.seated).length, [allTableVms]);
  const freeTableCount = useMemo(() => allTableVms.filter((vm) => vm.free).length, [allTableVms]);
  const attentionVms = useMemo(() => allTableVms.filter((vm) => vm.needsAttention), [allTableVms]);
  const activeSalesSatang = useMemo(() => openOrders.reduce((sum, o) => sum + o.total_satang, 0), [openOrders]);

  const currentZone = useMemo(
    () => (view.kind === 'zone' ? (zoneSummaries.find((z) => z.key === view.key) ?? null) : null),
    [view, zoneSummaries],
  );

  // If the selected zone no longer has tables, return to Step 1 (zones overview)
  useEffect(() => {
    if (view.kind === 'zone' && !currentZone) {
      setView({ kind: 'zones' });
      setStatusFilter('all');
      setSearchQuery('');
    }
  }, [view.kind, currentZone]);

  // If viewing attention list and everything is handled, return to Step 1
  useEffect(() => {
    if (view.kind === 'attention' && attentionVms.length === 0) {
      setView({ kind: 'zones' });
      setSearchQuery('');
    }
  }, [view.kind, attentionVms.length]);

  // Reset attention status filter inside a zone when its attention count hits 0
  useEffect(() => {
    if (view.kind === 'zone' && currentZone && statusFilter === 'attention' && currentZone.attentionCount === 0) {
      setStatusFilter('all');
    }
  }, [view.kind, currentZone, statusFilter]);

  const density: ViewDensity =
    userDensity ?? (currentZone && currentZone.totalCount >= AUTO_COMPACT_ZONE_TABLES ? 'compact' : 'standard');

  const toggleDensity = () => {
    const next: ViewDensity = density === 'compact' ? 'standard' : 'compact';
    setUserDensity(next);
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const enterZone = (key: string) => {
    setView({ kind: 'zone', key });
    setStatusFilter('all');
    setSearchQuery('');
  };

  const enterTakeaway = () => {
    setView({ kind: 'takeaway' });
    setStatusFilter('all');
    setSearchQuery('');
  };

  const enterAttention = () => {
    setView({ kind: 'attention' });
    setStatusFilter('all');
    setSearchQuery('');
  };

  const goBackToZones = () => {
    setView({ kind: 'zones' });
    setStatusFilter('all');
    setSearchQuery('');
  };

  const canManage = hub.staff !== null && hasPermission(hub.staff, 'manage_tables');
  const canShift = hub.staff !== null && hasPermission(hub.staff, 'open_drawer');

  const run = async (fn: () => Promise<string>, then?: (id: string) => void) => {
    setBusy(true);
    try {
      const id = await fn();
      then?.(id);
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const tapTable = (vm: TableViewModel) => {
    if (editMode) return;
    if (vm.primaryOrder) return onOpen(vm.primaryOrder.id);
    if (vm.state?.status === 'seated' && vm.state.order_id) return onOpen(vm.state.order_id);
    if (vm.reserved) {
      setReservedSheet({ vm, guests: vm.state?.reserved_guests ?? 2 });
      return;
    }
    if (vm.state && vm.state.status !== 'free') return;
    setSeat({ table: vm.table, mode: 'seat', guests: 2, resName: '', resPhone: '', resTime: '', resNote: '' });
  };

  const confirmSeat = () => {
    if (!seat) return;
    void run(
      () => openOrder(seat.table.id, seat.guests),
      (id) => {
        setSeat(null);
        onOpen(id);
      },
    );
  };

  const confirmReserve = () => {
    if (!seat) return;
    if (!seat.resName.trim()) {
      setNotice('กรุณากรอกชื่อผู้จอง');
      return;
    }
    void run(
      () =>
        reserveTable({
          table_id: seat.table.id,
          name: seat.resName.trim(),
          phone: seat.resPhone.trim() || undefined,
          time: seat.resTime.trim() || undefined,
          guests: seat.guests,
          note: seat.resNote.trim() || undefined,
        }),
      () => {
        setSeat(null);
        setNotice(`จองโต๊ะ ${seat.table.label} เรียบร้อยแล้ว`);
      },
    );
  };

  const seatReservedTable = () => {
    if (!reservedSheet) return;
    void run(
      () => openOrder(reservedSheet.vm.table.id, reservedSheet.guests),
      (id) => {
        setReservedSheet(null);
        onOpen(id);
      },
    );
  };

  const handleCancelReserve = () => {
    if (!reservedSheet) return;
    const label = reservedSheet.vm.table.label;
    void run(
      () => cancelReservation(reservedSheet.vm.table.id),
      () => {
        setReservedSheet(null);
        setNotice(`ยกเลิกการจองโต๊ะ ${label} แล้ว`);
      },
    );
  };

  const handleAddSingle = async (label: string, zone: string) => {
    setBusy(true);
    try {
      await addTable(label, zone);
      setAddSheetLetter(null);
      if (view.kind === 'zone' && view.key !== zone) {
        setView({ kind: 'zone', key: zone });
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAddBatch = async (items: { label: string; zone: string }[]) => {
    setBusy(true);
    let created = 0;
    try {
      for (const item of items) {
        await addTable(item.label, item.zone);
        created++;
      }
      setAddSheetLetter(null);
      const targetZone = items[0]?.zone;
      if (targetZone && view.kind === 'zone' && view.key !== targetZone) {
        setView({ kind: 'zone', key: targetZone });
      }
      setNotice(`เพิ่มโต๊ะสำเร็จ ${created} โต๊ะ`);
    } catch (e) {
      setNotice(created > 0 ? `เพิ่มสำเร็จ ${created} โต๊ะ ก่อนพบข้อผิดพลาด: ${errorMessage(e)}` : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = (tableId: string) => void run(() => removeTable(tableId));

  const normQuery = normalizeQuery(searchQuery);
  const isSearching = normQuery.length > 0;

  // Global search results (when typing in Step 1: zones overview)
  const globalSearchResults = useMemo(() => {
    if (view.kind !== 'zones' || !isSearching) return { tables: [] as TableViewModel[], takeaways: [] as OrderView[] };
    return {
      tables: allTableVms.filter((vm) => matchesTableQuery(vm, normQuery)),
      takeaways: takeaways.filter((o) => normalizeQuery(o.order_no).includes(normQuery)),
    };
  }, [view.kind, isSearching, allTableVms, takeaways, normQuery]);

  // Step 2: tables inside the selected zone
  const zoneFilteredTables = useMemo(() => {
    if (!currentZone) return [];
    return currentZone.tables.filter((vm) => matchesStatusFilter(vm, statusFilter) && matchesTableQuery(vm, normQuery));
  }, [currentZone, statusFilter, normQuery]);

  // Step 2: attention list filtered by search
  const attentionFilteredTables = useMemo(() => {
    if (view.kind !== 'attention') return [];
    return attentionVms.filter((vm) => matchesTableQuery(vm, normQuery));
  }, [view.kind, attentionVms, normQuery]);

  // Step 2: takeaway list filtered by search
  const takeawayFiltered = useMemo(() => {
    if (view.kind !== 'takeaway') return [];
    if (!isSearching) return takeaways;
    return takeaways.filter((o) => normalizeQuery(o.order_no).includes(normQuery));
  }, [view.kind, takeaways, isSearching, normQuery]);

  // Enter-to-jump from search bar
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setSearchQuery('');
      return;
    }
    if (e.key !== 'Enter' || !isSearching || editMode) return;

    if (view.kind === 'zones') {
      const exact = globalSearchResults.tables.find((vm) => normalizeQuery(vm.table.label) === normQuery);
      const target = exact ?? (globalSearchResults.tables.length === 1 ? globalSearchResults.tables[0] : undefined);
      if (target) {
        e.preventDefault();
        setSearchQuery('');
        tapTable(target);
        return;
      }
      if (globalSearchResults.tables.length === 0 && globalSearchResults.takeaways.length === 1) {
        e.preventDefault();
        setSearchQuery('');
        onOpen(globalSearchResults.takeaways[0]!.id);
      }
      return;
    }

    if (view.kind === 'zone' && currentZone) {
      const exact = zoneFilteredTables.find((vm) => {
        const lbl = normalizeQuery(vm.table.label);
        return lbl === normQuery || lbl === normalizeQuery(`${currentZone.shortCode}${normQuery}`);
      });
      const target = exact ?? (zoneFilteredTables.length === 1 ? zoneFilteredTables[0] : undefined);
      if (target) {
        e.preventDefault();
        setSearchQuery('');
        tapTable(target);
      }
      return;
    }

    if (view.kind === 'attention') {
      const exact = attentionFilteredTables.find((vm) => normalizeQuery(vm.table.label) === normQuery);
      const target = exact ?? (attentionFilteredTables.length === 1 ? attentionFilteredTables[0] : undefined);
      if (target) {
        e.preventDefault();
        setSearchQuery('');
        tapTable(target);
      }
      return;
    }

    if (view.kind === 'takeaway' && takeawayFiltered.length === 1) {
      e.preventDefault();
      setSearchQuery('');
      onOpen(takeawayFiltered[0]!.id);
    }
  };

  const defaultAddLetter =
    view.kind === 'zone' && currentZone && !currentZone.isOthers
      ? currentZone.key
      : (zoneSummaries.find((z) => !z.isOthers)?.key ?? 'A');

  const isDrillDown = view.kind !== 'zones';
  const topbarTitle =
    view.kind === 'zone' && currentZone
      ? currentZone.label
      : view.kind === 'takeaway'
        ? 'สั่งกลับบ้าน'
        : view.kind === 'attention'
          ? 'โต๊ะรอดำเนินการ'
          : 'ผังโต๊ะ';

  const searchPlaceholder =
    view.kind === 'zone' && currentZone
      ? `ค้นหาเลขโต๊ะใน${currentZone.label} เช่น 1, 12...`
      : view.kind === 'takeaway'
        ? 'ค้นหาเลขบิลกลับบ้าน...'
        : 'ค้นหาโต๊ะ / เลขบิลข้ามทุกหมวด เช่น A12...';

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        {isDrillDown && (
          <button className="btn-ghost sm back-zones-btn" onClick={goBackToZones} type="button">
            <IconChevronLeft size={18} />
            <span>หมวดโต๊ะ</span>
          </button>
        )}
        <div className="topbar-title">
          <h1>{topbarTitle}</h1>
          <span className={`dot ${hub.conn}`} title={hub.conn} />
        </div>
        <div className="topbar-actions">
          <button
            className="btn-outline sm takeaway-quick-btn"
            onClick={() => void run(() => openOrder(null, null), onOpen)}
            disabled={busy}
            title="เปิดออเดอร์สั่งกลับบ้านใหม่"
          >
            <IconBag size={15} />
            <span className="hide-xs">+ กลับบ้าน</span>
          </button>
          {canShift && (
            <button
              className={`shift-pill ${hub.activeShift ? 'open' : 'closed'}`}
              onClick={onGoShift}
              title="จัดการกะและลิ้นชักเงิน"
            >
              <span className={`mini-dot ${hub.activeShift ? 'on' : 'off'}`} />
              <span className="hide-xs">{hub.activeShift ? 'กะเปิดอยู่' : 'ยังไม่เปิดกะ'}</span>
            </button>
          )}
          {canManage && (
            <button className={editMode ? 'btn-primary sm' : 'btn-outline sm'} onClick={() => setEditMode(!editMode)}>
              {editMode ? (
                <>
                  <IconCheck size={16} />
                  <span>เสร็จสิ้น</span>
                </>
              ) : (
                <>
                  <IconEdit size={15} />
                  <span>แก้ผัง</span>
                </>
              )}
            </button>
          )}
          <span className="staff-tag hide-narrow">
            {hub.staff?.name}
            {hub.staff && ` · ${ROLE_LABELS[hub.staff.role]}`}
          </span>
          <button className="icon-btn hide-desktop" onClick={logout} title="ออกจากระบบ" aria-label="ออกจากระบบ">
            <IconLogout size={18} />
          </button>
        </div>
      </header>

      {/* Sticky Toolbar tailored to current step */}
      <div className="tables-toolbar">
        <div className="tables-toolbar-row">
          <div className="search-box tables-search">
            <IconSearch size={16} />
            <input
              type="search"
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
            {searchQuery && (
              <button className="search-clear" onClick={() => setSearchQuery('')} aria-label="ล้างคำค้นหา" type="button">
                <IconX size={15} />
              </button>
            )}
          </div>

          {view.kind === 'zones' ? (
            <div className="floor-summary-strip" aria-label="สรุปสถานะร้าน">
              <span className="summary-chip">
                <span className="stat-dot free" />
                <span>ว่าง</span>
                <strong className="num">
                  {freeTableCount}/{hub.tables.length}
                </strong>
              </span>
              <span className="summary-chip seated">
                <span className="stat-dot seated" />
                <span>กำลังทาน</span>
                <strong className="num">{seatedTableCount}</strong>
              </span>
              {attentionVms.length > 0 && (
                <button className="stat-pill attention" onClick={enterAttention} type="button">
                  <span className="stat-dot warn" />
                  <span>รอดำเนินการ</span>
                  <strong className="num">{attentionVms.length}</strong>
                </button>
              )}
            </div>
          ) : view.kind === 'zone' && currentZone ? (
            <div className="status-filter-strip" role="group" aria-label="กรองตามสถานะโต๊ะ">
              <button
                className={`stat-pill ${statusFilter === 'all' ? 'active' : ''}`}
                onClick={() => setStatusFilter('all')}
                type="button"
              >
                <span>ทั้งหมด</span>
                <strong className="num">{currentZone.totalCount}</strong>
              </button>
              <button
                className={`stat-pill free ${statusFilter === 'free' ? 'active' : ''}`}
                onClick={() => setStatusFilter('free')}
                type="button"
              >
                <span className="stat-dot free" />
                <span>ว่าง</span>
                <strong className="num">{currentZone.freeCount}</strong>
              </button>
              <button
                className={`stat-pill seated ${statusFilter === 'seated' ? 'active' : ''}`}
                onClick={() => setStatusFilter('seated')}
                type="button"
              >
                <span className="stat-dot seated" />
                <span>กำลังทาน</span>
                <strong className="num">{currentZone.seatedCount}</strong>
              </button>
              {currentZone.attentionCount > 0 && (
                <button
                  className={`stat-pill attention ${statusFilter === 'attention' ? 'active' : ''}`}
                  onClick={() => setStatusFilter('attention')}
                  type="button"
                >
                  <span className="stat-dot warn" />
                  <span>รอดำเนินการ</span>
                  <strong className="num">{currentZone.attentionCount}</strong>
                </button>
              )}
            </div>
          ) : null}

          <div className="tables-toolbar-right">
            <div className="sales-pill hide-narrow" title="ยอดบิลที่กำลังเปิดอยู่ทั้งหมด">
              <span className="muted">{view.kind === 'zone' && currentZone ? 'ยอดหมวดนี้' : 'ยอดเปิด'}</span>
              <strong className="num">
                ฿
                {formatBaht(
                  view.kind === 'zone' && currentZone
                    ? currentZone.activeSalesSatang
                    : view.kind === 'takeaway'
                      ? takeawaySalesSatang
                      : activeSalesSatang,
                )}
              </strong>
            </div>

            {(isDrillDown || isSearching) && (
              <button
                className={`density-btn ${density === 'compact' ? 'active' : ''}`}
                onClick={toggleDensity}
                title={density === 'compact' ? 'สลับเป็นมุมมองมาตรฐาน' : 'สลับเป็นมุมมองกะทัดรัด (แสดงโต๊ะได้มากขึ้น)'}
                aria-label={density === 'compact' ? 'สลับเป็นมุมมองมาตรฐาน' : 'สลับเป็นมุมมองกะทัดรัด'}
                type="button"
              >
                {density === 'compact' ? <IconCompactGrid size={16} /> : <IconGrid size={16} />}
                <span className="hide-narrow">{density === 'compact' ? 'กะทัดรัด' : 'มาตรฐาน'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <main className="page-body tables-body">
        {editMode && (
          <div className="edit-banner">
            <span>
              {view.kind === 'zones'
                ? 'โหมดแก้ไขผังโต๊ะ — แตะเข้าหมวดเพื่อลบโต๊ะว่าง หรือกดเพิ่มโต๊ะใหม่'
                : 'โหมดแก้ไขผังโต๊ะ — เพิ่มโต๊ะใหม่ หรือกด × เพื่อลบโต๊ะว่าง'}
            </span>
            <button className="btn-primary sm" onClick={() => setAddSheetLetter(defaultAddLetter)}>
              <IconPlus size={16} />
              <span>
                {view.kind === 'zone' && currentZone && !currentZone.isOthers ? `เพิ่มโต๊ะ${currentZone.label}` : 'เพิ่มโต๊ะ'}
              </span>
            </button>
          </div>
        )}

        {/* ==================== STEP 1: ZONE OVERVIEW ==================== */}
        {view.kind === 'zones' && (
          <>
            {isSearching ? (
              <>
                <div className="search-status-bar">
                  <span>
                    ผลการค้นหา <strong>&ldquo;{searchQuery.trim()}&rdquo;</strong> จากทุกหมวด — พบ{' '}
                    <strong className="num">{globalSearchResults.tables.length}</strong> โต๊ะ
                    {globalSearchResults.takeaways.length > 0 && (
                      <>
                        {' '}
                        และ <strong className="num">{globalSearchResults.takeaways.length}</strong> บิลกลับบ้าน
                      </>
                    )}
                  </span>
                  <button className="text-btn" onClick={() => setSearchQuery('')} type="button">
                    ล้างการค้นหา
                  </button>
                </div>

                {globalSearchResults.tables.length > 0 && (
                  <section className="zone-section">
                    <div className={`table-grid ${density === 'compact' ? 'compact' : ''}`}>
                      {globalSearchResults.tables.map((vm) => (
                        <TableCard
                          key={vm.table.id}
                          vm={vm}
                          density={density}
                          editMode={editMode}
                          busy={busy}
                          onTap={() => tapTable(vm)}
                          onRemove={() => remove(vm.table.id)}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {globalSearchResults.takeaways.length > 0 && (
                  <section className="zone-section">
                    <div className="zone-head-static">
                      <h2>สั่งกลับบ้าน</h2>
                      <span className="zb-total num">{globalSearchResults.takeaways.length} บิล</span>
                    </div>
                    <div className={`table-grid ${density === 'compact' ? 'compact' : ''}`}>
                      {globalSearchResults.takeaways.map((o) => (
                        <TakeawayCard key={o.id} order={o} density={density} onOpen={() => onOpen(o.id)} />
                      ))}
                    </div>
                  </section>
                )}

                {globalSearchResults.tables.length === 0 && globalSearchResults.takeaways.length === 0 && (
                  <div className="empty-card">
                    <p>ไม่พบโต๊ะหรือเลขบิลที่ตรงกับ &ldquo;{searchQuery.trim()}&rdquo;</p>
                    <button className="btn-outline sm" onClick={() => setSearchQuery('')} type="button">
                      กลับไปหน้าหมวดโต๊ะ
                    </button>
                  </div>
                )}
              </>
            ) : hub.tables.length === 0 ? (
              <>
                <div className="empty-card">
                  <p>
                    {canManage
                      ? 'ยังไม่มีโต๊ะในผังร้าน กด "แก้ผัง" เพื่อเริ่มเพิ่มหมวดและโต๊ะแรก'
                      : 'ยังไม่มีโต๊ะในผังร้าน กรุณาติดต่อผู้จัดการให้เพิ่มโต๊ะ'}
                  </p>
                  {canManage && !editMode && (
                    <button className="btn-primary" onClick={() => setEditMode(true)}>
                      <IconPlus size={18} />
                      <span>เริ่มสร้างผังโต๊ะ</span>
                    </button>
                  )}
                </div>

                {/* Still allow Takeaway even before dining tables are configured */}
                <section className="zone-section">
                  <div className="zone-step-heading">
                    <h2>สั่งกลับบ้าน</h2>
                  </div>
                  <ZoneOverviewGrid
                    zones={[]}
                    takeawayCount={takeaways.length}
                    takeawaySalesSatang={takeawaySalesSatang}
                    takeawayUnsentCount={takeawayUnsentCount}
                    editMode={editMode}
                    onSelectZone={enterZone}
                    onSelectTakeaway={enterTakeaway}
                    onAddNew={() => setAddSheetLetter('A')}
                  />
                </section>
              </>
            ) : (
              <section className="zone-section">
                <div className="zone-step-heading">
                  <h2>เลือกหมวดโต๊ะ</h2>
                  <span className="muted num">
                    {zoneSummaries.length} หมวด · {hub.tables.length} โต๊ะ
                  </span>
                </div>
                <ZoneOverviewGrid
                  zones={zoneSummaries}
                  takeawayCount={takeaways.length}
                  takeawaySalesSatang={takeawaySalesSatang}
                  takeawayUnsentCount={takeawayUnsentCount}
                  editMode={editMode}
                  onSelectZone={enterZone}
                  onSelectTakeaway={enterTakeaway}
                  onAddNew={() => setAddSheetLetter(defaultAddLetter)}
                />
              </section>
            )}
          </>
        )}

        {/* ==================== STEP 2: TABLE NUMBERS INSIDE SELECTED ZONE ==================== */}
        {view.kind === 'zone' && currentZone && (
          <section className="zone-section">
            <div className="zone-step-heading">
              <div className="zone-head-static">
                <h2>เลือกเลขโต๊ะ — {currentZone.label}</h2>
                <div className="zone-badges">
                  <span className="zb-stat">ว่าง {currentZone.freeCount}</span>
                  <span className="zb-stat seated">กำลังทาน {currentZone.seatedCount}</span>
                  <span className="zb-total num">
                    แสดง {zoneFilteredTables.length}/{currentZone.totalCount} โต๊ะ
                  </span>
                </div>
              </div>
            </div>

            {zoneFilteredTables.length > 0 ? (
              <div className={`table-grid ${density === 'compact' ? 'compact' : ''}`}>
                {zoneFilteredTables.map((vm) => (
                  <TableCard
                    key={vm.table.id}
                    vm={vm}
                    density={density}
                    editMode={editMode}
                    busy={busy}
                    onTap={() => tapTable(vm)}
                    onRemove={() => remove(vm.table.id)}
                  />
                ))}
                {editMode && !currentZone.isOthers && !isSearching && statusFilter === 'all' && (
                  <button
                    className={`table-card add ${density === 'compact' ? 'compact' : ''}`}
                    onClick={() => setAddSheetLetter(currentZone.key)}
                  >
                    <IconPlus size={density === 'compact' ? 18 : 22} />
                    <span>{density === 'compact' ? 'เพิ่ม' : `เพิ่มโต๊ะ${currentZone.label}`}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="empty-card">
                <p>
                  {isSearching
                    ? `ไม่พบเลขโต๊ะที่ตรงกับ "${searchQuery.trim()}" ใน${currentZone.label}`
                    : `ไม่มีโต๊ะที่ตรงกับตัวกรองใน${currentZone.label}`}
                </p>
                <div className="zone-empty-actions">
                  <button
                    className="btn-outline sm"
                    onClick={() => {
                      setSearchQuery('');
                      setStatusFilter('all');
                    }}
                    type="button"
                  >
                    แสดงทุกโต๊ะใน{currentZone.label}
                  </button>
                  <button className="btn-ghost sm" onClick={goBackToZones} type="button">
                    กลับหน้าหมวดโต๊ะ
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* ==================== STEP 2: ATTENTION TABLES ==================== */}
        {view.kind === 'attention' && (
          <section className="zone-section">
            <div className="zone-step-heading">
              <div className="zone-head-static">
                <h2>โต๊ะที่รอดำเนินการ</h2>
                <span className="zb-stat warn">{attentionFilteredTables.length} โต๊ะ</span>
              </div>
            </div>

            {attentionFilteredTables.length > 0 ? (
              <div className={`table-grid ${density === 'compact' ? 'compact' : ''}`}>
                {attentionFilteredTables.map((vm) => (
                  <TableCard
                    key={vm.table.id}
                    vm={vm}
                    density={density}
                    editMode={editMode}
                    busy={busy}
                    onTap={() => tapTable(vm)}
                    onRemove={() => remove(vm.table.id)}
                  />
                ))}
              </div>
            ) : (
              <div className="empty-card">
                <p>ไม่พบโต๊ะรอดำเนินการที่ตรงกับ &ldquo;{searchQuery.trim()}&rdquo;</p>
                <button className="btn-outline sm" onClick={() => setSearchQuery('')} type="button">
                  ล้างการค้นหา
                </button>
              </div>
            )}
          </section>
        )}

        {/* ==================== STEP 2: TAKEAWAY VIEW ==================== */}
        {view.kind === 'takeaway' && (
          <section className="zone-section">
            <div className="zone-step-heading">
              <div className="zone-head-static">
                <h2>ออเดอร์สั่งกลับบ้าน</h2>
                <span className="zb-total num">{takeawayFiltered.length} บิลค้าง</span>
              </div>
            </div>
            <div className={`table-grid ${density === 'compact' ? 'compact' : ''}`}>
              {!isSearching && (
                <button
                  className={`table-card takeaway-new ${density === 'compact' ? 'compact' : ''}`}
                  onClick={() => void run(() => openOrder(null, null), onOpen)}
                  disabled={busy}
                >
                  <IconBag size={density === 'compact' ? 18 : 22} />
                  <span>{density === 'compact' ? '+ กลับบ้าน' : '+ ออเดอร์กลับบ้าน'}</span>
                </button>
              )}
              {takeawayFiltered.map((o) => (
                <TakeawayCard key={o.id} order={o} density={density} onOpen={() => onOpen(o.id)} />
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Seat / Reserve Free Table Sheet */}
      {seat && (
        <div className="sheet-backdrop" onClick={() => setSeat(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>{seat.mode === 'seat' ? `เปิดโต๊ะ ${seat.table.label}` : `จองโต๊ะ ${seat.table.label}`}</b>
              <small className="muted">
                {seat.mode === 'seat' ? 'ระบุจำนวนลูกค้าเพื่อเปิดบิลทันที' : 'บันทึกชื่อผู้จองและเวลานัดหมาย'}
              </small>
            </div>

            <div className="seg-control">
              <button
                type="button"
                className={seat.mode === 'seat' ? 'active' : ''}
                onClick={() => setSeat({ ...seat, mode: 'seat' })}
              >
                เปิดโต๊ะทันที
              </button>
              <button
                type="button"
                className={seat.mode === 'reserve' ? 'active' : ''}
                onClick={() => setSeat({ ...seat, mode: 'reserve' })}
              >
                <IconCalendar size={15} />
                <span>จองโต๊ะ</span>
              </button>
            </div>

            <div className="stepper">
              <button
                className="stepper-btn"
                onClick={() => setSeat({ ...seat, guests: Math.max(1, seat.guests - 1) })}
                aria-label="ลดจำนวนลูกค้า"
                type="button"
              >
                <IconMinus size={20} />
              </button>
              <div className="stepper-val">
                <span className="num">{seat.guests}</span>
                <small>ท่าน</small>
              </div>
              <button
                className="stepper-btn"
                onClick={() => setSeat({ ...seat, guests: Math.min(99, seat.guests + 1) })}
                aria-label="เพิ่มจำนวนลูกค้า"
                type="button"
              >
                <IconPlus size={20} />
              </button>
            </div>
            <div className="quick-nums">
              {[1, 2, 3, 4, 6, 8].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`chip ${seat.guests === n ? 'active' : ''}`}
                  onClick={() => setSeat({ ...seat, guests: n })}
                >
                  {n} ท่าน
                </button>
              ))}
            </div>

            {seat.mode === 'reserve' && (
              <>
                <label className="field">
                  <span>ชื่อผู้จอง *</span>
                  <input
                    placeholder="เช่น คุณสมชาย"
                    value={seat.resName}
                    onChange={(e) => setSeat({ ...seat, resName: e.target.value })}
                    autoFocus
                  />
                </label>
                <div className="form-2col">
                  <label className="field">
                    <span>เบอร์โทร (ไม่บังคับ)</span>
                    <input
                      inputMode="tel"
                      placeholder="08x-xxx-xxxx"
                      value={seat.resPhone}
                      onChange={(e) => setSeat({ ...seat, resPhone: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>เวลานัดหมาย</span>
                    <input
                      placeholder="เช่น 19:00"
                      value={seat.resTime}
                      onChange={(e) => setSeat({ ...seat, resTime: e.target.value })}
                    />
                  </label>
                </div>
                <label className="field">
                  <span>หมายเหตุ</span>
                  <input
                    placeholder="เช่น ขอเก้าอี้เด็ก, ริมหน้าต่าง"
                    value={seat.resNote}
                    onChange={(e) => setSeat({ ...seat, resNote: e.target.value })}
                  />
                </label>
              </>
            )}

            <div className="row">
              <button className="btn-outline" onClick={() => setSeat(null)} type="button">
                ยกเลิก
              </button>
              {seat.mode === 'seat' ? (
                <button className="btn-primary" onClick={confirmSeat} disabled={busy} type="button">
                  เปิดโต๊ะ
                </button>
              ) : (
                <button
                  className="btn-checkout"
                  onClick={confirmReserve}
                  disabled={busy || !seat.resName.trim()}
                  type="button"
                >
                  ยืนยันการจอง
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reserved Table Action Sheet */}
      {reservedSheet && (
        <div className="sheet-backdrop" onClick={() => setReservedSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>โต๊ะ {reservedSheet.vm.table.label} — จองแล้ว</b>
              <small className="muted">ลูกค้ามาถึงแล้วสามารถกดเปิดโต๊ะได้ทันที</small>
            </div>
            <div className="kv-list">
              <div>
                <span>ผู้จอง</span>
                <strong>{reservedSheet.vm.state?.reserved_name ?? '—'}</strong>
              </div>
              {reservedSheet.vm.state?.reserved_phone && (
                <div>
                  <span>เบอร์โทร</span>
                  <strong className="num">{reservedSheet.vm.state.reserved_phone}</strong>
                </div>
              )}
              {reservedSheet.vm.state?.reserved_time && (
                <div>
                  <span>เวลานัด</span>
                  <strong className="num">{reservedSheet.vm.state.reserved_time}</strong>
                </div>
              )}
              {reservedSheet.vm.state?.reserved_note && (
                <div>
                  <span>หมายเหตุ</span>
                  <strong>{reservedSheet.vm.state.reserved_note}</strong>
                </div>
              )}
            </div>
            <div className="stepper">
              <button
                className="stepper-btn"
                onClick={() => setReservedSheet({ ...reservedSheet, guests: Math.max(1, reservedSheet.guests - 1) })}
                aria-label="ลดจำนวนลูกค้า"
                type="button"
              >
                <IconMinus size={20} />
              </button>
              <div className="stepper-val">
                <span className="num">{reservedSheet.guests}</span>
                <small>ท่าน</small>
              </div>
              <button
                className="stepper-btn"
                onClick={() => setReservedSheet({ ...reservedSheet, guests: Math.min(99, reservedSheet.guests + 1) })}
                aria-label="เพิ่มจำนวนลูกค้า"
                type="button"
              >
                <IconPlus size={20} />
              </button>
            </div>
            <div className="row wrap-row">
              <button className="btn-outline" onClick={handleCancelReserve} disabled={busy} type="button">
                ยกเลิกการจอง
              </button>
              <button className="btn-primary" onClick={seatReservedTable} disabled={busy} type="button">
                ลูกค้ามาถึง — เปิดโต๊ะ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Table Sheet (Single & Batch) */}
      {addSheetLetter !== null && (
        <AddTableSheet
          initialLetter={addSheetLetter}
          existingTables={hub.tables}
          busy={busy}
          onAddSingle={handleAddSingle}
          onAddBatch={handleAddBatch}
          onError={(msg) => setNotice(msg)}
          onClose={() => setAddSheetLetter(null)}
        />
      )}

      <Toast message={notice} onDone={() => setNotice(null)} />
    </>
  );
}
