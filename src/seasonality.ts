/**
 * Seasonality engine.
 *
 * For each product category it separates a slow-moving LEVEL (the shop's ordinary trading) from the SEASON on top of it:
 *   1. a robust baseline = centred rolling median of daily sales (a two-week festival can't drag it up);
 *   2. each event's LIFT = sales during the event / baseline during the same days (below 1 for lulls such as Aadi);
 *   3. lifts are LEARNED from this company's own sales, recent years counting more, and shrunk toward a starting
 *      estimate until enough occurrences have been seen (a category toward the shop's overall lift for the event);
 *   4. forecast = current deseasonalised level x the season index of each coming day.
 * Because seasons are anchored to events (see calendar.ts), a late Diwali is not mistaken for a quiet December.
 */
import { all } from "./db.ts";
import { addDays, assign, daysBetween, rampWeights, occurrences, calendarCovers } from "./calendar.ts";
import type { Occurrence, Region } from "./calendar.ts";

export const CATEGORIES = ["SILK_SAREE", "SAREE", "GENTS", "LADIES", "KIDS", "INNER", "DHOTI", "FABRIC", "OTHER"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_NAMES: Record<Category | "ALL", string> = {
  ALL: "Whole shop", SILK_SAREE: "Silk sarees", SAREE: "Other sarees", GENTS: "Gents wear", LADIES: "Ladies wear", KIDS: "Kids and school wear",
  INNER: "Innerwear and nightwear", DHOTI: "Dhoti, towel and lungi", FABRIC: "Fabric and suiting", OTHER: "Other",
};

/** Sections are named differently by every shop; map them to a small set by keyword. */
export function categoryOf(section: string): Category {
  const s = section.toUpperCase();
  if (/SILK/.test(s) && /SAREE|SARI/.test(s)) return "SILK_SAREE";
  if (/SAREE|SARI/.test(s)) return "SAREE";
  if (/DHOT|TOWEL|LUNGI|MUNDU|VESHTI|ANGAV|VEST/.test(s) && !/INNER/.test(s)) return "DHOTI";
  if (/SHIRTING|SUITING|FABRIC|MATERIAL|CLOTH/.test(s)) return "FABRIC";
  if (/INNER|NIGHT|LINGERIE|HOSIERY|SOCK/.test(s)) return "INNER";
  if (/BOYS|GIRLS|KIDS|KID|INFANT|BABY|JUNIOR|UNIFORM|SCHOOL/.test(s)) return "KIDS";
  if (/GENTS|MENS|MEN'S|\bMEN\b|MALE/.test(s)) return "GENTS";
  if (/LADIES|WOMEN|FEMALE|KURTI|BLOUSE|ETHNIC|CHURI|SALWAR|LEGGING/.test(s)) return "LADIES";
  return "OTHER";
}

/**
 * Starting estimates for how much an event lifts a whole shop's sales, used until the shop's own history takes over.
 * 1 = no effect. Set from one Tamil Nadu retailer's history, then pulled halfway toward 1 because one shop isn't a region.
 * They are deliberately modest; a client's own data replaces them as occurrences accumulate.
 */
export const PRIORS: Record<string, number> = {
  // measured on one Tamil Nadu retailer (18 months), pulled halfway toward 1
  DIWALI: 2.3, PONGAL: 1.3, DASARA: 1.14, AADI: 1.06, MARGAZHI: 0.94, EID: 1.08, BAKRID: 1.15, SCHOOL: 1.04, XMAS: 1.03, TNY: 0.96, GANESH: 0.97,
  // not yet measured: cautious analogies to the festivals above, replaced by the shop's own history after one occurrence
  ONAM: 1.8, UGADI: 1.15, VISHU: 1.1,
};

export interface LiftInfo { event: string; name: string; category: Category | "ALL"; lift: number; seen: number; prior: number; own: number | null }

export interface Model {
  region: Region; start: string; end: string; enough: boolean; seasonsSeen: number;
  lifts: Map<string, LiftInfo>;
  index(cat: Category | "ALL", date: string): number;
  level(cat: Category | "ALL"): number;
  forecast(cat: Category | "ALL", from: string, days: number): number;
  eventAt(date: string): Occurrence | null;
  yoy(): number | null;
  levelAt(cat: Category | "ALL", through: string): number | null;
}

export const TUNE = { kPrior: 0.5 };   // how many occurrences a starting estimate is worth
const RECENCY = [1, 0.5, 0.25, 0.12];

function dailySeries(orgId: number, upTo: string) {
  const rows = all<{ day: string; section: string; t: number }>("SELECT day, section, SUM(taxable) t FROM sales_lines WHERE org_id=? AND day<=? GROUP BY day, section", orgId, upTo);
  if (!rows.length) return null;
  const start = rows.reduce((a, r) => (r.day < a ? r.day : a), rows[0].day), end = rows.reduce((a, r) => (r.day > a ? r.day : a), rows[0].day);
  const n = daysBetween(start, end) + 1;
  const ser: Record<string, Float64Array> = { ALL: new Float64Array(n) };
  for (const c of CATEGORIES) ser[c] = new Float64Array(n);
  for (const r of rows) { const i = daysBetween(start, r.day), c = categoryOf(r.section); ser[c][i] += r.t; ser.ALL[i] += r.t; }
  return { start, end, n, ser };
}

function median(a: number[]) { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; }

/** Centred rolling median (+/- 45 days) of the 7-day average. */
function baselineOf(x: Float64Array): Float64Array {
  const n = x.length, sm = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - 6); j <= i; j++) { s += x[j]; c++; } sm[i] = s / c; }
  const b = new Float64Array(n);
  for (let i = 0; i < n; i++) b[i] = median(Array.from(sm.subarray(Math.max(0, i - 45), Math.min(n, i + 46))));
  return b;
}

export function buildModel(orgId: number, region: Region, asOf?: string, priors: Record<string, number> = PRIORS): Model {
  const d = dailySeries(orgId, asOf ?? "9999-12-31");
  const empty: Model = {
    region, start: "", end: "", enough: false, seasonsSeen: 0, lifts: new Map(), index: () => 1, level: () => 0, forecast: () => 0,
    eventAt: () => null, yoy: () => null, levelAt: () => null,
  };
  if (!d) return empty;
  const { start, end, n, ser } = d;
  const enough = n >= 150;
  const base: Record<string, Float64Array> = {};
  for (const k of Object.keys(ser)) base[k] = baselineOf(ser[k]);

  // which event each day belongs to, over the data and a year ahead
  const owner = assign(region, addDays(start, -60), addDays(end, 400));
  const occ = occurrences(region, start, end).filter((o) => o.start >= addDays(start, 20) && o.end <= end);

  // observed lift of each occurrence, per category (days it owns only)
  const obs = new Map<string, { id: string; name: string; start: string; lift: number; days: number }[]>();
  if (enough) {
    for (const o of occ) {
      const days: number[] = [];
      for (let i = 0; i < n; i++) { const day = addDays(start, i); if (owner.get(day) === o || (owner.get(day)?.id === o.id && owner.get(day)?.start === o.start)) days.push(i); }
      if (days.length < 5) continue;
      for (const k of Object.keys(ser)) {
        let s = 0, b = 0; for (const i of days) { s += ser[k][i]; b += base[k][i]; }
        if (b < 1000 || days.length < 5) continue;
        const key = `${k}|${o.id}`;
        (obs.get(key) ?? obs.set(key, []).get(key)!).push({ id: o.id, name: o.name, start: o.start, lift: Math.min(6, Math.max(0.15, s / b)), days: days.length });
      }
    }
  }
  const eventName = (id: string) => occurrences(region, start, addDays(end, 400)).find((o) => o.id === id)?.name ?? id;
  const ids = [...new Set(occurrences(region, start, addDays(end, 400)).map((o) => o.id))];

  const lifts = new Map<string, LiftInfo>();
  const combine = (list: { start: string; lift: number }[] | undefined, prior: number) => {
    const sorted = [...(list ?? [])].sort((a, b) => b.start.localeCompare(a.start));
    let wsum = 0, lsum = 0; sorted.forEach((o, i) => { const w = RECENCY[Math.min(i, RECENCY.length - 1)]; wsum += w; lsum += w * Math.log(o.lift); });
    const own = wsum > 0 ? Math.exp(lsum / wsum) : null;
    const lift = Math.exp((lsum + TUNE.kPrior * Math.log(prior)) / (wsum + TUNE.kPrior));
    return { lift, seen: sorted.length, own };
  };
  for (const id of ids) {
    const p = priors[id] ?? 1;
    const all_ = combine(obs.get(`ALL|${id}`), p);
    lifts.set(`ALL|${id}`, { event: id, name: eventName(id), category: "ALL", lift: all_.lift, seen: all_.seen, prior: p, own: all_.own });
    for (const c of CATEGORIES) {
      const r = combine(obs.get(`${c}|${id}`), all_.lift);          // a category is pulled toward the shop's own overall lift
      lifts.set(`${c}|${id}`, { event: id, name: eventName(id), category: c, lift: r.lift, seen: r.seen, prior: all_.lift, own: r.own });
    }
  }

  // season index of any date (also in the future)
  const norm = new Map<string, number>();
  const ownerAny = (date: string) => owner.get(date) ?? null;
  const meanRamp = (o: Occurrence) => { const k = o.id + o.start; if (!norm.has(k)) { const w = [...rampWeights(o).values()]; norm.set(k, w.reduce((a, b) => a + b, 0) / Math.max(1, w.length)); } return norm.get(k)!; };
  let ownerFar = owner;
  const index = (cat: Category | "ALL", date: string) => {
    let o = ownerAny(date);
    if (!o && date > addDays(end, 400)) { ownerFar = assign(region, date, addDays(date, 400)); o = ownerFar.get(date) ?? null; }
    if (!o) return 1;
    const L = lifts.get(`${cat}|${o.id}`)?.lift ?? 1;
    if (o.kind !== "festival") return L;
    const r = rampWeights(o).get(date) ?? 1;
    return Math.max(0.2, 1 + ((L - 1) * r) / meanRamp(o));
  };

  const levelOver = (cat: Category | "ALL", through: string, span = 56) => {
    const i1 = daysBetween(start, through), i0 = Math.max(0, i1 - span + 1);
    if (i1 < 0 || i1 >= n || i1 - i0 < 20) return null;
    let s = 0, c = 0; for (let i = i0; i <= i1; i++) { s += ser[cat][i] / Math.max(0.3, index(cat, addDays(start, i))); c++; }
    return s / c;
  };
  const level = (cat: Category | "ALL") => levelOver(cat, end) ?? 0;
  const forecast = (cat: Category | "ALL", from: string, days: number) => {
    const lv = level(cat); let s = 0; for (let i = 0; i < days; i++) s += lv * index(cat, addDays(from, i)); return s;
  };
  const seasonsSeen = new Set(occ.map((o) => o.id)).size;
  const yoy = () => { const a = levelOver("ALL", end), b = levelOver("ALL", addDays(end, -365)); return a !== null && b !== null && b > 0 && n >= 56 + 365 + 56 ? a / b - 1 : null; };
  return { region, start, end, enough, seasonsSeen, lifts, index, level, forecast, eventAt: ownerAny, yoy, levelAt: levelOver };
}

/** Events starting within the next `days`, with the lift this shop can expect for each category. */
export function upcoming(m: Model, from: string, days: number, region: Region) {
  const occ = occurrences(region, from, addDays(from, days)).filter((o) => o.end >= from);
  return occ.map((o) => {
    const all_ = m.lifts.get(`ALL|${o.id}`);
    const cats = CATEGORIES.map((c) => ({ category: c, info: m.lifts.get(`${c}|${o.id}`)! })).filter((x) => x.info);
    return { occ: o, daysTo: daysBetween(from, o.peak ?? o.start), all: all_, cats };
  });
}

export { calendarCovers };

/**
 * How much busier (or quieter) the next `days` are than the period the recent sales figures come from, as a ratio.
 * Recent averages already contain whatever season they fell in; this converts them to the coming season.
 */
export function seasonRatio(m: Model, cat: Category | "ALL", from: string, days = 30, lookback = 90) {
  if (!m.enough) return 1;
  let next = 0, past = 0;
  for (let i = 0; i < days; i++) next += m.index(cat, addDays(from, i));
  for (let i = 1; i <= lookback; i++) past += m.index(cat, addDays(from, -i));
  return Math.min(3, Math.max(0.4, next / days / (past / lookback)));
}

/** Weekly sales vs the shop's normal level, plus a forecast for the coming weeks (chart data). */
export function weeklyView(orgId: number, m: Model, forecastWeeks = 13) {
  const d = dailySeries(orgId, m.end);
  if (!d || !m.enough) return { weeks: [] as { week: string; actual: number | null; level: number; forecast: number | null }[] };
  const weeks: { week: string; actual: number | null; level: number; forecast: number | null }[] = [];
  const from = Math.max(0, d.n - 7 * 52);
  for (let i = from; i + 7 <= d.n; i += 7) {
    let a = 0; for (let j = i; j < i + 7; j++) a += d.ser.ALL[j];
    weeks.push({ week: addDays(d.start, i), actual: a, level: 7 * m.level("ALL"), forecast: null });
  }
  for (let w = 0; w < forecastWeeks; w++) { const day = addDays(m.end, 1 + w * 7); weeks.push({ week: day, actual: null, level: 7 * m.level("ALL"), forecast: m.forecast("ALL", day, 7) }); }
  return { weeks };
}

/** Calendar-month net-sales estimates, starting the day after the latest recorded sale. */
export function monthlyRevenueForecast(m: Model, months = 6) {
  if (!m.end || !m.enough) return [] as { label: string; from: string; to: string; days: number; partial: boolean; revenue: number }[];
  const periods: { label: string; from: string; to: string; days: number; partial: boolean; revenue: number }[] = [];
  let from = addDays(m.end, 1);
  for (let i = 0; i < months; i++) {
    const [year, month] = from.split("-").map(Number);
    const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const days = daysBetween(from, monthEnd) + 1;
    const label = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${from}T00:00:00Z`));
    periods.push({ label, from, to: monthEnd, days, partial: from.slice(-2) !== "01", revenue: m.forecast("ALL", from, days) });
    from = addDays(monthEnd, 1);
  }
  return periods;
}

/** What is changing year on year (only once there are 13+ months): products and price bands growing or shrinking. */
export function yearOnYear(orgId: number, through: string, startOfData: string) {
  const from = addDays(through, -182), pf = addDays(from, -365), pt = addDays(through, -365);
  if (startOfData > pf) return null;                 // the same period a year earlier must be fully inside the data
  const q = (a: string, b: string) => all<{ section: string; product: string; mrp: number; t: number }>(
    `SELECT s.section, l.product, s.mrp, s.taxable t FROM sales_lines s JOIN lots l ON l.org_id=s.org_id AND l.barcode=s.barcode WHERE s.org_id=? AND s.day>? AND s.day<=? AND s.qty>0`, orgId, a, b);
  const now = q(from, through), then = q(pf, pt);
  const band = (m: number) => (m < 300 ? "Under ₹300" : m < 600 ? "₹300-600" : m < 1000 ? "₹600-1,000" : m < 2000 ? "₹1,000-2,000" : "₹2,000 and above");
  const agg = (rows: typeof now, key: (r: (typeof now)[number]) => string) => { const m = new Map<string, number>(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + r.t); return m; };
  const compare = (key: (r: (typeof now)[number]) => string, min: number) => {
    const a = agg(now, key), b = agg(then, key), ta = [...a.values()].reduce((x, y) => x + y, 0), tb = [...b.values()].reduce((x, y) => x + y, 0);
    return [...new Set([...a.keys(), ...b.keys()])].map((k) => ({ name: k, now: a.get(k) ?? 0, then: b.get(k) ?? 0 }))
      .filter((r) => r.then >= min && r.now >= min / 2)
      .map((r) => ({ ...r, growth: r.now / r.then - 1, shareNow: ta > 0 ? r.now / ta : 0, shareThen: tb > 0 ? r.then / tb : 0, shift: (ta > 0 ? r.now / ta : 0) - (tb > 0 ? r.then / tb : 0) }));
  };
  const totalNow = now.reduce((a, r) => a + r.t, 0), totalThen = then.reduce((a, r) => a + r.t, 0);
  const prods = compare((r) => `${r.product} (${r.section})`, 100_000).sort((a, b) => b.shift - a.shift);
  const bands = compare((r) => band(r.mrp), 50_000).sort((a, b) => b.shift - a.shift);
  return { totalGrowth: totalThen > 0 ? totalNow / totalThen - 1 : null, risers: prods.filter((p) => p.shift > 0.003).slice(0, 8), fallers: prods.filter((p) => p.shift < -0.003).slice(-8).reverse(), bands };
}
