import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { all, one, run } from "./db.ts";
import { DEMO_USERS, seedIfEmpty, seedLotsIfEmpty } from "./seed.ts";
import { orgMetrics } from "./metrics.ts";
import { applyBatch, batchCsv, batchLots, clearanceView, GST, LADDER } from "./clearance.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_MS = 8 * 3600 * 1000;
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
// Compared against when the email is unknown, so login timing doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

interface Auth { id: number; email: string; name: string; role: "admin" | "user"; orgId: number | null; csrf: string; tokenHash: string }
interface Org { id: number; name: string; city: string }

seedLotsIfEmpty();
if (seedIfEmpty()) {
  console.log("Seeded sample data. Demo logins:");
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(5)} ${u.email}  ${u.pw}`);
}

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(ROOT, "views"));
app.disable("x-powered-by");
app.use(express.urlencoded({ extended: false }));
app.use("/static", express.static(path.join(ROOT, "public")));
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
app.locals.money = (n: number) => "₹" + inr.format(Math.round(n));
app.locals.num = (n: number, d = 0) => n.toLocaleString("en-IN", { maximumFractionDigits: d });

function cookies(req: Request): Record<string, string> {
  return Object.fromEntries(
    (req.headers.cookie ?? "").split(";").map((p) => p.trim().split("=")).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]),
  );
}

// Load session -> res.locals.auth
app.use((req, res, next) => {
  const tok = cookies(req).sid;
  res.locals.auth = undefined;
  if (tok) {
    const row = one<{ id: number; email: string; name: string; role: "admin" | "user"; org_id: number | null; csrf: string; token_hash: string }>(
      `SELECT u.id,u.email,u.name,u.role,u.org_id,s.csrf,s.token_hash FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=? AND s.expires>?`, sha(tok), Date.now());
    if (row) res.locals.auth = { id: row.id, email: row.email, name: row.name, role: row.role, orgId: row.org_id, csrf: row.csrf, tokenHash: row.token_hash } satisfies Auth;
  }
  res.locals.csrf = res.locals.auth?.csrf ?? "";
  next();
});

// CSRF: every authenticated POST must carry the session's token.
app.use((req, res, next) => {
  if (req.method === "POST" && res.locals.auth && req.path !== "/login" && req.body?._csrf !== res.locals.auth.csrf) {
    res.status(403).send("Invalid CSRF token");
    return;
  }
  next();
});

const requireLogin = (_req: Request, res: Response, next: NextFunction) =>
  res.locals.auth ? next() : res.redirect("/login");
const requireAdmin = (_req: Request, res: Response, next: NextFunction) =>
  res.locals.auth?.role === "admin" ? next() : res.status(403).render("error", { message: "Admins only." });

// ---- login (with a small in-memory throttle) ----
const attempts = new Map<string, { n: number; reset: number }>();
app.get("/login", (_req, res) => res.render("login", { error: null }));
app.post("/login", async (req, res) => {
  const ip = req.ip ?? "?";
  const a = attempts.get(ip);
  if (a && a.reset > Date.now() && a.n >= 10) return void res.status(429).render("login", { error: "Too many attempts. Try again in a few minutes." });
  const email = String(req.body.email ?? "").trim();
  const user = one<{ id: number; pw_hash: string; role: string }>("SELECT id,pw_hash,role FROM users WHERE email=?", email);
  const ok = await bcrypt.compare(String(req.body.password ?? ""), user?.pw_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    attempts.set(ip, { n: (a && a.reset > Date.now() ? a.n : 0) + 1, reset: a && a.reset > Date.now() ? a.reset : Date.now() + 15 * 60e3 });
    return void res.status(401).render("login", { error: "Incorrect email or password." });
  }
  attempts.delete(ip);
  const token = crypto.randomBytes(32).toString("hex");
  run("INSERT INTO sessions(token_hash,user_id,csrf,expires) VALUES(?,?,?,?)", sha(token), user.id, crypto.randomBytes(16).toString("hex"), Date.now() + SESSION_MS);
  res.setHeader("Set-Cookie", `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  res.redirect(user.role === "admin" ? "/admin" : "/");
});
app.post("/logout", requireLogin, (_req, res) => {
  run("DELETE FROM sessions WHERE token_hash=?", res.locals.auth.tokenHash);
  res.setHeader("Set-Cookie", "sid=; HttpOnly; Path=/; Max-Age=0");
  res.redirect("/login");
});

// ---- customer dashboard: a user only ever sees their own org (org id comes from the session, never the URL) ----
app.get("/", requireLogin, (_req, res) => {
  const auth: Auth = res.locals.auth;
  if (auth.role === "admin") return void res.redirect("/admin");
  const org = one<Org>("SELECT * FROM orgs WHERE id=?", auth.orgId);
  if (!org) return void res.status(404).render("error", { message: "Your account isn't linked to a company yet." });
  res.render("dashboard", { org, m: orgMetrics(org.id), adminView: false, base: "" });
});

// ---- admin ----
app.get("/admin", requireLogin, requireAdmin, (req, res) => {
  const orgs = all<Org>("SELECT * FROM orgs ORDER BY name").map((o) => ({ ...o, kpi: orgMetrics(o.id).kpi }));
  const users = all<{ id: number; email: string; name: string; role: string; org_name: string | null }>(
    "SELECT u.id,u.email,u.name,u.role,o.name org_name FROM users u LEFT JOIN orgs o ON o.id=u.org_id ORDER BY u.role,u.email");
  res.render("admin", { orgs, users, msg: req.query.msg ?? null, err: req.query.err ?? null });
});
app.get("/admin/orgs/:id", requireLogin, requireAdmin, (req, res) => {
  const org = one<Org>("SELECT * FROM orgs WHERE id=?", Number(req.params.id));
  if (!org) return void res.status(404).render("error", { message: "Company not found." });
  res.render("dashboard", { org, m: orgMetrics(org.id), adminView: true, base: `/admin/orgs/${org.id}` });
});
app.post("/admin/orgs", requireLogin, requireAdmin, (req, res) => {
  const name = String(req.body.name ?? "").trim();
  if (!name) return void res.redirect("/admin?err=" + encodeURIComponent("Company name is required."));
  run("INSERT INTO orgs(name,city) VALUES(?,?)", name, String(req.body.city ?? "").trim() || null);
  res.redirect("/admin?msg=" + encodeURIComponent(`Company "${name}" created.`));
});
app.post("/admin/users", requireLogin, requireAdmin, (req, res) => {
  const { email, name, password, role, org_id } = req.body as Record<string, string>;
  const fail = (m: string) => res.redirect("/admin?err=" + encodeURIComponent(m));
  if (!email?.includes("@") || !name?.trim()) return fail("Name and a valid email are required.");
  if ((password ?? "").length < 8) return fail("Password must be at least 8 characters.");
  if (role !== "admin" && role !== "user") return fail("Invalid role.");
  const orgId = role === "admin" ? null : Number(org_id);
  if (role === "user" && !one("SELECT id FROM orgs WHERE id=?", orgId)) return fail("Pick a company for this user.");
  if (one("SELECT id FROM users WHERE email=?", email.trim())) return fail("That email is already registered.");
  run("INSERT INTO users(org_id,email,name,role,pw_hash,created_at) VALUES(?,?,?,?,?,?)", orgId, email.trim(), name.trim(), role, bcrypt.hashSync(password, 10), Date.now());
  res.redirect("/admin?msg=" + encodeURIComponent(`User ${email.trim()} created.`));
});
app.post("/admin/users/:id/delete", requireLogin, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === res.locals.auth.id) return void res.redirect("/admin?err=" + encodeURIComponent("You can't delete your own account."));
  run("DELETE FROM users WHERE id=?", id);
  res.redirect("/admin?msg=" + encodeURIComponent("User removed."));
});

// ---- clearance: the same handlers serve a customer (own org from session) and an admin (org from the URL) ----
function clearanceRoutes(prefix: string, resolve: (req: Request, res: Response) => Org | undefined, guard: (req: Request, res: Response, next: NextFunction) => void) {
  const base = (org: Org) => (prefix ? `/admin/orgs/${org.id}` : "");
  const path_ = prefix + "/clearance";
  app.get(path_, requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void res.status(404).render("error", { message: "Company not found." });
    res.render("clearance", { org, v: clearanceView(org.id), adminView: !!prefix, base: base(org), ladder: LADDER, gst: GST, msg: req.query.msg ?? null });
  });
  app.get(path_ + "/export", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void res.status(404).render("error", { message: "Company not found." });
    const lots = batchLots(org.id, String(req.query.key ?? ""));
    if (!lots.length) return void res.status(404).render("error", { message: "That batch no longer exists. It may already have been applied." });
    const name = `clearance-${lots[0].stage}-${lots[0].section}-${lots[0].supplier}`.replace(/[^A-Za-z0-9-]+/g, "_");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.csv"`);
    res.send(batchCsv(lots));
  });
  app.post(path_ + "/apply", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void res.status(404).render("error", { message: "Company not found." });
    const r = applyBatch(org.id, String(req.body.key ?? ""), res.locals.auth.email);
    const msg = r ? `Recorded: ${r.lots} lots moved up the ladder. Export the CSV to reprice them in your billing software.` : "That batch is no longer open. It may already have been applied.";
    res.redirect(`${base(org)}/clearance?msg=${encodeURIComponent(msg)}`);
  });
}
const userOrg = (_req: Request, res: Response) => res.locals.auth.orgId ? one<Org>("SELECT * FROM orgs WHERE id=?", res.locals.auth.orgId) : undefined;
const adminOrg = (req: Request) => one<Org>("SELECT * FROM orgs WHERE id=?", Number(req.params.id));
const customerOnly = (_req: Request, res: Response, next: NextFunction) => (res.locals.auth.role === "user" ? next() : res.redirect("/admin"));
clearanceRoutes("", userOrg, customerOnly);
clearanceRoutes("/admin/orgs/:id", adminOrg, requireAdmin);

app.use((_req, res) => res.status(404).render("error", { message: "Page not found." }));

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Cashflow dashboard on http://localhost:${port}`));
