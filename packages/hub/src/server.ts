import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  hasPermission,
  type ClientFrame,
  type DiningTable,
  type InventorySnapshot,
  type MenuCategory,
  type MenuItem,
  type MenuModifier,
  type OrderView,
  type PreBillView,
  type ReceiptView,
  type ServerFrame,
  type ShiftView,
  type StaffMember,
  type StoreInfo,
  type StoreSettings,
  type SystemStatus,
  type TableState,
  type Ticket,
  type ZReport,
} from '@pos/shared';
import type { BackupService } from './backup.ts';
import { Hub, HubError, type Actor } from './hub.ts';
import { hashSessionToken } from './password.ts';
import type { PrintService } from './print/service.ts';
import { discoverLanPrinters } from './print/discover.ts';
import type { SyncWorker } from './sync.ts';
import { detectLanIps } from './tls.ts';

export interface ServerOptions {
  port: number;
  staticDir?: string;
  printer?: PrintService;
  backup?: BackupService;
  sync?: SyncWorker;
  tls?: {
    cert: string | Buffer;
    key: string | Buffer;
    ca?: string | Buffer;
  };
  /** Optional path to the public Store Root CA cert (PEM) served read-only at GET /ca.crt for iPad setup. */
  caCertPath?: string;
  trustProxy?: boolean;
  apiRateLimitMax?: number;
  apiRateLimitWindowMs?: number;
  ipLoginFailLimit?: number;
  wsRateLimitMax?: number;
  wsRateLimitWindowMs?: number;
  sessionSweepIntervalMs?: number;
  wsHeartbeatMs?: number;
}

interface Session {
  actor: Actor;
  token: string;
  expiresAtMs: number;
  stations: Set<string> | null;
}

type CommandResult =
  | {
      kind: 'order';
      orders: OrderView[];
      ackOrderId?: string;
      tableIds?: string[];
      tickets?: Ticket[];
      printTickets?: boolean;
      refreshKds?: boolean;
      receipt?: ReceiptView;
      printReceipt?: boolean;
      openDrawer?: boolean;
      refreshShift?: boolean;
    }
  | { kind: 'tables'; tables: DiningTable[] }
  | { kind: 'table_state'; table: TableState }
  | { kind: 'menu'; menu_items: MenuItem[]; menu_categories: MenuCategory[]; modifiers: MenuModifier[] }
  | { kind: 'modifiers'; modifiers: MenuModifier[] }
  | { kind: 'settings'; settings: StoreSettings; store_info: StoreInfo }
  | { kind: 'staff'; staff: StaffMember[] }
  | { kind: 'inventory'; inventory: InventorySnapshot }
  | { kind: 'receipt'; receipt: ReceiptView; shouldPrint?: boolean }
  | { kind: 'prebill'; prebill: PreBillView }
  | { kind: 'shift'; shift: ShiftView | null; zreport?: ZReport; openDrawer?: boolean }
  | { kind: 'availability'; menu_item_id: string; available: boolean };

type Command = Exclude<
  ClientFrame,
  {
    type:
      | 'auth.cookie'
      | 'auth.login'
      | 'auth.token'
      | 'auth.logout'
      | 'kds.subscribe'
      | 'settings.get'
      | 'staff.list'
      | 'history.list'
      | 'report.sales'
      | 'inventory.get'
      | 'system.status'
      | 'backup.create'
      | 'sync.flush'
      | 'sessions.list'
      | 'session.revoke'
      | 'sessions.revoke_all'
      | 'printer.test'
      | 'printer.discover'
      | 'ping';
  }
>;

const NON_COMMANDS = [
  'auth.cookie',
  'auth.login',
  'auth.token',
  'auth.logout',
  'kds.subscribe',
  'settings.get',
  'staff.list',
  'history.list',
  'report.sales',
  'inventory.get',
  'system.status',
  'backup.create',
  'sync.flush',
  'sessions.list',
  'session.revoke',
  'sessions.revoke_all',
  'printer.test',
  'printer.discover',
  'ping',
];

function isCommand(frame: ClientFrame): frame is Command {
  return !NON_COMMANDS.includes(frame.type);
}

// Slows down password guessing against a terminal on the store LAN.
const MAX_FAILS = 5;
const LOCKOUT_MS = 30_000;
const MAX_THROTTLE_KEYS = 2_000;
const THROTTLE_STALE_MS = 10 * 60_000;
const MAX_WS_PAYLOAD_BYTES = 512 * 1024;
const MAX_WEBHOOK_BYTES = 64 * 1024;
const MAX_AUTH_BODY_BYTES = 4 * 1024;
const MAX_WS_CONNECTIONS = 200;
const MAX_WS_PER_IP = 30;
const UNAUTH_WS_TIMEOUT_MS = 15_000;
const DEFAULT_API_RATE_LIMIT = 60;
const DEFAULT_API_RATE_WINDOW_MS = 60_000;
const DEFAULT_IP_LOGIN_FAIL_LIMIT = 20;
const IP_LOGIN_WINDOW_MS = 60_000;
const DEFAULT_WS_RATE_LIMIT = 120;
const DEFAULT_WS_RATE_WINDOW_MS = 10_000;
const MAX_PREAUTH_WS_FRAMES = 15;
const TOKEN_AUTH_LIMIT = 60;
const PRINTER_TEST_COOLDOWN_MS = 2_000;
const BACKUP_CREATE_COOLDOWN_MS = 5_000;
const SYNC_FLUSH_COOLDOWN_MS = 2_000;
const DEFAULT_SESSION_SWEEP_MS = 30_000;
const DEFAULT_WS_HEARTBEAT_MS = 15_000;
const SESSION_COOKIE_NAME = 'pos_session';

function secLog(event: string, meta: Record<string, string | number | boolean | undefined>): void {
  const fields = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${String(v).replace(/\s+/g, '_')}`)
    .join(' ');
  console.warn(`[SECURITY] ${event}${fields ? ' ' + fields : ''}`);
}

function safePrint(label: string, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error(`printer error (${label}):`, err);
  }
}

function sessionExpiredMessage(hub: Hub): string {
  return `เซสชันหมดอายุ (ครบ ${hub.sessionTtlHours()} ชั่วโมง) กรุณาเข้าสู่ระบบใหม่`;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const LOOPBACK_REMOTE_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const DEV_LOOPBACK_ORIGIN_PORTS = new Set(['5173']);

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    const raw = part.slice(idx + 1).trim();
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

function isHttpsRequest(req: http.IncomingMessage, trustProxy = false): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  const remote = req.socket.remoteAddress ?? '';
  if (trustProxy || LOOPBACK_REMOTE_ADDRS.has(remote)) {
    const proto = req.headers['x-forwarded-proto'];
    if (typeof proto === 'string' && proto.split(',')[0]?.trim().toLowerCase() === 'https') return true;
  }
  return false;
}

function buildSessionCookie(req: http.IncomingMessage, token: string, maxAgeSec: number, trustProxy = false): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttpsRequest(req, trustProxy)) parts.push('Secure');
  return parts.join('; ');
}

function isAllowedOrigin(req: http.IncomingMessage, trustProxy = false): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser clients / native tools / automated tests
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') return false;
  const rawHost = req.headers.host;
  if (!rawHost) return false;
  const expectedProto = isHttpsRequest(req, trustProxy) ? 'https:' : 'http:';
  let reqUrl: URL;
  try {
    reqUrl = new URL(`${expectedProto}//${rawHost}`);
  } catch {
    return false;
  }
  // Exact origin match (scheme + hostname + effective port) prevents cross-port CSWSH and scheme downgrade.
  const originPort = parsedOrigin.port || (parsedOrigin.protocol === 'https:' ? '443' : '80');
  const reqPort = reqUrl.port || (expectedProto === 'https:' ? '443' : '80');
  const originHost = parsedOrigin.hostname.toLowerCase();
  const reqHostname = reqUrl.hostname.toLowerCase();
  if (parsedOrigin.protocol === expectedProto && originHost === reqHostname && originPort === reqPort) {
    return true;
  }
  // Allow local Vite dev server (http://localhost:5173) against a loopback Hub only.
  if (
    LOOPBACK_HOSTS.has(originHost) &&
    LOOPBACK_HOSTS.has(reqHostname) &&
    parsedOrigin.protocol === expectedProto &&
    (originPort === reqPort || DEV_LOOPBACK_ORIGIN_PORTS.has(originPort))
  ) {
    return true;
  }
  return false;
}

class FixedWindowLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  private prune(now: number): void {
    for (const [k, v] of this.buckets) {
      if (v.resetAt <= now) this.buckets.delete(k);
    }
    if (this.buckets.size >= MAX_THROTTLE_KEYS) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
  }

  // Returns 0 if allowed, or retry-after seconds if rate-limited.
  check(key: string, now: number, consume = true): number {
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (!consume) return 0;
      if (this.buckets.size >= MAX_THROTTLE_KEYS && !this.buckets.has(key)) this.prune(now);
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return 0;
    }
    if (existing.count >= this.max) {
      return Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    }
    if (consume) existing.count++;
    return 0;
  }

  record(key: string, now: number): void {
    this.check(key, now, true);
  }
}

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
};

function responseSecurityHeaders(isTls: boolean): Record<string, string> {
  return isTls ? { ...SECURITY_HEADERS, 'strict-transport-security': 'max-age=31536000' } : SECURITY_HEADERS;
}

const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ws: wss:; frame-ancestors 'none'";

class LoginThrottle {
  private readonly fails = new Map<string, { count: number; until: number; lastAt: number }>();

  lockedFor(username: string, now: number): number {
    const e = this.fails.get(username);
    if (!e) return 0;
    if (e.until > now) return Math.ceil((e.until - now) / 1000);
    if ((e.until > 0 && e.count === 0) || now - e.lastAt > THROTTLE_STALE_MS) {
      this.fails.delete(username);
    }
    return 0;
  }

  fail(username: string, now: number): void {
    if (this.fails.size >= MAX_THROTTLE_KEYS && !this.fails.has(username)) {
      // Evict expired or stale unlocked entries first; never evict actively locked accounts before unlocked entries.
      for (const [k, v] of this.fails) {
        if (
          (v.until > 0 && v.until <= now && v.count === 0) ||
          (v.until <= now && now - v.lastAt > THROTTLE_STALE_MS)
        ) {
          this.fails.delete(k);
        }
      }
      if (this.fails.size >= MAX_THROTTLE_KEYS) {
        let evictKey: string | undefined;
        for (const [k, v] of this.fails) {
          if (v.until <= now) {
            evictKey = k;
            break;
          }
        }
        if (evictKey === undefined) evictKey = this.fails.keys().next().value;
        if (evictKey !== undefined) this.fails.delete(evictKey);
      }
    }
    const e = this.fails.get(username) ?? { count: 0, until: 0, lastAt: now };
    e.count++;
    e.lastAt = now;
    if (e.count >= MAX_FAILS) {
      e.until = now + LOCKOUT_MS;
      e.count = 0;
    }
    this.fails.set(username, e);
  }

  succeed(username: string): void {
    this.fails.delete(username);
  }
}

export function startServer(hub: Hub, opts: ServerOptions): http.Server | https.Server {
  const staticDir = opts.staticDir ? path.resolve(opts.staticDir) : undefined;
  const sessions = new Map<WebSocket, Session>();
  const throttle = new LoginThrottle();
  const apiLimiter = new FixedWindowLimiter(
    opts.apiRateLimitMax ?? DEFAULT_API_RATE_LIMIT,
    opts.apiRateLimitWindowMs ?? DEFAULT_API_RATE_WINDOW_MS,
  );
  const ipLoginLimiter = new FixedWindowLimiter(
    opts.ipLoginFailLimit ?? DEFAULT_IP_LOGIN_FAIL_LIMIT,
    IP_LOGIN_WINDOW_MS,
  );
  const ipTokenLimiter = new FixedWindowLimiter(TOKEN_AUTH_LIMIT, IP_LOGIN_WINDOW_MS);
  const wsMsgLimiter = new FixedWindowLimiter(
    opts.wsRateLimitMax ?? DEFAULT_WS_RATE_LIMIT,
    opts.wsRateLimitWindowMs ?? DEFAULT_WS_RATE_WINDOW_MS,
  );
  const trustProxy = opts.trustProxy === true || process.env.POS_TRUST_PROXY === '1';
  const isTls = Boolean(opts.tls);
  const wsCountsByIp = new Map<string, number>();
  let nextWsId = 1;
  let lastPrinterTestAt = 0;
  let lastPrinterDiscoverAt = 0;
  let lastBackupCreateAt = 0;
  let lastSyncFlushAt = 0;

  const send = (ws: WebSocket, frame: ServerFrame) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  };
  const evictIfExpired = (client: WebSocket, s: Session): boolean => {
    if (hub.now().getTime() < s.expiresAtMs) return false;
    hub.endSession(s.token);
    sessions.delete(client);
    send(client, { type: 'auth.error', message: sessionExpiredMessage(hub) });
    return true;
  };
  const broadcast = (frame: ServerFrame) => {
    for (const [ws, s] of sessions) {
      if (evictIfExpired(ws, s)) continue;
      const role = s.actor.staff.role;
      // Scope operational/financial broadcasts by role so kitchen/employee never receive unauthorized state.
      if (frame.type === 'shift.state') {
        if (hasPermission(s.actor.staff, 'open_drawer')) {
          send(ws, frame);
        } else if (hasPermission(s.actor.staff, 'take_payment')) {
          send(ws, { type: 'shift.status', open: frame.shift !== null });
        }
        continue;
      } else if (
        role === 'kitchen' &&
        (frame.type === 'order.state' || frame.type === 'table.state' || frame.type === 'tables.updated')
      ) {
        continue;
      }
      send(ws, frame);
    }
  };
  const broadcastTicket = (ticket: Ticket) => {
    for (const [ws, s] of sessions) {
      if (evictIfExpired(ws, s)) continue;
      if (s.stations?.has(ticket.station)) send(ws, { type: 'ticket.update', ticket });
    }
  };
  const refreshAllKds = () => {
    for (const [ws, s] of sessions) {
      if (evictIfExpired(ws, s)) continue;
      if (s.stations) send(ws, { type: 'kds.snapshot', tickets: hub.activeTickets([...s.stations]) });
    }
  };

  const evictTokenSessions = (token: string, notifyMessage?: string) => {
    for (const [client, s] of sessions) {
      if (s.token !== token) continue;
      sessions.delete(client);
      if (notifyMessage) send(client, { type: 'auth.error', message: notifyMessage });
    }
  };

  const evictTokenHashes = (hashes: string[], notifyMessage: string) => {
    if (hashes.length === 0) return;
    const target = new Set(hashes);
    for (const [client, s] of sessions) {
      if (!target.has(hashSessionToken(s.token)) && !target.has(s.token)) continue;
      sessions.delete(client);
      send(client, { type: 'auth.error', message: notifyMessage });
    }
  };

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (serveCaCert(opts.caCertPath, isTls, req, res)) return;
    if (
      handleHttpApi(
        hub,
        broadcast,
        opts,
        trustProxy,
        isTls,
        apiLimiter,
        throttle,
        ipLoginLimiter,
        evictTokenSessions,
        req,
        res,
      )
    ) {
      return;
    }
    serveStatic(staticDir, isTls, req, res);
  };
  const server: http.Server | https.Server = opts.tls
    ? https.createServer(
        {
          cert: opts.tls.cert,
          key: opts.tls.key,
          ca: opts.tls.ca,
          minVersion: 'TLSv1.2',
        },
        onRequest,
      )
    : http.createServer(onRequest);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxConnections = 500;
  const wss = new WebSocketServer({
    server,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    verifyClient: ({ req }: { req: http.IncomingMessage }) => {
      const ok = isAllowedOrigin(req, trustProxy);
      if (!ok) secLog('ws_origin_rejected', { ip: req.socket.remoteAddress, origin: req.headers.origin });
      return ok;
    },
  });

  const evictRevokedSessions = () => {
    for (const [client, s] of sessions) {
      if (evictIfExpired(client, s)) continue;
      const fresh = hub.resumeSessionDetails(s.token, false);
      if (!fresh) {
        sessions.delete(client);
        send(client, { type: 'auth.error', message: 'เซสชันหมดอายุหรือถูกระงับ กรุณาเข้าสู่ระบบใหม่' });
      } else {
        s.actor = { staff: fresh.staff, terminal_id: s.actor.terminal_id };
        s.expiresAtMs = Date.parse(fresh.expires_at);
      }
    }
  };

  const sessionSweep = setInterval(() => {
    for (const [client, s] of sessions) {
      evictIfExpired(client, s);
    }
    hub.pruneExpiredSessions();
  }, opts.sessionSweepIntervalMs ?? DEFAULT_SESSION_SWEEP_MS);
  sessionSweep.unref?.();

  // Detect and terminate half-open / zombie WebSocket connections (e.g., iPad Wi-Fi drop).
  const aliveSockets = new Set<WebSocket>();
  const wsHeartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (!aliveSockets.has(client)) {
        client.terminate();
        continue;
      }
      aliveSockets.delete(client);
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }
  }, opts.wsHeartbeatMs ?? DEFAULT_WS_HEARTBEAT_MS);
  wsHeartbeat.unref?.();

  server.on('close', () => {
    clearInterval(sessionSweep);
    clearInterval(wsHeartbeat);
    opts.sync?.stop();
  });

  wss.on('connection', (ws, req) => {
    const clientIp = req.socket.remoteAddress ?? 'unknown';
    const cookieToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    const ipCount = wsCountsByIp.get(clientIp) ?? 0;
    if (wss.clients.size > MAX_WS_CONNECTIONS || ipCount >= MAX_WS_PER_IP) {
      ws.close(1013, 'too many connections');
      return;
    }
    wsCountsByIp.set(clientIp, ipCount + 1);
    const wsKey = `ws:${nextWsId++}`;
    let preAuthFrames = 0;
    let lastReportAt = 0;
    aliveSockets.add(ws);
    ws.on('pong', () => {
      aliveSockets.add(ws);
    });

    const authTimer = setTimeout(() => {
      if (!sessions.has(ws) && ws.readyState === WebSocket.OPEN) {
        ws.close(1008, 'authentication timeout');
      }
    }, UNAUTH_WS_TIMEOUT_MS);
    authTimer.unref?.();

    ws.on('error', () => {
      // Prevent unhandled WebSocket protocol errors from crashing the Hub.
    });
    ws.on('close', () => {
      clearTimeout(authTimer);
      aliveSockets.delete(ws);
      sessions.delete(ws);
      const cur = (wsCountsByIp.get(clientIp) ?? 1) - 1;
      if (cur <= 0) wsCountsByIp.delete(clientIp);
      else wsCountsByIp.set(clientIp, cur);
    });
    ws.on('message', (raw) => {
      aliveSockets.add(ws);
      if (!sessions.has(ws)) {
        preAuthFrames += 1;
        if (preAuthFrames > MAX_PREAUTH_WS_FRAMES) {
          secLog('ws_preauth_flood', { ip: clientIp });
          ws.close(1008, 'too many pre-auth messages');
          return;
        }
      } else {
        const wsRetry = wsMsgLimiter.check(wsKey, Date.now(), true);
        if (wsRetry > 0) {
          secLog('ws_rate_limited', { ip: clientIp, staff_id: sessions.get(ws)?.actor.staff.id });
          send(ws, { type: 'error', message: `ส่งคำสั่งถี่เกินไป กรุณารออีก ${wsRetry} วินาที` });
          return;
        }
      }
      let frame: ClientFrame;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: 'error', message: 'invalid JSON' });
        return;
      }
      if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') {
        send(ws, { type: 'error', message: 'invalid frame' });
        return;
      }

      if (frame.type === 'auth.cookie') {
        const now = Date.now();
        const tokenLocked = ipTokenLimiter.check(clientIp, now, true);
        if (tokenLocked > 0) {
          send(ws, {
            type: 'auth.error',
            message: `ส่งคำขอถี่เกินไป กรุณารออีก ${tokenLocked} วินาที`,
            retry_after_s: tokenLocked,
          });
          return;
        }
        if (typeof frame.terminal_id !== 'string' || !frame.terminal_id.trim() || frame.terminal_id.length > 64) {
          send(ws, { type: 'auth.error', message: 'ไม่พบรหัสเครื่อง' });
          return;
        }
        if (!cookieToken) {
          send(ws, { type: 'auth.required' });
          return;
        }
        const details = hub.resumeSessionDetails(cookieToken, true);
        if (!details) {
          send(ws, { type: 'auth.error', message: sessionExpiredMessage(hub) });
          return;
        }
        const terminalId = frame.terminal_id.trim();
        sessions.set(ws, {
          actor: { staff: details.staff, terminal_id: terminalId },
          token: cookieToken,
          expiresAtMs: Date.parse(details.expires_at),
          stations: null,
        });
        send(ws, {
          type: 'auth.ok',
          staff: details.staff,
          expires_at: details.expires_at,
          expires_in_ms: details.expires_in_ms,
          snapshot: hub.snapshot(details.staff.role),
        });
        return;
      }

      if (frame.type === 'auth.login') {
        if (typeof frame.terminal_id !== 'string' || !frame.terminal_id.trim() || frame.terminal_id.length > 64) {
          send(ws, { type: 'auth.error', message: 'ไม่พบรหัสเครื่อง' });
          return;
        }
        const terminalId = frame.terminal_id.trim();
        const rawUser = typeof frame.username === 'string' ? frame.username.trim().toLowerCase() : '';
        const rawPass = typeof frame.password === 'string' ? frame.password : '';
        if (!rawUser || rawUser.length > 64 || rawPass.length > 128) {
          send(ws, { type: 'auth.error', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
          return;
        }
        const username = rawUser;
        const now = Date.now();
        const locked = Math.max(throttle.lockedFor(username, now), ipLoginLimiter.check(clientIp, now, false));
        if (locked > 0) {
          secLog('ws_login_locked', { ip: clientIp, username, retry_after_s: locked });
          send(ws, {
            type: 'auth.error',
            message: `ลองผิดหลายครั้ง กรุณารออีก ${locked} วินาที`,
            retry_after_s: locked,
          });
          return;
        }
        void hub
          .loginAsync(username, rawPass)
          .then((staff) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (!staff) {
              throttle.fail(username, Date.now());
              ipLoginLimiter.record(clientIp, Date.now());
              secLog('ws_login_failed', { ip: clientIp, username });
              send(ws, { type: 'auth.error', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
              return;
            }
            throttle.succeed(username);
            const existingSession = sessions.get(ws);
            if (existingSession) hub.endSession(existingSession.token);
            const token = hub.createSession(staff.id, terminalId);
            const details = hub.resumeSessionDetails(token, false)!;
            sessions.set(ws, {
              actor: { staff, terminal_id: terminalId },
              token,
              expiresAtMs: Date.parse(details.expires_at),
              stations: null,
            });
            send(ws, {
              type: 'auth.ok',
              staff,
              token,
              expires_at: details.expires_at,
              expires_in_ms: details.expires_in_ms,
              snapshot: hub.snapshot(staff.role),
            });
          })
          .catch(() => {
            send(ws, { type: 'auth.error', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
          });
        return;
      }

      if (frame.type === 'auth.token') {
        const now = Date.now();
        const tokenLocked = ipTokenLimiter.check(clientIp, now, true);
        if (tokenLocked > 0) {
          send(ws, {
            type: 'auth.error',
            message: `ส่งคำขอถี่เกินไป กรุณารออีก ${tokenLocked} วินาที`,
            retry_after_s: tokenLocked,
          });
          return;
        }
        const details = typeof frame.token === 'string' ? hub.resumeSessionDetails(frame.token, true) : null;
        if (
          !details ||
          typeof frame.terminal_id !== 'string' ||
          !frame.terminal_id.trim() ||
          frame.terminal_id.length > 64
        ) {
          send(ws, { type: 'auth.error', message: sessionExpiredMessage(hub) });
          return;
        }
        const terminalId = frame.terminal_id.trim();
        sessions.set(ws, {
          actor: { staff: details.staff, terminal_id: terminalId },
          token: frame.token,
          expiresAtMs: Date.parse(details.expires_at),
          stations: null,
        });
        send(ws, {
          type: 'auth.ok',
          staff: details.staff,
          token: frame.token,
          expires_at: details.expires_at,
          expires_in_ms: details.expires_in_ms,
          snapshot: hub.snapshot(details.staff.role),
        });
        return;
      }

      const session = sessions.get(ws);
      if (!session) {
        send(ws, { type: 'error', message: 'not authenticated' });
        return;
      }

      if (frame.type === 'auth.logout') {
        hub.endSession(session.token);
        sessions.delete(ws);
        return;
      }

      if (evictIfExpired(ws, session)) return;

      if (frame.type === 'ping') {
        send(ws, { type: 'pong', server_time: hub.now().toISOString() });
        return;
      }

      // Re-validate session against DB so deactivated/downgraded/password-reset staff lose access immediately.
      const freshDetails = hub.resumeSessionDetails(session.token, true);
      if (!freshDetails) {
        sessions.delete(ws);
        send(ws, { type: 'auth.error', message: 'เซสชันหมดอายุหรือถูกระงับ กรุณาเข้าสู่ระบบใหม่' });
        return;
      }
      session.actor = { staff: freshDetails.staff, terminal_id: session.actor.terminal_id };
      session.expiresAtMs = Date.parse(freshDetails.expires_at);

      if (frame.type === 'kds.subscribe') {
        const rawStations = Array.isArray(frame.stations) ? frame.stations : [];
        const stations = [
          ...new Set(
            rawStations.filter((s): s is string => typeof s === 'string' && s.trim().length > 0 && s.length <= 40),
          ),
        ].slice(0, 20);
        session.stations = new Set(stations);
        try {
          send(ws, { type: 'kds.snapshot', tickets: hub.activeTickets(stations) });
        } catch (e) {
          console.error(e);
          send(ws, { type: 'error', message: 'internal error' });
        }
        return;
      }

      if (frame.type === 'settings.get') {
        try {
          send(ws, { type: 'settings.data', settings: hub.getStoreSettings(session.actor) });
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof HubError ? e.message : 'internal error' });
        }
        return;
      }

      if (frame.type === 'staff.list') {
        try {
          send(ws, { type: 'staff.data', staff: hub.listStaff(session.actor) });
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof HubError ? e.message : 'internal error' });
        }
        return;
      }

      if (frame.type === 'history.list') {
        try {
          const data = hub.listHistory(session.actor, frame.business_day);
          send(ws, { type: 'history.data', business_day: data.business_day, entries: data.entries });
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof HubError ? e.message : 'internal error' });
        }
        return;
      }

      if (frame.type === 'report.sales') {
        const now = Date.now();
        if (now - lastReportAt < 300) {
          send(ws, { type: 'error', message: 'กรุณารอสักครู่ก่อนโหลดรายงานอีกครั้ง' });
          return;
        }
        lastReportAt = now;
        try {
          send(ws, { type: 'report.sales_data', report: hub.salesReport(session.actor, frame.from_day, frame.to_day) });
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof HubError ? e.message : 'internal error' });
        }
        return;
      }

      if (frame.type === 'inventory.get') {
        try {
          send(ws, { type: 'inventory.data', inventory: hub.getInventory(session.actor) });
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof HubError ? e.message : 'internal error' });
        }
        return;
      }

      if (frame.type === 'system.status') {
        if (session.actor.staff.role !== 'owner') {
          send(ws, { type: 'error', message: 'permission denied: owner only' });
          return;
        }
        try {
          const status: SystemStatus = {
            backups: opts.backup?.listBackups() ?? [],
            sync: opts.sync?.getStatus(),
          };
          send(ws, { type: 'system.status_data', status });
        } catch (e) {
          console.error(e);
          send(ws, { type: 'error', message: 'internal error' });
        }
        return;
      }

      if (frame.type === 'sync.flush') {
        if (session.actor.staff.role !== 'owner') {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'permission denied: owner only',
          });
          return;
        }
        if (!opts.sync) {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'ระบบซิงก์คลาวด์ยังไม่ถูกเปิดใช้งาน',
          });
          return;
        }
        const now = Date.now();
        if (now - lastSyncFlushAt < SYNC_FLUSH_COOLDOWN_MS) {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'กรุณารอสักครู่ก่อนสั่งซิงก์อีกครั้ง',
          });
          return;
        }
        lastSyncFlushAt = now;
        void opts.sync
          .flushNow()
          .then((syncStatus) => {
            send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
            const status: SystemStatus = {
              backups: opts.backup?.listBackups() ?? [],
              sync: syncStatus,
            };
            send(ws, { type: 'system.status_data', status });
          })
          .catch((e) => {
            console.error(e);
            send(ws, {
              type: 'error',
              idempotency_key: frame.idempotency_key,
              message: 'sync failed',
            });
          });
        return;
      }

      if (frame.type === 'backup.create') {
        if (session.actor.staff.role !== 'owner') {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'permission denied: owner only',
          });
          return;
        }
        if (!opts.backup) {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'ระบบสำรองข้อมูลถูกปิดใช้งานชั่วคราว',
          });
          return;
        }
        const now = Date.now();
        if (now - lastBackupCreateAt < BACKUP_CREATE_COOLDOWN_MS) {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'กรุณารอสักครู่ก่อนสำรองข้อมูลอีกครั้ง',
          });
          return;
        }
        try {
          lastBackupCreateAt = now;
          opts.backup.createSnapshot();
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          const status: SystemStatus = {
            backups: opts.backup?.listBackups() ?? [],
            sync: opts.sync?.getStatus(),
          };
          send(ws, { type: 'system.status_data', status });
        } catch (e) {
          console.error(e);
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: 'backup failed',
          });
        }
        return;
      }

      if (frame.type === 'sessions.list') {
        try {
          send(ws, { type: 'sessions.data', sessions: hub.listActiveSessions(session.actor, session.token) });
        } catch (e) {
          send(ws, { type: 'error', message: e instanceof HubError ? e.message : 'internal error' });
        }
        return;
      }

      if (frame.type === 'session.revoke') {
        try {
          const res = hub.revokeSession(session.actor, session.token, {
            idempotency_key: frame.idempotency_key,
            session_id: frame.session_id,
          });
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          send(ws, { type: 'sessions.data', sessions: res.sessions });
          evictTokenHashes(res.revokedHashes, 'เจ้าของร้านได้ยกเลิกเซสชันนี้ กรุณาเข้าสู่ระบบใหม่');
        } catch (e) {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: e instanceof HubError ? e.message : 'internal error',
          });
        }
        return;
      }

      if (frame.type === 'sessions.revoke_all') {
        try {
          const res = hub.revokeAllSessions(session.actor, session.token, {
            idempotency_key: frame.idempotency_key,
            include_self: frame.include_self,
          });
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          send(ws, { type: 'sessions.data', sessions: res.sessions });
          evictTokenHashes(res.revokedHashes, 'เจ้าของร้านได้ยกเลิกเซสชันทั้งหมด กรุณาเข้าสู่ระบบใหม่');
        } catch (e) {
          send(ws, {
            type: 'error',
            idempotency_key: frame.idempotency_key,
            message: e instanceof HubError ? e.message : 'internal error',
          });
        }
        return;
      }

      if (frame.type === 'printer.discover') {
        if (!hasPermission(session.actor.staff, 'manage_settings')) {
          send(ws, { type: 'error', message: 'permission denied: manage_settings' });
          return;
        }
        const now = Date.now();
        if (now - lastPrinterDiscoverAt < 5_000) {
          send(ws, { type: 'error', message: 'กรุณารอสักครู่ก่อนค้นหาเครื่องพิมพ์อีกครั้ง' });
          return;
        }
        lastPrinterDiscoverAt = now;
        void discoverLanPrinters().then(
          (printers) => send(ws, { type: 'printer.discovered', printers }),
          (err: unknown) =>
            send(ws, {
              type: 'error',
              message: err instanceof Error ? err.message : 'ค้นหาเครื่องพิมพ์ไม่สำเร็จ',
            }),
        );
        return;
      }

      if (frame.type === 'printer.test') {
        if (!hasPermission(session.actor.staff, 'manage_settings')) {
          send(ws, { type: 'error', message: 'permission denied: manage_settings' });
          return;
        }
        const now = Date.now();
        if (now - lastPrinterTestAt < PRINTER_TEST_COOLDOWN_MS) {
          send(ws, { type: 'error', message: 'กรุณารอสักครู่ก่อนทดสอบพิมพ์อีกครั้ง' });
          return;
        }
        lastPrinterTestAt = now;
        if (!opts.printer) {
          send(ws, {
            type: 'printer.test_result',
            station: frame.station,
            ok: false,
            message: 'ระบบพิมพ์ยังไม่พร้อมใช้งาน',
          });
          return;
        }
        void opts.printer.testPrinterLive(frame.station).then((res) => {
          send(ws, {
            type: 'printer.test_result',
            station: frame.station,
            ok: res.ok,
            message: res.ok ? `ทดสอบพิมพ์ไปยัง ${res.name} (${res.host}:${res.port}) สำเร็จ` : res.error,
          });
        });
        return;
      }

      if (!isCommand(frame)) {
        send(ws, { type: 'error', message: `unknown frame type ${(frame as { type: string }).type}` });
        return;
      }
      const idempotency_key = typeof frame.idempotency_key === 'string' ? frame.idempotency_key : undefined;
      const wasReplay = Boolean(idempotency_key && hub.hasIdempotencyKey(idempotency_key));
      try {
        const result = dispatch(hub, session.actor, frame);
        if (result.kind === 'tables') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          broadcast({ type: 'tables.updated', tables: result.tables });
        } else if (result.kind === 'table_state') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          broadcast({ type: 'table.state', table: result.table });
        } else if (result.kind === 'menu') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          broadcast({ type: 'menu.updated', menu_items: result.menu_items, menu_categories: result.menu_categories });
          broadcast({ type: 'modifiers.updated', modifiers: result.modifiers });
        } else if (result.kind === 'modifiers') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          broadcast({ type: 'modifiers.updated', modifiers: result.modifiers });
        } else if (result.kind === 'settings') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          send(ws, { type: 'settings.data', settings: result.settings });
          broadcast({ type: 'store.updated', store_info: result.store_info });
          opts.printer?.reload(result.settings.printers);
          opts.printer?.setLogo(result.settings.store_logo ?? '');
          opts.printer?.setReceiptTemplate(result.settings.receipt_template);
          opts.sync?.reload();
          evictRevokedSessions();
        } else if (result.kind === 'staff') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          send(ws, { type: 'staff.data', staff: result.staff });
          evictRevokedSessions();
        } else if (result.kind === 'inventory') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          send(ws, { type: 'inventory.data', inventory: result.inventory });
        } else if (result.kind === 'receipt') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key, order_id: result.receipt.order_id });
          send(ws, { type: 'receipt.issued', receipt: result.receipt, printed: true });
          if (!wasReplay && result.shouldPrint !== false) {
            safePrint('receipt', () => opts.printer?.printReceipt(result.receipt));
          }
        } else if (result.kind === 'prebill') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key, order_id: result.prebill.order_id });
          send(ws, { type: 'order.prebill_issued', prebill: result.prebill });
          if (!wasReplay) safePrint('prebill', () => opts.printer?.printPreBill(result.prebill));
        } else if (result.kind === 'shift') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          broadcast({ type: 'shift.state', shift: result.shift });
          if (result.zreport) {
            send(ws, { type: 'shift.zreport', report: result.zreport });
            if (!wasReplay) safePrint('zreport', () => opts.printer?.printZReport(result.zreport!));
          }
          if (!wasReplay && result.openDrawer) safePrint('drawer', () => opts.printer?.openDrawer());
        } else if (result.kind === 'availability') {
          send(ws, { type: 'ack', idempotency_key: frame.idempotency_key });
          broadcast({
            type: 'availability.updated',
            menu_item_id: result.menu_item_id,
            available: result.available,
          });
        } else {
          send(ws, {
            type: 'ack',
            idempotency_key: frame.idempotency_key,
            order_id: result.ackOrderId ?? result.orders[0]?.id,
          });
          const tableIds = new Set(result.tableIds ?? []);
          for (const o of result.orders) {
            broadcast({ type: 'order.state', order: o });
            if (o.table_id) tableIds.add(o.table_id);
          }
          for (const tid of tableIds) broadcast({ type: 'table.state', table: hub.getTableState(tid) });
          for (const t of result.tickets ?? []) broadcastTicket(t);
          if (result.refreshKds) refreshAllKds();
          if (!wasReplay && result.printTickets && result.tickets) {
            safePrint('tickets', () => opts.printer?.printTickets(result.tickets!));
          }
          if (!wasReplay && result.openDrawer) safePrint('drawer', () => opts.printer?.openDrawer());
          if (result.receipt) {
            const shouldPrint = result.printReceipt !== false;
            send(ws, { type: 'receipt.issued', receipt: result.receipt, printed: shouldPrint });
            if (!wasReplay && shouldPrint) safePrint('receipt', () => opts.printer?.printReceipt(result.receipt!));
          }
          if (result.refreshShift) {
            broadcast({ type: 'shift.state', shift: hub.getActiveShift() });
          }
        }
        opts.sync?.notifyNewEvent();
      } catch (e) {
        if (e instanceof HubError) {
          if (/permission denied/i.test(e.message)) {
            secLog('ws_rbac_denied', { ip: clientIp, staff_id: session.actor.staff.id, type: frame.type });
          }
          send(ws, { type: 'error', idempotency_key, message: e.message });
        } else {
          console.error(e);
          send(ws, { type: 'error', idempotency_key, message: 'internal error' });
        }
      }
    });
  });

  const scheme = opts.tls ? 'https' : 'http';
  server.listen(opts.port, () => {
    console.log(`hub listening on ${scheme}://0.0.0.0:${opts.port}`);
  });
  return server;
}

function serveCaCert(
  caCertPath: string | undefined,
  isTls: boolean,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  if (!caCertPath) return false;
  let pathname: string;
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    return false;
  }
  if (pathname !== '/ca.crt') return false;
  const secHeaders = responseSecurityHeaders(isTls);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...secHeaders, allow: 'GET, HEAD', 'content-type': 'text/plain' });
    res.end('method not allowed');
    return true;
  }
  try {
    const content = fs.readFileSync(caCertPath);
    res.writeHead(200, {
      ...secHeaders,
      'cache-control': 'no-store',
      'content-type': 'application/x-x509-ca-cert',
      'content-disposition': 'attachment; filename="pos-store-ca.crt"',
      'content-length': String(content.length),
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch {
    res.writeHead(404, { ...secHeaders, 'content-type': 'text/plain' });
    res.end('CA certificate not found');
  }
  return true;
}

/**
 * Lightweight companion HTTP server when running Hub natively over HTTPS:
 * - Serves GET /ca.crt over plain HTTP so iPads can install the Store Root CA before trusting HTTPS.
 * - Redirects all other requests (302) to https://<host>:<httpsPort><path> strictly for allowlisted local hosts.
 */
export function startHttpRedirectServer(opts: {
  httpPort: number;
  httpsPort: number;
  caCertPath?: string;
  allowedHosts?: string[];
}): http.Server {
  const buildAllowedHostSet = (): Set<string> => {
    const set = new Set<string>(['localhost', '127.0.0.1', '::1']);
    const hn = os.hostname().trim().toLowerCase();
    if (hn) {
      set.add(hn);
      set.add(`${hn}.local`);
    }
    for (const ip of detectLanIps()) set.add(ip.toLowerCase());
    for (const h of opts.allowedHosts ?? []) {
      const clean = h
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
      if (clean) set.add(clean);
    }
    return set;
  };
  const server = http.createServer((req, res) => {
    if (serveCaCert(opts.caCertPath, false, req, res)) return;
    const rawHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    let hostname = 'localhost';
    if (rawHost) {
      try {
        hostname = new URL(`http://${rawHost}`).hostname.toLowerCase().replace(/^\[|\]$/g, '');
      } catch {
        res.writeHead(400, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
        res.end('bad host');
        return;
      }
      const allowed = buildAllowedHostSet();
      const localAddr = req.socket.localAddress?.replace(/^::ffff:/, '').toLowerCase();
      if (localAddr) allowed.add(localAddr);
      if (!allowed.has(hostname)) {
        secLog('redirect_host_rejected', { ip: req.socket.remoteAddress, host: hostname });
        res.writeHead(400, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
        res.end('bad host');
        return;
      }
    }
    const safeHost = hostname.includes(':') ? `[${hostname}]` : hostname;
    let safePath: string;
    try {
      const parsed = new URL(req.url ?? '/', 'http://localhost');
      safePath = `${parsed.pathname}${parsed.search}`;
    } catch {
      safePath = '/';
    }
    const portSuffix = opts.httpsPort === 443 ? '' : `:${opts.httpsPort}`;
    const location = `https://${safeHost}${portSuffix}${safePath}`;
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      location,
      'cache-control': 'no-store',
    });
    res.end();
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.maxConnections = 200;
  server.listen(opts.httpPort, () => {
    console.log(`http redirect listening on http://0.0.0.0:${opts.httpPort} -> https://:${opts.httpsPort}`);
  });
  return server;
}

function dispatch(hub: Hub, actor: Actor, frame: Command): CommandResult {
  if (actor.staff.role === 'kitchen' && frame.type !== 'kitchen.set_status') {
    throw new HubError('สิทธิ์ครัวใช้งานได้เฉพาะหน้าจอครัว');
  }
  const oneOrder = (
    o: OrderView,
    extra: Partial<Omit<Extract<CommandResult, { kind: 'order' }>, 'kind' | 'orders'>> = {},
  ): CommandResult => ({
    kind: 'order',
    orders: [o],
    ...extra,
  });

  switch (frame.type) {
    case 'order.open':
      return oneOrder(
        hub.openOrder(actor, {
          idempotency_key: frame.idempotency_key,
          table_id: frame.table_id ?? null,
          guest_count: frame.guest_count ?? null,
        }),
      );
    case 'order.set_guests':
      return oneOrder(
        hub.setGuests(actor, {
          idempotency_key: frame.idempotency_key,
          order_id: frame.order_id,
          guest_count: frame.guest_count,
        }),
      );
    case 'order.void': {
      const o = hub.voidOrder(actor, {
        idempotency_key: frame.idempotency_key,
        order_id: frame.order_id,
        reason: frame.reason,
      });
      return oneOrder(o, { tickets: hub.getTickets(o.id) });
    }
    case 'item.add':
      return oneOrder(
        hub.addItem(actor, {
          idempotency_key: frame.idempotency_key,
          order_id: frame.order_id,
          menu_item_id: frame.menu_item_id,
          qty: frame.qty,
          modifiers: frame.modifiers ?? [],
          note: frame.note,
        }),
      );
    case 'item.remove':
      return oneOrder(
        hub.removeItem(actor, { idempotency_key: frame.idempotency_key, order_item_id: frame.order_item_id }),
      );
    case 'order.send': {
      const sent = hub.sendOrder(actor, { idempotency_key: frame.idempotency_key, order_id: frame.order_id });
      return oneOrder(sent.order, { tickets: sent.tickets, printTickets: true });
    }
    case 'item.void': {
      const o = hub.voidItem(actor, {
        idempotency_key: frame.idempotency_key,
        order_item_id: frame.order_item_id,
        reason: frame.reason,
      });
      return oneOrder(o, { tickets: hub.getTickets(o.id) });
    }
    case 'kitchen.set_status': {
      const o = hub.setKitchenStatus(actor, {
        idempotency_key: frame.idempotency_key,
        order_item_ids: frame.order_item_ids,
        status: frame.status,
      });
      return oneOrder(o, { tickets: hub.getTickets(o.id) });
    }
    case 'payment.record': {
      // Never forward client-supplied verified_mode; Hub enforces manual_verified for client PromptPay.
      const res = hub.recordPayment(actor, {
        idempotency_key: frame.idempotency_key,
        order_id: frame.order_id,
        method: frame.method,
        amount_satang: frame.amount_satang,
        tendered_satang: frame.tendered_satang,
        slip_image_url: frame.slip_image_url,
      });
      return oneOrder(res.order, { openDrawer: res.openDrawer, refreshShift: true });
    }
    case 'order.close': {
      const res = hub.closeOrder(actor, { idempotency_key: frame.idempotency_key, order_id: frame.order_id });
      return oneOrder(res.order, {
        receipt: res.receipt,
        printReceipt: frame.print_receipt !== false,
        refreshShift: true,
        refreshKds: true,
      });
    }
    case 'order.prebill':
      return {
        kind: 'prebill',
        prebill: hub.printPreBill(actor, { idempotency_key: frame.idempotency_key, order_id: frame.order_id }),
      };
    case 'receipt.print': {
      const res = hub.printReceipt(actor, { idempotency_key: frame.idempotency_key, order_id: frame.order_id });
      return {
        kind: 'receipt',
        receipt: res.receipt,
        shouldPrint: res.shouldPrint,
      };
    }
    case 'receipt.reprint':
      return {
        kind: 'receipt',
        receipt: hub.reprintReceipt(actor, { idempotency_key: frame.idempotency_key, order_id: frame.order_id }),
      };
    case 'receipt.issue_full_tax':
      return {
        kind: 'receipt',
        receipt: hub.issueFullTaxInvoice(actor, {
          idempotency_key: frame.idempotency_key,
          order_id: frame.order_id,
          customer: frame.customer,
        }),
      };
    case 'shift.open':
      return {
        kind: 'shift',
        shift: hub.openShift(actor, {
          idempotency_key: frame.idempotency_key,
          opening_cash_satang: frame.opening_cash_satang,
        }),
      };
    case 'shift.close': {
      const zreport = hub.closeShift(actor, {
        idempotency_key: frame.idempotency_key,
        counted_cash_satang: frame.counted_cash_satang,
        note: frame.note,
      });
      return { kind: 'shift', shift: null, zreport };
    }
    case 'drawer.paid_out': {
      const res = hub.paidOut(actor, {
        idempotency_key: frame.idempotency_key,
        amount_satang: frame.amount_satang,
        reason: frame.reason,
      });
      return {
        kind: 'shift',
        shift: res.shift,
        openDrawer: res.openDrawer,
      };
    }
    case 'drawer.open': {
      const res = hub.openDrawer(actor, { idempotency_key: frame.idempotency_key, reason: frame.reason });
      return { kind: 'shift', shift: hub.getActiveShift(), openDrawer: res.openDrawer };
    }
    case 'order.move_table': {
      const res = hub.moveTable(actor, {
        idempotency_key: frame.idempotency_key,
        order_id: frame.order_id,
        to_table_id: frame.to_table_id,
      });
      return oneOrder(res.order, { tableIds: res.affected_table_ids, refreshKds: true });
    }
    case 'order.merge': {
      const res = hub.mergeOrders(actor, {
        idempotency_key: frame.idempotency_key,
        source_order_id: frame.source_order_id,
        target_order_id: frame.target_order_id,
      });
      return {
        kind: 'order',
        orders: [res.source, res.target],
        ackOrderId: res.target.id,
        tableIds: res.affected_table_ids,
        refreshKds: true,
      };
    }
    case 'discount.apply':
      return oneOrder(
        hub.applyDiscount(actor, {
          idempotency_key: frame.idempotency_key,
          order_id: frame.order_id,
          order_item_id: frame.order_item_id,
          kind: frame.kind,
          value_bp: frame.value_bp,
          amount_satang: frame.amount_satang,
          reason: frame.reason,
        }),
      );
    case 'discount.remove':
      return oneOrder(
        hub.removeDiscount(actor, { idempotency_key: frame.idempotency_key, discount_id: frame.discount_id }),
      );
    case 'item.set_availability': {
      const res = hub.setItemAvailability(actor, {
        idempotency_key: frame.idempotency_key,
        menu_item_id: frame.menu_item_id,
        available: frame.available,
      });
      return { kind: 'availability', menu_item_id: res.menu_item_id, available: res.available };
    }
    case 'menu.add':
      return {
        kind: 'menu',
        menu_items: hub.addMenuItem(actor, {
          idempotency_key: frame.idempotency_key,
          name_th: frame.name_th,
          name_en: frame.name_en,
          price_satang: frame.price_satang,
          category: frame.category,
          station: frame.station,
          image_url: frame.image_url ?? null,
          sort_order: frame.sort_order,
          options: frame.options,
        }),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'menu.update':
      return {
        kind: 'menu',
        menu_items: hub.updateMenuItem(actor, {
          idempotency_key: frame.idempotency_key,
          menu_item_id: frame.menu_item_id,
          name_th: frame.name_th,
          name_en: frame.name_en,
          price_satang: frame.price_satang,
          category: frame.category,
          station: frame.station,
          image_url: frame.image_url ?? null,
          sort_order: frame.sort_order,
          options: frame.options,
        }),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'menu.remove':
      return {
        kind: 'menu',
        menu_items: hub.removeMenuItem(actor, {
          idempotency_key: frame.idempotency_key,
          menu_item_id: frame.menu_item_id,
        }),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'menu.reorder':
      return {
        kind: 'menu',
        menu_items: hub.reorderMenuItems(actor, {
          idempotency_key: frame.idempotency_key,
          category: frame.category,
          item_ids: frame.item_ids,
        }),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'category.add':
      hub.addCategory(actor, { idempotency_key: frame.idempotency_key, name: frame.name });
      return {
        kind: 'menu',
        menu_items: hub.listMenu(),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'category.rename':
      hub.renameCategory(actor, {
        idempotency_key: frame.idempotency_key,
        category_id: frame.category_id,
        name: frame.name,
      });
      return {
        kind: 'menu',
        menu_items: hub.listMenu(),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'category.remove':
      hub.removeCategory(actor, { idempotency_key: frame.idempotency_key, category_id: frame.category_id });
      return {
        kind: 'menu',
        menu_items: hub.listMenu(),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'category.reorder':
      hub.reorderCategories(actor, { idempotency_key: frame.idempotency_key, category_ids: frame.category_ids });
      return {
        kind: 'menu',
        menu_items: hub.listMenu(),
        menu_categories: hub.listCategories(),
        modifiers: hub.listModifiers(),
      };
    case 'modifier.add':
      return {
        kind: 'modifiers',
        modifiers: hub.addModifier(actor, {
          idempotency_key: frame.idempotency_key,
          menu_item_id: frame.menu_item_id ?? null,
          name: frame.name,
          price_delta_satang: frame.price_delta_satang,
        }),
      };
    case 'modifier.remove':
      return {
        kind: 'modifiers',
        modifiers: hub.removeModifier(actor, {
          idempotency_key: frame.idempotency_key,
          modifier_id: frame.modifier_id,
        }),
      };
    case 'settings.update': {
      const res = hub.updateStoreSettings(actor, {
        idempotency_key: frame.idempotency_key,
        settings: frame.settings,
      });
      return { kind: 'settings', settings: res.settings, store_info: res.store_info };
    }
    case 'staff.add':
      return {
        kind: 'staff',
        staff: hub.addStaff(actor, {
          idempotency_key: frame.idempotency_key,
          username: frame.username,
          name: frame.name,
          password: frame.password,
          role: frame.role,
        }),
      };
    case 'staff.update':
      return {
        kind: 'staff',
        staff: hub.updateStaff(actor, {
          idempotency_key: frame.idempotency_key,
          staff_id: frame.staff_id,
          name: frame.name,
          role: frame.role,
          active: frame.active,
          password: frame.password,
        }),
      };
    case 'payment.refund': {
      const res = hub.refundPayment(actor, {
        idempotency_key: frame.idempotency_key,
        order_id: frame.order_id,
        method: frame.method,
        amount_satang: frame.amount_satang,
        reason: frame.reason,
      });
      return oneOrder(res.order, { openDrawer: res.openDrawer, refreshShift: true });
    }
    case 'table.add':
      return {
        kind: 'tables',
        tables: hub.addTable(actor, {
          idempotency_key: frame.idempotency_key,
          label: frame.label,
          zone: frame.zone ?? null,
        }),
      };
    case 'table.remove':
      return {
        kind: 'tables',
        tables: hub.removeTable(actor, { idempotency_key: frame.idempotency_key, table_id: frame.table_id }),
      };
    case 'table.reserve':
      return {
        kind: 'table_state',
        table: hub.reserveTable(actor, {
          idempotency_key: frame.idempotency_key,
          table_id: frame.table_id,
          name: frame.name,
          phone: frame.phone,
          time: frame.time,
          guests: frame.guests,
          note: frame.note,
        }),
      };
    case 'table.cancel_reserve':
      return {
        kind: 'table_state',
        table: hub.cancelReservation(actor, { idempotency_key: frame.idempotency_key, table_id: frame.table_id }),
      };
    case 'ingredient.add':
      return {
        kind: 'inventory',
        inventory: hub.addIngredient(actor, {
          idempotency_key: frame.idempotency_key,
          name: frame.name,
          unit: frame.unit,
          low_stock_threshold: frame.low_stock_threshold,
          initial_qty: frame.initial_qty,
        }),
      };
    case 'ingredient.update':
      return {
        kind: 'inventory',
        inventory: hub.updateIngredient(actor, {
          idempotency_key: frame.idempotency_key,
          ingredient_id: frame.ingredient_id,
          name: frame.name,
          unit: frame.unit,
          low_stock_threshold: frame.low_stock_threshold,
        }),
      };
    case 'ingredient.remove':
      return {
        kind: 'inventory',
        inventory: hub.removeIngredient(actor, {
          idempotency_key: frame.idempotency_key,
          ingredient_id: frame.ingredient_id,
        }),
      };
    case 'recipe.set':
      return {
        kind: 'inventory',
        inventory: hub.setRecipe(actor, {
          idempotency_key: frame.idempotency_key,
          menu_item_id: frame.menu_item_id,
          items: frame.items,
        }),
      };
    case 'stock.adjust':
      return {
        kind: 'inventory',
        inventory: hub.adjustStock(actor, {
          idempotency_key: frame.idempotency_key,
          ingredient_id: frame.ingredient_id,
          kind: frame.kind,
          qty: frame.qty,
          ref: frame.ref,
        }),
      };
    default:
      throw new HubError(`unknown frame type ${(frame as { type: string }).type}`);
  }
}

function handleHttpApi(
  hub: Hub,
  broadcast: (frame: ServerFrame) => void,
  opts: ServerOptions,
  trustProxy: boolean,
  isTls: boolean,
  apiLimiter: FixedWindowLimiter,
  throttle: LoginThrottle,
  ipLoginLimiter: FixedWindowLimiter,
  evictTokenSessions: (token: string, notifyMessage?: string) => void,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const secHeaders = responseSecurityHeaders(isTls);
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    res.writeHead(400, { ...secHeaders, 'content-type': 'text/plain' });
    res.end('bad request');
    return true;
  }
  if (!url.pathname.startsWith('/api/')) return false;

  const json = (status: number, body: unknown, extraHeaders?: Record<string, string>) => {
    res.writeHead(status, {
      ...secHeaders,
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders,
    });
    res.end(JSON.stringify(body));
  };

  // Lightweight unauthenticated healthcheck for Docker / watchdogs (verifies SQLite liveness).
  if (url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      hub.db.prepare('SELECT 1').get();
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...secHeaders, 'cache-control': 'no-store' });
        res.end();
      } else {
        json(200, { ok: true, status: 'healthy', uptime_s: Math.floor(process.uptime()) });
      }
    } catch {
      json(503, { ok: false, status: 'unhealthy' });
    }
    return true;
  }

  const clientIp = req.socket.remoteAddress ?? 'unknown';
  const retryAfter = apiLimiter.check(clientIp, Date.now(), true);
  if (retryAfter > 0) {
    secLog('http_rate_limited', { ip: clientIp, path: url.pathname, retry_after_s: retryAfter });
    json(429, { message: 'too many requests', retry_after_s: retryAfter }, { 'retry-after': String(retryAfter) });
    return true;
  }

  // Cookie-based login: POST /api/auth/login -> sets HttpOnly SameSite=Strict 8-hour pos_session cookie.
  if (url.pathname === '/api/auth/login' && req.method === 'POST') {
    if (!isAllowedOrigin(req, trustProxy)) {
      secLog('http_origin_rejected', { ip: clientIp, path: url.pathname, origin: req.headers.origin });
      json(403, { message: 'forbidden origin' });
      return true;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_AUTH_BODY_BYTES) {
        if (!tooLarge) {
          tooLarge = true;
          json(413, { message: 'payload too large' }, { connection: 'close' });
          req.destroy();
        }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return;
      let body: { username?: unknown; password?: unknown; terminal_id?: unknown };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof body;
      } catch {
        json(400, { message: 'invalid request body' });
        return;
      }
      if (
        !body ||
        typeof body !== 'object' ||
        typeof body.terminal_id !== 'string' ||
        !body.terminal_id.trim() ||
        body.terminal_id.length > 64
      ) {
        json(400, { message: 'ไม่พบรหัสเครื่อง' });
        return;
      }
      const terminalId = body.terminal_id.trim();
      const rawUser = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      const rawPass = typeof body.password === 'string' ? body.password : '';
      if (!rawUser || rawUser.length > 64 || rawPass.length > 128) {
        json(401, { message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
        return;
      }
      const now = Date.now();
      const locked = Math.max(throttle.lockedFor(rawUser, now), ipLoginLimiter.check(clientIp, now, false));
      if (locked > 0) {
        secLog('http_login_locked', { ip: clientIp, username: rawUser, retry_after_s: locked });
        json(
          429,
          { message: `ลองผิดหลายครั้ง กรุณารออีก ${locked} วินาที`, retry_after_s: locked },
          { 'retry-after': String(locked) },
        );
        return;
      }
      void hub
        .loginAsync(rawUser, rawPass)
        .then((staff) => {
          if (!staff) {
            throttle.fail(rawUser, Date.now());
            ipLoginLimiter.record(clientIp, Date.now());
            secLog('http_login_failed', { ip: clientIp, username: rawUser });
            json(401, { message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
            return;
          }
          throttle.succeed(rawUser);
          const prevCookieToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
          if (prevCookieToken) {
            hub.endSession(prevCookieToken);
            evictTokenSessions(prevCookieToken);
          }
          const token = hub.createSession(staff.id, terminalId);
          const details = hub.resumeSessionDetails(token, false)!;
          const maxAgeSec = Math.floor(hub.sessionTtlMs() / 1000);
          json(
            200,
            {
              ok: true,
              staff,
              expires_at: details.expires_at,
              expires_in_ms: details.expires_in_ms,
            },
            { 'set-cookie': buildSessionCookie(req, token, maxAgeSec, trustProxy) },
          );
        })
        .catch(() => {
          json(500, { message: 'internal error' });
        });
    });
    return true;
  }

  // Cookie-based logout: POST /api/auth/logout -> revokes session & clears pos_session cookie.
  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    if (!isAllowedOrigin(req, trustProxy)) {
      secLog('http_origin_rejected', { ip: clientIp, path: url.pathname, origin: req.headers.origin });
      json(403, { message: 'forbidden origin' });
      return true;
    }
    const cookieToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (cookieToken) {
      hub.endSession(cookieToken);
      evictTokenSessions(cookieToken, 'ออกจากระบบแล้ว กรุณาเข้าสู่ระบบใหม่');
    }
    json(200, { ok: true }, { 'set-cookie': buildSessionCookie(req, '', 0, trustProxy) });
    return true;
  }

  // Admin backup download: GET /api/admin/backup?file=<name> (read-only; never creates a new snapshot on GET).
  if (url.pathname === '/api/admin/backup' && req.method === 'GET') {
    const authHdr = req.headers.authorization;
    const match = typeof authHdr === 'string' ? /^Bearer\s+(.+)$/i.exec(authHdr.trim()) : null;
    const token = match ? match[1]!.trim() : (parseCookie(req.headers.cookie, SESSION_COOKIE_NAME) ?? '');
    const staff = hub.resumeSession(token);
    if (!staff || staff.role !== 'owner') {
      secLog('backup_access_denied', { ip: clientIp, role: staff?.role ?? 'anonymous' });
      json(403, { message: 'permission denied' });
      return true;
    }
    if (!opts.backup) {
      json(503, { message: 'backup service unavailable' });
      return true;
    }
    try {
      const requested = url.searchParams.get('file');
      const targetName = requested ?? opts.backup.listBackups()[0]?.filename;
      const file = targetName ? opts.backup.resolveFile(targetName) : null;
      if (!file) {
        json(404, { message: 'backup file not found' });
        return true;
      }
      const basename = path.basename(file);
      res.writeHead(200, {
        ...secHeaders,
        'cache-control': 'no-store',
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${basename}"`,
      });
      const stream = fs.createReadStream(file);
      stream.on('error', (err) => {
        console.error('backup stream error:', err);
        if (!res.headersSent) json(500, { message: 'backup failed' });
        else res.destroy();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (e) {
      console.error('backup error:', e);
      json(500, { message: 'backup failed' });
    }
    return true;
  }

  // PromptPay automatic confirmation webhook: POST /api/promptpay/webhook
  if (url.pathname === '/api/promptpay/webhook' && req.method === 'POST') {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_WEBHOOK_BYTES) {
        if (!tooLarge) {
          tooLarge = true;
          json(413, { message: 'payload too large' }, { connection: 'close' });
          req.destroy();
        }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = JSON.parse(raw) as {
          idempotency_key: string;
          order_id: string;
          amount_satang: number;
          charge_id?: string;
        };
        const sig =
          typeof req.headers['x-webhook-signature'] === 'string' ? req.headers['x-webhook-signature'] : undefined;
        const ts =
          typeof req.headers['x-webhook-timestamp'] === 'string' ? req.headers['x-webhook-timestamp'] : undefined;
        const order = hub.confirmPromptPayWebhook(raw, sig, body, ts);
        broadcast({ type: 'order.state', order });
        broadcast({ type: 'shift.state', shift: hub.getActiveShift() });
        opts.sync?.notifyNewEvent();
        json(200, { ok: true, order_id: order.id, due_satang: order.due_satang });
      } catch (e) {
        if (e instanceof HubError) {
          const isAuthErr = /signature|not configured|timestamp/i.test(e.message);
          if (isAuthErr) secLog('webhook_rejected', { ip: clientIp, reason: e.message });
          json(isAuthErr ? 403 : 400, { message: e.message });
        } else {
          json(400, { message: 'invalid request body' });
        }
      }
    });
    return true;
  }

  json(404, { message: 'not found' });
  return true;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(
  dir: string | undefined,
  isTls: boolean,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const secHeaders = responseSecurityHeaders(isTls);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...secHeaders, allow: 'GET, HEAD', 'content-type': 'text/plain' });
    res.end('method not allowed');
    return;
  }
  if (!dir || !fs.existsSync(dir)) {
    res.writeHead(404, { ...secHeaders, 'content-type': 'text/plain' });
    res.end('POS UI not built. Run: npm run build -w @pos/pos');
    return;
  }
  let urlPath: string;
  try {
    urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  } catch {
    res.writeHead(400, { ...secHeaders, 'content-type': 'text/plain' });
    res.end('bad request');
    return;
  }
  let file = path.resolve(dir, '.' + urlPath);
  if (file !== dir && !file.startsWith(dir + path.sep)) {
    res.writeHead(403, secHeaders).end();
    return;
  }
  try {
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dir, 'index.html');
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(file);
    const normDir = process.platform === 'win32' ? realDir.toLowerCase() : realDir;
    const normFile = process.platform === 'win32' ? realFile.toLowerCase() : realFile;
    if (normFile !== normDir && !normFile.startsWith(normDir + path.sep)) {
      res.writeHead(403, secHeaders).end();
      return;
    }
    const ext = path.extname(realFile);
    const headers: Record<string, string> = {
      ...secHeaders,
      'content-type': MIME[ext] ?? 'application/octet-stream',
    };
    if (ext === '.html') {
      headers['content-security-policy'] = HTML_CSP;
      headers['cache-control'] = 'no-cache';
    } else if (path.basename(realFile) === 'sw.js') {
      headers['cache-control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(realFile);
    stream.on('error', (err) => {
      console.error('static stream error:', err);
      if (!res.headersSent) res.writeHead(404, secHeaders).end();
      else res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } catch {
    res.writeHead(404, { ...secHeaders, 'content-type': 'text/plain' });
    res.end('not found');
  }
}
