import type { SyncEventRecord, SyncEventsBatchRequest, SyncEventsBatchResponse, SyncStatus } from '@pos/shared';
import { many, one, transaction } from './db.ts';
import { normalizeCloudSyncUrl, type Hub } from './hub.ts';

interface EventRow {
  id: string;
  type: string;
  aggregate_id: string;
  payload: string;
  actor_id: string;
  terminal_id: string;
  created_at: string;
  idempotency_key: string;
}

export interface SyncEnvFallback {
  tenant_id?: string;
  store_id?: string;
  cloud_url?: string;
  api_key?: string;
}

export interface SyncWorkerOptions {
  intervalMs?: number;
  maxBackoffMs?: number;
  batchSize?: number;
  requestTimeoutMs?: number;
  maxBatchesPerFlush?: number;
  notifyDebounceMs?: number;
  envFallback?: SyncEnvFallback;
  fetchImpl?: typeof fetch;
}

const DEFAULT_INTERVAL_MS = 20_000;
const DEFAULT_MAX_BACKOFF_MS = 300_000;
const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BATCHES_PER_FLUSH = 10;
const DEFAULT_NOTIFY_DEBOUNCE_MS = 250;

function parseEventPayload(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { raw };
  }
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(', ');
}

function sanitizeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, 200);
}

/**
 * Upstream event sync worker (POS_DESIGN.md §4).
 * Drains local SQLite `events` where sync_status = 'pending' in strict ULID order
 * to `POST <cloud_sync_url>/v1/sync/events` using idempotent batching and exponential backoff.
 * Never throws into or blocks local POS operations.
 */
export class SyncWorker {
  private readonly hub: Hub;
  private readonly intervalMs: number;
  private readonly maxBackoffMs: number;
  private readonly batchSize: number;
  private readonly requestTimeoutMs: number;
  private readonly maxBatchesPerFlush: number;
  private readonly notifyDebounceMs: number;
  private readonly envFallback: SyncEnvFallback;
  private readonly fetchImpl: typeof fetch;

  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightPromise: Promise<SyncStatus> | null = null;
  private lastAttemptAt: string | null = null;
  private lastSuccessAt: string | null = null;
  private lastError: string | null = null;
  private consecutiveFailures = 0;

  constructor(hub: Hub, opts: SyncWorkerOptions = {}) {
    this.hub = hub;
    this.intervalMs = Math.max(100, opts.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.maxBackoffMs = Math.max(this.intervalMs, opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
    this.batchSize = Math.min(1000, Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE));
    this.requestTimeoutMs = Math.max(500, opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    this.maxBatchesPerFlush = Math.max(1, opts.maxBatchesPerFlush ?? DEFAULT_MAX_BATCHES_PER_FLUSH);
    this.notifyDebounceMs = Math.max(0, opts.notifyDebounceMs ?? DEFAULT_NOTIFY_DEBOUNCE_MS);
    this.envFallback = opts.envFallback ?? {};
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private resolveConfig(): {
    enabled: boolean;
    tenant_id: string;
    store_id: string;
    cloud_url: string;
    api_key: string;
  } {
    const dbCfg = this.hub.getCloudSyncConfig();
    const tenant_id =
      dbCfg.tenant_id !== 'tenant-1' ? dbCfg.tenant_id : this.envFallback.tenant_id?.trim() || dbCfg.tenant_id;
    const store_id =
      dbCfg.store_id !== 'store-1' ? dbCfg.store_id : this.envFallback.store_id?.trim() || dbCfg.store_id;
    const rawCloudUrl = (dbCfg.cloud_url || this.envFallback.cloud_url?.trim() || '').replace(/\/+$/, '');
    let cloud_url = '';
    if (rawCloudUrl) {
      try {
        cloud_url = normalizeCloudSyncUrl(rawCloudUrl);
      } catch {
        cloud_url = '';
      }
    }
    const api_key = dbCfg.api_key || this.envFallback.api_key?.trim() || '';
    const enabled = cloud_url.length > 0 && api_key.length > 0;
    return { enabled, tenant_id, store_id, cloud_url, api_key };
  }

  getStatus(): SyncStatus {
    const cfg = this.resolveConfig();
    const counts = one<{ pending: number; acked: number }>(
      this.hub.db.prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN sync_status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN sync_status = 'acked' THEN 1 ELSE 0 END), 0) AS acked
         FROM events`,
      ),
    );
    return {
      enabled: cfg.enabled,
      tenant_id: cfg.tenant_id,
      store_id: cfg.store_id,
      cloud_url: cfg.cloud_url,
      api_key_set: cfg.api_key.length > 0,
      pending_events: counts?.pending ?? 0,
      acked_events: counts?.acked ?? 0,
      in_flight: this.inFlightPromise !== null,
      last_attempt_at: this.lastAttemptAt,
      last_success_at: this.lastSuccessAt,
      last_error: this.lastError,
      consecutive_failures: this.consecutiveFailures,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(this.intervalMs);
    if (this.resolveConfig().enabled) {
      void this.flushNow();
    }
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
  }

  reload(): void {
    this.consecutiveFailures = 0;
    this.lastError = null;
    if (this.running) {
      this.scheduleNext(this.intervalMs);
      if (this.resolveConfig().enabled) {
        void this.flushNow();
      }
    }
  }

  /** Called after local mutations commit so newly appended events flush promptly when healthy. */
  notifyNewEvent(): void {
    if (!this.running || this.inFlightPromise || this.consecutiveFailures > 0) return;
    if (!this.resolveConfig().enabled) return;
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      if (this.running) void this.flushNow();
    }, this.notifyDebounceMs);
    this.notifyTimer.unref?.();
  }

  flushNow(): Promise<SyncStatus> {
    if (this.inFlightPromise) return this.inFlightPromise;
    this.inFlightPromise = this.runFlush().finally(() => {
      this.inFlightPromise = null;
      if (this.running) {
        this.scheduleNext(this.nextDelayMs());
      }
    });
    return this.inFlightPromise;
  }

  private nextDelayMs(): number {
    if (this.consecutiveFailures <= 0) return this.intervalMs;
    const exp = Math.min(this.consecutiveFailures, 10);
    return Math.min(this.maxBackoffMs, this.intervalMs * 2 ** exp);
  }

  private scheduleNext(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) void this.flushNow();
    }, delayMs);
    this.timer.unref?.();
  }

  private async runFlush(): Promise<SyncStatus> {
    const cfg = this.resolveConfig();
    if (!cfg.enabled) {
      return this.getStatus();
    }

    for (let batchIdx = 0; batchIdx < this.maxBatchesPerFlush; batchIdx++) {
      const rows = many<EventRow>(
        this.hub.db.prepare(
          `SELECT id, type, aggregate_id, payload, actor_id, terminal_id, created_at, idempotency_key
           FROM events
           WHERE sync_status = 'pending'
           ORDER BY id ASC
           LIMIT ?`,
        ),
        this.batchSize,
      );
      if (rows.length === 0) {
        this.lastError = null;
        this.consecutiveFailures = 0;
        break;
      }

      const events: SyncEventRecord[] = rows.map((r) => ({
        id: r.id,
        type: r.type,
        aggregate_id: r.aggregate_id,
        payload: parseEventPayload(r.payload),
        actor_id: r.actor_id,
        terminal_id: r.terminal_id,
        created_at: r.created_at,
        idempotency_key: r.idempotency_key,
      }));

      const body: SyncEventsBatchRequest = {
        schema_version: 1,
        tenant_id: cfg.tenant_id,
        store_id: cfg.store_id,
        events,
      };
      const batchKey = `${rows[0]!.id}:${rows[rows.length - 1]!.id}:${rows.length}`;
      const endpoint = `${cfg.cloud_url}/v1/sync/events`;

      this.lastAttemptAt = this.hub.now().toISOString();
      try {
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=utf-8',
            authorization: `Bearer ${cfg.api_key}`,
            'x-tenant-id': cfg.tenant_id,
            'x-store-id': cfg.store_id,
            'x-idempotency-key': batchKey,
          },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
        if (!res.ok) {
          throw new Error(`cloud sync HTTP ${res.status}`);
        }
        const parsed = (await res.json()) as Partial<SyncEventsBatchResponse>;
        if (!parsed || parsed.ok !== true || !Array.isArray(parsed.acked_ids)) {
          throw new Error('cloud sync invalid response format');
        }

        const sentSet = new Set(rows.map((r) => r.id));
        const validAckedIds = [
          ...new Set(parsed.acked_ids.filter((id): id is string => typeof id === 'string' && sentSet.has(id))),
        ];
        if (validAckedIds.length === 0) {
          throw new Error('cloud sync returned 0 acked event IDs');
        }

        transaction(this.hub.db, () => {
          this.hub.db
            .prepare(
              `UPDATE events SET sync_status = 'acked' WHERE sync_status = 'pending' AND id IN (${placeholders(validAckedIds.length)})`,
            )
            .run(...validAckedIds);
        });

        this.lastSuccessAt = this.hub.now().toISOString();
        this.lastError = null;
        this.consecutiveFailures = 0;

        // If fewer than a full batch were fetched or only partially acked, stop draining this cycle.
        if (rows.length < this.batchSize || validAckedIds.length < rows.length) {
          break;
        }
      } catch (err) {
        this.consecutiveFailures += 1;
        this.lastError = sanitizeErrorMessage(err);
        break;
      }
    }

    return this.getStatus();
  }
}
