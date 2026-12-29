import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ulid } from '@pos/shared';
import { BackupService } from './backup.ts';
import { openDb } from './db.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { seedIfEmpty } from './seed.ts';

test('BackupService creates valid SQLite snapshot via VACUUM INTO', () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-backup-test-'));
  const dbPath = path.join(dir, 'hub.db');
  const backupDir = path.join(dir, 'backups');
  const db = openDb(dbPath);
  try {
    seedIfEmpty(db);
    const svc = new BackupService(db, backupDir);
    const info = svc.createSnapshot(new Date('2026-09-13T12:00:00+07:00'));
    assert.ok(info.size_bytes > 0);
    assert.equal(svc.listBackups().length, 1);

    // Open snapshot independently and verify SQLite integrity
    const snapPath = svc.resolveFile(info.filename)!;
    const snapDb = new DatabaseSync(snapPath, { readOnly: true });
    try {
      const check = snapDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      assert.equal(check.integrity_check, 'ok');
    } finally {
      snapDb.close();
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PromptPay webhook verifies HMAC-SHA256 signature and records auto-verified payment', () => {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db, () => new Date('2026-09-13T12:00:00+07:00'));
  const admin: Actor = { staff: hub.login('owner', 'owner1234')!, terminal_id: 'pos-1' };
  const item = hub.listMenu().find((m) => m.price_satang === 6000)!;
  const o = hub.openOrder(admin, { idempotency_key: ulid(), table_id: null, guest_count: null });
  hub.addItem(admin, { idempotency_key: ulid(), order_id: o.id, menu_item_id: item.id, qty: 1, modifiers: [] });
  hub.sendOrder(admin, { idempotency_key: ulid(), order_id: o.id });

  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('promptpay_webhook_secret', 'whsec_test')").run();
  const payload = { idempotency_key: ulid(), order_id: o.id, amount_satang: 6000, charge_id: 'chg_1' };
  const raw = JSON.stringify(payload);

  // Wrong signature rejected
  assert.throws(() => hub.confirmPromptPayWebhook(raw, 'bad-sig', payload), HubError);

  // Valid HMAC signature accepted as verified_mode = 'auto'
  const sig = createHmac('sha256', 'whsec_test').update(raw).digest('hex');
  const paid = hub.confirmPromptPayWebhook(raw, `sha256=${sig}`, payload);
  assert.equal(paid.paid_satang, 6000);
  assert.equal(paid.due_satang, 0);
  assert.equal(paid.payments[0]!.verified_mode, 'auto');
  assert.equal(paid.payments[0]!.method, 'promptpay_dynamic');
});
