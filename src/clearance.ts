import { all, db, one, run } from "./db.ts";
import { dataDate } from "./reports.ts";

/** Tax added on top of price. A flat 5% is assumed; make this per-product when real GST data is imported. */
export const GST = 0.05;

/** The markdown ladder. Everything here is a default the client can later override. */
export const LADDER = {
  watchAge: 90, watchIdle: 45,       // early warning
  t1Age: 180, t1Idle: 90,            // tier 1: aged and not moving
  t2AfterDays: 30,                   // tier 1 stalled this long -> tier 2
  t3AfterDays: 60,                   // tier 2 stalled this long -> tier 3
  d1: 0.2, d2: 0.3,                  // suggested markdown off MRP
};

export type Stage = "ok" | "watch" | "t1" | "t2" | "t3" | "running";

interface LotRow {
  id: number; barcode: string; section: string; product: string; brand: string; supplier: string;
  size: string | null; mrp: number; cost: number; qty: number; purchased: string;
  last_sale: string | null; tier: number; tier_since: string | null; action_id: number | null;
}
export interface Lot extends LotRow {
  age: number; idle: number; stage: Stage; floor: number; price: number; atFloor: boolean; cash: number;
}

const DAY = 864e5;
const days = (from: string, today: string) => Math.floor((Date.parse(today) - Date.parse(from)) / DAY);
export const todayStr = () => new Date().toISOString().slice(0, 10);

/** Lowest price (incl. tax) at which a lot still returns its cost. Never suggest below this. */
export const floorPrice = (cost: number) => Math.ceil(cost * (1 + GST));

export function classify(r: LotRow, today: string): Lot {
  const age = days(r.purchased, today);
  const lastSaleIdle = days(r.last_sale ?? r.purchased, today);
  let stage: Stage = "ok";
  let idle = lastSaleIdle;
  if (r.tier === 0) {
    if (age > LADDER.t1Age && idle > LADDER.t1Idle) stage = "t1";
    else if (age > LADDER.watchAge && idle > LADDER.watchIdle) stage = "watch";
  } else {
    // already in a clearance action: idle time counts from the later of last sale and the action date
    const since = r.tier_since ?? today;
    const anchor = r.last_sale && r.last_sale > since ? r.last_sale : since;
    idle = days(anchor, today);
    if (r.tier === 1) stage = idle >= LADDER.t2AfterDays ? "t2" : "running";
    else if (r.tier === 2) stage = idle >= LADDER.t3AfterDays ? "t3" : "running";
    else stage = "running";
  }
  const d = stage === "t1" ? LADDER.d1 : stage === "t2" ? LADDER.d2 : 0;
  const floor = floorPrice(r.cost);
  const target = Math.round(r.mrp * (1 - d));
  const price = stage === "t1" || stage === "t2" ? Math.max(target, floor) : r.mrp;
  return { ...r, age, idle, stage, floor, price, atFloor: (stage === "t1" || stage === "t2") && target < floor, cash: (r.qty * price) / (1 + GST) };
}

export function loadLots(orgId: number, today = dataDate(orgId)): Lot[] {
  return all<LotRow>("SELECT * FROM lots WHERE org_id=? AND qty>0", orgId).map((r) => classify(r, today));
}

export interface Batch {
  key: string; stage: "t1" | "t2" | "t3"; section: string; supplier: string;
  lots: number; units: number; cost: number; mrp: number; cash: number; atFloor: number; avgDisc: number; recovery: number;
}
const stageNo = { t1: 1, t2: 2, t3: 3 } as const;
export const batchKey = (stage: string, section: string, supplier: string) => `${stage}|${section}|${supplier}`;

export function clearanceView(orgId: number, today = dataDate(orgId)) {
  const lots = loadLots(orgId, today);
  const map = new Map<string, Batch & { items: Lot[] }>();
  for (const l of lots) {
    if (l.stage !== "t1" && l.stage !== "t2" && l.stage !== "t3") continue;
    const key = batchKey(l.stage, l.section, l.supplier);
    let b = map.get(key);
    if (!b) map.set(key, (b = { key, stage: l.stage, section: l.section, supplier: l.supplier, lots: 0, units: 0, cost: 0, mrp: 0, cash: 0, atFloor: 0, avgDisc: 0, recovery: 0, items: [] }));
    b.lots++; b.units += l.qty; b.cost += l.qty * l.cost; b.mrp += l.qty * l.mrp; b.cash += l.cash; b.atFloor += l.atFloor ? 1 : 0; b.items.push(l);
  }
  const batches = [...map.values()].map(({ items: _i, ...b }) => {
    const priced = b.stage !== "t3";
    return { ...b, avgDisc: priced ? 1 - (b.cash * (1 + GST)) / b.mrp : 0, recovery: priced ? b.cash / b.cost : 0 };
  }).sort((a, b) => Number(a.stage > b.stage) - Number(a.stage < b.stage) || b.cost - a.cost);

  const count = (s: Stage) => lots.filter((l) => l.stage === s);
  const sum = (ls: Lot[], f: (l: Lot) => number) => ls.reduce((a, l) => a + f(l), 0);
  const queue = lots.filter((l) => l.stage === "t1" || l.stage === "t2" || l.stage === "t3");
  const priced = queue.filter((l) => l.stage !== "t3");
  const watch = count("watch").sort((a, b) => b.qty * b.cost - a.qty * a.cost);

  const applied = all<{ id: number; stage: number; section: string; supplier: string; discount: number | null; units: number; cost: number; target_cash: number; applied_on: string; applied_by: string }>(
    "SELECT * FROM clearance_actions WHERE org_id=? ORDER BY applied_on DESC, id DESC", orgId).map((a) => {
    const left = one<{ u: number | null; c: number | null }>("SELECT SUM(qty) u, SUM(qty*cost) c FROM lots WHERE action_id=?", a.id);
    const unitsLeft = left?.u ?? 0, costLeft = left?.c ?? 0;
    return { ...a, daysAgo: days(a.applied_on, today), unitsLeft, costLeft, clearedPct: a.units ? (1 - unitsLeft / a.units) * 100 : 0, costCleared: a.cost - costLeft };
  });

  return {
    batches, watch: watch.slice(0, 12), applied,
    counts: { watch: watch.length, t1: count("t1").length, t2: count("t2").length, t3: count("t3").length, running: count("running").length, total: lots.length },
    kpi: {
      pool: sum(queue, (l) => l.qty * l.cost),
      cash: sum(priced, (l) => l.cash),
      poolPriced: sum(priced, (l) => l.qty * l.cost),
      atFloor: priced.filter((l) => l.atFloor).length,
      pricedLots: priced.length,
      units: sum(queue, (l) => l.qty),
      costCleared: applied.reduce((a, x) => a + x.costCleared, 0),
      costApplied: applied.reduce((a, x) => a + x.cost, 0),
    },
  };
}

export function batchLots(orgId: number, key: string, today = dataDate(orgId)): Lot[] {
  const [stage, section, supplier] = key.split("|");
  return loadLots(orgId, today).filter((l) => l.stage === stage && l.section === section && l.supplier === supplier);
}

/** Record an action for a batch and move its lots up the ladder. Prices are always recomputed here, never taken from the browser. */
export function applyBatch(orgId: number, key: string, by: string, today = dataDate(orgId)) {
  const lots = batchLots(orgId, key, today);
  if (!lots.length) return null;
  const stage = lots[0].stage as "t1" | "t2" | "t3";
  const tier = stageNo[stage];
  const cost = lots.reduce((a, l) => a + l.qty * l.cost, 0);
  const cash = lots.reduce((a, l) => a + l.cash, 0);
  const units = lots.reduce((a, l) => a + l.qty, 0);
  const disc = stage === "t1" ? LADDER.d1 : stage === "t2" ? LADDER.d2 : null;
  db.exec("BEGIN");
  try {
    const id = Number(run(
      "INSERT INTO clearance_actions(org_id,stage,section,supplier,discount,units,cost,target_cash,applied_on,applied_by) VALUES(?,?,?,?,?,?,?,?,?,?)",
      orgId, tier, lots[0].section, lots[0].supplier, disc, units, cost, stage === "t3" ? 0 : cash, today, by).lastInsertRowid);
    for (const l of lots) run("UPDATE lots SET tier=?, tier_since=?, action_id=? WHERE id=?", tier, today, id, l.id);
    db.exec("COMMIT");
    return { id, lots: lots.length };
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;          // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function batchCsv(lots: Lot[]) {
  const head = ["barcode", "product", "brand", "size", "units", "mrp", "new_price_incl_tax", "min_price_incl_tax", "discount_pct", "age_days", "idle_days"];
  const rows = lots.map((l) => [l.barcode, l.product, l.brand, l.size ?? "", l.qty, l.mrp, l.price, l.floor, Math.round((1 - l.price / l.mrp) * 100), l.age, l.idle]);
  // UTF-8 byte-order mark so Excel reads product and brand names (including Tamil, Malayalam, Telugu, Kannada) correctly
  return "\uFEFF" + [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
