/**
 * Supplier review: ranks suppliers (or the business groups they belong to) on what the uploaded Quanto reports can show, and lists
 * what to act on: money stuck with a supplier's unsold goods, reorders of items that were not selling, cost creeping up at the same
 * sale rate, like-for-like comparisons of unbranded goods, brand results, new suppliers to verify, and supplier names that look
 * like one group.
 *
 * Only what the data supports. Delivery times, ordered-versus-received quantities, debit notes, payments and credit terms are not
 * in a sales or stock report; the page says so and names the report that would carry each.
 *
 * Prices: a lot's TAG is the sale rate on the first stock report that lists it (a sales export carries today's rate, not the bill
 * day's; Evidence 2.8). What a customer PAID is the bill value. Markdown = 1 - paid / tag. Lines paid under ₹20 a piece are free
 * gifts and are left out (RETAG.minBundleRate).
 */
import { all, db, logChange, one, run } from "./db.ts";
import { addDays, daysBetween } from "./calendar.ts";
import { dataDate } from "./reports.ts";
import { RETAG } from "./retag.ts";
import { purchaseTips } from "./tips.ts";

export const SUPPLIER = {
  window: 365,              // sales, margin and markdown are measured over the last 12 months
  minSpend: 100_000,        // a supplier needs ₹1 lakh bought in the 12 months to be ranked
  st60: 60,                 // sell-through: share of a lot's cost sold within 60 days of purchase
  aged: 180,                // stock older than this counts as old
  dead: 90,                 // money stuck: in stock this long, with no sale for as long
  reorderGap: 90,           // a reorder while the same item from the same supplier had not sold for 90 days is flagged
  reorderLook: 180,         // reorders in the last 6 months are checked
  reorderMin: 25_000,       // and only when at least ₹25,000 of the same item was sitting unsold
  creep: 0.03,              // cost up 3% or more at the same tag price is flagged
  creepMinGap: 60,          // earlier and later purchases at least 60 days apart
  sale: 0.15,               // a piece paid 15% or more under its tag counts as sold on markdown (end-of-season or sale price)
  peerGap: 0.05,            // like-for-like: a markdown gap of 5 points or more between suppliers is shown
  peerMin: 25_000,          // each supplier in a like-for-like comparison needs ₹25,000 of tag value sold
  newDays: 90,              // a supplier whose first purchase is within 90 days of the data date is new
  bands: [300, 500, 800, 1200, 2000, 3500, 6000],   // tag price bands for like-for-like comparison
} as const;

/** Words that say nothing about who a supplier is; left out when matching names. */
const STOP = new Set(["SRI", "SREE", "SHRI", "SHREE", "NEW", "THE", "AND", "TEXTILES", "TEXTILE", "TEX", "GARMENTS", "GARMENT", "APPARELS", "APPAREL",
  "APARELS", "CLOTHING", "FASHIONS", "FASHION", "CREATIONS", "CREATION", "TRADERS", "TRADING", "AGENCIES", "AGENCY", "ENTERPRISES", "ENTERPRISE",
  "COMPANY", "CORPORATION", "CORP", "PRIVATE", "LIMITED", "PVT", "LTD", "LLP", "INC", "INDIA", "INDUSTRIES", "MILLS", "EXPORTS", "IMPEX", "SILKS",
  "SILK", "SAREES", "SAREE", "FABRICS", "FABRIC", "KNITS", "HOSIERY", "MARKETING", "DISTRIBUTORS", "SONS", "BROTHERS", "BROS", "WEAR", "COLLECTIONS",
  "FABS", "ARTS", "LINE", "ESSENTIALS", "PLUS", "KENDRA", "KUMAR", "KRISHNA", "LAKSHMI", "LAXMI", "GANESH", "BALAJI", "MURUGAN", "AMMAN", "ASSOCIATES", "TRADITIONS", "PRINTS", "PRINT", "SYNTHETICS", "COTTONS", "COTTON", "HANDLOOMS", "LOOMS",
  "READYMADES", "READYMADE", "KIDS", "GROUP", "CENTRE", "CENTER", "STORES", "STORE", "HOUSE", "WORLD", "INTERNATIONAL", "OVERSEAS", "BRANDS", "BRAND",
  "CLOTHINGS", "DESIGNS", "DESIGN", "STUDIO", "SHIRTS", "SHIRT", "DRESSES", "MART", "EMPORIUM", "GIFT", "TOYS", "SALES",
  "CHENNAI", "MUMBAI", "KOLKATA", "SURAT", "TIRUPUR", "ERODE", "SALEM", "MADURAI", "BANGALORE", "AHMEDABAD", "DELHI", "UNKNOWN"]);
export const nameTokens = (s: string) => s.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));

// ---- the company's own tags: supplier groups, brand class overrides, new-supplier checks ----------------------------------------

export type TagKind = "group" | "brand" | "checked";
export function tags(orgId: number, kind: TagKind) {
  return new Map(all<{ name: string; value: string }>("SELECT name, value FROM supplier_tags WHERE org_id=? AND kind=?", orgId, kind).map((r) => [r.name, r.value]));
}
export function setTag(orgId: number, kind: TagKind, name: string, value: string | null, by: string) {
  const old = one<{ value: string }>("SELECT value FROM supplier_tags WHERE org_id=? AND kind=? AND name=?", orgId, kind, name)?.value ?? null;
  logChange(orgId, kind, name, old, value || null, by);
  if (value === null || value === "") run("DELETE FROM supplier_tags WHERE org_id=? AND kind=? AND name=?", orgId, kind, name);
  else run(`INSERT INTO supplier_tags(org_id, kind, name, value, by, at) VALUES(?,?,?,?,?,datetime('now'))
    ON CONFLICT(org_id, kind, name) DO UPDATE SET value=excluded.value, by=excluded.by, at=excluded.at`, orgId, kind, name, value, by);
}

// ---- shared inputs ----------------------------------------------------------------------------------------------------------------

interface Lot { barcode: string; supplier: string; section: string; product: string; brand: string; cost: number; tag: number; qty: number; purchased: string; lastSale: string | null; soldAll: number }

/** Every lot with its tag price (first stock report's sale rate, else the lot's rate) and pieces ever sold. */
function loadLots(orgId: number) {
  const firstTag = new Map<string, number>();
  for (const r of db.prepare("SELECT barcode, mrp, MIN(snap) s FROM stock_lots WHERE org_id=? GROUP BY barcode").iterate(orgId) as Iterable<{ barcode: string; mrp: number }>) firstTag.set(r.barcode, r.mrp);
  const sold = new Map<string, number>();
  for (const r of db.prepare("SELECT barcode, SUM(qty) q FROM sales_lines WHERE org_id=? GROUP BY barcode").iterate(orgId) as Iterable<{ barcode: string; q: number }>) sold.set(r.barcode, r.q);
  const lots = new Map<string, Lot>();
  for (const l of db.prepare("SELECT barcode, supplier, section, product, brand, cost, mrp, qty, purchased, last_sale FROM lots WHERE org_id=?").iterate(orgId) as Iterable<{ barcode: string; supplier: string; section: string; product: string; brand: string; cost: number; mrp: number; qty: number; purchased: string; last_sale: string | null }>)
    lots.set(l.barcode, { barcode: l.barcode, supplier: l.supplier, section: l.section, product: l.product, brand: l.brand, cost: l.cost, tag: firstTag.get(l.barcode) ?? l.mrp, qty: Math.max(0, l.qty), purchased: l.purchased, lastSale: l.last_sale, soldAll: Math.max(0, sold.get(l.barcode) ?? 0) });
  return lots;
}
const acq = (l: Lot) => l.soldAll + l.qty;

// ---- signals per supplier, as at any date (the walk-forward test calls this at past month-ends) ----------------------------------

export interface Signals {
  name: string; bought: number; stBase: number; sales: number; taxable: number; costSold: number;
  sellThrough60: number | null;   // share of cost sold within 60 days, lots bought 60 to 365 days before the date
  markdown: number | null;        // 1 - paid / tag on what sold in the 12 months
  margin: number | null;          // (taxable - cost) / taxable, 12 months
  costRatio: number | null;       // purchase rate / tag on lots bought in the 12 months: what the supplier charges for a given sale rate
  agedShare: number | null;       // share of its stock (latest stock report on or before the date) older than 180 days
  range: number | null;           // share of its lots (bought 60 to 365 days before) that sold at least one piece
  concentration: number | null;   // share of 12 months' sales in its best three months: high = seasonal
  months: number[];               // sales value by calendar month, 12 months
  pieces: number; saleShare: number | null; markdownRs: number;   // pieces sold, share sold on markdown, ₹ given as markdown
}

/** The sums behind each supplier's signals, per supplier name. They add up, so a group's signals are the sum of its names' parts:
 *  grouping never needs the data read again. */
export interface Parts {
  bought: number; sales: number; taxable: number; costSold: number; months: number[]; pieces: number; markdownRs: number; onSale: number;
  st: number; stBase: number; tagSold: number; paid: number; cost: number; tag: number; hit: number; rangeN: number; agedV: number; allV: number;
}
const noParts = (): Parts => ({ bought: 0, sales: 0, taxable: 0, costSold: 0, months: new Array(12).fill(0), pieces: 0, markdownRs: 0, onSale: 0, st: 0, stBase: 0, tagSold: 0, paid: 0, cost: 0, tag: 0, hit: 0, rangeN: 0, agedV: 0, allV: 0 });

export function supplierParts(orgId: number, asOf = dataDate(orgId), lotsIn?: Map<string, Lot>) {
  const lots = lotsIn ?? loadLots(orgId), from = addDays(asOf, -SUPPLIER.window), stOld = addDays(asOf, -SUPPLIER.st60);
  const firstSale = one<{ d: string | null }>("SELECT MIN(day) d FROM sales_lines WHERE org_id=?", orgId)?.d ?? asOf;
  const parts = new Map<string, Parts>(), get = (k: string) => parts.get(k) ?? parts.set(k, noParts()).get(k)!;
  // sales up to the date: within-60-days sales per lot, and 12-month value, markdown, margin, months
  const s60 = new Map<string, number>(), soldBy = new Map<string, number>();
  const dnMemo = new Map<string, number>(), dn = (d: string) => { let v = dnMemo.get(d); if (v === undefined) dnMemo.set(d, (v = Date.parse(d) / 864e5)); return v; };
  for (const r of db.prepare("SELECT barcode, day, qty, value, taxable, cost, supplier FROM sales_lines WHERE org_id=? AND day<=?").iterate(orgId, asOf) as Iterable<{ barcode: string; day: string; qty: number; value: number; taxable: number; cost: number; supplier: string | null }>) {
    const l = lots.get(r.barcode);
    if (l) { if (dn(r.day) - dn(l.purchased) <= SUPPLIER.st60) s60.set(r.barcode, (s60.get(r.barcode) ?? 0) + r.qty); soldBy.set(r.barcode, (soldBy.get(r.barcode) ?? 0) + r.qty); }
    if (r.day <= from || r.qty <= 0) continue;
    const g = get(l?.supplier ?? r.supplier ?? "UNKNOWN");
    g.sales += r.value; g.taxable += r.taxable; g.costSold += r.qty * r.cost; g.months[+r.day.slice(5, 7) - 1] += r.value;
    const paid = r.value / r.qty, tag = l?.tag ?? 0;
    if (paid >= RETAG.minBundleRate && tag > 0) {
      g.tagSold += tag * r.qty; g.paid += r.value; g.pieces += r.qty; g.markdownRs += Math.max(0, tag * r.qty - r.value);
      if (paid <= tag * (1 - SUPPLIER.sale)) g.onSale += r.qty;
    }
  }
  for (const l of lots.values()) {
    if (l.purchased > asOf) continue;
    const g = get(l.supplier), a = acq(l);
    if (l.purchased > from) { g.bought += a * l.cost; if (l.tag > 0) { g.cost += a * l.cost; g.tag += a * l.tag; } }
    if (l.purchased > from && l.purchased <= stOld && l.purchased >= firstSale && a > 0) {
      g.stBase += a * l.cost; g.st += Math.min(s60.get(l.barcode) ?? 0, a) * l.cost;
      g.rangeN++; if ((soldBy.get(l.barcode) ?? 0) > 0) g.hit++;
    }
  }
  // old stock share, from the latest stock report on or before the date
  const snap = one<{ s: string | null }>("SELECT MAX(snap) s FROM stock_lots WHERE org_id=? AND snap<=?", orgId, asOf)?.s;
  if (snap) for (const r of db.prepare("SELECT barcode, qty, cost FROM stock_lots WHERE org_id=? AND snap=? AND qty>0").iterate(orgId, snap) as Iterable<{ barcode: string; qty: number; cost: number }>) {
    const l = lots.get(r.barcode); if (!l) continue; const g = get(l.supplier), v = r.qty * r.cost;
    g.allV += v; if (daysBetween(l.purchased, snap) > SUPPLIER.aged) g.agedV += v;
  }
  return { parts, s60, seasonOk: daysBetween(firstSale, asOf) >= 330 };
}

/** Signals per supplier, or per group when `groupOf` maps names to groups. Only those with ₹1 lakh bought in 12 months. */
export function combine(p: ReturnType<typeof supplierParts>, groupOf: (s: string) => string = (s) => s) {
  const sum = new Map<string, Parts>();
  for (const [name, x] of p.parts) {
    const k = groupOf(name), t = sum.get(k) ?? sum.set(k, noParts()).get(k)!;
    for (const f of Object.keys(x) as (keyof Parts)[]) if (f !== "months") (t[f] as number) += x[f] as number;
    x.months.forEach((v, i) => (t.months[i] += v));
  }
  const res = new Map<string, Signals>();
  for (const [name, g] of sum) {
    if (g.bought < SUPPLIER.minSpend) continue;
    const m = [...g.months].sort((a, b) => b - a), tot = m.reduce((a, x) => a + x, 0);
    res.set(name, {
      name, bought: g.bought, stBase: g.stBase, sales: g.sales, taxable: g.taxable, costSold: g.costSold, months: g.months, pieces: g.pieces, markdownRs: g.markdownRs,
      sellThrough60: g.stBase > 0 ? g.st / g.stBase : null,
      markdown: g.tagSold > 0 ? 1 - g.paid / g.tagSold : null,
      margin: g.taxable > 0 ? (g.taxable - g.costSold) / g.taxable : null,
      costRatio: g.tag > 0 ? g.cost / g.tag : null,
      agedShare: g.allV > 0 ? g.agedV / g.allV : null,
      range: g.rangeN >= 10 ? g.hit / g.rangeN : null,
      concentration: tot > 0 && p.seasonOk ? (m[0] + m[1] + m[2]) / tot : null,
      saleShare: g.pieces > 0 ? g.onSale / g.pieces : null,
    });
  }
  return res;
}

export function supplierSignals(orgId: number, asOf = dataDate(orgId), groupOf: (s: string) => string = (s) => s) {
  const p = supplierParts(orgId, asOf);
  return { signals: combine(p, groupOf), s60: p.s60 };
}

// ---- the review page --------------------------------------------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SHRINK = 50_000;    // as the Suppliers scorecard: a small supplier is pulled toward the average before it is judged
const median = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : NaN; };
export const band = (tag: number) => { const b = SUPPLIER.bands, i = b.findIndex((x) => tag < x); return i < 0 ? `₹${b.at(-1)!.toLocaleString("en-IN")}+` : `₹${i ? b[i - 1] : 0}–${b[i]}`; };

export type SupplierVerdict = "Grow" | "Keep" | "Review" | "Too little data";
export interface RankRow extends Signals {
  members: string[]; verdict: SupplierVerdict; adjusted: number | null; stock: number; dead: number; deadPieces: number;
  narrow: boolean; seasonal: boolean; best: string[]; first: string; reasons: string[];
}

interface Agg { tagSold: number; paid: number; taxable: number; cost: number; pieces: number; onSale: number }
const z = (): Agg => ({ tagSold: 0, paid: 0, taxable: 0, cost: 0, pieces: 0, onSale: 0 });
const addAgg = (t: Agg, x: Agg) => { t.tagSold += x.tagSold; t.paid += x.paid; t.taxable += x.taxable; t.cost += x.cost; t.pieces += x.pieces; t.onSale += x.onSale; };

/**
 * The slow part, read once per change of data (an import): lots, each supplier name's parts, and 12 months of sales summed by brand,
 * like-for-like cell and supplier name. The owner's groups and brand choices are applied afterwards on these sums, so saving one
 * takes a moment instead of re-reading every bill.
 */
export function supplierBase(orgId: number) {
  const asOf = dataDate(orgId), lots = loadLots(orgId), from = addDays(asOf, -SUPPLIER.window);
  const p = supplierParts(orgId, asOf, lots);
  const keyAgg = new Map<string, Agg>();   // brand \u0001 cell \u0001 supplier name
  for (const r of db.prepare("SELECT barcode, qty, value, taxable, cost FROM sales_lines WHERE org_id=? AND day>? AND day<=? AND qty>0").iterate(orgId, from, asOf) as Iterable<{ barcode: string; qty: number; value: number; taxable: number; cost: number }>) {
    const l = lots.get(r.barcode); if (!l || l.tag <= 0) continue;
    const paid = r.value / r.qty; if (paid < RETAG.minBundleRate) continue;
    const k = `${l.brand}\u0001${l.section}|${l.product}|${band(l.tag)}\u0001${l.supplier}`, a = keyAgg.get(k) ?? keyAgg.set(k, z()).get(k)!;
    a.tagSold += l.tag * r.qty; a.paid += r.value; a.taxable += r.taxable; a.cost += r.qty * r.cost; a.pieces += r.qty; if (paid <= l.tag * (1 - SUPPLIER.sale)) a.onSale += r.qty;
  }
  const tipKind = new Map(purchaseTips(orgId).brands.map((b) => [b.brand, b.kind]));
  return { asOf, lots, p, keyAgg, tipKind };
}

export function supplierReview(orgId: number, data = supplierBase(orgId)) {
  const { asOf, lots } = data, from = addDays(asOf, -SUPPLIER.window);
  const groupTag = tags(orgId, "group"), brandTag = tags(orgId, "brand"), checked = tags(orgId, "checked");
  const gOf = (s: string) => groupTag.get(s) ?? s;
  const signals = combine(data.p, gOf), s60 = data.p.s60;

  // members, first purchase, stock now and money stuck, per group
  const members = new Map<string, Set<string>>(), first = new Map<string, string>(), prevBuy = new Map<string, string[]>();
  const stock = new Map<string, number>(), dead = new Map<string, number>(), deadPieces = new Map<string, number>();
  const deadCut = addDays(asOf, -SUPPLIER.dead);
  for (const l of lots.values()) {
    const g = gOf(l.supplier);
    (members.get(g) ?? members.set(g, new Set()).get(g)!).add(l.supplier);
    if (!first.has(g) || l.purchased < first.get(g)!) first.set(g, l.purchased);
    (prevBuy.get(g) ?? prevBuy.set(g, []).get(g)!).push(l.purchased);
    if (l.qty <= 0) continue;
    stock.set(g, (stock.get(g) ?? 0) + l.qty * l.cost);
    if (l.purchased <= deadCut && (!l.lastSale || l.lastSale <= deadCut)) { dead.set(g, (dead.get(g) ?? 0) + l.qty * l.cost); deadPieces.set(g, (deadPieces.get(g) ?? 0) + l.qty); }
  }

  // ranking: verdicts use only the tested signal (sell-through in 60 days, Evidence 2.9); range adds a reason; the rest is shown
  const ranked = [...signals.values()];
  const base = ranked.reduce((a, s) => a + s.stBase, 0), avg = base > 0 ? ranked.reduce((a, s) => a + (s.sellThrough60 ?? 0) * s.stBase, 0) / base : 0;
  const rangeCut = median(ranked.map((s) => s.range ?? NaN).filter(Number.isFinite)) * 0.8;
  const rows: RankRow[] = ranked.map((s) => {
    const adjusted = s.sellThrough60 === null ? null : (s.sellThrough60 * s.stBase + SHRINK * avg) / (s.stBase + SHRINK);
    const verdict: SupplierVerdict = adjusted === null || s.stBase < SUPPLIER.minSpend / 2 ? "Too little data" : adjusted >= avg + 0.08 ? "Grow" : adjusted <= avg - 0.08 ? "Review" : "Keep";
    const narrow = s.range !== null && s.range < rangeCut, seasonal = s.concentration !== null && s.concentration >= 0.45;
    const best = s.months.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 2).filter((x) => x[0] > 0).map((x) => MONTHS[x[1]]);
    const reasons: string[] = [];
    if (verdict === "Review") reasons.push("sells slower than your other suppliers");
    if (narrow) reasons.push("only a few of its items sell");
    if ((dead.get(s.name) ?? 0) >= 25_000 && (dead.get(s.name) ?? 0) > 0.3 * (stock.get(s.name) ?? 1)) reasons.push("much of its stock has not sold in 90 days");
    return { ...s, members: [...(members.get(s.name) ?? [s.name])].sort(), verdict, adjusted, stock: stock.get(s.name) ?? 0, dead: dead.get(s.name) ?? 0, deadPieces: deadPieces.get(s.name) ?? 0, narrow, seasonal, best, first: first.get(s.name) ?? "", reasons };
  }).sort((a, b) => (b.adjusted ?? -1) - (a.adjusted ?? -1));

  // money stuck: every group (ranked or not) holding goods unsold for 90 days
  const stuck = [...dead.entries()].map(([name, v]) => ({ name, dead: v, pieces: deadPieces.get(name) ?? 0, stock: stock.get(name) ?? 0, members: [...(members.get(name) ?? [])] }))
    .filter((x) => x.dead >= 10_000).sort((a, b) => b.dead - a.dead);

  // reorders while the same item from the same supplier was not selling
  const byKind = new Map<string, Lot[]>();
  for (const l of lots.values()) { const k = `${gOf(l.supplier)}|${l.section}|${l.product}|${l.brand}`; (byKind.get(k) ?? byKind.set(k, []).get(k)!).push(l); }
  const look = addDays(asOf, -SUPPLIER.reorderLook);
  const reorders: { supplier: string; section: string; product: string; brand: string; on: string; reordered: number; stuckThen: number; stuckPieces: number; soldShare: number }[] = [];
  for (const [k, ls] of byKind) {
    const fresh = ls.filter((l) => l.purchased > look); if (!fresh.length) continue;
    let reordered = 0, soldCost = 0, stuckThen = 0, stuckPieces = 0, on = "";
    for (const n of fresh) {
      const gap = addDays(n.purchased, -SUPPLIER.reorderGap);
      const old = ls.filter((o) => o !== n && o.purchased <= gap && o.qty > 0 && (!o.lastSale || o.lastSale <= gap));
      if (!old.length) continue;
      const v = old.reduce((a, o) => a + o.qty * o.cost, 0);
      reordered += acq(n) * n.cost; soldCost += n.soldAll * n.cost; if (!on || n.purchased < on) on = n.purchased;
      if (v > stuckThen) { stuckThen = v; stuckPieces = old.reduce((a, o) => a + o.qty, 0); }
    }
    if (reordered >= 10_000 && stuckThen >= SUPPLIER.reorderMin) { const [supplier, section, product, brand] = k.split("|"); reorders.push({ supplier, section, product, brand, on, reordered, stuckThen, stuckPieces, soldShare: reordered ? soldCost / reordered : 0 }); }
  }
  reorders.sort((a, b) => b.stuckThen + b.reordered - a.stuckThen - a.reordered);

  // cost creeping up at the same tag price (same supplier group, item and brand), lots bought in the 12 months
  const byItem = new Map<string, Lot[]>();
  for (const l of lots.values()) if (l.purchased > from && l.tag > 0 && l.cost > 0) { const k = `${gOf(l.supplier)}|${l.section}|${l.product}|${l.brand}|${Math.round(l.tag)}`; (byItem.get(k) ?? byItem.set(k, []).get(k)!).push(l); }
  const creep: { supplier: string; section: string; product: string; brand: string; tag: number; firstOn: string; firstCost: number; lastOn: string; lastCost: number; rise: number; extra: number; pieces: number }[] = [];
  for (const [k, ls] of byItem) {
    if (ls.length < 2) continue;
    ls.sort((a, b) => (a.purchased < b.purchased ? -1 : 1));
    const f = ls[0].purchased, l = ls.at(-1)!.purchased; if (daysBetween(f, l) < SUPPLIER.creepMinGap) continue;
    const at = (d: string) => { const x = ls.filter((y) => y.purchased === d); return x.reduce((a, y) => a + y.cost * Math.max(1, acq(y)), 0) / x.reduce((a, y) => a + Math.max(1, acq(y)), 0); };
    const c0 = at(f), c1 = at(l), rise = c1 / c0 - 1; if (rise < SUPPLIER.creep) continue;
    const later = ls.filter((y) => y.cost > c0 * (1 + 0.005));
    const [supplier, section, product, brand, tag] = k.split("|");
    creep.push({ supplier, section, product, brand, tag: +tag, firstOn: f, firstCost: c0, lastOn: l, lastCost: c1, rise, extra: later.reduce((a, y) => a + (y.cost - c0) * acq(y), 0), pieces: later.reduce((a, y) => a + acq(y), 0) });
  }
  creep.sort((a, b) => b.extra - a.extra);

  // brands: national brand or the supplier's own label. Default from the data, the owner can switch any brand.
  const brandGroups = new Map<string, Set<string>>();
  for (const l of lots.values()) (brandGroups.get(l.brand) ?? brandGroups.set(l.brand, new Set()).get(l.brand)!).add(gOf(l.supplier));
  const brandSup = new Map<string, Set<string>>();
  for (const l of lots.values()) (brandSup.get(l.brand) ?? brandSup.set(l.brand, new Set()).get(l.brand)!).add(l.supplier);
  const isBranded = (b: string) => {
    const t = brandTag.get(b); if (t) return t === "branded";
    if (!b || b === "UNKNOWN") return false;
    if ((brandGroups.get(b)?.size ?? 0) >= 3) return true;    // sold to you through three or more businesses: a brand with distributors
    const bt = new Set(nameTokens(b)); return [...(brandSup.get(b) ?? [])].some((s) => nameTokens(s).some((w) => bt.has(w)));
  };

  // brands and like-for-like cells, from the 12-month sums
  const brandAgg = new Map<string, Agg>(), cellAgg = new Map<string, Map<string, Agg>>();
  for (const [k, a] of data.keyAgg) {
    const [brand, cell, supplier] = k.split("\u0001");
    if (isBranded(brand)) addAgg(brandAgg.get(brand) ?? brandAgg.set(brand, z()).get(brand)!, a);
    else { const m = cellAgg.get(cell) ?? cellAgg.set(cell, new Map()).get(cell)!, g = gOf(supplier); addAgg(m.get(g) ?? m.set(g, z()).get(g)!, a); }
  }
  // brand results; continue / review comes from the tested purchase-tip verdict for the brand (Evidence 2.3)
  const tipKind = data.tipKind;
  const brandStock = new Map<string, { v: number; aged: number; st: number; base: number }>();
  for (const l of lots.values()) {
    if (!isBranded(l.brand)) continue;
    const x = brandStock.get(l.brand) ?? brandStock.set(l.brand, { v: 0, aged: 0, st: 0, base: 0 }).get(l.brand)!;
    if (l.qty > 0) { x.v += l.qty * l.cost; if (daysBetween(l.purchased, asOf) > SUPPLIER.aged) x.aged += l.qty * l.cost; }
    const a = acq(l); if (l.purchased > from && l.purchased <= addDays(asOf, -SUPPLIER.st60) && a > 0) { x.base += a * l.cost; x.st += Math.min(s60.get(l.barcode) ?? 0, a) * l.cost; }
  }
  const brands = [...brandAgg.entries()].map(([brand, a]) => {
    const s = brandStock.get(brand), k = tipKind.get(brand) ?? "Too little data";
    return { brand, suppliers: [...(brandGroups.get(brand) ?? [])], pieces: a.pieces, onSaleShare: a.pieces ? a.onSale / a.pieces : 0, markdownRs: Math.max(0, a.tagSold - a.paid), markdown: a.tagSold ? 1 - a.paid / a.tagSold : 0,
      margin: a.taxable ? (a.taxable - a.cost) / a.taxable : null, sales: a.paid, sellThrough60: s && s.base > 0 ? s.st / s.base : null, stock: s?.v ?? 0, agedShare: s && s.v > 0 ? s.aged / s.v : null,
      verdict: k === "Reorder freely" ? "Continue" : k === "Buy as normal" ? "Keep" : k === "Buy carefully" ? "Review" : "Too little data", overridden: brandTag.has(brand) };
  }).sort((a, b) => b.sales - a.sales);
  const ownBrands = [...brandSup.keys()].filter((b) => b && b !== "UNKNOWN" && !isBranded(b)).length;

  // like-for-like: same section, product and tag price band, unbranded goods, at least two suppliers with enough sold
  const like: { section: string; product: string; band: string; rows: { name: string; markdown: number; margin: number | null; pieces: number; tagSold: number; onSale: number }[]; gap: number; value: number }[] = [];
  for (const [c, m] of cellAgg) {
    const rs = [...m.entries()].filter(([, a]) => a.tagSold >= SUPPLIER.peerMin).map(([name, a]) => ({ name, markdown: 1 - a.paid / a.tagSold, margin: a.taxable ? (a.taxable - a.cost) / a.taxable : null, pieces: a.pieces, tagSold: a.tagSold, onSale: a.pieces ? a.onSale / a.pieces : 0 }))
      .sort((a, b) => a.markdown - b.markdown);
    if (rs.length < 2) continue;
    const gap = rs.at(-1)!.markdown - rs[0].markdown; if (gap < SUPPLIER.peerGap) continue;
    const [section, product, b] = c.split("|");
    like.push({ section, product, band: b, rows: rs, gap, value: rs.reduce((a, r) => a + r.tagSold, 0) });
  }
  like.sort((a, b) => b.value - a.value);

  // new suppliers (first purchase within 90 days) and returning ones (nothing bought for a year before), with links to existing names
  const newCut = addDays(asOf, -SUPPLIER.newDays);
  const tokOwners = new Map<string, Set<string>>();
  for (const sname of new Set([...lots.values()].map((l) => l.supplier))) for (const w of nameTokens(sname)) (tokOwners.get(w) ?? tokOwners.set(w, new Set()).get(w)!).add(sname);
  const cellRatio = new Map<string, number[]>();
  for (const l of lots.values()) if (l.purchased > from && l.tag > 0) { const k = `${l.section}|${l.product}|${band(l.tag)}`; (cellRatio.get(k) ?? cellRatio.set(k, []).get(k)!).push(l.cost / l.tag); }
  const lotsOf = new Map<string, Lot[]>();
  for (const l of lots.values()) if (l.purchased > newCut) { const g = gOf(l.supplier); (lotsOf.get(g) ?? lotsOf.set(g, []).get(g)!).push(l); }
  const newSup = [...first.entries()].flatMap(([g, f]) => {
    const dates = (prevBuy.get(g) ?? []).sort(), recent = dates.filter((d) => d > newCut);
    const before = dates.filter((d) => d <= newCut).at(-1);
    const kind = f > newCut ? "New" : recent.length && before && daysBetween(before, recent[0]) > 365 ? "Returning" : null;
    if (!kind) return [];
    const mine = lotsOf.get(g) ?? [];
    const bought = mine.reduce((a, l) => a + acq(l) * l.cost, 0), sold = mine.reduce((a, l) => a + l.soldAll * l.cost, 0);
    // does it charge more than others for the same kind of item at the same sale rate?
    const diffs = mine.filter((l) => l.tag > 0).map((l) => { const peers = cellRatio.get(`${l.section}|${l.product}|${band(l.tag)}`) ?? []; return peers.length >= 5 ? l.cost / l.tag - median(peers) : NaN; }).filter(Number.isFinite);
    const dearer = diffs.length >= 3 ? median(diffs) : null;
    const names = [...(members.get(g) ?? [g])];
    const linked = new Map<string, string>();
    for (const n of names) for (const w of nameTokens(n)) for (const o of tokOwners.get(w) ?? []) if (!names.includes(o) && (tokOwners.get(w)?.size ?? 0) <= 3) linked.set(o, `name shares "${w}"`);
    for (const l of mine) if (l.brand && l.brand !== "UNKNOWN") for (const o of brandSup.get(l.brand) ?? []) if (!names.includes(o) && (brandSup.get(l.brand)?.size ?? 0) <= 3) linked.set(o, `also supplies ${l.brand}`);
    return [{ name: g, kind, first: recent[0] ?? f, bought, soldShare: bought ? sold / bought : 0, lots: mine.length, sections: [...new Set(mine.map((l) => l.section))].slice(0, 3),
      dearer, linked: [...linked.entries()].slice(0, 4).map(([n, why]) => ({ name: n, why })), checked: checked.get(g) ?? null }];
  }).filter((x) => x.bought > 0).sort((a, b) => b.bought - a.bought);

  // supplier names that look like one business: they share a distinctive word in the name, or a brand few others supply
  const raw = new Map<string, number>();   // spend per supplier name in 12 months
  for (const l of lots.values()) if (l.purchased > from) raw.set(l.supplier, (raw.get(l.supplier) ?? 0) + acq(l) * l.cost);
  const parent = new Map<string, string>(); const find = (x: string): string => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  const why = new Map<string, Set<string>>();
  const link = (a: string, b: string, reason: string) => { if (groupTag.has(a) && groupTag.get(a) === groupTag.get(b)) return; parent.set(find(a), find(b)); for (const x of [a, b]) (why.get(x) ?? why.set(x, new Set()).get(x)!).add(reason); };
  for (const [w, owners] of tokOwners) if (owners.size >= 2 && owners.size <= 3) { const o = [...owners]; for (let i = 1; i < o.length; i++) link(o[0], o[i], `name: ${w}`); }
  for (const [b, owners] of brandSup) if (b && b !== "UNKNOWN" && owners.size >= 2 && owners.size <= 3) { const o = [...owners]; for (let i = 1; i < o.length; i++) link(o[0], o[i], `brand: ${b}`); }
  const clusters = new Map<string, string[]>();
  for (const x of why.keys()) { const r = find(x); (clusters.get(r) ?? clusters.set(r, []).get(r)!).push(x); }
  const suggest = [...clusters.values()].filter((c) => c.length >= 2 && c.length <= 4 && new Set(c.map(gOf)).size > 1).map((c) => {
    const spend = c.reduce((a, s) => a + (raw.get(s) ?? 0), 0);
    const reasons = [...new Set(c.flatMap((s) => [...(why.get(s) ?? [])]))].slice(0, 4);
    const lead = [...c].sort((a, b) => (raw.get(b) ?? 0) - (raw.get(a) ?? 0))[0];
    return { suppliers: c.sort(), spend, reasons, name: nameTokens(lead)[0] ?? lead };
  }).filter((x) => x.spend >= 50_000).sort((a, b) => b.spend - a.spend);
  const groups = [...new Set(groupTag.values())].map((g) => ({ name: g, members: [...groupTag.entries()].filter(([, v]) => v === g).map(([k]) => k).sort() }));

  return { asOf, avg, rows, stuck, reorders, creep, brands, ownBrands, like, newSup, suggest, groups,
    totals: { suppliers: members.size, ranked: rows.length, dead: [...dead.values()].reduce((a, v) => a + v, 0), reordered: reorders.reduce((a, r) => a + r.reordered, 0), creepExtra: creep.reduce((a, c) => a + c.extra, 0) } };
}
