/**
 * Loads Quanto files into the database. Each file is read fully (asynchronously) and then written in ONE
 * synchronous transaction, so a bad file never leaves half its rows behind and requests can't interleave with it.
 *
 *  - Sales file : replaces whatever sales we already hold for the dates it covers (so re-uploading a month is safe).
 *  - Stock file : becomes the current stock if it is the newest snapshot; older ones only add a point to the trend.
 */
import fs from "node:fs";
import { all, db, one, run } from "./db.ts";
import { openQuanto, snapshotDateFromName, toSales, toStock } from "./quanto.ts";
import type { Reject, SalesRow, StockRow } from "./quanto.ts";

const REJECT_KEEP = 50;
const DAY = 864e5;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / DAY);

export interface ImportOpts {
  /** Web uploads: one calendar month per sales report, and a month already held needs `replace`. */
  strict?: boolean; replace?: boolean;
  /** YYYY-MM: the month the user chose to fill from the calendar; a file for any other month is refused. */
  expectMonth?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (m: string) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;

export interface Outcome { kind: "sales" | "stock"; read: number; loaded: number; rejected: number; from: string; to: string; message: string; rejects: Reject[] }

/** Last sale date per barcode on or before `day`, used to tell stuck stock from slow stock at a past snapshot. */
function lastSaleMap(orgId: number, day: string) {
  const m = new Map<string, string>();
  for (const r of all<{ barcode: string; d: string }>("SELECT barcode, MAX(day) d FROM sales_lines WHERE org_id=? AND day<=? AND qty>0 GROUP BY barcode", orgId, day)) m.set(r.barcode, r.d);
  return m;
}

export function saveSales(orgId: number, importId: number, rows: SalesRow[], range?: { from: string; to: string }) {
  const from = range?.from ?? rows.reduce((a, r) => (r.day < a ? r.day : a), rows[0].day);
  const to = range?.to ?? rows.reduce((a, r) => (r.day > a ? r.day : a), rows[0].day);
  db.exec("BEGIN");
  try {
    const replaced = run("DELETE FROM sales_lines WHERE org_id=? AND day>=? AND day<=?", orgId, from, to).changes;
    const ins = db.prepare("INSERT INTO sales_lines(org_id,import_id,barcode,day,bill,qty,value,taxable,mrp,cost,section,supplier,brand) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const lot = db.prepare(`INSERT INTO lots(org_id,barcode,section,product,brand,supplier,size,mrp,cost,qty,purchased)
      VALUES(?,?,?,?,?,?,?,?,?,0,?) ON CONFLICT(org_id,barcode) DO NOTHING`);
    for (const r of rows) {
      ins.run(orgId, importId, r.barcode, r.day, r.bill, r.qty, r.value, r.taxable, r.mrp, r.cost, r.section, r.supplier, r.brand);
      lot.run(orgId, r.barcode, r.section, r.product, r.brand, r.supplier, r.size, r.mrp, r.cost, r.purchased ?? r.day);
    }
    // Recompute from the lines we hold, so replacing a month can never leave a stale "last sale" behind.
    // One grouped pass (a per-lot subquery here scans the org's whole history for every lot and takes minutes).
    run("UPDATE lots SET last_sale=NULL WHERE org_id=?", orgId);
    run(`UPDATE lots SET last_sale = x.d FROM (SELECT barcode, MAX(day) d FROM sales_lines WHERE org_id=? AND qty>0 GROUP BY barcode) x
         WHERE lots.org_id=? AND lots.barcode=x.barcode`, orgId, orgId);
    db.exec("COMMIT");
    return { from, to, replaced };
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

export function saveStock(orgId: number, importId: number, snap: string, rows: StockRow[]) {
  // one row per barcode: sum duplicates
  const by = new Map<string, StockRow>();
  for (const r of rows) { const p = by.get(r.barcode); if (p) p.qty += r.qty; else by.set(r.barcode, { ...r }); }
  const lots = [...by.values()].filter((r) => r.qty > 0);
  const latest = one<{ s: string | null }>("SELECT MAX(snap) s FROM stock_snapshots WHERE org_id=?", orgId)?.s ?? null;
  const isNewest = !latest || snap >= latest;
  db.exec("BEGIN");
  try {
    const sales = lastSaleMap(orgId, snap);
    const prev = new Map(all<{ barcode: string; purchased: string }>("SELECT barcode, purchased FROM lots WHERE org_id=?", orgId).map((l) => [l.barcode, l.purchased]));
    let units = 0, cost = 0, aged = 0, stuck = 0;
    for (const r of lots) {
      const purchased = r.purchased ?? prev.get(r.barcode) ?? snap;
      const v = r.qty * r.cost; units += r.qty; cost += v;
      const age = daysBetween(purchased, snap);
      if (age > 180) { aged += v; const ls = sales.get(r.barcode); if (!ls || daysBetween(ls, snap) > 90) stuck += v; }
    }
    if (isNewest) {
      db.exec("CREATE TEMP TABLE IF NOT EXISTS tmp_stock(barcode TEXT PRIMARY KEY); DELETE FROM tmp_stock");
      const tmp = db.prepare("INSERT OR IGNORE INTO tmp_stock VALUES(?)");
      const up = db.prepare(`INSERT INTO lots(org_id,barcode,section,product,brand,supplier,size,mrp,cost,qty,purchased,last_sale)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(org_id,barcode) DO UPDATE SET
          qty=excluded.qty, section=excluded.section, product=excluded.product, brand=excluded.brand, supplier=excluded.supplier,
          size=COALESCE(excluded.size, lots.size), mrp=excluded.mrp, cost=excluded.cost,
          purchased=CASE WHEN ? THEN excluded.purchased ELSE lots.purchased END`);
      for (const r of lots) {
        tmp.run(r.barcode);
        up.run(orgId, r.barcode, r.section, r.product, r.brand, r.supplier, r.size, r.mrp, r.cost, r.qty, r.purchased ?? prev.get(r.barcode) ?? snap, sales.get(r.barcode) ?? null, r.purchased ? 1 : 0);
      }
      run("UPDATE lots SET qty=0 WHERE org_id=? AND qty>0 AND barcode NOT IN (SELECT barcode FROM tmp_stock)", orgId);
      db.exec("DROP TABLE IF EXISTS tmp_stock");
    }
    run("INSERT OR REPLACE INTO stock_snapshots(org_id,snap,lots,units,cost,aged_cost,stuck_cost,import_id) VALUES(?,?,?,?,?,?,?,?)", orgId, snap, lots.length, units, cost, aged, stuck, importId);
    db.exec("COMMIT");
    return { lots: lots.length, isNewest, cost };
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

/** Reads one file and loads it. Throws a plain-English Error on anything the user needs to fix. */
export async function loadFile(orgId: number, importId: number, path: string, originalName: string, snapDate?: string | null, opts: ImportOpts = {}): Promise<Outcome> {
  const sheet = await openQuanto(path);
  run("UPDATE imports SET kind=?, status='running' WHERE id=?", sheet.kind, importId);
  const rejects: Reject[] = []; let read = 0, bad = 0;
  const reject = (row: number, reason: string) => { bad++; if (rejects.length < REJECT_KEEP) rejects.push({ row, reason }); };
  const future = isoDay(Date.now() + 2 * DAY);

  if (sheet.kind === "sales") {
    const rows: SalesRow[] = [];
    for await (const r of sheet.rows) {
      read++; const x = toSales(r.get);
      if (typeof x === "string") reject(r.row, x);
      else if (x.day > future) reject(r.row, `bill date ${x.day} is in the future`);
      else rows.push(x);
    }
    if (!rows.length) throw new Error("No usable sales rows were found in this file.");
    await new Promise((r) => setImmediate(r));
    let range: { from: string; to: string } | undefined;
    if (opts.strict) {
      const months = [...new Set(rows.map((r) => r.day.slice(0, 7)))].sort();
      if (months.length > 1) throw new Error(`This file covers ${months.length} months (${months.map(monthName).join(", ")}). Upload one month at a time: one sales report per month.`);
      const m = months[0], last = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
      if (opts.expectMonth && m !== opts.expectMonth) throw new Error(`You chose ${monthName(opts.expectMonth)}, but this file is for ${monthName(m)}. Pick the report for ${monthName(opts.expectMonth)}, or clear the month choice to upload it as ${monthName(m)}.`);
      const held = one<{ n: number; d: number | null }>("SELECT COUNT(*) n, MAX(i.finished_at) d FROM sales_lines s LEFT JOIN imports i ON i.id=s.import_id WHERE s.org_id=? AND s.day>=? AND s.day<=?", orgId, m + "-01", last);
      if (held && held.n > 0 && !opts.replace) throw new Error(`Sales for ${monthName(m)} are already uploaded. Only one sales report per month is kept. If this is a corrected version, tick "Replace" and upload it again.`);
      range = { from: m + "-01", to: last };
    }
    const s = saveSales(orgId, importId, rows, range);
    return { kind: "sales", read, loaded: rows.length, rejected: bad, from: s.from, to: s.to, rejects,
      message: `${rows.length.toLocaleString("en-IN")} sales lines for ${s.from} to ${s.to}.${s.replaced ? ` Replaced ${s.replaced.toLocaleString("en-IN")} lines already held for those dates.` : ""}` };
  }

  const snap = snapDate || snapshotDateFromName(originalName);
  if (!snap) throw new Error("This is a stock report, but I can't tell which date it is for. Name the file like SHOP-23.11.2026.xlsx, or enter the stock date when uploading.");
  if (snap > future) throw new Error(`The stock date ${snap} is in the future.`);
  const rows: StockRow[] = [];
  for await (const r of sheet.rows) {
    read++; const x = toStock(r.get);
    if (typeof x === "string") reject(r.row, x);
    else if (x.qty < 0) reject(r.row, "negative stock quantity");
    else rows.push(x);
  }
  if (!rows.some((r) => r.qty > 0)) throw new Error("No stock with a positive quantity was found in this file.");
  await new Promise((r) => setImmediate(r));
  const s = saveStock(orgId, importId, snap, rows);
  return { kind: "stock", read, loaded: s.lots, rejected: bad, from: snap, to: snap, rejects,
    message: `${s.lots.toLocaleString("en-IN")} lots in stock on ${snap}.${s.isNewest ? " This is now your current stock." : " An older date than your current stock, so it only adds to the stock trend."}` };
}

export interface Upload { path: string; name: string }

let chain: Promise<void> = Promise.resolve();

/** Queues the files; returns import ids immediately. Files are processed one at a time, in the order given. */
export function startImport(orgId: number, by: string, files: Upload[], snapDate?: string | null, opts: ImportOpts = {}): number[] {
  const ids = files.map((f) => Number(run("INSERT INTO imports(org_id,filename,status,uploaded_by,created_at) VALUES(?,?,?,?,?)", orgId, f.name.slice(0, 200), "queued", by, Date.now()).lastInsertRowid));
  files.forEach((f, i) => {
    chain = chain.then(async () => {
      try {
        const o = await loadFile(orgId, ids[i], f.path, f.name, snapDate, opts);
        run("UPDATE imports SET status='done', rows_read=?, rows_loaded=?, rows_rejected=?, period_from=?, period_to=?, message=?, rejects=?, finished_at=? WHERE id=?",
          o.read, o.loaded, o.rejected, o.from, o.to, o.message, JSON.stringify(o.rejects), Date.now(), ids[i]);
      } catch (e) {
        run("UPDATE imports SET status='failed', message=?, finished_at=? WHERE id=?", e instanceof Error ? e.message.slice(0, 400) : "Import failed.", Date.now(), ids[i]);
      } finally { fs.rm(f.path, { force: true }, () => {}); }
    });
  });
  return ids;
}

/** Resolves once everything queued so far has finished (used by the CLI and tests). */
export const idle = () => chain;
