import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, ulid } from '@pos/shared';
import { openDb, many, migrate, one } from './db.ts';
import { Hub, SESSION_TTL_MS } from './hub.ts';
import { hashPassword, hashSessionToken } from './password.ts';
import { seedIfEmpty } from './seed.ts';

function setup(at = '2026-09-13T20:30:00+07:00') {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  let now = new Date(at);
  return { db, hub: new Hub(db, () => now), setNow: (s: string) => (now = new Date(s)) };
}

test('login resolves staff by username and password', () => {
  const { hub } = setup();
  const owner = hub.login('owner', 'owner1234');
  assert.equal(owner?.role, 'owner');
  assert.equal(owner?.username, 'owner');
  assert.equal(owner?.name, 'เจ้าของร้าน');
  assert.equal(hub.login('employee', 'employee1234')?.role, 'employee');
  assert.equal(hub.login('kitchen', 'kitchen1234')?.role, 'kitchen');
});

test('login rejects a wrong password, an unknown user and an inactive user', () => {
  const { db, hub } = setup();
  assert.equal(hub.login('owner', 'wrong'), null);
  assert.equal(hub.login('owner', ''), null);
  assert.equal(hub.login('nobody', 'owner1234'), null);
  db.prepare("UPDATE staff SET active = 0 WHERE username = 'cashier'").run();
  assert.equal(hub.login('cashier', 'cashier1234'), null);
});

test('usernames are case- and space-insensitive', () => {
  const { hub } = setup();
  assert.equal(hub.login('  OWNER ', 'owner1234')?.role, 'owner');
  assert.equal(hub.login('Owner', 'owner1234')?.role, 'owner');
});

test('passwords are never stored in the clear', () => {
  const { db } = setup();
  const rows = many<{ password_hash: string }>(db.prepare('SELECT password_hash FROM staff'));
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok(r.password_hash.startsWith('scrypt$'));
    assert.ok(!r.password_hash.includes('1234'));
  }
});

test('permissions come from the role', () => {
  const { hub } = setup();
  const owner = hub.login('owner', 'owner1234')!;
  const manager = hub.login('manager', 'manager1234')!;
  const employee = hub.login('employee', 'employee1234')!;
  assert.ok(hasPermission(owner, 'refund'));
  assert.ok(hasPermission(manager, 'void'));
  assert.ok(!hasPermission(employee, 'void'));
});

test('a session token resumes the same staff and can be ended', () => {
  const { hub } = setup();
  const staff = hub.login('manager', 'manager1234')!;
  const token = hub.createSession(staff.id, 'T1');
  assert.deepEqual(hub.resumeSession(token), staff);

  hub.endSession(token);
  assert.equal(hub.resumeSession(token), null);
  assert.equal(hub.resumeSession('bogus'), null);
  assert.equal(hub.resumeSession(''), null);
});

test('sessions are distinct per login and expire 8 hours after login regardless of activity', () => {
  const { hub, setNow } = setup('2026-09-13T08:00:00+07:00');
  const employee = hub.login('employee', 'employee1234')!;
  const kitchen = hub.login('kitchen', 'kitchen1234')!;
  const a = hub.createSession(employee.id, 'T1');
  const b = hub.createSession(employee.id, 'T2');
  const k = hub.createSession(kitchen.id, 'KDS-1');
  assert.notEqual(a, b);
  assert.equal(SESSION_TTL_MS, 8 * 3600_000);

  // Active use 7h59m59s after login succeeds, but does NOT extend the 8-hour expiry.
  setNow('2026-09-13T15:59:59+07:00');
  const detailsBefore = hub.resumeSessionDetails(a);
  assert.deepEqual(detailsBefore?.staff, employee);
  assert.equal(detailsBefore?.expires_in_ms, 1000);
  assert.deepEqual(hub.resumeSession(k), kitchen);

  // At exactly 8 hours after login, every role's session expires and is deleted from SQLite.
  setNow('2026-09-13T16:00:00+07:00');
  assert.equal(hub.resumeSession(a), null);
  assert.equal(hub.resumeSession(k), null);
  assert.equal(one(hub.db.prepare('SELECT token FROM sessions WHERE token = ?'), hashSessionToken(a)), undefined);
  assert.equal(one(hub.db.prepare('SELECT token FROM sessions WHERE token = ?'), hashSessionToken(k)), undefined);

  // Still-unvisited expired sessions (b) are purged by pruneExpiredSessions / next login.
  assert.equal(hub.pruneExpiredSessions(), 1);
  assert.equal(one(hub.db.prepare('SELECT token FROM sessions WHERE token = ?'), hashSessionToken(b)), undefined);
});

test('deactivating a user kills their resumable sessions', () => {
  const { db, hub } = setup();
  const staff = hub.login('cashier', 'cashier1234')!;
  const token = hub.createSession(staff.id, 'T1');
  db.prepare('UPDATE staff SET active = 0 WHERE id = ?').run(staff.id);
  assert.equal(hub.resumeSession(token), null);
});

test('a legacy PIN database migrates to username/password, keeping the PIN as the password', () => {
  const db = openDb(':memory:');
  db.exec('DROP TABLE staff');
  db.exec(`CREATE TABLE staff (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, pin_hash TEXT NOT NULL, role TEXT NOT NULL,
    permissions TEXT NOT NULL DEFAULT '[]', config_version INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1)`);
  const ins = db.prepare('INSERT INTO staff (id, name, pin_hash, role, config_version) VALUES (?, ?, ?, ?, 1)');
  ins.run('s1', 'เจ้าของร้าน', hashPassword('1234'), 'owner');
  ins.run('s2', 'พนักงานเสิร์ฟ', hashPassword('1111'), 'waiter');

  migrate(db);

  const hub = new Hub(db);
  // owner stays owner; waiter becomes employee; old PIN still works as the password.
  const owner = hub.login('owner', '1234');
  assert.equal(owner?.role, 'owner');
  assert.equal(owner?.name, 'เจ้าของร้าน');
  assert.equal(hub.login('employee', '1111')?.role, 'employee');
  assert.equal(hub.login('admin', '1234'), null);

  const cols = many<{ name: string }>(db.prepare('PRAGMA table_info(staff)')).map((c) => c.name);
  assert.ok(cols.includes('username') && cols.includes('password_hash'));
  assert.ok(!cols.includes('pin_hash') && !cols.includes('permissions'));
  assert.equal(many(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'staff_%'")).length, 0);

  // The rebuild must leave sessions' foreign key pointing at the real staff table.
  const token = hub.createSession(owner!.id, 'T1');
  assert.deepEqual(hub.resumeSession(token), owner);

  // Running it again on the migrated database is a no-op.
  migrate(db);
  assert.equal(hub.login('owner', '1234')?.role, 'owner');
});

test('migrate converts legacy admin/waiter roles to owner/employee without breaking logins', () => {
  const db = openDb(':memory:');
  const ins = db.prepare(
    'INSERT INTO staff (id, username, name, password_hash, role, config_version, active) VALUES (?, ?, ?, ?, ?, 1, 1)',
  );
  ins.run('u1', 'admin', 'ผู้ดูแลระบบ', hashPassword('pass1'), 'admin');
  ins.run('u2', 'kung', 'kung', hashPassword('pass2'), 'waiter');

  migrate(db);

  const hub = new Hub(db);
  const migratedOwner = hub.login('admin', 'pass1');
  assert.equal(migratedOwner?.role, 'owner');
  assert.equal(migratedOwner?.name, 'เจ้าของร้าน');
  const migratedEmp = hub.login('kung', 'pass2');
  assert.equal(migratedEmp?.role, 'employee');
  assert.equal(migratedEmp?.name, 'kung');
});

test('owner can configure session_ttl_hours (1-24h) and manage/revoke active sessions', () => {
  const { hub, setNow } = setup('2026-09-13T08:00:00+07:00');
  const ownerStaff = hub.login('owner', 'owner1234')!;
  const mgrStaff = hub.login('manager', 'manager1234')!;
  const employeeStaff = hub.login('employee', 'employee1234')!;
  const ownerActor = { staff: ownerStaff, terminal_id: 't-owner' };
  const mgrActor = { staff: mgrStaff, terminal_id: 't-mgr' };

  const ownerToken = hub.createSession(ownerStaff.id, 't-owner');
  const mgrToken = hub.createSession(mgrStaff.id, 't-mgr');
  const employeeToken = hub.createSession(employeeStaff.id, 't-employee');

  // Non-owner cannot change session_ttl_hours or manage sessions
  const baseSettings = hub.getStoreSettings(ownerActor);
  assert.equal(baseSettings.session_ttl_hours, 8);
  assert.throws(
    () =>
      hub.updateStoreSettings(mgrActor, {
        idempotency_key: ulid(),
        settings: { ...baseSettings, session_ttl_hours: 4 },
      }),
    /เจ้าของร้าน/,
  );
  assert.throws(() => hub.listActiveSessions(mgrActor, mgrToken), /owner only/);

  // Invalid TTL bounds rejected
  for (const badHours of [0, -1, 25, 4.5]) {
    assert.throws(
      () =>
        hub.updateStoreSettings(ownerActor, {
          idempotency_key: ulid(),
          settings: { ...baseSettings, session_ttl_hours: badHours },
        }),
      /อายุเซสชัน/,
    );
  }

  // Owner changes session_ttl_hours to 4 hours
  hub.updateStoreSettings(ownerActor, {
    idempotency_key: ulid(),
    settings: { ...baseSettings, session_ttl_hours: 4 },
  });
  assert.equal(hub.sessionTtlHours(), 4);

  // Active sessions list masks token hashes to 16-char IDs and marks current session
  const list = hub.listActiveSessions(ownerActor, ownerToken);
  assert.equal(list.length, 3);
  for (const s of list) {
    assert.equal(s.id.length, 16);
    assert.notEqual(s.id, ownerToken);
    assert.notEqual(s.id, hashSessionToken(ownerToken));
  }
  assert.equal(list.filter((s) => s.is_current).length, 1);

  // Revoke employee session specifically (idempotent on replay)
  const employeeRow = list.find((s) => s.staff_id === employeeStaff.id)!;
  const revKey = ulid();
  const afterOne = hub.revokeSession(ownerActor, ownerToken, { idempotency_key: revKey, session_id: employeeRow.id });
  assert.equal(afterOne.sessions.length, 2);
  assert.equal(hub.resumeSession(employeeToken), null);
  const replayOne = hub.revokeSession(ownerActor, ownerToken, { idempotency_key: revKey, session_id: employeeRow.id });
  assert.equal(replayOne.sessions.length, 2);

  // Revoke all other sessions keeps owner session alive
  const afterOthers = hub.revokeAllSessions(ownerActor, ownerToken, {
    idempotency_key: ulid(),
    include_self: false,
  });
  assert.equal(afterOthers.sessions.length, 1);
  assert.equal(hub.resumeSession(mgrToken), null);
  assert.equal(hub.resumeSession(ownerToken)?.id, ownerStaff.id);

  // Owner session now expires at 4 hours instead of 8 hours
  setNow('2026-09-13T11:59:59+07:00');
  assert.equal(hub.resumeSession(ownerToken)?.id, ownerStaff.id);
  setNow('2026-09-13T12:00:00+07:00');
  assert.equal(hub.resumeSession(ownerToken), null);
});
