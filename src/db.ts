import { DatabaseSync } from "node:sqlite";

export const db = new DatabaseSync(process.env.DB_PATH ?? "data.db");
db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");

/** Bump when the schema changes shape. Before launch an old file is simply rebuilt from sample data. */
export const SCHEMA_VERSION = 5;

const TABLES = [
  "change_log", "supplier_tags", "stock_lots", "org_settings", "lots", "clearance_actions", "sales_lines", "stock_snapshots", "imports",
  "items", "sales", "sessions", "users", "orgs",
];

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS orgs (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT, region TEXT NOT NULL DEFAULT 'TN');   -- region: TN | KL | KA | AP_TS (selects the festival calendar)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  org_id INTEGER REFERENCES orgs(id),          -- NULL for platform admins
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','user')),
  pw_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  expires INTEGER NOT NULL
);

-- One row per file uploaded. Sales files replace the date range they cover; stock files set the current stock.
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id),
  filename TEXT NOT NULL, kind TEXT,                       -- 'sales' | 'stock' once detected
  status TEXT NOT NULL DEFAULT 'queued',                   -- queued | running | done | failed
  rows_read INTEGER NOT NULL DEFAULT 0, rows_loaded INTEGER NOT NULL DEFAULT 0, rows_rejected INTEGER NOT NULL DEFAULT 0,
  period_from TEXT, period_to TEXT,                        -- sales: first/last bill date; stock: both = snapshot date
  message TEXT, rejects TEXT,                              -- rejects: JSON list of {row, reason}, capped
  warnings TEXT,                                           -- JSON list of plain-English notes: the file loaded, but something makes insights thinner
  uploaded_by TEXT NOT NULL, created_at INTEGER NOT NULL, finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS sales_lines (
  org_id INTEGER NOT NULL REFERENCES orgs(id), import_id INTEGER NOT NULL,
  barcode TEXT NOT NULL, day TEXT NOT NULL, bill TEXT,
  qty REAL NOT NULL, value REAL NOT NULL, taxable REAL NOT NULL,       -- value incl. tax, taxable excl. tax
  mrp REAL NOT NULL, cost REAL NOT NULL,                               -- unit sale rate and unit purchase rate
  section TEXT, supplier TEXT, brand TEXT
);
CREATE INDEX IF NOT EXISTS sales_org_day ON sales_lines(org_id, day);
CREATE INDEX IF NOT EXISTS sales_org_barcode ON sales_lines(org_id, barcode);

-- Clearance state lives on the lot. qty is the latest known stock (0 once sold out).
CREATE TABLE IF NOT EXISTS clearance_actions (
  id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id),
  stage INTEGER NOT NULL, section TEXT NOT NULL, supplier TEXT NOT NULL,
  discount REAL, units REAL NOT NULL, cost REAL NOT NULL, target_cash REAL NOT NULL,
  applied_on TEXT NOT NULL, applied_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lots (
  id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id),
  barcode TEXT NOT NULL, section TEXT NOT NULL, product TEXT NOT NULL, brand TEXT NOT NULL,
  supplier TEXT NOT NULL, size TEXT, mrp REAL NOT NULL, cost REAL NOT NULL, qty REAL NOT NULL DEFAULT 0,
  purchased TEXT NOT NULL, last_sale TEXT,
  tier INTEGER NOT NULL DEFAULT 0, tier_since TEXT, action_id INTEGER REFERENCES clearance_actions(id),
  UNIQUE (org_id, barcode)
);
CREATE INDEX IF NOT EXISTS lots_org ON lots(org_id, qty);

-- One summary row per stock file, so the stock trend survives even though only the latest lot-level stock is kept.
CREATE TABLE IF NOT EXISTS stock_snapshots (
  org_id INTEGER NOT NULL REFERENCES orgs(id), snap TEXT NOT NULL,
  lots INTEGER NOT NULL, units REAL NOT NULL, cost REAL NOT NULL, aged_cost REAL NOT NULL, stuck_cost REAL NOT NULL,
  import_id INTEGER, PRIMARY KEY (org_id, snap)
);

-- Lot-level stock on every stock report date (not only the latest), so a price cut or a lot swapped for a cheaper new tag
-- between two month-ends can be seen. Added without a SCHEMA_VERSION bump: CREATE IF NOT EXISTS keeps data already held,
-- and the history fills from the next stock report loaded.
CREATE TABLE IF NOT EXISTS stock_lots (
  org_id INTEGER NOT NULL REFERENCES orgs(id), snap TEXT NOT NULL, barcode TEXT NOT NULL,
  qty REAL NOT NULL, mrp REAL NOT NULL, cost REAL NOT NULL,
  PRIMARY KEY (org_id, snap, barcode)
) WITHOUT ROWID;

-- Per-company settings a shop owner chooses (for example the agreed number of days without a sale before a retag is due).
CREATE TABLE IF NOT EXISTS org_settings (
  org_id INTEGER NOT NULL REFERENCES orgs(id), key TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (org_id, key)
);
-- The owner's few confirmations for the supplier review: which supplier names are one business group (kind 'group', value = group
-- name), whether a brand is a national brand (kind 'brand', value 'branded' or 'own'), and that a new supplier's validation form was
-- checked (kind 'checked', value = note). Who and when, for the audit trail.
CREATE TABLE IF NOT EXISTS supplier_tags (
  org_id INTEGER NOT NULL REFERENCES orgs(id), kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
  by TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (org_id, kind, name)
) WITHOUT ROWID;
-- Change history of the owner's decisions (supplier groups, brand class, validation checks, the retag rule), with the old and the
-- new value, who and when: never updated or deleted, so a decision can always be traced (as ERP change documents are). Added
-- without a SCHEMA_VERSION bump: CREATE IF NOT EXISTS keeps data already held.
CREATE TABLE IF NOT EXISTS change_log (
  id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id),
  object TEXT NOT NULL, key TEXT NOT NULL, old TEXT, new TEXT,
  by TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS change_log_org ON change_log(org_id, id);
`;

function migrate() {
  const v = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (v !== SCHEMA_VERSION) {
    db.exec("PRAGMA foreign_keys = OFF");
    for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  } else db.exec(SCHEMA);
}
migrate();

export function resetDb() {
  db.exec("PRAGMA foreign_keys = OFF");
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
}

type Param = string | number | null;
export function all<T>(sql: string, ...params: Param[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function one<T>(sql: string, ...params: Param[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: Param[]) {
  return db.prepare(sql).run(...params);
}

/** Records one change to an owner decision, old and new value (null = not set). Append-only. */
export function logChange(orgId: number, object: string, key: string, old: string | null, now: string | null, by: string) {
  if (old === now) return;
  run("INSERT INTO change_log(org_id,object,key,old,new,by,at) VALUES(?,?,?,?,?,?,datetime('now'))", orgId, object, key, old, now, by);
}
export function changes(orgId: number, objects: string[], limit = 50) {
  return all<{ object: string; key: string; old: string | null; new: string | null; by: string; at: string }>(
    "SELECT object, key, old, new, by, at FROM change_log WHERE org_id=? AND object IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT ?", orgId, JSON.stringify(objects), limit);
}
