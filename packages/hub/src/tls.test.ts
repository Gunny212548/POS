import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { ServerFrame } from '@pos/shared';
import { openDb } from './db.ts';
import { Hub } from './hub.ts';
import { seedIfEmpty } from './seed.ts';
import { startHttpRedirectServer, startServer } from './server.ts';
import { certNeedsRenewal, ensureLanCerts } from './tls.ts';

function httpsRequest(opts: {
  port: number;
  path: string;
  method?: string;
  ca: string | Buffer;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        path: opts.path,
        method: opts.method ?? 'GET',
        ca: opts.ca,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function httpRequest(opts: {
  port: number;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        path: opts.path,
        method: 'GET',
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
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

test('ensureLanCerts generates valid Apple-compliant X.509 v3 Root CA + LAN server certificate chain', () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-tls-gen-'));
  try {
    const first = ensureLanCerts(dir, { extraIps: ['192.168.1.50'], extraDns: ['pos.local'] });
    assert.equal(first.caCreated, true);
    assert.ok(fs.existsSync(first.caCertPath));
    assert.ok(fs.existsSync(first.serverCertPath));

    const caX509 = new X509Certificate(fs.readFileSync(first.caCertPath));
    const leafX509 = new X509Certificate(fs.readFileSync(first.serverCertPath));

    assert.equal(caX509.ca, true);
    assert.equal(leafX509.ca, false);
    assert.equal(leafX509.verify(caX509.publicKey), true);
    assert.match(leafX509.subjectAltName ?? '', /IP Address:127\.0\.0\.1/);
    assert.match(leafX509.subjectAltName ?? '', /IP Address:192\.168\.1\.50/);
    assert.match(leafX509.subjectAltName ?? '', /DNS:localhost/);
    assert.match(leafX509.subjectAltName ?? '', /DNS:pos\.local/);

    // Apple iOS/iPadOS requires leaf cert validity <= 397 days
    const days = (Date.parse(leafX509.validTo) - Date.parse(leafX509.validFrom)) / 86_400_000;
    assert.ok(days > 390 && days <= 397, `expected leaf validity <= 397 days, got ${days}`);

    // Second run reuses existing Root CA so iPads do not need to re-install profile
    const second = ensureLanCerts(dir, { extraIps: ['192.168.1.51'] });
    assert.equal(second.caCreated, false);
    assert.equal(fs.readFileSync(second.caCertPath, 'utf8'), fs.readFileSync(first.caCertPath, 'utf8'));

    // certNeedsRenewal detects missing SAN IPs/DNS (e.g. when Docker POS_TLS_EXTRA_IPS changes)
    const leafPem = fs.readFileSync(second.serverCertPath, 'utf8');
    assert.equal(certNeedsRenewal(leafPem, ['192.168.1.51'], ['localhost']), false);
    assert.equal(certNeedsRenewal(leafPem, ['192.168.1.99'], ['localhost']), true);
    assert.equal(certNeedsRenewal(leafPem, ['192.168.1.51'], ['new-pos.local']), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Hub native HTTPS serves Secure cookies, wss:// WebSocket, /ca.crt download, and HTTP->HTTPS redirect', async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'pos-https-live-'));
  const certs = ensureLanCerts(path.join(dir, 'certs'));
  const caPem = fs.readFileSync(certs.caCertPath);
  const certPem = fs.readFileSync(certs.serverCertPath);
  const keyPem = fs.readFileSync(certs.serverKeyPath);

  const db = openDb(':memory:');
  seedIfEmpty(db);
  const hub = new Hub(db);

  const httpsServer = startServer(hub, {
    port: 0,
    tls: { cert: certPem, key: keyPem, ca: caPem },
    caCertPath: certs.caCertPath,
  });
  await new Promise<void>((resolve) => httpsServer.once('listening', resolve));
  const httpsPort = (httpsServer.address() as AddressInfo).port;

  const redirectServer = startHttpRedirectServer({
    httpPort: 0,
    httpsPort,
    caCertPath: certs.caCertPath,
  });
  await new Promise<void>((resolve) => redirectServer.once('listening', resolve));
  const httpPort = (redirectServer.address() as AddressInfo).port;

  let ws: WebSocket | null = null;
  try {
    // 1. HTTP redirect server serves public Root CA over HTTP for easy iPad onboarding
    const caHttp = await httpRequest({ port: httpPort, path: '/ca.crt' });
    assert.equal(caHttp.status, 200);
    assert.match(caHttp.body, /BEGIN CERTIFICATE/);
    assert.equal(caHttp.body.includes('PRIVATE KEY'), false);

    // 2. HTTP redirect server redirects normal browser visits to HTTPS
    const redir = await httpRequest({
      port: httpPort,
      path: '/tables?zone=main',
      headers: { host: `127.0.0.1:${httpPort}` },
    });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.location, `https://127.0.0.1:${httpsPort}/tables?zone=main`);

    // 2.5 HTTPS /api/health returns 200 healthy for Docker HEALTHCHECK
    const healthRes = await httpsRequest({
      port: httpsPort,
      path: '/api/health',
      ca: caPem,
    });
    assert.equal(healthRes.status, 200);
    assert.equal((JSON.parse(healthRes.body) as { ok: boolean }).ok, true);

    // 3. HTTPS login sets Secure + HttpOnly + SameSite=Strict cookie
    const loginRes = await httpsRequest({
      port: httpsPort,
      path: '/api/auth/login',
      method: 'POST',
      ca: caPem,
      headers: { 'content-type': 'application/json', origin: `https://127.0.0.1:${httpsPort}` },
      body: JSON.stringify({ username: 'owner', password: 'owner1234', terminal_id: 'ipad-1' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = String(loginRes.headers['set-cookie']?.[0] ?? '');
    assert.match(setCookie, /pos_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Secure/i);
    const cookiePair = setCookie.split(';')[0]!;

    // 4. wss:// WebSocket authenticates with the Secure HttpOnly cookie and answers ping/pong
    ws = new WebSocket(`wss://127.0.0.1:${httpsPort}/ws`, {
      ca: caPem,
      headers: { cookie: cookiePair, origin: `https://127.0.0.1:${httpsPort}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws!.once('open', () => resolve());
      ws!.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'auth.cookie', terminal_id: 'ipad-1' }));
    const authOk = await nextFrame(ws, (f) => f.type === 'auth.ok');
    assert.equal(authOk.type, 'auth.ok');

    ws.send(JSON.stringify({ type: 'ping' }));
    const pong = await nextFrame(ws, (f) => f.type === 'pong');
    assert.equal(pong.type, 'pong');
  } finally {
    ws?.close();
    await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
