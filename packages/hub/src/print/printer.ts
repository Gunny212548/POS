import net from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { one } from '../db.ts';

export type PrinterMode = 'raster' | 'text';

export interface PrinterConfig {
  name: string;
  station: string | null;
  host: string;
  port: number;
  codepage: number;
  width: number;
  print_mode?: PrinterMode;
  font_size?: number;
}

const DEFAULTS = { port: 9100, codepage: 21, width: 32 };
const RETRY_DELAYS_MS = [1000, 3000, 8000];
const MAX_QUEUE_JOBS = 200;

export function loadPrinters(db: DatabaseSync): PrinterConfig[] {
  const row = one<{ value: string }>(db.prepare("SELECT value FROM settings WHERE key = 'printers'"));
  if (!row) return [];
  let list: Partial<PrinterConfig>[];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!Array.isArray(parsed)) return [];
    list = parsed as Partial<PrinterConfig>[];
  } catch {
    return [];
  }
  return list
    .filter((p) => p && typeof p.host === 'string' && p.host.trim().length > 0)
    .slice(0, 20)
    .map((p) => {
      const host = String(p.host).trim();
      const port = Number.isInteger(p.port) && p.port! >= 1 && p.port! <= 65535 ? p.port! : DEFAULTS.port;
      const codepage =
        Number.isInteger(p.codepage) && p.codepage! >= 0 && p.codepage! <= 255 ? p.codepage! : DEFAULTS.codepage;
      const width = Number.isInteger(p.width) && p.width! >= 24 && p.width! <= 64 ? p.width! : DEFAULTS.width;
      const station = typeof p.station === 'string' && p.station.trim() ? p.station.trim() : null;
      const cfg: PrinterConfig = {
        name: String(p.name ?? station ?? host),
        station,
        host,
        port,
        codepage,
        width,
      };
      if (p.print_mode === 'raster' || p.print_mode === 'text') cfg.print_mode = p.print_mode;
      if (Number.isInteger(p.font_size) && p.font_size! >= 18 && p.font_size! <= 40) cfg.font_size = p.font_size;
      return cfg;
    });
}

export function sendToPrinter(host: string, port: number, data: Uint8Array, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.destroy();
      reject(err);
    };
    socket.setTimeout(timeoutMs, () => fail(new Error(`timeout connecting to ${host}:${port}`)));
    socket.on('error', fail);
    socket.once('connect', () => {
      socket.end(data, () => {
        if (settled) return;
        settled = true;
        socket.setTimeout(0);
        resolve();
      });
    });
  });
}

// One sequential queue per printer; a failed job is retried a few times, then dropped with a log line.
export class PrinterQueue {
  readonly config: PrinterConfig;
  private readonly jobs: Uint8Array[] = [];
  private draining = false;
  private stopped = false;
  private readonly send: typeof sendToPrinter;
  private readonly onError: (printer: PrinterConfig, err: Error) => void;

  constructor(
    config: PrinterConfig,
    opts: { send?: typeof sendToPrinter; onError?: (printer: PrinterConfig, err: Error) => void } = {},
  ) {
    this.config = config;
    this.send = opts.send ?? sendToPrinter;
    this.onError = opts.onError ?? ((p, e) => console.error(`printer ${p.name} (${p.host}): ${e.message}`));
  }

  enqueue(data: Uint8Array): void {
    if (this.stopped) return;
    if (this.jobs.length >= MAX_QUEUE_JOBS) {
      // Drop the oldest waiting job (preserving index 0 if currently draining) to cap memory if a printer stays offline.
      this.jobs.splice(this.draining ? 1 : 0, 1);
    }
    this.jobs.push(data);
    void this.drain();
  }

  stop(): void {
    this.stopped = true;
    this.jobs.length = 0;
  }

  get pending(): number {
    return this.jobs.length;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (!this.stopped && this.jobs.length > 0) {
        const job = this.jobs[0]!;
        let lastErr: Error | null = null;
        for (let attempt = 0; !this.stopped && attempt <= RETRY_DELAYS_MS.length; attempt++) {
          try {
            await this.send(this.config.host, this.config.port, job);
            lastErr = null;
            break;
          } catch (e) {
            lastErr = e instanceof Error ? e : new Error(String(e));
            const delay = RETRY_DELAYS_MS[attempt];
            if (!this.stopped && delay !== undefined) await new Promise((r) => setTimeout(r, delay));
          }
        }
        this.jobs.shift();
        if (!this.stopped && lastErr) this.onError(this.config, lastErr);
      }
    } finally {
      this.draining = false;
    }
  }
}
