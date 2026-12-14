# Cashflow Management

Inventory cash-flow dashboard for textile retail: shows where cash is trapped in dead/excess stock,
what to buy (only items that are moving), and which brands earn their shelf space.

**Working on this code (human or agent)? Start with [CLAUDE.md](CLAUDE.md).** The documents:

| Document | What it is |
|---|---|
| [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) | entry point for agents: read order, rules, commands, and how documentation stays up to date |
| [Plan.md](Plan.md) | non-negotiable rules, how to verify a change, pitfalls, roadmap, decision log |
| [Architecture.md](Architecture.md) | stack and why, modules, engines, security (with generated route and constant tables) |
| [DB-Schema.md](DB-Schema.md) | database design (with a generated column reference) |
| [Data-Contract.md](Data-Contract.md) | the Quanto reports: columns, rules, quirks |
| [Domain.md](Domain.md) | textile retail and South Indian calendar terms; how to word advice |
| [Evidence.md](Evidence.md) | what was tested, what held up, what failed, how to re-run |
| [Runbook.md](Runbook.md) | run, onboard a client, back up, refresh the calendar, troubleshoot |
| [Security.md](Security.md) | security review: findings, fixes, what is still open, production settings, how to re-test |
| [Deployment.md](Deployment.md) | cheapest way to host it, what must be fixed first, backups and compression, how it scales (not built yet) |
| [CHANGELOG.md](CHANGELOG.md) | generated from git history |

## How we build (read this first)

**Build from first principles, and always from the shop owner's side of the screen.** Before adding a page, a column or a step, ask:
what does the owner need to *do* next, what is the least they must give us to get there, and what would confuse or slow them down?
Start from the problem (cash stuck in stock, margin lost to markdowns), not from a feature list or how other tools do it.

- **Keep the flow lean**: the owner's job is one upload a month (sales plus month-end stock). Everything else is worked out from that.
  Do not add an input, a form or a setting unless the result is clearly worth the effort it costs the owner.
- **Every screen ends in an action** in plain words, with the limit stated where there is one.
- **Never make the owner do our work**: if the data can answer it, compute it; if it can't, say what is missing once, simply.

A git hook (installed by `npm install`) regenerates the generated parts of the docs on every commit and blocks commits that leave
the docs behind or include client data files.

TypeScript on Node 22.18+ (runs `.ts` directly, no build step). Express + EJS + built-in `node:sqlite`.

```bash
npm install
npm start            # http://localhost:3000 (seeds sample data on first run)
npm run reseed       # rebuild sample data relative to today's date
npm run typecheck
```

## Demo logins (sample data only)

| Role | Email | Password |
|---|---|---|
| Admin | admin@demo.test | Admin#12345 |
| Customer (Sharma Textiles) | owner@sharma.test | Owner#12345 |
| Customer (Sharma Textiles) | buyer@sharma.test | Buyer#12345 |
| Customer (Rangoli Fabrics) | owner@rangoli.test | Owner#12345 |

## What it does

**The monthly model:** at the end of each month the client uploads that month's Quanto **sales report**: one report per month,
covering that one month, **plus a stock report as at month end**. Sales show what was sold; the stock report lets us rebuild what was bought (see Cash flow). Sales alone still works as a fallback, with less.

**Cash flow (both ends)**: Quanto has no purchase register, so the app rebuilds what was **bought** each month from the sales and
month-end stock reports (units sold plus units still in stock, times purchase rate), cross-checked against the change in stock value
(within about 4% on the first client). The **Cash flow** tab shows bought against sold, stock value and cover, and flags heavy buying
with no festival ahead. Purchases are estimates, and buying is not paying (supplier terms are unknown). Without a stock report the
bought side is simply not shown.

From sales alone:
- **Overview**: net sales and margin by month, discount, and how old the lots were when they sold.
- **Purchase tips**: for each brand, whether to reorder freely, buy as normal or buy carefully, the price range to buy in,
  and a ceiling per order. For brands with little history, the price range by product. The verdicts use two signals that
  held up when tested on a real retailer's history: the share of a brand's sales from fresh lots (under 60 days old) and
  from old lots (over 180 days). Trend, discount and margin are shown but never decide a verdict (they didn't predict).
- **Retagging**: every price cut found in the reports, red flags for the owner (below cost, cut and sold at once, too early, still selling),
  what sold within 7 and 30 days of each cut, which suppliers and brands get cut most, what is due under the shop's own rule (no sale for
  90 or 120 days, a setting), and an Excel report to keep and share. With a stock report it also finds cuts made by printing a new barcode,
  and stock that left without a sale.
- **Supplier review**: every supplier (or business group) ranked on how fast its goods sell, the one measure that held up on past
  buying; money stuck in its unsold goods; slow items bought again; costs creeping up at the same tag price; unbranded suppliers compared
  like for like on markdown; brands to continue or review; new suppliers to check (and names that look like an existing business);
  supplier names to group; and an Excel report. It says plainly what needs other exports (delivery, debit notes, payments).
- **Bundles and campaigns**: slow stock paired with what customers already buy with it on the same bill, and a campaign brief (customer
  lists need a customer column that the Quanto sales report doesn't have).
- **Clearance steps**: brands whose old lots are still selling (where old stock sits), the markdown depth that stays above cost,
  and a step-by-step plan.

### Seasons (South India)

Each company has a **region** (Tamil Nadu, Kerala, Karnataka, Andhra/Telangana; set by an admin on the Admin page), which picks
its festival calendar. The **Season** tab and the purchase tips and buy plan use it:

- Seasons are tied to the *event*, not the calendar week. Lunar festivals (Diwali, Navaratri/Dasara, Onam, Vinayaka Chaturthi,
  Ugadi, Eid, Bakrid) come from a dated table for 2025-2028 (`src/calendar.ts`); solar-calendar seasons (Pongal/Sankranti,
  Tamil New Year/Vishu, Christmas, Aadi masam / Karkidakam, Margazhi) are fixed by the sun. Refresh the table each January;
  Eid depends on moon sighting.
- `src/seasonality.ts` learns each event's lift per product category from the company's own sales (robust rolling-median
  baseline; recent years weigh more), blends it with a starting estimate until the event has repeated, and forecasts the coming
  month from the current *deseasonalised* level. The Forecast tab shows six monthly net-sales estimates (the first may be partial) and needs about five months of history. Aadi masam, for example, is a lull in the textbook but not for a shop that runs
  Aadi offers: the data decides.
- Year on year: normal trading level against a year ago, and products and price bands gaining or losing share (needs ~18 months).
- Tested walk-forward on one real retailer (10 month-ends, data only up to each date): forecast error for the next 30 days fell from
  30% (trailing average) to 22%. Gains are in festival months (September over-forecast by about 30% against 38% under-forecast by the trailing average;
  the Diwali month 21% under against 61% under); ordinary months are noisier and not always better. Starting estimates come from that one
  retailer (halved toward "no effect"), so treat the first year as indicative and expect it to sharpen as each season repeats.

A sales report cannot show what is still on the shelf (stock that never sold is invisible, and a "stopped selling" list built
from sales alone was wrong nine times in ten). When a stock report is also uploaded the app adds:
- **Clearance**: lot-by-lot markdown ladder with price floors, batches, CSV export and tracking.
- **Buy plan**: open-to-buy by section, price band and supplier. **Suppliers**: sell-through scorecards.

## Importing

Upload on the **Import data** tab, or from the command line (creates the company if needed):

```bash
DB_PATH=/path/to/your.db node src/importcli.ts "Company name" sales-*.xlsx stock-*.xlsx
```

- **One sales report per month.** Web uploads must cover a single calendar month; a file spanning two months is rejected, and a month already held is rejected unless "Replace" is ticked (a replace swaps the whole month). The command line has no such limit, so history can be loaded in bulk.
- Stock files become the current stock when newest; older ones add a point to the stock trend. The stock date is read from
  the file name (`SHOP-30.11.2026.xlsx`) or entered on upload.
- Columns are matched by header name, so layout drift between Quanto exports is tolerated. Rows that can't be read are
  skipped and listed with a reason; files that aren't Quanto reports fail with a plain message.
- A full history (about 700,000 sales lines, 35 files) loads in about a minute.

## Layout

- `src/quanto.ts` reads and cleans Quanto files (no database). `src/importer.ts` loads them (one transaction per file).
- `src/calendar.ts` festival calendar and regions. `src/seasonality.ts` learned seasons, forecast, year on year. `src/tips.ts` purchase tips and sales-only clearance steps. `src/reports.ts` overview, scorecards, buy plan. `src/clearance.ts` ladder, floors, batches, tracking.
- `src/retag.ts` price cuts, flags, what is due; `src/bundles.ts` bundles and campaign brief; `src/retagbook.ts` the retag workbook.
- `src/supplierreview.ts` the supplier review; `src/supplierbook.ts` its workbook; `scripts/backtest-suppliers.ts` its walk-forward test.
- `src/pages.ts` company pages and upload (customers use their own company; admins pick one). `src/server.ts` auth, admin.
- `src/seed.ts` generates two sample companies and loads them through the same importer.
- Customers only see their own company (from the session); admins see all companies and manage users.

## Clearance module

`/clearance` (customers) and `/admin/orgs/:id/clearance` (admins). Lots older than 180 days with no sale for 90 days
enter Tier 1 (20% off MRP). If a Tier 1 action then stalls for 30 days they move to Tier 2 (30% off), and after 60 more
days to Tier 3 (bundle, return to supplier or bulk sale). Suggested prices are never below cost + tax. The ladder values
live in `LADDER` in `src/clearance.ts`; tax is a flat 5% (`GST`) until real tax data is imported.
*Apply* records the action server-side (prices are recomputed there); the CSV export is what gets repriced in billing software.

## Known limits

- Seasons start from estimates measured on one retailer and are replaced by each company's own history; only 1-2 occurrences exist in the first 18 months. Festival dates are tabled to 2028.
- The buy plan does not know supplier minimums, lead times, cash on hand or open orders.
- Reports are computed on each view (a few seconds on a full history); cache them if clients grow.
- Quanto only for now; other billing systems need their own reader in `src/quanto.ts`.
