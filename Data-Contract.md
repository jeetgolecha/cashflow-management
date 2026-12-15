# Data contract: the Quanto reports

What a client uploads, what we require of it, and exactly how each column is used. The parser is
[`src/quanto.ts`](src/quanto.ts) and the loader is [`src/importer.ts`](src/importer.ts); if they disagree with this file, the code
wins and this file needs fixing. Example values below are invented.

Quanto is the billing software the first client uses. Its reports are exported to **Excel (.xlsx)**, first worksheet, one header row.
The sales report format is fixed for the product's purposes ("the format we upload will remain the same"), but Quanto's exports
drift in small ways (section 5), so columns are matched **by header name**, never by position.

## 1. What the client sends

| Report | When | Covers | Required |
|---|---|---|---|
| **Sales report** | end of every month | **one calendar month**, every bill line | yes |
| **Stock report** | **end of every month**, with the sales report | stock in hand on one date (month end) | strongly expected. Without it the product cannot see what was bought (no cash-flow view), and the lot-level clearance, buy plan and supplier scorecards stay off |

Web uploads enforce the monthly model: a sales file must fall inside **one calendar month**; a month that is already held is
refused unless the user chooses to replace it ("<month>, replace" in the month list; a replace swaps the whole month); at most 80 MB per file, 40 files per upload,
600,000 rows per file. **The Import page is built around one task: which month are you uploading?** (`views/imports.ejs`, data from `src/coverage.ts`)
- **The top card names the month** (for example "Upload your sales report for **November 2026**"): the oldest month not yet uploaded, or, for a brand-new company, the most recent complete month. If everything is up to date it says so and when the next report is due.
- **The stock slot follows the selector** (`public/import.js`): choose another month and the date under the stock slot ("as at 2025-05-31") and the *uploaded / needed* chips on both slots change to that month. With no month chosen it says "the last day of that month".
- **A "This report is for" selector** sits beside the file box and is already set to that month. Its choices are grouped: *not uploaded yet* (gaps and months since the latest upload), *already uploaded, choose to replace it* (value `YYYY-MM!r`), *this month (not finished)*, *older months* (24 before the first month held), or *Detect the month from the file*. A file for any other month than the one chosen is refused with a message naming both. Replacing is a choice in this list, not a tick box.
- **History is one slim timeline**, one segment per month (uploaded, partly, not uploaded, this month), with a one-line summary (months held, gaps, months still to upload, the next thing more history unlocks). Clicking a segment selects that month for upload or replacement. **"See every month"** opens the full month-by-month grid and the list of what more history unlocks (tips at about 2 months, season learning about 5, every festival seen once at 12, year on year about 18, each festival twice at 24).
- **Several older months at once**: "Have several older months to add?" takes many files; each is read as its own month.
- A **gap** is a month missing inside the history; months after the latest upload are simply *not uploaded yet*, and are counted separately so a new client is not shown a wall of red.

The command-line importer (`src/importcli.ts`) is deliberately **not** strict so history can be loaded in
bulk, including files that straddle two months.

## 2. Telling the two reports apart, and how forgiving we are

The first worksheet is scanned for a header row (the first 20 rows are tried, so title rows are tolerated) that has both
a **barcode** and a **quantity** column. Header text is compared **ignoring case, spaces and punctuation** (`Bill Date`, `BILL_DATE`
and `billdate` are the same) and a few safe aliases are accepted (`Quantity` for `Qty`, `BILL NO`/`Invoice No`, `Taxable Value`, and so on).

- **Sales report**: has a bill-date column. (A bill-number column is not required.)
- **Stock report**: no bill-date column.

**The tolerance policy: refuse only what the engine cannot work with, and say plainly what is thin about everything else.**

| Situation | What happens |
|---|---|
| Not a spreadsheet, a fake `.xlsx`, or no header with BARCODE and Qty | **Not accepted.** The message names the columns we found and what to export instead. |
| Sales report missing BARCODE, BILL DATE, Qty, or both Value and Taxable | **Not accepted**, listing exactly what is missing and what to include. |
| Stock report missing PURCHASE RATE or SALE RATE | **Not accepted**, same. |
| More than **half** the rows unreadable | **Not accepted**: a different report or layout, not a few slips. The most common problem and an example row are named. |
| No usable rows at all | **Not accepted.** |
| A web sales file that genuinely covers several months (more than **5%** of its lines outside the main month) | **Not accepted**, with the lines per month. |
| A web sales file with a few lines (up to 5%) from the next or previous month | **Accepted**; those lines are left out and a note says so. |
| Value present but Taxable missing (or the reverse) | **Accepted**; the missing one is worked out assuming 5% tax, with a note. |
| PURCHASE RATE, PURCHASE DATE or SALE RATE absent, or blank on 20% or more of lines | **Accepted**, with a note saying what gets estimated or lost (margins use 70% of the sale rate; lot ages become approximate; discounts and price ranges can't be worked out). |
| BRAND, SUPPLIER, SECTION or PRODUCT absent or mostly blank | **Accepted**, with a note that the tips and scorecards that group by it will be thin. |
| A few unreadable rows (up to half) | **Accepted**; they are left out, counted, and the first 50 listed with their row numbers. |
| Blank or total rows at the bottom of an export (no barcode, no date) | Skipped silently: not data, not a mistake. |
| Fewer than 30 sales lines | **Accepted**, with a note to check it is the whole month. |
| A stock report with no date in its name | **Not accepted** until the date is entered on the upload form. |

Notes appear on the Imports page as **"done, with notes"** with a yellow list under the result; refused files show **failed**, "Not accepted" and the
fix. Nothing is ever half-loaded: a refused file loads nothing.

## 3. Sales report columns

Header text is compared case-insensitively after trimming. If a header appears twice, the **first non-empty** cell wins.

| Header | Field | Required | Used for |
|---|---|---|---|
| `BARCODE` | lot id | **yes** | identifies the purchase lot (see DB-Schema.md); text, kept as is, max 60 characters |
| `BILL DATE` | day | **yes** | `dd-mm-yyyy` text, `dd/mm/yyyy`, `yyyy-mm-dd`, a real Excel date, or an Excel serial number |
| `BILL NO` | bill | no | which lines were bought together: the Bundles page pairs slow stock with what it is bought with (needs BILL NO on at least 80% of lines; a bill is BILL NO + BILL DATE) |
| `Qty` | qty | **yes** | pieces or metres sold; **negative for returns**; may be fractional (fabric) |
| `Value` | value | **yes, unless Taxable is present** | line value **including tax**, after discount |
| `Taxable` | taxable | **yes, unless Value is present** (the other is derived at 5% tax, with a note) | line value **excluding tax**: the net sales figure used everywhere |
| `SALE RATE` | mrp | no (0 if missing) | unit list price **as at the export, not on the bill date** (on the first client's 19 files it never varied for a barcode and matched the latest stock report on every barcode); discount = `1 − value ÷ (qty × mrp)`, so for a lot whose price changed the discount is measured against today's price. **Never read as price history**: price cuts come from stock reports only. What a customer paid is `Value ÷ Qty` |
| `PURCHASE RATE` | cost | no | unit purchase rate **before tax**; if missing or not positive it is **estimated as 70% of `SALE RATE`**, so margins on those lines are estimates |
| `PURCHASE DATE` | purchased | no | the lot's purchase date; if missing the lot's age is measured from its first bill date |
| `SECTION`, `PRODUCT`, `BRAND`, `SUPPLIER` | names | no (`UNKNOWN` if empty) | grouping everywhere; stored as the client spelled them, trimmed, max 120 characters |
| `SIZE` | size | no | readymade sizes |

**No customer column is read.** Campaigns to the customers who bought a kind of item need the customer (mobile number) on each bill;
the Quanto sales report used so far does not carry it, so the Bundles page gives a campaign brief instead and says what to export.

Recognised but **not used**: `PRODUCT GROUP`, `SALE LOCATION`/`STOCK LOCATION`. Ignored entirely: `SALES MAN`, `SALE MONTH`,
`SUPPLIER CITY`, `Discount`, `%`, `Stock Taxable`, `Stock Cost`, `Margin`, `Mark UP %`, `Mark DN %` and any other column. We
recompute margin and discount from the columns above instead of trusting the exported ones.

Example row (invented): `BARCODE=AB1C23456, BILL DATE=07-09-2026, BILL NO=B/37265, PRODUCT=SHIRT, PURCHASE DATE=13-03-2026, PURCHASE RATE=396, SALE RATE=520, SECTION=GENTS READYMADE, SUPPLIER=EXAMPLE TEXTILES, BRAND=EXAMPLE, SIZE=42, Qty=1, Value=494, Taxable=470.48`.

## 4. Stock report columns

| Header | Field | Required | Used for |
|---|---|---|---|
| `BARCODE` | lot id | **yes** | |
| `Qty` | qty | **yes** | stock in hand; fractional allowed; **negative is rejected**; rows with 0 are not stock |
| `PURCHASE RATE` | cost | **yes** | unit purchase rate before tax. Stock value everywhere is `qty × PURCHASE RATE`. |
| `SALE RATE` | mrp | **yes** | unit list price |
| `PURCHASE DATE` | purchased | no | age of the lot; if missing, the lot keeps the date already held, else the stock date |
| `SECTION`, `PRODUCT`, `BRAND`, `SUPPLIER`, `SIZE` | names | no | as for sales |

**`Cost Price`, `Sale Price`, `%` are deliberately not used.** `Cost Price` includes tax and was inconsistent in a real export
(about double on one date), so stock value is always `qty × PURCHASE RATE`.

**The stock date is not in the file.** It is read from the file name: the first `dd.mm.yyyy` (also `-` or `_` as separators)
found in it, for example `SHOP-30.11.2026.xlsx`. Order of precedence: a date the user entered, then the file name, then **the end of the
month chosen in the Import page's month list** (the web upload sets it as `stockDefault`, because the routine is a month-end stock report
for that month). The command-line importer has no month list, so a file with no date there is still refused ("I can't tell which date it is for").
A date in the future is refused. A stock file uploaded alone (no sales file in that upload) is allowed: the month list then offers
"<Month>: add its stock report" for a month whose sales are held but whose stock report is not.

**Why the stock report matters for money.** Sales alone show only what has already sold. Each lot has a purchase date and rate, so with
a stock report the product reconstructs **what was bought each month** (`cashflow.ts`; Architecture.md 7.5): units sold from the lot plus
units still in stock, times the purchase rate. Without a stock report that figure cannot be computed, and the Cash flow page says so.

Duplicate barcodes inside one stock file are summed.

**Every stock file is also kept lot by lot** (`stock_lots`: barcode, qty, sale rate, purchase rate on that date), not only the newest. Two
consecutive month-end files show a lot whose SALE RATE dropped (a same-tag retag), and a lot that left stock without a sale while a
cheaper new barcode for the same section, product, brand and supplier, at the same PURCHASE RATE (within 2%), appeared (a new-tag retag,
**inferred**). On the first client's export a new tag kept the old lot's PURCHASE DATE in 32 of 71 matches, so both happen. A lot
**missing from one stock report is often not gone**: half of them were listed again in a later report or sold later (moved between floors
or branches, or left off that report), so a lot counts as gone only if no later report lists it and it never sells again; see Evidence.md 2.8.

## 5. Quirks seen in real exports (the parser tolerates all of these)

- Stock files exist in several layouts; some carry the same headers twice (`BARCODE` and `Barcode`, `BRAND` and `Brand`), with data under only one of them. First non-empty wins.
- Dates appear as `dd-mm-yyyy` text in most files and as real Excel dates in the newest sales file.
- About 6% of sales lines have no purchase date or rate.
- Sizes are mixed text and numbers (`M`, `XL`, `38`, `0`, `WB`, `Free`); `0` and blank are common for non-sized goods.
- Numbers may arrive as text with commas or a currency sign (`"1,234.50"`); a trailing `%` is stripped.
- A stray sales row now and then has no barcode or an impossible date (for example 32-13-2026): rejected with a reason, never silently dropped.
- Some files are written by a different Excel library, with the zip entries in an order the streaming reader can't follow. The parser falls back to loading the whole workbook (up to 25 MB); above that the user is asked to re-save the file in Excel.
- Files whose extension is `.xlsx` but are not zip archives, are zips without a workbook inside, or would inflate to more than 1.2 GB (a zip bomb; `zipcheck.ts`) are refused before any parsing.

## 6. What is rejected, and what the user sees

**Row level** (the file still loads unless more than half the rows are bad; rejected rows are counted, and the first 50 are listed with row numbers on the Imports page):
`missing barcode`, `unreadable bill date`, `unreadable Qty`, `unreadable Value and Taxable` (neither present), `bill date YYYY-MM-DD is in the future`,
`unreadable SALE RATE or PURCHASE RATE` (stock), `negative stock quantity`.

**File level** (nothing is loaded; the import shows **failed** with a plain-English message):
not a Quanto report; sales report missing `Value`/`Taxable`; stock report missing `PURCHASE RATE`/`SALE RATE`; more than 600,000 rows;
a sales file with more than 5% of its lines outside the main month (web); a month already held, unless the user chose to replace it (web); no usable rows; stock date unknown or in the future; unreadable workbook.

## 7. How a loaded file changes the data

- **Sales file**: the sales for its date range (the whole calendar month for web uploads) are deleted and replaced in one transaction; lots seen for the first time are created with `qty = 0`; every lot's `last_sale` is recomputed.
- **Replacing a month** reports the net sales held before and after (for example "net sales were ₹1,81,42,110, now ₹1,79,90,000 (−₹1,52,110)"), so a correction can be reconciled.
- **Plausibility check on stock**: a lot whose purchase rate is more than `COST_SLIP` (1.5) times its sale rate is still loaded, with a warning naming an example barcode. A markdown rarely goes that far, so it is almost always a keying slip (on the first client's files: 26 to 59 lots a report, cost on average 2.5 times the tag). Purchase rate above sale rate by less than that is not flagged: it can be a genuine clearance price.
- **Stock file, newest date**: becomes the current stock. Lots listed get their `qty`; lots not listed are set to 0.
- **Stock file, older date**: only adds a point to the stock trend.
Details: [DB-Schema.md](DB-Schema.md), "Rules the data must obey".

## 8. Adding another file format (another billing system)

1. Add a reader beside `quanto.ts` that produces the same typed rows (`SalesRow`, `StockRow`) and rejects bad rows with a reason string.
2. Do not change `importer.ts`'s rules; it should receive the same rows. If the new system lacks a field (for example purchase rate), decide the fallback explicitly, state it here, and label the affected figures as estimates on the pages.
3. Test with a real export at full size, plus the bad-file cases in `Plan.md` section 3. Update this document.
