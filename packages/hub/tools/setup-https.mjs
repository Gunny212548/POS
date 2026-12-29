// Offline LAN HTTPS certificate setup for POS Hub (no OpenSSL or internet required).
// Usage: node packages/hub/tools/setup-https.mjs [--ip 192.168.1.10] [--host pos.local] [--force-ca]
import path from 'node:path';
import { ensureLanCerts } from '../src/tls.ts';

const args = process.argv.slice(2);
const extraIps = [];
const extraDns = [];
let forceCa = false;
let certDir = path.resolve(import.meta.dirname, '../data/certs');

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--ip' && args[i + 1]) extraIps.push(args[++i]);
  else if (a === '--host' && args[i + 1]) extraDns.push(args[++i]);
  else if (a === '--dir' && args[i + 1]) certDir = path.resolve(args[++i]);
  else if (a === '--force-ca') forceCa = true;
}

const result = ensureLanCerts(certDir, { extraIps, extraDns, forceCa });
console.log(result.caCreated ? 'Created new Store Root CA:' : 'Reused existing Store Root CA:', result.caCertPath);
console.log('Generated LAN Server Certificate:', result.serverCertPath);
console.log('Included LAN IPs:', result.lanIps.length ? result.lanIps.join(', ') : '(none detected, loopback only)');
console.log('Included DNS names:', result.dnsNames.join(', '));
console.log('');
console.log('iPad / Mobile one-time trust setup:');
const sampleIp = result.lanIps[0] ?? '127.0.0.1';
const httpsPort = process.env.PORT || '24443';
const httpPort = process.env.POS_HTTP_REDIRECT_PORT || '24080';
console.log(
  `  1. Open http://${sampleIp}:${httpPort}/ca.crt in Safari to download & install the Store Root CA profile.`,
);
console.log('  2. Settings -> General -> VPN & Device Management -> Install profile.');
console.log('  3. Settings -> General -> About -> Certificate Trust Settings -> Enable full trust.');
console.log(`  4. Open https://${sampleIp}:${httpsPort} and tap Share -> Add to Home Screen.`);
