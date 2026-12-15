# Domain guide

The business this product serves, the words it uses, and how advice should be phrased. Read this before changing any
recommendation, page text, or assumption about how a shop trades.

## 1. The customer

An owner (often the buyer too) of **one to a few clothing and textile shops** in South India, selling sarees, readymade garments
for men, women and children, dhoti and towels, fabric and suiting, innerwear. They buy from **many small suppliers** in
Tamil Nadu and across India, in **small lots** (the median lot on the first client was about 3 pieces), and they price against a
printed list price. They bill on **Quanto**. They are busy, not analysts: they want to know *what to do*.

Their problems, in their order of pain:
1. **Dead stock**: they overbuy, buy what is not selling, or buy from a brand or supplier that doesn't sell through.
2. **Shortage**: they buy too little of what does sell, especially before festivals.
3. **Not knowing when to mark down**, so old stock sits until a sale month.

The product exists to turn those into cash: buy less of what sticks, buy in time for what sells, and clear old stock early at a
price that is still above cost.

## 2. Glossary

| Term | Meaning here |
|---|---|
| **Lot / barcode** | One purchase of one item: a purchase date, a purchase rate, a quantity. The barcode printed on it identifies the lot. Everything is measured per lot. Not a re-buyable product. |
| **Section** | The shop's own department (`GENTS READYMADE`, `SILK SAREES`, `DHOTHY & TOWEL`, `SHIRTING & SUITING`). Free text, spelled differently by every shop. |
| **Product** | The item type inside a section (`SHIRT`, `KURTI`, `KOORA PATTU`). |
| **MRP / sale rate** | The list price on the tag, per unit (per metre for fabric). Discounts are taken off it. |
| **Purchase rate / cost** | What the shop paid per unit, **before tax**. |
| **Taxable / net sales** | Sales value excluding tax. Used for all sales figures. |
| **GST** | The tax added to the sale. The product assumes a flat 5% when computing price floors; real clothing tax is 5% up to a price threshold and higher above it, so this is a known simplification. |
| **Margin** | `(taxable − qty × cost) ÷ taxable`. |
| **Quanto** | The billing software the first client uses; its reports are the product's only input. |
| **Fresh lot / fresh share** | A lot less than about 2 months old when it sold. A brand's *fresh share* is the part of its sales that came from such lots. High means new stock sells soon after it arrives. |
| **Old lot / old share** | A lot more than 6 months old when it sold. High means the brand is selling through old stock. |
| **Stuck stock** | Stock older than 180 days with no sale for 90 days. The clearance pool. |
| **Bought vs stock now (Suppliers page)** | "Bought 2–12 mo ago" is lots bought 2 to 12 months back (sold plus left), so each has had its full 60 days; "Stock now" is everything on the latest stock report, whenever bought. They cover different lots and do not add up; owners asked about this, so the page says it. |
| **Stock cover (days)** | Stock at cost ÷ average daily cost of sales. How many days the stock would last. |
| **Sell-through** | Share of a lot's value sold within a period (here 30 or 60 days after purchase). |
| **Open-to-buy** | The classic buying budget: expected sales + stock wanted at the end − stock you can really sell today. |
| **Markdown ladder** | Tier 1 (20% off) → Tier 2 (30% off) → Tier 3 (bundle, return to supplier, or sell in bulk), each step after a stall; never below cost plus tax. |
| **Lift** | How much busier a season is than the shop's normal level: 1.0× is normal, 5× is five times, 0.9× is quieter. |
| **Normal level / baseline** | The shop's ordinary trading with festivals removed. |
| **Deseasonalised level** | Recent sales divided by the season effect of those days. The current "normal". |
| **Retag / price cut** | Lowering the price of stock already bought: either the same barcode gets a lower SALE RATE, or a new barcode sticker with a lower price replaces the old one. Shops lose a lot of margin this way, and an early or below-cost retag can hide favours or fraud. |
| **Same tag / new tag** | How a retag shows in the data. *Same tag*: the barcode's sale rate drops between two month-end stock reports (a sales report shows today's price, so it can't date a cut). *New tag*: an old barcode leaves stock unsold and a cheaper barcode for the same item appears; we **match** these by item and cost, so a new-tag retag is always labelled "confirm in Quanto". |
| **Sell-through (60 days)** | Share of what was bought (at cost) that sold within 60 days of arriving. The one supplier measure that predicted how the next purchase from that supplier would do. Retail calls the general idea STR (sell-through rate). |
| **Tag price / markdown** | The tag is the sale rate on the first stock report that lists the item; markdown is how far under the tag it actually sold (counter discount, retag or end-of-season sale together). "Sold on markdown" means paid 15% or more under the tag. |
| **Money stuck** | Stock bought 90 days ago or more with no sale for 90 days, at cost. Payments are not in the reports, so the page says "if you pay within 90 days, this is cash already paid out". |
| **National brand / own label** | A brand bought through three or more businesses, or carrying its maker's name, is treated as a national brand; everything else is a supplier's own label and is compared like for like. The owner can switch any name. |
| **Supplier group** | Several billing names that are one business (for example a firm and its "Pvt Ltd" or a second-city name). Suggested from shared name words or brands; only the owner's confirmation groups them. |
| **Change history** | The permanent list of who changed a supplier group, brand class, vendor check or the retag rule, from what to what, and when. Nothing in it can be edited; it is what lets an owner or auditor trace a decision later. |
| **Keying slip (purchase rate)** | A stock lot whose purchase rate is more than 1.5 times its sale rate. Shown as an import warning with an example barcode, so it can be corrected in Quanto. |
| **Agreed retag days** | The company's own rule (default 90; 60 to 180): a lot is due for a retag only after this many days in stock **and** this many days with no sale. Set on the Retagging page. |
| **Red / amber flag** | Red: the new price is below cost plus tax, or the price was cut and the piece sold within 2 days on a young lot or a deep cut. Amber: cut before the agreed days, cut while it was still selling (sold in the last 30 days), cut more than 40% outside the clearance plan, or cut more than once. A flag is a prompt to check, never proof. |
| **Markdown given away** | `(old price − new price) ÷ (1 + tax) × pieces sold at the new price`: the margin a retag cost. |
| **Gone without a sale** | Stock in one stock report and missing from the next with no sale and no matching new tag: a supplier return, a branch transfer, an unmatched retag, or missing stock. |
| **Bundle** | Selling a slow item with one it is often bought with on the same bill (at least 12 bills, at least 1.3× more often than chance, and at least 5% of the partner's bills), at a discount that never goes below cost plus tax. |
| **WAPE** | Weighted absolute percentage error of a forecast: total absolute miss ÷ total actual. Lower is better. |

## 3. The South Indian calendar, and why the product models it this way

Two kinds of season, handled differently (see `src/calendar.ts`):

**Lunar-calendar festivals move every year**, sometimes by a month. They are tabled by date for 2025 to 2028: **Diwali** (20 Oct
2025, 8 Nov 2026, 29 Oct 2027, 17 Oct 2028), **Navaratri / Dasara** (Vijayadashami), **Onam**, **Vinayaka Chaturthi**,
**Ugadi**, **Eid ul-Fitr**, **Bakrid**. Because they move, "the same weeks last year" is the wrong comparison: a late Diwali
makes this year's quiet post-festival weeks look like last year's festival weeks. Seasons are anchored to the **event**.

**Solar-calendar seasons are fixed by the sun** (same date every year, give or take a day):
- **Pongal / Makar Sankranti**, 14 January: new clothes, dhoti and towels, children's wear. Build-up from about 2 January.
- **Tamil New Year (Puthandu) and Vishu**, 14 April.
- **Christmas**, 25 December: strongest in Kerala.
- **Aadi masam** (Tamil Nadu) and **Karkidakam** (Kerala), about **17 July to 16 August**: traditionally *inauspicious for new
  purchases and weddings*, so textbook advice calls it a lull; shops answer it with **Aadi sales**. **It is not a lull for every
  shop**: the first client's Aadi sales ran at 1.1× its normal level in both years. This is why the engine measures each shop's
  own Aadi effect and does not assume one.
- **Margazhi**, about **16 December to 13 January**: no weddings or new beginnings; a mild lull before the Pongal build-up
  (0.9× on the first client).
- **School reopening**, late May to mid June: uniforms and children's wear.

**Regions** (`orgs.region`) choose which events apply: Tamil Nadu (Pongal, Tamil New Year, Aadi, Margazhi, Vinayaka
Chaturthi), Kerala (Onam, Vishu, Karkidakam, Christmas weighted up), Karnataka (Ugadi, Sankranti, Dasara), Andhra
Pradesh and Telangana (Sankranti, Ugadi, Dasara/Bathukamma). All regions share Diwali, Eid, Bakrid, Christmas, school reopening.

**Not yet modelled** (see Plan.md): the wedding-season muhurtham windows, Purattasi, Karthigai Deepam, Varalakshmi Vratham, Akshaya
Tritiya. Eid dates depend on moon sighting and can shift a day.

How strong a season is, per category, is **learned from each shop's own sales**. The first client's Diwali was about 5× its normal
level over a 25-day build-up, Pongal about 1.7×, and Diwali lifted every category (silk sarees least, about 3.5×; gents, ladies and
kids about 5.5×). These are one shop's numbers; expect other shops, and other states, to differ.

**Bought, sold, and paid are three different things.** *Sold* is what customers took (shown at cost for the cash view); *bought* is stock that
arrived from suppliers (rebuilt by the app from lots and stock, an estimate); *paid* depends on supplier credit terms the app does not know.
Heavy buying before a festival is healthy; heavy buying with no festival near is what the Cash flow page marks "worth a second look".

## 4. What a good recommendation sounds like

- **Say what to do, then why, in one or two plain sentences.** "Buy pieces priced ₹275 to ₹500. They are 65% of what you sell." Not
  "price-band share optimisation".
- **Use rupees and pieces in Indian grouping** (₹4,55,000; `short()` gives "₹4.55 Cr", "₹45.5 L").
- **One action per line**, with the date or condition: "Stock should be on the shelf by 2027-01-02."
- **State the limit where it applies**: "This doesn't know what is on your shelf." "Seen once; blended with a starting estimate."
- **Prompts, not verdicts**: a "Buy carefully" tag means *look closer before ordering*, because the tested effect is real but modest.
- **Revenue forecasts are estimates of taxable sales before GST**, shown by calendar month. The first period may be partial; at least 150 days of sales are needed. The first 30 days have been walk-forward tested on one retailer; longer periods are less certain.
- **No jargon without the plain version next to it** (cover, sell-through, lift, WAPE are explained on the page or avoided).
- **Never present an estimate as a measurement.** Starting estimates, one-time lifts and filled-in costs are labelled.

**Wording for retags.** Never accuse: "Ask who changed the price and why, and check the bill", not "fraud". Say what the data cannot
show: who changed the price (Quanto's report doesn't say), and that a new-tag match must be confirmed. When a cut sold nothing in 30 days,
say a lower price alone did not move it and suggest a bundle, a return to the supplier or a bulk sale instead of a second cut.

## 5. Things that look like bugs but are not

- A brand with 100% "sell-through" in a sales-only company: that figure is **meaningless** without stock (sold lots only); those pages are hidden in sales-only mode on purpose.
- Aadi masam shown as 1.1× rather than a lull: the shop's data says so.
- Stock value that differs from the exported `Cost Price` total: we use `qty × purchase rate` before tax, deliberately.
- Lots with a purchase date equal to their first bill date: the export had no purchase date; their age is approximate.
- A retag dated on a month-end: when the lower price is first seen on a stock report, that report's date is shown; the change may be up to a month earlier.
- A "+" after pieces on the Retagging page: no stock report has followed the cut yet, so pieces are counted from bills only (a lower bound).
- Year-on-year sections saying "needs about 18 months": the comparison needs the same six months a year earlier to be inside the data.
