/**
 * Company pages. The same handlers serve a customer (company taken from the session, never the URL) and an
 * admin (company taken from the URL), so each page exists once.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import multer from "multer";
import { all, changes, one } from "./db.ts";
import { applyBatch, batchCsv, batchLots, clearanceView, GST, LADDER } from "./clearance.ts";
import { startImport } from "./importer.ts";
import { snapshotDateFromName } from "./quanto.ts";
import { monthCoverage, monthLabel } from "./coverage.ts";
import { buyPlan, DEFAULT_COVER, hasStock, overview, scorecards } from "./reports.ts";
import { planWorkbook } from "./planbook.ts";
import { cashflow } from "./cashflow.ts";
import { cached, dueForRetag, findRetags, FLAGS, RETAG, retagPatterns, retagSummary, setRetagAfter } from "./retag.ts";
import { retagWorkbook } from "./retagbook.ts";
import { bundlesAndCampaigns, itemName } from "./bundles.ts";
import { band, setTag, SUPPLIER, supplierBase, supplierReview } from "./supplierreview.ts";
import { supplierWorkbook } from "./supplierbook.ts";
import { purchaseTips, runDown } from "./tips.ts";
import { addDays, calendarCovers, eventNote, isRegion, REGIONS } from "./calendar.ts";
import type { Region } from "./calendar.ts";
import { audit, flash, safeEqual, takeFlash } from "./security.ts";
import { inspectXlsx } from "./zipcheck.ts";
import { buildModel, CATEGORY_NAMES, categoryOf, monthlyRevenueForecast, seasonRatio, upcoming, weeklyView, yearOnYear } from "./seasonality.ts";

const regionOf = (org: Org): Region => (isRegion(org.region) ? org.region : "TN");
/** The season model for a company plus the date its coming-month figures start from. */
function seasonFor(org: Org) {
  const m = buildModel(org.id, regionOf(org));
  const from = m.end ? addDays(m.end, 1) : new Date().toISOString().slice(0, 10);
  const next = m.enough ? upcoming(m, from, 45, regionOf(org)).filter((u) => u.occ.kind === "festival" || u.occ.start <= addDays(from, 30)).sort((a, b) => a.daysTo - b.daysTo)[0] : undefined;
  const label = next ? (next.daysTo > 0 ? `${next.occ.name} in ${next.daysTo} days` : `${next.occ.name} season now`) : "";
  return { m, from, label };
}

export interface Org { id: number; name: string; city: string | null; region: string }
type Resolve = (req: Request, res: Response) => Org | undefined;
type Guard = (req: Request, res: Response, next: NextFunction) => void;

// A private folder per process (mode 0700): uploads are other people's company data and must not be readable by other users of the machine.
const UPLOAD_DIR = process.env.UPLOAD_DIR ? (fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true, mode: 0o700 }), process.env.UPLOAD_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), "cashflow-uploads-"));
const MAX_FILE_MB = 80, MAX_REQUEST_MB = 800, MAX_PENDING_IMPORTS = 60;
const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 40, fields: 10 },
  fileFilter: (_req, file, cb) => (/\.xlsx$/i.test(file.originalname) ? cb(null, true) : cb(new Error(`"${file.originalname}" isn't an .xlsx file. In Quanto, export the report to Excel (.xlsx).`))),
});

/** An .xlsx is a zip with a workbook inside. Refuses other files with that name, and archives that would inflate to an unreasonable size. */
function xlsxProblem(file: string, name: string): string | null {
  const v = inspectXlsx(file);
  if (v.ok) return null;
  return v.why === "too-big" ? `"${name}" is far larger than any Quanto report once opened. Export a smaller date range.` : `"${name}" isn't a real Excel (.xlsx) file.`;
}

const num = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) && v !== "" && v != null ? Math.min(hi, Math.max(lo, n)) : d; };
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export function mountOrgPages(app: Express, o: { prefix: string; resolve: Resolve; guard: Guard; requireLogin: Guard }) {
  const { prefix, resolve, guard, requireLogin } = o;
  const admin = !!prefix;
  const base = (org: Org) => (admin ? `/admin/orgs/${org.id}` : "");
  const notFound = (res: Response) => res.status(404).render("error", { message: "Company not found." });
  const page = (sub: string, h: (org: Org, req: Request, res: Response) => void) =>
    app.get(prefix + sub || "/", requireLogin, guard, (req, res) => { const org = resolve(req, res); if (!org) return void notFound(res); h(org, req, res); });
  const common = (org: Org, tab: string) => ({ org, adminView: admin, base: base(org), tab, stock: hasStock(org.id) });

  page("", (org, _req, res) => res.render("dashboard", { ...common(org, "overview"), m: overview(org.id), today: new Date().toISOString().slice(0, 10) }));

  page("/cash-flow", (org, _req, res) => res.render("cashflow", { ...common(org, "cash-flow"), cf: cashflow(org.id, regionOf(org)) }));

  page("/po-tips", (org, req, res) => {
    const sn = seasonFor(org);
    const t = purchaseTips(org.id, undefined, { season: (secs) => seasonRatio(sn.m, secs.length ? categoryOf(secs[0]) : "ALL", sn.from) }), all_ = req.query.all === "1";
    const list = t.brands.filter((b) => all_ || b.kind !== "Too little data"), n = Math.round(num(req.query.n, 40, 20, 400));
    res.render("potips", { ...common(org, "po-tips"), seasonLabel: sn.label, regionName: REGIONS[regionOf(org)], t, shown: list.slice(0, n), n, total: list.length, more: list.length - n, showAll: all_, hidden: t.brands.length - t.brands.filter((b) => b.kind !== "Too little data").length });
  });

  page("/season", (org, _req, res) => {
    const sn = seasonFor(org), region = regionOf(org), m = sn.m;
    const up = m.enough ? upcoming(m, sn.from, 120, region).sort((a, b) => a.daysTo - b.daysTo) : [];
    const learned = [...m.lifts.values()].filter((l) => l.category === "ALL").sort((a, b) => b.seen - a.seen || Math.abs(Math.log(b.lift)) - Math.abs(Math.log(a.lift)));
    res.render("season", { ...common(org, "season"), m, from: sn.from, up, learned, regionName: REGIONS[region], weekly: weeklyView(org.id, m).weeks,
      yoy: m.start ? yearOnYear(org.id, m.end, m.start) : null, yoyLevel: m.yoy(), names: CATEGORY_NAMES, note: eventNote, covers: calendarCovers(sn.from) && calendarCovers(addDays(sn.from, 120)) });
  });

  page("/forecast", (org, _req, res) => {
    const sn = seasonFor(org), periods = monthlyRevenueForecast(sn.m), total = periods.reduce((sum, p) => sum + p.revenue, 0);
    res.render("forecast", { ...common(org, "forecast"), m: sn.m, periods, total, covers: periods.length > 0 && calendarCovers(periods[0].from) && calendarCovers(periods.at(-1)!.to) });
  });

  page("/suppliers", (org, req, res) => {
    if (!hasStock(org.id)) return void res.redirect(`${base(org)}/po-tips`);
    const by = ["supplier", "brand", "section"].includes(String(req.query.by)) ? String(req.query.by) as "supplier" | "brand" | "section" : "supplier";
    const sc = scorecards(org.id), all_ = req.query.all === "1";
    const rows = sc[by].filter((r) => all_ || r.verdict !== "Too little data");
    res.render("suppliers", { ...common(org, "suppliers"), sc, by, rows: rows.slice(0, 150), total: rows.length, showAll: all_ });
  });

  page("/buy-plan", (org, req, res) => {
    if (!hasStock(org.id)) return void res.redirect(`${base(org)}/po-tips`);
    const sn = seasonFor(org), uplift = num(req.query.adjust, 0, -80, 200) / 100, cover = num(req.query.cover, DEFAULT_COVER, 30, 180);
    res.render("buyplan", { ...common(org, "buy-plan"), plan: buyPlan(org.id, uplift, cover, (sec) => seasonRatio(sn.m, categoryOf(sec), sn.from)), seasonLabel: sn.label, adjust: Math.round(uplift * 100), cover, defaultCover: DEFAULT_COVER });
  });
  app.get(prefix + "/buy-plan/export", requireLogin, guard, async (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    if (!hasStock(org.id)) return void res.redirect(`${base(org)}/po-tips`);
    const sn = seasonFor(org), adjust = num(req.query.adjust, 0, -80, 200), cover = num(req.query.cover, DEFAULT_COVER, 30, 180);
    const season = (sec: string) => seasonRatio(sn.m, categoryOf(sec), sn.from);
    const plan = buyPlan(org.id, adjust / 100, cover, season);
    const tips = purchaseTips(org.id, undefined, { season: (secs) => seasonRatio(sn.m, secs.length ? categoryOf(secs[0]) : "ALL", sn.from) });
    const book = await planWorkbook(plan, tips, { company: org.name, cover, adjust: Math.round(adjust) });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="buy-plan-${plan.through}.xlsx"`);
    res.send(book);
  });

  // ---- clearance ----
  page("/clearance", (org, _req, res) => {
    if (!hasStock(org.id)) return void res.render("clearance-steps", { ...common(org, "clearance"), r: runDown(org.id), ladder: LADDER });
    res.render("clearance", { ...common(org, "clearance"), v: clearanceView(org.id), ladder: LADDER, gst: GST, msg: takeFlash(res).msg });
  });
  app.get(prefix + "/clearance/export", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const lots = batchLots(org.id, String(req.query.key ?? ""));
    if (!lots.length) return void res.status(404).render("error", { message: "That batch no longer exists. It may already have been applied." });
    const name = `clearance-${lots[0].stage}-${lots[0].section}-${lots[0].supplier}`.replace(/[^A-Za-z0-9-]+/g, "_");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}.csv"`);
    res.send(batchCsv(lots));
  });
  app.post(prefix + "/clearance/apply", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const r = applyBatch(org.id, String(req.body.key ?? ""), res.locals.auth.email);
    const msg = r ? `Recorded: ${r.lots} lots moved up the ladder. Export the CSV to reprice them in your billing software.` : "That batch is no longer open. It may already have been applied.";
    audit("clearance_applied", req, { org: org.id, by: res.locals.auth.email, lots: r?.lots ?? 0 });
    flash(res, "msg", msg); res.redirect(`${base(org)}/clearance`);
  });

  // ---- retagging: price cuts found, red flags, what is due, patterns; bundles and campaigns for slow stock ----
  const retagData = (org: Org) => cached(org.id, "retag", () => {
    const r = findRetags(org.id);
    return { r, sum: retagSummary(r.list), due: r.stock ? dueForRetag(org.id, r.after) : null, pat: retagPatterns(org.id, r.list) };
  });
  const bundleData = (org: Org) => cached(org.id, "bundles", () => bundlesAndCampaigns(org.id));
  page("/retag", (org, req, res) => {
    const d = retagData(org), by = ["supplier", "brand", "section", "month"].includes(String(req.query.by)) ? String(req.query.by) as "supplier" | "brand" | "section" | "month" : "supplier";
    res.render("retag", { ...common(org, "retag"), ...d, by, flags: FLAGS, rule: RETAG, msg: takeFlash(res).msg });
  });
  app.get(prefix + "/retag/export", requireLogin, guard, async (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const d = retagData(org);
    const book = await retagWorkbook({ company: org.name, ...d, b: bundleData(org) });
    audit("retag_report_downloaded", req, { org: org.id, by: res.locals.auth.email });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="retag-report-${d.r.through}.xlsx"`);
    res.send(book);
  });
  app.post(prefix + "/retag/settings", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const v = Number(req.body.after), ok = setRetagAfter(org.id, v, res.locals.auth.email);
    audit("retag_rule_changed", req, { org: org.id, by: res.locals.auth.email, after: ok ? v : null });
    flash(res, "msg", ok ? `Saved: a lot is due for a retag after ${v} days in stock with no sale.` : "Choose one of the listed numbers of days.");
    res.redirect(`${base(org)}/retag`);
  });
  page("/bundles", (org, _req, res) => res.render("bundles", { ...common(org, "bundles"), b: bundleData(org), itemName, rule: RETAG }));

  // ---- supplier review: ranking, money stuck, reorders, cost creep, like-for-like, brands, new suppliers, groups ----
  const reviewData = (org: Org) => cached(org.id, "suppliers", () => supplierReview(org.id, cached(org.id, "supplier-base", () => supplierBase(org.id), { tags: false })));
  page("/supplier-review", (org, req, res) => {
    if (!hasStock(org.id)) return void res.redirect(`${base(org)}/po-tips`);
    const show = ["all", "grow", "review"].includes(String(req.query.show)) ? String(req.query.show) : "all";
    res.render("supplierreview", { ...common(org, "supplier-review"), r: reviewData(org), history: changes(org.id, ["group", "brand", "checked"]), show, rule: SUPPLIER, band, msg: takeFlash(res).msg });
  });
  app.get(prefix + "/supplier-review/export", requireLogin, guard, async (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    if (!hasStock(org.id)) return void res.redirect(`${base(org)}/po-tips`);
    const r = reviewData(org), book = await supplierWorkbook(org.name, r, changes(org.id, ["group", "brand", "checked"], 1000));
    audit("supplier_report_downloaded", req, { org: org.id, by: res.locals.auth.email });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="supplier-review-${r.asOf}.xlsx"`);
    res.send(book);
  });
  // the owner's confirmations: one business group for several supplier names, brand class, a new supplier's form checked
  const text = (v: unknown, max = 80) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
  const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => text(x, 120)).filter(Boolean).slice(0, 12);
  const known = (orgId: number, names: string[]) => { const ok = new Set(all<{ supplier: string }>("SELECT DISTINCT supplier FROM lots WHERE org_id=? AND supplier IN (SELECT value FROM json_each(?))", orgId, JSON.stringify(names)).map((r) => r.supplier)); return names.filter((n) => ok.has(n)); };
  app.post(prefix + "/supplier-review/group", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const by = res.locals.auth.email, name = text(req.body.name).toUpperCase(), names = known(org.id, list(req.body.s));
    if (req.body.remove) { for (const n of names) setTag(org.id, "group", n, null, by); flash(res, "msg", `Removed ${names.length} name${names.length === 1 ? "" : "s"} from their group.`); }
    else if (name && names.length >= 2) { for (const n of names) setTag(org.id, "group", n, name, by); flash(res, "msg", `Saved: ${names.length} supplier names are now studied together as ${name}.`); }
    else flash(res, "msg", "Tick at least two supplier names and give the group a name.");
    audit("supplier_group_changed", req, { org: org.id, by, group: name || null, names, removed: !!req.body.remove });
    res.redirect(`${base(org)}/supplier-review#groups`);
  });
  app.post(prefix + "/supplier-review/brand", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const brand = text(req.body.brand, 120), v = ["branded", "own", ""].includes(String(req.body.v)) ? String(req.body.v) : null;
    const exists = !!one("SELECT 1 FROM lots WHERE org_id=? AND brand=? LIMIT 1", org.id, brand);
    if (exists && v !== null) setTag(org.id, "brand", brand, v || null, res.locals.auth.email);
    audit("brand_class_changed", req, { org: org.id, by: res.locals.auth.email, brand, to: v });
    flash(res, "msg", exists && v !== null ? `Saved: ${brand} is ${v === "branded" ? "a national brand" : v === "own" ? "a supplier's own label" : "back to the automatic choice"}.` : "That brand is not in your data.");
    res.redirect(`${base(org)}/supplier-review#brands`);
  });
  app.post(prefix + "/supplier-review/check", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    const name = text(req.body.name, 120), note = text(req.body.note, 160), undo = !!req.body.undo;
    const exists = !!one("SELECT 1 FROM lots WHERE org_id=? AND supplier=? LIMIT 1", org.id, name) || !!one("SELECT 1 FROM supplier_tags WHERE org_id=? AND kind='group' AND value=? LIMIT 1", org.id, name);
    if (exists && !undo && !note) { flash(res, "msg", `Enter the validation form number or reference for ${name}, so the check can be traced.`); return void res.redirect(`${base(org)}/supplier-review#new`); }
    if (exists) setTag(org.id, "checked", name, undo ? null : `${note} (${new Date().toISOString().slice(0, 10)})`, res.locals.auth.email);
    audit("supplier_checked", req, { org: org.id, by: res.locals.auth.email, supplier: name, undo });
    flash(res, "msg", exists ? (undo ? `Cleared the check on ${name}.` : `Recorded: ${name}'s validation form was checked.`) : "That supplier is not in your data.");
    res.redirect(`${base(org)}/supplier-review#new`);
  });

  // ---- imports ----
  const monthOk = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
  const importsPage = (org: Org, res: Response, extra0: { msg?: string | null; err?: string | null; month?: string | null; replace?: boolean; selected?: string | null } = {}) => {
    const f = takeFlash(res), extra = { ...extra0, msg: extra0.msg ?? f.msg, err: extra0.err ?? f.err };
    const list = all<{ id: number; filename: string; kind: string | null; status: string; rows_read: number; rows_loaded: number; rows_rejected: number; period_from: string | null; period_to: string | null; message: string | null; rejects: string | null; warnings: string | null; uploaded_by: string; created_at: number }>(
      "SELECT * FROM imports WHERE org_id=? ORDER BY id DESC LIMIT 60", org.id);
    const cov2 = monthCoverage(org.id, new Date().toISOString().slice(0, 10));
    const want = extra.selected ?? (extra.month && monthOk(extra.month) ? extra.month + (extra.replace ? "!r" : "") : null);
    const selected = want !== null && (want === "" || cov2.optionValues.has(want)) ? want : cov2.suggest ?? (cov2.stockDue ? cov2.stockDue + "!r" : "");
    const busy = list.some((i) => i.status === "queued" || i.status === "running");
    const cov = one<{ a: string | null; b: string | null }>("SELECT MIN(day) a, MAX(day) b FROM sales_lines WHERE org_id=?", org.id);
    const snaps = all<{ snap: string }>("SELECT snap FROM stock_snapshots WHERE org_id=? ORDER BY snap DESC LIMIT 6", org.id).map((s) => s.snap);
    res.render("imports", { ...common(org, "imports"), list: list.map((i) => ({ ...i, rejectList: i.rejects ? JSON.parse(i.rejects) as { row: number; reason: string }[] : [], warnList: i.warnings ? JSON.parse(i.warnings) as string[] : [] })), busy, cov, snaps, msg: extra.msg ?? null, err: extra.err ?? null, maxMb: MAX_FILE_MB, cov2, selected, monthName: monthLabel });
  };
  page("/imports", (org, req, res) => importsPage(org, res, { month: req.query.month as string | undefined, replace: req.query.replace === "1" }));

  app.post(prefix + "/imports", requireLogin, guard, (req, res) => {
    const org = resolve(req, res); if (!org) return void notFound(res);
    // Refuse oversized requests before reading them, and a runaway backlog of queued imports.
    if (Number(req.headers["content-length"] ?? 0) > MAX_REQUEST_MB * 1024 * 1024) return void res.status(413).render("error", { message: `That upload is larger than ${MAX_REQUEST_MB} MB in total. Upload fewer files at a time.` });
    if ((one<{ n: number }>("SELECT COUNT(*) n FROM imports WHERE org_id=? AND status IN ('queued','running')", org.id)?.n ?? 0) >= MAX_PENDING_IMPORTS) return void res.status(429).render("error", { message: "Many files are still being read. Wait for them to finish, then upload more." });
    // The global CSRF check can't read a multipart body, so it is checked here once the form has been parsed.
    upload.array("files", 40)(req, res, (err?: unknown) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      const drop = () => files.forEach((f) => fs.rm(f.path, { force: true }, () => {}));
      if (!safeEqual(req.body?._csrf, res.locals.auth.csrf)) { drop(); audit("csrf_rejected", req, { path: req.path, user: res.locals.auth.email }); return void res.status(403).render("error", { message: "That form has expired. Go back, reload the page and try again." }); }
      if (err) { drop(); const m = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE" ? `A file is larger than ${MAX_FILE_MB} MB. Export it as smaller date ranges and try again.` : err instanceof Error ? err.message : "Upload failed."; return void importsPage(org, res, { selected: typeof req.body?.target === "string" ? req.body.target : null, err: m }); }
      if (!files.length) return void importsPage(org, res, { selected: typeof req.body?.target === "string" ? req.body.target : null, err: "Choose at least one .xlsx file." });
      for (const f of files) { const why = xlsxProblem(f.path, path.basename(Buffer.from(f.originalname, "latin1").toString("utf8")).slice(0, 80)); if (why) { drop(); return void importsPage(org, res, { selected: typeof req.body?.target === "string" ? req.body.target : null, err: why }); } }
      const stockDate = isDate(req.body.stock_date) ? req.body.stock_date : null;
      const named = files.map((f) => ({ path: f.path, name: path.basename(Buffer.from(f.originalname, "latin1").toString("utf8")).slice(0, 200) }));
      const tgt = /^(\d{4}-(?:0[1-9]|1[0-2]))(!r)?$/.exec(String(req.body.target ?? ""));      // "2026-10" or "2026-10!r" (replace it)
      const expectMonth = tgt ? tgt[1] : monthOk(req.body.expect_month) ? req.body.expect_month : undefined;
      const replace = tgt ? !!tgt[2] : req.body.replace === "1";
      const today = new Date().toISOString().slice(0, 10);
      const monthEnd = expectMonth ? new Date(Date.UTC(+expectMonth.slice(0, 4), +expectMonth.slice(5), 0)).toISOString().slice(0, 10) : null;
      const stockDefault = monthEnd ? (monthEnd > today ? today : monthEnd) : undefined;
      startImport(org.id, res.locals.auth.email, named, stockDate, { strict: true, replace, expectMonth, stockDefault });
      audit("upload", req, { org: org.id, by: res.locals.auth.email, files: files.length, target: String(req.body.target ?? "") });
      flash(res, "msg", `${files.length} file${files.length > 1 ? "s" : ""} received. They are being read now. This page refreshes by itself.`);
      res.redirect(`${base(org)}/imports`);
    });
  });
}

export { snapshotDateFromName };
