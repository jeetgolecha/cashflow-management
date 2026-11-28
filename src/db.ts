import { DatabaseSync } from "node:sqlite";

export const db = new DatabaseSync(process.env.DB_PATH ?? "data.db");
db.exec("PRAGMA foreign_keys = ON");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orgs (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT
);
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
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES orgs(id),
  brand TEXT NOT NULL, name TEXT NOT NULL, size TEXT NOT NULL, band TEXT NOT NULL,
  cost REAL NOT NULL, price REAL NOT NULL,
  pack_size INTEGER NOT NULL, lead_days INTEGER NOT NULL,
  on_hand INTEGER NOT NULL, last_received TEXT
);
CREATE TABLE IF NOT EXISTS sales (
  org_id INTEGER NOT NULL, item_id INTEGER NOT NULL REFERENCES items(id),
  day TEXT NOT NULL, qty INTEGER NOT NULL,
  PRIMARY KEY (item_id, day)
);
CREATE INDEX IF NOT EXISTS sales_org_day ON sales(org_id, day);
`;
db.exec(SCHEMA);

export function resetDb() {
  db.exec(
    "DROP TABLE IF EXISTS sales; DROP TABLE IF EXISTS items; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS orgs;",
  );
  db.exec(SCHEMA);
}

export function all<T>(sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function one<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: (string | number | null)[]) {
  return db.prepare(sql).run(...params);
}
