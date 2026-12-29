---
name: reset-db
description: Delete the local hub SQLite database so the next hub start re-seeds the demo config (menu, categories, staff accounts). Use when test orders have left tables stuck as seated or the schema changed.
disable-model-invocation: true
---

1. If something is listening on port 8080 or 24443, stop it first — SQLite in WAL mode keeps `-wal`/`-shm` sidecars open and the delete would leave the DB half-removed.
2. Delete `packages/hub/data/hub.db`, `hub.db-wal`, and `hub.db-shm` if present.
3. Tell the user the DB is gone and that `npm run hub` will re-seed on next start (demo logins: `owner`/`owner1234`, `manager`/`manager1234`, `cashier`/`cashier1234`, `employee`/`employee1234`, `kitchen`/`kitchen1234`).

Do not touch anything else under `packages/hub/data/`.
