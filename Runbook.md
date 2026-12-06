# Runbook

How to run, operate and look after the app. For why it is built this way see [Architecture.md](Architecture.md); for the data see
[Data-Contract.md](Data-Contract.md) and [DB-Schema.md](DB-Schema.md).

## 1. Running it

Requirements: **Node 22.18 or newer** (it runs TypeScript directly; 24 is what it was built on). No other services.

```bash
npm install            # also installs the git hook (see CLAUDE.md section 4)
npm start              # http://localhost:3000
npm run dev            # same, restarting on file changes
npm run reseed         # drop all data and rebuild the two sample companies
```

| Setting | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | port to listen on |
| `DB_PATH` | `data.db` | SQLite file. Use another path (or a scratch one) for experiments, never the real database |
| `NODE_ENV` | unset | set to `production` to mark session cookies `Secure` (needs HTTPS) |

The first start on an empty database seeds two sample companies (about 15 seconds). Sample logins are in `CLAUDE.md`.
Stopping the server: `pkill -f "node src/server.ts"` stops **every** local copy, including one someone else is testing; use a
separate `PORT` and `DB_PATH` for your own test servers.

## 2. Onboarding a new client

1. Sign in as an admin, **Admin → Companies → Add company**: name, city, and the **region** (Tamil Nadu, Kerala, Karnataka, or Andhra/Telangana). The region selects the festival calendar; it can be changed later on the same page.
2. **Admin → Users → Add a user**: role *Customer user*, pick the company, give a temporary password (8+ characters) and ask them to keep it private. (There is no password reset or forced change yet: Plan.md P0.)
3. The client signs in and uses **Import data** to upload each month's **sales report**. The page opens on the month due, with a slim timeline of what is uploaded; ask a new client for **as many older months as they have** and add them with "Have several older months to add?" (select all the files at once; each is read as its own month). More history means better season learning and brand tips. To load their past months in one go, use the command line (it accepts any date range): 
   `DB_PATH=data.db node src/importcli.ts "Company name" sales-*.xlsx [stock-*.xlsx]`
4. Check **Import data**: every file should say *done*; open "rows skipped" to see any rejected rows. Then look at **Overview**, **Purchase tips** and **Season**.
5. Tell the client the monthly routine: at month end, export **two** reports to Excel and upload them together on the Import page, choosing the month: that month's **sales report** and the **stock report as at the month end**. The pair is what shows both what was sold and what was bought (Cash flow tab). Sales alone still loads, with the purchase side marked as missing. For history, upload older months the same way (a stock report for each month end if they have it).

## 3. Backups

All data is the one SQLite file (plus `-wal`/`-shm` files while running). A consistent copy can be taken while the server runs:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(process.env.DB_PATH||'data.db').exec(\"VACUUM INTO 'backup-$(date +%F).db'\")"
```

Verify a backup with `PRAGMA integrity_check` (it should return `ok`). To restore: stop the app, replace the database file, delete the `-wal` and `-shm` files next to it, start the app.
Back up before every deploy and before any schema change. **A schema version change currently wipes the database** (see Plan.md P0: migrations), so a backup is not optional until that is fixed.
Keep backups out of git and off shared drives: they contain a client's sales.

## 4. Refreshing the festival calendar (every January)

The lunar festival dates are a table in `src/calendar.ts` (`DEFS`), valid to `CALENDAR_LAST_YEAR` (2028). The Season page warns when it has run out.

1. Get the dates for the new year from a public calendar and write down the source (the existing table came from timeanddate.com's India holiday lists). Needed: Diwali, Vijayadashami (Dasara), Onam, Ganesh/Vinayaka Chaturthi, Ugadi, Eid ul-Fitr, Bakrid. Eid dates are moon-sighted; check again nearer the date.
2. Append the dates to the `dates` arrays, raise `CALENDAR_LAST_YEAR`.
3. Solar dates (Pongal, Tamil New Year/Vishu, Christmas, Aadi, Margazhi) are rules and need no change. If a rule is wrong, fix it in `DEFS`.
4. Run `npm run typecheck`, then `npm run backtest:season` on a real-history database if you have one.
5. Commit. The hook regenerates the constants table, and it will ask for `Architecture.md`, `Evidence.md` or `Domain.md` to be in the commit; update `Domain.md` section 3 with the new Diwali dates.

## 5. Adding a region or an event

- **Event**: add an entry to `DEFS` in `src/calendar.ts` (id, kind `festival`/`lull`/`season`, regions, name, `before`/`after` window, dates or a fixed month-day or a window, a one-line note). Add a starting estimate to `PRIORS` in `src/seasonality.ts` only if there is evidence; otherwise leave it out (it defaults to 1, no effect) and let each shop's own history learn it. Update `Domain.md` section 3.
- **Region**: add the code to `Region`/`REGIONS` in `calendar.ts` and list it in the events that apply. The admin form picks it up automatically.
- Test on the sample companies and, if possible, a real history; record anything you learn in `Evidence.md`.

## 6. Deploying (single machine)

**Settings** (details and why in [Security.md](Security.md) section 5): `NODE_ENV=production`; `ADMIN_EMAIL` and `ADMIN_PASSWORD` for the very first start only (the server refuses to start an empty production database without them, and never creates demo users); `TRUST_PROXY=1` behind a tunnel or reverse proxy; `DB_PATH` on a backed-up volume.
Security events appear in the process output as `AUDIT {...}` lines (logins, failures, uploads, admin changes): keep them.

The full plan (host choice, cost, must-fixes, compressed backups, scaling) is in [Deployment.md](Deployment.md). In short:

- One process, one SQLite file: run it under a process manager, behind an HTTPS reverse proxy, with `NODE_ENV=production`.
- **Known gap: the login throttle uses the connecting address, and the app does not set `trust proxy`.** Behind a proxy every visitor looks like the same address, so ten failed logins from anyone lock everyone out for 15 minutes. Set `app.set("trust proxy", 1)` in `server.ts` (and test) before putting it behind a proxy.
- The login throttle and session list live in the process/database, which is fine for one process; scale-out needs shared storage first.
- Uploads are staged in the system temp directory (`cashflow-uploads`) and deleted after import.

## 7. Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| Import shows **"done, with notes"** | The file loaded but something makes insights thinner (a missing column, some unreadable rows) | Read the yellow notes on the Imports page; fix the export in Quanto if it matters and re-upload with Replace |
| Import says "Not accepted" | The file is the wrong kind, lacks a needed column, or most rows are unreadable | The message names what is missing; export again from Quanto with those columns |
| Import says "This file covers N months" | A web upload spans more than one calendar month (the first client's latest export ran 24 Oct to 22 Nov) | Export one calendar month at a time. For bulk history, or an odd range already exported, use the CLI |
| Import says "Sales for <month> are already uploaded" | One report per month is kept | If it is a corrected report, pick "<month>, replace" in the "This report is for" list and upload it on its own |
| Import says "can't tell which date it is for" | Only the command-line importer: a stock file with no `d.m.yyyy` in its name | On the web the date defaults to the end of the chosen month; for the CLI rename the file (`SHOP-30.11.2026.xlsx`) |
| Cash flow says "The purchase side is missing" | No stock report uploaded | Upload the month-end stock report on the Import page |
| Cash flow bought figure looks low for the latest month | The stock report is older than the sales (lots bought since are seen only once they sell) | Upload the stock report as at the month end; the page marks such months as a minimum |
| Import says "doesn't look like a Quanto report" | Wrong file, or the header row lacks `BARCODE` and `Qty` | Check the export; see Data-Contract.md |
| "This file can't be read in its current form" | A large workbook written by a tool the streaming reader can't follow | Open it in Excel, save as `.xlsx`, upload again |
| The rupee sign shows as `,Çπ` (or names look garbled) in Excel | An old CSV without the UTF-8 byte-order mark | Re-download the CSV from the current version; exports now start with the mark. For another tool, import as UTF-8 |
| Pages take 2 to 7 seconds | Reports compute on each view at full history (no cache yet) | Expected for now; Plan.md P1 (cache per company) |
| Numbers look wrong after a schema change | The schema version changed and the database was rebuilt | Restore from backup; sample data is regenerated |
| `ExperimentalWarning: SQLite` in the log | `node:sqlite` is still flagged experimental | Harmless |
| "Too many attempts" at sign-in | Eight wrong passwords for one account, or twenty from one address, in 15 minutes | Wait 15 minutes, or restart the process to clear the counters. Behind a proxy make sure `TRUST_PROXY=1` is set, or everyone shares one address |
| "That form has expired" | The page was open while the session ended, or a form was sent from another site | Reload the page and try again |
| A forgotten password | There is no email reset yet | An admin adds the person again under a new email, or removes and re-adds the user |
| Port already in use | Another copy is running | Use another `PORT`, or stop the other copy |
| Commit blocked by the docs hook | A document is stale or missing from the commit | Read the message; run `npm run docs:gen`; update the named document (CLAUDE.md section 4) |
| `git commit` hook not running | `core.hooksPath` not set | `npm install` or `git config core.hooksPath .githooks` |
