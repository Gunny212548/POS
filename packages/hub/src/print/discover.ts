// Fast parallel LAN TCP/9100 thermal printer discovery for one-click POS setup.
import net from 'node:net';
import os from 'node:os';

export interface DiscoveredPrinter {
  host: string;
  port: number;
  latency_ms: number;
}

const VIRTUAL_IFACE_RE = /vethernet|vmware|vmnet|virtualbox|vbox|docker|veth|br-|hyper-v|loopback|tailscale|zerotier|wg\d/i;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b! >= 16 && b! <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function probePort(host: string, port: number, timeoutMs: number): Promise<DiscoveredPrinter | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (result: DiscoveredPrinter | null) => {
      if (done) return;
      done = true;
      socket.setTimeout(0);
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => finish(null));
    socket.on('error', () => finish(null));
    socket.once('connect', () => finish({ host, port, latency_ms: Math.max(1, Date.now() - started) }));
  });
}

export async function discoverLanPrinters(
  opts: { port?: number; timeoutMs?: number; concurrency?: number } = {},
): Promise<DiscoveredPrinter[]> {
  const port = opts.port ?? 9100;
  const timeoutMs = opts.timeoutMs ?? 600;
  const concurrency = opts.concurrency ?? 128;

  const prefixes = new Set<string>();
  const selfIps = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries || VIRTUAL_IFACE_RE.test(name)) continue;
    for (const addr of entries) {
      if (addr.internal || addr.family !== 'IPv4') continue;
      if (!isPrivateIpv4(addr.address)) continue;
      selfIps.add(addr.address);
      const octets = addr.address.split('.');
      prefixes.add(`${octets[0]}.${octets[1]}.${octets[2]}`);
    }
  }

  const targets: string[] = [];
  for (const prefix of prefixes) {
    for (let last = 1; last <= 254; last++) {
      const ip = `${prefix}.${last}`;
      if (!selfIps.has(ip)) targets.push(ip);
    }
  }

  const found: DiscoveredPrinter[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (cursor < targets.length) {
      const ip = targets[cursor++]!;
      const hit = await probePort(ip, port, timeoutMs);
      if (hit) found.push(hit);
    }
  });
  await Promise.all(workers);

  found.sort((a, b) => {
    const pa = a.host.split('.').map(Number);
    const pb = b.host.split('.').map(Number);
    for (let i = 0; i < 4; i++) {
      if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
    }
    return 0;
  });
  return found;
}
