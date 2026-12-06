/**
 * Import Quanto files from the command line:
 *   DB_PATH=/some/where.db node src/importcli.ts <org name> file1.xlsx file2.xlsx ...
 * Creates the company if it doesn't exist. Sales files first, then stock, is the friendliest order but any order works.
 */
import fs from "node:fs";
import path from "node:path";
import { all, one, run } from "./db.ts";
import { idle, startImport } from "./importer.ts";

const [orgName, ...files] = process.argv.slice(2);
if (!orgName || !files.length) { console.error("usage: node src/importcli.ts <org name> <file.xlsx>..."); process.exit(1); }
let org = one<{ id: number }>("SELECT id FROM orgs WHERE name=?", orgName);
if (!org) org = { id: Number(run("INSERT INTO orgs(name) VALUES(?)", orgName).lastInsertRowid) };
const t0 = Date.now();
// work on copies: the importer deletes the files it is handed
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "imp-"));
const uploads = files.map((f) => { const p = path.join(tmp, path.basename(f)); fs.copyFileSync(f, p); return { path: p, name: path.basename(f) }; });
const ids = startImport(org.id, "cli", uploads);
const timer = setInterval(() => {
  const done = all<{ status: string }>("SELECT status FROM imports WHERE id IN (" + ids.join(",") + ")").filter((r) => r.status === "done" || r.status === "failed").length;
  process.stdout.write(`\r${done}/${ids.length} files  ${Math.round((Date.now() - t0) / 1000)}s `);
}, 2000);
await idle(); clearInterval(timer);
console.log();
for (const r of all<{ filename: string; status: string; message: string; rows_rejected: number }>("SELECT * FROM imports WHERE org_id=? ORDER BY id", org.id))
  console.log(`${r.status.padEnd(7)} ${r.filename}  ${r.message ?? ""}${r.rows_rejected ? `  (${r.rows_rejected} rows rejected)` : ""}`);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`done in ${Math.round((Date.now() - t0) / 1000)}s`);
