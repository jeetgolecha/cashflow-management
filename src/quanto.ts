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
import { inspectXlsx } from "./zipcheck.ts";

export type Kind = "sales" | "stock";
export interface Reject { row: number; reason: string }

export interface SalesRow {
  barcode: string; day: string; bill: string | null; qty: number; value: number; taxable: number;
  mrp: number; cost: number; section: string; product: string; brand: string; supplier: string; size: string | null; purchased: string | null;
  /** the export had no usable purchase rate, so `cost` is an estimate; `derived`: Taxable or Value was worked out from the other */
  guessedCost?: boolean; derived?: boolean;
}
export interface StockRow {
  barcode: string; qty: number; mrp: number; cost: number; section: string; product: string; brand: string;
  supplier: string; size: string | null; purchased: string | null;
}

export const MAX_ROWS = 600_000;

/**
 * Header text, with case, spaces and punctuation ignored ("Bill Date", "BILL_DATE" and "billdate" are the same), -> field.
 * First non-empty column wins when a header appears twice. A few safe aliases are accepted (Quantity for Qty, and so on).
 */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const COLS: Record<string, string> = {
  barcode: "barcode", barcodeno: "barcode", barcodenumber: "barcode",
  billdate: "day", invoicedate: "day",
  billno: "bill", billnumber: "bill", invoiceno: "bill", invoicenumber: "bill",
  product: "product", productname: "product", productgroup: "group",
  purchasedate: "purchased", purchaserate: "cost", salerate: "mrp", mrp: "mrp", size: "size",
  section: "section", supplier: "supplier", suppliername: "supplier", brand: "brand", brandname: "brand",
  qty: "qty", quantity: "qty", qtysold: "qty", value: "value", taxable: "taxable", taxablevalue: "taxable",
  costprice: "costprice", stocklocation: "location", salelocation: "location",
};

/** What each report needs (the engine cannot work without these) and what makes the insights better. */
export const NEEDED = { sales: ["BARCODE", "BILL DATE", "Qty", "Value or Taxable"], stock: ["BARCODE", "Qty", "PURCHASE RATE", "SALE RATE"] };
export const BETTER = ["PURCHASE DATE", "PURCHASE RATE", "SALE RATE", "BRAND", "SUPPLIER", "SECTION", "PRODUCT"];

/** A problem with the file itself (wrong type, missing required columns): the file is not accepted and the message says how to fix it. */
export class FileProblem extends Error {}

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

export interface Sheet { kind: Kind; columns: Set<string>; rows: AsyncGenerator<{ row: number; get: (f: string) => unknown }> }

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
const WHOLE_UNPACKED_LIMIT = 300_000_000;     // the whole-file reader holds everything in memory
async function* rowsOf(path: string): AsyncGenerator<RawRow> {
  const z = inspectXlsx(path);             // refuse zip bombs and non-workbooks before reading anything
  if (!z.ok) throw new Error(z.why === "too-big" ? "This file is far larger than any Quanto report once opened. Export a smaller date range." : "This doesn't look like a readable Excel (.xlsx) file.");
  let got = false;
  try { for await (const r of streamRows(path)) { got = true; yield r; } return; }
  catch (e) {
    if (got) throw e;
    if (fs.statSync(path).size > WHOLE_LIMIT) throw new Error("This file can't be read in its current form. Open it in Excel, save it again as .xlsx, and upload that.");
  }
  if (z.total > WHOLE_UNPACKED_LIMIT) throw new Error("This file can't be read in its current form. Open it in Excel, save it again as .xlsx, and upload that.");
  try { yield* wholeRows(path); } catch { throw new Error("This doesn't look like a readable Excel (.xlsx) file."); }
}

/** Opens the first worksheet, decides sales vs stock from its headers, and streams rows without loading the file into memory. */
export async function openQuanto(path: string): Promise<Sheet> {
  const it = rowsOf(path);
  let head: Map<string, number[]> | null = null, firstHeaders: string[] = [];
  for (let i = 0; i < 20 && !head; i++) {            // header is normally row 1; tolerate a few title rows
    const r = await it.next(); if (r.done) break;
    const cells = r.value.values.slice(1);
    if (!firstHeaders.length) firstHeaders = cells.map((c) => text(c)).filter(Boolean).slice(0, 8);
    const map = new Map<string, number[]>();
    cells.forEach((c, idx) => { const f = COLS[norm(text(c))]; if (f) map.set(f, [...(map.get(f) ?? []), idx]); });
    if (map.has("barcode") && map.has("qty")) head = map;
  }
  if (!head) throw new FileProblem(`This doesn't look like a Quanto sales or stock report: we couldn't find a header row with BARCODE and Qty${firstHeaders.length ? ` (the first row has: ${firstHeaders.join(", ")})` : " (the sheet looks empty)"}. Please export the Sales report from Quanto as Excel and upload that. Nothing was loaded.`);
  const kind: Kind = head.has("day") ? "sales" : "stock";
  const missing = kind === "sales"
    ? [!head.has("barcode") && "BARCODE", !head.has("day") && "BILL DATE", !head.has("qty") && "Qty", !head.has("value") && !head.has("taxable") && "Value (or Taxable)"].filter(Boolean)
    : [!head.has("cost") && "PURCHASE RATE", !head.has("mrp") && "SALE RATE"].filter(Boolean);
  if (missing.length) throw new FileProblem(kind === "stock"
    ? `This looks like a stock report, but it has no ${missing.join(" or ")} column, which we need to value the stock. If it is meant to be a sales report, it also needs a BILL DATE column. In Quanto, export again with these columns: ${NEEDED.stock.join(", ")}. Nothing was loaded.`
    : `This sales report is missing: ${missing.join(", ")}. We need ${NEEDED.sales.join(", ")} to work out sales. In Quanto, export again with those columns (for the best insights also include ${BETTER.join(", ")}). Nothing was loaded.`);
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
  return { kind, columns: new Set(head.keys()), rows: rows() };
}

const str = (v: unknown, fallback: string) => { const s = text(v); return s === "" ? fallback : s.slice(0, 120); };

/**
 * Quanto ends its exports with total or blank rows (no barcode and no bill date). They are not sales lines and not mistakes,
 * so they are skipped without comment. A line that has a date or quantity but no barcode is still reported.
 */
export const isFooterRow = (get: (f: string) => unknown) => !text(get("barcode")) && !text(get("day")) && !text(get("purchased")) && !text(get("section"));

export function toSales(get: (f: string) => unknown): SalesRow | string {
  const barcode = text(get("barcode")); if (!barcode) return "missing barcode";
  const day = dateOf(get("day")); if (!day) return "unreadable bill date";
  const qty = num(get("qty")); if (qty === null) return "unreadable Qty";
  let value = num(get("value")), taxable = num(get("taxable")), derived = false;
  if (value === null && taxable === null) return "unreadable Value and Taxable";
  if (taxable === null) { taxable = Math.round((value! / 1.05) * 100) / 100; derived = true; }       // flat 5% tax assumed, as for price floors
  else if (value === null) { value = Math.round(taxable * 1.05 * 100) / 100; derived = true; }
  const mrp = num(get("mrp")) ?? 0;
  let cost = num(get("cost")); let guessedCost = false;
  if (cost === null || cost <= 0) { cost = mrp > 0 ? Math.round(mrp * 0.7 * 100) / 100 : 0; guessedCost = true; }   // some lines carry no purchase rate
  return {
    barcode: barcode.slice(0, 60), day, bill: text(get("bill")) || null, qty, value: value!, taxable, mrp, cost, guessedCost, derived,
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
