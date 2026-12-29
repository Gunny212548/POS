import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BackupInfo } from '@pos/shared';

const MAX_BACKUPS = 24;

function stamp(now: Date): string {
  const bkk = new Date(now.getTime() + 7 * 3600_000);
  const y = bkk.getUTCFullYear();
  const m = String(bkk.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bkk.getUTCDate()).padStart(2, '0');
  const hh = String(bkk.getUTCHours()).padStart(2, '0');
  const mm = String(bkk.getUTCMinutes()).padStart(2, '0');
  const ss = String(bkk.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

export class BackupService {
  private readonly db: DatabaseSync;
  readonly dir: string;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(db: DatabaseSync, dir: string) {
    this.db = db;
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  // Uses SQLite VACUUM INTO for a consistent online snapshot even under active WAL writes.
  // Scrubs active sessions from the snapshot so backup files never expose live sessions.
  createSnapshot(now: Date = new Date()): BackupInfo {
    fs.mkdirSync(this.dir, { recursive: true });
    const suffix = randomBytes(3).toString('hex');
    const filename = `hub-${stamp(now)}-${suffix}.db`;
    const target = path.join(this.dir, filename);
    if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    this.db.prepare('VACUUM INTO ?').run(target);
    const snapDb = new DatabaseSync(target);
    try {
      snapDb.exec('PRAGMA secure_delete = ON');
      snapDb.exec('DELETE FROM sessions');
      snapDb.exec("UPDATE settings SET value = '' WHERE key IN ('cloud_sync_api_key', 'promptpay_webhook_secret')");
      snapDb.exec('VACUUM');
    } finally {
      snapDb.close();
    }
    this.prune();
    const stat = fs.statSync(target);
    return { filename, size_bytes: stat.size, created_at: stat.mtime.toISOString() };
  }

  listBackups(): BackupInfo[] {
    if (!fs.existsSync(this.dir)) return [];
    const out: BackupInfo[] = [];
    for (const filename of fs.readdirSync(this.dir)) {
      if (!/^hub-[0-9a-f-]+\.db$/.test(filename)) continue;
      try {
        const full = path.join(this.dir, filename);
        const lstat = fs.lstatSync(full);
        if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
        out.push({ filename, size_bytes: lstat.size, created_at: lstat.mtime.toISOString() });
      } catch {
        // File may have been pruned concurrently
      }
    }
    return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  resolveFile(filename: string): string | null {
    if (!/^hub-[0-9a-f-]+\.db$/.test(filename)) return null;
    const full = path.resolve(this.dir, filename);
    if (!full.startsWith(this.dir + path.sep) || !fs.existsSync(full)) return null;
    try {
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
      const realDir = fs.realpathSync(this.dir);
      const realFull = fs.realpathSync(full);
      const normDir = process.platform === 'win32' ? realDir.toLowerCase() : realDir;
      const normFull = process.platform === 'win32' ? realFull.toLowerCase() : realFull;
      if (!normFull.startsWith(normDir + path.sep)) return null;
      return realFull;
    } catch {
      return null;
    }
  }

  startHourlySchedule(intervalMs = 3600_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.createSnapshot();
      } catch (e) {
        console.error('scheduled backup failed:', e);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private prune(): void {
    const list = this.listBackups();
    for (const old of list.slice(MAX_BACKUPS)) {
      try {
        fs.rmSync(path.join(this.dir, old.filename), { force: true });
      } catch {
        // ignore
      }
    }
  }
}
