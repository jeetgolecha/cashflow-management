# Architecture

This document records **what the system is, how it is built, and why each choice was made**. Read it before changing the code.
For what to do next and the rules for changing it, read [Plan.md](Plan.md).

## 1. What the product is

A cash-flow advisor for small and medium textile retailers in South India. A retailer's money is trapped in stock that does not
sell and wasted on buying what does not move. The product turns the data they already have into plain actions:

- **What to buy, how much, and in what price range**, brand by brand, allowing for festivals and seasons.
- **What to clear out, and how deep a markdown can go** without selling below cost.

**The monthly model (a product decision, not an accident).** At the end of each month the client uploads **one Quanto sales
report covering that one month**, plus a **stock report as at month end**. Sales show what was sold; the stock report lets us rebuild what was bought. Sales alone still works as a fallback, with less. The sales report format is fixed
(Quanto, Excel `.xlsx`). The product must stay useful from sales alone, and be honest about what sales alone cannot show.

## 2. Stack and the reasons for it

| Choice | Why |
|---|---|
| **TypeScript on Node 24, run directly** (no build step) | Required: the product is not written in Python. Node 22.18+ strips types natively, so `node src/server.ts` just runs. |
| `erasableSyntaxOnly`, imports end in `.ts` | Needed for native type stripping. No `enum`, no `namespace`, no constructor parameter properties. `npm run typecheck` (`tsc --noEmit`) is the only compile step. |
| **Express 4 + EJS**, server-rendered | Simple, reviewable, no front-end build or state management. Pages are mostly tables and a few charts. |
| **`node:sqlite`** (built in), WAL mode | No database server to run, easy local testing, fast enough for one retailer's full history (about 700k sales lines). One connection, synchronous. |
| **ExcelJS** (streaming, with a whole-file fallback) | Reads the Quanto exports. Streaming keeps memory low on 100k-row files; the fallback handles zips written by other tools. |
| **multer** for uploads | Disk storage, size and count limits, extension filter, then a zip magic-byte check. |
| **bcryptjs, own session table** | Password hashing and cookie sessions without heavy auth libraries. |
| **Chart.js from a CDN** (pinned version) | Charts only; the pages work without it. |
| Visual design from candbindia.com | Requested by the founder: amber `#f2ac3c` on cream `#faf8f3` and near-black `#111`, Urbanist headings, General Sans body, wave texture, eyebrow labels, 20px cards. Tokens are in `public/style.css`. |

Because everything is synchronous SQLite on one connection, **a write transaction must never `await` in the middle**. The importer
therefore reads a whole file asynchronously first, then writes it in one synchronous transaction.

## 3. System overview

```
 Quanto .xlsx ──upload──▶  pages.ts (multer, CSRF, size/type checks)
                              │ startImport()          one file at a time (promise chain)
                              ▼
                        importer.ts ──reads──▶ quanto.ts (parse + clean, no DB)
                              │ one transaction per file
                              ▼
                  ┌────────────  SQLite (data.db)  ────────────┐
                  │ orgs users sessions imports                │
                  │ sales_lines  lots  stock_snapshots         │
                  │ clearance_actions                          │
                  └───────────────┬────────────────────────────┘
                                  ▼
        reports.ts      tips.ts       seasonality.ts ◀── calendar.ts
        (overview,      (brand tips,  (learned lifts,    (events, regions)
         scorecards,     price ranges, forecast, YoY)
         buy plan)       run-down)
        clearance.ts (ladder, floors, batches, tracking)
                                  ▼
                 pages.ts routes ──▶ views/*.ejs (+ public/*.js, style.css)
```

One process serves everything. There is no queue service, cache, or separate worker.

## 4. Modules

| File | Responsibility | Depends on |
|---|---|---|
| `src/server.ts` | App setup, security headers, sessions, CSRF, login, admin (companies, users, region), mounts company pages twice (customer and admin) | db, seed, reports, calendar, pages |
| `src/pages.ts` | All company pages, upload endpoint, the CSV exports. **One handler set serves both customer and admin** via `mountOrgPages` | everything below |
| `src/db.ts` | Schema, `SCHEMA_VERSION`, tiny helpers `all`/`one`/`run` | node:sqlite |
| `src/quanto.ts` | Reads Quanto files; matches columns **by header name**; cleans numbers and dates; returns typed rows or a reason string | exceljs |
| `src/importer.ts` | Loads parsed rows; replace rules; one-report-per-month rule; import queue | db, quanto |
| `src/importcli.ts` | Command-line import for bulk history | importer |
| `src/reports.ts` | Overview, supplier/brand/section scorecards, buy plan (needs stock) | db |
| `src/tips.ts` | Purchase tips per brand, price ranges, brand-level clearance steps (sales only) | db, clearance (GST constant) |
| `src/clearance.ts` | Markdown ladder, price floors, batches, applying actions, CSV | db, reports (`dataDate`) |
| `src/calendar.ts` | Festival and season calendar, regions, event windows | none |
| `src/seasonality.ts` | Learns season lifts per category from a company's own sales, forecasts, year on year | db, calendar |
| `src/retag.ts` | Finds price cuts (same tag and inferred new tag), flags them, measures what sold after, lists what is due; the retag-days setting; a per-company result cache | db, reports, clearance |
| `src/bundles.ts` | Bundles slow stock with what it is bought with on the same bill; campaign brief | db, reports, clearance, retag |
| `src/retagbook.ts` | The retagging report as an Excel workbook | retag, bundles |
| `src/supplierreview.ts` | Supplier review: ranking, money stuck, reorders of slow items, cost creep, like-for-like, brands, new suppliers, supplier groups | db, reports, calendar, retag, tips |
| `src/supplierbook.ts` | The supplier review as an Excel workbook | supplierreview, retagbook |
| `src/seed.ts` | Two sample companies, loaded **through the real importer functions** | importer, calendar |
| `views/`, `public/` | EJS templates; `charts.js` (overview), `season.js` (season chart), `style.css`; `partials/orgnav.ejs` is the page menu (one bar naming the current page that opens a grouped list of every page; `ui.js` closes it on an outside click or Escape) | |

Layering rule: `quanto.ts` and `calendar.ts` touch no database. Reports compute from the tables; pages only format.

## 5. Data model

The full design (every column, write paths, invariants, indexes, known weaknesses) is in **[DB-Schema.md](DB-Schema.md)**; this section is the summary.

All tables hold `org_id`. **Every query is scoped by `org_id`.**

- `orgs` (`region`: `TN | KL | KA | AP_TS`, selects the festival calendar), `users` (`role`: `admin` has `org_id` NULL, `user` belongs to one org), `sessions` (token stored as SHA-256 hash, plus a per-session CSRF token).
- `imports`: one row per uploaded file: kind, status (`queued | running | done | failed`), row counts, period, plain-English message, first 50 rejected rows with reasons.
- `sales_lines`: one row per bill line: barcode, day, qty, value (incl. tax), taxable (excl. tax), unit sale rate `mrp`, unit purchase rate `cost`, section, supplier, brand.
- `lots`: **one row per purchase lot (a barcode)**, the unit everything is built on. Holds purchase date, unit cost and sale rate, current `qty` (0 when unknown or sold out), `last_sale`, and clearance state (`tier`, `tier_since`, `action_id`).
- `stock_snapshots`: one summary row per stock file (lots, units, cost, aged cost, stuck cost) for the stock trend. **Only the latest lot-level stock is kept** (in `lots.qty`).
- `clearance_actions`: batches the user applied (stage, discount, units, cost, target cash).

`SCHEMA_VERSION` in `db.ts`: when it differs from the file's `user_version`, **all tables are dropped and rebuilt**. This is acceptable only before real clients are stored (see Plan.md, P0).

### Why the lot (barcode) is the unit

A barcode is one purchase lot with a purchase date and rate; it is not a re-buyable product (median lot on the first client: 3 pieces,
about ₹1,100). So we **cannot forecast or reorder per barcode**. We measure lots (age, sell-through, idle time) and plan at
higher levels: brand, supplier, section, product, price band.

## 6. Import pipeline

1. `pages.ts` accepts `.xlsx` only (extension and zip magic bytes), up to 80 MB and 40 files; CSRF is checked after the multipart parse.
2. `startImport` queues files **one at a time** across the whole process and returns immediately; the Imports page refreshes itself while any import is queued or running.
3. `quanto.ts` opens the first sheet, finds the header row (tolerates title rows), decides **sales vs stock** (a bill-date column means sales), checks the **required columns** and yields rows. Header matching ignores case, spaces and punctuation, accepts a few aliases, and allows duplicates (first non-empty column wins). **Validation is deliberately tolerant** (`importer.ts`): a file is refused only when it is the wrong kind, lacks a column the engine needs, has more than half its rows unreadable, or truly spans several months; everything else loads with plain-English **warnings** stored in `imports.warnings` and shown as "done, with notes". Full table in Data-Contract.md. Dates accept `dd-mm-yyyy`, real dates, `yyyy-mm-dd`, and Excel serials. Rows that cannot be read are rejected with a reason, never silently dropped.
4. **Sales file (web upload, strict):** must cover **one calendar month** (and **that** month if the user chose one in the Import page's "This report is for" list: `expectMonth`; replacing is chosen there too, as `YYYY-MM!r`); a month already held is rejected unless **Replace** is ticked, and replacing swaps the **whole month**. The CLI is not strict, so history can be bulk loaded and files that straddle months are accepted.
5. **Stock file:** the date comes from an entered date, else the file name (`...-30.11.2026.xlsx`), else the end of the month chosen in the Import page (the monthly routine is a month-end stock report). The newest stock file becomes the current stock (`lots.qty`; lots absent from it go to 0); older files only add a trend point.
6. Each file is written in **one synchronous transaction**; a failed file leaves nothing behind.

## 7. The engines

### 7.1 Purchase tips (sales only) — `tips.ts`
For each brand over the last 6 months: **fresh share** (share of sales from lots under 60 days old at sale) and **old share** (lots over 180 days old).
- Verdict **Reorder freely**: fresh ≥ 65% and old < 20%. **Buy carefully**: fresh < 45% or old ≥ 20%. Otherwise **Buy as normal**. **Too little data** under ₹50,000 or 150 pieces.
- Trend, discount and margin are **displayed but never decide a verdict** (they did not predict outcomes; see §10).
- **Price range to buy**: the 20th to 80th percentile of the sale rate of pieces sold; also a best-profit band.
- **Per-order ceiling**: 1 to 2 months of that brand's recent pieces and cost, scaled by the coming season (see 7.4). With a stock report it is **net of what the brand already has on the shelf** (`lots`), and says to hold off once the shelf holds about 60 days of it; without one it says it does not know the shelf.

### 7.2 Clearance
- **Sales only** (`runDown` in `tips.ts`): brands whose lots over 180 days old are still selling, how deep a markdown can go before it sells below cost + tax, and a five-step plan. **It cannot list lots**, and the page says why.
- **With stock** (`clearance.ts`): lot-level ladder. **Tier 1** = older than 180 days and no sale for 90 days, 20% off MRP. **Tier 2** = Tier 1 stalled 30 days, 30% off. **Tier 3** = Tier 2 stalled 60 days, no price: bundle, return to supplier, or bulk sale. **Price floor** = unit cost × (1 + GST), rounded up; a suggested price is never below it. GST is a flat 5% (`GST`) until real tax data exists. Prices are always recomputed on the server; `Apply` records an action and starts the clock but changes nothing in the client's billing software; the CSV is what they reprice from.

### 7.3 Buy plan and scorecards (need stock) — `reports.ts`
- **Scorecards**: for lots bought in the last 12 months and at least 60 days old, the share of value sold within 60 days, shrunk toward the company average, with verdicts ±8 points.
- **Buy plan** per section, classic open-to-buy: `expected sales (next 30 days) + target stock − sellable stock`, with a **fresh-lot floor** (the client's own usual share of sales from lots under 30 days, halved) because new lots drive a large share of sales. **Stuck stock is not counted as sellable.** Target cover is a **setting** (default 75 days); it is deliberately not copied from the client's habit, because copying habit releases no cash. Then split into price bands and suppliers (never above the usual share for the ₹2,000+ band; suppliers scored "Cut back" are left out). The **buy plan downloads as an Excel workbook with two sheets** (`src/planbook.ts`): *Summary* (one row per section: amount, pieces, price range, suppliers, why) and *Brand plan* (each section's amount split across brands, with a price range, main supplier, how it sells, and a note when the amount exceeds the brand's per-order ceiling). It is a real `.xlsx`, so the rupee sign, Indian digit grouping and column widths survive in Excel. **Clearance batches export as CSV** (the billing software reprices from it): a flat table, one row per lot, that **starts with a UTF-8 byte-order mark**: without it Excel on Mac and older Windows reads the file as legacy text and shows the rupee sign as `,Çπ` and mangles non-English names. Cells that start with `= + - @` are prefixed against formula injection.

### 7.4 Seasonality — `calendar.ts`, `seasonality.ts`
- **Events, not weeks.** Lunar festivals (Diwali, Navaratri/Dasara, Onam, Vinayaka Chaturthi, Ugadi, Eid, Bakrid) are in a dated table for 2025–2028 (source: public holiday calendars). Solar-calendar seasons are rules: Pongal/Sankranti 14 Jan, Tamil New Year/Vishu 14 Apr, Christmas, **Aadi masam / Karkidakam 17 Jul–16 Aug**, **Margazhi 16 Dec–13 Jan**, school reopening. A company's **region** picks which events apply.
- Each day belongs to at most one season (nearest festival, else a lull/season window), so overlapping festivals do not both claim the same sales.
- **Learning**: baseline = centred rolling median (±45 days) of 7-day sales. Event **lift** = sales on the event's days ÷ baseline on those days, per product category (sections are mapped to nine categories by keyword in `categoryOf`). Occurrences are **recency-weighted** (1, 0.5, 0.25, …) and blended with a starting estimate (`PRIORS`, weight `TUNE.kPrior` = 0.5 occurrences); a category is pulled toward the shop's own whole-shop lift.
- **Forecast** = current deseasonalised level × the season index of each coming day. Other pages use `seasonRatio` (next 30 days vs the last 90, ratio clamped 0.4–3) to rescale recent averages.
- **Forecast tab**: six calendar-month periods of expected taxable sales (net sales before GST), starting the day after the latest sale. The first can be a partial month. It needs 150 days of sales history and uses this same day-level season-aware forecast; the first 30 days are the period covered by the walk-forward evidence below, and later periods are less certain.
- **Evolving trends**: normal level vs a year ago, and products and price bands gaining or losing share (needs the same period a year earlier inside the data, about 18 months).
- **The data decides**: Aadi masam is a textbook lull but was 1.1× (not a lull) for the first client, who runs Aadi offers. Never hard-code a belief about an event's effect when the shop's own history can measure it.

### 7.5 Cash flow, both ends — `cashflow.ts`
Quanto has **no purchase register**, so what was **bought** is rebuilt from the monthly pair (sales report + month-end stock report). Page: `/cash-flow`.
- **Lots method (the figure shown)**: a lot's size is what sold plus what is still in stock, so *bought in a month* = sum over lots purchased that month of `(units sold + units in stock) × purchase rate`, at cost before tax. Lots bought before the first sales month are left out (part of them sold before our records begin).
- **Stock-change check**: `closing stock − opening stock + cost of sales` between two consecutive stock reports. The page shows how far apart the two ways are; on the first client they agreed within 4% (Evidence.md 2.7).
- **Quality per month**: *full*, *partial* (first month starts late), *lower-bound* (after the latest stock report, lots bought since are seen only once they sell), *no-stock* (no stock report: purchases cannot be seen, so the bought side is **not shown**, only a prompt to upload stock).
- **Notes**: buying ahead of a festival is tagged only when the shop's own learned lift for that event is at least `MAJOR_LIFT` (1.15); a heavy month (bought at least 1.6× cost of sales, and at least 5% of the year's buying) with no festival ahead is listed as "worth a second look".
- **Limits stated on the page**: purchases are not payments (supplier credit terms are unknown), the figure is an estimate, a stale stock report (more than 10 days behind the sales) is flagged.
- The buy plan shows the same **stale stock** banner (`staleStock()` in `reports.ts`), because buying since the stock date is not counted as stock and amounts may be too high.

### 7.6 Retagging (price cuts) — `retag.ts`, page `/retag`, workbook `/retag/export`
A retag is a price cut on stock already bought. Found two ways:
- **Same tag**: a barcode's sale rate drops by at least 5% and ₹10 between two **stock reports** (never bills: a Quanto sales export carries each barcode's rate as at the export, not on the bill date; Evidence 2.8). The cut is dated at the first report showing the lower price; the old price was last seen on `since`. Sales before and after are split by date only.
- **New tag** (needs two consecutive stock reports, `stock_lots`, and every month of sales between them): a lot whose stock fell by more than its sales ("gone") is matched to a barcode first seen in the same window with the same section, product, brand and supplier, a purchase rate within 2%, and a lower sale rate. Always labelled **inferred**. A lot counts as gone only if **no later stock report lists it and it never sells again** (half the lots missing from one real report came back); unmatched gone stock is listed as **gone without a sale** (return, transfer, unmatched retag or missing), except lots missing only from the latest report, which are not yet confirmed.
- **Flags** (`FLAGS`): red = new price below `floorPrice` (cost + GST), or cut and sold within `RETAG.quickSale` days of the old price last being seen on a young lot or a deep cut; amber = younger than the agreed days, sold in the 30 days before the cut, more than 40% off outside the clearance plan, or cut more than once. Who changed the price is not in the data and the page says so.
- **Effectiveness**: pieces at the new price, sold within 7 and 30 days (shown only once that many days of data exist), cash in 30 days, markdown given away. **Patterns** group by supplier, brand, section and month (with cuts per 100 lots).
- **Due for a retag** (needs stock): in stock at least the agreed days (`org_settings.retag_after`, default 90) and no sale for as long; suggested price 20% off, never below the floor. Lots younger than that, sold in the last 30 days, or already in a clearance step are counted as "leave alone".
- The **workbook** (`retagbook.ts`) has Summary, Red flags, All retags, Due for retag, Gone without a sale, By supplier/brand/section/month and Bundles sheets, so the report can be kept monthly and shared on demand.

### 7.7 Bundles and campaigns — `bundles.ts`, page `/bundles`
One streamed pass over the last 12 months of sales, in day and bill order, counts bills per kind of item (section × product) and per pair. Lines paid under `minBundleRate` (₹20) a piece are left out: in a real export these were free gifts and scheme vouchers at ₹0–1, which made false pairs. The campaign price range uses what customers paid (`Value ÷ Qty`), not SALE RATE. A **bundle** pairs a slow kind (in stock at least the agreed days with no sale for as long) with the partner it is most bought with (at least `minBundleBills` bills, lift at least `minBundleLift`, and at least `minBundleShare` of the partner's bills), at up to 30% off and never below the floor. **Campaigns**: the Quanto sales report has no customer, so the page says what to export and gives a brief per slow kind (months it sells best, the price range that sells, what to offer it with).

### 7.8 Supplier review — `supplierreview.ts`, page `/supplier-review`, workbook `/supplier-review/export`
Built only from the sales and stock reports, per supplier name or per **group** the owner confirms (`supplier_tags`). A lot's **tag** is the sale rate on the first stock report that lists it; **paid** is the bill value; markdown = 1 − paid ÷ tag (lines under ₹20 a piece left out).
- **Ranking and verdict**: share of cost sold within 60 days of purchase (lots bought 60 to 365 days ago), pulled toward the average for small suppliers as the Suppliers scorecard does; **Grow** / **Review** at 8 points above or below average. This is the only measure that held its sign in the walk-forward test (Evidence 2.9, `npm run backtest:suppliers`). Range (share of lots that sold at all), markdown, margin, old-stock share, cost-to-tag ratio and seasonality (best three months' share of sales, 45% or more = seasonal) are shown but do not decide.
- **Money stuck**: stock bought 90+ days ago with no sale for 90 days, at cost, per supplier (payments are not in the data; the page says "if you pay within 90 days").
- **Slow items bought again**: lots bought in the last 6 months while at least ₹25,000 of the same supplier, section, product and brand had been unsold for 90 days.
- **Cost creep**: same supplier, item, brand and tag price, bought 60+ days apart in the 12 months, cost up 3% or more; extra paid = rise × pieces bought at the higher cost.
- **Like for like**: unbranded goods by section, product and tag price band; suppliers with ₹25,000 of tag value sold, shown where markdown differs by 5 points or more.
- **Brands**: a name is a national brand when bought through 3+ businesses or the supplier's name carries it (owner can switch any brand); pieces, share sold on markdown (paid 15%+ under the tag), markdown ₹, margin; Continue / Keep / Review from the tested purchase-tip verdict (Evidence 2.3).
- **New suppliers**: first purchase in the last 90 days, or back after a year; names linked to existing ones by a distinctive name word or a brand few others supply; cost-to-tag against the median of other suppliers in the same cell; the owner marks the validation form checked (name, note and date kept, audited).
- **Groups**: suggested from shared distinctive name words or brands supplied by 2–3 names; nothing is grouped until the owner saves it. A group's signals are the sums of its names' parts (`supplierParts` → `combine`), so saving a group recomputes in about 1.5 s instead of re-reading the bills (the base, about 12 s at first client scale, is cached per import).
- **Not measured** (stated on the page with the export that would add it): delivery on time, ordered versus received, debit notes and quality, payments, credit days, early-payment discounts.

## 8. Modes

| | Sales only | Sales + stock |
|---|---|---|
| Overview | sales, margin, discount, sales by lot age | adds stock, stuck stock, cover, stock trend |
| Purchase tips, Season | yes | yes |
| Clearance | brand-level steps | lot-level ladder, batches, CSV, tracking |
| Buy plan, Suppliers | hidden (routes redirect to Purchase tips) | yes |
| Cash flow | page opens but shows only the sold side, with a prompt to upload a month-end stock report | sold **and** bought, stock value and cover (7.5) |
| Retagging | no cuts (a sales report carries today's price, so cuts need stock reports), with a note saying so; no "due" list, no gone-without-a-sale check | everything in 7.6 (cuts from the second stock report) |
| Bundles | "bought together" pairs only, with a note | bundles for slow stock and the campaign brief |
| Supplier review | hidden (route redirects to Purchase tips) | everything in 7.8 |

`hasStock(orgId)` (any stock snapshot exists) switches the mode. Sales-only scorecards would be biased (sold lots look like 100% sell-through), which is why those pages are hidden, not degraded.

## 9. Security and multi-tenancy

Full review, findings and how to re-test: [Security.md](Security.md). Code: `src/security.ts` (headers, cookies, password rules, throttle, one-time messages, audit), `src/zipcheck.ts` (upload inspection), `src/server.ts`.

- **Tenant isolation**: a customer's company comes **from the session, never the URL**. Admin routes take it from the URL under `/admin/orgs/:id`, behind `requireAdmin`. Customer-only pages redirect admins. Every query is scoped by `org_id` and parameterised. Checked by cross-tenant requests in testing.
- **Sessions**: random 32-byte token in an `HttpOnly; SameSite=Lax` cookie (`__Host-sid` and `Secure` when `NODE_ENV=production`); the database stores only its SHA-256; 8-hour expiry; at most 10 per user; a password change signs out the user's other sessions.
- **CSRF**: a per-session token (compared in constant time) on every authenticated POST. **Only the two upload routes are exempt** (their body is not parsed yet) and their handler checks the token after parsing. Do not exempt multipart in general.
- **Login**: bcrypt cost 12 (older hashes upgrade on login); a dummy hash is compared when the email is unknown; failures limited per address (20) and per account (8) per 15 minutes in a bounded in-memory map. Passwords: 10 to 72 characters, no common or email-derived passwords. Users change their own password on `/account`.
- **First start**: development seeds sample companies and demo logins; **production never does** and creates the first admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
- **Headers**: Content-Security-Policy (this server plus the font and Chart.js hosts; no inline scripts, which is why confirmations use `data-confirm` handled in `public/ui.js`), HSTS in production, `no-store` on company pages, frame and cross-origin protections. Chart.js carries a Subresource Integrity hash.
- **Output**: EJS escapes by default; never print user text with `<%-`. CSV exports prefix cells that start with `= + - @`. One-time messages are held on the server per session (`flash`), never read from the URL.
- **Uploads**: `.xlsx` only; `zipcheck.ts` requires a real workbook and refuses archives that would inflate beyond 1.2 GB (300 MB for the in-memory reader); size (80 MB each), file-count (40), request-size (800 MB) and queue (60 per company) limits; a row cap (600,000); a private `0700` staging folder; temp files deleted after import.
- **Errors and logs**: no stack traces to visitors; a final error handler logs them. Security events are written as `AUDIT {json}` lines to standard output, including `retag_rule_changed` and `retag_report_downloaded` (the retag report names barcodes and flags that may concern staff, so who took a copy is logged).
- **Retag setting**: `POST /retag/settings` is an ordinary form (CSRF checked globally) and accepts only the listed day counts; the flag chips are built from fixed text, never user text.
- **Supplier review forms** (`POST /supplier-review/group`, `/brand`, `/check`): ordinary forms (CSRF checked globally), company from the session as everywhere; text is trimmed and capped, and only supplier or brand names present in that company's own `lots` are saved, so one company can't write tags about another's names. Each save is audited (`supplier_group_changed`, `brand_class_changed`, `supplier_checked`), as is `supplier_report_downloaded`. Names are shown through EJS escaping. A validation check needs a form number or reference. Every change to a group, brand class, check or the retag rule is also kept in the append-only `change_log` (old value, new value, who, when), shown on the page and in the download, because the audit log on standard output is not something the owner can read.
- **Client data never goes in the repository.** Real exports live outside it. Sample data is generated.

## 10. Evidence behind the design

Everything below was measured on the first client's real history (a Tamil Nadu retailer, about 18 months, 718k sales lines,
35 monthly files). **It is one retailer**; treat the numbers as indications.

- Barcodes are one-off lots (median 3 pieces); the unit that can be planned and re-bought is brand, supplier, or section × product × price band.
- 57% of sales came from lots under 60 days old; fresh stock sells about 21% of its value a month, falling to about 8% after six months. **So a plain "hold N days of cover" engine fails** for a newness-driven shop (it cut buying by 69% and missed Diwali).
- A sales report alone sees only **64% of stuck stock by value**; a "lots that stopped selling" list from sales alone was **wrong 9 times in 10**. Hence: no lot-level clearance without a stock report.
- Brand signals, tested at seven month-end cut-offs (tips from sales up to a date; outcome = how stock bought in the next 60 days turned out; reproduce with `npm run backtest:tips`): **fresh share ≥ 65% and old share < 20%** left 8–17 points less unsold at all seven; **fresh < 45% or old ≥ 20%** left more unsold at six of seven. **Trend, discount and margin were inconsistent** (signs flipped between cut-offs), so they never decide a verdict.
- Seasonality walk-forward (10 month-ends, data only up to each date; reproduce with `npm run backtest:season`): next-30-day forecast error fell from **30% (trailing average) to 22%**, mostly in festival months: the September forecast was about 30% too high (the trailing average was 38% too low) and the Diwali month about 21% too low (61% too low). Ordinary months are noisier and not always better (March, April and July were worse).
- "Same weeks last year" is wrong when festivals move (Diwali 20 Oct 2025 vs 8 Nov 2026 made this year's quiet weeks look like last year's lull). Seasons must be anchored to the event.
- The sample companies recover their built-in seasons to within about 10–20%, always slightly low (the baseline absorbs a little of the festival).

## 11. Performance

On the full real history (700k sales lines): importing 35 files takes about a minute; pages compute on each view in about 2–7 seconds (the buy plan is slowest). Things that bit us:
- A per-lot correlated subquery over `sales_lines` took minutes; use **one grouped query** and join in JavaScript.
- Re-sorting inside a loop made a price-range calculation quadratic.
Only the Retagging and Bundles pages cache (`cached()` in `retag.ts`, in memory, per company, invalidated when an import finishes, a clearance batch is applied, a setting or the number of stock files changes). On a generated company about twice the first client's size they take about 8 s and 4 s on first view, then are instant; peak memory under 500 MB. Lessons: stream large reads with `.iterate()` instead of `all()`, hold item kinds as small integers, pass barcode lists as one `json_each(?)` parameter, and force `INDEXED BY sales_org_barcode` where SQLite would otherwise scan by date (that one query took the page from seconds to minutes).

## 12. Known limits

- Reads **Quanto** only.
- The buy plan ignores supplier minimums, lead times, cash on hand and open orders.
- Season starting estimates come from one retailer; Onam, Ugadi and Vishu estimates are unmeasured analogies. Lunar festival dates are tabled to 2028; Eid depends on moon sighting.
- Sales-only clearance is by brand, not by lot.
- Sessions and the login limiter are fine for one process; a multi-process deployment needs shared storage for the limiter.
- No automated tests yet.
- Retag detection has been checked on generated data only; how Quanto records a re-barcoding is unconfirmed (Evidence.md 2.8). Who changed a price is not in the data.
- Customer campaigns need a customer column the Quanto sales report doesn't have.

## 13. Generated reference

These blocks are rewritten from the code on every commit by `scripts/docs.ts` (see [CLAUDE.md](CLAUDE.md)); never edit them by hand.

### Source files

<!-- BEGIN GENERATED:modules (do not edit; run `npm run docs:gen`) -->
| File | What it is (first line of its header comment) |
|---|---|
| `scripts/backtest-season.ts` | Walk-forward test of the season model: at each month-end, forecast the next 30 days using ONLY data up to that date, |
| `scripts/backtest-suppliers.ts` | Walk-forward test of supplier signals: at each month-end, score every supplier from data up to that date, then see how stock |
| `scripts/backtest-tips.ts` | Walk-forward test of the purchase-tip signals: at each month-end, compute each brand's signals from sales up to that |
| `scripts/docs.ts` | Keeps the documentation in step with the code. |
| `src/bundles.ts` | Bundles and campaigns for slow stock, from what customers already buy together on one bill. |
| `src/calendar.ts` | South Indian retail calendar. |
| `src/cashflow.ts` | Both ends of the flow: what was SOLD each month, and what was BOUGHT. |
| `src/clearance.ts` |  |
| `src/coverage.ts` | Which months of sales a company has uploaded, which are missing, and which earlier months it could still add. |
| `src/db.ts` |  |
| `src/importcli.ts` | Import Quanto files from the command line: |
| `src/importer.ts` | Loads Quanto files into the database. Each file is read fully (asynchronously) and then written in ONE |
| `src/pages.ts` | Company pages. The same handlers serve a customer (company taken from the session, never the URL) and an |
| `src/planbook.ts` | The buy plan as an Excel workbook with two sheets, so each reads on its own: |
| `src/quanto.ts` | Reads the two Quanto exports a client sends us each month: |
| `src/reports.ts` | Reports built from imported Quanto data: overview, supplier/brand/section scorecards, and next-cycle buy plan. |
| `src/retag.ts` | Retagging: finding price cuts in the data, checking whether each one was justified and whether it worked, and flagging the ones a senior person should look at. |
| `src/retagbook.ts` | The retagging report as an Excel workbook, to keep each month and hand to the owner, an auditor or a store manager on demand. |
| `src/seasonality.ts` | Seasonality engine. |
| `src/security.ts` | Security helpers kept in one place so they can be read and tested together: headers, cookies, password rules, |
| `src/seed.ts` | Demo data. Generated purchase lots and their sales are loaded through the SAME functions the Quanto importer uses, |
| `src/server.ts` |  |
| `src/supplierbook.ts` | The supplier review as an Excel workbook, to keep each month and share with the owner or a buyer on demand. One sheet per |
| `src/supplierreview.ts` | Supplier review: ranks suppliers (or the business groups they belong to) on what the uploaded Quanto reports can show, and lists |
| `src/tips.ts` | Purchase tips and clearance steps that need ONLY the monthly sales reports (no stock report). |
| `src/zipcheck.ts` | Looks inside an .xlsx (a zip archive) WITHOUT unpacking it, to refuse files that are not workbooks or that would expand |
<!-- END GENERATED:modules -->

### Routes

<!-- BEGIN GENERATED:routes (do not edit; run `npm run docs:gen`) -->
Company pages are mounted twice: for a customer at the path shown, and for an admin under `/admin/orgs/:id`.

| Method | Path | Defined in |
|---|---|---|
| GET | `[/admin/orgs/:id]/` | src/pages.ts |
| GET | `[/admin/orgs/:id]/cash-flow` | src/pages.ts |
| GET | `[/admin/orgs/:id]/po-tips` | src/pages.ts |
| GET | `[/admin/orgs/:id]/season` | src/pages.ts |
| GET | `[/admin/orgs/:id]/forecast` | src/pages.ts |
| GET | `[/admin/orgs/:id]/suppliers` | src/pages.ts |
| GET | `[/admin/orgs/:id]/buy-plan` | src/pages.ts |
| GET | `[/admin/orgs/:id]/clearance` | src/pages.ts |
| GET | `[/admin/orgs/:id]/retag` | src/pages.ts |
| GET | `[/admin/orgs/:id]/bundles` | src/pages.ts |
| GET | `[/admin/orgs/:id]/supplier-review` | src/pages.ts |
| GET | `[/admin/orgs/:id]/imports` | src/pages.ts |
| GET | `[/admin/orgs/:id]/buy-plan/export` | src/pages.ts |
| GET | `[/admin/orgs/:id]/clearance/export` | src/pages.ts |
| POST | `[/admin/orgs/:id]/clearance/apply` | src/pages.ts |
| GET | `[/admin/orgs/:id]/retag/export` | src/pages.ts |
| POST | `[/admin/orgs/:id]/retag/settings` | src/pages.ts |
| GET | `[/admin/orgs/:id]/supplier-review/export` | src/pages.ts |
| POST | `[/admin/orgs/:id]/supplier-review/group` | src/pages.ts |
| POST | `[/admin/orgs/:id]/supplier-review/brand` | src/pages.ts |
| POST | `[/admin/orgs/:id]/supplier-review/check` | src/pages.ts |
| POST | `[/admin/orgs/:id]/imports` | src/pages.ts |
| GET | `/login` | src/server.ts |
| POST | `/login` | src/server.ts |
| POST | `/logout` | src/server.ts |
| GET | `/account` | src/server.ts |
| POST | `/account/password` | src/server.ts |
| GET | `/admin` | src/server.ts |
| POST | `/admin/orgs` | src/server.ts |
| POST | `/admin/orgs/:id/region` | src/server.ts |
| POST | `/admin/users` | src/server.ts |
| POST | `/admin/users/:id/delete` | src/server.ts |
<!-- END GENERATED:routes -->

### Tunable constants

<!-- BEGIN GENERATED:constants (do not edit; run `npm run docs:gen`) -->
| Name | Value | In | Meaning |
|---|---|---|---|
| `LADDER` | `{"watchAge":90,"watchIdle":45,"t1Age":180,"t1Idle":90,"t2AfterDays":30,"t3AfterDays":60,"d1":0.2,"d2":0.3}` | clearance.ts | ages, idle days and markdown depths of the clearance ladder |
| `GST` | `0.05` | clearance.ts | flat tax rate used for price floors until real tax data exists |
| `MIN_BRAND_SALES / MIN_BRAND_UNITS` | `50000 / 150` | tips.ts | least sales (₹) and pieces before a brand gets a verdict |
| `FAST_FRESH / FAST_AGED` | `0.65 / 0.2` | tips.ts | Reorder freely: fresh-lot share at least, old-lot share below |
| `SLOW_FRESH / SLOW_AGED` | `0.45 / 0.2` | tips.ts | Buy carefully: fresh-lot share below, or old-lot share at least |
| `DEFAULT_COVER` | `75` | reports.ts | default target stock cover in days (a setting on the Buy plan page) |
| `CYCLE_DAYS` | `30` | reports.ts | length of the buying cycle the plan covers |
| `TUNE.kPrior` | `0.5` | seasonality.ts | how many occurrences a starting estimate is worth when blending with a shop's own lifts |
| `PRIORS` | `{"DIWALI":2.3,"PONGAL":1.3,"DASARA":1.14,"AADI":1.06,"MARGAZHI":0.94,"EID":1.08,"BAKRID":1.15,"SCHOOL":1.04,"XMAS":1.03,"TNY":0.96,"GANESH":0.97,"ONAM":1.8,"UGADI":1.15,"VISHU":1.1}` | seasonality.ts | starting whole-shop lift per event (1 = no effect) |
| `CALENDAR_LAST_YEAR` | `2028` | calendar.ts | last year the lunar festival date table covers |
| `MAX_ROWS` | `600000` | quanto.ts | most rows accepted in one uploaded file |
| `RETAG` | `{"minCut":0.05,"minCutRs":10,"after":90,"choices":[60,90,120,150,180],"stillSelling":30,"deepCut":0.4,"quickSale":2,"costMatch":0.02,"minBundleBills":12,"minBundleLift":1.3,"minBundleShare":0.05,"minBundleRate":20}` | retag.ts | what counts as a price cut, the flag thresholds, the default agreed retag days, and the bundle thresholds |
| `SUPPLIER` | `{"window":365,"minSpend":100000,"st60":60,"aged":180,"dead":90,"reorderGap":90,"reorderLook":180,"reorderMin":25000,"creep":0.03,"creepMinGap":60,"sale":0.15,"peerGap":0.05,"peerMin":25000,"newDays":90,"bands":[300,500,800,1200,2000,3500,6000]}` | supplierreview.ts | supplier review: windows, the ₹ to be ranked, money-stuck and reorder rules, cost-creep and markdown thresholds, price bands |
<!-- END GENERATED:constants -->
