# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Spec first

- `POS_DESIGN.md` is the source of truth. Read the relevant section before implementing. Lines marked **[INVARIANT]** must not be violated.
- If the work needs to deviate from the spec, or you find a gap or contradiction in it: stop and ask, then update `POS_DESIGN.md` in the same change. Never deviate silently.
- Roadmap and progress live in §11 "Implementation Order" (finished steps are struck through). Update it there when you finish a step — do not track status in this file too.
- Ownership: `dining_tables` is hub-owned transactional data (§1). `menu_categories` and `menu_items` (including inline item-specific `options` stored in `menu_modifiers`, supporting multi-group `กลุ่ม: ตัวเลือก` syntax) can also be added/updated/reordered/soft-deleted locally from the POS (`manage_menu` permission for `owner`/`manager`), emitting `menu.*` and `category.*` events without affecting existing order snapshots.

## Language

Talk to the user in Thai. Code, identifiers, comments, commit messages and the spec stay in English. Customer-facing UI strings are Thai.

## Commands (from repo root)

- `npm run hub` — hub on :8080 under `node --watch`, so it **restarts itself** whenever you edit hub source; check port 8080 before starting another one. Auto-seeds demo config into `packages/hub/data/hub.db` when the DB is empty.
- `npm run pos` — Vite dev server on :5173, proxies `/api` and `/ws` to Hub on :8080 (same-origin for `HttpOnly` cookies)
- `npm run build -w @pos/pos` — after this the hub serves `packages/pos/dist` itself on :8080
- `npm test` / `npm run typecheck` / `npm run lint` — all workspaces; add `-w @pos/hub` to test one
- Formatting is automatic: a PostToolUse hook runs Prettier + `tsc` on every file you write (`.claude/hooks/post-edit.mjs`). A type error blocks with the tsc output — fix it before moving on.
- Single test file: `node --test packages/hub/src/hub.test.ts`
- Production / 1-click Windows launch (no Docker): `Start-POS.bat` or `Install-POS-AutoStart.bat` (`scripts/start-hub.ps1 -Https`, Scheduled Task `RestaurantPOSHub`) — runs Hub natively on Windows with offline LAN HTTPS (`:24443`, HTTP redirect `:24080` → `:24443`, auto-generated X.509 v3 LAN CA/cert in `data/certs/` + `/ca.crt` download) and Windows Firewall rules.
- Store menu: `packages/hub/data/hub.db` holds the imported Fair Fae Cafe & Restaurant menu (306 items across 21 categories with grouped options). Never overwrite `seed.ts` with store items; tests depend on `seed.ts` fixtures.
- Demo logins for fresh seeded DBs (username / password): `owner`/`owner1234` · `manager`/`manager1234` · `cashier`/`cashier1234` · `employee`/`employee1234` · `kitchen`/`kitchen1234` (seed runs only on an empty DB — `/reset-db` after changing `seed.ts`; `migrate()` automatically converts legacy `admin` → `owner` and `waiter` → `employee` roles without breaking existing usernames).
- The seed creates staff and menu but **no tables** — the floor plan starts empty and is built from the POS (spec §6.2b). Tests that need tables call `hub.addTable` in their setup.
- KDS is role-driven inside the same PWA (no separate `/kds` URL): logging in as `kitchen` (`kitchen`/`kitchen1234`) lands exclusively on the kitchen display and hub rejects non-kitchen commands; `owner`/`manager` can also switch to the kitchen view in-app. New KDS tickets play a 3-pass (~3.3s) Web Audio kitchen bell (`packages/pos/src/sound.ts`) with synchronous gesture unlock and a toolbar enable button when browser autoplay blocks audio after reload.
- Printers are runtime config: `settings.printers` JSON `[{name, station, host, port?, codepage?, width?, print_mode?, font_size?}]`, read at hub start and reloaded live on `settings.update` (with LAN TCP/9100 auto-discovery via `printer.discover` and live `printer.test`). Default `print_mode` is `'raster'` (`packages/hub/src/print/raster.ts` using `@resvg/resvg-js` + bundled `IBM Plex Sans Thai` fonts + Thai `U+0E33` SARA AM decomposition fix) so Thai renders cleanly on any 58mm/80mm thermal printer without ROM codepages. On `order.send`, dedicated station printers (`kitchen`/`bar`/`dessert`) receive per-station `kitchenTicket` slips, while the counter `receipt` printer prints one combined `orderSummaryTicket` slip (when `receipt_template.print_order_slip` is enabled). `node packages/hub/tools/fake-printer.mjs` is a fake ESC/POS printer on :9100 that prints decoded Thai text.
- Skills: `/smoke-test` (start hub + Vite and drive the whole flow in a browser), `/reset-db` (wipe `hub.db` so the seed reruns).

## UI conventions (packages/pos)

- There are **no tests here**. Correctness comes from `npm run typecheck -w @pos/pos`, `npm run lint`, and actually driving the app in a browser — use `/smoke-test`. Both UI bugs that reached the user this far passed typecheck and lint.
- Every modal is a bottom sheet, so `.toast` is pinned to the **top** of the viewport at z-index 10. Moving it back to the bottom hides every error behind an open sheet.
- Classes are shared across screens: never hide one globally in a media query. A blanket `.chips { display: none }` for narrow screens silently removed the หมวด picker on iPad — scope it (`.topbar .chips`).
- Flex-column scroll containers (`.page-body`, `.menu-scroll`) must keep `flex-shrink: 0` on direct children (especially `overflow-x: auto` bars like `.cat-tabs`) and `min-width: 0` on flex/grid containers (`.register-layout` uses `minmax(0, 1fr) 390px`, `.menu-card` uses `align-items: stretch; overflow: hidden`) so long option strings never overflow across neighboring cards or push `.cart-panel` off-screen.
- Image compression (`packages/pos/src/image.ts`) must use `createImageBitmap` with a `FileReader` (`data:` URL) fallback and reset `input.value = ''` only in `.finally()` so iOS Safari camera captures work reliably; `HTML_CSP` includes `blob:` in `img-src`.
- Multi-button `.row.wrap-row` action bars need a real `flex-basis` (`flex: 1 1 200px`) and `button > svg { flex-shrink: 0 }` so buttons wrap cleanly onto new rows without crushing icons or clipping off the right edge of sheets.
- Service Worker (`public/sw.js` + `main.tsx`) serves `index.html` and `sw.js` with `cache-control: no-cache` and reloads automatically on `controllerchange` so terminals receive new builds immediately.

## Runtime constraints

- Node 24 runs `.ts` directly (type stripping) — hub and shared have no build step. So: relative imports must end in `.ts`, no `enum`, no constructor parameter properties, `import type` for types. tsconfig enforces this (`erasableSyntaxOnly`, `verbatimModuleSyntax`).
- `@pos/shared` is consumed as source (`exports` → `src/index.ts`) by both the hub (Node) and the PWA (Vite). Keep it browser-safe: no `node:` imports there.
- SQLite is the built-in `node:sqlite`. Read rows through `one()`/`many()` in `packages/hub/src/db.ts` — raw rows are null-prototype objects and break `deepStrictEqual` and spread-based code.
- Every hub mutation goes through `Hub.execute()`: idempotency-key check, then `events` insert, then state tables, all inside one `transaction()`. Add new commands the same way; never write state tables without an event.

## Auth

Username + password (scrypt, parameterized hash format), `owner` is the top role (`owner | manager | cashier | employee | kitchen`). Permissions come from the role alone — see the table in spec §5; there are no per-user grants, so add capability by changing `ROLE_PERMISSIONS` in `@pos/shared`, never by special-casing a user. `employee` holds `take_payment` (can take cash when shift is open + PromptPay QR with live slip photo at tables) while receiving only `shift_open: boolean` (`active_shift: null`) so drawer balances stay hidden. A browser terminal stays signed in via an `HttpOnly; SameSite=Strict` `pos_session` cookie issued by `POST /api/auth/login` (`Max-Age` matches `settings.session_ttl_hours`, 1–24h, default 8h = `28800s`, `owner`-only to change); the hub stores only its SHA-256 hash in `sessions` (scrubbed from backup snapshots), and neither the password nor session token is persisted in client JavaScript/`localStorage`. Terminals show a 15-minute expiry warning with in-place renewal, and `owner` can inspect/force-revoke active sessions (`sessions.list` / `session.revoke` / `sessions.revoke_all`) and trigger/download SQLite backups in `/settings`.

## SQLite migrations

`migrate()` in `db.ts` runs on every open. To change a table's shape, never `ALTER TABLE x RENAME` — SQLite rewrites other tables' foreign keys to follow the new name, so dropping the temp table leaves them dangling (this shipped a crash once). Instead: `PRAGMA foreign_keys = OFF`, create `x_new`, copy, `DROP TABLE x`, `ALTER TABLE x_new RENAME TO x`, then turn foreign keys back on. Cover the rebuild with a test that exercises a foreign key into the rebuilt table.

## Money

Integer satang everywhere, never floats. Prices are VAT-inclusive. Use `computeTotals()` / `roundDiv()` from `@pos/shared` — do not reimplement rounding. Rules are in spec §3.1.
