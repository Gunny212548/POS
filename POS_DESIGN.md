# Restaurant POS — System Design Spec

> Scope: Restaurant/cafe POS · Hybrid (offline-first, cloud sync) · Single store
> Purpose: Implementation spec for AI-assisted development (Claude Code). Treat this as the source of truth for architecture decisions. Do not silently deviate from the invariants marked **[INVARIANT]**.
> Decisions (2026-09-13): menu prices are **VAT-inclusive** (7%); **no service charge** (rate 0, structure kept); hub = Node 24/TypeScript; PWA = React/Vite. Milestone 1 = §11 steps 1–2.
> Store profile (2026-12-29): replaces **Ocha POS** for **Fair Fae Cafe & Restaurant**. Hardware: Windows mini PC / host running Node 24 natively (1-click `Start-POS.bat` / `Install-POS-AutoStart.bat`, no Docker), **iPhones/iPads/Android phones** (PWA over offline LAN HTTPS `:24443` with `:24080` HTTP redirect), LAN thermal printers (native Thai raster rendering over TCP 9100), cash drawer, store Wi-Fi. Payments: **cash + PromptPay QR with mandatory live camera slip photo** (no card/e-wallet). Customizable receipts (`settings.receipt_template`, default title `"ใบเสร็จ"`, with VAT fields & full tax invoice support §6.1). Daily-use features: kitchen/bar/dessert station tickets + combined counter serving slip, KDS, PromptPay QR with amount + slip archive, ask-before-print receipt dialog, shifts/cash count, merge / move table, discounts, mobile staff ordering & payment, inventory/recipes, built-in owner Dashboard (via `owner` / `manager` login). Out of scope: separate cloud dashboard & cloud config sync, customer QR self-order, promotions, membership/loyalty, card/e-wallet, delivery integrations.

---

## 1. Core Principle

The store must be able to sell with zero internet connectivity. Everything critical to a sale (ordering, kitchen routing, payment recording, receipt printing) runs on the in-store LAN. The cloud is a mirror for backup, reporting, and remote configuration — never in the critical path of a transaction.

**Ownership is split by direction — this eliminates most sync conflicts by design:**

| Data class | Source of truth | Flow direction |
|---|---|---|
| Transactional (orders, payments, events, **live operational state**, **table layout**) | Store hub (local) | Local → Cloud only |
| Configuration (menu, prices, staff, permissions) | Cloud Postgres | Cloud → Local only |

Cloud never mutates transactional data. Local never mutates config (it only applies pulled versions).

**[INVARIANT]** *Live operational state* — table occupancy (`table_state`) and item availability / "86'd" (`item_availability`) — is **transactional, not config**, even though it decorates config-defined entities. Staff on the floor change it constantly, so the hub owns it and it flows **local → cloud**. Config tables (`menu_items`) hold only the owner-defined *definition* (name, price, station); their mutable runtime status lives in the separate transactional tables above. Never put a locally-mutated column on a config table.

**[INVARIANT]** The **table layout** (`dining_tables`) is hub-owned and transactional, flowing **local → cloud** (decided 2026-09-13). Tables are physical furniture: whoever rearranges them is standing in the shop, so they must be able to add and remove tables on the POS with no internet. Adding or removing a table is an event like any other mutation. The cloud archives the layout and must never push it down. *(This reverses the original design, which treated tables as cloud config alongside the menu. If multi-branch arrives, the cloud still reads each branch's layout rather than dictating it — see §10.)*

---

## 2. Architecture

```
┌─────────────────────────── In-store LAN (offline-capable) ───────────────────────────┐
│                                                                                      │
│   POS terminals            Kitchen display (KDS)         Receipt printer             │
│   (tablet PWA,             (ticket queue per             (ESC/POS via                │
│    order + pay)             station: kitchen/bar)         TCP 9100)                  │
│        │                          ▲                          ▲                       │
│        ▼                          │                          │                       │
│   ┌──────────────────────────────────────────────────────────────────┐              │
│   │  Store hub — local server (mini PC + UPS)                        │              │
│   │  SQLite (WAL mode) · append-only event log · sync queue          │              │
│   │  WebSocket server for terminals/KDS · order_no sequencer         │              │
│   └──────────────────────────────────────────────────────────────────┘              │
│                                   │                                                  │
└───────────────────────────────────┼──────────────────────────────────────────────────┘
                                    │  bidirectional sync (events up / config down)
                                    ▼
┌──────────────────────────────── Cloud ───────────────────────────────────────────────┐
│   Sync API                    Postgres                    Owner dashboard            │
│   (ingest events,             (archive + config           (sales reports, menu       │
│    serve config)               source of truth)            management, staff)        │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### Components

- **Store hub**: Single local server (Go or Node/Bun, single binary preferred). Hosts SQLite, WebSocket server, sync worker, printer driver, order-number sequencer. This is the intra-store source of truth during the business day.
- **POS terminal**: PWA on cheap Android tablets. Talks to hub over WebSocket (LAN, <10ms). Service worker caches all assets. Has a *degraded mode* (see §7).
- **KDS**: Same PWA codebase, role-driven — logging in with `role = 'kitchen'` lands exclusively on the kitchen display (no separate URL or floor navigation, and hub enforces kitchen-only commands); `owner`/`manager` can also open the kitchen view in-app. Subscribes to ticket events per station.
- **Receipt & station printers**: Driven directly by hub via ESC/POS over TCP port 9100 using native Thai raster rendering (`@resvg/resvg-js` + bundled `IBM Plex Sans Thai` fonts, `print_mode: 'raster'`, `font_size: 30`) with LAN TCP/9100 auto-discovery (`printer.discover`). Hub owns the print queue.
- **Cloud**: Lightweight API (Go / Hono / Fastify) + Postgres on a single VPS. Dashboard is a plain SPA.

---

## 3. Data Model

**[INVARIANT]** All money is stored as integer satang (`*_satang`). No floats, no decimals, anywhere.
**[INVARIANT]** All PKs are ULIDs — generated anywhere, offline-safe, time-sortable.
**[INVARIANT]** `order_items.unit_price_satang` and `item_modifiers.name`/`price_delta_satang` are snapshots at order time. Menu edits must never retroactively change closed or open orders.
**[INVARIANT]** Tax and service-charge **rates** are also snapshotted onto the order (`vat_rate_bp`, `service_charge_rate_bp`) at open time. Changing the rate in config never re-taxes existing orders.
**[INVARIANT]** Order money conservation (prices are VAT-inclusive, see §3.1): `total_satang = subtotal_satang − discount_satang + service_charge_satang`. `vat_satang` is the VAT *embedded* in `total_satang` — shown on the receipt, never added on top. For a `closed` order `SUM(payments where type='sale') − SUM(payments where type='refund') = total_satang`. Enforced before an order may move to `closed`.

### 3.1 Money calculation rules

All arithmetic is integer satang with **round-half-up** at each step: `roundDiv(n, d) = floor((n + d/2) / d)`. Never round a float.

1. `line_satang     = qty × (unit_price_satang + Σ modifier price_delta_satang)`
2. `subtotal_satang = Σ line_satang` over non-voided items
3. `discount_satang = Σ order_discounts.amount_satang`. A percent discount is resolved to satang when applied — `roundDiv(subtotal × value_bp, 10000)` — and the resolved amount is what is stored. `discount_satang ≤ subtotal_satang`.
4. `service_charge_satang = roundDiv((subtotal − discount) × service_charge_rate_bp, 10000)` (rate is 0 for now)
5. `total_satang    = subtotal − discount + service_charge`
6. `vat_satang      = total − roundDiv(total × 10000, 10000 + vat_rate_bp)` (7% → `vat_rate_bp = 700`)

The stored breakdown on `orders` is a cache of this function, recomputed from items/discounts on every mutation, never edited directly.

```sql
-- Identical schema on local SQLite and cloud Postgres (local is a subset)

-- === CONFIG tables (cloud → local, read-only on hub) ===

CREATE TABLE staff (
  id              TEXT PRIMARY KEY,            -- ULID
  username        TEXT NOT NULL UNIQUE,        -- lowercase login name
  name            TEXT NOT NULL,               -- display name
  password_hash   TEXT NOT NULL,               -- scrypt; never store the raw password
  role            TEXT NOT NULL,               -- owner | manager | cashier | employee | kitchen
  config_version  INTEGER NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE menu_categories (
  id              TEXT PRIMARY KEY,            -- ULID
  name            TEXT NOT NULL,               -- unique among active categories
  sort_order      INTEGER NOT NULL DEFAULT 0,  -- controls display order on POS & Menu Management
  active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE menu_items (
  id              TEXT PRIMARY KEY,            -- ULID
  name_th         TEXT NOT NULL,
  name_en         TEXT NOT NULL,
  price_satang    INTEGER NOT NULL,
  category        TEXT NOT NULL,
  station         TEXT NOT NULL DEFAULT 'kitchen',  -- kitchen | bar | dessert ...
  image_url       TEXT,                        -- optional HTTPS URL or resized data:image/(jpeg|png|webp)
  sort_order      INTEGER NOT NULL DEFAULT 0,  -- display order within category
  config_version  INTEGER NOT NULL,            -- monotonic
  active          INTEGER NOT NULL DEFAULT 1   -- owner enable/disable; NOT the same as sold-out
);

CREATE TABLE menu_modifiers (
  id                  TEXT PRIMARY KEY,        -- ULID
  menu_item_id        TEXT REFERENCES menu_items(id), -- non-NULL = inline option for that menu item
  name                TEXT NOT NULL,           -- e.g. "จาน", "โถ", "เล็ก", "ใหญ่", "ร้อน", "เย็น", "ปั่น"
  price_delta_satang  INTEGER NOT NULL DEFAULT 0,
  active              INTEGER NOT NULL DEFAULT 1
);

-- === LIVE OPERATIONAL STATE + TABLE LAYOUT (transactional, local → cloud) ===

CREATE TABLE dining_tables (
  id          TEXT PRIMARY KEY,
  label       TEXT NOT NULL,                    -- "A1", "ระเบียง 3" — unique among active tables
  zone        TEXT,
  active      INTEGER NOT NULL DEFAULT 1,       -- 0 = removed; never hard-delete, orders reference it
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
  -- NOTE: no status column — occupancy is transactional, see table_state
);

CREATE TABLE table_state (
  table_id        TEXT PRIMARY KEY REFERENCES dining_tables(id),
  status          TEXT NOT NULL DEFAULT 'free', -- free | seated | reserved
  order_id        TEXT,                         -- current open order, if seated
  reserved_name   TEXT,
  reserved_phone  TEXT,
  reserved_time   TEXT,
  reserved_guests INTEGER,
  reserved_note   TEXT,
  updated_by      TEXT NOT NULL,                -- staff id
  updated_at      TEXT NOT NULL                 -- hub clock
);

CREATE TABLE item_availability (
  menu_item_id TEXT PRIMARY KEY,                -- references menu_items.id (no FK: config may lag)
  available    INTEGER NOT NULL DEFAULT 1,      -- 0 = 86'd / sold out
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE orders (
  id                     TEXT PRIMARY KEY,       -- ULID
  order_no               TEXT NOT NULL UNIQUE,   -- human-readable, hub-issued: "0720-001"
  status                 TEXT NOT NULL,          -- open | closed | voided
  table_id               TEXT REFERENCES dining_tables(id),
  guest_count            INTEGER,                -- required (>= 1) for a table order, NULL for takeaway
  business_day           TEXT NOT NULL,          -- YYYY-MM-DD of the business day (see §4), not calendar midnight
  opened_by              TEXT NOT NULL,          -- staff id
  opened_at              TEXT NOT NULL,          -- ISO8601, hub clock
  closed_at              TEXT,
  -- money breakdown (all derived from events; conserved per invariant §3)
  subtotal_satang        INTEGER NOT NULL DEFAULT 0,  -- Σ items + modifiers
  discount_satang        INTEGER NOT NULL DEFAULT 0,  -- Σ order_discounts
  service_charge_rate_bp INTEGER NOT NULL DEFAULT 0,  -- basis points snapshot (1000 = 10%)
  service_charge_satang  INTEGER NOT NULL DEFAULT 0,
  vat_rate_bp            INTEGER NOT NULL DEFAULT 0,   -- basis points snapshot (700 = 7%)
  vat_inclusive          INTEGER NOT NULL DEFAULT 1,   -- snapshot; 1 = VAT embedded in prices (§3.1)
  vat_satang             INTEGER NOT NULL DEFAULT 0,
  total_satang           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE order_discounts (
  id            TEXT PRIMARY KEY,               -- ULID
  order_id      TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT REFERENCES order_items(id),-- optional: item-level discount
  kind          TEXT NOT NULL,                  -- percent | amount
  value_bp      INTEGER,                        -- if percent (basis points)
  amount_satang INTEGER NOT NULL,               -- resolved discount amount applied
  reason        TEXT NOT NULL,                  -- REQUIRED — anti-fraud
  actor_id      TEXT NOT NULL                   -- REQUIRED — who authorized
);

CREATE TABLE order_items (
  id                 TEXT PRIMARY KEY,
  order_id           TEXT NOT NULL REFERENCES orders(id),
  menu_item_id       TEXT NOT NULL,
  name_th            TEXT,                        -- snapshot at order time (§6.1)
  name_en            TEXT,                        -- snapshot at order time (§6.1)
  qty                INTEGER NOT NULL,
  unit_price_satang  INTEGER NOT NULL,          -- snapshot
  kitchen_status     TEXT NOT NULL DEFAULT 'queued',  -- queued | cooking | served | voided
  station            TEXT NOT NULL,
  note               TEXT,
  sent_at            TEXT                          -- NULL = draft (not yet sent to kitchen); set by order.send
);

CREATE TABLE item_modifiers (
  id                  TEXT PRIMARY KEY,
  order_item_id       TEXT NOT NULL REFERENCES order_items(id),
  name                TEXT NOT NULL,            -- snapshot ("extra shot")
  price_delta_satang  INTEGER NOT NULL
);

CREATE TABLE payments (
  id               TEXT PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id),
  shift_id         TEXT REFERENCES shifts(id),  -- active shift at payment/refund time for Z-report cash drawer reconciliation
  type             TEXT NOT NULL DEFAULT 'sale',-- sale | refund
  method           TEXT NOT NULL,               -- cash | edc | promptpay_dynamic | promptpay_static
  amount_satang    INTEGER NOT NULL,            -- amount applied to the order
  tendered_satang  INTEGER,                     -- cash only: amount handed over; change = tendered − amount
  idempotency_key  TEXT NOT NULL UNIQUE,
  verified_mode    TEXT NOT NULL DEFAULT 'auto',-- auto | manual_verified (see §6)
  slip_image_url   TEXT,                        -- validated compressed JPEG/PNG/WebP data URL for PromptPay transfer slip
  sync_status      TEXT NOT NULL DEFAULT 'pending',
  created_at       TEXT NOT NULL
);

-- Append-only event log — the sync unit and audit trail
CREATE TABLE events (
  id               TEXT PRIMARY KEY,            -- ULID (defines global ordering)
  type             TEXT NOT NULL,               -- order.opened | item.added | item.voided | payment.recorded | order.closed | ...
  aggregate_id     TEXT NOT NULL,               -- usually order id
  payload          TEXT NOT NULL,               -- JSON
  actor_id         TEXT NOT NULL,               -- staff who did it
  terminal_id      TEXT NOT NULL,
  created_at       TEXT NOT NULL,               -- hub clock
  idempotency_key  TEXT NOT NULL UNIQUE,
  sync_status      TEXT NOT NULL DEFAULT 'pending'  -- pending | acked
);
```

**Write path [INVARIANT]:** every mutation is written to `events` first, then applied to state tables, in one SQLite transaction. State tables are a projection of the event log. Voids and discounts MUST carry `actor_id` + a reason in payload — this is the anti-fraud audit trail.

---

## 4. Sync Engine

### Upstream (events → cloud)

- Sync worker on hub (`packages/hub/src/sync.ts`) selects `events WHERE sync_status = 'pending' ORDER BY id LIMIT 500`, batches them to `POST <cloud_sync_url>/v1/sync/events`.
- Wire contract (`SyncEventsBatchRequest`): `{ schema_version: 1, tenant_id, store_id, events: [{ id, type, aggregate_id, payload, actor_id, terminal_id, created_at, idempotency_key }] }`, authenticated with `Authorization: Bearer <cloud_sync_api_key>` plus `X-Tenant-Id` and `X-Store-Id` headers.
- Cadence: every 15–30s when online; immediate flush when queue was empty and a new event arrives; exponential backoff on failures without blocking local POS operations.
- Cloud upserts by `(tenant_id, store_id, idempotency_key)` — replays are no-ops. **[INVARIANT]** the sync endpoint is fully idempotent; retrying a partially-delivered batch must never double-count.
- On 2xx ack (`{ ok: true, acked_ids: [...] }`), hub marks only the confirmed batch IDs as `sync_status = 'acked'` inside one SQLite transaction. Queue drains strictly in ULID order.
- Store-first rollout: in Phase 1–3, the store hub remains authoritative for daily operations and pushes all transactional + local catalog events upstream so owners can inspect financials and back-office reports online; two-way cloud config push is deferred to Phase 4.

### Downstream (config → hub)

- Hub polls `GET /v1/sync/config?since_version=N` when online.
- Config carries a monotonic `config_version`. Hub applies atomically (transaction), then broadcasts a `config.updated` frame to all terminals over WebSocket.
- Conflicts: last-write-wins on the cloud side (owner edits on dashboard). Local never edits config, so there is no merge.

### ID / numbering

- ULIDs everywhere for PKs (offline-safe, sortable).
- `order_no` is a per-day human sequence issued by the hub (`MMDD-###`). The hub is the only issuer in the LAN → no collisions. If designing for multi-branch later, prefix with branch code.

### Clocks

- All timestamps use hub clock. Hub NTP-syncs when online. ULID ordering tolerates modest drift.

### Business day

- Timezone is `Asia/Bangkok` (+07:00). The business day rolls over at **05:00 local**, not midnight: `business_day = date(hub_now_local − 5h)`. An order opened at 01:30 on the 21st belongs to business day 20.
- `order_no` sequences and daily reports both key on `business_day`.

### Store identity (Multi-Tenant)

- Every cloud table carries `tenant_id` (customer / organization) and `store_id` (branch) enforced by PostgreSQL Row-Level Security (RLS) so customers can never see or overwrite another tenant's data.
- Each local hub stores its own `tenant_id`, `store_id`, `cloud_sync_url`, and write-only `cloud_sync_api_key` in `settings` (`owner`-only to modify; `cloud_sync_api_key` is never returned over WS, never written into `events`, and scrubbed from SQLite backup snapshots).
- Cloud uniqueness for order numbers is `UNIQUE(tenant_id, store_id, business_day, order_no)` — `order_no` alone repeats every year and across branches.

---

## 5. API Contract (sketch)

```
POST /v1/sync/events            # batch ingest; body: {store_id, events: [...]}; auth: store API key
GET  /v1/sync/config            # ?since_version=N → {config_version, menu_items, staff, tables}
GET  /v1/reports/daily          # dashboard; ?date=YYYY-MM-DD
POST /v1/promptpay/charge       # create dynamic QR {order_id, amount_satang} → {qr_payload, charge_id}
POST /v1/promptpay/webhook      # PSP callback → emits payment.confirmed back to hub via poll/WS
```

Hub ⇄ terminal WebSocket frames (LAN):

```
POST /api/auth/login                            # sets HttpOnly SameSite=Strict pos_session cookie (Max-Age = session_ttl_hours, default 8h)
POST /api/auth/logout                           # revokes session & clears pos_session cookie
c→s: auth.cookie {terminal_id}                  # browser authenticates WS using the HttpOnly pos_session cookie
c→s: auth.login {terminal_id, username, password}   # non-browser / CLI direct login
c→s: auth.token {terminal_id, token}                # non-browser / CLI token resume
c→s: auth.logout {}                                 # ends the session server-side
s→c: auth.ok {staff: {id, username, name, role}, token?, expires_at, expires_in_ms, snapshot} | auth.required | auth.error {message, retry_after_s?}
c→s: order.open {table_id, guest_count}         # guest_count REQUIRED (>= 1) when table_id is set
c→s: order.set_guests {order_id, guest_count}   # party grew or shrank
c→s: table.add {label, zone}                    # permission manage_tables
c→s: table.remove {table_id}                    # soft delete; refused while the table is seated
c→s: menu.add {name_th, name_en, price_satang, category, station, image_url?, sort_order?, options?[]}   # permission manage_menu
c→s: menu.update {menu_item_id, name_th, name_en, price_satang, category, station, image_url?, sort_order?, options?[]}
c→s: menu.remove {menu_item_id}                 # soft delete (active = 0); past order snapshots untouched
c→s: menu.reorder {category, item_ids[]}        # permission manage_menu; reorders items and moves across categories
c→s: category.add {name} / category.rename {category_id, name} / category.remove {category_id} / category.reorder {category_ids[]}
c→s: modifier.add / modifier.remove             # permission manage_menu; menu_modifiers catalog
c→s: settings.get / settings.update             # permission manage_settings; reloads printers, logo & receipt_template live; owner-only webhook secret & session_ttl_hours
c→s: printer.discover / printer.test {station}  # permission manage_settings; scans LAN TCP/9100 and returns live print test result
c→s: sessions.list / session.revoke / sessions.revoke_all  # owner-only active session inspection & force-logout
c→s: staff.list / staff.add / staff.update      # permission manage_staff; revokes sessions on deactivate
c→s: history.list {business_day?}               # permission open_drawer (owner/manager/cashier); closed/voided orders by business day
c→s: payment.refund {order_id, method, amount_satang, reason} # permission refund
c→s: item.add {order_id, menu_item_id, qty, modifiers[], note}   # creates a DRAFT line
c→s: item.remove {order_item_id}                # drafts only, no reason needed
c→s: order.send {order_id}                      # drafts → kitchen: per-station tickets to station printers + KDS, plus 1 combined counter order slip on receipt printer (when print_order_slip enabled)
c→s: item.void {order_item_id, reason}          # sent items only; reason REQUIRED
c→s: kitchen.set_status {order_item_ids[], status: queued|cooking|served}
c→s: kds.subscribe {stations[]}                 # KDS screen; answered with kds.snapshot
c→s: payment.record {order_id, method, amount_satang, tendered_satang?, slip_image_url?}
c→s: order.close {order_id, print_receipt?}     # closes order & issues receipt; print_receipt=false skips auto-print so staff can ask customer
c→s: receipt.print {order_id}                   # idempotently prints the original abbreviated receipt on demand (no "*** สำเนา ***")
c→s: receipt.reprint {order_id}                 # prints a copy ("*** สำเนา ***")
s→c: receipt.issued {receipt, printed?}         # printed=false triggers post-payment "รับใบเสร็จ / ไม่รับใบเสร็จ" prompt
s→c: shift.state {shift} / shift.status {open}  # open_drawer roles receive full shift totals; employee receives only boolean shift.status
s→c: menu.updated {menu_items[], menu_categories[]}  # broadcast on menu or category changes
s→c: order.state {full order projection}         # broadcast to subscribed terminals
s→c: kds.snapshot {tickets[]} / ticket.update {ticket}   # only to sessions subscribed to that station
s→c: config.updated {config_version}
```

**Kitchen flow.** Lines are drafts until `order.send` (Ocha-style "ส่งครัว"): drafts count toward the bill but are invisible to the kitchen and can be removed freely. A send stamps `sent_at` on every draft and yields one **ticket per station** = `(order, station, sent_at)`; that ticket is printed on the station's printer and pushed to subscribed KDS screens. Voiding a sent item re-pushes its ticket so the kitchen stops; a ticket leaves the KDS when no item is `queued`/`cooking`. An order cannot be closed while it has drafts.

**[INVARIANT]** The hub stamps `actor_id` / `terminal_id` on every event from the authenticated connection — clients never send them. The hub enforces permissions on every command; the terminal only hides buttons. Every c→s command carries a client-generated `idempotency_key` (ULID), so a retried frame is a no-op.

### Authentication & roles

**[INVARIANT]** Permissions derive from `staff.role` alone — there are no per-user grants. The table below is the whole model; `owner` is the highest role and implicitly holds every permission, including ones added later. Legacy databases with `admin` or `waiter` roles are migrated automatically (`admin` → `owner`, `waiter` → `employee`) on open.

| Role | take_payment | void | discount | refund | open_drawer | manage_tables | manage_menu | manage_staff | manage_settings | manage_inventory | view_reports |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|
| `owner` (เจ้าของร้าน) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `manager` (ผู้จัดการ) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `cashier` (แคชเชียร์) | ✅ | — | — | — | ✅ | — | — | — | — | — | — |
| `employee` (พนักงาน) | ✅ | — | — | — | — | — | — | — | — | — | — |
| `kitchen` (ครัว) | — | — | — | — | — | — | — | — | — | — | — |

- `owner` holds exclusive governance controls: creating/editing `owner` accounts (last active `owner` protected), configuring `session_ttl_hours`, viewing/revoking active sessions, configuring Cloud Sync / webhook secret, and creating/downloading SQLite backups.
- `cashier` holds `take_payment` + `open_drawer` (open/close shift, paid-out, cash drawer kick, order history & receipt reprint, and 86/sold-out menu toggles).
- `employee` holds `take_payment` only: sees only the floor plan (`/tables`) and table order/payment screen (`/order/:id`) so staff can take Cash (when a shift is open) or PromptPay QR + slip photo at the table without access to shift totals, order history, voids, discounts, refunds, or management screens.
- `kitchen` role is restricted to kitchen display operations only (`kds.subscribe` and `kitchen.set_status`); logging in as `kitchen` opens the kitchen screen directly with no access to tables, orders, shifts, or billing.
- Login is **username + password**. Usernames are compared lowercased and trimmed. Passwords are scrypt-hashed with a per-password salt (parameterized format, capped at 128 chars); a login for an unknown username still burns one hash so response time does not reveal whether the account exists.
- The hub throttles failed logins both per username (5 failures → 30-second lockout, reported as `retry_after_s`) and per client IP (password-spray & token-auth rate limiting), alongside HTTP rate limits and WebSocket `Origin` / connection / idle-timeout enforcement.
- On success (`POST /api/auth/login`), the hub issues an opaque session token inside an **`HttpOnly; SameSite=Strict; Path=/; Max-Age=<ttl>`** cookie (`pos_session`; default 8 hours = `28800s`, configurable by `owner` from 1–24 hours via `settings.session_ttl_hours`; plus `Secure` over HTTPS) and stores only its **SHA-256 hash** in the local-only `sessions` table (`token, staff_id, terminal_id, created_at, last_seen_at`). Browser JavaScript never holds the session token or password: WebSocket upgrades (`auth.cookie`) and HTTP APIs (`/api/admin/backup`) authenticate automatically from the `HttpOnly` cookie. Every session has a fixed absolute lifetime from login (`created_at + session_ttl_hours`) across all roles (including `kitchen`); once expired, both the browser cookie and the server session expire, active WebSocket terminals are evicted back to the login screen, and the user must log in again to obtain a fresh cookie. Terminals display a 15-minute expiry warning banner with in-place password renewal (rotating the cookie without leaving the current order screen), and `owner` can inspect or force-logout active sessions (`sessions.list` / `session.revoke` / `sessions.revoke_all`). Sessions are also immediately revoked when a staff row goes `active = 0` or its role/password changes.
- Sessions are hub-internal: never synced to the cloud, cleared on logout (`POST /api/auth/logout` clears the cookie with `Max-Age=0` and evicts active sockets), and explicitly scrubbed (`DELETE FROM sessions`) inside every backup snapshot.
- **Role-scoped visibility & hardening:** `snapshot(role)` and WS broadcasts strip sensitive operational state (cash shifts, floor orders) from unauthorized roles (`kitchen` receives no shift or floor orders; `employee` receives `active_shift: null` and only boolean `shift_open` / `shift.status` so cash totals are never disclosed). Client-initiated PromptPay `payment.record` is always forced to `manual_verified` (only HMAC-verified webhooks emit `auto`). `promptpay_webhook_secret` is write-only (never returned to clients or logged in events). Owner backup/system endpoints require `owner` role via the `HttpOnly` `pos_session` cookie or `Authorization: Bearer` header (never query-string tokens). Modifier prices are enforced from the server catalog, printer hosts validate against SSRF targets, ESC/POS strips control bytes, and the client offline queue is allowlisted and scoped by `staff_id`.
- **Physical risk:** the hub's SQLite file holds the password hashes. Keep the mini PC physically secured; a stolen disk is an offline cracking target regardless of the hash function.

---

## 6. Payments, receipts & operations (Thai context)

- **Cash**: payment amount is locked to `order.due_satang` on the UI; cash tendered defaults to `0` and requires `tendered >= due` before confirming; records `amount_satang` and `tendered_satang` (change = tendered − amount). Pulses the drawer (§6.2). Works 100% offline.
- **PromptPay QR with amount** — the store's everyday path. The hub builds the EMVCo PromptPay payload (store PromptPay ID from `settings` + `total_satang`) **locally**; showing/printing the QR needs no internet and no PSP.
  - Confirmation tier 1 (day one): staff must capture a live transfer slip photo using the device rear camera (`capture="environment"`, gallery upload disabled) before confirming payment (`verified_mode = 'manual_verified'`, compressed JPEG persisted in `payments.slip_image_url` and viewable fullscreen in `/history`). Enforced both on the UI and server-side on the Hub via `settings.require_promptpay_slip` (default `true`, `owner`-only to change).
  - Confirmation tier 2 (later, optional): a bank/PSP webhook marks payments `auto`; still-manual ones are listed for reconciliation on the dashboard.
  **[INVARIANT]** Manual confirmation must always remain available; never make automatic confirmation the only PromptPay path.
- Card/EDC, e-wallets and delivery payouts are out of scope (`payments.method` can grow later).
- Closing an order: payments must satisfy the conservation rule in §3, then `status = 'closed'`, `closed_at` set, the table freed (`table_state` → `free`) and the receipt record issued — all in one transaction on the `order.closed` event. By default from the POS UI (`print_receipt: false`), physical printing is deferred to a post-payment prompt (**"รับใบเสร็จ (พิมพ์)"** → `receipt.print`, or **"ไม่รับใบเสร็จ"**) to avoid wasting paper.

### 6.1 Receipts & customizable format (ใบเสร็จ / ใบกำกับภาษี)

Every closed order issues a gap-free receipt snapshot (`receipts` table) with store identity, tax ID, POS machine code, item lines, embedded VAT, and payments. Store owners can customize the printed and on-screen receipt layout via `settings.receipt_template` in `/settings` (with live preview): heading title (default `"ใบเสร็จ"`), multi-line header text (address/phone), multi-line footer text, store logo (`settings.store_logo`), and visibility toggles (`show_logo`, `show_tax_id`, `show_pos_id`, `show_vat`, `show_cashier`, `print_order_slip`). Full tax invoices (`kind = 'full'`) always include full statutory VAT details regardless of template toggles.

- `receipt_no` is a separate sequence from `order_no`: one monotonic counter per hub (`settings.receipt_counter`, formatted `<prefix><8 digits>`), issued inside the `order.closed` transaction. Never reused. A reprint reproduces the same number and is stamped "สำเนา".
- `receipts` table: `id, order_id, receipt_no, kind (abbreviated | full | copy), issued_at, actor_id, payload` — `payload` is a JSON snapshot of the printed lines, so a receipt is reproducible after any menu edit.
- Full tax invoice (เต็มรูป) on request: same order, needs customer name/address/tax ID, references the abbreviated receipt it supersedes. Dashboard feature; the hub only needs to keep the data.
- Add `order_items.name_th` / `name_en` **snapshots** when implementing receipts (today names are joined from `menu_items`; a rename must not alter a tax document).
- Daily VAT summary for ภ.พ.30 = Σ `vat_satang` over closed orders per business day (dashboard report).

### 6.2 Shifts & cash drawer

- `shifts`: `id, opened_by, opened_at, opening_cash_satang, closed_by, closed_at, expected_cash_satang, counted_cash_satang, difference_satang, note`. At most one open shift per hub; cash payments and drawer opens require one.
- `expected_cash = opening_cash + Σ cash sales − Σ cash refunds − Σ paid-outs`. Paid-outs are events (`drawer.paid_out {amount_satang, reason}`) with actor.
- Drawer opens via ESC/POS pulse through the receipt printer: automatically on cash payment, or by `drawer.open` (permission `open_drawer`, always an event with actor).
- Shift close prints and stores a Z-report: sales by payment method, VAT total, voids and discounts with actors, over/short.

### 6.2b Seating & table layout

- Seating a table is a two-step tap: choose a free table → enter the **guest count** → confirm. `order.open` refuses a table order without `guest_count >= 1`; takeaway orders carry `NULL`. The count is editable afterwards (`order.set_guests`) because parties grow.
- Guest count is the denominator for the reports the owner actually wants (spend per head, covers per service), so it is captured at seating rather than inferred later.
- A seated table reads **green** on the floor plan; free tables are neutral. An order with unsent drafts keeps its amber outline on top of that.
- Layout editing (`manage_tables`) is behind an explicit edit mode so a busy waiter cannot delete a table by mistyping. `table.remove` is a soft delete (`active = 0`) — closed orders still reference the row — and is refused while the table is seated. Labels must be unique among active tables.
- **Tables are grouped into หมวด (zones) named by a single letter — A, B, C …** (decided 2026-09-13). `dining_tables.zone` holds the letter and `label` is that letter plus a number the manager types (`A` + `7` → `A7`), so a label always identifies its own group. The floor plan renders one section per letter, sorted.
- **Nothing is seeded.** A fresh hub has zero tables; an admin or manager lays out the floor from the POS. The floor plan therefore must have a usable empty state that leads into edit mode.

### 6.3 Table operations

Each is an event on the order aggregate(s); `table_state` changes in the same transaction. Money conservation (§3) must hold for every affected order afterwards.

- `order.move_table {order_id, to_table_id}` — target must be free.
- `order.merge {source_order_id, target_order_id}` — moves every non-voided item to the target (as `item.moved` events), then voids the source with reason `merged`. The source `order_no` stays in the log.
- Discounts do not follow items across merge; staff re-apply them. Audit clarity beats cleverness.

### 6.4 Discounts

- Order-level discounts are `order_discounts` (§3): percent or amount, `reason` + `actor_id` required, permission `discount`.
- Item-level discount: an `order_discounts` row with `order_item_id` set; it reduces that line before order-level discounts (§3.1 step 3).

### 6.5 Inventory & recipes

- Config (cloud → local): `ingredients {id, name, unit, low_stock_threshold}`, `recipes {menu_item_id, ingredient_id, qty_per_unit}`. Transactional (local → cloud): `stock_movements {id, ingredient_id, delta, kind: sale | purchase | waste | count, ref, actor_id, created_at}`.
- Deduct on `order.closed`, not on `item.added` (voids would otherwise need compensating entries): the hub emits `stock.deducted` per ingredient from the recipe as of close time.
- Purchases, waste and counts are entered on the dashboard (or a hub stock screen). Low-stock alerts are a dashboard concern. "86'd" stays a manual switch (§1); auto-86 at zero stock is a later option.

### 6.6 Menu, categories & inline options

- **Categories (`menu_categories`)** are first-class ordered records (`sort_order`). Admins/managers can add, rename (atomically updating active `menu_items`), delete empty categories, and reorder categories via drag-and-drop or up/down buttons in Menu Management (`/menu`).
- **Menu ordering**: items can be reordered within a category or dragged across categories (`menu.reorder`), updating `sort_order` atomically and broadcasting live to all terminals.
- **Inline item-specific options & multi-group selectors**: each menu item can define its own selectable variants directly in the Add/Edit Menu Item sheet (`menu_modifiers` rows bound to `menu_item_id`, ordered by `id`). Options prefixed with `กลุ่ม: ตัวเลือก` (e.g., `ข้าวผัด`: `รูปแบบ: ธรรมดา/ต้มยำ/รถไฟ`, `ไซส์: S/M/L`, `เนื้อสัตว์: หมู/ไก่/กุ้ง/เนื้อ/ทะเล/รวม/ปู`) automatically render as grouped cards in Menu Management (`+ เพิ่มกลุ่มตัวเลือก`) and independent single-select radio groups on the Order screen with live additive pricing.
- **Grouped "ทั้งหมด" view & mobile rail**: on the Order screen, categories sit in a vertical left rail (`.menu-cat-rail`) with Grid/List view toggle and in-order quantity badges; selecting "ทั้งหมด" groups menu cards under category headers following `menu_categories.sort_order`.

---

## 7. Failure Modes

| Failure | Behavior |
|---|---|
| Internet down | Fully operational. Sync queue grows; drains in order on reconnect. PromptPay QR with amount is generated locally (§6); only automatic payment confirmation waits for reconnect. |
| Hub down (the real SPOF) | Mitigations: mini PC on UPS; SQLite WAL + hourly snapshot to USB/NAS. Primary POS terminal enters **degraded mode**: accepts orders into local IndexedDB with client-ULIDs, replays them to hub on recovery. Accept that KDS is dark during outage (kitchen falls back to printed/verbal tickets). |
| Terminal down | Stateless beyond the hub; any tablet can take over by logging in. |
| Clock drift | Hub clock is authoritative + NTP; ULIDs preserve ordering. |

Degraded-mode replay: on hub recovery, terminal POSTs its buffered events; hub assigns real `order_no`s and merges by idempotency key. Print any missed kitchen tickets on recovery.

---

## 8. Tech Stack

| Layer | Choice | Rationale |
|---|---|---|
| Hub | **Node 24 + TypeScript**, `node:sqlite` (WAL), `ws` | Decided 2026-09-13: Node is what's installed; no native build step on Windows. Go stays an option if a single binary is ever needed. |
| POS/KDS | PWA — **React + Vite**, service worker, WebSocket client | Runs on the store's existing iPads (Safari, Add to Home Screen) and any Android tablet/phone; one codebase for POS and KDS |
| Printer | ESC/POS over TCP 9100, driven by hub | No terminal-side drivers |
| Cloud API | Go / Hono / Fastify on one VPS | Single store = tiny load |
| Cloud DB | Postgres | Config source of truth + event archive + reporting |
| Dashboard | SPA (same framework as PWA) | Reuse components |

---

## 9. Accepted Trade-offs

1. **Hub-centric over P2P/CRDT**: single point of failure in-store, but consistency logic stays simple. CRDT between tablets is more robust but complexity is unjustified at single-store scale.
2. **Event log write overhead**: slightly more writes per mutation, in exchange for a free audit trail — critical for POS, where voids/discounts are the classic fraud vector.
3. **PWA over native**: gives up some performance/hardware access for radically simpler deploy/update.

## 10. Revisit When Going Multi-branch

- `order_no` needs a branch prefix.
- Config needs per-branch overrides (price, menu availability). Table layout stays branch-owned (§1) — the cloud reads it, never pushes it.
- Cloud shifts from passive mirror to active coordinator (cross-branch reporting, central member/loyalty DB).

---

## 11. Implementation Order

Ordered by what the store uses every day on Ocha today (see store profile at the top).

1. ~~Hub skeleton: SQLite schema + event-log write path + WebSocket server.~~ Done.
2. ~~POS PWA: table map → order screen → send to hub.~~ Done.
3. ~~**Kitchen**: KDS route with per-station ticket subscription + kitchen printer (ESC/POS ticket per station, Thai via TIS-620 code page). Kitchen status changes (`cooking`, `served`) flow back to the POS.~~ Done. Printers are configured in `settings.printers`; if a printer only supports Thai as a bitmap, add a raster encoder in `print/escpos.ts`.
4. ~~**Close bill**: cash (tendered/change, drawer pulse), PromptPay QR with amount (local generation, manual confirm), receipt as abbreviated tax invoice with `receipt_no` (§6.1), item-name snapshots.~~ Done.
5. ~~**Shifts**: open/close, cash count, paid-outs, Z-report (§6.2).~~ Done.
6. ~~**Table operations**: move / merge; discounts (§6.3, §6.4).~~ Done (order/item discounts).
7. ~~**Phones**: staff ordering layout for iPhone/Android (one-hand use); item availability ("86") switch.~~ Done.
8. ~~**Owner Dashboard & Admin**: local daily sales & comprehensive analytics Dashboard (`/reports`, accessible when logging in as `admin`/owner or `manager`), ภ.พ.30 VAT summary, menu/staff/settings editing, and inventory/recipes (§6.5).~~ Done. (Separate Cloud Owner Dashboard & Cloud Config Sync removed — owner uses the built-in POS Dashboard directly.)
9. ~~PromptPay automatic confirmation + reconciliation view; degraded mode on the primary terminal; snapshot/restore tooling.~~ Done (`POST /api/promptpay/webhook` with HMAC-SHA256 + `/history` reconciliation filter, `localStorage` offline queue with FIFO idempotent replay & `local-*` order remapping, hourly `VACUUM INTO` backups + `GET /api/admin/backup` + `tools/restore-backup.mjs`).
10. ~~**Security hardening & Menu/Category management**: full codebase security audit & remediation (hashed session tokens, backup session scrubbing, RBAC-before-idempotency, catalog modifier pricing, PromptPay `manual_verified` enforcement, write-only webhook secret, rate limits, WS Origin/timeout guards, role-scoped snapshots/broadcasts, SSRF/ESC-POS/offline-queue hardening + `security.test.ts`); inline item-specific options; `menu_categories` CRUD + drag/button reordering; grouped `"ทั้งหมด"` order catalog; `tools/import-fairfae-menu.mjs`.~~ Done.
11. ~~**HttpOnly Cookie Auth, Session Governance, Backup UI & KDS Bell**: migrated browser auth to `HttpOnly; SameSite=Strict` `pos_session` cookies (`POST /api/auth/login`, `POST /api/auth/logout`, WS `auth.cookie` via `/ws`, Vite dev proxy, zero token in JS/`localStorage`, cookie support on `GET /api/admin/backup`); fixed absolute session TTL (default 8h, configurable 1–24h by `admin` via `settings.session_ttl_hours`) with proactive WS eviction, 15-minute expiry warning banner + in-place password renewal sheet, and sidebar expiry display; `admin` Active Sessions management (`sessions.list`, `session.revoke`, `sessions.revoke_all`) & SQLite Backup/Download panel in `/settings`; upgraded KDS new-ticket alert to a 3-pass (~3.3s) Web Audio bell with gesture unlock & toolbar enable button.~~ Done.
12. ~~**Production Store Rollout (Fair Fae Cafe & Restaurant — 2026-12-28)**: native Windows 1-click deployment (`Start-POS.bat` / `Install-POS-AutoStart.bat`, offline LAN HTTPS `:24443` + `:24080` redirect, removed Docker); native Thai raster thermal printing (`@resvg/resvg-js` + bundled `IBM Plex Sans Thai` + `U+0E33` fix) & LAN TCP/9100 printer auto-discovery; store logo across receipts & UI; live Receipt Format Editor (`settings.receipt_template`) with default `"ใบเสร็จ"` title & ask-before-print receipt confirmation (`receipt.print`); per-station kitchen/bar/dessert tickets + combined counter order slip (`orderSummaryTicket`); 5 customer roles (`owner`, `manager`, `cashier`, `employee`, `kitchen`) with automatic DB migration and shift-status scoping; locked payment amount, cash tendered defaulting to `0`, and mandatory iOS-safe live camera transfer slip photo capture (`payments.slip_image_url`, `/history` lightbox); mobile vertical category rail + Grid/List toggle; multi-group item option editor & selector + full 306-item Fair Fae menu import; auto-updating Service Worker (`no-cache` + `controllerchange` reload).~~ Done.
13. **Multi-Tenant Cloud Sync Roadmap (Store-first, staged):**
    - ~~**Phase 1 (Hub Store Identity & Upstream Event Sync Worker)**: add `tenant_id`, `store_id`, `cloud_sync_url`, write-only `cloud_sync_api_key` (admin-only, backup-scrubbed) and `SyncWorker` (`packages/hub/src/sync.ts`) that streams pending `events` upstream to `POST /v1/sync/events` in ULID order with idempotent ack + backoff + `system.status` telemetry + `sync.flush`.~~ Done.
    - **Phase 2 (`packages/cloud-api` — Fastify + PostgreSQL RLS)**: multi-tenant schema (`tenants`, `stores`, `cloud_users`, `store_api_keys`, `synced_events`, financial/order projections) with strict PostgreSQL Row-Level Security, `POST /v1/sync/events` ingest, and online financial/back-office read APIs.
    - **Phase 3 (`packages/cloud-web` — Next.js)**: Online Back-Office Portal for owners (multi-branch sales, financials, shifts, VAT ภ.พ.30, inventory) + Super Admin portal to provision/isolate tenants and issue store API keys.
    - **Phase 4 (Optional Downstream Config Sync)**: cloud-managed central menu/pricing/staff sync down to branches once store operations are mature.
