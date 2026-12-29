import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { ulid, type ServerFrame, type SyncEventsBatchRequest } from '@pos/shared';
import { BackupService } from './backup.ts';
import { many, openDb } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';
import { startServer } from './server.ts';
import { SyncWorker } from './sync.ts';

function setup() {
  let t = new Date('2026-09-13T12:00:00+07:00').getTime();
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date((t += 1000)));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
  const manager: Actor = { staff: hub.login('manager', 'manager1234')!, terminal_id: 'pos-2' };
  return { db, hub, admin, manager };
}

function startMockCloud(
  handler: (req: http.IncomingMessage, body: SyncEventsBatchRequest) => { status: number; body: unknown },
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as SyncEventsBatchRequest;
        const result = handler(req, parsed);
        res.writeHead(result.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result.body));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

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

test('store identity and cloud sync settings enforce admin-only RBAC, SSRF validation, and secret non-disclosure', () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-sync-sec-'));
  const db = openDb(path.join(dir, 'hub.db'));
  try {
    seedIfEmpty(db);
    const hub = new Hub(db, () => new Date('2026-09-13T12:00:00+07:00'));
    const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
    const manager: Actor = { staff: hub.login('manager', 'manager1234')!, terminal_id: 'pos-2' };

    const cur = hub.getStoreSettings(admin);
    assert.equal(cur.tenant_id, 'tenant-1');
    assert.equal(cur.store_id, 'store-1');
    assert.equal(cur.cloud_sync_url, '');
    assert.equal(cur.cloud_sync_api_key, '');
    assert.equal(cur.cloud_sync_api_key_set, false);

    // Manager cannot alter tenant_id, store_id, cloud_sync_url, or cloud_sync_api_key
    assert.throws(
      () =>
        hub.updateStoreSettings(manager, {
          idempotency_key: ulid(),
          settings: { ...cur, tenant_id: 'acme-corp' },
        }),
      HubError,
    );
    assert.throws(
      () =>
        hub.updateStoreSettings(manager, {
          idempotency_key: ulid(),
          settings: { ...cur, cloud_sync_url: 'https://cloud.example.com' },
        }),
      HubError,
    );
    assert.throws(
      () =>
        hub.updateStoreSettings(manager, {
          idempotency_key: ulid(),
          settings: { ...cur, cloud_sync_api_key: 'sk_live_secret' },
        }),
      HubError,
    );

    // Validation blocks bad IDs and SSRF / credential-bearing URLs
    assert.throws(
      () =>
        hub.updateStoreSettings(admin, {
          idempotency_key: ulid(),
          settings: { ...cur, tenant_id: '../evil' },
        }),
      HubError,
    );
    assert.throws(
      () =>
        hub.updateStoreSettings(admin, {
          idempotency_key: ulid(),
          settings: { ...cur, cloud_sync_url: 'http://169.254.169.254/latest/meta-data' },
        }),
      HubError,
    );
    assert.throws(
      () =>
        hub.updateStoreSettings(admin, {
          idempotency_key: ulid(),
          settings: { ...cur, cloud_sync_url: 'https://user:pass@cloud.example.com' },
        }),
      HubError,
    );
    assert.throws(
      () =>
        hub.updateStoreSettings(admin, {
          idempotency_key: ulid(),
          settings: { ...cur, cloud_sync_url: 'https://cloud.example.com?foo=bar' },
        }),
      HubError,
    );

    // Admin configures multi-tenant identity + write-only API key
    const updated = hub.updateStoreSettings(admin, {
      idempotency_key: ulid(),
      settings: {
        ...cur,
        tenant_id: 'fairfae-group',
        store_id: 'branch-ari-01',
        cloud_sync_url: 'https://cloud.example.com/api///',
        cloud_sync_api_key: 'sk_store_super_secret_123',
      },
    });
    assert.equal(updated.settings.tenant_id, 'fairfae-group');
    assert.equal(updated.settings.store_id, 'branch-ari-01');
    assert.equal(updated.settings.cloud_sync_url, 'https://cloud.example.com/api');
    assert.equal(updated.settings.cloud_sync_api_key, '');
    assert.equal(updated.settings.cloud_sync_api_key_set, true);
    assert.deepEqual(hub.getStoreIdentity(), { tenant_id: 'fairfae-group', store_id: 'branch-ari-01' });

    // Secret must never appear in events table
    const evRows = many<{ payload: string }>(db.prepare("SELECT payload FROM events WHERE type = 'settings.updated'"));
    assert.ok(evRows.length >= 1);
    for (const r of evRows) {
      assert.equal(r.payload.includes('sk_store_super_secret_123'), false);
    }

    // Secret must be scrubbed from backup snapshots
    const backup = new BackupService(db, path.join(dir, 'backups'));
    const snap = backup.createSnapshot();
    const snapDb = new DatabaseSync(backup.resolveFile(snap.filename)!, { readOnly: true });
    try {
      const row = snapDb.prepare("SELECT value FROM settings WHERE key = 'cloud_sync_api_key'").get() as {
        value: string;
      };
      assert.equal(row.value, '');
    } finally {
      snapDb.close();
    }

    // Admin can explicitly clear the API key
    const cleared = hub.updateStoreSettings(admin, {
      idempotency_key: ulid(),
      settings: { ...updated.settings, clear_cloud_sync_api_key: true },
    });
    assert.equal(cleared.settings.cloud_sync_api_key_set, false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SyncWorker drains pending events in ULID order across batches and handles partial acks and retries', async () => {
  const { db, hub, admin } = setup();
  const receivedBatches: {
    headers: http.IncomingHttpHeaders;
    body: SyncEventsBatchRequest;
  }[] = [];
  let mode: 'ok' | 'fail500' | 'partial' = 'fail500';

  const mock = await startMockCloud((req, body) => {
    receivedBatches.push({ headers: req.headers, body });
    if (mode === 'fail500') {
      return { status: 500, body: { ok: false, message: 'temporary outage' } };
    }
    if (mode === 'partial') {
      // Ack only the first event plus an unknown foreign ID (which SyncWorker must ignore)
      return {
        status: 200,
        body: { ok: true, acked_ids: [body.events[0]!.id, 'foreign-event-id'] },
      };
    }
    return { status: 200, body: { ok: true, acked_ids: body.events.map((e) => e.id) } };
  });

  try {
    // 1. Disabled worker makes zero requests
    const disabledWorker = new SyncWorker(hub);
    const disabledStatus = await disabledWorker.flushNow();
    assert.equal(disabledStatus.enabled, false);
    assert.equal(receivedBatches.length, 0);

    // Configure multi-tenant identity + mock Cloud URL + API key
    const cur = hub.getStoreSettings(admin);
    hub.updateStoreSettings(admin, {
      idempotency_key: ulid(),
      settings: {
        ...cur,
        tenant_id: 'tenant-cafe',
        store_id: 'branch-01',
        cloud_sync_url: mock.url,
        cloud_sync_api_key: 'sk_branch_01_token',
      },
    });

    // Generate 4 more events (total 5 pending including settings.updated)
    const item = hub.listMenu()[0]!;
    const order = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
    hub.addItem(admin, { idempotency_key: ulid(), order_id: order.id, menu_item_id: item.id, qty: 1, modifiers: [] });
    hub.sendOrder(admin, { idempotency_key: ulid(), order_id: order.id });
    hub.recordPayment(admin, {
      idempotency_key: ulid(),
      order_id: order.id,
      method: 'promptpay_static',
      amount_satang: order.total_satang || item.price_satang,
      slip_image_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    });

    const worker = new SyncWorker(hub, { batchSize: 2, intervalMs: 60_000 });
    const before = worker.getStatus();
    assert.equal(before.enabled, true);
    assert.equal(before.pending_events, 5);
    assert.equal(before.acked_events, 0);

    // 2. Cloud 500 failure leaves all events pending and tracks failure state
    const afterFail = await worker.flushNow();
    assert.equal(afterFail.pending_events, 5);
    assert.equal(afterFail.acked_events, 0);
    assert.equal(afterFail.consecutive_failures, 1);
    assert.match(afterFail.last_error ?? '', /500/);

    // 3. Partial ack marks only the confirmed event as acked
    mode = 'partial';
    const afterPartial = await worker.flushNow();
    assert.equal(afterPartial.pending_events, 4);
    assert.equal(afterPartial.acked_events, 1);
    assert.equal(afterPartial.consecutive_failures, 0);
    assert.equal(afterPartial.last_error, null);

    // 4. Full recovery drains remaining 4 events across 2 batches of 2 in strict ULID order
    mode = 'ok';
    receivedBatches.length = 0;
    const afterOk = await worker.flushNow();
    assert.equal(afterOk.pending_events, 0);
    assert.equal(afterOk.acked_events, 5);
    assert.ok(afterOk.last_success_at !== null);
    assert.equal(receivedBatches.length, 2);

    // Verify wire contract headers and payload ordering
    const first = receivedBatches[0]!;
    assert.equal(first.headers.authorization, 'Bearer sk_branch_01_token');
    assert.equal(first.headers['x-tenant-id'], 'tenant-cafe');
    assert.equal(first.headers['x-store-id'], 'branch-01');
    assert.ok(typeof first.headers['x-idempotency-key'] === 'string');
    assert.equal(first.body.schema_version, 1);
    assert.equal(first.body.tenant_id, 'tenant-cafe');
    assert.equal(first.body.store_id, 'branch-01');

    const sentIds = receivedBatches.flatMap((b) => b.body.events.map((e) => e.id));
    const sortedIds = [...sentIds].sort();
    assert.deepEqual(sentIds, sortedIds);

    // All events in DB are now acked
    const remaining = many<{ id: string }>(db.prepare("SELECT id FROM events WHERE sync_status = 'pending'"));
    assert.equal(remaining.length, 0);
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    db.close();
  }
});

test('WS system.status exposes sync telemetry and sync.flush is admin-only', async () => {
  const { db, hub, admin } = setup();
  const mock = await startMockCloud((_req, body) => ({
    status: 200,
    body: { ok: true, acked_ids: body.events.map((e) => e.id) },
  }));

  const cur = hub.getStoreSettings(admin);
  hub.updateStoreSettings(admin, {
    idempotency_key: ulid(),
    settings: {
      ...cur,
      tenant_id: 'ws-tenant',
      store_id: 'ws-branch',
      cloud_sync_url: mock.url,
      cloud_sync_api_key: 'sk_ws_test_key',
    },
  });

  const sync = new SyncWorker(hub, { intervalMs: 60_000 });
  const server = startServer(hub, { port: 0, sync });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const wsUrl = `ws://127.0.0.1:${port}`;

  const adminWs = new WebSocket(wsUrl);
  const mgrWs = new WebSocket(wsUrl);
  await Promise.all([
    new Promise<void>((r) => adminWs.once('open', () => r())),
    new Promise<void>((r) => mgrWs.once('open', () => r())),
  ]);

  try {
    const adminToken = hub.createSession(admin.staff.id, 't-admin');
    const mgrStaff = hub.login('manager', 'manager1234')!;
    const mgrToken = hub.createSession(mgrStaff.id, 't-mgr');

    adminWs.send(JSON.stringify({ type: 'auth.token', token: adminToken, terminal_id: 't-admin' }));
    await nextFrame(adminWs, (f) => f.type === 'auth.ok');
    mgrWs.send(JSON.stringify({ type: 'auth.token', token: mgrToken, terminal_id: 't-mgr' }));
    await nextFrame(mgrWs, (f) => f.type === 'auth.ok');

    // Manager is rejected from sync.flush
    const mgrKey = ulid();
    mgrWs.send(JSON.stringify({ type: 'sync.flush', idempotency_key: mgrKey }));
    const mgrErr = await nextFrame(mgrWs, (f) => f.type === 'error' && f.idempotency_key === mgrKey);
    assert.equal(mgrErr.type, 'error');
    assert.match(mgrErr.message, /owner only/i);

    // Admin fetches system.status with pending events
    adminWs.send(JSON.stringify({ type: 'system.status' }));
    const beforeFrame = await nextFrame(adminWs, (f) => f.type === 'system.status_data');
    assert.equal(beforeFrame.type, 'system.status_data');
    assert.equal(beforeFrame.status.sync?.tenant_id, 'ws-tenant');
    assert.equal(beforeFrame.status.sync?.store_id, 'ws-branch');
    assert.equal(beforeFrame.status.sync?.pending_events, 1);

    // Admin triggers sync.flush and receives ack + updated status with 0 pending
    const flushKey = ulid();
    adminWs.send(JSON.stringify({ type: 'sync.flush', idempotency_key: flushKey }));
    const [ackFrame, afterFrame] = await Promise.all([
      nextFrame(adminWs, (f) => f.type === 'ack' && f.idempotency_key === flushKey),
      nextFrame(adminWs, (f) => f.type === 'system.status_data'),
    ]);
    assert.equal(ackFrame.type, 'ack');
    assert.equal(afterFrame.type, 'system.status_data');
    assert.equal(afterFrame.status.sync?.pending_events, 0);
    assert.equal(afterFrame.status.sync?.acked_events, 1);
  } finally {
    adminWs.close();
    mgrWs.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    db.close();
  }
});
