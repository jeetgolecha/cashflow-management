import bcrypt from "bcryptjs";
import { all, db, one, run, resetDb } from "./db.ts";

type Profile = "steady" | "rising" | "fading" | "dead";
// brand, name, size, band, cost, price, pack, lead, rate m/day, profile, days of stock on hand
type Row = [string, string, string, string, number, number, number, number, number, Profile, number];

const CATALOG: Row[] = [
  ["Arvind", "Denim 10oz", '58"', "Mid", 180, 270, 50, 8, 18, "steady", 20],
  ["Arvind", "Denim 14oz", '58"', "Premium", 300, 460, 50, 8, 4, "fading", 110],
  ["Arvind", "Cotton Twill", '58"', "Mid", 150, 225, 50, 6, 10, "steady", 6],
  ["Bombay Dyeing", "Cotton Shirting", '44"', "Economy", 90, 130, 50, 5, 30, "steady", 18],
  ["Bombay Dyeing", "Cotton Shirting", '58"', "Mid", 140, 205, 50, 5, 14, "rising", 5],
  ["Bombay Dyeing", "Printed Cambric", '44"', "Economy", 80, 120, 50, 5, 6, "dead", 120],
  ["Raymond", "Wool Suiting", '58"', "Premium", 700, 1100, 30, 14, 3, "fading", 100],
  ["Raymond", "Poly-Wool Suiting", '58"', "Mid", 320, 480, 30, 12, 5, "steady", 35],
  ["Vimal", "Poly Crepe", '58"', "Economy", 70, 105, 60, 4, 40, "steady", 15],
  ["Vimal", "Poly Georgette", '44"', "Economy", 85, 125, 60, 4, 12, "fading", 70],
  ["Vimal", "Satin Lining", '44"', "Economy", 60, 90, 60, 4, 8, "dead", 90],
  ["Siyaram", "Linen Blend", '56"', "Mid", 220, 340, 40, 10, 9, "rising", 12],
  ["Siyaram", "Pure Linen", '56"', "Premium", 480, 760, 30, 10, 2, "steady", 40],
  ["Siyaram", "Rayon Print", '44"', "Mid", 110, 170, 50, 6, 16, "steady", 22],
  ["Shree Silk", "Silk Satin", '44"', "Premium", 650, 1050, 30, 12, 1.5, "steady", 25],
  ["Shree Silk", "Brocade", '44"', "Premium", 520, 880, 30, 12, 1, "dead", 90],
];

const HISTORY_DAYS = 120;

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function demand(rand: () => number, lam: number) {
  if (lam <= 0) return 0;
  if (lam > 25) {
    const g = Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
    return Math.max(0, Math.round(lam + g * Math.sqrt(lam)));
  }
  const L = Math.exp(-lam);
  let k = 0, p = 1;
  do { k++; p *= rand(); } while (p > L);
  return k - 1;
}
function dayStr(daysAgo: number) {
  return new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
}
function multiplier(profile: Profile, daysAgo: number) {
  const t = (HISTORY_DAYS - daysAgo) / HISTORY_DAYS; // 0 = oldest, 1 = yesterday
  if (profile === "rising") return 0.6 + 0.8 * t;
  if (profile === "fading") return Math.max(0.05, 1.4 - 1.3 * t);
  if (profile === "dead") return daysAgo > 75 ? 1 : 0;
  return 1;
}

function seedOrg(orgId: number, seed: number, scale: number, stockSkew: number) {
  const rand = rng(seed);
  CATALOG.forEach(([brand, name, size, band, cost, price, pack, lead, rate, profile, stockDays]) => {
    const baseRate = rate * scale;
    const nowRate = baseRate * multiplier(profile, 1);
    const stockBasis = profile === "dead" || profile === "fading" ? baseRate : Math.max(nowRate, baseRate * 0.5);
    const onHand = Math.round(stockBasis * stockDays * (profile === "steady" ? 1 : stockSkew));
    const received = profile === "dead" ? 100 + Math.floor(rand() * 20) : 2 + Math.floor(rand() * 28);
    const id = Number(
      run(
        "INSERT INTO items(org_id,brand,name,size,band,cost,price,pack_size,lead_days,on_hand,last_received) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        orgId, brand, name, size, band, cost, price, pack, lead, onHand, dayStr(received),
      ).lastInsertRowid,
    );
    db.exec("BEGIN");
    for (let d = HISTORY_DAYS; d >= 1; d--) {
      const dow = new Date(dayStr(d)).getUTCDay();
      const lam = baseRate * multiplier(profile, d) * (dow === 0 || dow === 6 ? 1.25 : 0.9);
      const q = demand(rand, lam);
      if (q > 0) run("INSERT INTO sales(org_id,item_id,day,qty) VALUES(?,?,?,?)", orgId, id, dayStr(d), q);
    }
    db.exec("COMMIT");
  });
}

// ---- sample purchase lots for the clearance module (generated; fictional suppliers) ----
const LOT_SECTIONS: Record<string, { products: string[]; suppliers: string[]; brands: string[]; mrp: [number, number]; units: [number, number] }> = {
  "Gents Readymade": { products: ["Shirt", "Trouser", "T-Shirt", "Jeans"], suppliers: ["Kaveri Garments", "Orbit Apparels", "Delta Clothing Co"], brands: ["Urban Fit", "Trendline", "Oakwood"], mrp: [599, 1999], units: [1, 6] },
  "Ladies Readymade": { products: ["Kurti", "Top", "Palazzo", "Legging"], suppliers: ["Rani Fashions", "Mehta Creations", "Lotus Ethnics"], brands: ["Aarvi", "Nilaya", "Zoya"], mrp: [399, 1499], units: [1, 8] },
  "Girls Readymade": { products: ["Frock", "Skirt Set", "Western Top"], suppliers: ["Little Star Kids", "Pearl Garments", "Sunrise Kidswear"], brands: ["Chirpy", "Bloom", "Tiny Tots"], mrp: [349, 1299], units: [1, 5] },
  "Boys Readymade": { products: ["Baba Suit", "Shorts", "Kids Shirt"], suppliers: ["Little Star Kids", "Pearl Garments", "Delta Clothing Co"], brands: ["Junior Jack", "Champ", "Rocky"], mrp: [299, 999], units: [1, 5] },
  "Silk Sarees": { products: ["Kanchi Silk", "Soft Silk", "Banarasi"], suppliers: ["Arani Silks", "Sri Murugan Silks", "Kovai Weaves"], brands: ["Kanchan", "Maharani", "Swarna"], mrp: [2499, 8999], units: [1, 2] },
  "Fancy Sarees": { products: ["Georgette", "Chiffon", "Net"], suppliers: ["Surat Sarees Hub", "Rani Fashions", "Kovai Weaves"], brands: ["Sitara", "Pallu", "Mohini"], mrp: [899, 2999], units: [1, 3] },
  "Dhothy & Towel": { products: ["Dhothy", "Towel", "Angavastram"], suppliers: ["Madurai Handlooms", "Sri Murugan Silks"], brands: ["Pasumai", "Thanga", "Kovil"], mrp: [249, 1299], units: [2, 12] },
  "Shirting & Suiting": { products: ["Shirt Cloth", "Suit Cloth"], suppliers: ["Bhavani Textiles", "Orbit Apparels"], brands: ["Regal", "Classic Weave"], mrp: [499, 2999], units: [2, 10] },
};
const SIZES = ["S", "M", "L", "XL", "XXL", "30", "32", "34", "36", "38", "40", "Free"];

function seedLots(orgId: number, seed: number, n: number) {
  const rand = rng(seed);
  const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const sections = Object.keys(LOT_SECTIONS);
  db.exec("BEGIN");
  for (let i = 0; i < n; i++) {
    const sec = pick(sections), s = LOT_SECTIONS[sec];
    const r = rand();
    const age = r < 0.5 ? between(5, 90) : r < 0.72 ? between(91, 180) : r < 0.9 ? between(181, 365) : between(366, 700);
    const recentSale = rand() < (age <= 90 ? 0.9 : age <= 180 ? 0.6 : 0.2);
    let lastSale: string | null = null;
    if (recentSale) lastSale = dayStr(between(1, Math.min(age, 40)));
    else if (age > 60 && rand() < 0.8) lastSale = dayStr(between(Math.min(age - 1, 60), age - 1));
    const mrp = Math.round((s.mrp[0] + rand() * (s.mrp[1] - s.mrp[0])) / 5) * 5;
    const cost = Math.round(mrp * (0.52 + rand() * 0.2));
    run(
      "INSERT INTO lots(org_id,barcode,section,product,brand,supplier,size,mrp,cost,qty,purchased,last_sale) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      orgId, `LT${orgId}${String(10000 + i)}`, sec, pick(s.products), pick(s.brands), pick(s.suppliers),
      sec.includes("Saree") || sec.includes("Dhothy") || sec.includes("Shirting") ? null : pick(SIZES),
      mrp, cost, between(s.units[0], s.units[1]), dayStr(age), lastSale);
  }
  // Two clearance actions already running, so the tracking and escalation paths have something to show.
  const cands = all<{ id: number; section: string; supplier: string; qty: number; cost: number; mrp: number }>(
    `SELECT id,section,supplier,qty,cost,mrp FROM lots WHERE org_id=? AND purchased < date('now','-181 day')
     AND (last_sale IS NULL OR last_sale < date('now','-91 day'))`, orgId);
  const groups = new Map<string, typeof cands>();
  for (const c of cands) groups.set(c.section + "|" + c.supplier, [...(groups.get(c.section + "|" + c.supplier) ?? []), c]);
  const top = [...groups.values()].sort((a, b) => b.length - a.length).slice(0, 2);
  top.forEach((g, idx) => {
    const ago = idx === 0 ? 14 : 40;                 // idx 0: recently started and moving; idx 1: stalled, due for tier 2
    const units = g.reduce((a, l) => a + l.qty, 0), cost = g.reduce((a, l) => a + l.qty * l.cost, 0);
    const id = Number(run(
      "INSERT INTO clearance_actions(org_id,stage,section,supplier,discount,units,cost,target_cash,applied_on,applied_by) VALUES(?,?,?,?,?,?,?,?,?,?)",
      orgId, 1, g[0].section, g[0].supplier, 0.2, units, cost, g.reduce((a, l) => a + l.qty * Math.max(Math.round(l.mrp * 0.8), Math.ceil(l.cost * 1.05)) / 1.05, 0), dayStr(ago), "seed").lastInsertRowid);
    g.forEach((l, j) => {
      run("UPDATE lots SET tier=1, tier_since=?, action_id=? WHERE id=?", dayStr(ago), id, l.id);
      if (idx === 0 && j % 3 !== 0) {                // two thirds of lots moved since the markdown
        const left = j % 3 === 1 ? 0 : Math.max(0, l.qty - 1);
        run("UPDATE lots SET qty=?, last_sale=? WHERE id=?", left, dayStr(between(1, ago - 1)), l.id);
      }
    });
  });
  db.exec("COMMIT");
}

export function seedLotsIfEmpty() {
  if (one("SELECT id FROM lots LIMIT 1")) return;
  for (const o of [{ id: 1, seed: 101, n: 900 }, { id: 2, seed: 202, n: 450 }]) {
    if (one("SELECT id FROM orgs WHERE id=?", o.id)) seedLots(o.id, o.seed, o.n);
  }
}

export const DEMO_USERS = [
  { email: "admin@demo.test", name: "Platform Admin", role: "admin", org: null, pw: "Admin#12345" },
  { email: "owner@sharma.test", name: "Anil Sharma", role: "user", org: 1, pw: "Owner#12345" },
  { email: "buyer@sharma.test", name: "Meena Iyer", role: "user", org: 1, pw: "Buyer#12345" },
  { email: "owner@rangoli.test", name: "Priya Shah", role: "user", org: 2, pw: "Owner#12345" },
] as const;

export function seedIfEmpty() {
  if (one("SELECT id FROM orgs LIMIT 1")) return false;
  run("INSERT INTO orgs(id,name,city) VALUES(1,'Sharma Textiles','Surat')");
  run("INSERT INTO orgs(id,name,city) VALUES(2,'Rangoli Fabrics','Jaipur')");
  for (const u of DEMO_USERS) {
    run(
      "INSERT INTO users(org_id,email,name,role,pw_hash,created_at) VALUES(?,?,?,?,?,?)",
      u.org, u.email, u.name, u.role, bcrypt.hashSync(u.pw, 10), Date.now(),
    );
  }
  seedOrg(1, 11, 1, 1);
  seedOrg(2, 42, 0.6, 0.55);
  seedLotsIfEmpty();
  return true;
}

if (process.argv[1]?.endsWith("seed.ts")) {
  if (process.argv.includes("--reset")) resetDb();
  seedLotsIfEmpty();
  console.log(seedIfEmpty() ? "Seeded sample data." : "Data already present (use --reset to rebuild).");
  console.log("Demo logins:");
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(5)} ${u.email}  ${u.pw}`);
}
