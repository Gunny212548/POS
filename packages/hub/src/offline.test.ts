import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { ulid, type ServerFrame } from '@pos/shared';
import {
  applyOfflineQueueToSnapshot,
  cancelLocalOrder,
  clearFailedOfflineQueue,
  clearOfflineQueue,
  clearOfflineSnapshot,
  enqueueOffline,
  loadFailedOfflineQueue,
  loadOfflineQueue,
  loadOfflineSnapshot,
  recordFailedOffline,
  removeFailedOffline,
  saveOfflineSnapshot,
  type OfflineSnapshotCache,
} from '../../pos/src/offline-queue.ts';
import { openDb } from './db.ts';
import { Hub, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';
import { startServer } from './server.ts';

function nextFrame(ws: WebSocket, predicate: (f: ServerFrame) => boolean): Promise<ServerFrame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for WS frame')), 5000);
    const onMsg = (raw: Buffer) => {
      const frame = JSON.parse(raw.toString()) as ServerFrame;
      if (predicate(frame)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(frame);
      }
    };
    ws.on('message', onMsg);
  });
}

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mock = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
  };
  const prev = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mock;
  return () => {
    (globalThis as { localStorage?: unknown }).localStorage = prev;
  };
}

test('Hub WS answers authenticated ping with pong and exposes VAT/service rates in storeInfo for offline math', async () => {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date('2026-09-13T12:00:00+07:00'));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
  const cur = hub.getStoreSettings(admin);
  hub.updateStoreSettings(admin, {
    idempotency_key: ulid(),
    settings: { ...cur, vat_rate_bp: 700, service_charge_rate_bp: 1000 },
  });

  const info = hub.storeInfo();
  assert.equal(info.vat_rate_bp, 700);
  assert.equal(info.service_charge_rate_bp, 1000);

  const server = startServer(hub, { port: 0, wsHeartbeatMs: 60_000 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise<void>((r) => ws.once('open', () => r()));

  try {
    // Unauthenticated ping is rejected
    ws.send(JSON.stringify({ type: 'ping' }));
    const err = await nextFrame(ws, (f) => f.type === 'error');
    assert.equal(err.type, 'error');

    // Authenticated ping receives pong with server_time
    const token = hub.createSession(admin.staff.id, 't-ping');
    ws.send(JSON.stringify({ type: 'auth.token', token, terminal_id: 't-ping' }));
    const authOk = await nextFrame(ws, (f) => f.type === 'auth.ok');
    assert.equal(authOk.type, 'auth.ok');
    assert.equal(authOk.snapshot.store_info.vat_rate_bp, 700);
    assert.equal(authOk.snapshot.store_info.service_charge_rate_bp, 1000);

    ws.send(JSON.stringify({ type: 'ping' }));
    const pong = await nextFrame(ws, (f) => f.type === 'pong');
    assert.equal(pong.type, 'pong');
    assert.equal(pong.server_time, '2026-09-13T05:00:00.000Z');
  } finally {
    ws.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('Offline snapshot cache survives reload, applies queued commands accurately, cancels local orders, and preserves failed entries', () => {
  const restore = installMemoryLocalStorage();
  try {
    clearOfflineQueue();
    clearFailedOfflineQueue();
    clearOfflineSnapshot();

    const nowMs = Date.parse('2026-09-13T12:00:00+07:00');
    const snap: OfflineSnapshotCache = {
      version: 1,
      saved_at: new Date(nowMs).toISOString(),
      expires_at_ms: nowMs + 3600_000,
      staff: { id: 'staff-1', username: 'employee', name: 'พนักงาน', role: 'employee' },
      storeInfo: {
        store_name: 'ร้านทดสอบ',
        tax_id: '0105500000000',
        pos_machine_code: 'E01',
        promptpay_id: '0812345678',
        vat_rate_bp: 700,
        service_charge_rate_bp: 1000,
      },
      categories: [{ id: 'cat-1', name: 'อาหารจานเดียว', sort_order: 1 }],
      menu: [
        {
          id: 'menu-1',
          name_th: 'ข้าวผัด',
          name_en: 'Fried Rice',
          price_satang: 10000,
          category: 'อาหารจานเดียว',
          station: 'kitchen',
        },
      ],
      modifiers: [],
      availability: {},
      tables: [{ id: 'tbl-1', label: 'A1', zone: 'ในร้าน' }],
      tableState: { 'tbl-1': { table_id: 'tbl-1', status: 'free', order_id: null } },
      orders: {},
      activeShift: null,
    };

    saveOfflineSnapshot(snap);
    // Valid before expiry
    const loaded = loadOfflineSnapshot(nowMs + 1000);
    assert.ok(loaded);
    assert.equal(loaded.staff.username, 'employee');

    // Queue offline order -> add item -> set guests -> send
    const k1 = ulid();
    const k2 = ulid();
    const k3 = ulid();
    const k4 = ulid();
    const tempOrderId = 'local-ord-1';
    const tempItemId = 'local-item-1';
    enqueueOffline({
      idempotency_key: k1,
      staff_id: 'staff-1',
      temp_order_id: tempOrderId,
      frame: { type: 'order.open', idempotency_key: k1, table_id: 'tbl-1', guest_count: 2 },
      queued_at: '2026-09-13T05:01:00.000Z',
    });
    enqueueOffline({
      idempotency_key: k2,
      staff_id: 'staff-1',
      temp_item_id: tempItemId,
      frame: {
        type: 'item.add',
        idempotency_key: k2,
        order_id: tempOrderId,
        menu_item_id: 'menu-1',
        qty: 2,
        modifiers: [{ name: 'ไข่ดาว', price_delta_satang: 1000 }],
      },
      queued_at: '2026-09-13T05:01:05.000Z',
    });
    enqueueOffline({
      idempotency_key: k3,
      staff_id: 'staff-1',
      frame: { type: 'order.set_guests', idempotency_key: k3, order_id: tempOrderId, guest_count: 3 },
      queued_at: '2026-09-13T05:01:10.000Z',
    });
    enqueueOffline({
      idempotency_key: k4,
      staff_id: 'staff-1',
      frame: { type: 'order.send', idempotency_key: k4, order_id: tempOrderId },
      queued_at: '2026-09-13T05:01:15.000Z',
    });

    const hydrated = applyOfflineQueueToSnapshot(loaded, loadOfflineQueue());
    assert.equal(hydrated.tableState['tbl-1']?.status, 'seated');
    assert.equal(hydrated.tableState['tbl-1']?.order_id, tempOrderId);
    const ord = hydrated.orders[tempOrderId]!;
    assert.ok(ord);
    assert.equal(ord.guest_count, 3);
    assert.equal(ord.items.length, 1);
    assert.equal(ord.items[0]!.sent_at, '2026-09-13T05:01:15.000Z');
    // 2 * (10000 + 1000) = 22000 subtotal + 10% service charge (2200) = 24200 total
    assert.equal(ord.subtotal_satang, 22000);
    assert.equal(ord.service_charge_satang, 2200);
    assert.equal(ord.total_satang, 24200);

    // Record a failed replay entry and verify it is preserved until dismissed
    const failed = recordFailedOffline(loadOfflineQueue()[0]!, 'โต๊ะนี้มีลูกค้าแล้ว');
    assert.equal(failed.length, 1);
    assert.equal(loadFailedOfflineQueue()[0]!.error_message, 'โต๊ะนี้มีลูกค้าแล้ว');
    removeFailedOffline(k1);
    assert.equal(loadFailedOfflineQueue().length, 0);

    // Cancelling the local order removes all 4 dependent queued entries cleanly
    const res = cancelLocalOrder(tempOrderId);
    assert.equal(res.cancelled, true);
    assert.equal(res.queue.length, 0);

    // Snapshot expires strictly at expires_at_ms
    assert.equal(loadOfflineSnapshot(nowMs + 3600_000), null);
  } finally {
    restore();
  }
});
