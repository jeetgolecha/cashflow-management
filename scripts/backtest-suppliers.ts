/**
 * Walk-forward test of supplier signals: at each month-end, score every supplier from data up to that date, then see how stock
 * bought from it in the next 60 days turned out (share of its cost still unsold in the latest stock file).
 *
 *   DB_PATH=/path/to/db node scripts/backtest-suppliers.ts <orgId>
 *
 * Prints, per signal, the difference in unsold share (percentage points) between suppliers WITH the signal and WITHOUT, per cut-off.
 * Positive = the signal flags worse outcomes. Only a signal that keeps its sign at most cut-offs may decide a verdict (Evidence.md 4).
 * Suppliers here are the names on the bills; groups are not applied, so the test does not depend on anyone's tagging.
 */
import { addDays } from "../src/calendar.ts";
import { all, one } from "../src/db.ts";
import { supplierSignals } from "../src/supplierreview.ts";
import type { Signals } from "../src/supplierreview.ts";

const orgId = Number(process.argv[2]);
if (!orgId) { console.error("usage: DB_PATH=... node scripts/backtest-suppliers.ts <orgId>"); process.exit(2); }
const span = one<{ a: string; b: string }>("SELECT MIN(day) a, MAX(day) b FROM sales_lines WHERE org_id=?", orgId);
const firstSnap = one<{ s: string }>("SELECT MIN(snap) s FROM stock_lots WHERE org_id=?", orgId)?.s;
if (!span?.a || !firstSnap) { console.error("needs sales history and lot-level stock reports"); process.exit(1); }
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const cuts: string[] = [];
for (let y = +span.a.slice(0, 4), m = +span.a.slice(5, 7) + 5; ; m++) {
  const yy = y + Math.floor((m - 1) / 12), mm = ((m - 1) % 12) + 1, c = monthEnd(yy, mm);
  if (addDays(c, 90) > span.b) break; if (c > firstSnap) cuts.push(c);
}

// each signal flags a supplier; thresholds are relative to the cut-off's own spread (top or bottom third)
type Flag = (s: Signals, t: Record<string, [number, number]>) => boolean;
const signals: Record<string, Flag> = {
  "slow sell-through (bottom third)": (s, t) => s.sellThrough60 !== null && s.sellThrough60 <= t.sellThrough60[0],
  "fast sell-through (top third)": (s, t) => s.sellThrough60 !== null && s.sellThrough60 >= t.sellThrough60[1],
  "old stock share (top third)": (s, t) => s.agedShare !== null && s.agedShare >= t.agedShare[1],
  "deep markdown (top third)": (s, t) => s.markdown !== null && s.markdown >= t.markdown[1],
  "low margin (bottom third)": (s, t) => s.margin !== null && s.margin <= t.margin[0],
  "low cost/tag ratio (bottom third)": (s, t) => s.costRatio !== null && s.costRatio <= t.costRatio[0],
  "narrow range (bottom third)": (s, t) => s.range !== null && s.range <= t.range[0],
  "seasonal (top third)": (s, t) => s.concentration !== null && s.concentration >= t.concentration[1],
};
const terciles = (xs: number[]): [number, number] => { const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return v.length < 6 ? [-Infinity, Infinity] : [v[Math.floor(v.length / 3)], v[Math.floor((2 * v.length) / 3)]]; };

const table: Record<string, string[]> = {};
for (const cut of cuts) {
  const sig = supplierSignals(orgId, cut).signals;
  const t: Record<string, [number, number]> = {};
  for (const k of ["sellThrough60", "agedShare", "markdown", "margin", "costRatio", "range", "concentration"] as const) t[k] = terciles([...sig.values()].map((s) => s[k] ?? NaN));
  const lots = all<{ supplier: string; cost: number; qty: number; sold: number }>(
    `SELECT l.supplier, l.cost, l.qty, COALESCE(s.sold,0) sold FROM lots l
     LEFT JOIN (SELECT barcode, SUM(qty) sold FROM sales_lines WHERE org_id=? GROUP BY barcode) s ON s.barcode=l.barcode
     WHERE l.org_id=? AND l.purchased>? AND l.purchased<=?`, orgId, orgId, cut, addDays(cut, 60));
  const unsold = (f: (s: Signals) => boolean) => {
    let sp = 0, un = 0;
    for (const l of lots) { const s = sig.get(l.supplier); if (!s || !f(s)) continue; const acq = Math.max(0, l.sold) + l.qty; sp += acq * l.cost; un += l.qty * l.cost; }
    return sp > 2e5 ? un / sp : NaN;
  };
  for (const [name, f] of Object.entries(signals)) {
    const a = unsold((s) => f(s, t)), o = unsold((s) => !f(s, t)), d = (a - o) * 100;
    (table[name] ??= []).push(Number.isNaN(d) ? "  n/a" : `${d >= 0 ? "+" : ""}${d.toFixed(0)}`.padStart(5));
  }
}
console.log("cut-offs:", cuts.map((c) => c.slice(0, 7)).join("  "));
console.log("difference in unsold % points, suppliers WITH the signal minus WITHOUT (positive = flags worse outcomes)\n");
for (const [name, v] of Object.entries(table)) console.log(name.padEnd(36), v.join(" "));
