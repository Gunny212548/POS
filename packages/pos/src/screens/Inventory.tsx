import { useEffect, useState } from 'react';
import { ROLE_LABELS, type IngredientView, type StockMovementKind } from '@pos/shared';
import {
  addIngredient,
  adjustStock,
  errorMessage,
  fetchInventory,
  logout,
  removeIngredient,
  setRecipe,
  updateIngredient,
  type HubState,
} from '../hub.ts';
import { IconCheck, IconEdit, IconLogout, IconMenu, IconPlus, IconTrash } from '../Icons.tsx';
import { Toast } from '../Toast.tsx';

const KIND_LABELS: Record<StockMovementKind, string> = {
  sale: 'ตัดสต็อกขาย',
  purchase: 'รับเข้า (ซื้อ)',
  waste: 'ของเสีย / ทิ้ง',
  count: 'นับสต็อกจริง',
};

const dtFmt = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'short',
  timeStyle: 'short',
});

interface IngForm {
  id: string | null;
  name: string;
  unit: string;
  threshold: string;
  initial: string;
}

export function Inventory({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [tab, setTab] = useState<'stock' | 'recipes' | 'movements'>('stock');
  const [ingForm, setIngForm] = useState<IngForm | null>(null);
  const [adjustSheet, setAdjustSheet] = useState<{
    ing: IngredientView;
    kind: 'purchase' | 'waste' | 'count';
    qty: string;
    ref: string;
  } | null>(null);
  const [selectedMenuId, setSelectedMenuId] = useState<string>('');
  const [recipeDraft, setRecipeDraft] = useState<{ ingredient_id: string; qty: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (hub.conn === 'ready') fetchInventory();
  }, [hub.conn]);

  const inv = hub.inventory;
  const activeMenuId = selectedMenuId || hub.menu[0]?.id || '';
  const lowItems = inv?.ingredients.filter((i) => i.low_stock) ?? [];

  const currentRecipeRows =
    recipeDraft ??
    inv?.recipes
      .filter((r) => r.menu_item_id === activeMenuId)
      .map((r) => ({ ingredient_id: r.ingredient_id, qty: String(r.qty_per_unit) })) ??
    [];

  const saveIng = async () => {
    if (!ingForm) return;
    const threshold = Number(ingForm.threshold || '0');
    const initial = Number(ingForm.initial || '0');
    if (!Number.isFinite(threshold) || threshold < 0) {
      setErr('จุดแจ้งเตือนสต็อกต่ำไม่ถูกต้อง');
      return;
    }
    setBusy(true);
    try {
      if (ingForm.id) {
        await updateIngredient({
          ingredient_id: ingForm.id,
          name: ingForm.name,
          unit: ingForm.unit,
          low_stock_threshold: threshold,
        });
      } else {
        await addIngredient({
          name: ingForm.name,
          unit: ingForm.unit,
          low_stock_threshold: threshold,
          initial_qty: Number.isFinite(initial) && initial > 0 ? initial : 0,
        });
      }
      setIngForm(null);
      setInfo('บันทึกวัตถุดิบเรียบร้อย');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmAdjust = async () => {
    if (!adjustSheet) return;
    const qty = Number(adjustSheet.qty);
    if (!Number.isFinite(qty) || qty < 0) {
      setErr('จำนวนไม่ถูกต้อง');
      return;
    }
    setBusy(true);
    try {
      await adjustStock({
        ingredient_id: adjustSheet.ing.id,
        kind: adjustSheet.kind,
        qty,
        ref: adjustSheet.ref.trim() || undefined,
      });
      setAdjustSheet(null);
      setInfo('ปรับยอดสต็อกเรียบร้อย');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const saveRecipe = async () => {
    if (!activeMenuId) return;
    const parsed = currentRecipeRows
      .filter((r) => r.ingredient_id && Number.isFinite(Number(r.qty)) && Number(r.qty) > 0)
      .map((r) => ({ ingredient_id: r.ingredient_id, qty_per_unit: Number(r.qty) }));
    setBusy(true);
    try {
      await setRecipe(activeMenuId, parsed);
      setRecipeDraft(null);
      setInfo('บันทึกสูตรอาหารเรียบร้อย');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveIng = async (id: string) => {
    setBusy(true);
    try {
      await removeIngredient(id);
      setInfo('ลบวัตถุดิบแล้ว');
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
          <h1>สต็อก / สูตรอาหาร</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          {tab === 'stock' && (
            <button
              className="btn-primary sm"
              onClick={() => setIngForm({ id: null, name: '', unit: 'กรัม', threshold: '500', initial: '0' })}
            >
              <IconPlus size={16} />
              <span>เพิ่มวัตถุดิบ</span>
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

      <main className="page-body avail-page">
        {lowItems.length > 0 && (
          <div className="warn-box">
            <span>
              วัตถุดิบใกล้หมด {lowItems.length} รายการ: {lowItems.map((i) => i.name).join(', ')}
            </span>
          </div>
        )}

        <div className="seg-control three">
          <button className={tab === 'stock' ? 'active' : ''} onClick={() => setTab('stock')}>
            วัตถุดิบ ({inv?.ingredients.length ?? 0})
          </button>
          <button className={tab === 'recipes' ? 'active' : ''} onClick={() => setTab('recipes')}>
            สูตรอาหาร
          </button>
          <button className={tab === 'movements' ? 'active' : ''} onClick={() => setTab('movements')}>
            ประวัติตัดสต็อก
          </button>
        </div>

        {!inv ? (
          <div className="empty-card">
            <p>กำลังโหลดข้อมูลสต็อก…</p>
          </div>
        ) : tab === 'stock' ? (
          inv.ingredients.length === 0 ? (
            <div className="empty-card">
              <p>ยังไม่มีรายการวัตถุดิบ — เพิ่มวัตถุดิบแล้วผูกกับสูตรอาหารเพื่อให้ระบบตัดสต็อกอัตโนมัติตอนปิดบิล</p>
              <button
                className="btn-primary"
                onClick={() => setIngForm({ id: null, name: '', unit: 'กรัม', threshold: '500', initial: '0' })}
              >
                <IconPlus size={18} />
                <span>เพิ่มวัตถุดิบแรก</span>
              </button>
            </div>
          ) : (
            <div className="avail-list">
              {inv.ingredients.map((ing) => (
                <div key={ing.id} className="avail-row">
                  <div className="avail-info">
                    <b>
                      {ing.name} {ing.low_stock && <span className="badge voided">ใกล้หมด</span>}
                    </b>
                    <small className="muted num">
                      คงเหลือ: <strong>{ing.stock_qty}</strong> {ing.unit} · เตือนเมื่อ ≤ {ing.low_stock_threshold}{' '}
                      {ing.unit}
                    </small>
                  </div>
                  <div className="avail-actions">
                    <button
                      className="btn-outline sm"
                      onClick={() => setAdjustSheet({ ing, kind: 'purchase', qty: '', ref: '' })}
                    >
                      ปรับสต็อก
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() =>
                        setIngForm({
                          id: ing.id,
                          name: ing.name,
                          unit: ing.unit,
                          threshold: String(ing.low_stock_threshold),
                          initial: '0',
                        })
                      }
                      aria-label={`แก้ไข ${ing.name}`}
                    >
                      <IconEdit size={16} />
                    </button>
                    <button
                      className="icon-btn danger-icon"
                      disabled={busy}
                      onClick={() => void handleRemoveIng(ing.id)}
                      aria-label={`ลบ ${ing.name}`}
                    >
                      <IconTrash size={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : tab === 'recipes' ? (
          <section className="surface-card">
            <label className="field">
              <span>เลือกเมนูอาหารที่ต้องการผูกสูตรตัดสต็อก</span>
              <select
                className="select-input"
                value={activeMenuId}
                onChange={(e) => {
                  setSelectedMenuId(e.target.value);
                  setRecipeDraft(null);
                }}
              >
                {hub.menu.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name_th} ({m.category})
                  </option>
                ))}
              </select>
            </label>

            {inv.ingredients.length === 0 ? (
              <p className="muted">กรุณาเพิ่มวัตถุดิบในแท็บ “วัตถุดิบ” ก่อนจึงจะผูกสูตรได้</p>
            ) : (
              <>
                <div className="stack">
                  {currentRecipeRows.map((row, idx) => {
                    const unit = inv.ingredients.find((i) => i.id === row.ingredient_id)?.unit ?? '';
                    return (
                      <div key={idx} className="recipe-row">
                        <select
                          className="select-input"
                          value={row.ingredient_id}
                          onChange={(e) => {
                            const next = currentRecipeRows.map((r, i) =>
                              i === idx ? { ...r, ingredient_id: e.target.value } : r,
                            );
                            setRecipeDraft(next);
                          }}
                        >
                          {inv.ingredients.map((ing) => (
                            <option key={ing.id} value={ing.id}>
                              {ing.name} ({ing.unit})
                            </option>
                          ))}
                        </select>
                        <input
                          className="num"
                          inputMode="decimal"
                          placeholder={`ปริมาณ/${unit}`}
                          value={row.qty}
                          onChange={(e) => {
                            const next = currentRecipeRows.map((r, i) =>
                              i === idx ? { ...r, qty: e.target.value } : r,
                            );
                            setRecipeDraft(next);
                          }}
                        />
                        <button
                          className="icon-btn danger-icon"
                          onClick={() => setRecipeDraft(currentRecipeRows.filter((_, i) => i !== idx))}
                          aria-label="ลบวัตถุดิบออกจากสูตร"
                        >
                          <IconTrash size={16} />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="row wrap-row">
                  <button
                    className="btn-outline"
                    onClick={() =>
                      setRecipeDraft([...currentRecipeRows, { ingredient_id: inv.ingredients[0]!.id, qty: '1' }])
                    }
                  >
                    <IconPlus size={16} />
                    <span>เพิ่มวัตถุดิบในสูตร</span>
                  </button>
                  <button className="btn-primary" onClick={() => void saveRecipe()} disabled={busy || !activeMenuId}>
                    <IconCheck size={16} />
                    <span>บันทึกสูตร</span>
                  </button>
                </div>
              </>
            )}
          </section>
        ) : inv.recent_movements.length === 0 ? (
          <div className="empty-card">
            <p>ยังไม่มีประวัติการเคลื่อนไหวสต็อก</p>
          </div>
        ) : (
          <div className="avail-list">
            {inv.recent_movements.map((mv) => (
              <div key={mv.id} className="avail-row">
                <div className="avail-info">
                  <b>
                    {mv.ingredient_name}{' '}
                    <span className={`badge ${mv.delta >= 0 ? 'served' : 'cooking'}`}>{KIND_LABELS[mv.kind]}</span>
                  </b>
                  <small className="muted">
                    {dtFmt.format(new Date(mv.created_at))} · {mv.actor_name}
                    {mv.ref ? ` · ${mv.ref}` : ''}
                  </small>
                </div>
                <strong className={`num ${mv.delta < 0 ? 'discount-amt' : ''}`}>
                  {mv.delta > 0 ? '+' : ''}
                  {mv.delta} {mv.unit}
                </strong>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Add / Edit Ingredient Sheet */}
      {ingForm && (
        <div className="sheet-backdrop" onClick={() => setIngForm(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>{ingForm.id ? 'แก้ไขวัตถุดิบ' : 'เพิ่มวัตถุดิบใหม่'}</b>
            </div>
            <label className="field">
              <span>ชื่อวัตถุดิบ *</span>
              <input
                placeholder="เช่น กุ้งสด, หมูสับ, ไข่ไก่"
                value={ingForm.name}
                onChange={(e) => setIngForm({ ...ingForm, name: e.target.value })}
                autoFocus
              />
            </label>
            <div className="form-2col">
              <label className="field">
                <span>หน่วยนับ *</span>
                <input
                  placeholder="กรัม, กก., ฟอง, ชิ้น"
                  value={ingForm.unit}
                  onChange={(e) => setIngForm({ ...ingForm, unit: e.target.value })}
                />
              </label>
              <label className="field">
                <span>แจ้งเตือนเมื่อต่ำกว่า</span>
                <input
                  className="num"
                  inputMode="decimal"
                  value={ingForm.threshold}
                  onChange={(e) => setIngForm({ ...ingForm, threshold: e.target.value })}
                />
              </label>
            </div>
            {!ingForm.id && (
              <label className="field">
                <span>จำนวนสต็อกตั้งต้น (ไม่บังคับ)</span>
                <input
                  className="num"
                  inputMode="decimal"
                  value={ingForm.initial}
                  onChange={(e) => setIngForm({ ...ingForm, initial: e.target.value })}
                />
              </label>
            )}
            <div className="row">
              <button className="btn-outline" onClick={() => setIngForm(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={() => void saveIng()}
                disabled={busy || !ingForm.name.trim() || !ingForm.unit.trim()}
              >
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Adjust Stock Sheet */}
      {adjustSheet && (
        <div className="sheet-backdrop" onClick={() => setAdjustSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>ปรับสต็อก — {adjustSheet.ing.name}</b>
              <small className="muted num">
                คงเหลือปัจจุบัน: {adjustSheet.ing.stock_qty} {adjustSheet.ing.unit}
              </small>
            </div>
            <div className="seg-control three">
              <button
                className={adjustSheet.kind === 'purchase' ? 'active' : ''}
                onClick={() => setAdjustSheet({ ...adjustSheet, kind: 'purchase' })}
              >
                รับเข้า (+)
              </button>
              <button
                className={adjustSheet.kind === 'waste' ? 'active' : ''}
                onClick={() => setAdjustSheet({ ...adjustSheet, kind: 'waste' })}
              >
                ของเสีย (−)
              </button>
              <button
                className={adjustSheet.kind === 'count' ? 'active' : ''}
                onClick={() => setAdjustSheet({ ...adjustSheet, kind: 'count' })}
              >
                นับจริง (=)
              </button>
            </div>
            <label className="field">
              <span>
                {adjustSheet.kind === 'count'
                  ? `ยอดที่นับได้จริง (${adjustSheet.ing.unit})`
                  : `จำนวน (${adjustSheet.ing.unit})`}
              </span>
              <input
                className="num input-lg"
                inputMode="decimal"
                value={adjustSheet.qty}
                onChange={(e) => setAdjustSheet({ ...adjustSheet, qty: e.target.value })}
                autoFocus
              />
            </label>
            <input
              placeholder="หมายเหตุ / เลขอ้างอิง (ไม่บังคับ)"
              value={adjustSheet.ref}
              onChange={(e) => setAdjustSheet({ ...adjustSheet, ref: e.target.value })}
            />
            <div className="row">
              <button className="btn-outline" onClick={() => setAdjustSheet(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={() => void confirmAdjust()}
                disabled={busy || !adjustSheet.qty.trim()}
              >
                ยืนยัน
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast
        message={err ?? info}
        onDone={() => {
          setErr(null);
          setInfo(null);
        }}
      />
    </>
  );
}
