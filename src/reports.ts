/**
 * Reports built from imported Quanto data: overview, supplier/brand/section scorecards, and next-cycle buy plan.
 * Everything is computed from the client's own history; nothing is hard-coded to one client.
 */
import { all, one } from "./db.ts";

const DAY = 864e5;
const days = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

/** The "today" for a company's reports: the date of its newest stock file (ages are measured from there). */
export function dataDate(orgId: number): string {
  const s = one<{ d: string | null }>("SELECT MAX(snap) d FROM stock_snapshots WHERE org_id=?", orgId)?.d;
  if (s) return s;
  const t = one<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)?.d;
  return t ?? new Date().toISOString().slice(0, 10);
}
/** The stock report is much older than the latest sales: whatever was bought since is not counted as stock. */
export function staleStock(orgId: number) {
  const s = one<{ d: string | null }>("SELECT MAX(snap) d FROM stock_snapshots WHERE org_id=?", orgId)?.d, t = one<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)?.d;
  if (!s || !t) return null;
  const days = Math.round((Date.parse(t) - Date.parse(s)) / 864e5);
  return days > 10 ? { stockDate: s, salesTo: t, days } : null;
}
export const hasStock = (orgId: number) => (one<{ n: number }>("SELECT COUNT(*) n FROM stock_snapshots WHERE org_id=?", orgId)?.n ?? 0) > 0;
export function dataSpan(orgId: number) {
  const r = one<{ a: string | null; b: string | null; n: number }>("SELECT MIN(day) a, MAX(day) b, COUNT(*) n FROM sales_lines WHERE org_id=?", orgId);
  const s = one<{ n: number; d: string | null }>("SELECT COUNT(*) n, MAX(snap) d FROM stock_snapshots WHERE org_id=?", orgId);
  return { salesFrom: r?.a ?? null, salesTo: r?.b ?? null, salesLines: r?.n ?? 0, stockFiles: s?.n ?? 0, stockDate: s?.d ?? null };
}

// ---- Overview ---------------------------------------------------------------------------------------------

/** A month is partial if the data starts after its 1st or ends before its last day. */
function isPartial(month: string, from: string | null, to: string) {
  const first = month + "-01", last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10);
  return (from !== null && month === from.slice(0, 7) && from > first) || (month === to.slice(0, 7) && to < last);
}

export const AGE_BUCKETS = ["0-60 days", "61-120", "121-180", "181-365", "Over 1 year"] as const;
const bucketOf = (age: number) => (age <= 60 ? 0 : age <= 120 ? 1 : age <= 180 ? 2 : age <= 365 ? 3 : 4);

export function overview(orgId: number) {
  const asOf = dataDate(orgId), span = dataSpan(orgId);
  const lots = all<{ section: string; qty: number; cost: number; purchased: string; last_sale: string | null }>(
    "SELECT section, qty, cost, purchased, last_sale FROM lots WHERE org_id=? AND qty>0", orgId);
  const ages = AGE_BUCKETS.map((b) => ({ bucket: b, cost: 0 }));
  const sec = new Map<string, { section: string; stock: number; aged: number; stuck: number }>();
  let stock = 0, units = 0, aged = 0, stuck = 0;
  for (const l of lots) {
    const v = l.qty * l.cost, age = days(l.purchased, asOf), isAged = age > 180;
    const isStuck = isAged && (!l.last_sale || days(l.last_sale, asOf) > 90);
    stock += v; units += l.qty; ages[bucketOf(age)].cost += v;
    if (isAged) aged += v; if (isStuck) stuck += v;
    const s = sec.get(l.section) ?? { section: l.section, stock: 0, aged: 0, stuck: 0 };
    s.stock += v; if (isAged) s.aged += v; if (isStuck) s.stuck += v; sec.set(l.section, s);
  }
  const through = span.salesTo ?? asOf;
  const cogs90 = one<{ c: number | null }>("SELECT SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? AND day<=?", orgId, addDays(through, -90), through)?.c ?? 0;
  const cogsBySec = new Map(all<{ section: string; c: number }>("SELECT section, SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? AND day<=? GROUP BY section", orgId, addDays(through, -90), through).map((r) => [r.section, r.c]));
  const gmBySec = new Map(all<{ section: string; t: number; c: number }>("SELECT section, SUM(taxable) t, SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? GROUP BY section", orgId, addDays(through, -365)).map((r) => [r.section, r]));
  const months = all<{ m: string; net: number; cogs: number; val: number; mrp: number; d1: string; d2: string }>(
    `SELECT strftime('%Y-%m', day) m, SUM(taxable) net, SUM(qty*cost) cogs, SUM(value) val, SUM(qty*mrp) mrp, MIN(day) d1, MAX(day) d2
     FROM sales_lines WHERE org_id=? GROUP BY m ORDER BY m`, orgId).map((r) => ({
    month: r.m, net: r.net, cogs: r.cogs, gm: r.net > 0 ? (r.net - r.cogs) / r.net : 0, disc: r.mrp > 0 ? 1 - r.val / r.mrp : 0,
    partial: isPartial(r.m, span.salesFrom, through) }));
  // How old the lots were when they sold (needs sales only): fresh lots selling is the healthy pattern.
  const SALE_AGES = ["Under 30 days", "31-60 days", "61-180 days", "Over 180 days"];
  const ageRows = all<{ b: number; t: number; v: number; m: number }>(
    `SELECT CASE WHEN d<=30 THEN 0 WHEN d<=60 THEN 1 WHEN d<=180 THEN 2 ELSE 3 END b, SUM(taxable) t, SUM(value) v, SUM(mrp*qty) m FROM
       (SELECT s.taxable, s.value, s.mrp, s.qty, julianday(s.day)-julianday(l.purchased) d FROM sales_lines s JOIN lots l ON l.org_id=s.org_id AND l.barcode=s.barcode
        WHERE s.org_id=? AND s.day>? AND s.day<=? AND s.qty>0) GROUP BY b`, orgId, addDays(through, -90), through);
  const net90 = ageRows.reduce((a, r) => a + r.t, 0), val90 = ageRows.reduce((a, r) => a + r.v, 0), mrp90 = ageRows.reduce((a, r) => a + r.m, 0);
  const salesAge = SALE_AGES.map((bucket, i) => ({ bucket, sales: ageRows.find((r) => r.b === i)?.t ?? 0 }));
  const lastFull = [...months].reverse().find((m) => !m.partial) ?? null;
  const last12 = months.slice(-12);
  const net12 = last12.reduce((a, m) => a + m.net, 0), cogs12 = last12.reduce((a, m) => a + m.cogs, 0);
  const trend = all<{ snap: string; cost: number; aged_cost: number }>("SELECT snap, cost, aged_cost FROM stock_snapshots WHERE org_id=? ORDER BY snap", orgId);
  return {
    asOf, span, through, hasStock: hasStock(orgId), salesAge, lastFull,
    sales90: { net: net90, fresh: net90 > 0 ? ((salesAge[0].sales + salesAge[1].sales) / net90) : 0, aged: net90 > 0 ? salesAge[3].sales / net90 : 0, discount: mrp90 > 0 ? 1 - val90 / mrp90 : 0 },
    kpi: { stock, units, lots: lots.length, aged, stuck, cover: cogs90 > 0 ? stock / (cogs90 / 90) : null, gm12: net12 > 0 ? (net12 - cogs12) / net12 : null, net12, cogs90 },
    ages, months, trend,
    sections: [...sec.values()].map((s) => {
      const c = cogsBySec.get(s.section) ?? 0, g = gmBySec.get(s.section);
      return { ...s, cover: c > 0 ? s.stock / (c / 90) : null, gm: g && g.t > 0 ? (g.t - g.c) / g.t : null };
    }).sort((a, b) => b.stock - a.stock),
  };
}

// ---- Scorecards -------------------------------------------------------------------------------------------

interface LotStat { section: string; supplier: string; brand: string; mrp: number; cost: number; qty: number; purchased: string; last_sale: string | null; sold: number; s30: number; s60: number }

/** Every lot with how much of it sold in total, in its first 30 days and in its first 60 days. */
function lotStats(orgId: number): LotStat[] {
  return all<LotStat>(
    `WITH s AS (SELECT sl.barcode, SUM(sl.qty) sold,
        SUM(CASE WHEN julianday(sl.day)-julianday(l.purchased)<=30 THEN sl.qty ELSE 0 END) s30,
        SUM(CASE WHEN julianday(sl.day)-julianday(l.purchased)<=60 THEN sl.qty ELSE 0 END) s60
      FROM sales_lines sl JOIN lots l ON l.org_id=sl.org_id AND l.barcode=sl.barcode WHERE sl.org_id=? GROUP BY sl.barcode)
     SELECT l.section, l.supplier, l.brand, l.mrp, l.cost, l.qty, l.purchased, l.last_sale,
            COALESCE(s.sold,0) sold, COALESCE(s.s30,0) s30, COALESCE(s.s60,0) s60
     FROM lots l LEFT JOIN s ON s.barcode=l.barcode WHERE l.org_id=?`, orgId, orgId);
}

/** Lots bought early enough that their first 60 days have fully played out, and late enough that sales history covers them. */
function cohort(lots: LotStat[], asOf: string, firstSale: string | null, months = 12) {
  if (!firstSale) return [];
  const lo = addDays(asOf, -months * 30.4 | 0), hi = addDays(asOf, -60);
  return lots.filter((l) => l.purchased >= lo && l.purchased >= firstSale && l.purchased <= hi && Math.max(l.sold, 0) + l.qty > 0);
}
const acqOf = (l: LotStat) => Math.max(l.sold, 0) + l.qty;

export type Verdict = "Scale up" | "Hold" | "Cut back" | "Too little data";
const MIN_SPEND = 100_000, SHRINK = 50_000;

export function scorecards(orgId: number) {
  const asOf = dataDate(orgId), span = dataSpan(orgId), lots = lotStats(orgId), c = cohort(lots, asOf, span.salesFrom);
  const total = c.reduce((a, l) => a + acqOf(l) * l.cost, 0);
  const avg = total > 0 ? c.reduce((a, l) => a + Math.min(l.s60, acqOf(l)) * l.cost, 0) / total : 0;
  const stock = lots.filter((l) => l.qty > 0);
  const gmRows = (col: string) => new Map(all<{ k: string; t: number; c: number }>(`SELECT ${col} k, SUM(taxable) t, SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? GROUP BY ${col}`, orgId, addDays(span.salesTo ?? asOf, -365)).map((r) => [r.k, r]));
  const build = (dim: "supplier" | "brand" | "section") => {
    const gm = gmRows(dim), rows = new Map<string, { name: string; spend: number; st: number; lots: number; stock: number; trapped: number }>();
    const get = (k: string) => { let r = rows.get(k); if (!r) rows.set(k, (r = { name: k, spend: 0, st: 0, lots: 0, stock: 0, trapped: 0 })); return r; };
    for (const l of c) { const r = get(l[dim]), a = acqOf(l); r.spend += a * l.cost; r.st += Math.min(l.s60, a) * l.cost; r.lots++; }
    for (const l of stock) {
      const r = get(l[dim]), v = l.qty * l.cost; r.stock += v;
      if (days(l.purchased, asOf) > 180 && (!l.last_sale || days(l.last_sale, asOf) > 90)) r.trapped += v;
    }
    return [...rows.values()].map((r) => {
      const shr = (r.st + SHRINK * avg) / (r.spend + SHRINK), g = gm.get(r.name);
      const verdict: Verdict = r.spend < MIN_SPEND ? "Too little data" : shr >= avg + 0.08 ? "Scale up" : shr <= avg - 0.08 ? "Cut back" : "Hold";
      return { name: r.name, spend: r.spend, lots: r.lots, sellThrough: r.spend > 0 ? r.st / r.spend : null, stock: r.stock, trapped: r.trapped,
        gm: g && g.t > 0 ? (g.t - g.c) / g.t : null, verdict };
    }).filter((r) => r.spend > 0 || r.stock > 0).sort((a, b) => b.spend - a.spend);
  };
  return { asOf, avg, cohortSpend: total, cohortLots: c.length, supplier: build("supplier"), brand: build("brand"), section: build("section"), enough: c.length >= 200 };
}

// ---- Buy plan ---------------------------------------------------------------------------------------------

/**
 * Open-to-buy per section, the way retail buyers plan it:
 *     budget = sales expected next cycle + stock you want at the end of it - stock you can really sell today
 * with two safeguards learned from the retailer's own history:
 *   - stuck stock (old and not selling) is not counted as stock you can sell;
 *   - a minimum of fresh buying, because most of a fashion shop's sales come from recent lots.
 * Seasonality is NOT applied automatically until there are two full years of data; until then the page asks for an
 * adjustment, because festival dates move and a single prior year can mislead (a late Diwali looks like a quiet December).
 */
export const CYCLE_DAYS = 30;
const BANDS = [["Under ₹300", 0, 300], ["₹300-600", 300, 600], ["₹600-1,000", 600, 1000], ["₹1,000-2,000", 1000, 2000], ["₹2,000+", 2000, 1e9]] as const;
const bandOf = (mrp: number) => BANDS.findIndex(([, lo, hi]) => mrp >= lo && mrp < hi);

export interface Alloc { name: string; share: number; amount: number; note?: string }
export interface SectionPlan {
  section: string; action: "Buy" | "Hold" | "Trial only"; amount: number; units: number; reason: string;
  forecast: number; usableStock: number; targetStock: number; cover: number | null; freshFloor: number; otb: number;
  bands: Alloc[]; suppliers: Alloc[]; avoid: string[];
  brands: BrandAlloc[]; avoidBrands: string[];
}

/** One brand's slice of a section's budget. `range` is the sale-rate range that brand sells in within this section. */
export interface BrandAlloc { name: string; share: number; amount: number; units: number; supplier: string; range: [number, number] | null; verdict: Verdict }

export const DEFAULT_COVER = 75;
export function buyPlan(orgId: number, uplift = 0, coverDays = DEFAULT_COVER, season: (section: string) => number = () => 1) {
  const asOf = dataDate(orgId), span = dataSpan(orgId), through = span.salesTo ?? asOf;
  const lots = lotStats(orgId), coh = cohort(lots, asOf, span.salesFrom);
  const history = span.salesFrom ? days(span.salesFrom, through) : 0;
  const sc = scorecards(orgId);
  const supVerdict = new Map(sc.supplier.map((s) => [s.name, s]));
  const brandVerdict = new Map(sc.brand.map((s) => [s.name, s.verdict]));
  const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

  // how much of a new lot's value sells in its first 30 days
  const st30 = (ls: LotStat[]) => { const sp = ls.reduce((a, l) => a + acqOf(l) * l.cost, 0); return { sp, v: sp > 0 ? ls.reduce((a, l) => a + Math.min(l.s30, acqOf(l)) * l.cost, 0) / sp : 0 }; };
  const g30 = st30(coh), defaultS30 = g30.sp >= 500_000 ? clamp(g30.v, 0.15, 0.7) : 0.35;

  // fresh-lot floor: the client's usual share of monthly sales that comes from lots under 30 days old, halved
  const shares = all<{ m: string; f: number; t: number }>(
    `SELECT strftime('%Y-%m', sl.day) m, SUM(CASE WHEN julianday(sl.day)-julianday(l.purchased)<=30 THEN sl.qty*sl.cost ELSE 0 END) f, SUM(sl.qty*sl.cost) t
     FROM sales_lines sl JOIN lots l ON l.org_id=sl.org_id AND l.barcode=sl.barcode WHERE sl.org_id=? AND sl.day>? GROUP BY m`, orgId, addDays(through, -400))
    .filter((r) => r.t > 0 && r.m > (span.salesFrom ?? "").slice(0, 7) && r.m < through.slice(0, 7)).map((r) => r.f / r.t).sort((a, b) => a - b);
  const freshShare = shares.length >= 3 ? shares[Math.floor(shares.length / 2)] : 0.3;
  const floorShare = clamp(freshShare * 0.5, 0.05, 0.3);

  // How many days of stock the client has typically carried (lower quartile of their snapshots), shown for comparison only.
  // The target itself is a setting: copying habit would not release any cash.
  const covers = all<{ snap: string; cost: number }>("SELECT snap, cost FROM stock_snapshots WHERE org_id=? ORDER BY snap", orgId).map((s) => {
    if (!span.salesFrom || days(span.salesFrom, s.snap) < 90) return null;
    const c = one<{ c: number | null }>("SELECT SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? AND day<=?", orgId, addDays(s.snap, -90), s.snap)?.c ?? 0;
    return c > 0 ? s.cost / (c / 90) : null;
  }).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const typicalCover = covers.length >= 3 ? covers[Math.floor(covers.length / 4)] : null;
  const targetCover = clamp(coverDays, 30, 180);

  const cogs90 = new Map(all<{ section: string; c: number }>("SELECT section, SUM(qty*cost) c FROM sales_lines WHERE org_id=? AND day>? AND day<=? GROUP BY section", orgId, addDays(through, -90), through).map((r) => [r.section, r.c]));
  const stockLots = lots.filter((l) => l.qty > 0);
  const stuck = (l: LotStat) => days(l.purchased, asOf) > 180 && (!l.last_sale || days(l.last_sale, asOf) > 90);
  const secs = [...new Set([...cogs90.keys(), ...stockLots.map((l) => l.section)])];
  const buyFrom = span.salesFrom && span.salesFrom > addDays(asOf, -365) ? span.salesFrom : addDays(asOf, -365);
  const monthlyBuy = lots.filter((l) => l.purchased >= buyFrom && l.purchased <= asOf).reduce((a, l) => a + acqOf(l) * l.cost, 0) / Math.max(1, days(buyFrom, asOf) / 30.4);
  const plans: SectionPlan[] = [];

  for (const section of secs) {
    const daily = ((cogs90.get(section) ?? 0) / 90) * season(section) * (1 + uplift), forecast = daily * CYCLE_DAYS;   // season: next month vs the last 90 days
    const mine = stockLots.filter((l) => l.section === section);
    const usable = mine.filter((l) => !stuck(l)).reduce((a, l) => a + l.qty * l.cost, 0);
    const target = daily * targetCover, cover = daily > 0 ? usable / daily : null;
    const cohS = coh.filter((l) => l.section === section), s = st30(cohS);
    const s30 = s.sp >= 300_000 ? clamp(s.v * 0.5 + defaultS30 * 0.5, 0.15, 0.7) : defaultS30;
    const floor = (floorShare * forecast) / s30, otb = forecast + target - usable;
    const base = { section, forecast, usableStock: usable, targetStock: target, cover, freshFloor: floor, otb, bands: [] as Alloc[], suppliers: [] as Alloc[], avoid: [] as string[], brands: [] as BrandAlloc[], avoidBrands: [] as string[] };
    if (daily <= 0 || cohS.length < 30) {
      plans.push({ ...base, action: daily > 0 ? "Trial only" : "Hold", amount: 0, units: 0, reason: daily > 0 ? "Too little purchase history in this section to size a buy. Re-buy only what has clearly sold." : "No sales in the last 90 days." });
      continue;
    }
    if (cover !== null && cover > targetCover * 1.5) {
      plans.push({ ...base, action: "Hold", amount: 0, units: 0, reason: `Sellable stock is about ${Math.round(cover)} days of sales against a target of ${Math.round(targetCover)}. Sell it down (see Clearance) before buying more.` });
      continue;
    }
    const amount = Math.max(otb, floor);
    if (amount <= 0) { plans.push({ ...base, action: "Hold", amount: 0, units: 0, reason: "Sellable stock already covers next cycle." }); continue; }
    const unitCost = cohS.reduce((a, l) => a + acqOf(l) * l.cost, 0) / cohS.reduce((a, l) => a + acqOf(l), 0);

    // price-band mix: follow what you buy now, tilted toward the bands that sell; the top band never exceeds its usual share
    const secST = cohS.reduce((a, l) => a + Math.min(l.s60, acqOf(l)) * l.cost, 0) / cohS.reduce((a, l) => a + acqOf(l) * l.cost, 0);
    const bw = BANDS.map(([name], i) => {
      const bl = cohS.filter((l) => bandOf(l.mrp) === i), sp = bl.reduce((a, l) => a + acqOf(l) * l.cost, 0);
      if (sp <= 0) return { name, w: 0, sp: 0 };
      const st = (bl.reduce((a, l) => a + Math.min(l.s60, acqOf(l)) * l.cost, 0) + 30_000 * secST) / (sp + 30_000);
      return { name, w: sp * Math.pow(clamp(st / (secST || 1), 0.5, 1.5), 2), sp };
    });
    const bsum = bw.reduce((a, b) => a + b.w, 0), bsp = bw.reduce((a, b) => a + b.sp, 0);
    const bands = bw.filter((b) => b.w > 0).map((b) => {
      let share = b.w / bsum; const usual = b.sp / bsp;
      if (b.name === "₹2,000+") share = Math.min(share, usual);
      return { name: b.name, share, amount: 0, note: share < usual - 0.03 ? "below your usual share" : share > usual + 0.03 ? "above your usual share" : undefined };
    });
    const bt = bands.reduce((a, b) => a + b.share, 0); bands.forEach((b) => { b.share /= bt; b.amount = b.share * amount; });

    // suppliers: weight by what you buy from them, tilted by their sell-through; leave out those scored "Cut back"
    const bySup = new Map<string, { sp: number; st: number }>();
    for (const l of cohS) { const r = bySup.get(l.supplier) ?? { sp: 0, st: 0 }; r.sp += acqOf(l) * l.cost; r.st += Math.min(l.s60, acqOf(l)) * l.cost; bySup.set(l.supplier, r); }
    const sw = [...bySup.entries()].filter(([, r]) => r.sp >= 40_000).map(([name, r]) => {
      const st = (r.st + 30_000 * secST) / (r.sp + 30_000), cut = supVerdict.get(name)?.verdict === "Cut back";
      return { name, cut, w: cut ? 0 : r.sp * Math.pow(clamp(st / (secST || 1), 0.5, 1.5), 2) };
    });
    const ssum = sw.reduce((a, s2) => a + s2.w, 0);
    const suppliers = sw.filter((x) => x.w > 0).sort((a, b) => b.w - a.w).slice(0, 5).map((x) => ({ name: x.name, share: x.w / ssum, amount: (x.w / ssum) * amount, note: undefined as string | undefined }));

    // brands: the same idea one level down. Each brand's weight is what you buy from it, tilted by how well its lots sell in this section.
    const byBrand = new Map<string, { sp: number; st: number; units: number; lots: LotStat[]; sup: Map<string, number> }>();
    for (const l of cohS) {
      const r = byBrand.get(l.brand) ?? { sp: 0, st: 0, units: 0, lots: [] as LotStat[], sup: new Map<string, number>() };
      const a = acqOf(l); r.sp += a * l.cost; r.st += Math.min(l.s60, a) * l.cost; r.units += a; r.lots.push(l); r.sup.set(l.supplier, (r.sup.get(l.supplier) ?? 0) + a * l.cost); byBrand.set(l.brand, r);
    }
    const brw = [...byBrand.entries()].filter(([, r]) => r.sp >= 25_000).map(([name, r]) => {
      const st = (r.st + 30_000 * secST) / (r.sp + 30_000), v = brandVerdict.get(name) ?? "Too little data";
      return { name, r, v, w: v === "Cut back" ? 0 : r.sp * Math.pow(clamp(st / (secST || 1), 0.5, 1.5), 2) };
    });
    const top = brw.filter((x) => x.w > 0).sort((a, b) => b.w - a.w).slice(0, 10), bsum2 = top.reduce((a, x) => a + x.w, 0);
    const brands: BrandAlloc[] = top.map((x) => {
      const amt = (x.w / bsum2) * amount, ls = [...x.r.lots].sort((a, b) => a.mrp - b.mrp), total = ls.reduce((a, l) => a + acqOf(l), 0);
      const at = (p: number) => { let acc = 0; for (const l of ls) { acc += acqOf(l); if (acc >= p * total) return l.mrp; } return ls.at(-1)!.mrp; };
      const tidyP = (n: number) => (n < 500 ? Math.round(n / 25) * 25 : n < 2000 ? Math.round(n / 50) * 50 : Math.round(n / 100) * 100);
      return { name: x.name, share: x.w / bsum2, amount: amt, units: Math.round(amt / (x.r.sp / x.r.units)), supplier: [...x.r.sup.entries()].sort((a, b) => b[1] - a[1])[0][0],
        range: x.r.units >= 15 ? [tidyP(at(0.2)), tidyP(at(0.8))] : null, verdict: x.v };
    });
    const why = floor >= otb
      ? `Sellable stock (${fmt(usable)}) is close to the ${Math.round(targetCover)}-day target (${fmt(target)}), but ${Math.round(floorShare * 100)}% of next cycle's sales should come from new lots to keep the shelf fresh. About ${Math.round(s30 * 100)}% of a new lot sells in its first month, so that takes ${fmt(floor)}.`
      : `Next ${CYCLE_DAYS} days' sales ${fmt(forecast)} + target stock ${fmt(target)} - sellable stock ${fmt(usable)} = ${fmt(otb)}.`;
    plans.push({ ...base, action: "Buy", amount, units: Math.round(amount / unitCost), bands, suppliers, avoid: sw.filter((x) => x.cut).map((x) => x.name).slice(0, 4), brands, avoidBrands: brw.filter((x) => x.v === "Cut back").map((x) => x.name).slice(0, 6), reason: why });
  }
  plans.sort((a, b) => b.amount - a.amount);
  return { staleStock: staleStock(orgId), asOf, through, uplift, history, monthlyBuy, total: plans.reduce((a, p) => a + p.amount, 0), plans, enough: sc.enough, defaultS30, floorShare, targetCover, typicalCover };
}
const fmt = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");

/** Cheap per-company numbers for the admin list (no heavy scans). */
export function orgSummary(orgId: number) {
  const s = one<{ stock: number | null }>("SELECT SUM(qty*cost) stock FROM lots WHERE org_id=?", orgId)?.stock ?? 0;
  const snap = one<{ snap: string; aged_cost: number; stuck_cost: number }>("SELECT snap, aged_cost, stuck_cost FROM stock_snapshots WHERE org_id=? ORDER BY snap DESC LIMIT 1", orgId);
  const sales = one<{ d: string | null }>("SELECT MAX(day) d FROM sales_lines WHERE org_id=?", orgId)?.d ?? null;
  return { stock: s, stuck: snap?.stuck_cost ?? 0, aged: snap?.aged_cost ?? 0, stockDate: snap?.snap ?? null, salesTo: sales };
}
