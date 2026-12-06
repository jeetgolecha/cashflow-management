# Cashflow Management

Inventory cash-flow dashboard for textile retail: shows where cash is trapped in dead/excess stock,
what to buy (only items that are moving), and which brands earn their shelf space.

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

Each month a client uploads two Quanto Excel exports (**Import data** tab): the sales report and the stock report.
Every page then updates from their own data:

- **Overview**: stock at cost, stuck stock, days of cover, margin, sales and stock trends, stock age, by section.
- **Buy plan**: what and how much to buy next 30 days, by section, price band and supplier (open-to-buy, a fresh-lot
  minimum learned from their own sales, and stuck stock excluded). Target cover and a sales adjustment are settings.
- **Suppliers**: supplier, brand and section scorecards (how much of a lot sells within 60 days).
- **Clearance**: markdown ladder with price floors, batches, CSV export, tracking.

## Importing

Upload on the **Import data** tab, or from the command line (creates the company if needed):

```bash
DB_PATH=/path/to/your.db node src/importcli.ts "Company name" sales-*.xlsx stock-*.xlsx
```

- Sales files replace whatever is held for the dates they cover, so re-uploading a month is safe.
- Stock files become the current stock when newest; older ones add a point to the stock trend. The stock date is read from
  the file name (`SHOP-30.11.2026.xlsx`) or entered on upload.
- Columns are matched by header name, so layout drift between Quanto exports is tolerated. Rows that can't be read are
  skipped and listed with a reason; files that aren't Quanto reports fail with a plain message.
- A full history (about 700,000 sales lines, 35 files) loads in about a minute.

## Layout

- `src/quanto.ts` reads and cleans Quanto files (no database). `src/importer.ts` loads them (one transaction per file).
- `src/reports.ts` overview, scorecards, buy plan. `src/clearance.ts` ladder, floors, batches, tracking.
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

- Seasonality is not applied automatically until there are two full years of data; the buy plan has an adjustment box.
- The buy plan does not know supplier minimums, lead times, cash on hand or open orders.
- Reports are computed on each view (a few seconds on a full history); cache them if clients grow.
- Quanto only for now; other billing systems need their own reader in `src/quanto.ts`.
