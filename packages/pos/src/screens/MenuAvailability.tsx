import { useState } from 'react';
import { formatBaht, hasPermission, ROLE_LABELS, stationLabel, type MenuCategory, type MenuItem } from '@pos/shared';
import {
  addCategory,
  addMenuItem,
  errorMessage,
  logout,
  removeCategory,
  removeMenuItem,
  renameCategory,
  reorderCategories,
  reorderMenuItems,
  setItemAvailability,
  updateMenuItem,
  type HubState,
} from '../hub.ts';
import {
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconEdit,
  IconFolderPlus,
  IconGrip,
  IconImage,
  IconLogout,
  IconMenu,
  IconPlus,
  IconSearch,
  IconTrash,
  IconX,
} from '../Icons.tsx';
import { Toast } from '../Toast.tsx';
import { compressImageFile } from '../image.ts';

interface OptionDraft {
  name: string;
  price: string;
}

interface OptionGroupDraft {
  group: string;
  options: OptionDraft[];
}

interface MenuForm {
  id: string | null; // null = creating new item
  name_th: string;
  name_en: string;
  price: string;
  category: string;
  station: string;
  image_url: string;
  sort_order: number | null;
  optionGroups: OptionGroupDraft[];
}

function modifiersToGroupDrafts(mods: { name: string; price_delta_satang: number }[]): OptionGroupDraft[] {
  const map = new Map<string, OptionGroupDraft>();
  for (const mod of mods) {
    const colonIdx = mod.name.indexOf(':');
    const hasGroup = colonIdx > 0 && colonIdx < mod.name.length - 1;
    const group = hasGroup ? mod.name.slice(0, colonIdx).trim() : '';
    const name = hasGroup ? mod.name.slice(colonIdx + 1).trim() : mod.name;
    const price =
      mod.price_delta_satang === 0
        ? '0'
        : (mod.price_delta_satang / 100).toFixed(mod.price_delta_satang % 100 === 0 ? 0 : 2);
    let entry = map.get(group);
    if (!entry) {
      entry = { group, options: [] };
      map.set(group, entry);
    }
    entry.options.push({ name, price });
  }
  return [...map.values()];
}

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

function resizeImageToDataUrl(file: File, maxSize = 240): Promise<string> {
  if (file.type && !file.type.startsWith('image/')) {
    return Promise.reject(new Error('รองรับเฉพาะไฟล์รูปภาพเท่านั้น'));
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return Promise.reject(new Error('ไฟล์รูปภาพต้องมีขนาดไม่เกิน 15 MB'));
  }
  return compressImageFile(file, {
    maxDim: maxSize,
    mime: 'image/jpeg',
    quality: 0.78,
    fillBackground: '#ffffff',
    errorLabel: 'รูปภาพ',
  });
}

const STATIONS = ['kitchen', 'bar', 'dessert'];

function parseBahtToSatang(text: string): number | null {
  const cleaned = text.trim().replace(/,/g, '');
  if (!cleaned) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [b, s = ''] = cleaned.split('.');
  return Number(b) * 100 + Number(s.padEnd(2, '0'));
}

function reorderList<T>(list: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function MenuAvailability({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cat, setCat] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<MenuForm | null>(null);
  const [deleting, setDeleting] = useState<MenuItem | null>(null);
  const [catSheetOpen, setCatSheetOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [editingCat, setEditingCat] = useState<{ id: string; name: string } | null>(null);
  const [dragItemId, setDragItemId] = useState<string | null>(null);
  const [dragOverItemId, setDragOverItemId] = useState<string | null>(null);
  const [dragOverCatName, setDragOverCatName] = useState<string | null>(null);
  const [dragCatId, setDragCatId] = useState<string | null>(null);
  const [dragOverCatId, setDragOverCatId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const canManage = hub.staff !== null && hasPermission(hub.staff, 'manage_menu');

  const categoryRecords: MenuCategory[] = hub.categories;
  const knownNames = new Set(categoryRecords.map((c) => c.name));
  const extraCategoryNames = [...new Set(hub.menu.map((m) => m.category))].filter((n) => !knownNames.has(n));
  const allCategories = [...categoryRecords.map((c) => c.name), ...extraCategoryNames];
  const catByName = new Map(categoryRecords.map((c) => [c.name, c]));

  const activeCat = cat === 'ALL' || allCategories.includes(cat) ? cat : 'ALL';
  const q = query.trim().toLowerCase();
  const canReorderItems = canManage && !q && !busy;
  const canReorderCats = canManage && !q && activeCat === 'ALL' && !busy;

  const filtered = hub.menu.filter((m) => {
    const matchCat = activeCat === 'ALL' || m.category === activeCat;
    const matchQuery = !q || m.name_th.toLowerCase().includes(q) || m.name_en.toLowerCase().includes(q);
    return matchCat && matchQuery;
  });

  // When not searching, show empty categories too so newly created categories are immediately visible and usable.
  const visibleCategories = q
    ? allCategories.filter((c) => filtered.some((m) => m.category === c))
    : activeCat === 'ALL'
      ? allCategories
      : [activeCat];

  const soldOutCount = hub.menu.filter((m) => hub.availability[m.id] === false).length;

  const toggle = async (menuItemId: string, next: boolean) => {
    setBusyId(menuItemId);
    try {
      await setItemAvailability(menuItemId, next);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const openAdd = (presetCategory?: string) =>
    setForm({
      id: null,
      name_th: '',
      name_en: '',
      price: '',
      category: presetCategory ?? (activeCat !== 'ALL' ? activeCat : (allCategories[0] ?? 'อาหารจานเดียว')),
      station: presetCategory === 'เครื่องดื่ม' ? 'bar' : 'kitchen',
      image_url: '',
      sort_order: null,
      optionGroups: [],
    });

  const openEdit = (m: MenuItem) => {
    const existingGroups = modifiersToGroupDrafts(hub.modifiers.filter((mod) => mod.menu_item_id === m.id));
    setForm({
      id: m.id,
      name_th: m.name_th,
      name_en: m.name_en === m.name_th ? '' : m.name_en,
      price: (m.price_satang / 100).toFixed(m.price_satang % 100 === 0 ? 0 : 2),
      category: m.category,
      station: m.station,
      image_url: m.image_url ?? '',
      sort_order: m.sort_order ?? 0,
      optionGroups: existingGroups,
    });
  };

  const addOptionGroup = () => {
    setForm((prev) =>
      prev
        ? {
            ...prev,
            optionGroups: [...prev.optionGroups, { group: '', options: [{ name: '', price: '0' }] }],
          }
        : prev,
    );
  };

  const updateOptionGroupName = (gIdx: number, group: string) => {
    setForm((prev) =>
      prev
        ? {
            ...prev,
            optionGroups: prev.optionGroups.map((g, i) => (i === gIdx ? { ...g, group } : g)),
          }
        : prev,
    );
  };

  const removeOptionGroup = (gIdx: number) => {
    setForm((prev) => (prev ? { ...prev, optionGroups: prev.optionGroups.filter((_, i) => i !== gIdx) } : prev));
  };

  const addOptionRow = (gIdx: number) => {
    setForm((prev) =>
      prev
        ? {
            ...prev,
            optionGroups: prev.optionGroups.map((g, i) =>
              i === gIdx ? { ...g, options: [...g.options, { name: '', price: '0' }] } : g,
            ),
          }
        : prev,
    );
  };

  const updateOptionRow = (gIdx: number, oIdx: number, patch: Partial<OptionDraft>) => {
    setForm((prev) =>
      prev
        ? {
            ...prev,
            optionGroups: prev.optionGroups.map((g, i) =>
              i === gIdx ? { ...g, options: g.options.map((o, j) => (j === oIdx ? { ...o, ...patch } : o)) } : g,
            ),
          }
        : prev,
    );
  };

  const removeOptionRow = (gIdx: number, oIdx: number) => {
    setForm((prev) => {
      if (!prev) return prev;
      const nextGroups = prev.optionGroups
        .map((g, i) => (i === gIdx ? { ...g, options: g.options.filter((_, j) => j !== oIdx) } : g))
        .filter((g) => g.options.length > 0);
      return { ...prev, optionGroups: nextGroups };
    });
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file || !form) {
      input.value = '';
      return;
    }
    const targetId = form.id;
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setForm((prev) => (prev && prev.id === targetId ? { ...prev, image_url: dataUrl } : prev));
    } catch (errVal) {
      setErr(errorMessage(errVal));
    } finally {
      input.value = '';
    }
  };

  const saveForm = async () => {
    if (!form) return;
    if (!form.price.trim()) {
      setErr('กรุณากรอกราคาเมนู');
      return;
    }
    const price_satang = parseBahtToSatang(form.price);
    if (price_satang === null) {
      setErr('กรุณากรอกราคาให้ถูกต้อง (เช่น 60 หรือ 65.50)');
      return;
    }
    const parsedOptions: { name: string; price_delta_satang: number }[] = [];
    const nonEmptyGroups = form.optionGroups.filter((g) =>
      g.options.some((o) => o.name.trim().length > 0 || (o.price.trim() !== '' && o.price.trim() !== '0')),
    );
    const needGroupNames = nonEmptyGroups.length > 1;
    for (const grp of nonEmptyGroups) {
      const groupName = grp.group.replace(/:/g, '').trim();
      if (needGroupNames && !groupName) {
        setErr('กรุณากรอกชื่อกลุ่มตัวเลือกทุกกลุ่มเมื่อมีมากกว่า 1 กลุ่ม (เช่น ไซส์, เนื้อสัตว์)');
        return;
      }
      for (const opt of grp.options) {
        const optName = opt.name.replace(/:/g, '').trim();
        const rawPrice = opt.price.trim();
        if (!optName && (!rawPrice || rawPrice === '0')) continue;
        if (!optName) {
          setErr('กรุณากรอกชื่อตัวเลือกให้ครบ หรือลบแถวที่ว่างออก');
          return;
        }
        const delta = parseBahtToSatang(rawPrice);
        if (delta === null) {
          setErr(`ราคาเพิ่มของ "${optName}" ไม่ถูกต้อง (ใส่ 0 ถ้าไม่บวกเพิ่ม)`);
          return;
        }
        const fullName = groupName ? `${groupName}: ${optName}` : optName;
        parsedOptions.push({ name: fullName, price_delta_satang: delta });
      }
    }
    setBusy(true);
    try {
      const payload = {
        name_th: form.name_th,
        name_en: form.name_en,
        price_satang,
        category: form.category,
        station: form.station,
        image_url: form.image_url.trim() || null,
        options: parsedOptions,
      };
      if (form.id) {
        await updateMenuItem({ menu_item_id: form.id, ...payload, sort_order: form.sort_order ?? 0 });
      } else {
        await addMenuItem(payload);
      }
      setForm(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await removeMenuItem(deleting.id);
      setDeleting(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // === Menu Item Reordering ===
  const moveItem = async (categoryName: string, catItems: MenuItem[], index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= catItems.length) return;
    const nextIds = reorderList(
      catItems.map((i) => i.id),
      index,
      target,
    );
    setBusy(true);
    try {
      await reorderMenuItems(categoryName, nextIds);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const dropItemOnItem = async (targetCategory: string, targetItemId: string) => {
    const sourceId = dragItemId;
    setDragItemId(null);
    setDragOverItemId(null);
    setDragOverCatName(null);
    if (!sourceId || sourceId === targetItemId) return;

    const targetIds = hub.menu.filter((m) => m.category === targetCategory).map((m) => m.id);
    const filteredIds = targetIds.filter((id) => id !== sourceId);
    const dropIndex = filteredIds.indexOf(targetItemId);
    if (dropIndex === -1) return;
    // If moving downward within the same category, place after target; otherwise before target.
    const sourceOrigIndex = targetIds.indexOf(sourceId);
    const insertAt =
      sourceOrigIndex !== -1 && sourceOrigIndex < targetIds.indexOf(targetItemId) ? dropIndex + 1 : dropIndex;
    filteredIds.splice(insertAt, 0, sourceId);

    setBusy(true);
    try {
      await reorderMenuItems(targetCategory, filteredIds);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const dropItemOnCategory = async (targetCategory: string) => {
    const sourceId = dragItemId;
    setDragItemId(null);
    setDragOverItemId(null);
    setDragOverCatName(null);
    if (!sourceId) return;

    const sourceItem = hub.menu.find((m) => m.id === sourceId);
    if (!sourceItem || sourceItem.category === targetCategory) return;

    const targetIds = hub.menu.filter((m) => m.category === targetCategory).map((m) => m.id);
    setBusy(true);
    try {
      await reorderMenuItems(targetCategory, [...targetIds, sourceId]);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // === Category Management ===
  const handleAddCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await addCategory(trimmed);
      setNewCatName('');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRenameCategory = async () => {
    if (!editingCat) return;
    const trimmed = editingCat.name.trim();
    if (!trimmed) {
      setErr('กรุณากรอกชื่อหมวดหมู่');
      return;
    }
    const oldCat = categoryRecords.find((c) => c.id === editingCat.id);
    setBusy(true);
    try {
      await renameCategory(editingCat.id, trimmed);
      if (oldCat && cat === oldCat.name) setCat(trimmed);
      setEditingCat(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveCategory = async (category: MenuCategory) => {
    setBusy(true);
    try {
      await removeCategory(category.id);
      if (cat === category.name) setCat('ALL');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const moveCategory = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= categoryRecords.length) return;
    const nextIds = reorderList(
      categoryRecords.map((c) => c.id),
      index,
      target,
    );
    setBusy(true);
    try {
      await reorderCategories(nextIds);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const dropCategoryOnCategory = async (targetCatId: string) => {
    const sourceId = dragCatId;
    setDragCatId(null);
    setDragOverCatId(null);
    if (!sourceId || sourceId === targetCatId) return;

    const ids = categoryRecords.map((c) => c.id);
    const fromIndex = ids.indexOf(sourceId);
    const toIndex = ids.indexOf(targetCatId);
    if (fromIndex === -1 || toIndex === -1) return;
    const nextIds = reorderList(ids, fromIndex, toIndex);

    setBusy(true);
    try {
      await reorderCategories(nextIds);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        <div className="topbar-title">
          <h1>จัดการเมนูอาหาร</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          {canManage && (
            <>
              <button className="btn-outline sm" onClick={() => setCatSheetOpen(true)}>
                <IconFolderPlus size={16} />
                <span>จัดการหมวดหมู่</span>
              </button>
              <button className="btn-primary sm" onClick={() => openAdd()}>
                <IconPlus size={16} />
                <span>เพิ่มเมนู</span>
              </button>
            </>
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

      <main className="page-body avail-page">
        <section className="kpi-strip two-col">
          <div className="kpi-card accent">
            <span className="kpi-label">พร้อมขาย</span>
            <strong className="kpi-val num">{hub.menu.length - soldOutCount} รายการ</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">หมดชั่วคราว (86)</span>
            <strong className="kpi-val num">{soldOutCount} รายการ</strong>
          </div>
        </section>

        <div className="search-box">
          <IconSearch size={17} />
          <input
            type="search"
            placeholder="ค้นหาเมนูเพื่อแก้ไข ลบ หรือเปิด/ปิดการขาย…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button className="search-clear" onClick={() => setQuery('')} aria-label="ล้างคำค้นหา">
              <IconX size={15} />
            </button>
          )}
        </div>

        {(allCategories.length > 0 || canManage) && (
          <nav className="cat-tabs" aria-label="หมวดหมู่เมนู">
            <button className={`cat-tab ${activeCat === 'ALL' ? 'active' : ''}`} onClick={() => setCat('ALL')}>
              ทั้งหมด
            </button>
            {allCategories.map((c) => (
              <button key={c} className={`cat-tab ${activeCat === c ? 'active' : ''}`} onClick={() => setCat(c)}>
                {c}
              </button>
            ))}
            {canManage && (
              <button className="cat-tab cat-tab-add" onClick={() => setCatSheetOpen(true)}>
                <IconFolderPlus size={14} />
                <span>เพิ่ม / ย้ายหมวดหมู่</span>
              </button>
            )}
          </nav>
        )}

        {canReorderItems && hub.menu.length > 0 && (
          <p className="muted reorder-hint">ลากปุ่ม ⋮⋮ เพื่อจัดลำดับหรือย้ายเมนูข้ามหมวด หรือกดลูกศรขึ้น/ลงเพื่อเลื่อนตำแหน่ง</p>
        )}

        {hub.menu.length === 0 && allCategories.length === 0 && (
          <div className="empty-card">
            <p>ยังไม่มีรายการเมนูอาหาร</p>
            {canManage && (
              <button className="btn-primary" onClick={() => openAdd()}>
                <IconPlus size={18} />
                <span>เพิ่มเมนูแรก</span>
              </button>
            )}
          </div>
        )}

        {hub.menu.length > 0 && filtered.length === 0 && q && (
          <div className="empty-card">
            <p>ไม่พบเมนูที่ค้นหา</p>
          </div>
        )}

        {visibleCategories.map((categoryName) => {
          const catItems = filtered.filter((m) => m.category === categoryName);
          const catRecord = catByName.get(categoryName);
          const catIndex = catRecord ? categoryRecords.findIndex((c) => c.id === catRecord.id) : -1;
          const isDropCat = dragOverCatName === categoryName && dragItemId !== null;

          return (
            <section
              key={categoryName}
              className={`zone-section ${isDropCat ? 'cat-drop-over' : ''}`}
              onDragOver={(e) => {
                if (!dragItemId) return;
                e.preventDefault();
                if (dragOverCatName !== categoryName) setDragOverCatName(categoryName);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverCatName === categoryName) {
                  setDragOverCatName(null);
                }
              }}
              onDrop={(e) => {
                if (!dragItemId) return;
                e.preventDefault();
                void dropItemOnCategory(categoryName);
              }}
            >
              <div className="zone-head">
                <div className="zone-head-left">
                  <h2>{categoryName}</h2>
                  <span className="zone-count num">{catItems.length} รายการ</span>
                </div>
                {canManage && (
                  <div className="zone-head-actions">
                    {canReorderCats && catRecord && catIndex !== -1 && (
                      <div className="move-controls">
                        <button
                          className="icon-btn xs"
                          disabled={busy || catIndex === 0}
                          onClick={() => void moveCategory(catIndex, -1)}
                          title="เลื่อนหมวดหมู่ขึ้น"
                          aria-label={`เลื่อนหมวด ${categoryName} ขึ้น`}
                        >
                          <IconChevronUp size={15} />
                        </button>
                        <button
                          className="icon-btn xs"
                          disabled={busy || catIndex === categoryRecords.length - 1}
                          onClick={() => void moveCategory(catIndex, 1)}
                          title="เลื่อนหมวดหมู่ลง"
                          aria-label={`เลื่อนหมวด ${categoryName} ลง`}
                        >
                          <IconChevronDown size={15} />
                        </button>
                      </div>
                    )}
                    <button
                      className="btn-ghost xs"
                      onClick={() => openAdd(categoryName)}
                      title={`เพิ่มเมนูในหมวด ${categoryName}`}
                    >
                      <IconPlus size={14} />
                      <span className="hide-narrow">เพิ่มเมนู</span>
                    </button>
                  </div>
                )}
              </div>

              {catItems.length === 0 ? (
                <div className="avail-empty-cat">
                  <span className="muted">ยังไม่มีรายการอาหารในหมวดนี้ (ลากเมนูมาวางที่นี่ หรือกดเพิ่มเมนู)</span>
                  {canManage && (
                    <button className="btn-outline sm" onClick={() => openAdd(categoryName)}>
                      <IconPlus size={14} />
                      <span>เพิ่มเมนูในหมวดนี้</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="avail-list">
                  {catItems.map((m, idx) => {
                    const available = hub.availability[m.id] !== false;
                    const itemOpts = hub.modifiers.filter((mod) => mod.menu_item_id === m.id);
                    const isDragging = dragItemId === m.id;
                    const isDragOver = dragOverItemId === m.id && dragItemId !== m.id;
                    return (
                      <div
                        key={m.id}
                        className={`avail-row ${available ? '' : 'soldout'} ${isDragging ? 'dragging' : ''} ${isDragOver ? 'drag-over' : ''}`}
                        draggable={canReorderItems}
                        onDragStart={(e) => {
                          if (!canReorderItems) return;
                          setDragItemId(m.id);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', m.id);
                        }}
                        onDragOver={(e) => {
                          if (!dragItemId || dragItemId === m.id) return;
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragOverItemId !== m.id) setDragOverItemId(m.id);
                          if (dragOverCatName !== categoryName) setDragOverCatName(categoryName);
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverItemId === m.id) {
                            setDragOverItemId(null);
                          }
                        }}
                        onDrop={(e) => {
                          if (!dragItemId) return;
                          e.preventDefault();
                          e.stopPropagation();
                          void dropItemOnItem(categoryName, m.id);
                        }}
                        onDragEnd={() => {
                          setDragItemId(null);
                          setDragOverItemId(null);
                          setDragOverCatName(null);
                        }}
                      >
                        <div className="avail-main">
                          {canReorderItems && (
                            <span className="drag-handle" title="ลากเพื่อเปลี่ยนตำแหน่ง" aria-hidden="true">
                              <IconGrip size={16} />
                            </span>
                          )}
                          {m.image_url && (
                            <img
                              className="avail-thumb"
                              src={m.image_url}
                              alt=""
                              loading="lazy"
                              referrerPolicy="no-referrer"
                            />
                          )}
                          <div className="avail-info">
                            <b>{m.name_th}</b>
                            <small className="muted num">
                              {stationLabel(m.station)} · ฿{formatBaht(m.price_satang)}
                              {m.name_en && m.name_en !== m.name_th ? ` · ${m.name_en}` : ''}
                            </small>
                            {itemOpts.length > 0 && (
                              <small className="avail-options-line num">
                                ตัวเลือก:{' '}
                                {itemOpts
                                  .map((o) =>
                                    o.price_delta_satang > 0
                                      ? `${o.name} (+฿${formatBaht(o.price_delta_satang)})`
                                      : o.name,
                                  )
                                  .join(' · ')}
                              </small>
                            )}
                          </div>
                        </div>
                        <div className="avail-actions">
                          {canReorderItems && (
                            <div className="move-controls">
                              <button
                                className="icon-btn xs"
                                disabled={busy || idx === 0}
                                onClick={() => void moveItem(categoryName, catItems, idx, -1)}
                                title="เลื่อนขึ้น"
                                aria-label={`เลื่อน ${m.name_th} ขึ้น`}
                              >
                                <IconChevronUp size={15} />
                              </button>
                              <button
                                className="icon-btn xs"
                                disabled={busy || idx === catItems.length - 1}
                                onClick={() => void moveItem(categoryName, catItems, idx, 1)}
                                title="เลื่อนลง"
                                aria-label={`เลื่อน ${m.name_th} ลง`}
                              >
                                <IconChevronDown size={15} />
                              </button>
                            </div>
                          )}
                          <button
                            role="switch"
                            aria-checked={available}
                            className={`switch-btn ${available ? 'on' : 'off'}`}
                            disabled={busyId === m.id}
                            onClick={() => void toggle(m.id, !available)}
                          >
                            <span className="switch-track">
                              <span className="switch-thumb" />
                            </span>
                            <span className="switch-label">{available ? 'ขายปกติ' : 'หมด (86)'}</span>
                          </button>
                          {canManage && (
                            <>
                              <button
                                className="icon-btn"
                                onClick={() => openEdit(m)}
                                title="แก้ไขเมนู"
                                aria-label={`แก้ไข ${m.name_th}`}
                              >
                                <IconEdit size={17} />
                              </button>
                              <button
                                className="icon-btn danger-icon"
                                onClick={() => setDeleting(m)}
                                title="ลบเมนู"
                                aria-label={`ลบ ${m.name_th}`}
                              >
                                <IconTrash size={17} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </main>

      {/* Manage Categories Sheet */}
      {catSheetOpen && (
        <div
          className="sheet-backdrop"
          onClick={() => {
            setCatSheetOpen(false);
            setEditingCat(null);
          }}
        >
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>จัดการหมวดหมู่เมนู</b>
              <small className="muted">เพิ่ม แก้ไขชื่อ ลบหมวดที่ว่าง และลากหรือกดลูกศรเพื่อจัดลำดับแสดงผล</small>
            </div>

            <div className="cat-add-row">
              <input
                placeholder="พิมพ์ชื่อหมวดหมู่ใหม่ เช่น ของหวาน, เซตสุดคุ้ม"
                value={newCatName}
                maxLength={40}
                onChange={(e) => setNewCatName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newCatName.trim() && !busy) {
                    e.preventDefault();
                    void handleAddCategory();
                  }
                }}
              />
              <button
                className="btn-primary sm"
                disabled={busy || !newCatName.trim()}
                onClick={() => void handleAddCategory()}
              >
                <IconPlus size={15} />
                <span>เพิ่มหมวด</span>
              </button>
            </div>

            <div className="cat-manage-list">
              {categoryRecords.length === 0 && <p className="muted">ยังไม่มีหมวดหมู่</p>}
              {categoryRecords.map((c, idx) => {
                const count = hub.menu.filter((m) => m.category === c.name).length;
                const isEditing = editingCat?.id === c.id;
                const isDragging = dragCatId === c.id;
                const isDragOver = dragOverCatId === c.id && dragCatId !== c.id;
                return (
                  <div
                    key={c.id}
                    className={`cat-manage-row ${isDragging ? 'dragging' : ''} ${isDragOver ? 'drag-over' : ''}`}
                    draggable={!busy && !isEditing}
                    onDragStart={(e) => {
                      if (busy || isEditing) return;
                      setDragCatId(c.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', c.id);
                    }}
                    onDragOver={(e) => {
                      if (!dragCatId || dragCatId === c.id) return;
                      e.preventDefault();
                      if (dragOverCatId !== c.id) setDragOverCatId(c.id);
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverCatId === c.id) {
                        setDragOverCatId(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (!dragCatId) return;
                      e.preventDefault();
                      void dropCategoryOnCategory(c.id);
                    }}
                    onDragEnd={() => {
                      setDragCatId(null);
                      setDragOverCatId(null);
                    }}
                  >
                    <span className="drag-handle" title="ลากเพื่อเปลี่ยนลำดับหมวด" aria-hidden="true">
                      <IconGrip size={16} />
                    </span>
                    {isEditing ? (
                      <div className="cat-rename-wrap">
                        <input
                          value={editingCat.name}
                          maxLength={40}
                          autoFocus
                          onChange={(e) => setEditingCat({ ...editingCat, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !busy) {
                              e.preventDefault();
                              void handleRenameCategory();
                            } else if (e.key === 'Escape') {
                              setEditingCat(null);
                            }
                          }}
                        />
                        <button
                          className="icon-btn ok-icon"
                          disabled={busy || !editingCat.name.trim()}
                          onClick={() => void handleRenameCategory()}
                          title="บันทึกชื่อใหม่"
                          aria-label="บันทึกชื่อใหม่"
                        >
                          <IconCheck size={16} />
                        </button>
                        <button
                          className="icon-btn"
                          onClick={() => setEditingCat(null)}
                          title="ยกเลิก"
                          aria-label="ยกเลิก"
                        >
                          <IconX size={16} />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="cat-manage-info">
                          <b>{c.name}</b>
                          <small className="muted num">{count} รายการ</small>
                        </div>
                        <div className="cat-manage-actions">
                          <div className="move-controls">
                            <button
                              className="icon-btn xs"
                              disabled={busy || idx === 0}
                              onClick={() => void moveCategory(idx, -1)}
                              title="เลื่อนขึ้น"
                              aria-label={`เลื่อนหมวด ${c.name} ขึ้น`}
                            >
                              <IconChevronUp size={15} />
                            </button>
                            <button
                              className="icon-btn xs"
                              disabled={busy || idx === categoryRecords.length - 1}
                              onClick={() => void moveCategory(idx, 1)}
                              title="เลื่อนลง"
                              aria-label={`เลื่อนหมวด ${c.name} ลง`}
                            >
                              <IconChevronDown size={15} />
                            </button>
                          </div>
                          <button
                            className="icon-btn"
                            disabled={busy}
                            onClick={() => setEditingCat({ id: c.id, name: c.name })}
                            title="เปลี่ยนชื่อหมวด"
                            aria-label={`เปลี่ยนชื่อหมวด ${c.name}`}
                          >
                            <IconEdit size={16} />
                          </button>
                          <button
                            className="icon-btn danger-icon"
                            disabled={busy || count > 0}
                            onClick={() => void handleRemoveCategory(c)}
                            title={count > 0 ? 'ลบได้เฉพาะหมวดที่ไม่มีเมนู' : 'ลบหมวดหมู่'}
                            aria-label={`ลบหมวด ${c.name}`}
                          >
                            <IconTrash size={16} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              className="btn-outline"
              onClick={() => {
                setCatSheetOpen(false);
                setEditingCat(null);
              }}
            >
              ปิด
            </button>
          </div>
        </div>
      )}

      {/* Add / Edit Menu Item Sheet */}
      {form && (
        <div className="sheet-backdrop" onClick={() => setForm(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>{form.id ? 'แก้ไขเมนูอาหาร' : 'เพิ่มเมนูอาหารใหม่'}</b>
              <small className="muted">ราคาเป็นแบบรวม VAT 7% แล้ว (ไม่มีผลย้อนหลังกับบิลเก่า)</small>
            </div>

            <label className="field">
              <span>ชื่อเมนู (ภาษาไทย) *</span>
              <input
                placeholder="เช่น กะเพราหมูกรอบไข่ดาว"
                value={form.name_th}
                onChange={(e) => setForm({ ...form, name_th: e.target.value })}
                autoFocus
              />
            </label>

            <label className="field">
              <span>ชื่อภาษาอังกฤษ (ไม่บังคับ)</span>
              <input
                placeholder="เช่น Crispy Pork Basil"
                value={form.name_en}
                onChange={(e) => setForm({ ...form, name_en: e.target.value })}
              />
            </label>

            <label className="field">
              <span>ราคา (บาท) *</span>
              <input
                className="num input-lg"
                inputMode="decimal"
                placeholder="เช่น 65"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
              />
            </label>

            <div className="field">
              <span>รูปภาพเมนู (ไม่บังคับ — ย่ออัตโนมัติใช้งานออฟไลน์ได้)</span>
              <div className="menu-img-upload">
                {form.image_url ? (
                  <img
                    className="menu-img-preview"
                    src={form.image_url}
                    alt="ตัวอย่างรูปเมนู"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="menu-img-placeholder">
                    <IconImage size={20} />
                  </div>
                )}
                <div className="menu-img-controls">
                  <label className="btn-outline sm upload-btn">
                    <IconImage size={15} />
                    <span>เลือกรูปภาพ</span>
                    <input type="file" accept="image/*" hidden onChange={(e) => void handleImageUpload(e)} />
                  </label>
                  {form.image_url && (
                    <button
                      type="button"
                      className="text-btn danger"
                      onClick={() => setForm({ ...form, image_url: '' })}
                    >
                      ลบรูป
                    </button>
                  )}
                </div>
              </div>
            </div>

            <label className="field">
              <span>หมวดหมู่ * (เลือกด้านล่าง หรือพิมพ์สร้างหมวดใหม่ได้ทันที)</span>
              <input
                placeholder="เลือกหรือพิมพ์ชื่อหมวดหมู่ใหม่"
                maxLength={40}
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
            </label>
            {allCategories.length > 0 && (
              <div className="chips">
                {allCategories.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`chip ${form.category === c ? 'active' : ''}`}
                    onClick={() => setForm({ ...form, category: c })}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}

            <div className="field">
              <span>สถานีครัว / จุดเตรียมอาหาร</span>
              <div className="chips">
                {STATIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`chip ${form.station === s ? 'active' : ''}`}
                    onClick={() => setForm({ ...form, station: s })}
                  >
                    {stationLabel(s)}
                  </button>
                ))}
              </div>
            </div>

            <div className="field menu-options-box">
              <div className="menu-options-head">
                <div>
                  <span>รายละเอียด / ตัวเลือกของเมนูนี้ (แยกกลุ่มได้)</span>
                  <small className="muted">แยกเป็นกลุ่ม เช่น กลุ่ม "ไซส์" (S / M / L) + กลุ่ม "เนื้อสัตว์" (หมู / ไก่ / กุ้ง)</small>
                </div>
                <button type="button" className="btn-outline sm" onClick={addOptionGroup}>
                  <IconPlus size={14} />
                  <span>เพิ่มกลุ่มตัวเลือก</span>
                </button>
              </div>
              {form.optionGroups.length > 0 && (
                <div className="menu-opt-groups">
                  {form.optionGroups.map((grp, gIdx) => (
                    <div key={gIdx} className="menu-opt-group-card">
                      <div className="menu-opt-group-head">
                        <input
                          placeholder={
                            form.optionGroups.length > 1
                              ? 'ชื่อกลุ่ม * เช่น ไซส์, เนื้อสัตว์, รสชาติ'
                              : 'ชื่อกลุ่ม (ไม่บังคับ เช่น ไซส์, ร้อน/เย็น)'
                          }
                          maxLength={24}
                          value={grp.group}
                          onChange={(e) => updateOptionGroupName(gIdx, e.target.value)}
                        />
                        <button
                          type="button"
                          className="icon-btn danger-icon"
                          onClick={() => removeOptionGroup(gIdx)}
                          title="ลบกลุ่มตัวเลือกนี้"
                          aria-label="ลบกลุ่มตัวเลือกนี้"
                        >
                          <IconTrash size={15} />
                        </button>
                      </div>
                      <div className="menu-options-list">
                        {grp.options.map((opt, oIdx) => (
                          <div key={oIdx} className="menu-option-row">
                            <input
                              placeholder="ชื่อตัวเลือก เช่น S, หมู, เย็น"
                              value={opt.name}
                              maxLength={32}
                              onChange={(e) => updateOptionRow(gIdx, oIdx, { name: e.target.value })}
                            />
                            <div className="menu-option-price">
                              <span className="muted">+฿</span>
                              <input
                                className="num"
                                inputMode="decimal"
                                placeholder="0"
                                aria-label="ราคาเพิ่ม (บาท)"
                                value={opt.price}
                                onChange={(e) => updateOptionRow(gIdx, oIdx, { price: e.target.value })}
                              />
                            </div>
                            <button
                              type="button"
                              className="icon-btn danger-icon"
                              onClick={() => removeOptionRow(gIdx, oIdx)}
                              aria-label="ลบตัวเลือก"
                            >
                              <IconTrash size={15} />
                            </button>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn-ghost sm menu-opt-add-btn"
                        onClick={() => addOptionRow(gIdx)}
                      >
                        <IconPlus size={14} />
                        <span>เพิ่มตัวเลือกในกลุ่ม{grp.group.trim() ? ` "${grp.group.trim()}"` : 'นี้'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="row">
              <button className="btn-outline" onClick={() => setForm(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={() => void saveForm()}
                disabled={busy || !form.name_th.trim() || !form.price.trim() || !form.category.trim()}
              >
                {form.id ? 'บันทึกการแก้ไข' : 'เพิ่มเมนู'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirmation sheet */}
      {deleting && (
        <div className="sheet-backdrop" onClick={() => setDeleting(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ลบเมนู “{deleting.name_th}” ?</b>
              <small className="muted">เมนูจะถูกซ่อนออกจากหน้าร้านทันที (ประวัติบิลและใบเสร็จเก่ายังอยู่ครบ)</small>
            </div>
            <div className="row">
              <button className="btn-outline" onClick={() => setDeleting(null)}>
                ยกเลิก
              </button>
              <button className="btn-danger" onClick={() => void confirmDelete()} disabled={busy}>
                ยืนยันลบเมนู
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast message={err} onDone={() => setErr(null)} />
    </>
  );
}
