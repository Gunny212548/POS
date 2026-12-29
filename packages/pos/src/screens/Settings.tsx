import { useEffect, useState } from 'react';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  ROLE_LABELS,
  type PrinterSetting,
  type ReceiptTemplate,
  type StoreSettings,
} from '@pos/shared';
import {
  clearPrinterTest,
  createBackup,
  discoverPrinters,
  downloadBackup,
  errorMessage,
  fetchActiveSessions,
  fetchStoreSettings,
  fetchSystemStatus,
  logout,
  revokeAllSessions,
  revokeSession,
  testPrinter,
  updateStoreSettings,
  type HubState,
} from '../hub.ts';
import {
  IconCheck,
  IconDownload,
  IconImage,
  IconLogout,
  IconMenu,
  IconPlus,
  IconPrinter,
  IconRefresh,
  IconSearch,
  IconTrash,
} from '../Icons.tsx';
import { Toast } from '../Toast.tsx';
import { compressImageFile } from '../image.ts';

const SESSION_TTL_OPTIONS = [1, 2, 4, 6, 8, 12, 24] as const;

function formatDateTimeTh(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('th-TH', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function resizeLogoFile(file: File, maxDim = 320): Promise<string> {
  return compressImageFile(file, {
    maxDim,
    mime: 'image/png',
    fallbackQuality: 0.85,
    maxDataUrlLength: 180_000,
    fillBackground: '#ffffff',
    errorLabel: 'รูปภาพ',
  });
}

function parsePercentToBp(text: string): number | null {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [a, b = ''] = cleaned.split('.');
  return Number(a) * 100 + Number(b.padEnd(2, '0'));
}

export function Settings({ hub, onMenu }: { hub: HubState; onMenu: () => void }) {
  const [draft, setDraft] = useState<StoreSettings | null>(null);
  const [vatText, setVatText] = useState('7');
  const [scText, setScText] = useState('0');
  const [busy, setBusy] = useState(false);
  const [opsBusy, setOpsBusy] = useState(false);
  const [testingStation, setTestingStation] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const isOwner = hub.staff?.role === 'owner';

  useEffect(() => {
    if (hub.conn === 'ready') {
      fetchStoreSettings();
      if (isOwner) {
        fetchActiveSessions();
        fetchSystemStatus();
      }
    }
  }, [hub.conn, isOwner]);

  useEffect(() => {
    if (hub.conn !== 'ready') setTestingStation(null);
  }, [hub.conn]);

  useEffect(() => {
    if (!hub.lastPrinterTest) return;
    setTestingStation(null);
    if (hub.lastPrinterTest.ok) {
      setInfo(hub.lastPrinterTest.message);
    } else {
      setErr(hub.lastPrinterTest.message);
    }
    clearPrinterTest();
  }, [hub.lastPrinterTest]);

  const synced = draft ?? hub.storeSettings;

  const ensureDraft = (): StoreSettings | null => {
    if (draft) return draft;
    if (!hub.storeSettings) return null;
    setDraft(hub.storeSettings);
    setVatText(String(hub.storeSettings.vat_rate_bp / 100));
    setScText(String(hub.storeSettings.service_charge_rate_bp / 100));
    return hub.storeSettings;
  };

  const patch = (p: Partial<StoreSettings>) => {
    const base = ensureDraft();
    if (!base) return;
    setDraft({ ...base, ...p });
  };

  const receiptTpl: ReceiptTemplate = { ...DEFAULT_RECEIPT_TEMPLATE, ...synced?.receipt_template };
  const patchReceipt = (p: Partial<ReceiptTemplate>) => {
    const base = ensureDraft();
    if (!base) return;
    const cur: ReceiptTemplate = { ...DEFAULT_RECEIPT_TEMPLATE, ...base.receipt_template };
    setDraft({ ...base, receipt_template: { ...cur, ...p } });
  };

  const addPrinter = (host = '192.168.1.15', port = 9100) => {
    const base = ensureDraft();
    if (!base) return;
    const next: PrinterSetting = {
      name: base.printers.length === 0 ? 'เครื่องพิมพ์ใบเสร็จ' : `เครื่องพิมพ์ #${base.printers.length + 1}`,
      station: base.printers.length === 0 ? 'receipt' : 'kitchen',
      host,
      port,
      codepage: 21,
      width: 48,
      print_mode: 'raster',
      font_size: 30,
    };
    setDraft({ ...base, printers: [...base.printers, next] });
  };

  const applyDiscoveredPrinter = (host: string, port: number) => {
    const base = ensureDraft();
    if (!base) return;
    const exists = base.printers.some((p) => p.host === host && p.port === port);
    if (exists) {
      setInfo(`เครื่องพิมพ์ ${host}:${port} อยู่ในรายการแล้ว`);
      return;
    }
    addPrinter(host, port);
    setInfo(`เพิ่มเครื่องพิมพ์ ${host}:${port} แล้ว — กด "ทดสอบพิมพ์" เพื่อลองพิมพ์ได้เลย`);
  };

  const handleTestPrinter = async (station: string) => {
    if (draft) {
      const ok = await save({ silent: true });
      if (!ok) return;
    }
    setTestingStation(station);
    testPrinter(station);
  };

  const updatePrinter = (idx: number, p: Partial<PrinterSetting>) => {
    const base = ensureDraft();
    if (!base) return;
    const list = base.printers.map((item, i) => (i === idx ? { ...item, ...p } : item));
    setDraft({ ...base, printers: list });
  };

  const removePrinter = (idx: number) => {
    const base = ensureDraft();
    if (!base) return;
    setDraft({ ...base, printers: base.printers.filter((_, i) => i !== idx) });
  };

  const save = async (opts?: { silent?: boolean }): Promise<boolean> => {
    const base = synced;
    if (!base) return false;
    const vat_rate_bp = draft ? parsePercentToBp(vatText) : base.vat_rate_bp;
    const service_charge_rate_bp = draft ? parsePercentToBp(scText) : base.service_charge_rate_bp;
    if (vat_rate_bp === null || service_charge_rate_bp === null) {
      setErr('กรอกอัตรา VAT หรือค่าบริการไม่ถูกต้อง');
      return false;
    }
    setBusy(true);
    try {
      const payload: StoreSettings = {
        ...base,
        printers: base.printers.map((p) => ({
          ...p,
          print_mode: 'raster',
          font_size: p.font_size ?? 30,
        })),
        vat_rate_bp,
        service_charge_rate_bp,
      };
      await updateStoreSettings(payload);
      setDraft(null);
      if (!opts?.silent) setInfo('บันทึกการตั้งค่าและอัปเดตเครื่องพิมพ์เรียบร้อย');
      return true;
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const displayVat = draft ? vatText : synced ? String(synced.vat_rate_bp / 100) : '7';
  const displaySc = draft ? scText : synced ? String(synced.service_charge_rate_bp / 100) : '0';
  const displaySessionHours = synced?.session_ttl_hours ?? 8;
  const otherSessionsCount = hub.activeSessions.filter((s) => !s.is_current).length;

  const handleRevokeSession = async (sessionId: string) => {
    setOpsBusy(true);
    try {
      await revokeSession(sessionId);
      setInfo('ตัดการเชื่อมต่อเซสชันเรียบร้อย');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setOpsBusy(false);
    }
  };

  const handleRevokeOthers = async () => {
    setOpsBusy(true);
    try {
      await revokeAllSessions(false);
      setInfo('ยกเลิกเซสชันของอุปกรณ์อื่นทั้งหมดแล้ว');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setOpsBusy(false);
    }
  };

  const handleCreateBackup = async () => {
    setOpsBusy(true);
    try {
      await createBackup();
      setInfo('สร้างไฟล์สำรองข้อมูลเรียบร้อยแล้ว');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setOpsBusy(false);
    }
  };

  const handleDownloadBackup = async (filename: string) => {
    setOpsBusy(true);
    try {
      await downloadBackup(filename);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setOpsBusy(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <button className="icon-btn mobile-only" onClick={onMenu} aria-label="เมนู">
          <IconMenu size={20} />
        </button>
        <div className="topbar-title">
          <h1>ตั้งค่าร้านค้า / เครื่องพิมพ์</h1>
          <span className={`dot ${hub.conn}`} />
        </div>
        <div className="topbar-actions">
          <button className="btn-primary sm" onClick={() => void save()} disabled={busy || !synced}>
            <IconCheck size={16} />
            <span>บันทึก</span>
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

      <main className="page-body shift-page">
        {!synced ? (
          <div className="empty-card">
            <p>กำลังโหลดการตั้งค่าร้าน…</p>
          </div>
        ) : (
          <>
            <section className="surface-card">
              <h2>ข้อมูลร้าน &amp; ใบเสร็จ</h2>
              <div className="field">
                <span>โลโก้ร้าน (แสดงบนหัวใบเสร็จที่พิมพ์, หน้า Login และแถบเมนู)</span>
                <div className="menu-img-upload">
                  {synced.store_logo ? (
                    <img className="menu-img-preview store-logo-preview" src={synced.store_logo} alt="โลโก้ร้าน" />
                  ) : (
                    <div className="menu-img-placeholder">
                      <IconImage size={22} />
                    </div>
                  )}
                  <div className="menu-img-controls">
                    <label className="btn-outline sm upload-btn">
                      <IconImage size={15} />
                      <span>{synced.store_logo ? 'เปลี่ยนโลโก้' : 'อัปโหลดโลโก้'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={(e) => {
                          const input = e.currentTarget;
                          const f = input.files?.[0];
                          if (!f) return;
                          void resizeLogoFile(f)
                            .then((dataUrl) => {
                              patch({ store_logo: dataUrl });
                              setInfo('โหลดรูปโลโก้แล้ว — กด "บันทึก" เพื่อใช้งาน');
                            })
                            .catch((ex) => setErr(errorMessage(ex)))
                            .finally(() => {
                              input.value = '';
                            });
                        }}
                      />
                    </label>
                    {synced.store_logo && (
                      <button type="button" className="btn-ghost sm danger" onClick={() => patch({ store_logo: '' })}>
                        <IconTrash size={14} />
                        <span>ลบโลโก้</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <label className="field">
                <span>ชื่อร้าน (แสดงบนใบเสร็จและ Z-Report)</span>
                <input value={synced.store_name} onChange={(e) => patch({ store_name: e.target.value })} />
              </label>
              <div className="form-2col">
                <label className="field">
                  <span>เลขประจำตัวผู้เสียภาษี (13 หลัก)</span>
                  <input
                    className="num"
                    inputMode="numeric"
                    maxLength={13}
                    value={synced.tax_id}
                    onChange={(e) => patch({ tax_id: e.target.value.replace(/\D/g, '') })}
                  />
                </label>
                <label className="field">
                  <span>รหัสเครื่อง POS (ภ.พ.06)</span>
                  <input
                    value={synced.pos_machine_code}
                    onChange={(e) => patch({ pos_machine_code: e.target.value })}
                  />
                </label>
              </div>
              <label className="field">
                <span>คำนำหน้าเลขใบเสร็จ (เช่น ABB, INV)</span>
                <input
                  maxLength={8}
                  value={synced.receipt_prefix}
                  onChange={(e) => patch({ receipt_prefix: e.target.value.toUpperCase() })}
                />
              </label>
            </section>

            <section className="surface-card">
              <div className="shift-head">
                <div>
                  <h2>รูปแบบใบเสร็จ (ปรับแต่งข้อความที่จะพิมพ์)</h2>
                  <small className="muted">แก้ไขข้อความหัวบิล ท้ายบิล และเลือกเปิด/ปิดข้อมูลที่จะพิมพ์ออกเครื่องใบเสร็จ</small>
                </div>
                <button
                  type="button"
                  className="btn-outline sm"
                  onClick={() => patchReceipt({ ...DEFAULT_RECEIPT_TEMPLATE })}
                >
                  รีเซ็ตค่าเริ่มต้น
                </button>
              </div>
              <div className="receipt-editor-grid">
                <div className="receipt-editor-form">
                  <label className="field">
                    <span>ชื่อหัวใบเสร็จ (เว้นว่างได้หากไม่ต้องการแสดง)</span>
                    <input
                      maxLength={60}
                      placeholder="เช่น ใบเสร็จ, ใบเสร็จรับเงิน, RECEIPT"
                      value={receiptTpl.title}
                      onChange={(e) => patchReceipt({ title: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>ข้อความใต้หัวบิล (เช่น ที่อยู่ร้าน, เบอร์โทร, Line ID)</span>
                    <textarea
                      rows={3}
                      maxLength={400}
                      placeholder={'เช่น 123 ถ.สุขุมวิท\nโทร 081-234-5678'}
                      value={receiptTpl.header_text}
                      onChange={(e) => patchReceipt({ header_text: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>ข้อความท้ายบิล (ขึ้นบรรทัดใหม่ได้)</span>
                    <textarea
                      rows={3}
                      maxLength={400}
                      placeholder={'ขอบคุณที่ใช้บริการ\nWi-Fi: StoreWiFi / 12345678'}
                      value={receiptTpl.footer_text}
                      onChange={(e) => patchReceipt({ footer_text: e.target.value })}
                    />
                  </label>
                  <div className="field">
                    <span>เลือกข้อมูลที่ต้องการพิมพ์บนใบเสร็จ</span>
                    <div className="chips">
                      {(
                        [
                          ['show_logo', 'โลโก้ร้าน'],
                          ['show_tax_id', 'เลขผู้เสียภาษี'],
                          ['show_pos_id', 'รหัสเครื่อง POS'],
                          ['show_vat', 'บรรทัด VAT'],
                          ['show_cashier', 'ชื่อพนักงาน'],
                          ['print_order_slip', 'พิมพ์ใบรายการรวมที่หน้าลิ้นชักเมื่อส่งครัว'],
                        ] as const
                      ).map(([key, label]) => {
                        const on = receiptTpl[key] !== false;
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`chip ${on ? 'active' : ''}`}
                            aria-pressed={on}
                            onClick={() => patchReceipt({ [key]: !on })}
                          >
                            {on && <IconCheck size={14} />}
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="receipt-editor-preview">
                  <small className="muted">ตัวอย่างใบเสร็จที่จะพิมพ์</small>
                  <div className="receipt-paper">
                    <div className="receipt-center">
                      {receiptTpl.show_logo && (synced.store_logo || '/logo.png') && (
                        <img className="receipt-logo" src={synced.store_logo || '/logo.png'} alt={synced.store_name} />
                      )}
                      <b>{synced.store_name || 'ชื่อร้าน'}</b>
                      {receiptTpl.title.trim() && <div>{receiptTpl.title.trim()}</div>}
                      {receiptTpl.header_text
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean)
                        .map((line, i) => (
                          <small key={i}>{line}</small>
                        ))}
                      {receiptTpl.show_tax_id && synced.tax_id && <small>เลขประจำตัวผู้เสียภาษี {synced.tax_id}</small>}
                      {receiptTpl.show_pos_id && synced.pos_machine_code && (
                        <small>POS ID: {synced.pos_machine_code}</small>
                      )}
                    </div>
                    <hr />
                    <div className="receipt-row">
                      <span>เลขที่: {synced.receipt_prefix || 'ABB'}00000001</span>
                      <span>โต๊ะ A1</span>
                    </div>
                    <div className="receipt-row">
                      <span>ออเดอร์ #001</span>
                      <span className="num">29/12/2026 12:30</span>
                    </div>
                    <hr />
                    <div className="receipt-row">
                      <span>1 ข้าวกะเพราหมูสับไข่ดาว</span>
                      <span className="num">65</span>
                    </div>
                    <div className="receipt-row">
                      <span>1 ชาเย็น</span>
                      <span className="num">35</span>
                    </div>
                    <hr />
                    <div className="receipt-row receipt-total">
                      <span>ยอดสุทธิ</span>
                      <span className="num">฿100</span>
                    </div>
                    {receiptTpl.show_vat && (
                      <div className="receipt-center">
                        <small className="num">ราคารวมภาษีมูลค่าเพิ่มแล้ว (VAT {displayVat || '7'}% = ฿6.54)</small>
                      </div>
                    )}
                    <hr />
                    <div className="receipt-row">
                      <span>เงินสด (รับมา)</span>
                      <span className="num">100</span>
                    </div>
                    {(receiptTpl.show_cashier ||
                      receiptTpl.footer_text.split('\n').some((l) => l.trim().length > 0)) && (
                      <>
                        <hr />
                        <div className="receipt-center">
                          {receiptTpl.show_cashier && <small>พนักงาน: {hub.staff?.name ?? 'เจ้าของร้าน'}</small>}
                          {receiptTpl.footer_text
                            .split('\n')
                            .map((l) => l.trim())
                            .filter(Boolean)
                            .map((line, i) => (
                              <div key={i}>{line}</div>
                            ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </section>

            <section className="surface-card">
              <h2>การชำระเงิน &amp; ภาษี</h2>
              <label className="field">
                <span>รหัสพร้อมเพย์ (เบอร์มือถือ 10 หลัก หรือ Tax ID 13 หลัก)</span>
                <input
                  className="num"
                  placeholder="เช่น 0812345678"
                  value={synced.promptpay_id}
                  onChange={(e) => patch({ promptpay_id: e.target.value })}
                />
              </label>
              <div className="field">
                <span>การยืนยันสลิปโอนเงินพร้อมเพย์</span>
                <div className="chips">
                  <button
                    type="button"
                    className={`chip ${synced.require_promptpay_slip !== false ? 'active' : ''}`}
                    disabled={!isOwner}
                    aria-pressed={synced.require_promptpay_slip !== false}
                    onClick={() => patch({ require_promptpay_slip: !(synced.require_promptpay_slip !== false) })}
                  >
                    {synced.require_promptpay_slip !== false && <IconCheck size={14} />}
                    <span>บังคับถ่ายรูปสลิปโอนเงินทุกครั้ง</span>
                  </button>
                </div>
                {!isOwner && <small className="muted">เฉพาะเจ้าของร้าน (Owner) เท่านั้นที่แก้ไขการบังคับถ่ายสลิปได้</small>}
              </div>
              <div className="form-2col">
                <label className="field">
                  <span>VAT รวมในราคา (%) — มีผลเฉพาะบิลใหม่</span>
                  <input
                    className="num"
                    inputMode="decimal"
                    value={displayVat}
                    onChange={(e) => {
                      ensureDraft();
                      setVatText(e.target.value);
                    }}
                  />
                </label>
                <label className="field">
                  <span>ค่าบริการ Service Charge (%)</span>
                  <input
                    className="num"
                    inputMode="decimal"
                    value={displaySc}
                    onChange={(e) => {
                      ensureDraft();
                      setScText(e.target.value);
                    }}
                  />
                </label>
              </div>
            </section>

            <section className="surface-card">
              <div className="shift-head">
                <div>
                  <h2>เครื่องพิมพ์ใบเสร็จและบิลครัว (LAN)</h2>
                  <small className="muted">
                    เสียบสาย LAN เข้า Router เดียวกัน แล้วกดค้นหาอัตโนมัติหรือกรอก IP เครื่องพิมพ์ — รองรับภาษาไทยในตัวทุกรุ่น
                  </small>
                </div>
                <div className="printer-head-actions">
                  <button
                    type="button"
                    className="btn-outline sm"
                    disabled={hub.conn !== 'ready' || hub.discoveringPrinters}
                    onClick={() => discoverPrinters()}
                  >
                    <IconSearch size={15} />
                    <span>{hub.discoveringPrinters ? 'กำลังค้นหา…' : 'ค้นหาเครื่องพิมพ์'}</span>
                  </button>
                  <button type="button" className="btn-outline sm" onClick={() => addPrinter()}>
                    <IconPlus size={15} />
                    <span>เพิ่มเอง</span>
                  </button>
                </div>
              </div>

              {hub.discoveredPrinters !== null && (
                <div className="printer-discover-box">
                  {hub.discoveredPrinters.length === 0 ? (
                    <small className="muted">
                      ไม่พบเครื่องพิมพ์บนวง LAN อัตโนมัติ — ตรวจสอบว่าเสียบสาย LAN และเปิดสวิตช์เครื่องพิมพ์แล้ว หรือกรอก IP เองด้านล่าง
                    </small>
                  ) : (
                    <>
                      <small className="muted">พบเครื่องพิมพ์ในวง LAN (แตะเพื่อเพิ่ม):</small>
                      <div className="printer-discover-chips">
                        {hub.discoveredPrinters.map((dp) => (
                          <button
                            key={`${dp.host}:${dp.port}`}
                            type="button"
                            className="btn-outline sm num"
                            onClick={() => applyDiscoveredPrinter(dp.host, dp.port)}
                          >
                            <IconPlus size={14} />
                            <span>
                              {dp.host}:{dp.port} ({dp.latency_ms}ms)
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {synced.printers.length === 0 && (
                <p className="muted">ยังไม่ได้ตั้งค่าเครื่องพิมพ์ (ใบสั่งครัวจะแสดงบนจอ KDS เท่านั้น)</p>
              )}

              {synced.printers.map((p, idx) => {
                const stationKey = p.station ?? 'receipt';
                const isTesting = testingStation === stationKey;
                return (
                  <div key={idx} className="printer-card">
                    <div className="printer-head">
                      <strong>เครื่องพิมพ์ #{idx + 1}</strong>
                      <div className="printer-head-actions">
                        <button
                          type="button"
                          className="btn-outline sm"
                          disabled={hub.conn !== 'ready' || busy || isTesting}
                          onClick={() => void handleTestPrinter(stationKey)}
                        >
                          <IconPrinter size={14} />
                          <span>{isTesting ? 'กำลังทดสอบ…' : 'ทดสอบพิมพ์'}</span>
                        </button>
                        <button
                          className="icon-btn danger-icon"
                          onClick={() => removePrinter(idx)}
                          aria-label="ลบเครื่องพิมพ์"
                        >
                          <IconTrash size={16} />
                        </button>
                      </div>
                    </div>
                    <div className="form-2col">
                      <label className="field">
                        <span>ชื่อเครื่อง</span>
                        <input value={p.name} onChange={(e) => updatePrinter(idx, { name: e.target.value })} />
                      </label>
                      <label className="field">
                        <span>สถานี</span>
                        <select
                          className="select-input"
                          value={stationKey}
                          onChange={(e) => updatePrinter(idx, { station: e.target.value })}
                        >
                          <option value="receipt">ใบเสร็จ / ลิ้นชัก (receipt)</option>
                          <option value="kitchen">ครัว (kitchen)</option>
                          <option value="bar">บาร์ (bar)</option>
                          <option value="dessert">ของหวาน (dessert)</option>
                        </select>
                      </label>
                    </div>
                    <div className="form-2col">
                      <label className="field">
                        <span>IP เครื่องพิมพ์</span>
                        <input
                          className="num"
                          placeholder="192.168.1.15"
                          value={p.host}
                          onChange={(e) => updatePrinter(idx, { host: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>Port</span>
                        <input
                          className="num"
                          inputMode="numeric"
                          value={String(p.port)}
                          onChange={(e) =>
                            updatePrinter(idx, { port: Number(e.target.value.replace(/\D/g, '')) || 9100 })
                          }
                        />
                      </label>
                    </div>
                    <div className="form-2col">
                      <label className="field">
                        <span>ขนาดกระดาษ</span>
                        <select
                          className="select-input"
                          value={String(p.width)}
                          onChange={(e) => updatePrinter(idx, { width: Number(e.target.value) })}
                        >
                          <option value="32">58mm</option>
                          <option value="48">80mm (มาตรฐาน)</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>ขนาดตัวอักษร</span>
                        <select
                          className="select-input"
                          value={String(p.font_size ?? 30)}
                          onChange={(e) => updatePrinter(idx, { font_size: Number(e.target.value) })}
                        >
                          <option value="22">เล็กมาก (22px)</option>
                          <option value="25">เล็ก (25px)</option>
                          <option value="27">กลาง (27px)</option>
                          <option value="30">ใหญ่ — แนะนำ (30px)</option>
                          <option value="34">ใหญ่มาก (34px)</option>
                        </select>
                      </label>
                    </div>
                  </div>
                );
              })}
            </section>

            <section className="surface-card">
              <div>
                <h2>ความปลอดภัยและเซสชัน (HttpOnly Cookie)</h2>
                <small className="muted">จำกัดระยะเวลาการใช้งานต่อการเข้าสู่ระบบ 1 ครั้ง (มีผลทุกตำแหน่งรวมถึงหน้าจอครัว)</small>
              </div>
              <label className="field">
                <span>ระยะเวลาหมดอายุของการเข้าสู่ระบบ</span>
                <select
                  className="select-input"
                  disabled={!isOwner}
                  value={String(displaySessionHours)}
                  onChange={(e) => patch({ session_ttl_hours: Number(e.target.value) })}
                >
                  {SESSION_TTL_OPTIONS.map((h) => (
                    <option key={h} value={String(h)}>
                      {h} ชั่วโมง{h === 8 ? ' (ค่าเริ่มต้น)' : ''}
                    </option>
                  ))}
                </select>
                {!isOwner && <small className="muted">เฉพาะเจ้าของร้าน (Owner) เท่านั้นที่แก้ไขระยะเวลาได้</small>}
              </label>

              {isOwner && (
                <>
                  <div className="shift-head">
                    <div>
                      <h3>อุปกรณ์ที่เข้าสู่ระบบอยู่ ({hub.activeSessions.length})</h3>
                      <small className="muted">ตรวจสอบและตัดการเชื่อมต่ออุปกรณ์ที่ไม่ได้ใช้งานได้ทันที</small>
                    </div>
                    <div className="printer-head-actions">
                      <button
                        type="button"
                        className="btn-outline sm"
                        disabled={opsBusy || hub.conn !== 'ready'}
                        onClick={fetchActiveSessions}
                      >
                        <IconRefresh size={14} />
                        <span>รีเฟรช</span>
                      </button>
                      {otherSessionsCount > 0 && (
                        <button
                          type="button"
                          className="btn-outline sm danger-text"
                          disabled={opsBusy || hub.conn !== 'ready'}
                          onClick={() => void handleRevokeOthers()}
                        >
                          <span>เตะอุปกรณ์อื่นทั้งหมด ({otherSessionsCount})</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {hub.activeSessions.length === 0 ? (
                    <p className="muted">ยังไม่มีข้อมูลเซสชัน</p>
                  ) : (
                    <div className="ops-list">
                      {hub.activeSessions.map((s) => (
                        <div key={s.id} className="ops-row">
                          <div className="ops-row-meta">
                            <div className="ops-row-title">
                              <strong>{s.staff_name}</strong>
                              <span className="pill-xs">{ROLE_LABELS[s.role]}</span>
                              {s.is_current && <span className="pill-xs ok">เครื่องนี้</span>}
                            </div>
                            <small className="muted">
                              @{s.username} · เครื่อง {s.terminal_id.slice(0, 12)} · เข้าสู่ระบบ{' '}
                              {formatDateTimeTh(s.created_at)} · หมดอายุ {formatDateTimeTh(s.expires_at)}
                            </small>
                          </div>
                          {!s.is_current && (
                            <button
                              type="button"
                              className="btn-outline sm"
                              disabled={opsBusy || hub.conn !== 'ready'}
                              onClick={() => void handleRevokeSession(s.id)}
                            >
                              ตัดการเชื่อมต่อ
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>

            {isOwner && (
              <section className="surface-card">
                <div className="shift-head">
                  <div>
                    <h2>สำรองข้อมูลฐานข้อมูล (SQLite Backup)</h2>
                    <small className="muted">สำรองอัตโนมัติทุกชั่วโมง หรือกดสร้างและดาวน์โหลดไฟล์ได้ทันที</small>
                  </div>
                  <div className="printer-head-actions">
                    <button
                      type="button"
                      className="btn-outline sm"
                      disabled={opsBusy || hub.conn !== 'ready'}
                      onClick={fetchSystemStatus}
                    >
                      <IconRefresh size={14} />
                      <span>รีเฟรช</span>
                    </button>
                    <button
                      type="button"
                      className="btn-primary sm"
                      disabled={opsBusy || hub.conn !== 'ready'}
                      onClick={() => void handleCreateBackup()}
                    >
                      <IconPlus size={14} />
                      <span>สำรองข้อมูลทันที</span>
                    </button>
                  </div>
                </div>
                {(hub.systemStatus?.backups ?? []).length === 0 ? (
                  <p className="muted">ยังไม่มีไฟล์สำรองข้อมูล (กด &quot;สำรองข้อมูลทันที&quot; เพื่อสร้างไฟล์แรก)</p>
                ) : (
                  <div className="ops-list">
                    {(hub.systemStatus?.backups ?? []).map((b) => (
                      <div key={b.filename} className="ops-row">
                        <div className="ops-row-meta">
                          <strong>{b.filename}</strong>
                          <small className="muted">
                            ขนาด {formatBytes(b.size_bytes)} · สร้างเมื่อ {formatDateTimeTh(b.created_at)}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="btn-outline sm"
                          disabled={opsBusy}
                          onClick={() => void handleDownloadBackup(b.filename)}
                        >
                          <IconDownload size={14} />
                          <span>ดาวน์โหลด</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>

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
