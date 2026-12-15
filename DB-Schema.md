# Database schema

The design of the SQLite database: every table, why it exists, how it is written and read, and the rules that keep it correct.
The authoritative definition is `SCHEMA` in [`src/db.ts`](src/db.ts); if the two ever disagree, the code wins, and this file
should be fixed. Read [Architecture.md](Architecture.md) for the wider picture and [Plan.md](Plan.md) before changing anything.

## 1. At a glance

- **Engine**: SQLite through Node's built-in `node:sqlite`, one file (`data.db`, or the path in `DB_PATH`).
- **Settings on open**: `foreign_keys = ON`, `journal_mode = WAL`, `synchronous = NORMAL`. One connection, synchronous, one process.
- **Multi-tenancy**: a shared schema; **every business table carries `org_id`** and **every query filters on it**.
- **Versioning**: `PRAGMA user_version` holds `SCHEMA_VERSION` (currently **5**). A mismatch drops every table and rebuilds
  (see section 8: acceptable only before real clients).
- **Scale reference** (one real retailer, 18 months): about 718,000 sales lines, 110,000 lots, 35 imports, 16 stock snapshots;
  database file about 120 MB. Importing it all takes about a minute; no query needs to leave SQLite.

## 2. Entity relationships

```
orgs (1) ───< users            admins have org_id = NULL
  │ (1)
  ├────< imports (one per uploaded file)
  │        ▲ import_id (no foreign key; see 6)
  ├────< sales_lines  (one per bill line)         barcode ─ ─ ─ ─ ┐  logical link, no FK
  ├────< lots         (one per purchase lot) ◀────────────────────┘
  │          │ action_id
  ├────< clearance_actions  (one per applied batch)  ◀─────────────┘
  ├────< stock_snapshots    (one summary per stock file)
  ├────< stock_lots         (lot-level stock on every stock date: the history for retag detection)
  ├────< org_settings       (one row per setting a company chose)
  └────< supplier_tags      (the owner's supplier groups, brand choices and new-supplier checks)
  └────< change_log         (append-only history of those choices and the retag rule: old, new, who, when)

users (1) ───< sessions        ON DELETE CASCADE
```

`sales_lines.barcode` and `lots.barcode` are the **same lot identifier**, linked by value, not by a foreign key. A lot may
appear in sales before any stock file has been seen.

## 3. Conventions

| Topic | Convention |
|---|---|
| Dates | Text `YYYY-MM-DD` (sorts and compares correctly as text; used with SQLite's `date()` and `julianday()`). Never store a time. |
| Timestamps | Integer **epoch milliseconds** (`created_at`, `finished_at`, `expires`). |
| Money | `REAL` rupees. Display only, never compounded, so floating point is acceptable; see section 8 if that changes. |
| Quantities | `REAL`, because fabric is sold in metres (`1.6`, `2.25`). Garments are whole numbers. |
| Tax | `value` includes tax; `taxable` excludes it. `mrp` and `cost` are per unit. `cost` is the **purchase rate before tax**. |
| Booleans | Not used. State is a small integer (`tier`) or a status string. |
| Enums | Text plus a comment (and a `CHECK` where cheap): `users.role`, `orgs.region`, `imports.status/kind`. |
| Names | `snake_case` columns. Foreign keys are `<thing>_id`. |
| Free-text | Section, product, brand and supplier names are stored **as the client spelled them** (trimmed, upper/lower case unchanged, max 120 characters). Grouping reports key on these strings, so a typo splits a group; there is no master list yet. |

## 4. Tables

### `orgs`: a client company
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | |
| `name` | TEXT NOT NULL | |
| `city` | TEXT | display only |
| `region` | TEXT NOT NULL DEFAULT `'TN'` | `TN` Tamil Nadu, `KL` Kerala, `KA` Karnataka, `AP_TS` Andhra/Telangana. **Selects the festival calendar** (`src/calendar.ts`). Set by an admin. Not yet enforced by a `CHECK`; the app validates with `isRegion`. |

### `users`: people who can sign in
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | |
| `org_id` | INTEGER → `orgs.id` | **NULL for platform admins**; set for customer users. A customer's company always comes from this column through the session, never from a URL. |
| `email` | TEXT NOT NULL **UNIQUE**, NOCASE | the login |
| `name` | TEXT NOT NULL | |
| `role` | TEXT NOT NULL `CHECK IN ('admin','user')` | |
| `pw_hash` | TEXT NOT NULL | bcrypt |
| `created_at` | INTEGER NOT NULL | epoch ms |

### `sessions`: signed-in browsers
| Column | Type | Notes |
|---|---|---|
| `token_hash` | TEXT PK | **SHA-256 of the cookie token**. The raw token is never stored, so a leaked database cannot be replayed as a login. |
| `user_id` | INTEGER NOT NULL → `users.id` **ON DELETE CASCADE** | removing a user signs them out everywhere |
| `csrf` | TEXT NOT NULL | per-session CSRF token checked on every authenticated POST |
| `expires` | INTEGER NOT NULL | epoch ms; sessions last 8 hours. Expired rows are ignored on read but **not yet deleted** (see 8). |

### `imports`: one row per uploaded file
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | also stamped on `sales_lines.import_id` |
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `filename` | TEXT NOT NULL | original name, truncated to 200 characters |
| `kind` | TEXT | `sales` or `stock`, set once the file's headers are read |
| `status` | TEXT NOT NULL DEFAULT `'queued'` | `queued → running → done` or `failed` |
| `rows_read`, `rows_loaded`, `rows_rejected` | INTEGER NOT NULL DEFAULT 0 | |
| `period_from`, `period_to` | TEXT | sales: first and last bill date in the file; stock: both are the snapshot date |
| `message` | TEXT | the plain-English result or error shown on the Imports page |
| `rejects` | TEXT | JSON array of `{row, reason}`, **capped at 50** |
| `warnings` | TEXT | JSON array of plain-English notes: the file loaded, but something makes the insights thinner (see Data-Contract.md, tolerance policy) |
| `uploaded_by` | TEXT NOT NULL | the uploader's email (`cli` for the command line) |
| `created_at`, `finished_at` | INTEGER | epoch ms |

This is the audit trail for data. A failed import leaves a `failed` row with the reason and **no** data rows.

### `sales_lines`: one row per bill line (the raw facts)
| Column | Type | Notes |
|---|---|---|
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `import_id` | INTEGER NOT NULL | the import that wrote it (`0` for generated sample data). No foreign key, so history survives if import rows are ever pruned. |
| `barcode` | TEXT NOT NULL | the lot sold |
| `day` | TEXT NOT NULL | bill date |
| `bill` | TEXT | bill number (kept for traceability, not used in reports) |
| `qty` | REAL NOT NULL | **negative for returns** |
| `value` | REAL NOT NULL | line value including tax, after discount |
| `taxable` | REAL NOT NULL | line value excluding tax: the **net sales** figure used everywhere |
| `mrp` | REAL NOT NULL | unit sale rate (list price) |
| `cost` | REAL NOT NULL | unit purchase rate before tax. **If the export has none, it is filled as 70% of `mrp`** (a documented assumption in `quanto.ts`); margins on those lines are estimates. |
| `section`, `supplier`, `brand` | TEXT | copied from the sales row, so reports by brand or section need no join |

No primary key: a bill can legitimately repeat a barcode, and the table is only ever **replaced by date range**, never updated.
Derived measures: cost of sales = `qty × cost`; discount = `1 − value ÷ (qty × mrp)`; margin = `taxable − qty × cost`.
Returns (negative `qty`) are kept so net sales are right; "last sale" and the age-at-sale analyses use `qty > 0` only.

Indexes: `sales_org_day (org_id, day)` for date-range reads and replacement; `sales_org_barcode (org_id, barcode)` for grouping by lot.

### `lots`: one row per purchase lot (the central table)
A **barcode is a purchase lot**: bought on one date at one rate (median about 3 pieces on the first client). It is the unit the
whole product measures: age, sell-through, idle time, clearance.

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | |
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `barcode` | TEXT NOT NULL | **UNIQUE with `org_id`** |
| `section`, `product`, `brand`, `supplier` | TEXT NOT NULL | descriptive attributes; the newest stock file overwrites them |
| `size` | TEXT | readymade sizes; fabric has none |
| `mrp`, `cost` | REAL NOT NULL | unit sale rate and unit purchase rate (before tax) |
| `qty` | REAL NOT NULL DEFAULT 0 | **latest known stock**. 0 when sold out, or when no stock file has been imported (sales-only clients). |
| `purchased` | TEXT NOT NULL | purchase date. Falls back to the first bill date (sales import) or the snapshot date (stock import) when the export has none, so those lots' ages are approximate. |
| `last_sale` | TEXT | latest bill date with `qty > 0`, **recomputed from `sales_lines`** after every sales import |
| `tier` | INTEGER NOT NULL DEFAULT 0 | clearance state: 0 none, 1, 2, 3 = markdown tier applied |
| `tier_since` | TEXT | date the current tier was applied; the clock for escalating to the next tier |
| `action_id` | INTEGER → `clearance_actions.id` | the batch that moved it up the ladder |

Index: `lots_org (org_id, qty)` (finding what is in stock); the unique constraint `(org_id, barcode)` also serves lookups.

**How a lot gets here:** a sales import creates it (with `qty = 0`) if the barcode is new; a stock import creates or updates it
and sets `qty`. A newer stock file sets `qty` for every lot it lists and sets **0 for lots it doesn't list**. Older stock files
never change `lots`.

### `stock_snapshots`: one summary row per stock file
| Column | Type | Notes |
|---|---|---|
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `snap` | TEXT NOT NULL | the stock date (from the file name or entered at upload) |
| `lots`, `units` | INTEGER, REAL | lots and pieces in stock that day |
| `cost` | REAL | stock at cost (`qty × cost`, before tax) |
| `aged_cost` | REAL | cost of lots older than 180 days at that date |
| `stuck_cost` | REAL | of those, lots with no sale in the 90 days before that date (needs sales history; understated for the earliest snapshots) |
| `import_id` | INTEGER | the import that wrote it |

Primary key `(org_id, snap)`; loading the same date again **replaces** the row (`INSERT OR REPLACE`). **Only the newest lot-level
stock is kept** (in `lots.qty`); these summaries are what remains of history, and drive the stock trend and the "has stock" mode switch.

### `stock_lots`: lot-level stock on every stock date
| Column | Type | Notes |
|---|---|---|
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `snap` | TEXT NOT NULL | the stock date |
| `barcode` | TEXT NOT NULL | the lot |
| `qty`, `mrp`, `cost` | REAL NOT NULL | pieces in stock, sale rate and purchase rate **on that date** |

Primary key `(org_id, snap, barcode)`, `WITHOUT ROWID`. Written by `saveStock` for **every** stock file (newest or older); loading the
same date again replaces that date's rows. This is what lets the Retagging page see a lot whose sale rate dropped between two month-ends,
and a lot that left stock unsold while a cheaper new barcode for the same item appeared (`src/retag.ts`). About 30,000 to 70,000 rows per
stock file at full scale (827,000 rows for 12 stock files in the scale test). Added **without** a `SCHEMA_VERSION` bump: `CREATE TABLE IF NOT
EXISTS` adds it to an existing database and keeps the data already held; history fills from the next stock file loaded (reload older stock
files with the command-line importer to fill it backwards).

### `supplier_tags`: the owner's confirmations for the supplier review
| Column | Type | Notes |
|---|---|---|
| `org_id` | INTEGER NOT NULL → `orgs.id` | part of the key |
| `kind` | TEXT NOT NULL | `group` (a supplier name belongs to a business group), `brand` (national brand or own label), `checked` (a new supplier's validation form was checked) |
| `name` | TEXT NOT NULL | the supplier name as billed (`group`, `checked`) or the brand (`brand`) |
| `value` | TEXT NOT NULL | the group name; `branded` or `own`; the check note with its date |
| `by`, `at` | TEXT NOT NULL | who saved it and when (also written to the audit log) |

Added without a `SCHEMA_VERSION` bump (`CREATE TABLE IF NOT EXISTS`). Only names present in the company's own `lots` are accepted. Removing a
row returns the item to the automatic choice. A validation check needs a form number or reference; a blank note is refused.

### `change_log`: change history of the owner's decisions
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PRIMARY KEY | order of changes |
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `object` | TEXT NOT NULL | `group`, `brand`, `checked` (a `supplier_tags` kind) or `retag_after` (the retag rule) |
| `key` | TEXT NOT NULL | the supplier or brand name; `days` for the retag rule |
| `old`, `new` | TEXT | the value before and after; NULL = not set / removed |
| `by`, `at` | TEXT NOT NULL | who and when (UTC) |

**Append-only**: written by `logChange` (`db.ts`) from `setTag` and `setRetagAfter`, never updated or deleted, like an ERP change
document. A save that changes nothing writes no row. Shown on the Supplier review page (latest 50) and in full in its Excel download.
Added without a `SCHEMA_VERSION` bump.

### `org_settings`: choices a company made
| Column | Type | Notes |
|---|---|---|
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `key` | TEXT NOT NULL | for now only `retag_after` |
| `value` | TEXT NOT NULL | `retag_after`: the agreed days in stock with no sale before a retag is due (60, 90, 120, 150 or 180; default 90) |

Primary key `(org_id, key)`. Written only by `setRetagAfter` (`POST /retag/settings`); an unknown value is refused there and ignored on read.
Also added without a version bump.

### `clearance_actions`: batches a user applied
| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | |
| `org_id` | INTEGER NOT NULL → `orgs.id` | |
| `stage` | INTEGER NOT NULL | 1, 2 or 3 |
| `section`, `supplier` | TEXT NOT NULL | the batch is one section × supplier × stage |
| `discount` | REAL | markdown off MRP applied (NULL for stage 3) |
| `units`, `cost` | REAL NOT NULL | pieces and cost of the lots at the time of the action (the baseline for tracking) |
| `target_cash` | REAL NOT NULL | expected proceeds ex tax at the suggested prices (0 for stage 3) |
| `applied_on` | TEXT NOT NULL | date |
| `applied_by` | TEXT NOT NULL | email |

Tracking compares `units` and `cost` here with the **current** `qty` of the lots that point at this action (`lots.action_id`).

## 5. Write paths: who may change what

| Table | Written by | How |
|---|---|---|
| `orgs` | `server.ts` (admin) | insert, update `region` |
| `users` | `server.ts` (admin) | insert, delete; passwords bcrypt-hashed |
| `sessions` | `server.ts` | insert at login; delete at logout; removed with the user |
| `imports` | `importer.ts` | insert when files are queued; updated as each file runs |
| `sales_lines` | `importer.ts` (`saveSales`) | **delete a date range, then insert**, in one transaction |
| `lots` | `importer.ts` (`saveSales`, `saveStock`), `clearance.ts` (`applyBatch`) | upsert from imports; clearance sets `tier`, `tier_since`, `action_id` |
| `stock_snapshots` | `importer.ts` (`saveStock`) | insert or replace |
| `stock_lots` | `importer.ts` (`saveStock`) | delete that date's rows, then insert, in the stock file's transaction |
| `org_settings` | `retag.ts` (`setRetagAfter`) | upsert one key |
| `supplier_tags` | `supplierreview.ts` (`setTag`), from the Supplier review page | upsert or delete one row |
| `change_log` | `db.ts` (`logChange`), called by `setTag` and `setRetagAfter` | insert only |
| `clearance_actions` | `clearance.ts` (`applyBatch`) | insert, in a transaction with the lot updates |
| sample data | `seed.ts` | companies and users directly; **sales and stock only through the importer functions (`saveSales`, `saveStock`)**; sample clearance actions with SQL that mirrors `applyBatch` |

Reports (`reports.ts`, `tips.ts`, `seasonality.ts`, `retag.ts`, `bundles.ts`, `supplierreview.ts`) **only read**, apart from `retag.ts` writing the one setting above and `supplierreview.ts` writing the owner's supplier tags.

## 6. Rules the data must obey (invariants)

1. **Tenant scoping**: no query reads or writes a business table without an `org_id` condition. A customer's `org_id` comes from their session.
2. **One file, one transaction**: a file is read fully first, then written in a single synchronous transaction. A failed file leaves no rows (only its `imports` row, marked failed). Never `await` inside a write transaction (one shared connection).
3. **Sales are replaced by range, never edited**: a sales file deletes `sales_lines` for its date range (the whole calendar month for web uploads, which are strict: one month per file) and inserts its rows. Re-uploading a month cannot double-count.
4. **`lots.last_sale` is derived**: it is recomputed from `sales_lines` (`qty > 0`) after every sales import in one grouped query (a stock import only sets it for lots it newly creates, from the sales already held). Do not set it by hand, and never recompute it with a per-lot subquery (that scanned the whole history for every lot and took minutes).
5. **Newest stock wins**: only the newest stock file's lot-level quantities live in `lots.qty`; lots missing from it are zeroed.
6. **Imports are traceable**: every `sales_lines` and `stock_snapshots` row points at the import that produced it (`0` = sample data).
7. **Clearance never sells below cost**: suggested prices are computed from `lots.cost` and tax at read time, not stored; `clearance_actions` stores only what was applied and the baseline for tracking.
8. **No client data in git**: the database file is ignored (`.gitignore`); real exports and databases live outside the repository.

## 7. Query patterns and the indexes behind them

| Need | Query shape | Served by |
|---|---|---|
| Sales for a period (overview, tips, season) | `WHERE org_id=? AND day>? AND day<=?` | `sales_org_day` |
| Replace a month | `DELETE … WHERE org_id=? AND day BETWEEN …` | `sales_org_day` |
| Last sale per lot | `GROUP BY barcode` over the org's `qty>0` lines | `sales_org_barcode` |
| Sales joined to a lot's purchase date | `JOIN lots ON org_id AND barcode` | unique `(org_id, barcode)` |
| Stock in hand | `lots WHERE org_id=? AND qty>0` | `lots_org` |
| Sell-through of a lot | per-lot `SUM(qty)` and `SUM(qty WHERE day − purchased ≤ 30/60)` in one `GROUP BY barcode`, then joined to `lots` | `sales_org_barcode` |
| Stock trend | `stock_snapshots WHERE org_id=? ORDER BY snap` | primary key |
| One stock date, lot by lot (retags) | `stock_lots WHERE org_id=? AND snap=?` | primary key |
| History of a set of barcodes (retags) | `WHERE org_id=? AND barcode IN (SELECT value FROM json_each(?))` | `sales_org_barcode`; `stock_lots` is scanned once per org |
| "Sold before this date?" for many barcodes | `EXISTS (… sales_lines INDEXED BY sales_org_barcode …)` | `sales_org_barcode`, **forced**: without `INDEXED BY` SQLite chose `sales_org_day` and the page took minutes |
| Bills in day order (bundles) | `WHERE org_id=? AND day>? ORDER BY day, bill`, **streamed** with `.iterate()` | `sales_org_day` |
| Import history | `imports WHERE org_id=? ORDER BY id DESC LIMIT 60` | table is small |

Rule of thumb that has held: **aggregate once with `GROUP BY`, then join in JavaScript**. Do not write a correlated subquery over
`sales_lines`.

## 8. Known weaknesses and planned changes

These are deliberate shortcuts for the pre-launch phase. Items 1 to 3 should happen **before a paying client's data is stored**
(they are also in [Plan.md](Plan.md), P0).

1. **Migrations drop everything.** A `SCHEMA_VERSION` change drops and rebuilds all tables. Replace with ordered, forward-only
   migrations keyed on `user_version`, with an automatic backup copy first.
2. **No automated schema tests.** Add tests for the import rules (range replace, newest-stock-wins, one report per month) and tenant scoping.
3. **Sessions are never purged.** Add a cleanup of rows past `expires` (on login or on a timer) and an index on `expires`.
4. **Integrity gaps**: `sales_lines.import_id` has no foreign key; `orgs.region` has no `CHECK`; `clearance_actions` has no index on `org_id`;
   `imports` has no index on `(org_id, id)`. Fine at this size; add as data grows.
5. **Free-text dimensions.** Brand, supplier, section and product are the client's own spellings. A per-company alias table
   (a `names` map to a canonical form) would stop typos splitting a group.
6. **Money as REAL.** Acceptable for display and averages. If amounts are ever summed to reconcile with the client's books, move to integer paise.
7. **Lot-level stock history now exists** (`stock_lots`, December 2026, for retag detection). `lots.qty` is still the current stock that
   every other report reads; `stock_lots` could later drive sell-through by lot age at past dates and an in-product backtest of the buy plan.
8. **Planned settings and tables**: more `org_settings` keys (target cover, markdown ladder, tax by product, verdict thresholds per client);
   `report_cache` (pre-computed overview and tips per company, invalidated on import; pages currently compute in 2 to 7 seconds at full scale),
   `audit_log` (imports, replaces, applied actions, admin changes), `supplier_terms` (lead time, minimum order, credit days).
9. **Legacy names in `TABLES`**: `items` and `sales` belong to the first demo version and are no longer created; they stay in the
   drop list only so an old database file is cleaned up.

## 9. Changing the schema safely

1. Edit `SCHEMA` and bump `SCHEMA_VERSION` in `src/db.ts`. (Until migrations exist, this wipes local databases: restart the dev
   server on a fresh `data.db` and expect sample data to be regenerated.)
2. Keep `TABLES` in dependency order (children first) so the drop works with foreign keys on.
3. Update the importer's inserts and any `SELECT *` consumers, then this file and `Architecture.md` §5.
4. Check every new query filters on `org_id`, and add an index only when a real query needs one.
5. Test on real-scale data (hundreds of thousands of lines): both the result and the time.

## 10. Generated column reference

Read from the live schema on every commit by `scripts/docs.ts`; it must agree with the hand-written sections above. If it does not, the prose is out of date. Never edit this block by hand.

<!-- BEGIN GENERATED:schema (do not edit; run `npm run docs:gen`) -->
Schema version **5**. 12 tables: `change_log`, `clearance_actions`, `imports`, `lots`, `org_settings`, `orgs`, `sales_lines`, `sessions`, `stock_lots`, `stock_snapshots`, `supplier_tags`, `users`.

#### `change_log`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `id` | INTEGER | yes |  | primary key |
| `org_id` | INTEGER | no |  | → orgs.id |
| `object` | TEXT | no |  |  |
| `key` | TEXT | no |  |  |
| `old` | TEXT | yes |  |  |
| `new` | TEXT | yes |  |  |
| `by` | TEXT | no |  |  |
| `at` | TEXT | no |  |  |

Indexes: `change_log_org` (org_id, id)

#### `clearance_actions`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `id` | INTEGER | yes |  | primary key |
| `org_id` | INTEGER | no |  | → orgs.id |
| `stage` | INTEGER | no |  |  |
| `section` | TEXT | no |  |  |
| `supplier` | TEXT | no |  |  |
| `discount` | REAL | yes |  |  |
| `units` | REAL | no |  |  |
| `cost` | REAL | no |  |  |
| `target_cash` | REAL | no |  |  |
| `applied_on` | TEXT | no |  |  |
| `applied_by` | TEXT | no |  |  |

#### `imports`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `id` | INTEGER | yes |  | primary key |
| `org_id` | INTEGER | no |  | → orgs.id |
| `filename` | TEXT | no |  |  |
| `kind` | TEXT | yes |  |  |
| `status` | TEXT | no | 'queued' |  |
| `rows_read` | INTEGER | no | 0 |  |
| `rows_loaded` | INTEGER | no | 0 |  |
| `rows_rejected` | INTEGER | no | 0 |  |
| `period_from` | TEXT | yes |  |  |
| `period_to` | TEXT | yes |  |  |
| `message` | TEXT | yes |  |  |
| `rejects` | TEXT | yes |  |  |
| `warnings` | TEXT | yes |  |  |
| `uploaded_by` | TEXT | no |  |  |
| `created_at` | INTEGER | no |  |  |
| `finished_at` | INTEGER | yes |  |  |

#### `lots`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `id` | INTEGER | yes |  | primary key |
| `org_id` | INTEGER | no |  | → orgs.id |
| `barcode` | TEXT | no |  |  |
| `section` | TEXT | no |  |  |
| `product` | TEXT | no |  |  |
| `brand` | TEXT | no |  |  |
| `supplier` | TEXT | no |  |  |
| `size` | TEXT | yes |  |  |
| `mrp` | REAL | no |  |  |
| `cost` | REAL | no |  |  |
| `qty` | REAL | no | 0 |  |
| `purchased` | TEXT | no |  |  |
| `last_sale` | TEXT | yes |  |  |
| `tier` | INTEGER | no | 0 |  |
| `tier_since` | TEXT | yes |  |  |
| `action_id` | INTEGER | yes |  | → clearance_actions.id |

Indexes: `lots_org` (org_id, qty); unique `sqlite_autoindex_lots_1` (org_id, barcode)

#### `org_settings`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `org_id` | INTEGER | no |  | primary key, → orgs.id |
| `key` | TEXT | no |  | primary key |
| `value` | TEXT | no |  |  |

Indexes: unique `sqlite_autoindex_org_settings_1` (org_id, key)

#### `orgs`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `id` | INTEGER | yes |  | primary key |
| `name` | TEXT | no |  |  |
| `city` | TEXT | yes |  |  |
| `region` | TEXT | no | 'TN' |  |

#### `sales_lines`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `org_id` | INTEGER | no |  | → orgs.id |
| `import_id` | INTEGER | no |  |  |
| `barcode` | TEXT | no |  |  |
| `day` | TEXT | no |  |  |
| `bill` | TEXT | yes |  |  |
| `qty` | REAL | no |  |  |
| `value` | REAL | no |  |  |
| `taxable` | REAL | no |  |  |
| `mrp` | REAL | no |  |  |
| `cost` | REAL | no |  |  |
| `section` | TEXT | yes |  |  |
| `supplier` | TEXT | yes |  |  |
| `brand` | TEXT | yes |  |  |

Indexes: `sales_org_barcode` (org_id, barcode); `sales_org_day` (org_id, day)

#### `sessions`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `token_hash` | TEXT | yes |  | primary key |
| `user_id` | INTEGER | no |  | → users.id (on delete cascade) |
| `csrf` | TEXT | no |  |  |
| `expires` | INTEGER | no |  |  |

Indexes: unique `sqlite_autoindex_sessions_1` (token_hash)

#### `stock_lots`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `org_id` | INTEGER | no |  | primary key, → orgs.id |
| `snap` | TEXT | no |  | primary key |
| `barcode` | TEXT | no |  | primary key |
| `qty` | REAL | no |  |  |
| `mrp` | REAL | no |  |  |
| `cost` | REAL | no |  |  |

Indexes: unique `sqlite_autoindex_stock_lots_1` (org_id, snap, barcode)

#### `stock_snapshots`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `org_id` | INTEGER | no |  | primary key, → orgs.id |
| `snap` | TEXT | no |  | primary key |
| `lots` | INTEGER | no |  |  |
| `units` | REAL | no |  |  |
| `cost` | REAL | no |  |  |
| `aged_cost` | REAL | no |  |  |
| `stuck_cost` | REAL | no |  |  |
| `import_id` | INTEGER | yes |  |  |

Indexes: unique `sqlite_autoindex_stock_snapshots_1` (org_id, snap)

#### `supplier_tags`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `org_id` | INTEGER | no |  | primary key, → orgs.id |
| `kind` | TEXT | no |  | primary key |
| `name` | TEXT | no |  | primary key |
| `value` | TEXT | no |  |  |
| `by` | TEXT | no |  |  |
| `at` | TEXT | no |  |  |

Indexes: unique `sqlite_autoindex_supplier_tags_1` (org_id, kind, name)

#### `users`

| Column | Type | Null | Default | Key |
|---|---|---|---|---|
| `id` | INTEGER | yes |  | primary key |
| `org_id` | INTEGER | yes |  | → orgs.id |
| `email` | TEXT | no |  |  |
| `name` | TEXT | no |  |  |
| `role` | TEXT | no |  |  |
| `pw_hash` | TEXT | no |  |  |
| `created_at` | INTEGER | no |  |  |

Indexes: unique `sqlite_autoindex_users_1` (email)
<!-- END GENERATED:schema -->
