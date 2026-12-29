import { useEffect, useState } from 'react';
import { ROLE_LABELS, ROLES, type Role, type StaffMember } from '@pos/shared';
import { addStaff, errorMessage, fetchStaffList, logout, updateStaff, type HubState } from '../hub.ts';
import { IconEdit, IconLogout, IconMenu, IconPlus } from '../Icons.tsx';
import { Toast } from '../Toast.tsx';

interface StaffForm {
  id: string | null;
  username: string;
  name: string;
  role: Role;
  active: boolean;
  password: string;
}

export function StaffScreen({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [form, setForm] = useState<StaffForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (hub.conn === 'ready') fetchStaffList();
  }, [hub.conn]);

  const isOwner = hub.staff?.role === 'owner';
  const selectableRoles = isOwner ? ROLES : ROLES.filter((r) => r !== 'owner');

  const openAdd = () =>
    setForm({
      id: null,
      username: '',
      name: '',
      role: 'employee',
      active: true,
      password: '',
    });

  const openEdit = (s: StaffMember) =>
    setForm({
      id: s.id,
      username: s.username,
      name: s.name,
      role: s.role,
      active: s.active,
      password: '',
    });

  const saveForm = async () => {
    if (!form) return;
    setBusy(true);
    try {
      if (form.id) {
        await updateStaff({
          staff_id: form.id,
          name: form.name,
          role: form.role,
          active: form.active,
          password: form.password || undefined,
        });
        setInfo('บันทึกข้อมูลพนักงานเรียบร้อย');
      } else {
        await addStaff({
          username: form.username,
          name: form.name,
          password: form.password,
          role: form.role,
        });
        setInfo('เพิ่มพนักงานเรียบร้อย');
      }
      setForm(null);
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
          <h1>จัดการพนักงาน</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          <button className="btn-primary sm" onClick={openAdd}>
            <IconPlus size={16} />
            <span>เพิ่มพนักงาน</span>
          </button>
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
        <div className="avail-list">
          {hub.staffList.map((s) => {
            const canEdit = isOwner || s.role !== 'owner';
            return (
              <div key={s.id} className={`avail-row ${s.active ? '' : 'soldout'}`}>
                <div className="staff-row-main">
                  <div className="rail-avatar">{s.name.slice(0, 1)}</div>
                  <div className="avail-info">
                    <b>
                      {s.name} {s.id === hub.staff?.id && <small className="muted">(คุณ)</small>}
                    </b>
                    <small className="muted">
                      @{s.username} · {ROLE_LABELS[s.role]}
                    </small>
                  </div>
                </div>
                <div className="avail-actions">
                  <span className={`badge ${s.active ? 'served' : 'voided'}`}>{s.active ? 'ใช้งานอยู่' : 'ปิดใช้งาน'}</span>
                  {canEdit && (
                    <button className="icon-btn" onClick={() => openEdit(s)} title="แก้ไข" aria-label={`แก้ไข ${s.name}`}>
                      <IconEdit size={17} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </main>

      {form && (
        <div className="sheet-backdrop" onClick={() => setForm(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="sheet-title">
              <b>{form.id ? `แก้ไขพนักงาน (@${form.username})` : 'เพิ่มพนักงานใหม่'}</b>
            </div>

            {!form.id && (
              <label className="field">
                <span>ชื่อผู้ใช้ (สำหรับล็อกอิน ภาษาอังกฤษ/ตัวเลข) *</span>
                <input
                  placeholder="เช่น employee1"
                  autoComplete="off"
                  value={form.username}
                  onChange={(e) =>
                    setForm({ ...form, username: e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, '') })
                  }
                  autoFocus
                />
              </label>
            )}

            <label className="field">
              <span>ชื่อที่แสดง *</span>
              <input
                placeholder="เช่น สมชาย"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                autoFocus={form.id !== null}
              />
            </label>

            <div className="field">
              <span>บทบาท (Role)</span>
              <div className="chips">
                {selectableRoles.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`chip ${form.role === r ? 'active' : ''}`}
                    onClick={() => setForm({ ...form, role: r })}
                  >
                    {ROLE_LABELS[r]}
                  </button>
                ))}
              </div>
            </div>

            <label className="field">
              <span>{form.id ? 'ตั้งรหัสผ่านใหม่ (เว้นว่างถ้าไม่เปลี่ยน)' : 'รหัสผ่าน (อย่างน้อย 4 ตัวอักษร) *'}</span>
              <input
                type="password"
                autoComplete="new-password"
                maxLength={128}
                placeholder={form.id ? 'ไม่เปลี่ยนรหัสผ่าน' : 'กรอกรหัสผ่าน'}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </label>

            {form.id && form.id !== hub.staff?.id && (
              <div className="avail-row no-pad">
                <span>สถานะบัญชี</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.active}
                  className={`switch-btn ${form.active ? 'on' : 'off'}`}
                  onClick={() => setForm({ ...form, active: !form.active })}
                >
                  <span className="switch-track">
                    <span className="switch-thumb" />
                  </span>
                  <span className="switch-label">{form.active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}</span>
                </button>
              </div>
            )}

            <div className="row">
              <button className="btn-outline" onClick={() => setForm(null)}>
                ยกเลิก
              </button>
              <button
                className="btn-primary"
                onClick={() => void saveForm()}
                disabled={
                  busy ||
                  !form.name.trim() ||
                  (!form.id && (!form.username.trim() || form.password.trim().length < 4)) ||
                  (form.id !== null && form.password.length > 0 && form.password.trim().length < 4)
                }
              >
                บันทึก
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
