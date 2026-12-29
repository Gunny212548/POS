---
name: smoke-test
description: Start the hub and the Vite dev server, exercise the POS end-to-end in a real browser (HttpOnly cookie login, open a table, add an item, void it, confirm a second terminal receives the broadcast), then stop both servers. Use after changes to hub commands, the WebSocket protocol, or POS screens.
---

Run the full golden path against real servers. Report a pass/fail line per step; stop at the first failure and show the evidence.

## 1. Start servers (background)

- Optional printer check: `node packages/hub/tools/fake-printer.mjs` (fake ESC/POS printer on :9100) and insert `settings.printers` = `[{"station":"kitchen","host":"127.0.0.1"},{"station":"bar","host":"127.0.0.1"}]` into `packages/hub/data/hub.db` before starting the hub. Remove the setting again when done.
- `cd packages/hub && node src/index.ts` — wait for `hub listening on http://0.0.0.0:8080`
- `cd packages/pos && npx vite --port 5173 --strictPort` — wait for `Local: http://localhost:5173/`
- If a port is already in use, stop the process holding it first (`Get-NetTCPConnection -LocalPort <port>`), it is a leftover from a previous run.

## 2. Browser flow (claude-in-chrome tools, window 1280×800)

Tab A (owner):
1. Open `http://localhost:5173/` — expect the username + password form, enabled (a disabled submit button means the WebSocket is not connected).
2. Sign in as `owner` / `owner1234` — expect `POST /api/auth/login` to set the `HttpOnly; SameSite=Strict` `pos_session` cookie (default `Max-Age=28800`, 8h) and land on the floor plan. A fresh database has **no tables**, so expect the empty state plus the "+ ออเดอร์ใหม่" takeaway button; use แก้ผัง to add หมวด A tables 1 and 2 before continuing. Reloading the tab must land straight back on the floor plan via the `HttpOnly` cookie (with no token stored in `localStorage`), and ออก (`POST /api/auth/logout`) must clear the cookie and return to the login form.
   - In `/settings`, verify `owner` sees **รูปแบบใบเสร็จ**, **ความปลอดภัยและเซสชัน** (session TTL selector + active sessions list), and **สำรองข้อมูลฐานข้อมูล** (create & download backup via cookie).
3. Tap the free table A1 — expect a guest-count sheet, not an order. Set it to 4 and confirm; expect header `โต๊ะ A1 · 4 ท่าน #MMDD-NNN`, and A1 now **green** on the floor plan. Tapping the guest count reopens the stepper and changes it live.
4. Tap ต้มยำกุ้ง, set qty 2, type note `เผ็ดน้อย`, tap เพิ่ม — expect a draft line `2× ต้มยำกุ้ง` ฿240 under "ยังไม่ส่ง" with a ลบ button, and ยอดสุทธิ ฿240.
5. Tap ส่งครัว (1) — the line moves under "ส่งครัวแล้ว" with a รอครัว badge; the fake printer (if running) prints one ครัว ticket. Then tap ยกเลิก on that line, type a reason, confirm — expect the line struck through and ยอดสุทธิ ฿0.

Navigation between POS and KDS is the ☰ button in the top bar, which opens a left drawer holding ผังโต๊ะ / ครัว; the current screen is marked and the drawer closes on backdrop tap, Escape, or picking a destination.

Tab K (kitchen, separate browser context/incognito so it holds its own `pos_session` cookie): open `http://localhost:5173/kds`, sign in as `kitchen` / `kitchen1234` — expect ticket cards per station with elapsed timers and the "แตะเพื่อเปิดเสียงเตือน" button if audio is not yet unlocked; tapping an item cycles รอครัว → กำลังทำ → เสิร์ฟแล้ว and "เสร็จทั้งหมด" clears the card. The POS cart badges must update without a reload.

Also check the auth edges: a wrong password shows "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง", and five wrong attempts on one username lock it out for 30 seconds with a countdown message.

Table layout (owner or manager only): the แก้ผัง toggle reveals + เพิ่มโต๊ะ and per-table delete. Adding a table means picking a หมวด letter (A–J) and typing a number, so หมวด A + 7 becomes `A7`. Adding a duplicate label is refused with `มีโต๊ะชื่อ "..." อยู่แล้ว`; deleting a seated table is refused with `... ยังไม่ว่าง ลบไม่ได้`; a new table appears on every other logged-in terminal without a reload. An employee must not see the แก้ผัง button at all.

Tab B (employee, separate browser context/incognito so it holds its own `pos_session` cookie):
6. Open `http://localhost:5173/`, sign in as `employee` / `employee1234` — expect A1 shown seated with the same order number.
7. Open A1, add 1× ต้มยำกุ้ง — expect no ยกเลิก button on any line (employee has `take_payment` only, no `void` permission) and verify the ชำระเงิน button is visible.
8. Back in Tab A, confirm via `find` that the cart now shows the new line and ยอดสุทธิ ฿120 without a reload.

Screenshots of background tabs can time out; use `find`/`read_page` on the inactive tab instead.

## 3. Verify the hub recorded it

```
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('packages/hub/data/hub.db',{readOnly:true});console.log(JSON.stringify(db.prepare('SELECT type, terminal_id FROM events ORDER BY id').all()));console.log(JSON.stringify(db.prepare('SELECT order_no,total_satang,vat_satang FROM orders').all()))"
```

Expect events `order.opened`, `item.added`, `item.voided`, `item.added` with two distinct `terminal_id`s, and the order at `total_satang` 12000.

## 4. Clean up

Close the tabs you opened and stop both servers by port (8080, 5173). Leave `packages/hub/data/hub.db` in place unless the user asked for a reset (`/reset-db`).
