// Pure Node.js X.509 v3 Root CA + LAN server certificate generator (zero external dependencies).
// Generates ECDSA P-256 certificates compliant with iOS/iPadOS Safari, Chrome, and Edge:
// - Root CA: BasicConstraints CA:TRUE, KeyUsage keyCertSign + cRLSign (10 years)
// - Server leaf cert: <= 395 days (Apple <= 397-day rule), EKU serverAuth, SAN IP + DNS entries.

import { createSign, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';

// === Minimal DER / ASN.1 Encoder ===

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(buf: Buffer): Buffer {
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0) i++;
  const sliced = buf.subarray(i);
  const needsZero = (sliced[0]! & 0x80) !== 0;
  return derTag(0x02, needsZero ? Buffer.concat([Buffer.from([0x00]), sliced]) : sliced);
}

function derIntNumber(n: number): Buffer {
  const bytes: number[] = [];
  let v = n;
  do {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  } while (v > 0);
  return derInt(Buffer.from(bytes));
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i]!;
    const enc: number[] = [v & 0x7f];
    v >>>= 7;
    while (v > 0) {
      enc.unshift(0x80 | (v & 0x7f));
      v >>>= 7;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derBool(v: boolean): Buffer {
  return derTag(0x01, Buffer.from([v ? 0xff : 0x00]));
}

function derOctet(buf: Buffer): Buffer {
  return derTag(0x04, buf);
}

function derBitString(buf: Buffer, unusedBits = 0): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), buf]));
}

function derContext(num: number, content: Buffer, constructed = true): Buffer {
  return derTag((constructed ? 0xa0 : 0x80) | num, content);
}

function derTime(date: Date): Buffer {
  const y = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  if (y >= 1950 && y <= 2049) {
    const yy = String(y % 100).padStart(2, '0');
    return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
  }
  return derTag(0x18, Buffer.from(`${y}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function derName(entries: [oid: string, value: string][]): Buffer {
  return derSeq(...entries.map(([oid, val]) => derSet(derSeq(derOid(oid), derUtf8(val)))));
}

function derExtension(oid: string, critical: boolean, value: Buffer): Buffer {
  const parts: Buffer[] = [derOid(oid)];
  if (critical) parts.push(derBool(true));
  parts.push(derOctet(value));
  return derSeq(...parts);
}

function ipv4ToBytes(ip: string): Buffer {
  return Buffer.from(ip.split('.').map(Number));
}

function ipv6ToBytes(ip: string): Buffer {
  const [leftRaw, rightRaw] = ip.split('::');
  const left = leftRaw ? leftRaw.split(':').filter(Boolean) : [];
  const right = rightRaw !== undefined ? rightRaw.split(':').filter(Boolean) : [];
  const missing = rightRaw !== undefined ? 8 - (left.length + right.length) : 0;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    out.writeUInt16BE(parseInt(groups[i] ?? '0', 16), i * 2);
  }
  return out;
}

function encodeSanExtension(dnsNames: string[], ips: string[]): Buffer {
  const items: Buffer[] = [];
  for (const dns of dnsNames) {
    items.push(derContext(2, Buffer.from(dns, 'ascii'), false));
  }
  for (const ip of ips) {
    const ver = isIP(ip);
    if (ver === 4) items.push(derContext(7, ipv4ToBytes(ip), false));
    else if (ver === 6) items.push(derContext(7, ipv6ToBytes(ip), false));
  }
  return derExtension('2.5.29.17', false, derSeq(...items));
}

function derToPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

// OIDs
const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const OID_CN = '2.5.4.3';
const OID_O = '2.5.4.10';
const OID_KEY_USAGE = '2.5.29.15';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_EKU_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

function encodeKeyUsageBitString(bits: number[]): Buffer {
  // ASN.1 BIT STRING for KeyUsage: bit 0 is MSB (0x80) of byte 0.
  let maxBit = 0;
  for (const b of bits) if (b > maxBit) maxBit = b;
  const byteLen = Math.floor(maxBit / 8) + 1;
  const bytes = Buffer.alloc(byteLen, 0);
  for (const b of bits) {
    bytes[Math.floor(b / 8)]! |= 0x80 >>> (b % 8);
  }
  // Calculate trailing unused zero bits in the last byte
  let last = bytes[byteLen - 1]!;
  let unused = 0;
  while (unused < 7 && (last & 1) === 0) {
    unused++;
    last >>>= 1;
  }
  return derBitString(bytes, unused);
}

function signCertificate(tbsDer: Buffer, issuerKeyPem: string): string {
  const sigAlg = derSeq(derOid(OID_ECDSA_SHA256));
  const signer = createSign('sha256');
  signer.update(tbsDer);
  const sig = signer.sign(issuerKeyPem);
  const certDer = derSeq(tbsDer, sigAlg, derBitString(sig, 0));
  return derToPem('CERTIFICATE', certDer);
}

function randomSerial(): Buffer {
  const buf = randomBytes(16);
  buf[0] = buf[0]! & 0x7f; // positive integer
  if (buf[0] === 0) buf[0] = 1;
  return buf;
}

export interface GeneratedKeyPairCert {
  certPem: string;
  keyPem: string;
}

export function generateRootCa(
  opts: { commonName?: string; organization?: string; days?: number } = {},
): GeneratedKeyPairCert {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  const now = new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + (opts.days ?? 3650) * 86_400_000);
  const name = derName([
    [OID_O, opts.organization ?? 'POS Local Store'],
    [OID_CN, opts.commonName ?? 'POS Store Local Root CA'],
  ]);

  const extensions = derContext(
    3,
    derSeq(
      // BasicConstraints: CA=TRUE, pathLen=0
      derExtension(OID_BASIC_CONSTRAINTS, true, derSeq(derBool(true), derIntNumber(0))),
      // KeyUsage: keyCertSign (5), cRLSign (6)
      derExtension(OID_KEY_USAGE, true, encodeKeyUsageBitString([5, 6])),
    ),
  );

  const tbs = derSeq(
    derContext(0, derIntNumber(2)), // v3
    derInt(randomSerial()),
    derSeq(derOid(OID_ECDSA_SHA256)),
    name,
    derSeq(derTime(notBefore), derTime(notAfter)),
    name,
    spkiDer,
    extensions,
  );

  const certPem = signCertificate(tbs, keyPem);
  return { certPem, keyPem };
}

export function generateServerCert(opts: {
  caCertPem: string;
  caKeyPem: string;
  commonName?: string;
  dnsNames: string[];
  ips: string[];
  /** Apple/iOS Safari requires <= 397 days for leaf certificates. Default 395. */
  days?: number;
}): GeneratedKeyPairCert {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  // Extract issuer Name directly from CA cert subject so issuer matches byte-for-byte.
  const caX509 = new X509Certificate(opts.caCertPem);
  const issuerCnMatch = /CN=([^\n]+)/.exec(caX509.subject);
  const issuerOrgMatch = /O=([^\n]+)/.exec(caX509.subject);
  const issuerEntries: [string, string][] = [];
  if (issuerOrgMatch?.[1]) issuerEntries.push([OID_O, issuerOrgMatch[1]]);
  issuerEntries.push([OID_CN, issuerCnMatch?.[1] ?? 'POS Store Local Root CA']);
  const issuerName = derName(issuerEntries);

  const uniqueDns = [...new Set(opts.dnsNames.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const uniqueIps = [...new Set(opts.ips.map((ip) => ip.trim()).filter((ip) => isIP(ip) !== 0))];
  const cn =
    opts.commonName ?? uniqueIps.find((ip) => ip !== '127.0.0.1' && ip !== '::1') ?? uniqueDns[0] ?? 'localhost';

  const subjectName = derName([
    [OID_O, 'POS Local Store'],
    [OID_CN, cn],
  ]);

  const now = new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const days = Math.min(395, Math.max(1, opts.days ?? 395));
  const notAfter = new Date(now.getTime() + days * 86_400_000);

  const extensions = derContext(
    3,
    derSeq(
      // BasicConstraints: CA=FALSE
      derExtension(OID_BASIC_CONSTRAINTS, true, derSeq()),
      // KeyUsage: digitalSignature (0), keyEncipherment (2)
      derExtension(OID_KEY_USAGE, true, encodeKeyUsageBitString([0, 2])),
      // ExtendedKeyUsage: serverAuth
      derExtension(OID_EXT_KEY_USAGE, false, derSeq(derOid(OID_EKU_SERVER_AUTH))),
      // SubjectAlternativeName
      encodeSanExtension(uniqueDns, uniqueIps),
    ),
  );

  const tbs = derSeq(
    derContext(0, derIntNumber(2)), // v3
    derInt(randomSerial()),
    derSeq(derOid(OID_ECDSA_SHA256)),
    issuerName,
    derSeq(derTime(notBefore), derTime(notAfter)),
    subjectName,
    spkiDer,
    extensions,
  );

  const certPem = signCertificate(tbs, opts.caKeyPem);
  return { certPem, keyPem };
}

export function certNeedsRenewal(
  certPem: string,
  requiredIps: string[],
  requiredDns: string[],
  minRemainingDays = 30,
): boolean {
  try {
    const x509 = new X509Certificate(certPem);
    const remainingMs = Date.parse(x509.validTo) - Date.now();
    if (!Number.isFinite(remainingMs) || remainingMs < minRemainingDays * 86_400_000) {
      return true;
    }
    const sanEntries = new Set(
      (x509.subjectAltName ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    );
    for (const ip of requiredIps) {
      const clean = ip.trim().toLowerCase();
      if (clean && !sanEntries.has(`ip address:${clean}`)) return true;
    }
    for (const dns of requiredDns) {
      const clean = dns.trim().toLowerCase();
      if (clean && !sanEntries.has(`dns:${clean}`)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function detectLanIps(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const addr of list) {
      if (addr.internal) continue;
      if (addr.family === 'IPv4' && !addr.address.startsWith('169.254.')) {
        ips.push(addr.address);
      }
    }
  }
  return [...new Set(ips)];
}

export interface EnsureLanCertsResult {
  certDir: string;
  caCertPath: string;
  caKeyPath: string;
  serverCertPath: string;
  serverKeyPath: string;
  lanIps: string[];
  dnsNames: string[];
  caCreated: boolean;
}

export function ensureLanCerts(
  certDir: string,
  opts: { extraIps?: string[]; extraDns?: string[]; forceCa?: boolean; storeName?: string } = {},
): EnsureLanCertsResult {
  const dir = path.resolve(certDir);
  fs.mkdirSync(dir, { recursive: true });
  const caCertPath = path.join(dir, 'ca-cert.pem');
  const caKeyPath = path.join(dir, 'ca-key.pem');
  const serverCertPath = path.join(dir, 'server-cert.pem');
  const serverKeyPath = path.join(dir, 'server-key.pem');

  let caCreated = false;
  let caCertPem: string;
  let caKeyPem: string;
  if (!opts.forceCa && fs.existsSync(caCertPath) && fs.existsSync(caKeyPath)) {
    caCertPem = fs.readFileSync(caCertPath, 'utf8');
    caKeyPem = fs.readFileSync(caKeyPath, 'utf8');
  } else {
    const ca = generateRootCa({
      commonName: opts.storeName ? `${opts.storeName} Local CA` : 'POS Store Local Root CA',
    });
    caCertPem = ca.certPem;
    caKeyPem = ca.keyPem;
    fs.writeFileSync(caCertPath, caCertPem, { mode: 0o644 });
    fs.writeFileSync(caKeyPath, caKeyPem, { mode: 0o600 });
    caCreated = true;
  }

  const lanIps = [...new Set([...detectLanIps(), ...(opts.extraIps ?? [])])];
  const allIps = [...new Set(['127.0.0.1', '::1', ...lanIps])];
  const hostname = os.hostname().trim().toLowerCase();
  const dnsNames = [
    ...new Set([
      'localhost',
      ...(hostname && /^[a-z0-9-]+$/.test(hostname) ? [hostname, `${hostname}.local`] : []),
      ...(opts.extraDns ?? []),
    ]),
  ];

  const leaf = generateServerCert({
    caCertPem,
    caKeyPem,
    dnsNames,
    ips: allIps,
  });
  fs.writeFileSync(serverCertPath, leaf.certPem, { mode: 0o644 });
  fs.writeFileSync(serverKeyPath, leaf.keyPem, { mode: 0o600 });

  return {
    certDir: dir,
    caCertPath,
    caKeyPath,
    serverCertPath,
    serverKeyPath,
    lanIps,
    dnsNames,
    caCreated,
  };
}
