# Evidence

What has been tested, how, what held up and what did not, and how to repeat it. **Every claim the product makes about predictive
value must trace back to a section here.** If you change an engine, re-run the relevant test and update the numbers, here and
everywhere they are quoted (`grep` for the old figure).

**Scope warning.** All results come from **one retailer** (a Tamil Nadu clothing and textile shop, about 18 months of sales: roughly
718,000 sales lines, 110,000 lots, 16 stock reports). They indicate, they do not prove. Re-run on every new client; Plan.md P1 lists
cross-client validation.

## 1. Method

**Walk-forward testing**: pick a cut-off date; build the signal or forecast using **only data on or before it**; judge it against
what happened **after**. Repeat at many cut-offs and look at whether the result keeps its sign. Never tune on the period you
judge on. Starting estimates for the season test are taken from the first months only.

## 2. Results

### 2.1 A plain "hold N days of cover" buy engine fails for this kind of shop
Tried first (a stock-flow replay over 11 cycles): it recommended **69% less buying** than the client actually did, and in the replay
lost sales mostly in the Diwali build-up. Reasons found: the client sells mainly **newness**. 57% of sales came from lots under 60
days old; fresh stock sold about 21% of its value a month, falling to about 8% after six months; about 31% of each cycle's sales came
from lots bought in that same cycle. **Consequence**: the buy plan includes a **fresh-lot floor** and does not count stuck stock as sellable.

### 2.2 A sales report alone cannot list the stock to clear
- Of the client's stuck stock (₹95.6 lakh, 9,402 lots), only **64% by value** had ever appeared in a sales report; the rest never sold, so sales alone cannot see it.
- A "lots that sold before and have been quiet 90+ days" list had 65,331 lots, of which **only 6,362 (10%) were still in stock**. It was wrong nine times in ten, because most of those lots had simply sold out.
- **Consequence**: lot-level clearance needs a stock report; sales-only clearance is at **brand** level, and the page says what it cannot see.

### 2.3 Purchase-tip signals (`scripts/backtest-tips.ts`, `npm run backtest:tips`)
At seven month-end cut-offs, each brand's signals were computed from sales up to the date; the outcome was the share of stock bought in
the next 60 days still unsold in the latest stock file. Difference in unsold share (percentage points), brands **with** the signal minus **without**:

| Signal | Jan | Feb | Mar | Apr | May | Jun | Jul | Reading |
|---|---|---|---|---|---|---|---|---|
| **FAST**: fresh share ≥ 65% and old share < 20% | −8 | −12 | −12 | −14 | −9 | −15 | −17 | **better at 7 of 7** |
| **SLOW**: fresh share < 45% or old share ≥ 20% | +8 | +6 | −1 | +10 | +9 | +17 | +17 | worse at 6 of 7 |
| trend ≤ −30% | +6 | −1 | −1 | +13 | +3 | −15 | −10 | unstable |
| margin < 25% | +1 | −1 | +1 | −15 | −6 | −7 | −11 | unstable |
| discount ≥ 9% | −10 | n/a | +14 | n/a | n/a | n/a | n/a | too few brands |

(cut-offs 2026-01-31 to 2026-07-31). **Consequence**: verdicts use only the fresh and old shares (thresholds in `tips.ts`); trend,
discount and margin are shown but never decide anything. The effect is **real but modest**. A separate earlier test of supplier and
product-cell scoring (skip the lowest-scored 10% of each month's buying, judged on what those lots really did) netted only about
₹11 lakh of cash on ₹12.3 crore of buying. That is why the page calls tips a prompt to look closer, not a forecast.

### 2.4 Season model (`scripts/backtest-season.ts`, `npm run backtest:season`)
At 10 month-ends (Jan to Oct 2026), the next 30 days of net sales were forecast from data up to that date.

| | Trailing 90-day average | Season model, own learning | Season model + starting estimates |
|---|---|---|---|
| Error (WAPE) | **30%** | **22%** | **22%** |

The gain is in festival months: the **September** forecast was about **30% too high** (the trailing average was **38% too low**), and the
**Diwali** month about **21% too low** (the trailing average **61% too low**). **Ordinary months are noisier and not always better**
(March, April and July were worse than the trailing average). Setting `TUNE.kPrior` (how strongly one observation is pulled toward a
starting estimate) between 0.25 and 1 changed overall error by only 0.3 points; it trades September against Diwali. Shipped at 0.5.
**Consequence**: seasons are applied automatically, shown with their basis ("your own sales, 2 years" vs "starting estimate"), and
the buy plan keeps a manual adjustment box.

### 2.5 What the first client's data says about events (whole-shop lifts)
| Event | Lift | Seen |
|---|---|---|
| Diwali | 5.3× | 2 |
| Pongal | 1.7× | 1 |
| Bakrid | 2.1× | 1 (overlaps school reopening; treat as soft) |
| Navaratri / Ayudha Pooja | 1.3× | 2 |
| Eid ul-Fitr | 1.2× | 1 |
| **Aadi masam** | **1.1×** | 2 (**not a lull** for this shop) |
| Margazhi | 0.9× | 1 (a mild lull) |
| Vinayaka Chaturthi, Tamil New Year, School reopening, Christmas | 0.9 to 1.1× | 1 to 2 |

`PRIORS` in `seasonality.ts` are these, pulled **halfway toward 1** (a log-space average with "no effect"), because one shop is not a
region. `ONAM` (1.8), `UGADI` (1.15) and `VISHU` (1.1) are **unmeasured analogies**, labelled as starting estimates and replaced by a
shop's own history after one occurrence.

### 2.6 The sample companies recover their built-in seasons
Sample data is generated with known lifts (for example Diwali 4×, Onam 3×). The engine measured them within about 10 to 20%, always
slightly low (the baseline absorbs a little of the festival). Used as a check that the learning is not inventing structure.

### 2.7 Purchases can be rebuilt from sales plus stock, and sales alone hide them (`src/cashflow.ts`)
Quanto has no purchase register, so what was bought is rebuilt two independent ways and compared, on the first client's 16 monthly stock reports:
- **Lots method**: for every lot, (units sold + units still in stock) × purchase rate, placed in the lot's purchase month.
- **Stock-change identity**: closing stock − opening stock + cost of sales, between consecutive stock reports.

Across the **15 report-to-report windows** the identity gave about **₹15.8 crore** and the lots method **₹16.4 crore**: **3.7% to 4% apart**, in
the direction expected (lots bought before the first sales month and stock written off or returned are the usual gaps). Sales alone saw only
**78%** of that buying overall, and only **38% to 49%** in the latest three months, because recent lots have not sold yet. Example month
(September 2026, ahead of Diwali): bought about **₹2.72 crore** at cost against about **₹0.55 crore** sold at cost. A sales-only view would have
called that month's cash movement a small profit when buying was five times the cost of sales. **Consequence**: the monthly routine is a sales
report **plus** a month-end stock report; without stock the Cash flow page shows no bought figure at all (rather than a misleadingly low one), and
the page states that purchases are not payments (supplier credit terms are unknown) and that the figure is an estimate. Caveat: one client; the
first client's stock reports were dated irregularly, which the monthly routine will fix. **Run end to end through the web** (a new company, a customer login, the real files uploaded one month at a time with the month chosen, as a client would):
28 files for May 2025 to October 2026 (18 sales months and 10 stock reports, 20,000 to 112,000 lines each, 2 to 9 seconds each) all loaded with no refusals,
and every page opened (Overview, Cash flow, Purchase tips, Season, Clearance, Buy plan, Suppliers, Import). Two things the test showed. The client's latest sales
file runs 24 October to 22 November, so the web upload refuses it ("covers 2 months"), as designed; it has to be exported by calendar month, or loaded with the
command-line importer. And a stock report with no date uses the end of the chosen month, which matched the month list. The Cash flow page's own cross-check on this
load: ₹15.81 crore from the change in stock against ₹16.39 crore from purchase dates (3.7% apart).
Re-run: import the client's files into a throwaway
database and open `/cash-flow`; the "How we know" card prints the identity check.

### 2.8 Retagging, bundles and campaigns (December 2026): rules, not yet tested predictions
**What was checked.** On generated sample data with known retags built in (justified cuts on old idle lots, some as a new barcode,
some below cost, young selling lots cut deep and sold the next day, and a little stock removed without a sale), the Retagging page found
the same-tag and new-tag cuts, raised red flags on the below-cost and cut-and-sold-at-once cases and amber on the too-early ones, and
listed the removed stock as "gone without a sale". On a generated company at about twice the first client's size (722,000 sales lines,
226,000 lots, 12 stock files) the retag page took about 8 seconds and the bundle page about 4 on first view, peak memory under 500 MB;
results are then cached until the next import.

**Run on the first client's real export (December 2026)**: 19 monthly sales files (May 2025 to November 2026, 705,000 lines,
88,000 bills) and 16 stock reports, loaded through the importer into a throwaway database. Retag page 4.2 s, bundles 1.7 s. Three
assumptions were **wrong** and are fixed:
1. *A bill's SALE RATE is not the price on the bill date.* Across all 19 files no barcode ever had two sale rates, and the rate matched
   the latest stock report on every barcode (older reports: 97% to 99%). It is the rate as at the export. Reading drops from bills
   produced **1,923 "retags", mostly false** (a bill rate compared with an older stock report's rate). Example: a lot listed at ₹599
   on two stock reports was billed at ₹299.50 in July (a counter discount: the bill value), and retagged to ₹375 by the September report.
   Price history now comes from stock reports only: **314 retags** (243 same tag, 71 new tag), 91 red, 128 amber.
2. *A lot missing from one stock report is often not gone.* 24,560 lots (₹2.38 crore at cost) looked "gone without a sale"; 12,445 of
   them were listed again in a later report and 11,499 sold later. Counting only lots never listed again and never sold again, and not
   the latest report's gaps: **8,590 lots, ₹65 lakh**, still unexplained (returns, branch transfers, or loss: the client must say).
3. *Bills hold free gifts.* Steel bowls, containers and a scheme voucher are billed at ₹0 to ₹1 and paired with everything; the voucher
   was offered as a bundle partner. Lines paid under ₹20 a piece are now left out of bundles.

Also seen: a new tag kept the old lot's PURCHASE DATE in 32 of 71 matches, so Quanto re-barcoding does both. Of the 91 below-cost cuts,
45 were on lots over a year old (old stock cleared below cost) and 3 on lots under 90 days. The bundles found make retail sense
(gents shirt with pant, saree with inskirt or lining cloth, tops with leggings). **None of these counts has been checked against the
client's own knowledge yet**; do that before quoting them.

**What has not been tested, and so must not be claimed.**
- **Whether each match is right is unconfirmed.** Same-tag cuts read SALE RATE from stock reports; new-tag cuts are an **inferred match**
  (old barcode gone unsold, new cheaper barcode with the same section, product, brand, supplier and purchase rate within 2%). Check a
  real client's re-barcoded items against the Retagging page before quoting any count. A new tag kept the old PURCHASE DATE in 32
  of 71 matches on the first client's export, so it varies. Where a new tag gets a fresh purchase date, retags also inflate the "fresh share" used by purchase
  tips; measure that too.
- The flags are **rules a person checks**, not predictions; no walk-forward test applies. Their thresholds (40% deep, 2 days, 30 days
  still selling) are starting choices.
- Bundles use co-occurrence on real bills, but whether a bundle offer **moves** the slow item has not been measured. Track sales of
  bundled items after an offer before claiming a recovery figure.

### 2.9 Supplier signals (`scripts/backtest-suppliers.ts`, `npm run backtest:suppliers`, December 2026)
At ten month-ends (October 2025 to July 2026) on the first client's export, every supplier name with ₹1 lakh bought in the prior 12
months was scored from data up to that date only; the outcome was the share of the cost it supplied in the next 60 days still unsold in
the latest stock report. Difference in unsold share (percentage points), suppliers **with** the signal minus **without** (top or
bottom third at that date):

| Signal | Oct | Nov | Dec | Jan | Feb | Mar | Apr | May | Jun | Jul | Reading |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **slow 60-day sell-through** | +10 | +2 | +10 | +12 | +12 | +9 | +16 | +24 | +4 | +13 | **worse at 10 of 10** |
| **fast 60-day sell-through** | −9 | −2 | −10 | −11 | −11 | −11 | −12 | −15 | −7 | −17 | **better at 10 of 10** |
| narrow range (few of its lots sell) | −6 | +1 | +4 | +10 | +15 | +4 | +7 | +12 | +8 | +8 | worse at 9 of 10 |
| high old-stock share | −4 | −3 | +2 | +1 | +8 | +5 | +1 | +7 | +7 | +2 | weak |
| deep markdown | +8 | +1 | −5 | −5 | −3 | −2 | −8 | −6 | −2 | −3 | unstable (mostly *better*) |
| low margin | +4 | −3 | +1 | +1 | +1 | 0 | −6 | −4 | +3 | −6 | unstable |
| low cost-to-tag ratio | +10 | +3 | 0 | 0 | 0 | +2 | +11 | +9 | −1 | +8 | unstable |
| seasonal (best 3 months ≥ top third) | n/a | n/a | n/a | n/a | n/a | n/a | −6 | −8 | −2 | −9 | too few cut-offs |

**Consequence**: the Supplier review's Grow / Review verdict uses 60-day sell-through only (as the Suppliers scorecard does); "only a
few of its items sell" is given as a reason; markdown, margin, cost-to-tag, old stock and season are shown, never decide. A supplier
that gives a fat margin (low cost-to-tag) did not sell better; if anything worse. On the same export the page ranked 262 of 1,132
supplier names (73 Grow, 89 Review; average 49% sold within 60 days), found ₹1.12 crore in goods unsold for 90 days, ₹69.6 lakh of
slow items bought again (41 items, six months), ₹0.9 lakh paid extra through cost creep at the same tag (166 items) and 128 new or
returning suppliers. Supplier groups were **not** applied in the test, so it does not depend on anyone's tagging. Not yet checked with
the client: whether the suggested groups and new-supplier links are right.

### 2.10 Data plausibility checks against ERP practice (first client's 16 stock reports, December 2026)

- **Purchase rate edited after goods-in?** 7,449 barcode-to-barcode changes of purchase rate between consecutive stock reports, but
  7,414 of them are under 1% (rounding) and only 12 move more than 3%. Net effect about ₹12,000 across a year. Not a control gap; no check added.
- **Purchase rate far above the sale rate**: 26 to 59 lots a report (cost on average 2.5 times the tag, about ₹12,000 at cost in the
  latest report). Almost always keying slips, so stock imports now warn when cost is over 1.5 times the sale rate (`COST_SLIP`).
  Smaller gaps are left alone: a clearance price can genuinely be below cost.
- **Sales lines with purchase rate above sale rate** (3,742 of 718,447): not flagged, because a sales export's SALE RATE is the
  rate at export time (2.8), often after a markdown.

## 3. Things that were tried and failed (so they are not tried again)

| Idea | Why it failed |
|---|---|
| "Same weeks last year" seasonality | Festival dates move up to a month; a late Diwali looked like a quiet December. |
| Shrinking last year's seasonal swing by half | Forecast a post-Diwali lull as if it were still the festival (a ₹259 lakh plan vs ₹70 lakh normal). |
| Age-based sell rates fitted on one history, applied as "stock covers demand" | Made existing stock appear to cover everything; plan collapsed to ₹3 lakh. |
| Copying the client's own typical stock cover as the target | Reproduces habit and releases no cash. Target cover is now a setting (default 75 days). |
| Verdicts from sales trend, discount or margin | Signs flipped between cut-offs (2.3). |
| Sales-only "went quiet" lot lists | 90% noise (2.2). |
| Aggregating stock at cell level and replaying demand | Hides that stock in a cell can't serve demand for a different size or design; flattered the engine. |

## 4. How to add or re-run evidence

1. Put the client's exports **outside the repository** and import them into a throwaway database:
   `DB_PATH=/tmp/test.db node src/importcli.ts "Test company" sales-*.xlsx stock-*.xlsx`.
2. Run the relevant script against it (`DB_PATH=/tmp/test.db node scripts/backtest-season.ts <orgId> <region>`; same for tips).
3. If you add a signal, add it to `scripts/backtest-tips.ts` and require it to **keep its sign at most cut-offs** before it may decide a verdict.
4. Record the result in section 2 with the date range and what it changes, move failures to section 3, and update every quoted figure
   (`README.md`, `Architecture.md` section 10, `src/tips.ts` header, `views/potips.ejs`).
5. Do not paste client rows, brand or supplier names into this file.
