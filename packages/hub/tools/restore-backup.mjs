// Safe offline restore utility for hub.db backups.
// Usage: node packages/hub/tools/restore-backup.mjs <path-to-backup.db> [target-db-path]
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const backupFile = process.argv[2];
if (!backupFile) {
  console.error('Usage: node packages/hub/tools/restore-backup.mjs <backup.db> [target-hub.db]');
  process.exit(1);
}

const src = path.resolve(backupFile);
const target = path.resolve(process.argv[3] ?? path.resolve(import.meta.dirname, '../data/hub.db'));

if (src.toLowerCase() === target.toLowerCase()) {
  console.error('Refusing to restore a database file onto itself.');
  process.exit(1);
}
if (!fs.existsSync(src)) {
  console.error(`Backup file not found: ${src}`);
  process.exit(1);
}

// Verify SQLite integrity and required POS schema tables before touching live DB.
const checkDb = new DatabaseSync(src, { readOnly: true });
try {
  const check = checkDb.prepare('PRAGMA integrity_check').get();
  if (!check || check.integrity_check !== 'ok') {
    console.error('Backup failed SQLite integrity_check:', check);
    process.exit(1);
  }
  const tables = new Set(
    checkDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name),
  );
  for (const req of ['staff', 'orders', 'events', 'settings', 'sessions']) {
    if (!tables.has(req)) {
      console.error(`Backup is missing required POS table: ${req}`);
      process.exit(1);
    }
  }
} finally {
  checkDb.close();
}

fs.mkdirSync(path.dirname(target), { recursive: true });
if (fs.existsSync(target)) {
  const safety = `${target}.pre-restore-${Date.now()}.bak`;
  // Use VACUUM INTO so WAL transactions in target are captured cleanly in the safety copy.
  const liveDb = new DatabaseSync(target);
  try {
    liveDb.prepare('VACUUM INTO ?').run(safety);
  } finally {
    liveDb.close();
  }
  console.log(`Saved pre-restore safety copy to: ${safety}`);
}

for (const suffix of ['-wal', '-shm']) {
  const sidecar = target + suffix;
  if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
}

const tmpTarget = `${target}.restoring-${Date.now()}.tmp`;
fs.copyFileSync(src, tmpTarget);
const restoredDb = new DatabaseSync(tmpTarget);
try {
  // Always clear sessions on restore so stale tokens cannot survive disaster recovery.
  restoredDb.exec('PRAGMA secure_delete = ON');
  restoredDb.exec('DELETE FROM sessions');
  restoredDb.exec('VACUUM');
} finally {
  restoredDb.close();
}
fs.renameSync(tmpTarget, target);
console.log(`Restored ${src} -> ${target} successfully (sessions cleared).`);
