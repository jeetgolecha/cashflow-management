/**
 * Bundles and campaigns for slow stock, from what customers already buy together on one bill.
 *
 * A bundle pairs an item that is not selling (stock idle for the agreed number of days) with an item it is often bought with,
 * so the slow piece rides on a purchase the customer was making anyway. "Often" means on at least `RETAG.minBundleBills`
 * bills and at least `RETAG.minBundleLift` times more often than chance. Needs BILL NO in the sales report.
 * Campaigns to customers need the customer on each bill, which the Quanto sales report does not carry; until it does,
 * the campaign brief says what to promote, when it sells, at what price, and with what.
 */
import { all, db, one } from "./db.ts";
import { dataDate, hasStock } from "./reports.ts";
import { floorPrice, LADDER } from "./clearance.ts";
import { RETAG, retagAfter } from "./retag.ts";

const DAY = 864e5;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const itemName = (k: string) => { const [sec, prod] = k.split("|"); return `${prod} (${sec.toLowerCase()})`; };

export interface Slow { key: string; lots: number; pieces: number; value: number; maxOff: number }
export interface Bundle { slow: Slow; partner: string; together: number; partnerBills: number; share: number; lift: number; off: number; capped: boolean }
export interface Brief { slow: Slow; months: string[]; band: [number, number] | null; partners: string[] }

export function bundlesAndCampaigns(orgId: number) {
  const asOf = dataDate(orgId), stock = hasStock(orgId), after = retagAfter(orgId);
  const through = one<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)?.d ?? asOf;
  const from = addDays(through, -365);
  const billed = one<{ n: number; b: number }>("SELECT COUNT(*) n, COUNT(bill) b FROM sales_lines WHERE org_id=? AND day>?", orgId, from) ?? { n: 0, b: 0 };
  const hasBills = billed.n > 0 && billed.b / billed.n >= 0.8;

  // One streamed pass over the last 12 months of bills (sorted by day and bill, so each bill is complete before the next starts):
  // how many bills had each kind of item, how many had each pair, and when and at what price each kind sold.
  const kindOf = new Map<string, number>(), kinds: string[] = [], kindIdx = new Map<string, number>();
  for (const r of db.prepare("SELECT barcode, section || '|' || product k FROM lots WHERE org_id=?").iterate(orgId) as Iterable<{ barcode: string; k: string }>) {
    let i = kindIdx.get(r.k); if (i === undefined) { i = kinds.length; kinds.push(r.k); kindIdx.set(r.k, i); }
    kindOf.set(r.barcode, i);
  }
  const single = new Map<number, number>(), pair = new Map<number, number>(), byMonth = new Map<number, number[]>(), byRate = new Map<number, Map<number, number>>();
  let n = 0, multi = 0, curBill = "", cur = new Set<number>();
  const flush = () => {
    if (!cur.size) return; n++;
    for (const k of cur) single.set(k, (single.get(k) ?? 0) + 1);
    if (cur.size > 1) { multi++; const u = [...cur].sort((x, y) => x - y); for (let i = 0; i < u.length; i++) for (let j = i + 1; j < u.length; j++) { const p = u[i] * 1e6 + u[j]; pair.set(p, (pair.get(p) ?? 0) + 1); } }
    cur = new Set();
  };
  {
    for (const r of db.prepare("SELECT bill, day, barcode, qty, value FROM sales_lines WHERE org_id=? AND day>? AND qty>0 ORDER BY day, bill").iterate(orgId, from) as Iterable<{ bill: string | null; day: string; barcode: string; qty: number; value: number }>) {
      const k = kindOf.get(r.barcode); if (k === undefined) continue;
      // what the customer paid a piece, not SALE RATE (a sales export carries today's rate, not the bill day's). Free gifts handed out
      // with a purchase (steel bowls, scheme vouchers at ₹0-1 in a real export) are not something the customer chose: leave them out.
      const paid = r.value / r.qty; if (paid < RETAG.minBundleRate) continue;
      const id = (r.bill ?? "") + "@" + r.day; if (id !== curBill) { flush(); curBill = id; }
      if (hasBills && r.bill) cur.add(k);
      const m = byMonth.get(k) ?? new Array(12).fill(0); m[+r.day.slice(5, 7) - 1] += r.qty; byMonth.set(k, m);
      { const rr = byRate.get(k) ?? new Map<number, number>(), p = Math.round(paid); rr.set(p, (rr.get(p) ?? 0) + r.qty); byRate.set(k, rr); }
    }
    flush();
  }
  const idx = (k: string) => kindIdx.get(k) ?? -1;
  const togetherList = [...pair.entries()].map(([p, c]) => { const a = Math.floor(p / 1e6), b = p % 1e6; return { a: kinds[a], b: kinds[b], together: c, lift: n ? (c * n) / ((single.get(a) ?? 1) * (single.get(b) ?? 1)) : 0 }; })
    .filter((x) => x.together >= RETAG.minBundleBills && x.lift >= RETAG.minBundleLift).sort((x, y) => y.together * y.lift - x.together * x.lift);

  // slow stock by item kind: in stock, held at least the agreed days, no sale for the agreed days
  const slow: Slow[] = [];
  if (stock) {
    const m = new Map<string, Slow & { mrp: number; floorSum: number }>();
    for (const l of all<{ section: string; product: string; qty: number; cost: number; mrp: number; purchased: string; last_sale: string | null }>(
      "SELECT section, product, qty, cost, mrp, purchased, last_sale FROM lots WHERE org_id=? AND qty>0", orgId)) {
      if (days(l.purchased, asOf) < after || days(l.last_sale ?? l.purchased, asOf) < after) continue;
      const k = l.section + "|" + l.product, s = m.get(k) ?? { key: k, lots: 0, pieces: 0, value: 0, maxOff: 0, mrp: 0, floorSum: 0 };
      s.lots++; s.pieces += l.qty; s.value += l.qty * l.cost; s.mrp += l.qty * l.mrp; s.floorSum += l.qty * floorPrice(l.cost); m.set(k, s);
    }
    for (const s of m.values()) slow.push({ key: s.key, lots: s.lots, pieces: s.pieces, value: s.value, maxOff: s.mrp ? Math.max(0, 1 - s.floorSum / s.mrp) : 0 });
    slow.sort((a, b) => b.value - a.value);
  }

  const bundles: Bundle[] = [];
  for (const s of slow.slice(0, 25)) {
    const best = togetherList.filter((x) => (x.a === s.key || x.b === s.key)).map((x) => ({ partner: x.a === s.key ? x.b : x.a, together: x.together, lift: x.lift }))
      .filter((x) => !slow.some((o) => o.key === x.partner && o.value > s.value)).sort((x, y) => y.together * y.lift - x.together * x.lift)[0];
    if (!best) continue;
    const partnerBills = single.get(idx(best.partner)) ?? 0, share = partnerBills ? best.together / partnerBills : 0;
    if (share < RETAG.minBundleShare) continue;          // too rare alongside its partner to be worth a standing offer
    const floorOff = Math.floor(s.maxOff * 100) / 100;
    bundles.push({ slow: s, partner: best.partner, together: best.together, partnerBills, share, lift: best.lift, off: Math.min(LADDER.d2, floorOff), capped: floorOff < LADDER.d2 });
  }

  // campaign brief: when each slow kind sells, at what price, and with what
  const briefs: Brief[] = [];
  const top = slow.slice(0, 12);
  for (const s of top) {
    const k = idx(s.key), ms = byMonth.get(k) ?? new Array(12).fill(0), tot = ms.reduce((a, x) => a + x, 0);
    const best = ms.map((q, m) => ({ q, m })).filter((x) => tot && x.q / tot >= 1.3 / 12).sort((a, b) => b.q - a.q).slice(0, 2).map((x) => MONTHS[x.m]);
    const rs = [...(byRate.get(k) ?? new Map<number, number>()).entries()].sort((a, b) => a[0] - b[0]), rq = rs.reduce((a, x) => a + x[1], 0);
    const at = (p: number) => { let c = 0; for (const [r, q] of rs) { c += q; if (c >= p * rq) return r; } return rs.at(-1)?.[0] ?? 0; };
    const partners = togetherList.filter((x) => x.a === s.key || x.b === s.key).slice(0, 3).map((x) => itemName(x.a === s.key ? x.b : x.a));
    briefs.push({ slow: s, months: best, band: rq >= 10 ? [Math.round(at(0.2)), Math.round(at(0.8))] : null, partners });
  }
  return { hasBills, stock, after, asOf, bills: n, multiShare: n ? multi / n : 0, together: togetherList.slice(0, 20), bundles, briefs, slow };
}
