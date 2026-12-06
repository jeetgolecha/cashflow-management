import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { all, one, run } from "./db.ts";
import { DEMO_USERS, seedIfEmpty } from "./seed.ts";
import { orgSummary } from "./reports.ts";
import { isRegion, REGIONS } from "./calendar.ts";
import { mountOrgPages } from "./pages.ts";
import { audit, BCRYPT_COST, COOKIE, flash, LIMITS, parseCookies, passwordProblem, PROD, safeEqual, securityHeaders, SESSION_MS, sha, sweepFlashes, takeFlash, throttle } from "./security.ts";
import type { Org } from "./pages.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Compared against when the email is unknown, so login timing doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_COST);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Auth { id: number; email: string; name: string; role: "admin" | "user"; orgId: number | null; csrf: string; tokenHash: string }

// ---- first start ----
// Development gets two sample companies and demo logins. Production NEVER does: demo passwords are public. It starts empty,
// and the first admin is created from ADMIN_EMAIL and ADMIN_PASSWORD (set them for the first start, then remove them).
if (PROD) {
  if (!one("SELECT id FROM users LIMIT 1")) {
    const email = String(process.env.ADMIN_EMAIL ?? "").trim().toLowerCase(), pw = process.env.ADMIN_PASSWORD ?? "";
    const bad = !EMAIL_RE.test(email) ? "ADMIN_EMAIL is not a valid email" : passwordProblem(pw, email);
    if (bad) { console.error(`No users exist. Set ADMIN_EMAIL and ADMIN_PASSWORD (${bad}) to create the first admin, then restart.`); process.exit(1); }
    run("INSERT INTO users(org_id,email,name,role,pw_hash,created_at) VALUES(NULL,?,?,?,?,?)", email, "Administrator", "admin", bcrypt.hashSync(pw, BCRYPT_COST), Date.now());
    audit("first_admin_created", null, { email });
    console.log("First admin created. Remove ADMIN_PASSWORD from the environment.");
  }
} else if (seedIfEmpty()) {
  console.log("Seeded sample data. Demo logins (development only):");
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(5)} ${u.email}  ${u.pw}`);
}

const app = express();
// Behind a proxy or tunnel set TRUST_PROXY=1 (number of hops), so the login limiter sees each visitor's own address.
if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.set("view engine", "ejs");
app.set("views", path.join(ROOT, "views"));
app.disable("x-powered-by");
app.use(securityHeaders);
app.use(express.urlencoded({ extended: false, limit: "100kb" }));
app.use("/static", express.static(path.join(ROOT, "public")));

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
app.locals.money = (n: number) => "₹" + inr.format(Math.round(n));
app.locals.short = (n: number) => { const a = Math.abs(n), s = n < 0 ? "-" : ""; return a >= 1e7 ? `${s}₹${(a / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `${s}₹${(a / 1e5).toFixed(1)} L` : s + "₹" + inr.format(Math.round(a)); };
app.locals.pct = (n: number | null | undefined, d = 0) => (n == null ? "—" : (n * 100).toFixed(d) + "%");
app.locals.regions = REGIONS;
app.locals.num = (n: number, d = 0) => n.toLocaleString("en-IN", { maximumFractionDigits: d });

// Load session -> res.locals.auth
app.use((req, res, next) => {
  const tok = parseCookies(req.headers.cookie)[COOKIE];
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

// CSRF: every authenticated POST must carry the session's token. The ONLY exception is the file upload (its body cannot be
// read until the file parser has run), and that handler checks the token itself. Exempting every multipart request would let
// another site submit a multipart form to any route (for example "remove user") without a token.
const UPLOAD_PATH = /^(?:\/admin\/orgs\/\d+)?\/imports$/;
app.use((req, res, next) => {
  if (req.method === "POST" && res.locals.auth && req.path !== "/login") {
    const upload = UPLOAD_PATH.test(req.path) && req.is("multipart/form-data");
    if (!upload && !safeEqual(req.body?._csrf, res.locals.auth.csrf)) { audit("csrf_rejected", req, { path: req.path, user: res.locals.auth.email }); res.status(403).render("error", { message: "That form has expired. Go back, reload the page and try again." }); return; }
  }
  next();
});

const requireLogin = (_req: Request, res: Response, next: NextFunction) =>
  res.locals.auth ? next() : res.redirect("/login");
const requireAdmin = (_req: Request, res: Response, next: NextFunction) =>
  res.locals.auth?.role === "admin" ? next() : res.status(403).render("error", { message: "Admins only." });

// ---- login: failures are counted per address and per account, so one address cannot hammer many accounts and a botnet cannot hammer one ----
app.get("/login", (_req, res) => res.render("login", { error: null }));
app.post("/login", async (req, res) => {
  const email = String(req.body.email ?? "").trim().slice(0, 254).toLowerCase(), ipKey = "ip:" + (req.ip ?? "?"), acctKey = "acct:" + email;
  if (throttle.blocked(ipKey, LIMITS.perIp) || throttle.blocked(acctKey, LIMITS.perAccount)) {
    audit("login_blocked", req, { email });
    return void res.status(429).render("login", { error: "Too many attempts. Try again in 15 minutes." });
  }
  const user = one<{ id: number; pw_hash: string; role: string }>("SELECT id,pw_hash,role FROM users WHERE email=?", email);
  const password = String(req.body.password ?? "").slice(0, 200);
  const ok = await bcrypt.compare(password, user?.pw_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    throttle.fail(ipKey); throttle.fail(acctKey);
    audit("login_failed", req, { email });
    return void res.status(401).render("login", { error: "Incorrect email or password." });
  }
  throttle.clear(acctKey);
  if (Number(user.pw_hash.slice(4, 6)) < BCRYPT_COST) run("UPDATE users SET pw_hash=? WHERE id=?", await bcrypt.hash(password, BCRYPT_COST), user.id);   // upgrade older hashes quietly
  const token = crypto.randomBytes(32).toString("hex");
  run("INSERT INTO sessions(token_hash,user_id,csrf,expires) VALUES(?,?,?,?)", sha(token), user.id, crypto.randomBytes(16).toString("hex"), Date.now() + SESSION_MS);
  run("DELETE FROM sessions WHERE user_id=? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=? ORDER BY expires DESC LIMIT 10)", user.id, user.id);
  audit("login", req, { email, role: user.role });
  res.setHeader("Set-Cookie", `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${PROD ? "; Secure" : ""}`);
  res.redirect(user.role === "admin" ? "/admin" : "/");
});
app.post("/logout", requireLogin, (req, res) => {
  run("DELETE FROM sessions WHERE token_hash=?", res.locals.auth.tokenHash);
  audit("logout", req, { user: res.locals.auth.email });
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${PROD ? "; Secure" : ""}`);
  res.redirect("/login");
});

// ---- your own account: change password (every other session of yours is signed out) ----
app.get("/account", requireLogin, (_req, res) => { const f = takeFlash(res); res.render("account", { msg: f.msg, err: f.err }); });
app.post("/account/password", requireLogin, async (req, res) => {
  const me = res.locals.auth as Auth, back = (k: "msg" | "err", m: string) => { flash(res, k, m); res.redirect("/account"); };
  const row = one<{ pw_hash: string }>("SELECT pw_hash FROM users WHERE id=?", me.id);
  const current = String(req.body.current ?? ""), next = String(req.body.next ?? "");
  if (!row || !(await bcrypt.compare(current.slice(0, 200), row.pw_hash))) { audit("password_change_failed", req, { user: me.email }); return back("err", "Your current password is not right."); }
  if (next !== String(req.body.again ?? "")) return back("err", "The two new passwords do not match.");
  const bad = passwordProblem(next, me.email); if (bad) return back("err", bad);
  if (next === current) return back("err", "Choose a password you have not used here before.");
  run("UPDATE users SET pw_hash=? WHERE id=?", await bcrypt.hash(next, BCRYPT_COST), me.id);
  run("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", me.id, me.tokenHash);
  audit("password_changed", req, { user: me.email });
  back("msg", "Password changed. Any other devices you were signed in on have been signed out.");
});

// ---- admin ----
const adminBack = (res: Response, kind: "msg" | "err", m: string) => { flash(res, kind, m); res.redirect("/admin"); };
app.get("/admin", requireLogin, requireAdmin, (_req, res) => {
  const orgs = all<Org>("SELECT * FROM orgs ORDER BY name").map((o) => ({ ...o, kpi: orgSummary(o.id) }));
  const users = all<{ id: number; email: string; name: string; role: string; org_name: string | null }>(
    "SELECT u.id,u.email,u.name,u.role,o.name org_name FROM users u LEFT JOIN orgs o ON o.id=u.org_id ORDER BY u.role,u.email");
  res.render("admin", { orgs, users, ...takeFlash(res) });
});
app.post("/admin/orgs", requireLogin, requireAdmin, (req, res) => {
  const name = String(req.body.name ?? "").trim().slice(0, 120);
  if (!name) return adminBack(res, "err", "Company name is required.");
  const region = isRegion(req.body.region) ? req.body.region : "TN";
  run("INSERT INTO orgs(name,city,region) VALUES(?,?,?)", name, String(req.body.city ?? "").trim().slice(0, 80) || null, region);
  audit("org_created", req, { by: res.locals.auth.email, name });
  adminBack(res, "msg", `Company "${name}" created.`);
});
app.post("/admin/orgs/:id/region", requireLogin, requireAdmin, (req, res) => {
  if (!isRegion(req.body.region) || !one("SELECT id FROM orgs WHERE id=?", Number(req.params.id))) return adminBack(res, "err", "Pick a valid region.");
  run("UPDATE orgs SET region=? WHERE id=?", req.body.region, Number(req.params.id));
  audit("org_region_changed", req, { by: res.locals.auth.email, org: Number(req.params.id), region: req.body.region });
  adminBack(res, "msg", "Region updated. Season forecasts now use that region's calendar.");
});
app.post("/admin/users", requireLogin, requireAdmin, (req, res) => {
  const { name, password, role, org_id } = req.body as Record<string, string>;
  const email = String(req.body.email ?? "").trim().slice(0, 254).toLowerCase();
  const fail = (m: string) => adminBack(res, "err", m);
  if (!EMAIL_RE.test(email) || !String(name ?? "").trim()) return fail("Name and a valid email are required.");
  const bad = passwordProblem(password, email); if (bad) return fail(bad);
  if (role !== "admin" && role !== "user") return fail("Invalid role.");
  const orgId = role === "admin" ? null : Number(org_id);
  if (role === "user" && !one("SELECT id FROM orgs WHERE id=?", orgId)) return fail("Pick a company for this user.");
  if (one("SELECT id FROM users WHERE email=?", email)) return fail("That email is already registered.");
  run("INSERT INTO users(org_id,email,name,role,pw_hash,created_at) VALUES(?,?,?,?,?,?)", orgId, email, name.trim().slice(0, 100), role, bcrypt.hashSync(password, BCRYPT_COST), Date.now());
  audit("user_created", req, { by: res.locals.auth.email, email, role, org: orgId });
  adminBack(res, "msg", `User ${email} created.`);
});
app.post("/admin/users/:id/delete", requireLogin, requireAdmin, (req, res) => {
  const id = Number(req.params.id), target = one<{ email: string; role: string }>("SELECT email,role FROM users WHERE id=?", id);
  if (!target) return adminBack(res, "err", "That user no longer exists.");
  if (id === res.locals.auth.id) return adminBack(res, "err", "You can't delete your own account.");
  if (target.role === "admin" && (one<{ n: number }>("SELECT COUNT(*) n FROM users WHERE role='admin'")?.n ?? 0) <= 1) return adminBack(res, "err", "That is the last admin account.");
  run("DELETE FROM users WHERE id=?", id);                                  // their sessions go with them (ON DELETE CASCADE)
  audit("user_deleted", req, { by: res.locals.auth.email, email: target.email });
  adminBack(res, "msg", "User removed.");
});

// ---- company pages: customers see their own company (from the session); admins pick one in the URL ----
const userOrg = (_req: Request, res: Response) => (res.locals.auth.orgId ? one<Org>("SELECT * FROM orgs WHERE id=?", res.locals.auth.orgId) : undefined);
const adminOrg = (req: Request) => one<Org>("SELECT * FROM orgs WHERE id=?", Number(req.params.id));
const customerOnly = (_req: Request, res: Response, next: NextFunction) => (res.locals.auth.role === "user" ? next() : res.redirect("/admin"));
mountOrgPages(app, { prefix: "", resolve: userOrg, guard: customerOnly, requireLogin });
mountOrgPages(app, { prefix: "/admin/orgs/:id", resolve: adminOrg, guard: requireAdmin, requireLogin });

app.use((_req, res) => res.status(404).render("error", { message: "Page not found." }));

// Never show a stack trace or internal detail to a visitor; log it here instead.
app.use((err: Error & { status?: number; statusCode?: number }, req: Request, res: Response, next: NextFunction) => {
  const code = err.status ?? err.statusCode ?? 500;
  if (code >= 500) console.error("ERROR", req.method, req.path, err.stack ?? err);
  if (res.headersSent) return next(err);
  res.status(code >= 400 && code < 600 ? code : 500).render("error", { message: code >= 500 ? "Something went wrong on our side. Try again; if it keeps happening, tell your administrator." : "That request could not be read. Reload the page and try again." });
});

// Housekeeping: expired sessions, old throttle entries and unread one-time messages.
setInterval(() => { run("DELETE FROM sessions WHERE expires<?", Date.now()); throttle.sweep(); sweepFlashes(); }, 10 * 60e3).unref();

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => console.log(`Cashflow dashboard on http://localhost:${port}${PROD ? " (production)" : ""}`));
server.headersTimeout = 20e3; server.requestTimeout = 10 * 60e3; server.keepAliveTimeout = 5e3;   // slow-connection limits; uploads of 80 MB still fit
