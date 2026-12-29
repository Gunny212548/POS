import fs from 'node:fs';
import path from 'node:path';
import { BackupService } from './backup.ts';
import { openDb } from './db.ts';
import { Hub } from './hub.ts';
import { loadPrinters } from './print/printer.ts';
import { PrintService } from './print/service.ts';
import { seedIfEmpty } from './seed.ts';
import { startHttpRedirectServer, startServer } from './server.ts';
import { SyncWorker } from './sync.ts';
import { certNeedsRenewal, detectLanIps, ensureLanCerts } from './tls.ts';

function parseCsvEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const dataDir = path.resolve(import.meta.dirname, '../data');
fs.mkdirSync(dataDir, { recursive: true });

const db = openDb(process.env.POS_DB ?? path.join(dataDir, 'hub.db'));
if (seedIfEmpty(db)) console.log('empty database: seeded demo config (owner/owner1234, employee/employee1234)');

const hub = new Hub(db);
const printers = loadPrinters(db);
const initialStore = hub.storeInfo();
const printer = new PrintService(printers, initialStore.store_logo ?? '', initialStore.receipt_template);
console.log(
  printers.length
    ? `printers: ${printers.map((p) => `${p.name}${p.station ? ` [${p.station}]` : ''} @ ${p.host}:${p.port}`).join(', ')}`
    : 'no printers configured (settings.printers); kitchen tickets go to KDS only',
);

// Backup service is disabled by default in dev; start-hub.ps1 & Docker set POS_ENABLE_BACKUP=1 for production.
const backup =
  process.env.POS_ENABLE_BACKUP === '1'
    ? new BackupService(db, process.env.POS_BACKUP_DIR ?? path.join(dataDir, 'backups'))
    : undefined;
backup?.startHourlySchedule();

const sync = new SyncWorker(hub, {
  envFallback: {
    tenant_id: process.env.POS_TENANT_ID,
    store_id: process.env.POS_STORE_ID,
    cloud_url: process.env.POS_CLOUD_URL,
    api_key: process.env.POS_CLOUD_API_KEY,
  },
});
sync.start();

// Native HTTPS mode: enable with POS_HTTPS=1 (auto-generates offline LAN CA + cert in data/certs/)
// or provide explicit POS_TLS_CERT and POS_TLS_KEY paths.
const explicitCert = process.env.POS_TLS_CERT?.trim();
const explicitKey = process.env.POS_TLS_KEY?.trim();
const useHttps = process.env.POS_HTTPS === '1' || Boolean(explicitCert && explicitKey);

const extraIps = parseCsvEnv(process.env.POS_TLS_EXTRA_IPS);
const extraDns = parseCsvEnv(process.env.POS_TLS_EXTRA_DNS);
let tls: { cert: Buffer; key: Buffer; ca?: Buffer } | undefined;
let caCertPath: string | undefined;
if (useHttps) {
  let certPath = explicitCert;
  let keyPath = explicitKey;
  caCertPath = process.env.POS_CA_CERT?.trim();
  if (!certPath || !keyPath) {
    const certDir = process.env.POS_CERT_DIR ?? path.join(dataDir, 'certs');
    const defaultCert = path.join(certDir, 'server-cert.pem');
    const defaultKey = path.join(certDir, 'server-key.pem');
    const defaultCa = path.join(certDir, 'ca-cert.pem');
    const requiredIps = [...new Set([...detectLanIps(), ...extraIps])];
    const missing = !fs.existsSync(defaultCert) || !fs.existsSync(defaultKey);
    const stale = !missing && certNeedsRenewal(fs.readFileSync(defaultCert, 'utf8'), requiredIps, extraDns);
    if (missing || stale) {
      const generated = ensureLanCerts(certDir, { extraIps, extraDns });
      console.log(
        `${missing ? 'generated' : 'renewed'} offline LAN TLS certs in ${generated.certDir} (IPs: ${generated.lanIps.join(', ') || '127.0.0.1'})`,
      );
    }
    certPath = defaultCert;
    keyPath = defaultKey;
    if (!caCertPath && fs.existsSync(defaultCa)) caCertPath = defaultCa;
  }
  tls = {
    cert: fs.readFileSync(certPath),
    key: fs.readFileSync(keyPath),
    ca: caCertPath && fs.existsSync(caCertPath) ? fs.readFileSync(caCertPath) : undefined,
  };
}

const port = Number(process.env.PORT ?? (useHttps ? 24443 : 8080));
const mainServer = startServer(hub, {
  port,
  staticDir: path.resolve(import.meta.dirname, '../../pos/dist'),
  printer,
  backup,
  sync,
  tls,
  caCertPath,
});

const redirectPort = Number(process.env.POS_HTTP_REDIRECT_PORT ?? 0);
const redirectServer =
  useHttps && Number.isInteger(redirectPort) && redirectPort > 0 && redirectPort !== port
    ? startHttpRedirectServer({
        httpPort: redirectPort,
        httpsPort: port,
        caCertPath,
        allowedHosts: [...extraIps, ...extraDns],
      })
    : null;
if (redirectServer) {
  mainServer.on('close', () => redirectServer.close());
}

// Graceful shutdown for Docker (`docker compose stop` / `SIGTERM`) and Ctrl+C:
// stops background workers, closes HTTP/WS servers, checkpoints SQLite WAL cleanly.
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${signal}, shutting down hub cleanly...`);
  backup?.stop();
  sync.stop();
  redirectServer?.close();
  mainServer.close(() => {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
    } catch (err) {
      console.error('db close error:', err);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5_000).unref?.();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
