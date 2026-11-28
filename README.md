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
- `src/seed.ts` – 2 companies, 16 fabric SKUs, 120 days of generated sales
- `src/server.ts` – sessions, CSRF, login throttle, customer + admin routes
- Customers only see their own company (taken from the session); admins see all companies and manage users.

## Next

Replace the generated sales with the real daily feed (CSV upload / POS connector) plus a stock snapshot.
