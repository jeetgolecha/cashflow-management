/**
 * Purchase tips and clearance steps that need ONLY the monthly sales reports (no stock report).
 *
 * A sales report says what sold, to whom it was sold at what price, and how old each lot was when it sold.
 * It does not say what is still on the shelf, so everything here is about patterns in sales, not stock counts.
 */
import { all } from "./db.ts";
import { GST } from "./clearance.ts";
import { hasStock } from "./reports.ts";

const DAY = 864e5;
const days = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

export const MIN_BRAND_SALES = 50_000;     // net sales (₹) in the window before a brand gets a verdict
export const MIN_BRAND_UNITS = 150;
const BANDS = [["Under ₹300", 0, 300], ["₹300-600", 300, 600], ["₹600-1,000", 600, 1000], ["₹1,000-2,000", 1000, 2000], ["₹2,000 and above", 2000, 1e9]] as const;
const bandOf = (mrp: number) => BANDS.findIndex(([, lo, hi]) => mrp >= lo && mrp < hi);

interface Line { brand: string; section: string; product: string; mrp: number; qty: number; value: number; taxable: number; cost: number; day: string; purchased: string }

function lines(orgId: number, from: string, to: string): Line[] {
  return all<Line>(
    `SELECT s.brand, s.section, l.product, s.mrp, s.qty, s.value, s.taxable, s.cost, s.day, l.purchased
     FROM sales_lines s JOIN lots l ON l.org_id=s.org_id AND l.barcode=s.barcode
     WHERE s.org_id=? AND s.day>? AND s.day<=? AND s.qty>0`, orgId, from, to);
}

/** Price (sale rate) below which `p` of the units sold were priced, rounded to a tidy figure. */
function weightedPct(items: { mrp: number; qty: number }[], p: number) {
  const s = [...items].sort((a, b) => a.mrp - b.mrp), total = s.reduce((a, i) => a + i.qty, 0);
  let acc = 0;
  for (const i of s) { acc += i.qty; if (acc >= p * total) return i.mrp; }
  return s.at(-1)?.mrp ?? 0;
}
const tidy = (n: number) => (n < 500 ? Math.round(n / 25) * 25 : n < 2000 ? Math.round(n / 50) * 50 : Math.round(n / 100) * 100);

export interface Band { name: string; unitShare: number; salesShare: number; marginPerUnit: number }
export interface Range { low: number; high: number; unitShare: number; bestBand: string | null; bands: Band[] }

function rangeOf(ls: Line[]): Range | null {
  const units = ls.reduce((a, l) => a + l.qty, 0);
  if (units <= 0) return null;
  const bands = BANDS.map(([name], i) => {
    const b = ls.filter((l) => bandOf(l.mrp) === i), u = b.reduce((a, l) => a + l.qty, 0);
    const t = b.reduce((a, l) => a + l.taxable, 0), c = b.reduce((a, l) => a + l.qty * l.cost, 0);
    return { name, units: u, taxable: t, marginPerUnit: u > 0 ? (t - c) / u : 0 };
  });
  const sales = bands.reduce((a, b) => a + b.taxable, 0);
  const out: Band[] = bands.map((b) => ({ name: b.name, unitShare: b.units / units, salesShare: sales > 0 ? b.taxable / sales : 0, marginPerUnit: b.marginPerUnit }));
  const p20 = weightedPct(ls, 0.2), p80 = weightedPct(ls, 0.8);
  const low = tidy(p20), high = tidy(p80);
  const inRange = ls.filter((l) => l.mrp >= p20 && l.mrp <= p80).reduce((a, l) => a + l.qty, 0);
  const rich = bands.filter((b) => b.units >= units * 0.05).sort((a, b) => b.marginPerUnit * b.units - a.marginPerUnit * a.units)[0];
  return { low, high: Math.max(high, low), unitShare: inRange / units, bestBand: rich?.name ?? null, bands: out };
}

/**
 * Verdicts use the two signals that held up when tested on a real retailer's history (sales up to a date, then how the
 * stock bought afterwards turned out, at seven different dates): the share of a brand's sales that come from FRESH lots
 * (under 60 days old) and the share that comes from OLD lots (over 180 days). Brands with 65%+ fresh and under 20% old
 * left 8-17 points less unsold stock at all seven month-end cut-offs; brands with under 45% fresh or 20%+ old left more unsold at six of seven (scripts/backtest-tips.ts).
 * Trend, discount and margin did not predict consistently, so they are shown but never drive a verdict.
 */
export type TipKind = "Reorder freely" | "Buy as normal" | "Buy carefully" | "Too little data";
export const FAST_FRESH = 0.65, FAST_AGED = 0.2, SLOW_FRESH = 0.45, SLOW_AGED = 0.2;
export interface BrandTip {
  brand: string; kind: TipKind; tip: string;
  sales: number; units: number; unitsPerMonth: number; costPerMonth: number; shareOfSales: number;
  freshShare: number; agedShare: number; discount: number; margin: number; trend: number | null;
  range: Range | null; capUnits: number; capCost: number; sections: string[]; season: number;
  /** stock of this brand on the shelf now (at cost) and how many days of its sales that is; null when there is no stock report */
  onShelf: number | null; shelfDays: number | null;
}

export interface TipsResult { through: string; from: string; months: number; brands: BrandTip[]; products: ProductRange[]; hasHistory: boolean }
export interface ProductRange { section: string; product: string; units: number; sales: number; range: Range }

const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const pc = (x: number) => Math.round(x * 100) + "%";

/** `through` is the last sale date to use (defaults to the newest sale we hold). */
export interface TipOpts { /** how much busier (>1) or quieter (<1) the coming month is than the sales figures' own period, for a brand's sections */ season?: (sections: string[]) => number }

export function purchaseTips(orgId: number, through?: string, opts: TipOpts = {}): TipsResult {
  const end = through ?? all<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)[0]?.d ?? new Date().toISOString().slice(0, 10);
  const start = all<{ d: string | null }>("SELECT MIN(day) d FROM sales_lines WHERE org_id=?", orgId)[0]?.d ?? end;
  const from = addDays(end, -183), history = days(start, end);
  const ls = lines(orgId, from, end);
  const months = Math.min(6, Math.max(1, history / 30.4));
  const recentFrom = addDays(end, -91);
  const totalSales = ls.reduce((a, l) => a + l.taxable, 0);

  const shelf = hasStock(orgId) ? new Map(all<{ brand: string; v: number }>("SELECT brand, SUM(qty*cost) v FROM lots WHERE org_id=? AND qty>0 GROUP BY brand", orgId).map((r) => [r.brand, r.v])) : null;
  const by = new Map<string, Line[]>();
  for (const l of ls) (by.get(l.brand) ?? by.set(l.brand, []).get(l.brand)!).push(l);
  const brands: BrandTip[] = [];
  for (const [brand, bl] of by) {
    const units = bl.reduce((a, l) => a + l.qty, 0), sales = bl.reduce((a, l) => a + l.taxable, 0);
    const cogs = bl.reduce((a, l) => a + l.qty * l.cost, 0), value = bl.reduce((a, l) => a + l.value, 0), mrp = bl.reduce((a, l) => a + l.qty * l.mrp, 0);
    const age = (l: Line) => days(l.purchased, l.day);
    const fresh = bl.filter((l) => age(l) <= 60).reduce((a, l) => a + l.taxable, 0), aged = bl.filter((l) => age(l) > 180).reduce((a, l) => a + l.taxable, 0);
    const recent = bl.filter((l) => l.day > recentFrom).reduce((a, l) => a + l.taxable, 0), prior = sales - recent;
    const trend = history >= 150 && prior > MIN_BRAND_SALES / 2 ? recent / prior - 1 : null;
    const sec = [...new Set(bl.map((l) => l.section))].slice(0, 3);
    const range = rangeOf(bl), monthUnits = units / months, monthCost = cogs / months;
    const base = {
      brand, sales, units, unitsPerMonth: monthUnits, costPerMonth: monthCost, shareOfSales: totalSales > 0 ? sales / totalSales : 0,
      freshShare: sales > 0 ? fresh / sales : 0, agedShare: sales > 0 ? aged / sales : 0, discount: mrp > 0 ? 1 - value / mrp : 0,
      margin: sales > 0 ? (sales - cogs) / sales : 0, trend, range, sections: sec,
    };
    let kind: TipKind, tip: string, cap = 1.5;
    const priceTxt = range ? `Stay with pieces priced ${inr(range.low)} to ${inr(range.high)}, which is ${pc(range.unitShare)} of what you sell.` : "";
    const facts = `${pc(base.freshShare)} of its sales come from lots under 2 months old and ${pc(base.agedShare)} from lots over 6 months old.`;
    if (sales < MIN_BRAND_SALES || units < MIN_BRAND_UNITS) {
      kind = "Too little data"; cap = 1;
      tip = `Sold only ${units.toLocaleString("en-IN")} pieces in the last ${Math.round(months)} months. Order small trial quantities and use the price range for the product instead.`;
    } else if (base.freshShare >= FAST_FRESH && base.agedShare < FAST_AGED) {
      kind = "Reorder freely"; cap = 2;
      tip = `New lots sell soon after you buy them: ${facts} Reorder when you run low, in small frequent orders. ${priceTxt}`;
    } else if (base.freshShare < SLOW_FRESH || base.agedShare >= SLOW_AGED) {
      kind = "Buy carefully"; cap = 1;
      tip = `Its lots take longer to sell: ${facts} In past data, brands like this left more stock unsold. Check what is still on the shelf before ordering, keep the next order to about a month of sales, and ${priceTxt.charAt(0).toLowerCase()}${priceTxt.slice(1)}`;
    } else {
      kind = "Buy as normal";
      tip = `Sells at a normal pace: ${facts} Order in small, frequent orders rather than one big one. ${priceTxt}`;
    }
    const sf = opts.season ? opts.season(sec) : 1;
    const rawCost = monthCost * cap * sf, onShelf = shelf ? shelf.get(brand) ?? 0 : null;
    const shelfDays = onShelf !== null && monthCost > 0 ? Math.round(onShelf / (monthCost / 30.4)) : null;
    const capCost = Math.max(0, rawCost - (onShelf ?? 0));          // what is already on the shelf comes off what it makes sense to order
    if (shelfDays !== null && shelfDays >= 60 && kind !== "Too little data") tip += ` You already hold about ${shelfDays} days of it on the shelf, so hold off ordering until that comes down.`;
    brands.push({ ...base, kind, tip, season: sf, onShelf, shelfDays, capUnits: rawCost > 0 ? Math.round(monthUnits * cap * sf * (capCost / rawCost)) : 0, capCost });
  }
  brands.sort((a, b) => b.sales - a.sales);

  const ps = new Map<string, Line[]>();
  for (const l of ls) { const k = l.section + "\u0001" + l.product; (ps.get(k) ?? ps.set(k, []).get(k)!).push(l); }
  const products: ProductRange[] = [];
  for (const [k, pl] of ps) {
    const units = pl.reduce((a, l) => a + l.qty, 0), r = rangeOf(pl);
    if (units >= 200 && r) { const [section, product] = k.split("\u0001"); products.push({ section, product, units, sales: pl.reduce((a, l) => a + l.taxable, 0), range: r }); }
  }
  products.sort((a, b) => b.sales - a.sales);
  return { through: end, from, months, brands, products, hasHistory: history >= 60 && ls.length > 0 };
}

// ---- Clearance steps from sales alone ----------------------------------------------------------------------

export interface RunDown {
  brand: string; agedSales: number; agedUnits: number; agedShare: number; agedDiscount: number; safeDiscount: number; marginAtSafe: number; sections: string[];
}

/**
 * Brands whose OLD lots are still selling are the ones that hold old stock. We can't see the stock itself, so the steps are
 * about where to look and how deep a markdown stays above cost, using what those old lots actually sold for.
 */
export function runDown(orgId: number, through?: string) {
  const end = through ?? all<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)[0]?.d ?? new Date().toISOString().slice(0, 10);
  const recent = lines(orgId, addDays(end, -91), end);
  const brandTotal = new Map<string, number>();
  for (const l of recent) brandTotal.set(l.brand, (brandTotal.get(l.brand) ?? 0) + l.taxable);
  const ls = recent.filter((l) => days(l.purchased, l.day) > 180);
  const by = new Map<string, Line[]>();
  for (const l of ls) (by.get(l.brand) ?? by.set(l.brand, []).get(l.brand)!).push(l);
  const total = recent.reduce((a, l) => a + l.taxable, 0);
  const out: RunDown[] = [];
  for (const [brand, bl] of by) {
    const sales = bl.reduce((a, l) => a + l.taxable, 0), units = bl.reduce((a, l) => a + l.qty, 0);
    if (units < 20 || sales < 10_000) continue;
    const mrp = bl.reduce((a, l) => a + l.qty * l.mrp, 0), value = bl.reduce((a, l) => a + l.value, 0), cost = bl.reduce((a, l) => a + l.qty * l.cost * (1 + GST), 0);
    const safe = Math.min(0.5, Math.max(0, 1 - cost / mrp));
    const brandAll = brandTotal.get(brand) ?? 0;
    out.push({ brand, agedSales: sales, agedUnits: units, agedShare: brandAll > 0 ? sales / brandAll : 0, agedDiscount: 1 - value / mrp, safeDiscount: safe, marginAtSafe: 0, sections: [...new Set(bl.map((l) => l.section))].slice(0, 3) });
  }
  out.sort((a, b) => b.agedSales - a.agedSales);
  const agedTotal = ls.reduce((a, l) => a + l.taxable, 0);
  return { through: end, brands: out.slice(0, 25), agedTotalShare: total > 0 ? agedTotal / total : 0 };
}
