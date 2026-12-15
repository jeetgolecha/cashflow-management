/**
 * Retagging: finding price cuts in the data, checking whether each one was justified and whether it worked, and flagging the ones a senior person should look at.
 *
 * A "retag" is a price cut on stock already bought. Quanto shows it in one of two ways, and both are found here:
 *   same tag  the barcode keeps its number but its SALE RATE drops between two dated stock reports (never read from bills:
 *             a sales export carries each barcode's rate as at the export, not on the bill date);
 *   new tag   an old barcode disappears from stock without being sold, and a cheaper new barcode for the same item
 *             (same section, product, brand, supplier and purchase rate) appears at the same time. This link is
 *             INFERRED, never certain, and is always labelled so.
 * The data does not say who changed a price. Each finding is a prompt to check, not proof of wrongdoing.
 */
import { all, db, logChange, one, run } from "./db.ts";
import { dataDate, hasStock } from "./reports.ts";
import { floorPrice, GST, LADDER } from "./clearance.ts";

/** Tunable rules for retagging. The agreed number of days (`after`) is a per-company setting; this is its default. */
export const RETAG = {
  minCut: 0.05, minCutRs: 10,      // a drop smaller than 5% or ₹10 is rounding or a typo, not a retag
  after: 90,                       // default agreed days without a sale before a retag is due
  choices: [60, 90, 120, 150, 180],
  stillSelling: 30,                // it sold within this many days before the cut: it was still moving
  deepCut: 0.4,                    // a cut deeper than 40% off the old price needs a reason
  quickSale: 2,                    // cut and sold within this many days of the old price last being seen
  costMatch: 0.02,                 // new-tag match: purchase rate within 2%
  minBundleBills: 12, minBundleLift: 1.3,   // bundles: bought together on at least this many bills, and this much more often than chance
  minBundleShare: 0.05,            // and on at least 5% of the partner's bills, or the offer would rarely be used
  minBundleRate: 20,               // a line paid under ₹20 a piece is a free gift or a scheme voucher, not a product chosen: left out of bundles
};

const DAY = 864e5;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

// ---- settings ----
export function retagAfter(orgId: number) {
  const v = Number(one<{ value: string }>("SELECT value FROM org_settings WHERE org_id=? AND key='retag_after'", orgId)?.value);
  return RETAG.choices.includes(v) ? v : RETAG.after;
}
export function setRetagAfter(orgId: number, v: number, by: string) {
  if (!RETAG.choices.includes(v)) return false;
  logChange(orgId, "retag_after", "days", String(retagAfter(orgId)), String(v), by);
  run("INSERT INTO org_settings(org_id,key,value) VALUES(?,'retag_after',?) ON CONFLICT(org_id,key) DO UPDATE SET value=excluded.value", orgId, String(v));
  return true;
}

export type FlagId = "below-cost" | "quick-sale" | "early" | "still-selling" | "deep" | "again" | "inferred";
export const FLAGS: Record<FlagId, { level: "red" | "amber" | "info"; text: string }> = {
  "below-cost": { level: "red", text: "New price is below cost plus tax: every piece sold at it loses money." },
  "quick-sale": { level: "red", text: "Price cut and sold within 2 days: check who cut it and who bought it." },
  "early": { level: "amber", text: "Cut before the agreed number of days in stock." },
  "still-selling": { level: "amber", text: "It was still selling in the 30 days before the cut." },
  "deep": { level: "amber", text: "Cut deeper than 40% outside the clearance plan." },
  "again": { level: "amber", text: "Cut more than once." },
  "inferred": { level: "info", text: "New tag matched to an old one by item and cost; confirm it in Quanto." },
};

export interface Retag {
  id: string; how: "same" | "new"; barcode: string; oldBarcode: string | null; likely: boolean;
  section: string; product: string; brand: string; supplier: string; size: string | null;
  oldPrice: number; newPrice: number; cut: number; cost: number; floor: number;
  since: string; on: string; basis: "bill" | "stock";       // old price last seen, new price first seen, and where
  purchased: string; ageAt: number; idleAt: number; soldBefore30: number;
  qty: number; qtyKnown: boolean;                           // pieces at the new price (a lower bound without a later stock report)
  sold7: number | null; sold30: number | null;              // pieces sold at the new price within 7 / 30 days (null: not enough days yet)
  cash30: number; costSold30: number; givenAway: number;    // taxable cash, cost of what sold, and the markdown on everything sold at the new price
  soldBelowCost: number; planned: boolean; flags: FlagId[]; level: "red" | "amber" | "ok";
}

interface Obs { day: string; mrp: number; src: "bill" | "stock" }
interface SaleAgg { day: string; mrp: number; qty: number; taxable: number; cost: number }
interface LotInfo { barcode: string; section: string; product: string; brand: string; supplier: string; size: string | null; mrp: number; cost: number; qty: number; purchased: string; action_id: number | null }

/** A list of barcodes passed to SQL as one JSON parameter (`barcode IN (SELECT value FROM json_each(?))`). */
const codesParam = (codes: Iterable<string>) => JSON.stringify([...codes]);
const LOT_COLS = "barcode, section, product, brand, supplier, size, mrp, cost, qty, purchased, action_id";
const KEY = "l.section || '|' || l.product || '|' || l.brand || '|' || l.supplier";

const isCut = (from: number, to: number) => to > 0 && from - to >= RETAG.minCutRs && to <= from * (1 - RETAG.minCut);

/** Months that have any sales lines, to tell a real gap in stock from a month whose sales were never uploaded. */
function salesMonths(orgId: number) {
  return new Set(all<{ m: string }>("SELECT DISTINCT substr(day,1,7) m FROM sales_lines WHERE org_id=?", orgId).map((r) => r.m));
}
function monthsBetween(a: string, b: string) {
  const out: string[] = []; let y = +a.slice(0, 4), m = +a.slice(5, 7);
  const end = b.slice(0, 7);
  for (let i = 0; i < 60; i++) { const k = `${y}-${String(m).padStart(2, "0")}`; out.push(k); if (k >= end) break; m++; if (m > 12) { m = 1; y++; } }
  return out;
}

export interface Missing { barcode: string; section: string; product: string; brand: string; supplier: string; units: number; cost: number; from: string; to: string }

/**
 * New-tag retags (and stock that left without a sale), from each pair of consecutive stock reports.
 * A pair is used only when sales for every month between them are held, otherwise unsold-looking stock may just be unuploaded sales.
 * Item kinds are read once from `lots` (as small numbers), then each stock report is read on its own.
 */
export function newTagRetags(orgId: number) {
  const snaps = all<{ snap: string }>("SELECT DISTINCT snap FROM stock_lots WHERE org_id=? ORDER BY snap", orgId).map((r) => r.snap);
  const months = salesMonths(orgId);
  const pairs: { oldB: string; newB: string; since: string; on: string; units: number; likely: boolean }[] = [];
  const missing: Missing[] = [];
  let skipped = 0;
  if (snaps.length < 2) return { pairs, missing, skipped, snaps: snaps.length };
  const kinds: string[] = [], kindIdx = new Map<string, number>(), lotKind = new Map<string, { k: number; purchased: string }>();
  for (const r of db.prepare(`SELECT barcode, ${KEY} k, purchased FROM lots l WHERE org_id=?`).iterate(orgId) as Iterable<{ barcode: string; k: string; purchased: string }>) {
    let i = kindIdx.get(r.k); if (i === undefined) { i = kinds.length; kinds.push(r.k); kindIdx.set(r.k, i); }
    lotKind.set(r.barcode, { k: i, purchased: r.purchased });
  }
  type Row = { qty: number; mrp: number; cost: number };
  const snapAt = (s: string) => { const m = new Map<string, Row>(); for (const r of db.prepare("SELECT barcode, qty, mrp, cost FROM stock_lots WHERE org_id=? AND snap=?").iterate(orgId, s) as Iterable<Row & { barcode: string }>) m.set(r.barcode, { qty: r.qty, mrp: r.mrp, cost: r.cost }); return m; };
  // Real exports showed half the lots missing from one stock report reappear in a later one or sell later (moved between floors or
  // branches, or left off that report), so a lot counts as gone only if no later report lists it and it never sells again.
  const lastSnap = new Map<string, string>(), lastSale = new Map<string, string>();
  for (const r of db.prepare("SELECT barcode, MAX(snap) s FROM stock_lots WHERE org_id=? GROUP BY barcode").iterate(orgId) as Iterable<{ barcode: string; s: string }>) lastSnap.set(r.barcode, r.s);
  for (const r of db.prepare("SELECT barcode, MAX(day) d FROM sales_lines WHERE org_id=? GROUP BY barcode").iterate(orgId) as Iterable<{ barcode: string; d: string }>) lastSale.set(r.barcode, r.d);
  const latest = snaps[snaps.length - 1];
  let prev = snapAt(snaps[0]);
  for (let i = 1; i < snaps.length; i++) {
    const s0 = snaps[i - 1], s1 = snaps[i], cur = snapAt(s1);
    const covered = monthsBetween(addDays(s0, 1), s1).every((m) => months.has(m));
    if (!covered) { skipped++; prev = cur; continue; }
    const sold = new Map(all<{ barcode: string; q: number; first: string; mrp: number; cost: number }>("SELECT barcode, SUM(qty) q, MIN(day) first, MIN(mrp) mrp, MAX(cost) cost FROM sales_lines WHERE org_id=? AND day>? AND day<=? GROUP BY barcode", orgId, s0, s1).map((r) => [r.barcode, r]));
    // stock that left without a sale
    const gone: { b: string; loss: number; mrp: number; cost: number; key: number }[] = [];
    for (const [b, r] of prev) {
      const loss = r.qty - Math.max(0, sold.get(b)?.q ?? 0) - (cur.get(b)?.qty ?? 0), lk = lotKind.get(b);
      if (loss < 0.999 || !lk || (lastSnap.get(b) ?? "") > s1 || (lastSale.get(b) ?? "") > s1) continue;
      gone.push({ b, loss, mrp: r.mrp, cost: r.cost, key: lk.k });
    }
    if (!gone.length) { prev = cur; continue; }
    // barcodes first seen in this window (in this stock report or sold in it, not in the earlier report), for the same kinds of item only
    const keys = new Set(gone.map((g) => g.key));
    const fresh = new Map<number, { b: string; mrp: number; cost: number; units: number; first: string; purchased: string }[]>();
    const add = (b: string, mrp: number, cost: number, units: number, first: string) => {
      const lk = lotKind.get(b); if (!lk || prev.has(b) || !keys.has(lk.k)) return;
      const a = fresh.get(lk.k), x = { b, mrp, cost, units, first, purchased: lk.purchased }; if (a) a.push(x); else fresh.set(lk.k, [x]);
    };
    for (const [b, r] of cur) add(b, r.mrp, r.cost, r.qty + Math.max(0, sold.get(b)?.q ?? 0), sold.get(b)?.first ?? s1);
    for (const [b, r] of sold) if (!cur.has(b)) add(b, r.mrp, r.cost, Math.max(0, r.q), r.first);
    // a barcode that sold before the earlier report is not new, even if it was out of stock then
    const candidates = [...fresh.values()].flat().map((x) => x.b);
    const soldBefore = new Set(candidates.length ? all<{ barcode: string }>("SELECT j.value barcode FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM sales_lines s INDEXED BY sales_org_barcode WHERE s.org_id=? AND s.barcode=j.value AND s.day<=?)", codesParam(candidates), orgId, s0).map((r) => r.barcode) : []);
    const used = new Set<string>();
    for (const g of gone.sort((a, b) => b.loss * b.cost - a.loss * a.cost)) {
      const c = (fresh.get(g.key) ?? []).filter((n) => !used.has(n.b) && !soldBefore.has(n.b) && Math.abs(n.cost - g.cost) <= g.cost * RETAG.costMatch && isCut(g.mrp, n.mrp))
        .sort((a, b) => Math.abs(a.cost - g.cost) - Math.abs(b.cost - g.cost) || Math.abs(a.units - g.loss) - Math.abs(b.units - g.loss))[0];
      if (c) {
        used.add(c.b);
        pairs.push({ oldB: g.b, newB: c.b, since: s0, on: c.first < s1 ? c.first : s1, units: Math.min(g.loss, c.units), likely: c.purchased <= s0 });
      } else if (s1 < latest) {   // missing from the latest report alone is not yet confirmed: the next report may list it again
        const [section, product, brand, supplier] = kinds[g.key].split("|");
        missing.push({ barcode: g.b, section, product, brand, supplier, units: g.loss, cost: g.loss * g.cost, from: s0, to: s1 });
      }
    }
    prev = cur;
  }
  return { pairs, missing, skipped, snaps: snaps.length };
}

/** Results are kept until the company's data changes (an import, a clearance action, a new retag rule, a supplier group or check), so a second view or the download is instant. */
const memo = new Map<string, { v: string; value: unknown }>();
export function cached<T>(orgId: number, name: string, f: () => T, o: { tags?: boolean } = {}): T {
  // supplier tags (groups, brand choices, checks) are part of the key unless the result does not depend on them (o.tags false)
  const v = JSON.stringify(one(`SELECT (SELECT COALESCE(MAX(id),0) || '-' || COALESCE(MAX(finished_at),0) FROM imports WHERE org_id=?) i, (SELECT COALESCE(MAX(id),0) FROM clearance_actions WHERE org_id=?) c, (SELECT group_concat(key || '=' || value) FROM org_settings WHERE org_id=?) s, (SELECT COUNT(*) FROM stock_snapshots WHERE org_id=?) n${o.tags === false ? ", ? t" : ", (SELECT group_concat(kind || name || '=' || value, ';') FROM supplier_tags WHERE org_id=?) t"}`, orgId, orgId, orgId, orgId, o.tags === false ? 0 : orgId));
  const k = `${orgId}:${name}`, hit = memo.get(k);
  if (hit && hit.v === v) return hit.value as T;
  const value = f(); memo.set(k, { v, value }); return value;
}

export function findRetags(orgId: number) {
  const asOf = dataDate(orgId), stock = hasStock(orgId), after = retagAfter(orgId);
  const through = one<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)?.d ?? asOf;

  // 1. same-tag cuts: barcodes whose sale rate dropped between dated stock reports. Not from bills: a real Quanto sales export carries
  //    each barcode's sale rate as at the export, not on the bill date (it matched the latest stock report on every barcode), so a
  //    bill's SALE RATE says nothing about when a price changed. What a customer actually paid is the bill's value.
  const cand = all<{ barcode: string }>(`SELECT barcode FROM stock_lots WHERE org_id=?
    GROUP BY barcode HAVING MAX(mrp) - MIN(mrp) >= ? AND MIN(mrp) <= MAX(mrp) * ?`, orgId, RETAG.minCutRs, 1 - RETAG.minCut).map((r) => r.barcode);
  // 2. new-tag retags, from consecutive stock reports
  const nt = stock ? newTagRetags(orgId) : { pairs: [], missing: [], skipped: 0, snaps: 0 };

  // full history of only the barcodes involved
  const codes = codesParam(new Set([...cand, ...nt.pairs.flatMap((p) => [p.oldB, p.newB])]));
  const lots = new Map(all<LotInfo>(`SELECT ${LOT_COLS} FROM lots WHERE org_id=? AND barcode IN (SELECT value FROM json_each(?))`, orgId, codes).map((l) => [l.barcode, l]));
  const sales = all<SaleAgg & { barcode: string }>(`SELECT barcode, day, mrp, SUM(qty) qty, SUM(taxable) taxable, SUM(qty*cost) cost FROM sales_lines
    WHERE org_id=? AND barcode IN (SELECT value FROM json_each(?)) GROUP BY barcode, day, mrp ORDER BY barcode, day`, orgId, codes);
  const stockObs = all<{ barcode: string; snap: string; qty: number; mrp: number }>("SELECT barcode, snap, qty, mrp FROM stock_lots WHERE org_id=? AND barcode IN (SELECT value FROM json_each(?)) ORDER BY barcode, snap", orgId, codes);
  const salesOf = new Map<string, SaleAgg[]>(); for (const r of sales) { const a = salesOf.get(r.barcode); if (a) a.push(r); else salesOf.set(r.barcode, [r]); }
  const stockOf = new Map<string, { snap: string; qty: number; mrp: number }[]>(); for (const r of stockObs) { const a = stockOf.get(r.barcode); if (a) a.push(r); else stockOf.set(r.barcode, [r]); }

  const out: Retag[] = [];
  const build = (o: { how: "same" | "new"; barcode: string; oldBarcode: string | null; likely: boolean; oldPrice: number; newPrice: number; since: string; on: string; basis: "bill" | "stock"; until?: string; qtyHint?: number }) => {
    const l = lots.get(o.barcode) ?? lots.get(o.oldBarcode ?? ""); if (!l) return;
    const old = lots.get(o.oldBarcode ?? o.barcode) ?? l;
    const purchased = old.purchased < l.purchased ? old.purchased : l.purchased;
    const before = salesOf.get(old.barcode) ?? [];
    // sales are split by date only (a bill's SALE RATE is today's price, see above): before the new price was seen, and from then on
    const lastBefore = before.filter((s) => s.qty > 0 && s.day < o.on).at(-1)?.day;
    const soldBefore30 = before.filter((s) => s.day < o.on && s.day >= addDays(o.on, -30)).reduce((a, s) => a + s.qty, 0);
    const atNew = (salesOf.get(o.barcode) ?? []).filter((s) => s.day >= o.on && (!o.until || s.day < o.until));
    // net of returns, never below zero (a return of a piece sold earlier showed as "-2 sold" on real data)
    const within = (w: number) => (days(o.on, through) >= w ? Math.max(0, atNew.filter((s) => days(o.on, s.day) < w).reduce((a, s) => a + s.qty, 0)) : null);
    const in30 = atNew.filter((s) => days(o.on, s.day) < 30);
    // pieces at the new price: stock at the first report on or after the cut, plus what sold at the new price before it
    const snapAfter = (stockOf.get(o.barcode) ?? []).find((s) => s.snap >= o.on && s.mrp <= o.newPrice * 1.001);
    const soldAll = atNew.reduce((a, s) => a + s.qty, 0);
    const qty = snapAfter ? snapAfter.qty + atNew.filter((s) => s.day <= snapAfter.snap).reduce((a, s) => a + s.qty, 0) : Math.max(soldAll, o.qtyHint ?? 0);
    const floor = floorPrice(l.cost), cut = 1 - o.newPrice / o.oldPrice;
    const planned = l.action_id !== null || old.action_id !== null;
    const r: Retag = {
      id: `${o.barcode}@${o.on}`, how: o.how, barcode: o.barcode, oldBarcode: o.oldBarcode, likely: o.likely,
      section: l.section, product: l.product, brand: l.brand, supplier: l.supplier, size: l.size,
      oldPrice: o.oldPrice, newPrice: o.newPrice, cut, cost: l.cost, floor, since: o.since, on: o.on, basis: o.basis,
      purchased, ageAt: Math.max(0, days(purchased, o.on)), idleAt: Math.max(0, days(lastBefore ?? purchased, o.on)), soldBefore30,
      qty, qtyKnown: !!snapAfter, sold7: within(7), sold30: within(30),
      cash30: in30.reduce((a, s) => a + s.taxable, 0), costSold30: in30.reduce((a, s) => a + s.cost, 0),
      givenAway: atNew.reduce((a, s) => a + s.qty, 0) * Math.max(0, o.oldPrice - o.newPrice) / (1 + GST),
      soldBelowCost: atNew.filter((s) => s.qty > 0 && s.taxable / s.qty < s.cost / s.qty - 0.5).reduce((a, s) => a + s.qty, 0),
      planned, flags: [], level: "ok",
    };
    const f = r.flags;
    if (o.newPrice < floor) f.push("below-cost");
    if (o.basis === "bill" && days(o.since, o.on) <= RETAG.quickSale && (o.newPrice < floor || cut > RETAG.deepCut || r.ageAt < after)) f.push("quick-sale");
    if (r.ageAt < after) f.push("early");
    if (lastBefore && days(lastBefore, o.on) <= RETAG.stillSelling) f.push("still-selling");
    if (cut > RETAG.deepCut && !planned) f.push("deep");
    if (o.how === "new") f.push("inferred");
    r.level = f.some((x) => FLAGS[x].level === "red") ? "red" : f.some((x) => FLAGS[x].level === "amber") ? "amber" : "ok";
    out.push(r);
  };

  for (const b of cand) {
    const obs: Obs[] = (stockOf.get(b) ?? []).map((s) => ({ day: s.snap, mrp: s.mrp, src: "stock" as const }));
    if (obs.length < 2) continue;
    let price = obs[0].mrp, lastAt = obs[0].day;
    const cuts: { since: string; on: string; from: number; to: number; basis: "bill" | "stock" }[] = [];
    for (const x of obs.slice(1)) {
      if (isCut(price, x.mrp)) { cuts.push({ since: lastAt, on: x.day, from: price, to: x.mrp, basis: x.src }); price = x.mrp; lastAt = x.day; }
      else if (Math.abs(x.mrp - price) < RETAG.minCutRs || x.mrp > price) { if (x.mrp > price * (1 + RETAG.minCut)) price = x.mrp; lastAt = x.day; }
    }
    cuts.forEach((c, i) => build({ how: "same", barcode: b, oldBarcode: null, likely: true, oldPrice: c.from, newPrice: c.to, since: c.since, on: c.on, basis: c.basis, until: cuts[i + 1]?.on }));
  }
  for (const p of nt.pairs) {
    const o = lots.get(p.oldB), n = lots.get(p.newB); if (!o || !n) continue;
    const oldPrice = (stockOf.get(p.oldB) ?? []).filter((s) => s.snap <= p.since).at(-1)?.mrp ?? o.mrp;
    build({ how: "new", barcode: p.newB, oldBarcode: p.oldB, likely: p.likely, oldPrice, newPrice: n.mrp, since: p.since, on: p.on, basis: (salesOf.get(p.newB) ?? []).some((s) => s.day === p.on) ? "bill" : "stock", qtyHint: p.units });
  }
  // the same item cut more than once
  const per = new Map<string, number>(); for (const r of out) { const k = r.oldBarcode ?? r.barcode; per.set(k, (per.get(k) ?? 0) + 1); }
  for (const r of out) if ((per.get(r.oldBarcode ?? r.barcode) ?? 0) > 1 && !r.flags.includes("again")) { r.flags.push("again"); if (r.level === "ok") r.level = "amber"; }
  out.sort((a, b) => (a.on < b.on ? 1 : a.on > b.on ? -1 : 0));
  return { list: out, missing: nt.missing.sort((a, b) => b.cost - a.cost), skippedPairs: nt.skipped, snaps: nt.snaps, asOf, through, stock, after };
}

/** Lots due for a retag under the agreed rule, and those that should be left alone. Needs a stock report. */
export function dueForRetag(orgId: number, after = retagAfter(orgId), asOf = dataDate(orgId)) {
  const lots = all<LotInfo & { last_sale: string | null; tier: number }>("SELECT barcode, section, product, brand, supplier, size, mrp, cost, qty, purchased, action_id, last_sale, tier FROM lots WHERE org_id=? AND qty>0", orgId);
  const due: (LotInfo & { age: number; idle: number; price: number; floor: number; atFloor: boolean; value: number })[] = [];
  let young = 0, youngValue = 0, selling = 0, sellingValue = 0, inPlan = 0, inPlanValue = 0;
  for (const l of lots) {
    const age = days(l.purchased, asOf), idle = days(l.last_sale ?? l.purchased, asOf), value = l.qty * l.cost;
    if (l.tier > 0) { inPlan++; inPlanValue += value; continue; }
    if (age < after) { young++; youngValue += value; continue; }
    if (idle < RETAG.stillSelling) { selling++; sellingValue += value; continue; }
    if (idle < after) continue;
    const floor = floorPrice(l.cost), target = Math.round(l.mrp * (1 - LADDER.d1));
    due.push({ ...l, age, idle, floor, price: Math.max(target, floor), atFloor: target < floor, value });
  }
  due.sort((a, b) => b.value - a.value);
  const bySection = new Map<string, { section: string; lots: number; units: number; value: number }>();
  for (const d of due) { const s = bySection.get(d.section) ?? { section: d.section, lots: 0, units: 0, value: 0 }; s.lots++; s.units += d.qty; s.value += d.value; bySection.set(d.section, s); }
  return { due, sections: [...bySection.values()].sort((a, b) => b.value - a.value), hold: { young, youngValue, selling, sellingValue, inPlan, inPlanValue }, after, asOf,
    total: { lots: due.length, units: due.reduce((a, d) => a + d.qty, 0), value: due.reduce((a, d) => a + d.value, 0) } };
}

export interface Group { name: string; retags: number; pieces: number; givenAway: number; red: number; amber: number; sold30: number; window30: number; lots: number; rate: number }

/** Who and what gets retagged most, and what it costs. */
export function retagPatterns(orgId: number, list: Retag[]) {
  const lotCount = (col: string) => new Map(all<{ k: string; n: number }>(`SELECT ${col} k, COUNT(*) n FROM lots WHERE org_id=? GROUP BY ${col}`, orgId).map((r) => [r.k, r.n]));
  const group = (key: (r: Retag) => string, counts?: Map<string, number>) => {
    const m = new Map<string, Group>();
    for (const r of list) {
      const k = key(r); const g = m.get(k) ?? { name: k, retags: 0, pieces: 0, givenAway: 0, red: 0, amber: 0, sold30: 0, window30: 0, lots: counts?.get(k) ?? 0, rate: 0 };
      g.retags++; g.pieces += r.qty; g.givenAway += r.givenAway; if (r.level === "red") g.red++; if (r.level === "amber") g.amber++;
      if (r.sold30 !== null) { g.sold30 += r.sold30; g.window30 += r.qty; }
      m.set(k, g);
    }
    for (const g of m.values()) g.rate = g.lots ? g.retags / g.lots : 0;
    return [...m.values()].sort((a, b) => b.givenAway - a.givenAway || b.retags - a.retags);
  };
  return {
    supplier: group((r) => r.supplier, lotCount("supplier")), brand: group((r) => r.brand, lotCount("brand")), section: group((r) => r.section, lotCount("section")),
    month: group((r) => r.on.slice(0, 7)).sort((a, b) => (a.name < b.name ? 1 : -1)),
  };
}

/** Headline figures for the page and the workbook. */
export function retagSummary(list: Retag[]) {
  const full = list.filter((r) => r.sold30 !== null && r.qty > 0);
  const soldShare = full.reduce((a, r) => a + r.qty, 0) ? full.reduce((a, r) => a + Math.min(r.sold30!, r.qty), 0) / full.reduce((a, r) => a + r.qty, 0) : null;
  const w7 = list.filter((r) => r.sold7 !== null && r.qty > 0);
  const sold7Share = w7.reduce((a, r) => a + r.qty, 0) ? w7.reduce((a, r) => a + Math.min(r.sold7!, r.qty), 0) / w7.reduce((a, r) => a + r.qty, 0) : null;
  return {
    count: list.length, pieces: list.reduce((a, r) => a + r.qty, 0), givenAway: list.reduce((a, r) => a + r.givenAway, 0),
    red: list.filter((r) => r.level === "red").length, amber: list.filter((r) => r.level === "amber").length,
    belowCost: list.filter((r) => r.flags.includes("below-cost")).length, early: list.filter((r) => r.flags.includes("early")).length,
    inferred: list.filter((r) => r.how === "new").length, planned: list.filter((r) => r.planned).length,
    soldShare, sold7Share, noSale30: full.filter((r) => r.sold30 === 0).length, judged30: full.length,
  };
}
