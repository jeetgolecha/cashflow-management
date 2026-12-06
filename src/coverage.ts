/**
 * Which months of sales a company has uploaded, which are missing, and which earlier months it could still add.
 * Drives the month calendar on the Import page, so a client can see at a glance where their history stands and
 * backfill older months when they onboard (more history means better seasons and brand tips).
 */
import { all } from "./db.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLabel = (m: string) => `${LONG[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const lastDay = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const dayNo = (d: string) => +d.slice(8, 10);

/**
 * uploaded  data for (nearly) the whole month
 * partial   some data, but it starts late or stops early (a first month that begins mid-month, or a report cut short)
 * missing   no data, and the month is after the first month we hold: a gap to fill
 * earlier   no data, before the first month we hold: older history that can still be added
 * current   the month in progress: due at month end
 * future    not yet
 */
export type MonthStatus = "uploaded" | "partial" | "missing" | "earlier" | "current" | "future";

export interface Tile {
  month: string; label: string; status: MonthStatus; lines: number; net: number;
  from: string | null; to: string | null; source: string | null; uploadedOn: number | null;
  /** a stock report dated in this month (or in the first days of the next, which is how people export "as at month end") */
  stock: boolean;
}

const addMonth = (m: string, n: number) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };

/** One choice in the upload month selector. `value` is "2026-10" (a new month) or "2026-10!r" (replace what is held). */
export interface MonthOption { value: string; label: string }
export interface OptionGroup { label: string; options: MonthOption[] }

export function monthCoverage(orgId: number, today: string) {
  const rows = all<{ m: string; n: number; net: number; d1: string; d2: string; imp: number }>(
    `SELECT strftime('%Y-%m', day) m, COUNT(*) n, SUM(taxable) net, MIN(day) d1, MAX(day) d2, MAX(import_id) imp FROM sales_lines WHERE org_id=? GROUP BY m`, orgId);
  const byMonth = new Map(rows.map((r) => [r.m, r]));
  const imports = new Map(all<{ id: number; filename: string; finished_at: number | null; uploaded_by: string }>("SELECT id, filename, finished_at, uploaded_by FROM imports WHERE org_id=?", orgId).map((i) => [i.id, i]));
  const thisMonth = today.slice(0, 7);
  const snaps = all<{ snap: string; lots: number; cost: number }>("SELECT snap, lots, cost FROM stock_snapshots WHERE org_id=? ORDER BY snap DESC", orgId);
  const stockHas = (m: string) => snaps.some((s) => s.snap.slice(0, 7) === m || (s.snap.slice(0, 7) === addMonth(m, 1) && +s.snap.slice(8) <= 5));
  const first = rows.length ? rows.map((r) => r.m).sort()[0] : null;
  const firstYear = first ? +first.slice(0, 4) : +today.slice(0, 4);
  const startYear = Math.min(firstYear, +today.slice(0, 4) - 1);       // always show this year and last year; more if the history goes further back

  const years: { year: number; tiles: Tile[] }[] = [];
  for (let y = startYear; y <= +today.slice(0, 4); y++) {
    const tiles: Tile[] = [];
    for (let i = 0; i < 12; i++) {
      const m = `${y}-${String(i + 1).padStart(2, "0")}`, r = byMonth.get(m), imp = r ? imports.get(r.imp) : undefined;
      let status: MonthStatus;
      if (m > thisMonth) status = "future";
      else if (r) {
        const full = dayNo(r.d1) <= 3 && dayNo(r.d2) >= lastDay(m) - 3;
        status = m === thisMonth ? "current" : full ? "uploaded" : "partial";
      } else if (m === thisMonth) status = "current";
      else status = first && m > first ? "missing" : "earlier";
      tiles.push({ month: m, label: MONTHS[i], status, lines: r?.n ?? 0, net: r?.net ?? 0, from: r?.d1 ?? null, to: r?.d2 ?? null,
        source: r ? (r.imp === 0 ? "sample data" : imp?.filename ?? "an earlier import") : null, uploadedOn: imp?.finished_at ?? null, stock: stockHas(m) });
    }
    years.push({ year: y, tiles });
  }
  const all_ = years.flatMap((y) => y.tiles);
  const have = all_.filter((t) => t.status === "uploaded" || t.status === "partial").length;
  const missing = all_.filter((t) => t.status === "missing").map((t) => t.month);
  const haveMonths = all_.filter((t) => t.status === "uploaded" || t.status === "partial" || (t.status === "current" && t.lines > 0)).map((t) => t.month);
  const lastHeld = haveMonths.length ? haveMonths[haveMonths.length - 1] : null;
  const gaps = missing.filter((m) => lastHeld !== null && m < lastHeld);          // holes inside the history
  const behind = missing.filter((m) => lastHeld === null || m > lastHeld);        // months after the latest one, simply not uploaded yet
  const partial = all_.filter((t) => t.status === "partial").map((t) => t.month);

  const span = rows.length ? Math.round((Date.parse(rows.map((r) => r.d2).sort().at(-1)!) - Date.parse(rows.map((r) => r.d1).sort()[0])) / 864e5) : 0;
  const unlocks = [
    { days: 60, what: "Purchase tips by brand", detail: "needs about 2 months of sales" },
    { days: 150, what: "Season learning starts", detail: "needs about 5 months" },
    { days: 180, what: "Brand verdicts you can lean on", detail: "tips are rough before about 6 months" },
    { days: 365, what: "Every festival seen once", detail: "a full year, so Diwali, Pongal, Aadi and the rest are all measured" },
    { days: 548, what: "Year-on-year trends", detail: "needs about 18 months to compare like with like" },
    { days: 730, what: "Each festival seen twice", detail: "the forecast gets noticeably more reliable" },
  ].map((u) => ({ ...u, done: span >= u.days }));

  // ---- what to upload next, and the choices for the month selector ----
  const lastComplete = addMonth(thisMonth, -1);
  const tileOf = new Map(all_.map((t) => [t.month, t]));
  const held = (m: string) => { const s = tileOf.get(m)?.status; return s === "uploaded" || s === "partial" || (s === "current" && (tileOf.get(m)?.lines ?? 0) > 0); };
  const stockDue = held(lastComplete) && !stockHas(lastComplete) ? lastComplete : null;
  const due = [...gaps, ...behind.filter((m) => m <= lastComplete)].sort();              // oldest not-yet-uploaded month first
  const suggest = due[0] ?? (!first ? lastComplete : null);                              // null = fully up to date
  const groups: OptionGroup[] = [];
  const dueList = suggest ? (due.length ? due : [suggest]) : [];
  if (dueList.length) groups.push({ label: first ? "Not uploaded yet" : "Choose the month this report is for", options: dueList.map((m) => ({ value: m, label: `${monthLabel(m)}${m === suggest ? " (next)" : gaps.includes(m) ? " (gap in your history)" : ""}` })) });
  const heldList = all_.filter((t) => held(t.month) && t.month <= lastComplete).map((t) => t.month).sort().reverse();
  if (heldList.length) groups.push({ label: "Already uploaded: choose to replace it", options: heldList.map((m) => ({ value: `${m}!r`, label: m === stockDue ? `${monthLabel(m)}: add its stock report` : `${monthLabel(m)}, replace${tileOf.get(m)?.status === "partial" ? " with the full month" : ""}` })) });
  groups.push({ label: "This month (not finished yet)", options: [{ value: held(thisMonth) ? `${thisMonth}!r` : thisMonth, label: `${monthLabel(thisMonth)}${held(thisMonth) ? ", replace" : ""}` }] });
  const base = first ?? thisMonth;
  const olderStart = first ? addMonth(first, -1) : addMonth(lastComplete, -1);
  const older: MonthOption[] = [];
  for (let i = 0, m = olderStart; i < 24; i++, m = addMonth(m, -1)) if (!held(m) && !dueList.includes(m)) older.push({ value: m, label: monthLabel(m) });
  if (older.length) groups.push({ label: first ? `Older than ${monthLabel(base)}: add history` : "Older months", options: older });
  const optionValues = new Set(groups.flatMap((g) => g.options.map((o) => o.value)));

  const strip = all_.filter((t) => first !== null && t.month >= first && t.month <= thisMonth).map((t) => ({ month: t.month, status: t.status, label: monthLabel(t.month), lines: t.lines, net: t.net, stock: t.stock }));
  // the monthly pair: sales for the month AND a stock report as at its end. Sales alone cannot show what was bought.
  const monthEndOf = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).toISOString().slice(0, 10);
  const stockMissing = all_.filter((t) => (t.status === "uploaded" || t.status === "partial") && !t.stock && t.month <= lastComplete).map((t) => t.month);
  const stockMonths = all_.filter((t) => t.stock).length;
  const nextUnlock = unlocks.find((u) => !u.done) ?? null;
  const monthsToNext = nextUnlock ? Math.max(1, Math.ceil((nextUnlock.days - span) / 30.4)) : 0;

  return { suggest, groups, optionValues, strip, stockDue, stockDueDate: stockDue ? monthEndOf(stockDue) : null, stockMissing, stockMonths, monthEndOf, stockHas, held, snaps, nextUnlock, monthsToNext, lastComplete, nextDue: addMonth(thisMonth, 0), years, have, missing, gaps, behind, lastHeld, partial, first, span, unlocks, thisMonth, hasAny: rows.length > 0,
    stock: snaps.slice(0, 12) };
}
