/**
 * Reads the two Quanto exports a client sends us each month:
 *   - a SALES report (one row per bill line)  - a STOCK report (one row per lot in stock on a date)
 * and turns each row into a clean, typed record. Nothing here touches the database.
 *
 * Quanto's layout drifts between exports (extra duplicate columns, dates as text or real dates, column
 * order), so columns are matched by header NAME, case-insensitively, with aliases.
 */
import fs from "node:fs";
import ExcelJS from "exceljs";

export type Kind = "sales" | "stock";
export interface Reject { row: number; reason: string }

export interface SalesRow {
  barcode: string; day: string; bill: string | null; qty: number; value: number; taxable: number;
  mrp: number; cost: number; section: string; product: string; brand: string; supplier: string; size: string | null; purchased: string | null;
}
export interface StockRow {
  barcode: string; qty: number; mrp: number; cost: number; section: string; product: string; brand: string;
  supplier: string; size: string | null; purchased: string | null;
}

export const MAX_ROWS = 600_000;

/** header name (lower case, trimmed) -> field. First non-empty column wins when a header appears twice. */
const COLS: Record<string, string> = {
  "barcode": "barcode", "bill date": "day", "bill no": "bill", "product": "product", "product group": "group",
  "purchase date": "purchased", "purchase rate": "cost", "sale rate": "mrp", "size": "size", "section": "section",
  "supplier": "supplier", "brand": "brand", "qty": "qty", "value": "value", "taxable": "taxable",
  "cost price": "costprice", "stock location": "location", "sale location": "location",
};

/** Unwrap ExcelJS cell values (rich text, formulas, hyperlinks) to a plain scalar. */
function plain(v: unknown): unknown {
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if ("result" in o) return plain(o.result);
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join("");
    if ("text" in o) return plain(o.text);
    return null;
  }
  return v;
}
const text = (v: unknown) => { const x = plain(v); return x == null ? "" : String(x).trim(); };

export function num(v: unknown): number | null {
  const x = plain(v);
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x === "string") {
    const s = x.replace(/[,₹\s]/g, "").replace(/%$/, "");
    if (s === "" || s === "-") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Accepts dd-mm-yyyy / dd/mm/yyyy text, real dates, yyyy-mm-dd text, and Excel serial numbers. Returns yyyy-mm-dd. */
export function dateOf(v: unknown): string | null {
  const x = plain(v);
  if (x instanceof Date) return Number.isNaN(x.getTime()) ? null : x.toISOString().slice(0, 10);
  if (typeof x === "number") {
    if (x < 20000 || x > 80000) return null;                       // not plausible as a serial date (1954-2119)
    return new Date(Math.round((x - 25569) * 864e5)).toISOString().slice(0, 10);
  }
  if (typeof x !== "string") return null;
  const s = x.trim();
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);
  if (m) return valid(+m[3], +m[2], +m[1]);
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? valid(+m[1], +m[2], +m[3]) : null;
}
function valid(y: number, mo: number, d: number): string | null {
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 ? dt.toISOString().slice(0, 10) : null;
}

/** Stock reports carry no date inside; Quanto names them like SHOP-23.11.2026.xlsx. */
export function snapshotDateFromName(name: string): string | null {
  const m = /(\d{1,2})[.\-_](\d{1,2})[.\-_](\d{4})/.exec(name);
  return m ? valid(+m[3], +m[2], +m[1]) : null;
}

export interface Sheet { kind: Kind; rows: AsyncGenerator<{ row: number; get: (f: string) => unknown }> }

interface RawRow { number: number; values: unknown[] }

async function* streamRows(path: string): AsyncGenerator<RawRow> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(path, { sharedStrings: "cache", styles: "cache", worksheets: "emit", hyperlinks: "ignore", entries: "ignore" });
  for await (const ws of reader) {
    for await (const row of ws as AsyncIterable<ExcelJS.Row>) yield { number: row.number, values: row.values as unknown[] };
    return;                                              // first worksheet only
  }
}
/** Some tools write the zip in an order the streaming reader can't follow; those files are loaded whole (size-limited). */
async function* wholeRows(path: string): AsyncGenerator<RawRow> {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(path);
  const ws = wb.worksheets[0]; if (!ws) return;
  for (let i = 1; i <= ws.rowCount; i++) yield { number: i, values: ws.getRow(i).values as unknown[] };
}
const WHOLE_LIMIT = 25 * 1024 * 1024;
async function* rowsOf(path: string): AsyncGenerator<RawRow> {
  let got = false;
  try { for await (const r of streamRows(path)) { got = true; yield r; } return; }
  catch (e) {
    if (got) throw e;
    if (fs.statSync(path).size > WHOLE_LIMIT) throw new Error("This file can't be read in its current form. Open it in Excel, save it again as .xlsx, and upload that.");
  }
  try { yield* wholeRows(path); } catch { throw new Error("This doesn't look like a readable Excel (.xlsx) file."); }
}

/** Opens the first worksheet, decides sales vs stock from its headers, and streams rows without loading the file into memory. */
export async function openQuanto(path: string): Promise<Sheet> {
  const it = rowsOf(path);
  let head: Map<string, number[]> | null = null;
  for (let i = 0; i < 20 && !head; i++) {            // header is normally row 1; tolerate a few title rows
    const r = await it.next(); if (r.done) break;
    const cells = r.value.values.slice(1);
    const map = new Map<string, number[]>();
    cells.forEach((c, idx) => { const f = COLS[text(c).toLowerCase()]; if (f) map.set(f, [...(map.get(f) ?? []), idx]); });
    if (map.has("barcode") && map.has("qty")) head = map;
  }
  if (!head) throw new Error("This doesn't look like a Quanto report: no header row with BARCODE and Qty was found.");
  const kind: Kind = head.has("day") && head.has("bill") ? "sales" : "stock";
  if (kind === "stock" && !(head.has("cost") && head.has("mrp"))) throw new Error("Stock report is missing PURCHASE RATE or SALE RATE columns.");
  if (kind === "sales" && !(head.has("value") && head.has("taxable"))) throw new Error("Sales report is missing Value or Taxable columns.");
  const idxs = head;
  async function* rows() {
    let n = 0;
    for (;;) {
      const r = await it.next(); if (r.done) return;
      n++; if (n > MAX_ROWS) throw new Error(`File has more than ${MAX_ROWS.toLocaleString()} rows. Split it by month and upload again.`);
      const vals = r.value.values.slice(1);
      yield { row: r.value.number, get: (f: string) => { for (const i of idxs.get(f) ?? []) { const v = plain(vals[i]); if (v !== null && v !== undefined && v !== "") return v; } return undefined; } };
    }
  }
  return { kind, rows: rows() };
}

const str = (v: unknown, fallback: string) => { const s = text(v); return s === "" ? fallback : s.slice(0, 120); };

export function toSales(get: (f: string) => unknown): SalesRow | string {
  const barcode = text(get("barcode")); if (!barcode) return "missing barcode";
  const day = dateOf(get("day")); if (!day) return "unreadable bill date";
  const qty = num(get("qty")); if (qty === null) return "unreadable Qty";
  const value = num(get("value")); const taxable = num(get("taxable"));
  if (value === null || taxable === null) return "unreadable Value or Taxable";
  const mrp = num(get("mrp")) ?? 0;
  let cost = num(get("cost"));
  if (cost === null || cost <= 0) cost = mrp > 0 ? Math.round(mrp * 0.7 * 100) / 100 : 0;   // some lines carry no purchase rate
  return {
    barcode: barcode.slice(0, 60), day, bill: text(get("bill")) || null, qty, value, taxable, mrp, cost,
    section: str(get("section"), "UNKNOWN"), product: str(get("product"), "UNKNOWN"), brand: str(get("brand"), "UNKNOWN"),
    supplier: str(get("supplier"), "UNKNOWN"), size: text(get("size")) || null, purchased: dateOf(get("purchased")),
  };
}

export function toStock(get: (f: string) => unknown): StockRow | string {
  const barcode = text(get("barcode")); if (!barcode) return "missing barcode";
  const qty = num(get("qty")); if (qty === null) return "unreadable Qty";
  const mrp = num(get("mrp")); const cost = num(get("cost"));
  if (mrp === null || cost === null) return "unreadable SALE RATE or PURCHASE RATE";
  return {
    barcode: barcode.slice(0, 60), qty, mrp, cost, section: str(get("section"), "UNKNOWN"), product: str(get("product"), "UNKNOWN"),
    brand: str(get("brand"), "UNKNOWN"), supplier: str(get("supplier"), "UNKNOWN"), size: text(get("size")) || null, purchased: dateOf(get("purchased")),
  };
}
