import bcrypt from "bcryptjs";
import { db, one, run, resetDb } from "./db.ts";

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
  return true;
}

if (process.argv[1]?.endsWith("seed.ts")) {
  if (process.argv.includes("--reset")) resetDb();
  console.log(seedIfEmpty() ? "Seeded sample data." : "Data already present (use --reset to rebuild).");
  console.log("Demo logins:");
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(5)} ${u.email}  ${u.pw}`);
}
