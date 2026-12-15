# Plan

For anyone, human or agent, who picks this project up. **Start with [CLAUDE.md](CLAUDE.md), then [Architecture.md](Architecture.md), and [DB-Schema.md](DB-Schema.md) before touching the database.** This file says what
must not be broken, how to work here, what is done, and what to do next, in priority order.

## 1. North star

Help a South Indian SME textile retailer **release cash from stock that doesn't sell and stop buying what doesn't move**,
using one monthly sales report. Every feature should end in an **action a shop owner can take** (buy this range, order up to
this, mark these brands down to this level), not a chart for its own sake.

## 2. Non-negotiables

1. **Stack**: TypeScript on Node, run directly, no build step. **No Python in the product.** Keep `erasableSyntaxOnly` (no `enum`, `namespace`, parameter properties) and `.ts` import suffixes. `npm run typecheck` must pass.
2. **The monthly model**: each month, a **sales report** (one per calendar month; a held month needs an explicit Replace) **plus a stock report as at month end**. Sales show what was sold; purchases are rebuilt from lots and stock, so the pair shows both ends of the flow. Do not make the stock report a hard requirement (sales-only must still load, as a fallback with a clear warning), and don't weaken the one-sales-report-per-month rule. and do not weaken the one-report rule on web uploads.
3. **Honesty over polish**: never show a number or verdict the data cannot support. When something is a starting estimate, a single occurrence, or a guess, say so on the page. When sales alone cannot answer a question, say what is missing instead of faking it (this is why sales-only mode hides the buy plan and supplier scorecards).
4. **Evidence before claims**: a new signal, verdict or forecast needs a walk-forward test on real history (use only data up to a date, judge on what happened after) before it drives a recommendation. Signals that don't hold up may be shown but must not decide anything (trend, discount and margin are the examples).
5. **Tenant isolation**: every query is scoped by `org_id`; a customer's company comes from the **session**, never the URL; admin routes are under `/admin/orgs/:id` behind `requireAdmin`. Any new page must be mounted through `mountOrgPages` so it works for both roles once.
6. **Client data stays out of git.** Real exports and databases live outside the repo; sample data is generated; example file names must be generic (`SHOP-30.11.2026.xlsx`). Never commit `data.db*`.
7. **Seasons are tied to events, not weeks.** Do not compare "the same weeks last year". Do not hard-code beliefs about an event's effect (Aadi is not a lull for every shop); let the shop's own history measure it, with a starting estimate until it repeats.
8. **One code path for data**: sample data and real data both go through `importer.ts`. Do not seed tables directly.
9. **Security basics stay on**: CSRF on every authenticated POST (multipart is checked inside the upload handler), `HttpOnly` sessions, escaped output, CSV formula-injection guard, upload limits. See Architecture §9.
10. **Design system**: use the tokens and components in `public/style.css` (amber/cream/near-black, Urbanist + General Sans, eyebrow labels, 20px cards, pill buttons, dark wave hero). Plain English for shop owners, short sentences, rupee amounts in Indian grouping (`short()`/`money()` helpers).

## 3. How to work here

```bash
npm install
npm start                 # http://localhost:3000, seeds two sample companies on first run
npm run reseed            # rebuild sample data
npm run typecheck
DB_PATH=/path/to/test.db node src/importcli.ts "Company" sales-*.xlsx stock-*.xlsx   # load real exports into a throwaway DB
```

Sample logins (generated data only): admin `admin@demo.test` / `Admin#12345`; Sharma Textiles (Tamil Nadu, sales + stock)
`owner@sharma.test` / `Owner#12345`; Rangoli Fabrics (Kerala, **sales only**, the monthly model) `owner@rangoli.test` / `Owner#12345`.

**Before calling a change done:**
1. `npm run typecheck` is clean.
2. Run the app with a **fresh database** and load the pages you touched as the sample customer **and** the sales-only customer **and** admin. Check status codes and the numbers shown.
3. If you touched access control, test a **cross-tenant** request (customer A asking for company B) and a customer asking for an admin route.
4. If you touched import or upload, test: a valid file, a non-report `.xlsx`, a fake `.xlsx`, a missing CSRF token, a two-month sales file, an already-held month (with and without Replace), a stock file with no date in its name.
5. If you touched a report or engine, test on **real-scale data** (hundreds of thousands of lines), not just the sample, for both correctness and speed.
6. Look at the page in a browser at desktop and phone width (no horizontal scroll; no clipped text).
7. If the change makes a claim about predictive value, back it with a walk-forward test and record the result in Architecture §10.
8. Update the documents that describe what you changed (CLAUDE.md section 4 has the table). `npm run docs:gen` regenerates the generated blocks; the pre-commit hook does it for you and blocks a commit that leaves a described document behind. Do not bypass it with `--no-verify`.

**Pitfalls already hit (don't repeat):**
- A per-row correlated subquery over `sales_lines` took minutes. Use one grouped query and join in JS.
- Never `await` inside a write transaction (single synchronous SQLite connection); read first, then write.
- Changing `SCHEMA_VERSION` **drops every table** on next start. Fine for sample data; never ship that to real clients (P0 below). Restarting the dev server after a schema bump also wipes any test data you added.
- `pkill -f "node src/server.ts"` stops **every** local server, including one the user is testing. Use separate ports for test servers and restart theirs at the end.
- **Spreadsheets for shop owners are real `.xlsx` workbooks** (several readable sheets beat one flat table); the buy plan is built in `planbook.ts`. **CSV exports must start with a UTF-8 BOM** (`\uFEFF`) or Excel garbles `₹` and Tamil/Malayalam/Telugu/Kannada names. Keep exports flat (one row per decision) so they filter and pivot. Check any new export by opening the bytes (`xxd`) and parsing with `utf-8-sig`.
- Multipart bodies are not parsed by `express.urlencoded`; CSRF for uploads is checked in the handler.
- Lunar festival dates must come from a source, not memory; record the source.
- **SQLite can pick the wrong index**: an `EXISTS` over `sales_lines` by barcode and date used the date index and took minutes; `INDEXED BY sales_org_barcode` fixed it. Check `EXPLAIN QUERY PLAN` for new queries over `sales_lines`.
- Reading a whole year of bill lines with `all()` used over 1 GB at full scale; stream with `.iterate()` and keep keys as small integers.
- The dark hero band had `overflow: hidden`, which cut off the page menu's dropdown; it is now `visible`.
- **A sales export's SALE RATE is today's price, not the bill day's.** Reading price drops from bills invented 1,923 "retags" on real data (314 real ones, from stock reports). Price history comes from dated stock reports; what a customer paid is `Value ÷ Qty`.
- **A lot missing from one stock report is often not gone**: half came back in a later report or sold later. Confirm against later reports before calling stock lost.
- **Bills hold free gifts** (steel bowls, scheme vouchers at ₹0–1); leave lines paid under ₹20 out of anything about what customers chose.
- On macOS, `sed -i` needs `''`, and paths with `/` break `s/…/…/`; use Python or a different delimiter for edits.

## 4. What exists (done)

- Auth with customer and admin roles; admin manages companies (incl. **region**) and users.
- **Tolerant upload validation** with plain-English warnings ("done, with notes") and specific refusals.
- **Import page built around one task**: the month due is named and preselected, a month selector (including replace) sits beside the file box, history is a slim timeline with the full grid tucked away, and older months can be added in bulk.
- **Cash flow page** (`cashflow.ts`): purchases rebuilt from sales + month-end stock (lots method, cross-checked by stock change), bought vs sold by month, stock value and cover, festival-aware notes; the Import page takes the monthly **pair** (two file slots, a month list, and a stock-only "add its stock report" choice); tips ceilings are net of the shelf; the buy plan warns when the stock report is stale.
- **Quanto importer**: header-matched parsing, sales/stock auto-detect, one-report-per-month rule, replace, reject reasons, import history, CLI for bulk history.
- **Reports**: overview, supplier/brand/section scorecards, buy plan (open-to-buy), **purchase tips by brand with price ranges**, **clearance** (lot-level ladder with floors, batches, CSV, tracking; brand-level steps when there is no stock report).
- **Seasonality**: region calendars, learned per-category lifts, year-on-year, and a dedicated six-period monthly revenue forecast; feeds tips ceilings and the buy plan.
- **Retagging** (`/retag`, `retag.ts`): every price cut found (same tag, and new tag inferred from consecutive stock reports), red and amber flags for the owner (below cost, cut and sold at once, too early, still selling, very deep, cut again), what sold 7 and 30 days after each cut, patterns by supplier/brand/section/month, what is due under the company's agreed days (a setting: 60 to 180, default 90), stock gone without a sale, and a downloadable Excel report to keep and share.
- **Bundles and campaigns** (`/bundles`, `bundles.ts`): slow stock paired with what customers buy with it on the same bill; a campaign brief until customer data exists.
- **Supplier review** (`/supplier-review`, `supplierreview.ts`): ranking by 60-day sell-through (tested, Evidence 2.9) with range, markdown, margin, old stock and season shown; money stuck; slow items bought again; cost creep at the same tag; like-for-like markdown for unbranded goods; brands to continue or review; new suppliers with possible links and a recorded validation check; owner-confirmed supplier groups (`supplier_tags`); append-only change history of every owner decision (`change_log`); Excel report. Imports also report before-and-after net sales when a month is replaced, and flag stock lots whose purchase rate is over 1.5 times the sale rate.
- **Page menu**: one bar naming the current page, opening a grouped list of every page (Money, Buying, Stock and pricing, Your data), with a separate Upload button. Replaces the row of tab buttons that wrapped to three rows on a phone.
- `stock_lots` (lot-level stock on every stock date) and `org_settings` tables, added without wiping data.
- Sample companies through the importer (one with stock, one sales-only), now with retags, missing stock and multi-item bills.
- Docs: README, CLAUDE.md/AGENTS.md, this file, Architecture, DB-Schema, Data-Contract, Domain, Evidence, Runbook, generated CHANGELOG; `scripts/docs.ts` and the pre-commit hook keep them in step with the code; `scripts/backtest-*.ts` reproduce the evidence.

## 5. Roadmap, in priority order

### P0: before the first paying client's data is stored
1. **Real database migrations.** Replace the drop-and-rebuild in `db.ts` with versioned, forward-only migrations that keep data. Add a backup step before migrating.
2. **Automated tests.** There are none. Start with: `quanto.ts` parsing (dates, numbers, header drift, rejects), importer rules (one report per month, replace, stock newest-wins), clearance ladder and floors (never below cost + tax), season lift learning on synthetic data with known lifts, tenant isolation. Use Node's built-in test runner (`node --test`) with TypeScript, keep it dependency-free.
3. **Production hardening**: mostly done in the December 2026 security review ([Security.md](Security.md)): `Secure` and `__Host-` cookies, CSP and HSTS, limits, error pages without internals, audit lines. Still open: a shared (persistent) login limiter if more than one process, a health endpoint.
4. **Backups and data retention** for `data.db` (and a documented restore).
5. **User management**: password change (done, `/account`) and demo credentials removed from production (done). Still open: password reset by email, forced change on first login for admin-created users, two-factor sign-in.
6. **Audit log** of imports, replaces, applied clearance actions and admin changes: written as `AUDIT {json}` lines to standard output (done); a database table with a viewer is still open.

7b. **Deployment pack** (planned in [Deployment.md](Deployment.md), not built): no demo seed on an empty production database (it creates known-password logins), `trust proxy`, `NODE_ENV=production`, Dockerfile, health check, nightly `VACUUM INTO` backup. Measured peak memory about 560 MB on an 18-month client, so a 2 GB machine is enough for the first clients.
7c. **Cash flow follow-ups**: ask for supplier payment terms to turn purchases into payments; add a rolling 3-month view; validate on a second client.
7a. **Login throttle behind a proxy**: done as the `TRUST_PROXY` setting (Runbook.md section 6).

7d. **Confirm retag detection with the client** before quoting any retag figure. Run on the first client's export (Evidence.md 2.8): price history comes from stock reports only, re-barcoding happens both with the old and a new PURCHASE DATE, and stock reports leave lots out temporarily. Still to do: the client checks 5–10 retags they know of, and the larger "gone without a sale" lots (are they returns or branch transfers?). If Quanto has a price-revision or re-barcode log with the user who made it, read it: that would name who changed each price and replace the inferred match.

### P1: product depth
7. **Cache report results** per company and invalidate on import (pages take 2–7 s at full scale; the buy plan is slowest).
8. **Close the loop on clearance**: next month's sales show what each applied batch sold and at what discount; report cash recovered against target and tune the ladder per client (depth and timing are defaults in `LADDER`).
9. **Purchase tips**: per-brand supplier lead time and minimum order quantity (client-entered), so ceilings are order-ready; size curves for readymade (needs size in sales data, already imported but unused).
10. **Per-client settings** (admin-editable): target cover, ladder depths, GST rate by product, fresh/old thresholds if a client's data justifies different ones.
11. **Season engine**: add the muhurtham (wedding season) windows and Purattasi once there is data to learn them; add Karthigai Deepam and Varalakshmi Vratham with a sourced date table; extend lunar tables beyond 2028 (annual January task, with source noted).
12. **Cross-client priors** (with client consent and anonymisation): replace the single-retailer starting estimates with region-level estimates as more clients join; measure how quickly a new client's own lifts take over.
13. **Monthly report delivery**: a printable/PDF summary and a WhatsApp/email nudge after each import.
14. Other billing systems (Tally, Busy, Marg, Vyapar) as additional readers in the style of `quanto.ts`, producing the same typed rows.
14a. **Customer campaigns**: read a customer-wise sales export (customer mobile per bill), with the shop's consent records, to list the customers who bought each slow kind of item. Treat it as personal data (India's DPDP Act): only customers who agreed to messages, kept per company, never exported in bulk.
14d. **Supplier review, the parts the data can't show yet**: read the purchase order register (delivery on time, ordered versus received), the debit note / purchase return register (quality, with a penalty for repeats) and the supplier ledger (payments, credit days, early-payment discounts) once the client can export them; add each to the ranking only after it holds up in `backtest:suppliers`.
14e. **Warm the supplier review and retag caches in the background after an import** (first view is about 12 s at the first client's scale; saving a group is about 1.5 s).
14f. **Second-person approval (maker-checker) for supplier groups and vendor checks** once a company can have more than one login with different roles: a manager proposes, the owner confirms, as ERP dual control does for vendor master changes.
14b. **Close the loop on retags and bundles**: measure whether bundle offers moved the slow item, and send the owner the monthly red-flag list automatically (email or WhatsApp) instead of waiting for a download.
14c. **Warm the report cache after an import finishes** (once the queue is empty), so the first view of Retagging is not the slow one.

### P2
15. Multi-branch clients (transfer a lot stuck in one shop to one where it sells).
16. Telugu, Tamil, Kannada and Malayalam interface text.
17. Supplier credit terms and payables, to move from inventory cash to the full cash cycle.

## 6. Decision log (why, so it isn't re-litigated)

| Decision | Reason |
|---|---|
| TypeScript, no Python | Founder requirement. Native type stripping means no build step. |
| Server-rendered EJS | Pages are tables and a few charts; no front-end framework needed. |
| `node:sqlite` single file | Zero ops, fast enough at one retailer's scale; revisit when many clients share a deployment. |
| Plan at brand / section / price band, not barcode | Barcodes are one-off lots (median 3 pieces); they can't be re-bought or forecast. |
| Sales-only clearance is by brand | A sales report can't see unsold stock; a lot list from it was wrong 9 in 10. |
| Buy plan and supplier scorecards need stock | Without stock the sell-through is biased (sold lots look like 100%). Hidden, not degraded. |
| Verdicts use only fresh/old sales share | They held across five test dates; trend, discount and margin did not. |
| Target stock cover is a setting, not the client's habit | Copying habit releases no cash. |
| Fresh-lot floor in the buy plan | New lots drive a large share of a fashion shop's sales; a pure cover rule starves it. |
| Seasons anchored to events | Lunar festivals move up to a month between years. |
| Learn lifts from each shop's own sales, with starting estimates | Aadi masam is a lull in theory and not for a shop that runs Aadi offers; data decides. |
| Validation is tolerant: refuse only wrong files, missing needed columns, mostly unreadable rows, or truly multi-month files; warn on the rest | The founder's rule: do not be harsh for minor issues. A refusal costs the client a month of data; a warning keeps it and says what is thin. Footer/total rows are skipped silently so warnings stay meaningful. |
| One sales report per calendar month, Replace to correct | The founder's rule, to avoid confusion about overlapping uploads. |
| Whole-file import in one transaction | A bad file must leave nothing behind; SQLite here is single-connection and synchronous. |
| The monthly routine is a sales report **plus** a month-end stock report | Sales alone cannot show buying, so a quiet-looking month can hide heavy cash outflow (Evidence 2.7: sales-only saw 78% of buying, 38% to 49% in the latest three months). Sales-only still loads as a fallback and says what is missing. |
| Do not show a "bought" figure without a stock report | A low number would be mistaken for low buying; the page asks for the stock report instead. |
| Stock date defaults to the end of the chosen month | The routine is a month-end report and many file names carry no date; an entered date or a date in the name still wins. |
| Security review fixes are recorded in Security.md, and the CSRF exemption is only the two upload routes | The first version exempted every multipart request, which let another site delete a user with no token. |
| Production never seeds demo data | The demo passwords are public; a production start must create only the admin named in the environment. |
| Sample data through the importer | Exercises the real path and keeps the demo honest. |
| Price cuts are read from stock reports only, and a sales-only company sees none | Real exports showed a bill's SALE RATE is the rate at export time; a cut read from bills would be invented. Saying "upload a stock report" is honest; a wrong list is not. |
| Supplier verdicts use only 60-day sell-through | It kept its sign at 10 of 10 month-ends on real data (Evidence 2.9); markdown, margin and cost-to-tag did not. The other measures are shown to help a conversation, not to decide it. |
| Supplier groups and brand class are owner-confirmed, suggested from the data | Names can't prove two firms are one business; a wrong automatic merge would distort every figure. One click per group keeps the owner in charge. |
| Retag flags are prompts, never accusations | The data does not say who changed a price, and a new-tag match is inferred. The page says "ask who changed it and check the bill". |
| A cut is due only after the agreed days in stock **and** without a sale | The founder's rule (90 or 120 days, per client); cutting younger or still-selling stock gives margin away for nothing. |
| Lot-level stock history kept in a new table, added without a schema-version bump | Needed to see cuts between month-ends; `CREATE IF NOT EXISTS` keeps the data already held, so nobody's history is wiped. |
| Owner decisions keep an append-only change history (old, new, who, when) | Reviewed against ERP practice (SAP change documents): a supplier group or a vendor check that can be silently overwritten can't be audited, and the vested-interest control the client asked for depends on it. A vendor check needs a form reference for the same reason. |
| Not copied from ERP: weighted multi-criteria vendor score, maker-checker approval | SAP's vendor evaluation weights price, quality, delivery and service; we have only tested sell-through, and the other criteria need exports we don't get yet (14d). A second approver needs a second role per company; one login per shop today (14f). |
| One menu bar instead of a row of tabs | With eleven pages the row of buttons wrapped and crowded the top of every page; the menu names where you are and groups the rest. |

## 7. Working agreement for agents

- Make the **smallest change that does the job**; follow the existing structure (parse in `quanto.ts`, load in `importer.ts`, compute in `reports.ts`/`tips.ts`/`seasonality.ts`, format in `pages.ts` and `views/`).
- Keep functions pure where you can; put tunable numbers in named exports (`LADDER`, `TUNE`, `FAST_FRESH`, `DEFAULT_COVER`, …), not inline.
- Write for a shop owner, not an analyst: say what to do and why in one or two plain sentences, and state limits where they apply.
- Don't commit or push unless asked; don't commit `.claude/`, databases, or any client file.
- When you find that an assumption was wrong (as happened with Aadi masam, the cover-based engine, and "same weeks last year"), **say so, fix it, and record why** here and in Architecture.md.
