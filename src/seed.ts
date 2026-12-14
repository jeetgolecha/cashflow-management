/**
 * Demo data. Generated purchase lots and their sales are loaded through the SAME functions the Quanto importer uses,
 * so the sample companies exercise exactly the code real client files go through.
 */
import bcrypt from "bcryptjs";
import { all, db, one, run, resetDb } from "./db.ts";
import { saveSales, saveStock } from "./importer.ts";
import type { SalesRow, StockRow } from "./quanto.ts";
import { dataDate } from "./reports.ts";
import { assign, rampWeights } from "./calendar.ts";
import type { Region } from "./calendar.ts";

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DAY = 864e5;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

interface SecCfg { products: string[]; suppliers: string[]; brands: string[]; mrp: [number, number]; units: [number, number]; weight: number }
const SECTIONS: Record<string, SecCfg> = {
  "GENTS READYMADE": { products: ["Shirt", "Trouser", "T-Shirt", "Jeans"], suppliers: ["Kaveri Garments", "Orbit Apparels", "Delta Clothing Co", "Northwind Apparel"], brands: ["Urban Fit", "Trendline", "Oakwood"], mrp: [599, 1999], units: [2, 8], weight: 5 },
  "LADIES READYMADE": { products: ["Kurti", "Top", "Palazzo", "Legging"], suppliers: ["Rani Fashions", "Mehta Creations", "Lotus Ethnics", "Zari House"], brands: ["Aarvi", "Nilaya", "Zoya"], mrp: [399, 1499], units: [2, 9], weight: 4 },
  "GIRLS READYMADE": { products: ["Frock", "Skirt Set", "Western Top"], suppliers: ["Little Star Kids", "Pearl Garments", "Sunrise Kidswear"], brands: ["Chirpy", "Bloom", "Tiny Tots"], mrp: [349, 1299], units: [2, 7], weight: 3 },
  "BOYS READYMADE": { products: ["Baba Suit", "Shorts", "Kids Shirt"], suppliers: ["Little Star Kids", "Pearl Garments", "Delta Clothing Co"], brands: ["Junior Jack", "Champ", "Rocky"], mrp: [299, 999], units: [2, 7], weight: 2.5 },
  "SILK SAREES": { products: ["Kanchi Silk", "Soft Silk", "Banarasi"], suppliers: ["Arani Silks", "Sri Murugan Silks", "Kovai Weaves"], brands: ["Kanchan", "Maharani", "Swarna"], mrp: [2499, 8999], units: [1, 2], weight: 1 },
  "FANCY SAREES": { products: ["Georgette", "Chiffon", "Net"], suppliers: ["Surat Sarees Hub", "Rani Fashions", "Kovai Weaves"], brands: ["Sitara", "Pallu", "Mohini"], mrp: [899, 2999], units: [1, 4], weight: 2 },
  "DHOTHY & TOWEL": { products: ["Dhothy", "Towel", "Angavastram"], suppliers: ["Madurai Handlooms", "Sri Murugan Silks"], brands: ["Pasumai", "Thanga", "Kovil"], mrp: [249, 1299], units: [3, 14], weight: 1.5 },
  "SHIRTING & SUITING": { products: ["Shirt Cloth", "Suit Cloth"], suppliers: ["Bhavani Textiles", "Orbit Apparels"], brands: ["Regal", "Classic Weave"], mrp: [499, 2999], units: [3, 12], weight: 0.8 },
};
const SIZES = ["S", "M", "L", "XL", "XXL", "30", "32", "34", "36", "38", "40", "Free"];
const BUY_MONTH = [1.2, 1.0, 1.0, 1.1, 1.0, 0.9, 1.0, 1.1, 2.0, 1.4, 0.5, 0.7];      // purchasing intensity by month
/** Sample shops get busy around the festivals of their region (made-up lifts, so the season engine has something to find). */
const SAMPLE_LIFT: Record<string, number> = { DIWALI: 4, DASARA: 1.3, PONGAL: 1.7, TNY: 1.25, VISHU: 1.3, ONAM: 3, XMAS: 1.5, EID: 1.3, BAKRID: 1.15, SCHOOL: 1.2, AADI: 0.8, MARGAZHI: 0.85, UGADI: 1.3, GANESH: 1.05 };
function demandCurve(region: Region, from: string, to: string) {
  const own = assign(region, from, to), mean = new Map<string, number>();
  return (d: string) => {
    const o = own.get(d); if (!o) return 1;
    const L = SAMPLE_LIFT[o.id] ?? 1; if (o.kind !== "festival") return L;
    const w = rampWeights(o), key = o.id + o.start;
    if (!mean.has(key)) { const v = [...w.values()]; mean.set(key, v.reduce((a, b) => a + b, 0) / v.length); }
    return Math.max(0.3, 1 + ((L - 1) * (w.get(d) ?? 1)) / mean.get(key)!);
  };
}
/** Items customers tend to buy together, so sample bills have the pairs the bundle finder looks for. */
const COMPLEMENTS: Record<string, string[]> = {
  Shirt: ["Trouser", "Jeans"], Trouser: ["Shirt"], Jeans: ["T-Shirt", "Shirt"], "T-Shirt": ["Jeans"], Kurti: ["Legging", "Palazzo"], Legging: ["Kurti"], Palazzo: ["Kurti", "Top"], Top: ["Palazzo"],
  "Kids Shirt": ["Shorts"], Shorts: ["Kids Shirt"], Dhothy: ["Angavastram", "Towel"], Angavastram: ["Dhothy"], Towel: ["Dhothy"], "Shirt Cloth": ["Suit Cloth"], "Suit Cloth": ["Shirt Cloth"],
  "Kanchi Silk": ["Dhothy"], Frock: ["Western Top"],
};
const SALE_DISC = [0.01, 0.02, 0.08, 0.08, 0.02, 0.03, 0.12, 0.08, 0.04, 0.09, 0.02, 0.02]; // average discount by month

/** Generates ~14 months of purchases and sales for one company and loads them like imported files. */
export function seedSample(orgId: number, seed: number, scale: number, withStock = true, region: Region = "TN") {
  const rand = rng(seed);
  const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const poisson = (lam: number) => { if (lam <= 0) return 0; const L = Math.exp(-lam); let k = 0, p = 1; do { k++; p *= rand(); } while (p > L && k < 60); return k - 1; };
  const now = Date.parse(iso(Date.now()));
  const start = now - 430 * DAY;
  const stockStart = start - 150 * DAY;                     // shops don't open empty: stock bought before the first sale is already on the shelf
  const dem = demandCurve(region, iso(start - 60 * DAY), iso(now + 5 * DAY));
  const q = new Map<string, number>();                               // supplier quality: how well their lots sell
  const quality = (s: string) => { if (!q.has(s)) q.set(s, 0.45 + rand() * 0.95); return q.get(s)!; };
  const secNames = Object.keys(SECTIONS), secW = secNames.map((s) => SECTIONS[s].weight), secTot = secW.reduce((a, b) => a + b, 0);
  const pickSec = () => { let r = rand() * secTot; for (let i = 0; i < secNames.length; i++) { r -= secW[i]; if (r <= 0) return secNames[i]; } return secNames[0]; };

  interface Lot {
    barcode: string; sec: string; product: string; brand: string; supplier: string; size: string | null; mrp: number; cost: number; qty0: number; day: number; sold: Map<number, number>;
    prices: [number, number][]; base?: number; q0?: number; simFrom?: number; lastSale?: number; cutDone?: boolean; movedOn?: number; moved?: number;
  }
  const lots: Lot[] = []; let n = 0;
  for (let wk = stockStart; wk < now - 3 * DAY; wk += 7 * DAY) {
    const month = new Date(wk).getUTCMonth();
    const count = Math.round(55 * scale * BUY_MONTH[month] * (0.8 + rand() * 0.4));
    for (let i = 0; i < count; i++) {
      const sec = pickSec(), c = SECTIONS[sec], supplier = pick(c.suppliers);
      const mrp = Math.round((c.mrp[0] + rand() * (c.mrp[1] - c.mrp[0])) / 5) * 5, day = wk + between(0, 6) * DAY;
      lots.push({ barcode: `LT${orgId}${String(100000 + n++)}`, sec, product: pick(c.products), brand: pick(c.brands), supplier,
        size: /SAREES|DHOTHY|SHIRTING/.test(sec) ? null : pick(SIZES), mrp, cost: Math.round(mrp * (0.52 + rand() * 0.2)),
        qty0: between(c.units[0], c.units[1]), day, sold: new Map(), prices: [[day, mrp]] });
    }
  }
  // Sales, with the retags a real shop makes: justified cuts on old idle stock (some as a new barcode), a few cut below cost,
  // a few young lots cut deep and sold at once (the pattern the red flags look for), and a little stock that leaves without a sale.
  const sales: SalesRow[] = [];
  const line = (l: Lot, d: number, k: number, price: number, age: number) => {
    const m = new Date(d).getUTCMonth();
    const disc = price < l.mrp ? 0 : Math.max(0, SALE_DISC[m] + (age > 180 ? 0.04 : 0) + (rand() - 0.5) * 0.04);
    const value = Math.round(k * price * (1 - disc) * 100) / 100;
    sales.push({ barcode: l.barcode, day: iso(d), bill: "", qty: k, value, taxable: Math.round((value / 1.05) * 100) / 100, mrp: price, cost: l.cost,
      section: l.sec, product: l.product, brand: l.brand, supplier: l.supplier, size: l.size, purchased: iso(l.day) });
  };
  for (const l of lots) {
    const parent = l.q0 !== undefined;
    const q0 = l.q0 ?? quality(l.supplier) * (l.mrp >= 2000 ? 0.6 : l.mrp < 300 ? 1.2 : 1) * (rand() < 0.12 ? 0.08 : 1);
    const base = l.base ?? l.qty0, early = !parent && rand() < 0.015;
    let left = l.qty0, price = l.mrp, boost = parent ? 2.5 : 1, lastSale = l.lastSale ?? l.day;
    for (let d = (l.simFrom ?? l.day) + DAY; d <= now && left > 0; d += DAY) {
      const age = Math.round((d - l.day) / DAY), idle = Math.round((d - lastSale) / DAY);
      if (!l.cutDone && age >= 120 && idle >= 100 && rand() < 0.004) {
        l.cutDone = true;
        const below = rand() < 0.1;
        const cut = below ? Math.round((l.cost * (0.85 + rand() * 0.1)) / 5) * 5 : Math.max(Math.round((price * (0.7 + rand() * 0.1)) / 5) * 5, Math.ceil(l.cost * 1.05));
        if (withStock && rand() < 0.35) {                    // a new barcode for the same item; the old one leaves stock unsold
          lots.push({ ...l, barcode: `RT${orgId}${String(100000 + n++)}`, mrp: cut, qty0: left, day: rand() < 0.7 ? l.day : d, sold: new Map(), prices: [[d, cut]],
            base, q0, simFrom: d, lastSale, cutDone: true, movedOn: undefined, moved: undefined });
          l.movedOn = d; l.moved = left; left = 0; break;
        }
        price = cut; l.prices.push([d, price]); boost = 2.5;
      }
      if (withStock && !parent && age === 75 && rand() < 0.004) { l.movedOn = d; l.moved = left; left = 0; break; }   // gone without a sale
      const lam = base * q0 * (0.024 * Math.exp(-age / 45) + 0.0016) * dem(iso(d)) * 0.8 * boost;
      const k = Math.min(left, poisson(lam)); if (k <= 0) continue;
      left -= k; l.sold.set(d, (l.sold.get(d) ?? 0) + k); lastSale = d;
      if (d >= start) line(l, d, k, price, age);
      if (early && !l.cutDone && age >= 15 && left > 0 && d >= start && d + DAY <= now) {   // cut a young, selling lot deep and sell one the next day
        l.cutDone = true;
        if (rand() < 0.4) { price = Math.max(Math.round((price * 0.75) / 5) * 5, Math.ceil(l.cost * 1.05)); l.prices.push([d + DAY, price]); continue; }   // too eager, not suspicious
        price = rand() < 0.5 ? Math.max(5, Math.round((l.cost * 0.9) / 5) * 5) : Math.round((price * 0.45) / 5) * 5;
        d += DAY; l.prices.push([d, price]); left -= 1; l.sold.set(d, (l.sold.get(d) ?? 0) + 1); lastSale = d; line(l, d, 1, price, age + 1);
      }
    }
  }
  // Bills: lines sold the same day are grouped the way customers shop, often with an item that goes with it.
  const byDay = new Map<string, number[]>();
  sales.forEach((x, i) => { const a = byDay.get(x.day); if (a) a.push(i); else byDay.set(x.day, [i]); });
  let bill = 0;
  for (const idx of byDay.values()) {
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    const open = new Set(idx);
    for (const i of idx) {
      if (!open.has(i)) continue;
      open.delete(i); const b = `B${orgId}-${++bill}`; sales[i].bill = b;
      const goes = COMPLEMENTS[sales[i].product];
      if (goes && rand() < 0.55) { for (const j of open) if (goes.includes(sales[j].product)) { sales[j].bill = b; open.delete(j); break; } }
      if (rand() < 0.12) { const j = open.values().next().value; if (j !== undefined) { sales[j].bill = b; open.delete(j); } }
    }
  }
  saveSales(orgId, 0, sales);

  if (!withStock) return;                                            // sales-only company: the monthly model
  // month-end stock files, oldest first, then today's
  const snaps: number[] = [];
  for (let d = new Date(now); snaps.length < 11; ) { d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)); if (d.getTime() > start + 60 * DAY) snaps.unshift(d.getTime()); else break; }
  snaps.push(now);
  for (const at of snaps) {
    const rows: StockRow[] = [];
    for (const l of lots) {
      if ((l.simFrom ?? l.day) > at) continue;
      let sold = 0; for (const [d, k] of l.sold) if (d <= at) sold += k;
      const qty = l.qty0 - sold - (l.movedOn !== undefined && l.movedOn <= at ? l.moved ?? 0 : 0); if (qty <= 0) continue;
      const mrp = l.prices.filter(([d]) => d <= at).at(-1)?.[1] ?? l.mrp;
      rows.push({ barcode: l.barcode, qty, mrp, cost: l.cost, section: l.sec, product: l.product, brand: l.brand, supplier: l.supplier, size: l.size, purchased: iso(l.day) });
    }
    saveStock(orgId, 0, iso(at), rows);
  }
}

/** Two clearance actions already running, so tracking and escalation have something to show. */
function seedClearanceActions(orgId: number) {
  const asOf = dataDate(orgId), ago = (n: number) => iso(Date.parse(asOf) - n * DAY);
  const cands = all<{ id: number; section: string; supplier: string; qty: number; cost: number; mrp: number }>(
    `SELECT id,section,supplier,qty,cost,mrp FROM lots WHERE org_id=? AND qty>0 AND purchased < date(?,'-181 day') AND (last_sale IS NULL OR last_sale < date(?,'-91 day'))`, orgId, asOf, asOf);
  const groups = new Map<string, typeof cands>();
  for (const c of cands) groups.set(c.section + "|" + c.supplier, [...(groups.get(c.section + "|" + c.supplier) ?? []), c]);
  const top = [...groups.values()].sort((a, b) => b.length - a.length).slice(0, 2);
  db.exec("BEGIN");
  top.forEach((g, idx) => {
    const days = idx === 0 ? 14 : 40;                // idx 0: recently started and moving; idx 1: stalled, due for tier 2
    const units = g.reduce((a, l) => a + l.qty, 0), cost = g.reduce((a, l) => a + l.qty * l.cost, 0);
    const id = Number(run("INSERT INTO clearance_actions(org_id,stage,section,supplier,discount,units,cost,target_cash,applied_on,applied_by) VALUES(?,?,?,?,?,?,?,?,?,?)",
      orgId, 1, g[0].section, g[0].supplier, 0.2, units, cost, g.reduce((a, l) => a + l.qty * Math.max(Math.round(l.mrp * 0.8), Math.ceil(l.cost * 1.05)) / 1.05, 0), ago(days), "seed").lastInsertRowid);
    g.forEach((l, j) => {
      run("UPDATE lots SET tier=1, tier_since=?, action_id=? WHERE id=?", ago(days), id, l.id);
      if (idx === 0 && j % 3 !== 0) run("UPDATE lots SET qty=?, last_sale=? WHERE id=?", j % 3 === 1 ? 0 : Math.max(0, l.qty - 1), ago(1 + (j % Math.max(1, days - 1))), l.id);
    });
  });
  db.exec("COMMIT");
}

export const DEMO_USERS = [
  { email: "admin@demo.test", name: "Platform Admin", role: "admin", org: null, pw: "Admin#12345" },
  { email: "owner@sharma.test", name: "Anil Sharma", role: "user", org: 1, pw: "Owner#12345" },
  { email: "buyer@sharma.test", name: "Meena Iyer", role: "user", org: 1, pw: "Buyer#12345" },
  { email: "owner@rangoli.test", name: "Priya Shah", role: "user", org: 2, pw: "Owner#12345" },
] as const;

export function seedIfEmpty() {
  if (one("SELECT id FROM orgs LIMIT 1")) return false;
  run("INSERT INTO orgs(id,name,city,region) VALUES(1,'Sharma Textiles','Coimbatore','TN')");
  run("INSERT INTO orgs(id,name,city,region) VALUES(2,'Rangoli Fabrics','Kochi','KL')");
  for (const u of DEMO_USERS) {
    run("INSERT INTO users(org_id,email,name,role,pw_hash,created_at) VALUES(?,?,?,?,?,?)", u.org, u.email, u.name, u.role, bcrypt.hashSync(u.pw, 10), Date.now());
  }
  seedSample(1, 101, 1, true, "TN");
  seedSample(2, 202, 0.4, false, "KL");
  seedClearanceActions(1);
  return true;
}

if (process.argv[1]?.endsWith("seed.ts")) {
  if (process.env.NODE_ENV === "production") { console.error("Refusing to seed or reset sample data in production."); process.exit(1); }
  if (process.argv.includes("--reset")) resetDb();
  console.log(seedIfEmpty() ? "Seeded sample data." : "Data already present (use --reset to rebuild).");
  console.log("Demo logins:");
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(5)} ${u.email}  ${u.pw}`);
}
