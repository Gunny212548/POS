// Zero-dependency Docker HEALTHCHECK probe for @pos/hub (supports both HTTP and native HTTPS).
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const useHttps = process.env.POS_HTTPS === '1' || Boolean(process.env.POS_TLS_CERT && process.env.POS_TLS_KEY);
const port = Number(process.env.PORT ?? (useHttps ? 24443 : 8080));
const dataDir = path.resolve(import.meta.dirname, '../data');
const certDir = process.env.POS_CERT_DIR ?? path.join(dataDir, 'certs');
const caPath = process.env.POS_CA_CERT?.trim() || path.join(certDir, 'ca-cert.pem');

const opts = {
  host: '127.0.0.1',
  port,
  path: '/api/health',
  timeout: 4000,
  ...(useHttps && fs.existsSync(caPath) ? { ca: fs.readFileSync(caPath) } : {}),
};

const mod = useHttps ? https : http;
const req = mod.get(opts, (res) => {
  res.resume();
  process.exit(res.statusCode === 200 ? 0 : 1);
});
req.on('error', () => process.exit(1));
req.on('timeout', () => {
  req.destroy();
  process.exit(1);
});
