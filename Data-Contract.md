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
| **Stock report** | optional, now and then (quarterly is a good habit) | stock in hand on one date | no. Unlocks lot-level clearance, buy plan, supplier scorecards |

Web uploads enforce the monthly model: a sales file must fall inside **one calendar month**; a month that is already held is
refused unless **Replace** is ticked (and a replace swaps the whole month); at most 80 MB per file, 40 files per upload,
600,000 rows per file. **Month calendar and backfill.** The Import page shows every month as a tile (`src/coverage.ts`): *uploaded*, *partial* (starts late or stops early, e.g. a first month that begins mid-month), *missing* (a gap after the first month held), *earlier* (before the first month: older history that can still be added), *in progress* (the current month) or *future*. A tile's **Upload / Add / Replace** link opens the upload box **targeted at that month** (`?month=YYYY-MM`, sent as `expect_month`): a file for any other month is refused with a message naming both months. Several older months can be uploaded in one go (select all the files); each is read as its own month. The page also lists what more history unlocks (tips at about 2 months, season learning at about 5, every festival seen once at 12, year on year at about 18, each festival twice at 24).

The command-line importer (`src/importcli.ts`) is deliberately **not** strict so history can be loaded in
bulk, including files that straddle two months.

## 2. Telling the two reports apart

The first worksheet is scanned for a header row (the first 20 rows are tried, so title rows are tolerated) that has both
`BARCODE` and `Qty`. Then:

- **Sales report**: has `BILL DATE` and `BILL NO`.
- **Stock report**: anything else with the required stock columns.
- Neither: the file is refused with "This doesn't look like a Quanto report: no header row with BARCODE and Qty was found."

## 3. Sales report columns

Header text is compared case-insensitively after trimming. If a header appears twice, the **first non-empty** cell wins.

| Header | Field | Required | Used for |
|---|---|---|---|
| `BARCODE` | lot id | **yes** | identifies the purchase lot (see DB-Schema.md); text, kept as is, max 60 characters |
| `BILL DATE` | day | **yes** | `dd-mm-yyyy` text, `dd/mm/yyyy`, `yyyy-mm-dd`, a real Excel date, or an Excel serial number |
| `BILL NO` | bill | yes (to detect the file as sales) | traceability only |
| `Qty` | qty | **yes** | pieces or metres sold; **negative for returns**; may be fractional (fabric) |
| `Value` | value | **yes** | line value **including tax**, after discount |
| `Taxable` | taxable | **yes** | line value **excluding tax**: the net sales figure used everywhere |
| `SALE RATE` | mrp | no (0 if missing) | unit list price; discount = `1 − value ÷ (qty × mrp)` |
| `PURCHASE RATE` | cost | no | unit purchase rate **before tax**; if missing or not positive it is **estimated as 70% of `SALE RATE`**, so margins on those lines are estimates |
| `PURCHASE DATE` | purchased | no | the lot's purchase date; if missing the lot's age is measured from its first bill date |
| `SECTION`, `PRODUCT`, `BRAND`, `SUPPLIER` | names | no (`UNKNOWN` if empty) | grouping everywhere; stored as the client spelled them, trimmed, max 120 characters |
| `SIZE` | size | no | readymade sizes |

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
found in it, for example `SHOP-30.11.2026.xlsx`. If there is none, the user enters it on the upload form; if neither exists the
file is refused ("I can't tell which date it is for"). A date in the future is refused.

Duplicate barcodes inside one stock file are summed.

## 5. Quirks seen in real exports (the parser tolerates all of these)

- Stock files exist in several layouts; some carry the same headers twice (`BARCODE` and `Barcode`, `BRAND` and `Brand`), with data under only one of them. First non-empty wins.
- Dates appear as `dd-mm-yyyy` text in most files and as real Excel dates in the newest sales file.
- About 6% of sales lines have no purchase date or rate.
- Sizes are mixed text and numbers (`M`, `XL`, `38`, `0`, `WB`, `Free`); `0` and blank are common for non-sized goods.
- Numbers may arrive as text with commas or a currency sign (`"1,234.50"`); a trailing `%` is stripped.
- A stray sales row now and then has no barcode or an impossible date (for example 32-13-2026): rejected with a reason, never silently dropped.
- Some files are written by a different Excel library, with the zip entries in an order the streaming reader can't follow. The parser falls back to loading the whole workbook (up to 25 MB); above that the user is asked to re-save the file in Excel.
- Files whose extension is `.xlsx` but are not zip archives are refused before any parsing.

## 6. What is rejected, and what the user sees

**Row level** (the file still loads; rejected rows are counted, and the first 50 are listed with row numbers on the Imports page):
`missing barcode`, `unreadable bill date`, `unreadable Qty`, `unreadable Value or Taxable`, `bill date YYYY-MM-DD is in the future`,
`unreadable SALE RATE or PURCHASE RATE` (stock), `negative stock quantity`.

**File level** (nothing is loaded; the import shows **failed** with a plain-English message):
not a Quanto report; sales report missing `Value`/`Taxable`; stock report missing `PURCHASE RATE`/`SALE RATE`; more than 600,000 rows;
a sales file covering more than one month (web); a month already held without **Replace** (web); no usable rows; stock date unknown or in the future; unreadable workbook.

## 7. How a loaded file changes the data

- **Sales file**: the sales for its date range (the whole calendar month for web uploads) are deleted and replaced in one transaction; lots seen for the first time are created with `qty = 0`; every lot's `last_sale` is recomputed.
- **Stock file, newest date**: becomes the current stock. Lots listed get their `qty`; lots not listed are set to 0.
- **Stock file, older date**: only adds a point to the stock trend.
Details: [DB-Schema.md](DB-Schema.md), "Rules the data must obey".

## 8. Adding another file format (another billing system)

1. Add a reader beside `quanto.ts` that produces the same typed rows (`SalesRow`, `StockRow`) and rejects bad rows with a reason string.
2. Do not change `importer.ts`'s rules; it should receive the same rows. If the new system lacks a field (for example purchase rate), decide the fallback explicitly, state it here, and label the affected figures as estimates on the pages.
3. Test with a real export at full size, plus the bad-file cases in `Plan.md` section 3. Update this document.
