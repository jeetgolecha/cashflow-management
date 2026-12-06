/**
 * Both ends of the flow: what was SOLD each month, and what was BOUGHT.
 *
 * Quanto's exports have no purchase register, so purchases are rebuilt from the two reports every client sends:
 *   - lots method (the figure shown): every lot has a purchase date and rate, and a lot's size is what sold plus what
 *     is still in stock, so  bought in a month = sum over lots purchased that month of (units sold + units in stock) x purchase rate;
 *   - stock-change check: closing stock - opening stock + cost of sales, between two stock reports.
 * On the first client's 16 months the two agreed within 4% overall (see Evidence.md). Sales alone sees only the part of
 * buying that has already sold, which hides the most recent months, so without a stock report the bought side is not shown.
 * All money is at cost, before tax. Purchases are not payments: supplier credit terms are unknown.
 */
import { all, one } from "./db.ts";
import { addDays, occurrences } from "./calendar.ts";
import type { Region } from "./calendar.ts";
import { dataDate, dataSpan, hasStock } from "./reports.ts";
import { buildModel } from "./seasonality.ts";

/** A festival counts as a reason to buy ahead only if it really lifts this shop's sales. */
const MAJOR_LIFT = 1.15;

const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthEnd = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).toISOString().slice(0, 10);
const label = (m: string) => `${LONG[+m.slice(5, 7) - 1].slice(0, 3)} ${m.slice(2, 4)}`;

/**
 * full         sales and purchases both known for the whole month
 * partial      the first month of data begins part-way, so less is known
 * lower-bound  after the latest stock report: lots bought since then are only seen once they sell
 * no-stock     no stock report at all: purchases cannot be seen
 */
export type Quality = "full" | "partial" | "lower-bound" | "no-stock";

export interface Row {
  month: string; label: string; net: number; cogs: number; bought: number | null; lots: number;
  build: number | null; ratio: number | null; quality: Quality;
  /** set when buying ran ahead of sales for a known reason (a festival is near) */
  ahead: string | null;
  /** buying well ahead of selling with no festival to explain it */
  warn: boolean;
}

export function cashflow(orgId: number, region: Region) {
  const asOf = dataDate(orgId), span = dataSpan(orgId), stock = hasStock(orgId);
  const snaps = all<{ snap: string; cost: number }>("SELECT snap, cost FROM stock_snapshots WHERE org_id=? ORDER BY snap", orgId);
  const latestStock = snaps.at(-1)?.snap ?? null;
  const sold = all<{ m: string; net: number; cogs: number; d1: string; d2: string }>(
    "SELECT strftime('%Y-%m', day) m, SUM(taxable) net, SUM(qty*cost) cogs, MIN(day) d1, MAX(day) d2 FROM sales_lines WHERE org_id=? GROUP BY m ORDER BY m", orgId);

  // one pass over the lots: a lot's size is what sold plus what is still in stock
  const soldMap = new Map(all<{ barcode: string; sold: number }>("SELECT barcode, SUM(qty) sold FROM sales_lines WHERE org_id=? GROUP BY barcode", orgId).map((r) => [r.barcode, r.sold]));
  const lotRows = stock ? all<{ barcode: string; purchased: string; cost: number; qty: number }>("SELECT barcode, purchased, cost, qty FROM lots WHERE org_id=?", orgId) : [];
  const acquired = (l: { barcode: string; cost: number; qty: number }) => (Math.max(soldMap.get(l.barcode) ?? 0, 0) + l.qty) * l.cost;
  const boughtBy = new Map<string, { bought: number; lots: number }>();
  if (stock && span.salesFrom) {
    for (const l of lotRows) {
      if (l.purchased < span.salesFrom || l.purchased > asOf) continue;               // earlier lots were partly sold before our records begin
      const k = l.purchased.slice(0, 7), cur = boughtBy.get(k) ?? { bought: 0, lots: 0 };
      cur.bought += acquired(l); cur.lots++; boughtBy.set(k, cur);
    }
  }
  const model = stock ? buildModel(orgId, region) : null;

  const firstMonth = sold[0]?.m;
  const rows: Row[] = sold.map((s) => {
    const b = boughtBy.get(s.m), bought = stock ? b?.bought ?? 0 : null;
    const partialStart = s.m === firstMonth && +s.d1.slice(8) > 3;
    const quality: Quality = !stock ? "no-stock" : partialStart ? "partial" : latestStock && monthEnd(s.m) > latestStock ? "lower-bound" : "full";
    const end = monthEnd(s.m);
    const fest = occurrences(region, addDays(end, 1), addDays(end, 50))
      .filter((o) => o.kind === "festival" && o.peak && o.peak > end && o.peak <= addDays(end, 50) && (model?.lifts.get(`ALL|${o.id}`)?.lift ?? 1) >= MAJOR_LIFT)
      .sort((x, y) => (model?.lifts.get(`ALL|${y.id}`)?.lift ?? 1) - (model?.lifts.get(`ALL|${x.id}`)?.lift ?? 1))[0];
    const ratio = bought !== null && s.cogs > 0 ? bought / s.cogs : null;
    return { month: s.m, label: label(s.m), net: s.net, cogs: s.cogs, bought, lots: b?.lots ?? 0, build: bought !== null ? bought - s.cogs : null, ratio, quality, ahead: fest && ratio !== null && ratio >= 1.2 ? fest.name : null, warn: false };
  });
  // a heavy buying month with no festival coming is worth a second look
  const usable = rows.filter((r) => r.quality === "full" && r.bought !== null);
  const yearBought = usable.slice(-12).reduce((a, r) => a + (r.bought ?? 0), 0);
  for (const r of rows) r.warn = r.quality === "full" && !r.ahead && r.ratio !== null && r.ratio >= 1.6 && (r.bought ?? 0) >= 0.05 * yearBought;

  // cross-check: buying seen two ways between consecutive stock reports
  const windows: { from: string; to: string; identity: number; lots: number }[] = [];
  if (span.salesFrom) {
    for (let i = 1; i < snaps.length; i++) {
      const a = snaps[i - 1].snap, b = snaps[i].snap; if (a < span.salesFrom) continue;
      const cogs = one<{ c: number | null }>("SELECT SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? AND day<=?", orgId, a, b)?.c ?? 0;
      let lots = 0; for (const l of lotRows) if (l.purchased > a && l.purchased <= b) lots += acquired(l);
      windows.push({ from: a, to: b, identity: snaps[i].cost - snaps[i - 1].cost + cogs, lots });
    }
  }
  const idn = windows.reduce((a, w) => a + w.identity, 0), lt = windows.reduce((a, w) => a + w.lots, 0);
  const check = windows.length >= 2 && idn > 0 ? { windows: windows.length, identity: idn, lots: lt, apart: lt / idn - 1 } : null;

  // headline figures: the last 12 months where both ends are known
  const last12 = usable.slice(-12);
  const boughtYear = last12.reduce((a, r) => a + (r.bought ?? 0), 0), soldYear = last12.reduce((a, r) => a + r.cogs, 0), netYear = last12.reduce((a, r) => a + r.net, 0);
  const stockNow = one<{ v: number | null }>("SELECT SUM(qty*cost) v FROM lots WHERE org_id=? AND qty>0", orgId)?.v ?? 0;
  const cogs90 = one<{ c: number | null }>("SELECT SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? AND day<=?", orgId, addDays(span.salesTo ?? asOf, -90), span.salesTo ?? asOf)?.c ?? 0;
  const yearAgo = snaps.find((s) => Math.abs(Date.parse(s.snap) - (Date.parse(latestStock ?? asOf) - 365 * 864e5)) < 45 * 864e5);
  const stale = latestStock && span.salesTo && Math.round((Date.parse(span.salesTo) - Date.parse(latestStock)) / 864e5) > 10 ? { stockDate: latestStock, salesTo: span.salesTo } : null;

  return {
    asOf, hasStock: stock, latestStock, rows, check, windows, snaps, stale,
    kpi: { boughtYear, soldYear, netYear, months: last12.length, build: boughtYear - soldYear, stockNow, cover: cogs90 > 0 ? stockNow / (cogs90 / 90) : null, stockYearAgo: yearAgo?.cost ?? null },
    heavy: rows.filter((r) => r.warn),
  };
}
