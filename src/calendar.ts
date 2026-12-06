/**
 * South Indian retail calendar.
 *
 * Why not "same weeks last year": lunar-calendar festivals move by up to a month between years (Diwali was 20 Oct 2025
 * and is 8 Nov 2026), so the shopping build-up, and the lull after it, land on different weeks. Seasons here are anchored
 * to the EVENT, not the week.
 *
 *  - Lunar festivals (Diwali, Dasara, Onam, Ganesh Chaturthi, Ugadi, Eid, Bakrid): a dated table, 2025-2028.
 *    Source: public holiday calendars (timeanddate.com India). Eid dates depend on moon sighting (a day either way).
 *    Refresh the table each January; `calendarCovers` tells the app when it has run out.
 *  - Solar-calendar seasons (Pongal, Tamil New Year/Vishu, Christmas, Aadi masam / Karkidakam, Margazhi): fixed by the sun,
 *    so the same date every year (give or take a day).
 */

export type Region = "TN" | "KL" | "KA" | "AP_TS";
export const REGIONS: Record<Region, string> = { TN: "Tamil Nadu", KL: "Kerala", KA: "Karnataka", AP_TS: "Andhra Pradesh / Telangana" };
export const isRegion = (r: unknown): r is Region => typeof r === "string" && r in REGIONS;

export type Kind = "festival" | "lull" | "season";

interface Def {
  id: string; kind: Kind; regions: Region[];
  name: string | Partial<Record<Region, string>>;
  /** festival: shopping builds this many days before the day and tails off this many days after */
  before?: number; after?: number;
  dates?: string[];                      // lunar: exact dates
  fixed?: [number, number];              // solar: month, day
  window?: { from: [number, number]; to: [number, number] };   // lull / season: month-day to month-day (may wrap the year)
  note: string;
}
const ALL: Region[] = ["TN", "KL", "KA", "AP_TS"];

export const CALENDAR_LAST_YEAR = 2028;

const DEFS: Def[] = [
  { id: "DIWALI", kind: "festival", regions: ALL, name: "Diwali", before: 25, after: 2,
    dates: ["2025-10-20", "2026-11-08", "2027-10-29", "2028-10-17"], note: "Biggest buying season across South India: new clothes for the whole family." },
  { id: "DASARA", kind: "festival", regions: ALL, name: { TN: "Navaratri / Ayudha Pooja", KL: "Navaratri / Vijayadashami", KA: "Dasara", AP_TS: "Dasara / Bathukamma" }, before: 12, after: 1,
    dates: ["2025-10-02", "2026-10-20", "2027-10-09", "2028-09-27"], note: "Vijayadashami date. Strong in Karnataka, Telangana and Andhra; good in Tamil Nadu and Kerala." },
  { id: "PONGAL", kind: "festival", regions: ALL, name: { TN: "Pongal", KL: "Makar Sankranti", KA: "Sankranti", AP_TS: "Sankranti" }, before: 12, after: 1,
    fixed: [1, 14], note: "Fixed by the sun (14 Jan). New clothes, dhoti and towel, kids wear." },
  { id: "TNY", kind: "festival", regions: ["TN"], name: "Tamil New Year", before: 10, after: 0, fixed: [4, 14], note: "14 April." },
  { id: "VISHU", kind: "festival", regions: ["KL"], name: "Vishu", before: 10, after: 0, fixed: [4, 14], note: "14 April." },
  { id: "UGADI", kind: "festival", regions: ["KA", "AP_TS"], name: "Ugadi", before: 10, after: 0,
    dates: ["2025-03-30", "2026-03-19", "2027-04-07", "2028-03-27"], note: "Telugu and Kannada new year." },
  { id: "ONAM", kind: "festival", regions: ["KL"], name: "Onam", before: 21, after: 1,
    dates: ["2025-09-05", "2026-08-26", "2027-09-12", "2028-09-01"], note: "Kerala's biggest season: kasavu sarees, mundu, new clothes." },
  { id: "GANESH", kind: "festival", regions: ["TN", "KA", "AP_TS"], name: "Vinayaka Chaturthi", before: 7, after: 0,
    dates: ["2025-08-27", "2026-09-14", "2027-09-04", "2028-08-23"], note: "Modest for clothing; strongest in Karnataka and Andhra." },
  { id: "EID", kind: "festival", regions: ALL, name: "Eid ul-Fitr (Ramzan)", before: 12, after: 1,
    dates: ["2025-03-31", "2026-03-21", "2027-03-10", "2028-02-27"], note: "Moon-sighted: the date can shift by a day." },
  { id: "BAKRID", kind: "festival", regions: ALL, name: "Bakrid", before: 6, after: 0,
    dates: ["2025-06-07", "2026-05-28", "2027-05-17", "2028-05-06"], note: "Moon-sighted: the date can shift by a day." },
  { id: "XMAS", kind: "festival", regions: ALL, name: "Christmas", before: 14, after: 1, fixed: [12, 25], note: "Strongest in Kerala; partywear and kids wear elsewhere." },
  { id: "SCHOOL", kind: "season", regions: ALL, name: "School reopening", window: { from: [5, 25], to: [6, 14] }, note: "Uniforms, kids wear, innerwear." },
  { id: "AADI", kind: "lull", regions: ["TN", "KL"], name: { TN: "Aadi masam", KL: "Karkidakam" }, window: { from: [7, 17], to: [8, 16] },
    note: "Considered inauspicious for new purchases and weddings: a lull, usually answered with Aadi sales and discount offers." },
  { id: "MARGAZHI", kind: "lull", regions: ["TN"], name: "Margazhi", window: { from: [12, 16], to: [1, 13] },
    note: "No weddings or new beginnings; a lull before the Pongal build-up." },
];

export interface Occurrence { id: string; name: string; kind: Kind; start: string; peak: string | null; end: string; def: Def }

const DAY = 864e5;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const t = (d: string) => Date.parse(d);
export const addDays = (d: string, n: number) => iso(t(d) + n * DAY);
export const daysBetween = (a: string, b: string) => Math.round((t(b) - t(a)) / DAY);
const md = (y: number, [m, d]: [number, number]) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

export function calendarCovers(date: string) { return +date.slice(0, 4) <= CALENDAR_LAST_YEAR; }

/** Every occurrence in the region that overlaps [from, to]. */
export function occurrences(region: Region, from: string, to: string): Occurrence[] {
  const out: Occurrence[] = [];
  const y0 = +from.slice(0, 4) - 1, y1 = +to.slice(0, 4) + 1;
  for (const d of DEFS) {
    if (!d.regions.includes(region)) continue;
    const name = typeof d.name === "string" ? d.name : d.name[region] ?? Object.values(d.name)[0]!;
    const add = (o: Omit<Occurrence, "id" | "name" | "kind" | "def">) => { if (o.end >= from && o.start <= to) out.push({ id: d.id, name, kind: d.kind, def: d, ...o }); };
    if (d.kind === "festival") {
      const peaks = d.dates ?? Array.from({ length: y1 - y0 + 1 }, (_, i) => md(y0 + i, d.fixed!));
      for (const p of peaks) add({ start: addDays(p, -(d.before ?? 0)), peak: p, end: addDays(p, d.after ?? 0) });
    } else {
      for (let y = y0; y <= y1; y++) {
        const a = md(y, d.window!.from), wrap = d.window!.to[0] < d.window!.from[0];
        add({ start: a, peak: null, end: md(wrap ? y + 1 : y, d.window!.to) });
      }
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Weight of each day of a festival's shopping window: builds toward the day, then tails off. */
export function rampWeights(o: Occurrence): Map<string, number> {
  const w = new Map<string, number>();
  if (!o.peak) { for (let d = o.start; d <= o.end; d = addDays(d, 1)) w.set(d, 1); return w; }
  const before = daysBetween(o.start, o.peak), after = daysBetween(o.peak, o.end);
  for (let i = 0; i <= before; i++) w.set(addDays(o.start, i), before === 0 ? 1 : 0.25 + 0.75 * (i / before));
  for (let i = 1; i <= after; i++) w.set(addDays(o.peak, i), 1 - i / (after + 1));
  return w;
}

/**
 * Each day belongs to at most one season: the festival whose day is nearest, else a lull/season window.
 * (Without this, Dasara and Diwali, which overlap, would both claim the same sales.)
 */
export function assign(region: Region, from: string, to: string): Map<string, Occurrence> {
  const occ = occurrences(region, addDays(from, -45), addDays(to, 45));
  const m = new Map<string, Occurrence>();
  const best = new Map<string, number>();
  for (const o of occ.filter((x) => x.kind === "festival")) {
    for (const d of rampWeights(o).keys()) {
      const dist = Math.abs(daysBetween(d, o.peak!));
      if (!best.has(d) || dist < best.get(d)!) { best.set(d, dist); m.set(d, o); }
    }
  }
  for (const o of occ.filter((x) => x.kind !== "festival")) {
    for (let d = o.start; d <= o.end; d = addDays(d, 1)) if (!m.has(d)) m.set(d, o);
  }
  return m;
}

export const eventNote = (id: string) => DEFS.find((d) => d.id === id)?.note ?? "";
export const eventIds = (region: Region) => DEFS.filter((d) => d.regions.includes(region)).map((d) => d.id);
