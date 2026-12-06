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

## Layout

- `src/metrics.ts` – velocity, days of cover, dead/overstock/reorder status, buy list, brand scorecard
- `src/clearance.ts` – lot ladder (Watch, Tier 1-3), price floor, batches, apply/tracking, CSV export
- `src/seed.ts` – 2 companies, 16 fabric SKUs, 120 days of generated sales, sample purchase lots
- `src/server.ts` – sessions, CSRF, login throttle, customer + admin routes
- Customers only see their own company (taken from the session); admins see all companies and manage users.

## Clearance module

`/clearance` (customers) and `/admin/orgs/:id/clearance` (admins). Lots older than 180 days with no sale for 90 days
enter Tier 1 (20% off MRP). If a Tier 1 action then stalls for 30 days they move to Tier 2 (30% off), and after 60 more
days to Tier 3 (bundle, return to supplier or bulk sale). Suggested prices are never below cost + tax. The ladder values
live in `LADDER` in `src/clearance.ts`; tax is a flat 5% (`GST`) until real tax data is imported.
*Apply* records the action server-side (prices are recomputed there); the CSV export is what gets repriced in billing software.

## Next

Replace the generated sales with the real daily feed (CSV upload / POS connector) plus a stock snapshot.
