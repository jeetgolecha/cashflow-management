/**
 * Walk-forward test of the season model: at each month-end, forecast the next 30 days using ONLY data up to that date,
 * and compare with what actually sold. Compares a trailing 90-day average with the season model.
 *
 *   DB_PATH=/path/to/db node scripts/backtest-season.ts <orgId> [region=TN]
 *
 * Needs about 14 months of sales. Starting estimates are taken from the first ~7 months only (never from the months being
 * tested), pulled halfway toward 1, so the test does not peek. First retailer: error fell from 30% to 22%.
 */
import { buildModel } from "../src/seasonality.ts";
import { addDays } from "../src/calendar.ts";
import { isRegion } from "../src/calendar.ts";
import { one } from "../src/db.ts";

const orgId = Number(process.argv[2]), region = isRegion(process.argv[3]) ? process.argv[3] : "TN";
if (!orgId) { console.error("usage: DB_PATH=... node scripts/backtest-season.ts <orgId> [TN|KL|KA|AP_TS]"); process.exit(2); }
const first = one<{ a: string; b: string }>("SELECT MIN(day) a, MAX(day) b FROM sales_lines WHERE org_id=?", orgId);
if (!first?.a) { console.error("no sales for that company"); process.exit(1); }
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
if (days(first.a, first.b) < 420) { console.error(`needs about 14 months of sales; this has ${Math.round(days(first.a, first.b) / 30)}`); process.exit(1); }
const monthEnd = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).toISOString().slice(0, 10);
const addMonths = (d: string, n: number) => monthEnd(new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 10));
const sum = (a: string, n: number) => one<{ s: number | null }>("SELECT SUM(taxable) s FROM sales_lines WHERE org_id=? AND day>? AND day<=?", orgId, a, addDays(a, n))?.s ?? 0;

const priorCut = addMonths(first.a, 7);
const base = buildModel(orgId, region, priorCut), priors: Record<string, number> = {};
for (const [k, v] of base.lifts) if (k.startsWith("ALL|") && v.own) priors[v.event] = Math.exp(0.5 * Math.log(v.own));
console.log(`starting estimates from data up to ${priorCut}:`, Object.entries(priors).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ") || "(none)");

const rows: { t: string; a: number; naive: number; learn: number; withP: number }[] = [];
for (let t = addMonths(priorCut, 1); addDays(t, 20) <= first.b; t = addMonths(t, 1)) {
  const H = Math.min(30, days(t, first.b)), a = sum(t, H);
  rows.push({ t, a, naive: (sum(addDays(t, -90), 90) / 90) * H,
    learn: buildModel(orgId, region, t).forecast("ALL", addDays(t, 1), H),
    withP: buildModel(orgId, region, t, priors).forecast("ALL", addDays(t, 1), H) });
}
const pct = (f: number, a: number) => `${((f / a - 1) * 100).toFixed(0)}%`.padStart(5);
console.log("\ncut-off     actual (₹ lakh) | trailing-90 | season, own learning | season + starting estimates");
for (const r of rows) console.log(r.t, (r.a / 1e5).toFixed(0).padStart(8), "|", pct(r.naive, r.a).padStart(10), "|", pct(r.learn, r.a).padStart(18), "|", pct(r.withP, r.a).padStart(22));
const wape = (k: "naive" | "learn" | "withP") => (rows.reduce((s, r) => s + Math.abs(r[k] - r.a), 0) / rows.reduce((s, r) => s + r.a, 0)) * 100;
console.log(`\nWAPE over ${rows.length} months (lower is better): trailing-90 ${wape("naive").toFixed(0)}%, season own-learning ${wape("learn").toFixed(0)}%, season + starting estimates ${wape("withP").toFixed(0)}%`);
