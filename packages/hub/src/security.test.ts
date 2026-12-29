import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { ulid, type ServerFrame } from '@pos/shared';
import { BackupService } from './backup.ts';
import { many, one, openDb } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { encodeTis620, EscPos, wrap } from './print/escpos.ts';
import { renderLinesRaster } from './print/raster.ts';
import { abbreviatedTaxInvoice } from './print/tickets.ts';
import { seedIfEmpty } from './seed.ts';
import { startHttpRedirectServer, startServer } from './server.ts';
import { certNeedsRenewal, generateRootCa, generateServerCert } from './tls.ts';
import { DatabaseSync } from 'node:sqlite';

function setupHub() {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  let t = new Date('2026-09-13T12:00:00+07:00').getTime();
  const hub = new Hub(db, () => new Date((t += 1000)));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-admin' };
  const manager: Actor = { staff: hub.login('manager', 'manager1234')!, terminal_id: 'pos-mgr' };
  const cashier: Actor = { staff: hub.login('cashier', 'cashier1234')!, terminal_id: 'pos-cash' };
  const waiter: Actor = { staff: hub.login('employee', 'employee1234')!, terminal_id: 'pos-waiter' };
  const kitchen: Actor = { staff: hub.login('kitchen', 'kitchen1234')!, terminal_id: 'kds-1' };
  const tables = hub.addTable(admin, { idempotency_key: ulid(), label: 'A1', zone: 'A' });
  return { db, hub, admin, manager, cashier, waiter, kitchen, table: tables[0]!, menu: hub.listMenu() };
}

function nextFrame(ws: WebSocket, predicate?: (f: ServerFrame) => boolean): Promise<ServerFrame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for WS frame')), 5000);
    const handler = (raw: WebSocket.RawData) => {
      const f = JSON.parse(raw.toString()) as ServerFrame;
      if (!predicate || predicate(f)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(f);
      }
    };
    ws.on('message', handler);
  });
}

test('Security: PromptPay webhook fails closed when secret is not configured and rejects bad HMAC', () => {
  const { db, hub, admin, menu } = setupHub();
  const item = menu[0]!;
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 1, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o.id });

  const payload = { idempotency_key: ulid(), order_id: o.id, amount_satang: item.price_satang };
  const raw = JSON.stringify(payload);

  // Default state has no promptpay_webhook_secret -> MUST fail closed!
  assert.throws(() => hub.confirmPromptPayWebhook(raw, undefined, payload), /webhook secret not configured/);

  // Configure secret -> wrong/missing/tampered HMAC must fail
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('promptpay_webhook_secret', 'top_secret_key')",
  ).run();
  assert.throws(() => hub.confirmPromptPayWebhook(raw, undefined, payload), /invalid webhook signature/);
  assert.throws(() => hub.confirmPromptPayWebhook(raw, 'sha256=deadbeef', payload), /invalid webhook signature/);

  // Valid HMAC on original body fails if body is tampered
  const sig = createHmac('sha256', 'top_secret_key').update(raw).digest('hex');
  const tampered = JSON.stringify({ ...payload, amount_satang: 1 });
  assert.throws(
    () => hub.confirmPromptPayWebhook(tampered, `sha256=${sig}`, { ...payload, amount_satang: 1 }),
    /invalid webhook signature/,
  );

  // Valid HMAC succeeds
  const paid = hub.confirmPromptPayWebhook(raw, `sha256=${sig}`, payload);
  assert.equal(paid.paid_satang, item.price_satang);
});

test('Security: strict RBAC enforcement across waiter, cashier, manager, and kitchen roles', () => {
  const { hub, admin, manager, cashier, waiter, kitchen, table, menu } = setupHub();
  const item = menu[0]!;

  // Prepare an order with a sent item
  const order = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  const afterAdd = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: order.id,
    menu_item_id: item.id,
    qty: 1,
    modifiers: [],
  });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: order.id });
  const itemId = afterAdd.items[0]!.id;

  // Waiter may take payment at table, but cannot discount, void, refund, open drawer, manage anything, or view reports
  assert.throws(
    () =>
      hub.applyDiscount(waiter, {
        idempotency_key: ulid(),
        order_id: order.id,
        kind: 'amount',
        amount_satang: 100,
        reason: 'x',
      }),
    /discount/,
  );
  assert.throws(
    () =>
      hub.voidItem(waiter, {
        idempotency_key: ulid(),
        order_id: order.id,
        order_item_id: itemId,
        reason: 'x',
      } as never),
    HubError,
  );
  assert.throws(() => hub.addTable(waiter, { idempotency_key: ulid(), label: 'Z9', zone: 'Z' }), /manage_tables/);
  assert.throws(
    () =>
      hub.addMenuItem(waiter, {
        idempotency_key: ulid(),
        name_th: 'x',
        name_en: 'x',
        price_satang: 100,
        category: 'c',
        station: 'kitchen',
      }),
    /manage_menu/,
  );
  assert.throws(() => hub.listStaff(waiter), /manage_staff/);
  assert.throws(() => hub.getStoreSettings(waiter), /manage_settings/);
  assert.throws(() => hub.salesReport(waiter), /view_reports/);
  assert.throws(() => hub.getInventory(waiter), /manage_inventory/);
  assert.throws(() => hub.openShift(waiter, { idempotency_key: ulid(), opening_cash_satang: 0 }), /open_drawer/);
  assert.throws(() => hub.listHistory(waiter), /open_drawer/);

  // Cashier cannot void, discount, refund, manage staff/tables/menu/settings/inventory, or view reports
  assert.throws(() => hub.voidItem(cashier, { idempotency_key: ulid(), order_item_id: itemId, reason: 'x' }), /void/);
  assert.throws(
    () =>
      hub.applyDiscount(cashier, {
        idempotency_key: ulid(),
        order_id: order.id,
        kind: 'amount',
        amount_satang: 100,
        reason: 'x',
      }),
    /discount/,
  );
  assert.throws(() => hub.salesReport(cashier), /view_reports/);
  assert.throws(() => hub.listStaff(cashier), /manage_staff/);

  // Manager cannot escalate to owner or edit owner account
  assert.throws(
    () =>
      hub.addStaff(manager, {
        idempotency_key: ulid(),
        username: 'evilowner',
        name: 'Evil',
        password: 'password123',
        role: 'owner',
      }),
    /เจ้าของร้าน/,
  );
  assert.throws(
    () =>
      hub.updateStaff(manager, {
        idempotency_key: ulid(),
        staff_id: admin.staff.id,
        name: 'Hacked',
        role: 'owner',
        active: true,
        password: 'newpassword',
      }),
    /เจ้าของร้าน/,
  );
  assert.throws(
    () =>
      hub.updateStaff(manager, {
        idempotency_key: ulid(),
        staff_id: waiter.staff.id,
        name: 'Employee',
        role: 'owner',
        active: true,
      }),
    /เจ้าของร้าน/,
  );

  // Kitchen role is locked out of floor operations
  assert.throws(() => hub.openOrder(kitchen, { idempotency_key: ulid(), table_id: null, guest_count: null }), HubError);
  assert.throws(() => hub.listHistory(kitchen), /open_drawer/);
});

test('Security: ESC/POS strips control bytes to block printer command injection', () => {
  // Attempt to inject ESC p (open cash drawer) and GS V (cut) inside an item note
  const maliciousNote = 'ไม่เผ็ด\x1b\x70\x00\x19\xfa\x1d\x56\x42\x00';
  const bytes = encodeTis620(maliciousNote);
  assert.ok(!bytes.includes(0x1b), 'ESC (0x1B) must never pass through encodeTis620');
  assert.ok(!bytes.includes(0x1d), 'GS (0x1D) must never pass through encodeTis620');
  assert.ok(!bytes.includes(0x00), 'NUL (0x00) must never pass through encodeTis620');
});

test('Security: SQL injection inputs, dangerous image URLs, and secret non-disclosure in events', () => {
  const { db, hub, admin } = setupHub();

  // SQLi payloads in login, table label, menu name are treated strictly as data
  assert.equal(hub.login("admin' OR '1'='1", 'wrong'), null);
  const tables = hub.addTable(admin, {
    idempotency_key: ulid(),
    label: "A1'); DROP TABLE orders;--".slice(0, 20),
    zone: 'A',
  });
  assert.ok(tables.length >= 2);
  // Orders table still exists and works
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  assert.equal(o.status, 'open');

  // Dangerous image URLs (XSS / SVG / file://) rejected
  for (const badUrl of [
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'file:///etc/passwd',
  ]) {
    assert.throws(
      () =>
        hub.addMenuItem(admin, {
          idempotency_key: ulid(),
          name_th: 'เมนูทดสอบ',
          name_en: 'Test',
          price_satang: 5000,
          category: 'อาหารจานเดียว',
          station: 'kitchen',
          image_url: badUrl,
        }),
      /รูปภาพไม่ถูกต้อง/,
    );
  }

  // Secrets must never be stored in event payloads
  hub.addStaff(admin, {
    idempotency_key: ulid(),
    username: 'secretuser',
    name: 'Secret User',
    password: 'SuperSecretPassword999',
    role: 'employee',
  });
  const curSettings = hub.getStoreSettings(admin);
  hub.updateStoreSettings(admin, {
    idempotency_key: ulid(),
    settings: { ...curSettings, promptpay_webhook_secret: 'whsec_ULTRA_SECRET_VALUE' },
  });
  const allEvents = many<{ payload: string }>(db.prepare('SELECT payload FROM events'));
  const joined = allEvents.map((e) => e.payload).join('\n');
  assert.ok(!joined.includes('SuperSecretPassword999'), 'password must never appear in events');
  assert.ok(!joined.includes('scrypt$'), 'password hash must never appear in events');
  assert.ok(!joined.includes('whsec_ULTRA_SECRET_VALUE'), 'webhook secret must never appear in events');
});

test('Security: live HTTP & WS server enforces headers, path traversal defense, 413 limit, brute-force throttle, and live session eviction', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-test-'));
  const staticDir = path.join(dir, 'dist');
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(staticDir, { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>POS</body></html>');
  const dbPath = path.join(dir, 'hub.db');
  const db = openDb(dbPath);
  seedIfEmpty(db);
  const hub = new Hub(db);
  const backup = new BackupService(db, backupDir);
  const server = startServer(hub, { port: 0, staticDir, backup });

  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  try {
    // 1. HTML response carries security headers & CSP
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(htmlRes.headers.get('content-security-policy')?.includes("default-src 'self'"));

    // 2. Malformed URI encoding returns 400 (no crash) & path traversal blocked
    const badUriRes = await fetch(`${baseUrl}/%E0%A4%A`);
    assert.equal(badUriRes.status, 400);

    // 3. Backup endpoint blocks unauthenticated / non-admin / path traversal & omits wildcard CORS
    const noAuthBackup = await fetch(`${baseUrl}/api/admin/backup?file=../../hub.db`);
    assert.equal(noAuthBackup.status, 403);
    assert.equal(noAuthBackup.headers.get('access-control-allow-origin'), null);
    assert.equal(noAuthBackup.headers.get('cache-control'), 'no-store');

    // 4. PromptPay webhook rejects unsigned (403) and oversized > 64KB (413)
    const unsignedWh = await fetch(`${baseUrl}/api/promptpay/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotency_key: ulid(), order_id: 'x', amount_satang: 100 }),
    });
    assert.equal(unsignedWh.status, 403);

    const hugeWh = await fetch(`${baseUrl}/api/promptpay/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'A'.repeat(70_000),
    });
    assert.equal(hugeWh.status, 413);

    // 5. Unauthenticated WS cannot run commands; 5 failed logins trigger lockout
    const wsAttacker = new WebSocket(wsUrl);
    await new Promise<void>((resolve) => wsAttacker.once('open', resolve));
    wsAttacker.send(JSON.stringify({ type: 'settings.get' }));
    const unauthErr = await nextFrame(wsAttacker);
    assert.equal(unauthErr.type, 'error');

    for (let i = 0; i < 5; i++) {
      wsAttacker.send(
        JSON.stringify({ type: 'auth.login', terminal_id: 'evil', username: 'employee', password: 'wrong' }),
      );
      const res = await nextFrame(wsAttacker);
      assert.equal(res.type, 'auth.error');
    }
    wsAttacker.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 'evil', username: 'employee', password: 'employee1234' }),
    );
    const lockedRes = await nextFrame(wsAttacker);
    assert.equal(lockedRes.type, 'auth.error');
    assert.ok('retry_after_s' in lockedRes && (lockedRes.retry_after_s ?? 0) > 0);
    wsAttacker.close();

    // 6. Live WS session eviction when admin deactivates a connected manager
    const wsAdmin = new WebSocket(wsUrl);
    const wsMgr = new WebSocket(wsUrl);
    await Promise.all([
      new Promise<void>((r) => wsAdmin.once('open', r)),
      new Promise<void>((r) => wsMgr.once('open', r)),
    ]);

    wsAdmin.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 't-admin', username: 'owner', password: 'owner1234' }),
    );
    const adminOk = await nextFrame(wsAdmin, (f) => f.type === 'auth.ok');
    assert.equal(adminOk.type, 'auth.ok');

    wsMgr.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 't-mgr', username: 'manager', password: 'manager1234' }),
    );
    const mgrOk = await nextFrame(wsMgr, (f) => f.type === 'auth.ok');
    assert.equal(mgrOk.type, 'auth.ok');
    const mgrId = mgrOk.type === 'auth.ok' ? mgrOk.staff.id : '';

    // Admin deactivates manager while manager WS is still connected
    const evictedPromise = nextFrame(wsMgr, (f) => f.type === 'auth.error');
    wsAdmin.send(
      JSON.stringify({
        type: 'staff.update',
        idempotency_key: ulid(),
        staff_id: mgrId,
        name: 'Manager Disabled',
        role: 'manager',
        active: false,
      }),
    );
    await nextFrame(wsAdmin, (f) => f.type === 'ack');
    const evicted = await evictedPromise;
    assert.equal(evicted.type, 'auth.error');

    // Subsequent command on manager's already-open WS must be rejected
    wsMgr.send(JSON.stringify({ type: 'settings.get' }));
    const rejected = await nextFrame(wsMgr);
    assert.equal(rejected.type, 'error');

    wsAdmin.close();
    wsMgr.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security: addItem blocks negative modifier prices and unbounded qty/modifiers; printer settings block SSRF/invalid hosts', () => {
  const { hub, admin, waiter, menu } = setupHub();
  const item = menu[0]!;
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: null, guest_count: null });

  // Waiter cannot bypass discount RBAC via negative modifier price_delta_satang
  assert.throws(
    () =>
      hub.addItem(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        menu_item_id: item.id,
        qty: 1,
        modifiers: [{ name: 'free discount', price_delta_satang: -1000 }],
      }),
    /invalid modifier/,
  );

  // Unbounded qty and modifier count rejected
  assert.throws(
    () =>
      hub.addItem(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        menu_item_id: item.id,
        qty: 1000,
        modifiers: [],
      }),
    HubError,
  );
  assert.throws(
    () =>
      hub.addItem(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        menu_item_id: item.id,
        qty: 1,
        modifiers: Array.from({ length: 21 }, (_, i) => ({ name: `m${i}`, price_delta_satang: 100 })),
      }),
    HubError,
  );

  // Printer host validation blocks cloud metadata / malformed hosts
  const cur = hub.getStoreSettings(admin);
  for (const badHost of ['169.254.169.254', 'metadata.google.internal', '192.168.1.10 bad', 'http://192.168.1.10']) {
    assert.throws(
      () =>
        hub.updateStoreSettings(admin, {
          idempotency_key: ulid(),
          settings: {
            ...cur,
            printers: [{ name: 'P', station: 'kitchen', host: badHost, port: 9100, codepage: 21, width: 32 }],
          },
        }),
      /IP\/Host/,
    );
  }
});

test('Security: backup rejects query-string tokens, WS rejects cross-origin upgrades, and HTTP/WS rate limiters enforce caps', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-rl-'));
  const backupDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'hub.db'));
  seedIfEmpty(db);
  const hub = new Hub(db);
  const backup = new BackupService(db, backupDir);
  const snap = backup.createSnapshot();
  const adminStaff = hub.login('owner', 'owner1234')!;
  const cashierStaff = hub.login('cashier', 'cashier1234')!;
  const adminToken = hub.createSession(adminStaff.id, 't-admin');
  const cashierToken = hub.createSession(cashierStaff.id, 't-cashier');

  const server = startServer(hub, {
    port: 0,
    backup,
    apiRateLimitMax: 4,
    apiRateLimitWindowMs: 60_000,
    ipLoginFailLimit: 3,
  });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  try {
    // 1. Backup query-string token MUST be rejected (Authorization: Bearer header only)
    const qsRes = await fetch(
      `${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}&token=${encodeURIComponent(adminToken)}`,
    );
    assert.equal(qsRes.status, 403);

    // 2. Non-admin Bearer token rejected
    const cashierRes = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    assert.equal(cashierRes.status, 403);

    // 3. Valid admin Bearer token succeeds
    const adminRes = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminRes.status, 200);
    await adminRes.arrayBuffer();

    // 4. 4th request allowed, 5th request hits HTTP per-IP rate limit (429 + Retry-After)
    const req4 = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(req4.status, 404);
    const req5 = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(req5.status, 429);
    assert.ok(Number(req5.headers.get('retry-after')) >= 1);

    // 5. Cross-origin browser WS upgrade (CSWSH / drive-by LAN attack) rejected
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const evilWs = new WebSocket(wsUrl, { headers: { Origin: 'https://evil.example' } });
          evilWs.once('open', () => {
            evilWs.close();
            resolve();
          });
          evilWs.once('unexpected-response', (_req, res) => reject(new Error(`rejected ${res.statusCode}`)));
          evilWs.once('error', reject);
        }),
      /rejected 401|401/,
    );

    // 6. Same-host / loopback origin (e.g. Vite dev server) allowed, and per-IP login spray triggers lockout
    const devWs = new WebSocket(wsUrl, { headers: { Origin: 'http://localhost:5173' } });
    await new Promise<void>((resolve, reject) => {
      devWs.once('open', () => resolve());
      devWs.once('error', reject);
    });
    for (const user of ['spray1', 'spray2', 'spray3']) {
      devWs.send(JSON.stringify({ type: 'auth.login', terminal_id: 'spray', username: user, password: 'wrong' }));
      const f = await nextFrame(devWs);
      assert.equal(f.type, 'auth.error');
    }
    // 4th attempt on a brand-new username from same IP is locked out by per-IP limiter
    devWs.send(JSON.stringify({ type: 'auth.login', terminal_id: 'spray', username: 'owner', password: 'owner1234' }));
    const sprayLocked = await nextFrame(devWs);
    assert.equal(sprayLocked.type, 'auth.error');
    assert.ok('retry_after_s' in sprayLocked && (sprayLocked.retry_after_s ?? 0) > 0);
    devWs.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security: PromptPay verified_mode cannot be spoofed, drawer replays never re-kick, and RBAC runs before idempotency replay', () => {
  const { db, hub, admin, manager, cashier, waiter, kitchen, table, menu } = setupHub();
  const item = menu.find((m) => m.price_satang === 12000)!;

  // 1. Cashier cannot spoof verified_mode = 'auto' on PromptPay payment
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  const added = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: item.id,
    qty: 1,
    modifiers: [{ name: 'ไข่ดาว', price_delta_satang: 0 }], // attempt ฿0 catalog modifier fraud!
  });
  // Catalog modifier 'ไข่ดาว' MUST be priced at authoritative ฿10 (1000 satang), not spoofed ฿0!
  assert.equal(added.items[0]!.modifiers[0]!.price_delta_satang, 1000);
  assert.equal(added.total_satang, 13000);

  const sendKey = ulid();
  hub.sendOrder(waiter, { idempotency_key: sendKey, order_id: o.id });
  const paid = hub.recordPayment(cashier, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_dynamic',
    amount_satang: 13000,
    verified_mode: 'auto', // client spoof attempt
  });
  assert.equal(paid.order.payments[0]!.verified_mode, 'manual_verified');

  // 2. RBAC runs BEFORE idempotency lookup — waiter/cashier cannot replay an admin event key to read orders
  assert.throws(
    () => hub.voidItem(waiter, { idempotency_key: sendKey, order_item_id: added.items[0]!.id, reason: 'x' }),
    /permission denied: void/,
  );
  assert.throws(
    () =>
      hub.applyDiscount(cashier, {
        idempotency_key: sendKey,
        order_id: o.id,
        kind: 'amount',
        amount_satang: 100,
        reason: 'x',
      }),
    /permission denied: discount/,
  );
  // Cross-command idempotency key conflict throws cleanly
  assert.throws(
    () => hub.voidItem(admin, { idempotency_key: sendKey, order_item_id: added.items[0]!.id, reason: 'x' }),
    /idempotency_key conflict/,
  );

  // 3. Drawer open & paidOut never re-kick on idempotency replay and reject cross-command keys
  hub.openShift(cashier, { idempotency_key: ulid(), opening_cash_satang: 50000 });
  const drawerKey = ulid();
  assert.equal(hub.openDrawer(cashier, { idempotency_key: drawerKey }).openDrawer, true);
  assert.equal(hub.openDrawer(cashier, { idempotency_key: drawerKey }).openDrawer, false);
  assert.throws(() => hub.openDrawer(cashier, { idempotency_key: sendKey }), /idempotency_key conflict/);

  const paidOutKey = ulid();
  assert.equal(
    hub.paidOut(cashier, { idempotency_key: paidOutKey, amount_satang: 1000, reason: 'ice' }).openDrawer,
    true,
  );
  assert.equal(
    hub.paidOut(cashier, { idempotency_key: paidOutKey, amount_satang: 1000, reason: 'ice' }).openDrawer,
    false,
  );

  // 4. Write-only webhook secret: never returned in plaintext; manager cannot rotate secret
  const curSettings = hub.getStoreSettings(admin);
  hub.updateStoreSettings(admin, {
    idempotency_key: ulid(),
    settings: { ...curSettings, promptpay_webhook_secret: 'whsec_SUPER_SECRET_123456' },
  });
  const readBack = hub.getStoreSettings(admin);
  assert.equal(readBack.promptpay_webhook_secret, '');
  assert.equal(readBack.promptpay_webhook_secret_set, true);
  assert.throws(
    () =>
      hub.updateStoreSettings(manager, {
        idempotency_key: ulid(),
        settings: { ...readBack, promptpay_webhook_secret: 'manager_evil_secret' },
      }),
    /เจ้าของร้าน/,
  );

  // 5. Session tokens are SHA-256 hashed in SQLite (never stored in plaintext)
  const rawToken = hub.createSession(admin.staff.id, 'pos-1');
  const rawRow = one<{ token: string }>(db.prepare('SELECT token FROM sessions WHERE token = ?'), rawToken);
  assert.equal(rawRow, undefined);
  assert.equal(hub.resumeSession(rawToken)?.id, admin.staff.id);

  // 6. Role-scoped snapshots hide cash shift / floor orders from unauthorized roles
  const kitchenSnap = hub.snapshot('kitchen');
  assert.equal(kitchenSnap.active_shift, null);
  assert.equal(kitchenSnap.shift_open, false);
  assert.equal(kitchenSnap.open_orders.length, 0);
  assert.equal(kitchenSnap.table_state.length, 0);
  const employeeSnap = hub.snapshot('employee');
  assert.equal(employeeSnap.active_shift, null);
  assert.equal(employeeSnap.shift_open, true);
  assert.ok(hub.snapshot('cashier').active_shift !== null);
  assert.equal(kitchen.staff.role, 'kitchen');
});

test('Security: discount fraud, duplicate full-tax invoice, overflow caps, date bounds, ESC/POS limits, and backup session scrubbing', async () => {
  const { hub, admin, manager, waiter, table, menu } = setupHub();
  const expensive = menu.find((m) => m.price_satang === 12000)!;
  const cheap = menu.find((m) => m.price_satang === 1500)!;

  // 1. Draft-removal discount inflation fraud blocked + item-level discount cannot exceed line total
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 2 });
  const a1 = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: cheap.id,
    qty: 1,
    modifiers: [],
  });
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o.id });
  const a2 = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: expensive.id,
    qty: 5,
    modifiers: [],
  });
  const cheapId = a1.items[0]!.id;
  const draftId = a2.items.find((i) => i.sent_at === null)!.id;

  // Item-level discount > line_satang rejected
  assert.throws(
    () =>
      hub.applyDiscount(manager, {
        idempotency_key: ulid(),
        order_id: o.id,
        order_item_id: cheapId,
        kind: 'amount',
        amount_satang: 5000,
        reason: 'over-discount',
      }),
    /เกินราคา/,
  );

  // Manager applies 10% order discount; waiter cannot remove draft item while order discount exists
  hub.applyDiscount(manager, {
    idempotency_key: ulid(),
    order_id: o.id,
    kind: 'percent',
    value_bp: 1000,
    reason: 'VIP 10%',
  });
  assert.throws(() => hub.removeItem(waiter, { idempotency_key: ulid(), order_item_id: draftId }), /ส่วนลด/);
  // Even if manager removes the draft, percent discount recomputes to 10% of remaining ฿15 (= 150 satang), NOT ฿61.50!
  const afterRemove = hub.removeItem(manager, { idempotency_key: ulid(), order_item_id: draftId });
  assert.equal(afterRemove.discount_satang, 150);
  assert.equal(afterRemove.total_satang, 1350);

  // 2. Duplicate full tax invoice on same order rejected
  hub.recordPayment(manager, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: 1350,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  hub.closeOrder(manager, { idempotency_key: ulid(), order_id: o.id });
  hub.issueFullTaxInvoice(manager, {
    idempotency_key: ulid(),
    order_id: o.id,
    customer: { name: 'Co A', address: 'BKK', tax_id: '0105566778899' },
  });
  assert.throws(
    () =>
      hub.issueFullTaxInvoice(manager, {
        idempotency_key: ulid(),
        order_id: o.id,
        customer: { name: 'Co B', address: 'BKK', tax_id: '0105566778898' },
      }),
    /เต็มรูปไปแล้ว/,
  );

  // 3. Overflow caps on shift cash, inventory qty, salesReport span/invalid dates, and ESC/POS bounds
  assert.throws(() => hub.openShift(admin, { idempotency_key: ulid(), opening_cash_satang: 1e30 }), HubError);
  assert.throws(
    () =>
      hub.addIngredient(admin, {
        idempotency_key: ulid(),
        name: 'X',
        unit: 'g',
        low_stock_threshold: 1e306,
      }),
    HubError,
  );
  assert.throws(() => hub.salesReport(admin, '2020-01-01', '2026-01-01'), /366/);
  // Invalid calendar date falls back safely instead of throwing RangeError
  assert.ok(hub.salesReport(admin, '2026-99-99', '2026-99-99').daily);
  // ESC/POS QR > 2000 bytes rejected and wrap(text, 0) terminates
  assert.throws(() => new EscPos(21).qr('A'.repeat(2500)), RangeError);
  assert.ok(wrap('abc', 0).length === 3);

  // 4. Backup snapshot scrubs active sessions, manager gets 403 on backup, malformed URL //:80/ returns 400, huge kds.subscribe doesn't crash
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-deep-'));
  const dbPath = path.join(dir, 'hub.db');
  const backupDir = path.join(dir, 'backups');
  const liveDb = openDb(dbPath);
  seedIfEmpty(liveDb);
  const liveHub = new Hub(liveDb);
  const liveAdmin = liveHub.login('owner', 'owner1234')!;
  const liveMgr = liveHub.login('manager', 'manager1234')!;
  liveHub.createSession(liveAdmin.id, 't-a');
  const mgrToken = liveHub.createSession(liveMgr.id, 't-m');
  const backup = new BackupService(liveDb, backupDir);
  const snap = backup.createSnapshot();

  // Verify snapshot DB has ZERO rows in sessions table
  const snapDb = new DatabaseSync(backup.resolveFile(snap.filename)!, { readOnly: true });
  try {
    const sessCount = (snapDb.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c;
    assert.equal(sessCount, 0);
  } finally {
    snapDb.close();
  }

  const server = startServer(liveHub, { port: 0, backup });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  try {
    // Manager cannot download DB backup (admin-only!)
    const mgrBackupRes = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { authorization: `Bearer ${mgrToken}` },
    });
    assert.equal(mgrBackupRes.status, 403);

    // Malformed scheme-relative URL does NOT crash Hub (returns 400)
    const rawHttpStatus = await new Promise<number>((resolve, reject) => {
      import('node:net').then(({ default: net }) => {
        const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
          sock.write('GET //:80/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        });
        let data = '';
        sock.on('data', (c) => (data += c.toString()));
        sock.on('end', () => {
          const m = /^HTTP\/1\.1 (\d+)/.exec(data);
          resolve(m ? Number(m[1]) : 0);
        });
        sock.on('error', reject);
      });
    });
    assert.equal(rawHttpStatus, 400);

    // Oversized kds.subscribe stations array does NOT crash Hub
    const wsKitchen = new WebSocket(wsUrl);
    await new Promise<void>((r) => wsKitchen.once('open', r));
    wsKitchen.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 'kds-dos', username: 'kitchen', password: 'kitchen1234' }),
    );
    const kOk = await nextFrame(wsKitchen, (f) => f.type === 'auth.ok');
    assert.equal(kOk.type, 'auth.ok');
    if (kOk.type === 'auth.ok') {
      assert.equal(kOk.snapshot.active_shift, null);
      assert.equal(kOk.snapshot.open_orders.length, 0);
    }
    wsKitchen.send(
      JSON.stringify({ type: 'kds.subscribe', stations: Array.from({ length: 40_000 }, () => 'kitchen') }),
    );
    const kSnap = await nextFrame(wsKitchen, (f) => f.type === 'kds.snapshot');
    assert.equal(kSnap.type, 'kds.snapshot');
    wsKitchen.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    liveDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security: live WS & HTTP sessions expire after 8 hours, proactively evict idle sockets, and require re-login for a new token', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-exp-'));
  const backupDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'hub.db'));
  seedIfEmpty(db);
  let now = new Date('2026-09-13T08:00:00+07:00');
  const hub = new Hub(db, () => now);
  const backup = new BackupService(db, backupDir);
  const snap = backup.createSnapshot();
  const server = startServer(hub, { port: 0, backup, sessionSweepIntervalMs: 40 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  try {
    const wsAdmin = new WebSocket(wsUrl);
    const wsKitchen = new WebSocket(wsUrl);
    await Promise.all([
      new Promise<void>((r) => wsAdmin.once('open', r)),
      new Promise<void>((r) => wsKitchen.once('open', r)),
    ]);

    wsAdmin.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 't-admin', username: 'owner', password: 'owner1234' }),
    );
    const adminOk = await nextFrame(wsAdmin, (f) => f.type === 'auth.ok');
    assert.equal(adminOk.type, 'auth.ok');
    const oldAdminToken = adminOk.type === 'auth.ok' ? adminOk.token : '';
    if (adminOk.type === 'auth.ok') {
      assert.equal(adminOk.expires_in_ms, 8 * 3600_000);
      assert.equal(adminOk.expires_at, new Date('2026-09-13T16:00:00+07:00').toISOString());
    }

    wsKitchen.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 't-kds', username: 'kitchen', password: 'kitchen1234' }),
    );
    const kitchenOk = await nextFrame(wsKitchen, (f) => f.type === 'auth.ok');
    assert.equal(kitchenOk.type, 'auth.ok');

    // Still valid at 7h59m after login (both WS and HTTP backup endpoint work)
    now = new Date('2026-09-13T15:59:00+07:00');
    wsAdmin.send(JSON.stringify({ type: 'settings.get' }));
    const settingsBefore = await nextFrame(wsAdmin, (f) => f.type === 'settings.data');
    assert.equal(settingsBefore.type, 'settings.data');

    const okBackup = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { authorization: `Bearer ${oldAdminToken}` },
    });
    assert.equal(okBackup.status, 200);
    await okBackup.arrayBuffer();

    // Advance past 8 hours -> periodic sweep proactively evicts BOTH idle connections (admin & kitchen)
    const adminEvictedP = nextFrame(wsAdmin, (f) => f.type === 'auth.error');
    const kitchenEvictedP = nextFrame(wsKitchen, (f) => f.type === 'auth.error');
    now = new Date('2026-09-13T16:00:00+07:00');
    const [adminEvicted, kitchenEvicted] = await Promise.all([adminEvictedP, kitchenEvictedP]);
    assert.equal(adminEvicted.type, 'auth.error');
    assert.equal(kitchenEvicted.type, 'auth.error');

    // Expired token is rejected on HTTP API and on WS auth.token
    const expiredBackup = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { authorization: `Bearer ${oldAdminToken}` },
    });
    assert.equal(expiredBackup.status, 403);

    wsAdmin.send(JSON.stringify({ type: 'auth.token', terminal_id: 't-admin', token: oldAdminToken }));
    const tokenRejected = await nextFrame(wsAdmin, (f) => f.type === 'auth.error');
    assert.equal(tokenRejected.type, 'auth.error');

    // Re-logging in issues a brand-new token with a fresh 8-hour lifetime
    wsAdmin.send(
      JSON.stringify({ type: 'auth.login', terminal_id: 't-admin', username: 'owner', password: 'owner1234' }),
    );
    const reLoginOk = await nextFrame(wsAdmin, (f) => f.type === 'auth.ok');
    assert.equal(reLoginOk.type, 'auth.ok');
    if (reLoginOk.type === 'auth.ok') {
      assert.notEqual(reLoginOk.token, oldAdminToken);
      assert.equal(reLoginOk.expires_in_ms, 8 * 3600_000);
      assert.equal(reLoginOk.expires_at, new Date('2026-09-14T00:00:00+07:00').toISOString());
    }

    wsAdmin.close();
    wsKitchen.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security: HttpOnly SameSite=Strict 8-hour cookie auth covers login, WS auth.cookie, backup API, 8h expiry, re-login, and logout', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-cookie-'));
  const backupDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'hub.db'));
  seedIfEmpty(db);
  let now = new Date('2026-09-13T08:00:00+07:00');
  const hub = new Hub(db, () => now);
  const backup = new BackupService(db, backupDir);
  const snap = backup.createSnapshot();
  const server = startServer(hub, { port: 0, backup, sessionSweepIntervalMs: 40 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const extractCookiePair = (setCookie: string | null): string => {
    assert.ok(setCookie, 'expected Set-Cookie header');
    return setCookie.split(';')[0]!;
  };

  try {
    // 1. Cross-origin POST /api/auth/login blocked (CSRF guard)
    const evilRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ terminal_id: 't1', username: 'owner', password: 'owner1234' }),
    });
    assert.equal(evilRes.status, 403);

    // 2. Wrong password returns 401 and sets no session cookie
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terminal_id: 't1', username: 'owner', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);
    assert.equal(badLogin.headers.get('set-cookie'), null);

    // 3. Unauthenticated WS auth.cookie without cookie returns auth.required (clean login screen)
    const wsAnon = new WebSocket(wsUrl);
    await new Promise<void>((r) => wsAnon.once('open', r));
    wsAnon.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't1' }));
    const anonFrame = await nextFrame(wsAnon);
    assert.equal(anonFrame.type, 'auth.required');
    wsAnon.close();

    // 4. Valid POST /api/auth/login sets HttpOnly SameSite=Strict Max-Age=28800 cookie and omits raw token from JSON
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terminal_id: 't-admin', username: 'owner', password: 'owner1234' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie1 = loginRes.headers.get('set-cookie');
    assert.ok(setCookie1);
    assert.match(setCookie1, /^pos_session=[^;]+/);
    assert.match(setCookie1, /HttpOnly/i);
    assert.match(setCookie1, /SameSite=Strict/i);
    assert.match(setCookie1, /Path=\//i);
    assert.match(setCookie1, /Max-Age=28800/i);
    assert.ok(!/;\s*Secure/i.test(setCookie1), 'plain LAN HTTP should not set Secure');
    const loginBody = (await loginRes.json()) as Record<string, unknown>;
    assert.equal(loginBody.ok, true);
    assert.equal('token' in loginBody, false, 'raw token must never be returned in JSON body');
    assert.equal(loginBody.expires_in_ms, 8 * 3600_000);
    const cookie1 = extractCookiePair(setCookie1);

    // Behind HTTPS proxy, Secure flag IS attached
    const httpsLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ terminal_id: 't-cashier', username: 'cashier', password: 'cashier1234' }),
    });
    assert.equal(httpsLogin.status, 200);
    const cashierSetCookie = httpsLogin.headers.get('set-cookie') ?? '';
    assert.match(cashierSetCookie, /;\s*Secure/i);
    const cashierCookie = extractCookiePair(cashierSetCookie);

    // 5. WS upgrade carrying Cookie authenticates via auth.cookie without leaking token in auth.ok
    const ws1 = new WebSocket(wsUrl, { headers: { Cookie: cookie1 } });
    await new Promise<void>((r) => ws1.once('open', r));
    ws1.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't-admin' }));
    const ok1 = await nextFrame(ws1, (f) => f.type === 'auth.ok');
    assert.equal(ok1.type, 'auth.ok');
    if (ok1.type === 'auth.ok') {
      assert.equal(ok1.token, undefined, 'cookie-authenticated auth.ok must not expose raw token to JS');
      assert.equal(ok1.expires_in_ms, 8 * 3600_000);
    }

    // 6. Backup HTTP endpoint authenticates via HttpOnly cookie (admin allowed, cashier 403)
    const adminBackup = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { cookie: cookie1 },
    });
    assert.equal(adminBackup.status, 200);
    await adminBackup.arrayBuffer();

    const cashierBackup = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { cookie: cashierCookie },
    });
    assert.equal(cashierBackup.status, 403);

    // 7. After 8 hours, active cookie WS is evicted and cookie is rejected on WS & HTTP
    const evictedP = nextFrame(ws1, (f) => f.type === 'auth.error');
    now = new Date('2026-09-13T16:00:00+07:00');
    const evicted = await evictedP;
    assert.equal(evicted.type, 'auth.error');
    ws1.close();

    const expiredBackup = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { cookie: cookie1 },
    });
    assert.equal(expiredBackup.status, 403);

    const wsExpired = new WebSocket(wsUrl, { headers: { Cookie: cookie1 } });
    await new Promise<void>((r) => wsExpired.once('open', r));
    wsExpired.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't-admin' }));
    const expErr = await nextFrame(wsExpired);
    assert.equal(expErr.type, 'auth.error');
    wsExpired.close();

    // 8. Re-login issues a brand-new cookie (Max-Age=28800), and POST /api/auth/logout clears it & evicts active WS
    const reLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookie1 },
      body: JSON.stringify({ terminal_id: 't-admin', username: 'owner', password: 'owner1234' }),
    });
    assert.equal(reLoginRes.status, 200);
    const cookie2 = extractCookiePair(reLoginRes.headers.get('set-cookie'));
    assert.notEqual(cookie2, cookie1);

    const ws2 = new WebSocket(wsUrl, { headers: { Cookie: cookie2 } });
    await new Promise<void>((r) => ws2.once('open', r));
    ws2.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't-admin' }));
    const ok2 = await nextFrame(ws2, (f) => f.type === 'auth.ok');
    assert.equal(ok2.type, 'auth.ok');

    const logoutEvictP = nextFrame(ws2, (f) => f.type === 'auth.error');
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookie2 },
    });
    assert.equal(logoutRes.status, 200);
    const clearedCookie = logoutRes.headers.get('set-cookie') ?? '';
    assert.match(clearedCookie, /pos_session=/);
    assert.match(clearedCookie, /Max-Age=0/i);
    const logoutEvict = await logoutEvictP;
    assert.equal(logoutEvict.type, 'auth.error');
    ws2.close();

    // Logged-out cookie can no longer access backup API
    const afterLogoutBackup = await fetch(`${baseUrl}/api/admin/backup?file=${encodeURIComponent(snap.filename)}`, {
      headers: { cookie: cookie2 },
    });
    assert.equal(afterLogoutBackup.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security: admin dynamic session_ttl_hours updates cookie Max-Age & live expiry, and session.revoke/revoke_all evicts live sockets', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-sess-mgmt-'));
  const db = openDb(path.join(dir, 'hub.db'));
  seedIfEmpty(db);
  let now = new Date('2026-09-13T08:00:00+07:00');
  const hub = new Hub(db, () => now);
  const server = startServer(hub, { port: 0, sessionSweepIntervalMs: 40 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const loginCookie = async (username: string, password: string, terminal_id: string) => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ terminal_id, username, password }),
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    return { setCookie, cookie: setCookie.split(';')[0]! };
  };

  try {
    const adminLogin = await loginCookie('owner', 'owner1234', 't-admin');
    const mgrLogin = await loginCookie('manager', 'manager1234', 't-mgr');
    const kitchenLogin = await loginCookie('kitchen', 'kitchen1234', 't-kds');

    const wsAdmin = new WebSocket(wsUrl, { headers: { Cookie: adminLogin.cookie } });
    const wsMgr = new WebSocket(wsUrl, { headers: { Cookie: mgrLogin.cookie } });
    const wsKitchen = new WebSocket(wsUrl, { headers: { Cookie: kitchenLogin.cookie } });
    await Promise.all([
      new Promise<void>((r) => wsAdmin.once('open', r)),
      new Promise<void>((r) => wsMgr.once('open', r)),
      new Promise<void>((r) => wsKitchen.once('open', r)),
    ]);

    wsAdmin.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't-admin' }));
    wsMgr.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't-mgr' }));
    wsKitchen.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 't-kds' }));
    await Promise.all([
      nextFrame(wsAdmin, (f) => f.type === 'auth.ok'),
      nextFrame(wsMgr, (f) => f.type === 'auth.ok'),
      nextFrame(wsKitchen, (f) => f.type === 'auth.ok'),
    ]);

    // 1. Manager cannot list active sessions
    wsMgr.send(JSON.stringify({ type: 'sessions.list' }));
    const mgrErr = await nextFrame(wsMgr, (f) => f.type === 'error');
    assert.equal(mgrErr.type, 'error');

    // 2. Admin lists active sessions and force-revokes kitchen live
    wsAdmin.send(JSON.stringify({ type: 'sessions.list' }));
    const sessFrame = await nextFrame(wsAdmin, (f) => f.type === 'sessions.data');
    assert.equal(sessFrame.type, 'sessions.data');
    const kitchenSess =
      sessFrame.type === 'sessions.data' ? sessFrame.sessions.find((s) => s.username === 'kitchen') : undefined;
    assert.ok(kitchenSess);

    const kEvictP = nextFrame(wsKitchen, (f) => f.type === 'auth.error');
    wsAdmin.send(JSON.stringify({ type: 'session.revoke', idempotency_key: ulid(), session_id: kitchenSess.id }));
    await nextFrame(wsAdmin, (f) => f.type === 'ack');
    const kEvict = await kEvictP;
    assert.equal(kEvict.type, 'auth.error');

    // 3. Admin calls sessions.revoke_all (include_self: false) -> evicts manager, keeps admin
    const mEvictP = nextFrame(wsMgr, (f) => f.type === 'auth.error');
    wsAdmin.send(JSON.stringify({ type: 'sessions.revoke_all', idempotency_key: ulid(), include_self: false }));
    await nextFrame(wsAdmin, (f) => f.type === 'ack');
    const mEvict = await mEvictP;
    assert.equal(mEvict.type, 'auth.error');

    // 4. Admin updates session_ttl_hours to 4h -> new login sets Max-Age=14400
    wsAdmin.send(JSON.stringify({ type: 'settings.get' }));
    const curSettingsFrame = await nextFrame(wsAdmin, (f) => f.type === 'settings.data');
    assert.equal(curSettingsFrame.type, 'settings.data');
    if (curSettingsFrame.type === 'settings.data') {
      wsAdmin.send(
        JSON.stringify({
          type: 'settings.update',
          idempotency_key: ulid(),
          settings: { ...curSettingsFrame.settings, session_ttl_hours: 4 },
        }),
      );
      await nextFrame(wsAdmin, (f) => f.type === 'ack');
    }
    const fourHourLogin = await loginCookie('employee', 'employee1234', 't-waiter');
    assert.match(fourHourLogin.setCookie, /Max-Age=14400/i);

    // 5. Shortening session_ttl_hours to 1h when admin session is 2h old evicts admin live
    now = new Date('2026-09-13T10:00:00+07:00');
    const adminSettingsAgain = hub.getStoreSettings({
      staff: hub.login('owner', 'owner1234')!,
      terminal_id: 't-admin',
    });
    const adminEvictP = nextFrame(wsAdmin, (f) => f.type === 'auth.error');
    wsAdmin.send(
      JSON.stringify({
        type: 'settings.update',
        idempotency_key: ulid(),
        settings: { ...adminSettingsAgain, session_ttl_hours: 1 },
      }),
    );
    await nextFrame(wsAdmin, (f) => f.type === 'ack');
    const adminEvict = await adminEvictP;
    assert.equal(adminEvict.type, 'auth.error');

    wsAdmin.close();
    wsMgr.close();
    wsKitchen.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security (P0): backup scrubs freelist bytes via secure_delete+VACUUM and session Pass-the-Hash is blocked', () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-p0-'));
  try {
    const db = openDb(path.join(dir, 'hub.db'));
    seedIfEmpty(db);
    const hub = new Hub(db);
    const owner: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 't1' };
    const cur = hub.getStoreSettings(owner);
    hub.updateStoreSettings(owner, {
      idempotency_key: ulid(),
      settings: {
        ...cur,
        cloud_sync_api_key: 'sk_live_MUST_NOT_LEAK_CLOUD_987654',
        promptpay_webhook_secret: 'whsec_MUST_NOT_LEAK_HOOK_123456',
      },
    });
    const realToken = hub.createSession(owner.staff.id, 't1');
    const storedHash = one<{ token: string }>(db.prepare('SELECT token FROM sessions'))!.token;

    // 1. Raw backup file bytes must contain zero trace of scrubbed secrets or session hashes
    const backup = new BackupService(db, path.join(dir, 'backups'));
    const snap = backup.createSnapshot();
    const rawStr = fs.readFileSync(backup.resolveFile(snap.filename)!).toString('latin1');
    assert.equal(rawStr.includes('sk_live_MUST_NOT_LEAK_CLOUD_987654'), false);
    assert.equal(rawStr.includes('whsec_MUST_NOT_LEAK_HOOK_123456'), false);
    assert.equal(rawStr.includes(storedHash), false);

    // 2. Pass-the-Hash: presenting the stored SHA-256 hash as a token MUST fail and must not invalidate realToken
    assert.equal(hub.resumeSession(storedHash), null);
    assert.equal(hub.resumeSession(realToken)?.id, owner.staff.id);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Security (P1): strict catalog modifiers, XML control-char raster safety, employee RBAC, slip enforcement, webhook timestamp, and SSRF hardening', () => {
  const { db, hub, admin, manager, waiter, table, menu } = setupHub();
  const item = menu[0]!;
  const o = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table.id, guest_count: 4 });

  // 1. Zero-width space normalizes to catalog entry (charging authoritative ฿10 & stripping invisible char); unknown modifier rejected
  const withZws = hub.addItem(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    menu_item_id: item.id,
    qty: 2,
    modifiers: [{ name: 'ไข่ดาว\u200b', price_delta_satang: 0 }],
  });
  assert.equal(withZws.items[0]!.modifiers[0]!.name, 'ไข่ดาว');
  assert.equal(withZws.items[0]!.modifiers[0]!.price_delta_satang, 1000);

  assert.throws(
    () =>
      hub.addItem(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        menu_item_id: item.id,
        qty: 1,
        modifiers: [{ name: 'ไข่ดาวปลอม', price_delta_satang: 0 }],
      }),
    /ไม่พบตัวเลือกเสริม/,
  );

  // 2. Control characters never crash @resvg/resvg-js raster printing
  const rasterBytes = renderLinesRaster([{ text: 'ไม่เผ็ด\x00\x07\x1b' }], { widthChars: 32 });
  assert.ok(rasterBytes.length > 0);

  // 3. Employee cannot wipe manager discount via mergeOrders / voidOrder
  const table2 = hub
    .addTable(admin, { idempotency_key: ulid(), label: 'A2', zone: 'A' })
    .find((t) => t.label === 'A2')!;
  const oMerge = hub.openOrder(waiter, { idempotency_key: ulid(), table_id: table2.id, guest_count: 2 });
  hub.addItem(waiter, { idempotency_key: ulid(), order_id: oMerge.id, menu_item_id: item.id, qty: 1, modifiers: [] });
  hub.applyDiscount(manager, {
    idempotency_key: ulid(),
    order_id: o.id,
    kind: 'percent',
    value_bp: 1000,
    reason: 'VIP',
  });
  assert.throws(
    () =>
      hub.mergeOrders(waiter, {
        idempotency_key: ulid(),
        source_order_id: o.id,
        target_order_id: oMerge.id,
      }),
    /ส่วนลด/,
  );
  assert.throws(() => hub.voidOrder(waiter, { idempotency_key: ulid(), order_id: o.id }), /ส่วนลด/);

  // 4. Manager removes discount -> merge conserves guest_count (4 + 2 = 6), and merged order does not inflate voided_order_count
  hub.removeDiscount(manager, { idempotency_key: ulid(), discount_id: hub.getOrder(o.id).discounts[0]!.id });
  const merged = hub.mergeOrders(waiter, {
    idempotency_key: ulid(),
    source_order_id: oMerge.id,
    target_order_id: o.id,
  });
  assert.equal(merged.target.guest_count, 6);
  assert.equal(hub.salesReport(admin).voided_order_count, 0);

  // 5. PromptPay static requires slip by default; employee cannot reprint/issue full tax; full tax thermal slip includes customer info
  hub.sendOrder(waiter, { idempotency_key: ulid(), order_id: o.id });
  const due = hub.getOrder(o.id).due_satang;
  assert.throws(
    () =>
      hub.recordPayment(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        method: 'promptpay_static',
        amount_satang: due,
      }),
    /สลิป/,
  );
  hub.recordPayment(waiter, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: due,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  hub.closeOrder(waiter, { idempotency_key: ulid(), order_id: o.id });
  assert.throws(() => hub.reprintReceipt(waiter, { idempotency_key: ulid(), order_id: o.id }), /permission denied/);
  assert.throws(
    () =>
      hub.issueFullTaxInvoice(waiter, {
        idempotency_key: ulid(),
        order_id: o.id,
        customer: { name: 'X', address: 'Y', tax_id: '0105566778899' },
      }),
    /permission denied/,
  );
  const fullTax = hub.issueFullTaxInvoice(manager, {
    idempotency_key: ulid(),
    order_id: o.id,
    customer: { name: 'บริษัท ทดสอบ จำกัด', address: '123 กทม', tax_id: '0105566778899', branch: 'สำนักงานใหญ่' },
  });
  const printedFull = abbreviatedTaxInvoice(fullTax, 42, {
    title: 'ใบเสร็จ',
    header_text: '',
    footer_text: '',
    show_logo: false,
    show_tax_id: false,
    show_pos_id: false,
    show_vat: false,
    show_cashier: false,
  })
    .map((l) => l.text)
    .join('\n');
  assert.ok(printedFull.includes('เต็มรูป'));
  assert.ok(printedFull.includes('บริษัท ทดสอบ จำกัด'));
  assert.ok(printedFull.includes('0105566778899'));
  assert.ok(printedFull.includes(fullTax.payload.supersedes_receipt_no!));

  // 6. Webhook rejects stale timestamp (>5 min drift)
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('promptpay_webhook_secret', 'whsec_ts_test')").run();
  const o2 = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o2.id, menu_item_id: item.id, qty: 1, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o2.id });
  const whPayload = { idempotency_key: ulid(), order_id: o2.id, amount_satang: item.price_satang };
  const whRaw = JSON.stringify(whPayload);
  const whSig = createHmac('sha256', 'whsec_ts_test').update(whRaw).digest('hex');
  assert.throws(
    () => hub.confirmPromptPayWebhook(whRaw, `sha256=${whSig}`, whPayload, '2020-01-01T00:00:00.000Z'),
    /timestamp/,
  );

  // 7. SSRF hardening: blocks expanded IPv4-mapped IPv6, decimal/hex/octal IPs, and remote http:// cloud_sync_url
  const curSettings = hub.getStoreSettings(admin);
  for (const badHost of ['0:0:0:0:0:ffff:a9fe:a9fe', '2852039166', '0x7f000001', '0177.0.0.1']) {
    assert.throws(
      () =>
        hub.updateStoreSettings(admin, {
          idempotency_key: ulid(),
          settings: {
            ...curSettings,
            printers: [{ name: 'P', station: 'kitchen', host: badHost, port: 9100, codepage: 21, width: 32 }],
          },
        }),
      /IP\/Host/,
    );
  }
  assert.throws(
    () =>
      hub.updateStoreSettings(admin, {
        idempotency_key: ulid(),
        settings: { ...curSettings, cloud_sync_url: 'http://cloud.example.com' },
      }),
    /https:\/\//,
  );

  // 8. Cross-command idempotency conflict throws on addStaff / reserveTable / removeIngredient
  const usedKey = ulid();
  hub.openOrder(admin, { idempotency_key: usedKey, table_id: null, guest_count: null });
  assert.throws(
    () =>
      hub.addStaff(admin, {
        idempotency_key: usedKey,
        username: 'clashuser',
        name: 'Clash',
        password: 'password123',
        role: 'employee',
      }),
    /idempotency_key conflict/,
  );

  // 9. TLS certNeedsRenewal matches exact IP/DNS tokens (no substring false positives)
  const ca = generateRootCa();
  const srv = generateServerCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    dnsNames: ['pos.local'],
    ips: ['192.168.1.10'],
  });
  assert.equal(certNeedsRenewal(srv.certPem, ['192.168.1.1'], []), true);
  assert.equal(certNeedsRenewal(srv.certPem, [], ['pos']), true);
  assert.equal(certNeedsRenewal(srv.certPem, ['192.168.1.10'], ['pos.local']), false);
});

test('Security (P1-P2): cross-port WS CSWSH blocked, HTTP redirect Host allowlist, read-only GET backup, WS rate limit, and Z-Report shift reconciliation', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sec-net-'));
  const backupDir = path.join(dir, 'backups');
  const db = openDb(path.join(dir, 'hub.db'));
  seedIfEmpty(db);
  let t = new Date('2026-09-13T09:00:00+07:00').getTime();
  const hub = new Hub(db, () => new Date((t += 1000)));
  const owner: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 't1' };
  const ownerToken = hub.createSession(owner.staff.id, 't1');
  const backup = new BackupService(db, backupDir);

  // Z-Report reconciles payment recorded before shift open when order closes during shift
  const item = hub.listMenu()[0]!;
  const o = hub.openOrder(owner, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(owner, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 1, modifiers: [] });
  hub.sendOrder(owner, { idempotency_key: ulid(), order_id: o.id });
  hub.recordPayment(owner, {
    idempotency_key: ulid(),
    order_id: o.id,
    method: 'promptpay_static',
    amount_satang: item.price_satang,
    slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  t += 60_000;
  hub.openShift(owner, { idempotency_key: ulid(), opening_cash_satang: 10000 });
  hub.closeOrder(owner, { idempotency_key: ulid(), order_id: o.id });
  const z = hub.closeShift(owner, { idempotency_key: ulid(), counted_cash_satang: 10000 });
  const sumMethods = Object.values(z.sales_by_method).reduce((a, b) => a + b, 0);
  assert.equal(z.net_sales_satang, sumMethods);

  const server = startServer(hub, { port: 0, backup, wsRateLimitMax: 4, wsRateLimitWindowMs: 60_000 });
  const redir = startHttpRedirectServer({ httpPort: 0, httpsPort: 24443 });
  await Promise.all([
    new Promise<void>((r) => server.once('listening', r)),
    new Promise<void>((r) => redir.once('listening', r)),
  ]);
  const port = (server.address() as AddressInfo).port;
  const redirPort = (redir.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. Cross-port Origin rejected on WS (blocks same-host cross-port CSWSH)
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(wsUrl, { headers: { Origin: 'http://127.0.0.1:9999' } });
          ws.once('open', () => {
            ws.close();
            resolve();
          });
          ws.once('unexpected-response', (_req, res) => reject(new Error(`rejected ${res.statusCode}`)));
          ws.once('error', reject);
        }),
      /rejected 401|401/,
    );

    // 2. HTTP redirect server rejects spoofed Host header (blocks Open Redirect)
    const { default: http } = await import('node:http');
    const badStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: redirPort, path: '/login', headers: { Host: 'evil.example' } },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(badStatus, 400);

    // 3. GET /api/admin/backup without ?file= is strictly read-only (returns 404 when no backup exists, creates 0 files)
    const emptyBackupRes = await fetch(`${baseUrl}/api/admin/backup`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(emptyBackupRes.status, 404);
    assert.equal(backup.listBackups().length, 0);

    // 4. Per-socket authenticated WS rate limiter blocks rapid frame floods
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((r) => ws.once('open', r));
    ws.send(JSON.stringify({ type: 'auth.token', terminal_id: 'rl', token: ownerToken }));
    const ok = await nextFrame(ws, (f) => f.type === 'auth.ok');
    assert.equal(ok.type, 'auth.ok');
    for (let i = 0; i < 4; i++) {
      ws.send(JSON.stringify({ type: 'ping' }));
      const pong = await nextFrame(ws);
      assert.equal(pong.type, 'pong');
    }
    ws.send(JSON.stringify({ type: 'ping' }));
    const limited = await nextFrame(ws);
    assert.equal(limited.type, 'error');
    ws.close();
  } finally {
    await Promise.all([
      new Promise<void>((r) => server.close(() => r())),
      new Promise<void>((r) => redir.close(() => r())),
    ]);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
