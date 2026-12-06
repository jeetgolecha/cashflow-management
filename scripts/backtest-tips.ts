/**
 * Walk-forward test of the purchase-tip signals: at each month-end, compute each brand's signals from sales up to that
 * date, then see how stock bought in the next 60 days turned out (share still unsold in the latest stock file).
 *
 *   DB_PATH=/path/to/db node scripts/backtest-tips.ts <orgId>
 *
 * Needs sales history AND a stock report (the outcome is unsold stock). Prints, for each signal, the difference in unsold
 * share (percentage points) between brands WITH the signal and those WITHOUT, per cut-off. Positive = the signal flags
 * worse outcomes. A signal is only worth using for a verdict if it keeps its sign across cut-offs.
 * First retailer: "fresh >= 65% and old < 20%" was 9-15 points better at all five cut-offs; trend, discount, margin were not stable.
 */
import { purchaseTips } from "../src/tips.ts";
import type { BrandTip } from "../src/tips.ts";
import { addDays } from "../src/calendar.ts";
import { all, one } from "../src/db.ts";

const orgId = Number(process.argv[2]);
if (!orgId) { console.error("usage: DB_PATH=... node scripts/backtest-tips.ts <orgId>"); process.exit(2); }
const span = one<{ a: string; b: string }>("SELECT MIN(day) a, MAX(day) b FROM sales_lines WHERE org_id=?", orgId);
const stock = one<{ n: number }>("SELECT COUNT(*) n FROM stock_snapshots WHERE org_id=?", orgId)?.n ?? 0;
if (!span?.a || !stock) { console.error("needs sales history and at least one stock report"); process.exit(1); }
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const cuts: string[] = [];
for (let y = +span.a.slice(0, 4), m = +span.a.slice(5, 7) + 8; ; m++) {
  const yy = y + Math.floor((m - 1) / 12), mm = ((m - 1) % 12) + 1, c = monthEnd(yy, mm);
  if (addDays(c, 90) > span.b) break; cuts.push(c);
}
if (cuts.length < 3) { console.error("needs about 14 months of sales for at least three cut-offs"); process.exit(1); }

const signals: Record<string, (b: BrandTip) => boolean> = {
  "FAST: fresh>=65% & old<20%": (b) => b.freshShare >= 0.65 && b.agedShare < 0.2,
  "SLOW: fresh<45% | old>=20%": (b) => b.freshShare < 0.45 || b.agedShare >= 0.2,
  "trend <= -30%": (b) => b.trend !== null && b.trend <= -0.3,
  "discount >= 9%": (b) => b.discount >= 0.09,
  "margin < 25%": (b) => b.margin < 0.25,
};
const table: Record<string, string[]> = {};
for (const cut of cuts) {
  const brands = new Map(purchaseTips(orgId, cut).brands.filter((b) => b.kind !== "Too little data").map((b) => [b.brand, b]));
  const lots = all<{ brand: string; cost: number; qty: number; sold: number }>(
    `SELECT l.brand, l.cost, l.qty, COALESCE(s.sold,0) sold FROM lots l
     LEFT JOIN (SELECT barcode, SUM(qty) sold FROM sales_lines WHERE org_id=? GROUP BY barcode) s ON s.barcode=l.barcode
     WHERE l.org_id=? AND l.purchased>? AND l.purchased<=?`, orgId, orgId, cut, addDays(cut, 60));
  const unsold = (f: (b: BrandTip) => boolean) => {
    let sp = 0, un = 0;
    for (const l of lots) { const b = brands.get(l.brand); if (!b || !f(b)) continue; const acq = Math.max(0, l.sold) + l.qty; sp += acq * l.cost; un += l.qty * l.cost; }
    return sp > 2e5 ? un / sp : NaN;
  };
  for (const [name, f] of Object.entries(signals)) {
    const a = unsold(f), o = unsold((b) => !f(b)), d = (a - o) * 100;
    (table[name] ??= []).push(Number.isNaN(d) ? "  n/a" : `${d >= 0 ? "+" : ""}${d.toFixed(0)}`.padStart(5));
  }
}
console.log("cut-offs:", cuts.join("  "));
console.log("difference in unsold % points, brands WITH the signal minus WITHOUT (positive = flags worse outcomes)\n");
for (const [name, v] of Object.entries(table)) console.log(name.padEnd(28), v.join(" "));
