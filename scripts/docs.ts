/**
 * Keeps the documentation in step with the code.
 *
 *   node scripts/docs.ts gen [--stage]    rewrite the GENERATED blocks and CHANGELOG.md; with --stage, `git add` what changed
 *   node scripts/docs.ts check [--staged] fail if generated blocks are stale, links are broken, client-data files are staged,
 *                                         or (with --staged) source changed without the document that describes it
 *
 * The git hook in .githooks/pre-commit runs both on every commit. Prose cannot be generated: for that, the DOC_MAP rule below
 * makes the committer update the right document or say, explicitly (DOCS_SKIP=1), that nothing needs updating.
 */
process.env.DB_PATH = ":memory:";           // importing the app's modules must never open or create a real database
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();

/** source files -> the documents that describe them (at least one of the documents must change with the source) */
export const DOC_MAP: { src: RegExp; docs: string[]; why: string }[] = [
  { src: /^src\/db\.ts$/, docs: ["DB-Schema.md"], why: "the database schema changed" },
  { src: /^src\/(quanto|importer)\.ts$/, docs: ["Data-Contract.md", "Architecture.md"], why: "how files are read or loaded changed" },
  { src: /^src\/(tips|reports|clearance|seasonality|calendar|retag|bundles|supplierreview)\.ts$/, docs: ["Architecture.md", "Evidence.md", "Domain.md"], why: "an engine or the calendar changed" },
  { src: /^src\/(pages|server)\.ts$/, docs: ["Architecture.md", "Runbook.md", "Plan.md"], why: "routes, access or security changed" },
];
const FORBIDDEN = /\.(db|db-wal|db-shm|sqlite|sqlite3|xlsx|xls|csv|rar|zip|7z)$/i;   // client exports and databases never go in git
const GENERATED = ["Architecture.md", "DB-Schema.md"];

function block(name: string, body: string) { return `<!-- BEGIN GENERATED:${name} (do not edit; run \`npm run docs:gen\`) -->\n${body.trim()}\n<!-- END GENERATED:${name} -->`; }
function replaceBlock(text: string, name: string, body: string, file: string) {
  const re = new RegExp(`<!-- BEGIN GENERATED:${name}[\\s\\S]*?<!-- END GENERATED:${name} -->`);
  if (!re.test(text)) throw new Error(`${file} has no GENERATED:${name} block. Add the BEGIN/END markers where it should appear.`);
  return text.replace(re, () => block(name, body));
}

async function schemaMd() {
  const { db, SCHEMA_VERSION } = await import("../src/db.ts");
  const q = (sql: string) => db.prepare(sql).all() as Record<string, string | number | null>[];
  const tables = q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => String(r.name));
  let out = `Schema version **${SCHEMA_VERSION}**. ${tables.length} tables: ${tables.map((t) => `\`${t}\``).join(", ")}.\n`;
  for (const t of tables) {
    const fks = new Map(q(`PRAGMA foreign_key_list(${t})`).map((f) => [String(f.from), `${f.table}.${f.to}${f.on_delete && f.on_delete !== "NO ACTION" ? " (on delete " + String(f.on_delete).toLowerCase() + ")" : ""}`]));
    out += `\n#### \`${t}\`\n\n| Column | Type | Null | Default | Key |\n|---|---|---|---|---|\n`;
    for (const c of q(`PRAGMA table_info(${t})`)) {
      const key = [c.pk ? "primary key" : "", fks.has(String(c.name)) ? `→ ${fks.get(String(c.name))}` : ""].filter(Boolean).join(", ");
      out += `| \`${c.name}\` | ${c.type || ""} | ${c.notnull ? "no" : "yes"} | ${c.dflt_value ?? ""} | ${key} |\n`;
    }
    const idx = q(`PRAGMA index_list(${t})`).map((i) => `${i.unique ? "unique " : ""}\`${i.name}\` (${q(`PRAGMA index_info(${i.name})`).map((x) => x.name).join(", ")})`);
    if (idx.length) out += `\nIndexes: ${idx.join("; ")}\n`;
  }
  return out;
}

function routesMd() {
  const rows: string[] = [];
  const scan = (file: string, re: RegExp, fmt: (m: RegExpExecArray) => [string, string]) => {
    for (const m of read(file).matchAll(re)) { const [method, p] = fmt(m as RegExpExecArray); rows.push(`| ${method} | \`${p}\` | ${file} |`); }
  };
  scan("src/pages.ts", /\bpage\("([^"]*)"/g, (m) => ["GET", "[/admin/orgs/:id]" + (m[1] || "/")]);
  scan("src/pages.ts", /app\.(get|post)\(prefix \+ "([^"]*)"/g, (m) => [m[1].toUpperCase(), "[/admin/orgs/:id]" + m[2]]);
  scan("src/server.ts", /app\.(get|post)\("([^"]+)"/g, (m) => [m[1].toUpperCase(), m[2]]);
  const seen = [...new Set(rows)];
  return "Company pages are mounted twice: for a customer at the path shown, and for an admin under `/admin/orgs/:id`.\n\n| Method | Path | Defined in |\n|---|---|---|\n" + seen.join("\n");
}

function modulesMd() {
  const files = ["src", "scripts"].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith(".ts")).map((f) => `${d}/${f}`)).sort();
  const rows = files.map((f) => {
    const m = /^\/\*\*\s*\n?([\s\S]*?)\*\//.exec(read(f));
    const first = m ? m[1].split("\n").map((l) => l.replace(/^\s*\*\s?/, "").trim()).find((l) => l && !l.startsWith("@")) ?? "" : "";
    return `| \`${f}\` | ${first.replace(/\|/g, "/")} |`;
  });
  return "| File | What it is (first line of its header comment) |\n|---|---|\n" + rows.join("\n");
}

async function constantsMd() {
  const [clr, tips, rep, sea, cal, qua, rt, sup] = await Promise.all(["clearance", "tips", "reports", "seasonality", "calendar", "quanto", "retag", "supplierreview"].map((m) => import(`../src/${m}.ts`)));
  const row = (name: string, v: unknown, where: string, what: string) => `| \`${name}\` | \`${typeof v === "object" ? JSON.stringify(v) : v}\` | ${where} | ${what} |`;
  return ["| Name | Value | In | Meaning |", "|---|---|---|---|",
    row("LADDER", clr.LADDER, "clearance.ts", "ages, idle days and markdown depths of the clearance ladder"),
    row("GST", clr.GST, "clearance.ts", "flat tax rate used for price floors until real tax data exists"),
    row("MIN_BRAND_SALES / MIN_BRAND_UNITS", `${tips.MIN_BRAND_SALES} / ${tips.MIN_BRAND_UNITS}`, "tips.ts", "least sales (₹) and pieces before a brand gets a verdict"),
    row("FAST_FRESH / FAST_AGED", `${tips.FAST_FRESH} / ${tips.FAST_AGED}`, "tips.ts", "Reorder freely: fresh-lot share at least, old-lot share below"),
    row("SLOW_FRESH / SLOW_AGED", `${tips.SLOW_FRESH} / ${tips.SLOW_AGED}`, "tips.ts", "Buy carefully: fresh-lot share below, or old-lot share at least"),
    row("DEFAULT_COVER", rep.DEFAULT_COVER, "reports.ts", "default target stock cover in days (a setting on the Buy plan page)"),
    row("CYCLE_DAYS", rep.CYCLE_DAYS, "reports.ts", "length of the buying cycle the plan covers"),
    row("TUNE.kPrior", sea.TUNE.kPrior, "seasonality.ts", "how many occurrences a starting estimate is worth when blending with a shop's own lifts"),
    row("PRIORS", sea.PRIORS, "seasonality.ts", "starting whole-shop lift per event (1 = no effect)"),
    row("CALENDAR_LAST_YEAR", cal.CALENDAR_LAST_YEAR, "calendar.ts", "last year the lunar festival date table covers"),
    row("MAX_ROWS", qua.MAX_ROWS, "quanto.ts", "most rows accepted in one uploaded file"),
    row("RETAG", rt.RETAG, "retag.ts", "what counts as a price cut, the flag thresholds, the default agreed retag days, and the bundle thresholds"),
    row("SUPPLIER", sup.SUPPLIER, "supplierreview.ts", "supplier review: windows, the ₹ to be ranked, money-stuck and reorder rules, cost-creep and markdown thresholds, price bands")].join("\n");
}

function changelogMd() {
  const log = git("log", "--pretty=format:%h\t%ad\t%s", "--date=short", "-n", "200").split("\n").filter(Boolean).map((l) => l.split("\t"));
  return `# Changelog\n\n_Generated from \`git log\` by \`npm run docs:gen\` on every commit (the newest commit appears after the next one). Do not edit._\n\n| Commit | Date | Change |\n|---|---|---|\n${log.map(([h, d, s]) => `| \`${h}\` | ${d} | ${s.replace(/\|/g, "/")} |`).join("\n")}\n`;
}

async function build(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  let db = read("DB-Schema.md"), ar = read("Architecture.md");
  db = replaceBlock(db, "schema", await schemaMd(), "DB-Schema.md");
  ar = replaceBlock(ar, "modules", modulesMd(), "Architecture.md");
  ar = replaceBlock(ar, "routes", routesMd(), "Architecture.md");
  ar = replaceBlock(ar, "constants", await constantsMd(), "Architecture.md");
  files["DB-Schema.md"] = db; files["Architecture.md"] = ar; files["CHANGELOG.md"] = changelogMd();
  return files;
}

const unstaged = (f: string) => { try { git("diff", "--quiet", "--", f); return false; } catch { return true; } };

async function gen(stage: boolean) {
  const files = await build();
  for (const [f, text] of Object.entries(files)) {
    const cur = fs.existsSync(path.join(ROOT, f)) ? read(f) : "";
    if (cur === text) continue;
    if (stage && unstaged(f) && f !== "CHANGELOG.md") throw new Error(`${f} has unstaged edits of yours; stage or stash them so the generated parts can be added safely, then commit again.`);
    fs.writeFileSync(path.join(ROOT, f), text);
    console.log(`docs: updated ${f}`);
    if (stage) git("add", f);
  }
}

async function check(staged: boolean) {
  const problems: string[] = [];
  const files = await build();
  for (const f of GENERATED) if (read(f) !== files[f]) problems.push(`${f} has stale generated blocks. Run: npm run docs:gen`);

  for (const f of fs.readdirSync(ROOT).filter((x) => x.endsWith(".md"))) {          // every relative link must point at a real file
    for (const m of read(f).matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
      const target = m[1];
      if (/^[a-z]+:/i.test(target) || target.startsWith("mailto:")) continue;
      if (!fs.existsSync(path.join(ROOT, target))) problems.push(`${f}: broken link to ${target}`);
    }
  }
  if (staged) {
    const list = git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n").filter(Boolean);
    for (const f of list) if (FORBIDDEN.test(f)) problems.push(`${f} must not be committed: client exports and databases stay out of git`);
    for (const rule of DOC_MAP) {
      const hit = list.filter((f) => rule.src.test(f));
      if (hit.length && !rule.docs.some((d) => list.includes(d))) problems.push(`${hit.join(", ")} changed (${rule.why}) but none of ${rule.docs.join(", ")} is in this commit. Update the one that describes the change, or run with DOCS_SKIP=1 and say why in the commit message.`);
    }
  }
  if (problems.length) { console.error("docs check failed:\n- " + problems.join("\n- ")); process.exit(1); }
  console.log("docs check: ok");
}

const [cmd, ...flags] = process.argv.slice(2);
if (cmd === "gen") await gen(flags.includes("--stage"));
else if (cmd === "check") await check(flags.includes("--staged"));
else { console.error("usage: node scripts/docs.ts gen [--stage] | check [--staged]"); process.exit(2); }
