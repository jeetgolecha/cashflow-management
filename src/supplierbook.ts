/**
 * The supplier review as an Excel workbook, to keep each month and share with the owner or a buyer on demand. One sheet per
 * question, flat (one row per finding) so it filters and pivots. Same layout helpers as the retag workbook.
 */
import ExcelJS from "exceljs";
import { GREY, PCT, RED, RS, table } from "./retagbook.ts";
import type { supplierReview } from "./supplierreview.ts";
import { SUPPLIER } from "./supplierreview.ts";

const pct = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 1000);

type Change = { object: string; key: string; old: string | null; new: string | null; by: string; at: string };
const WHAT: Record<string, string> = { group: "Supplier group", brand: "Brand class", checked: "Validation form check" };

export async function supplierWorkbook(company: string, r: ReturnType<typeof supplierReview>, history: Change[] = []): Promise<Buffer> {
  const wb = new ExcelJS.Workbook(); wb.creator = "Cashflow"; wb.created = new Date();
  const s = wb.addWorksheet("Summary");
  s.getColumn(1).width = 62; s.getColumn(2).width = 20;
  s.getCell("A1").value = `Supplier review: ${company}`; s.getCell("A1").font = { bold: true, size: 16 };
  s.getCell("A2").value = `Data through ${r.asOf}. Sales, margin and markdown over the last 12 months. Money figures at cost unless stated.`; s.getCell("A2").font = { color: { argb: GREY } };
  const lines: [string, number | string, string?][] = [
    ["Supplier names in your data", r.totals.suppliers], ["Suppliers (or groups) ranked: ₹1 lakh or more bought in 12 months", r.totals.ranked],
    ["Average share sold within 60 days of buying", r.avg, PCT],
    ["Grow (sells 8 points or more faster than average)", r.rows.filter((x) => x.verdict === "Grow").length],
    ["Review (sells 8 points or more slower than average)", r.rows.filter((x) => x.verdict === "Review").length],
    ["Money in goods unsold for 90 days and more (₹ at cost)", Math.round(r.totals.dead), RS],
    ["Reordered while the same item was not selling (₹ at cost, last 6 months)", Math.round(r.totals.reordered), RS],
    ["Paid more for the same item at the same tag price (₹, 12 months)", Math.round(r.totals.creepExtra), RS],
    ["New or returning suppliers in the last 90 days", r.newSup.length], ["Suggested supplier groups to confirm", r.suggest.length],
  ];
  lines.forEach(([k, v, f], i) => { const row = s.getRow(4 + i); row.getCell(1).value = k; row.getCell(2).value = v; if (f) row.getCell(2).numFmt = f; });
  const n = 5 + lines.length;
  s.getCell(`A${n}`).value = "Not in a sales or stock report, so not measured here: delivery on time, ordered versus received, debit notes and quality complaints, payments, credit days and early-payment discounts.";
  s.getCell(`A${n}`).font = { color: { argb: RED } }; s.getCell(`A${n}`).alignment = { wrapText: true };

  table(wb, "Ranking", "Suppliers ranked by how fast their goods sell", "Verdict from the share sold within 60 days (tested on past data). Markdown, margin, range and season are information, not part of the verdict.",
    [{ h: "Rank", w: 6 }, { h: "Supplier or group", w: 34 }, { h: "Names billed under", w: 40 }, { h: "Verdict", w: 10 }, { h: "Bought, 12 months", w: 14, f: RS }, { h: "Sold in 60 days", w: 10, f: PCT },
      { h: "Items that sold", w: 10, f: PCT }, { h: "Markdown", w: 10, f: PCT }, { h: "Sold on markdown (pieces)", w: 12, f: PCT }, { h: "Margin", w: 9, f: PCT }, { h: "Old stock (180+ days)", w: 11, f: PCT },
      { h: "Stock now", w: 13, f: RS }, { h: "Unsold 90+ days", w: 13, f: RS }, { h: "Season", w: 18 }, { h: "Why", w: 50 }],
    r.rows.map((x, i) => [i + 1, x.name, x.members.join(", "), x.verdict, Math.round(x.bought), pct(x.sellThrough60), pct(x.range), pct(x.markdown), pct(x.saleShare), pct(x.margin), pct(x.agedShare),
      Math.round(x.stock), Math.round(x.dead), x.seasonal ? `Seasonal: ${x.best.join(", ")}` : "All year", x.reasons.join("; ")]));
  table(wb, "Money stuck", "Goods unsold for 90 days and more, by supplier", "If you pay suppliers within 90 days, this is cash already paid out and sitting on the shelf.",
    [{ h: "Supplier or group", w: 34 }, { h: "Unsold 90+ days (₹ at cost)", w: 16, f: RS }, { h: "Pieces", w: 9 }, { h: "All its stock (₹)", w: 15, f: RS }, { h: "Names", w: 40 }],
    r.stuck.map((x) => [x.name, Math.round(x.dead), Math.round(x.pieces), Math.round(x.stock), x.members.join(", ")]));
  table(wb, "Reorders of slow items", "Bought again while the same item from the same supplier had not sold for 90 days", `Last ${SUPPLIER.reorderLook} days. Same supplier (or group), section, product and brand.`,
    [{ h: "Supplier or group", w: 30 }, { h: "Section", w: 18 }, { h: "Product", w: 16 }, { h: "Brand", w: 16 }, { h: "First such reorder", w: 12 }, { h: "Reordered (₹)", w: 13, f: RS }, { h: "Unsold then (₹)", w: 13, f: RS }, { h: "Unsold pieces then", w: 10 }, { h: "Reorder sold so far", w: 10, f: PCT }],
    r.reorders.map((x) => [x.supplier, x.section, x.product, x.brand, x.on, Math.round(x.reordered), Math.round(x.stuckThen), Math.round(x.stuckPieces), pct(x.soldShare)]));
  table(wb, "Cost creep", "Same item at the same tag price, bought at a higher cost later", "Purchase rate before tax. Check whether the change was agreed.",
    [{ h: "Supplier or group", w: 30 }, { h: "Section", w: 18 }, { h: "Product", w: 16 }, { h: "Brand", w: 16 }, { h: "Tag price", w: 9, f: RS }, { h: "First bought", w: 12 }, { h: "Cost then", w: 10 }, { h: "Last bought", w: 12 }, { h: "Cost now", w: 10 }, { h: "Rise", w: 8, f: PCT }, { h: "Extra paid (₹)", w: 12, f: RS }, { h: "Pieces at higher cost", w: 10 }],
    r.creep.map((x) => [x.supplier, x.section, x.product, x.brand, x.tag, x.firstOn, Math.round(x.firstCost * 100) / 100, x.lastOn, Math.round(x.lastCost * 100) / 100, pct(x.rise), Math.round(x.extra), Math.round(x.pieces)]));
  table(wb, "Like for like", "Unbranded goods: the same item in the same tag price band, compared across suppliers", "Markdown = how far under the tag it sold. Lower is better. Branded goods are left out.",
    [{ h: "Section", w: 18 }, { h: "Product", w: 16 }, { h: "Tag band", w: 12 }, { h: "Supplier or group", w: 32 }, { h: "Markdown", w: 10, f: PCT }, { h: "Sold on markdown (pieces)", w: 12, f: PCT }, { h: "Margin", w: 9, f: PCT }, { h: "Pieces sold", w: 10 }],
    r.like.flatMap((c) => c.rows.map((x) => [c.section, c.product, c.band, x.name, pct(Math.max(0, x.markdown)), pct(x.onSale), pct(x.margin), Math.round(x.pieces)])));
  table(wb, "Brands", "National brands: what sold, how much on markdown, and whether to continue", "Continue / Keep / Review comes from the tested purchase-tip verdict for the brand. Sold on markdown = paid 15% or more under the tag.",
    [{ h: "Brand", w: 22 }, { h: "Verdict", w: 10 }, { h: "Bought through", w: 34 }, { h: "Sales (₹ with tax)", w: 14, f: RS }, { h: "Pieces sold", w: 10 }, { h: "Sold on markdown", w: 10, f: PCT }, { h: "Markdown given (₹)", w: 13, f: RS }, { h: "Margin", w: 9, f: PCT }, { h: "Sold in 60 days", w: 10, f: PCT }, { h: "Stock (₹)", w: 12, f: RS }, { h: "Old stock", w: 9, f: PCT }],
    r.brands.map((x) => [x.brand, x.verdict, x.suppliers.join(", "), Math.round(x.sales), Math.round(x.pieces), pct(x.onSaleShare), Math.round(x.markdownRs), pct(x.margin), pct(x.sellThrough60), Math.round(x.stock), pct(x.agedShare)]));
  table(wb, "New suppliers", "Suppliers first bought from in the last 90 days, or back after a year", "Check each against its vendor validation form. A link to an existing name may mean the same business under a new name.",
    [{ h: "Supplier or group", w: 32 }, { h: "New or returning", w: 10 }, { h: "First bought", w: 12 }, { h: "Bought (₹)", w: 12, f: RS }, { h: "Sold so far", w: 9, f: PCT }, { h: "Cost vs others, same item and price", w: 14 }, { h: "Looks linked to", w: 50 }, { h: "Form checked", w: 30 }],
    r.newSup.map((x) => [x.name, x.kind, x.first, Math.round(x.bought), pct(x.soldShare), x.dearer === null ? null : `${x.dearer >= 0 ? "+" : ""}${(x.dearer * 100).toFixed(1)} points`, x.linked.map((l) => `${l.name} (${l.why})`).join("; "), x.checked ?? "Not yet"]));
  table(wb, "Possible groups", "Supplier names that may be one business", "Confirm on the Supplier review page to study them together.",
    [{ h: "Supplier names", w: 70 }, { h: "Bought, 12 months (₹)", w: 15, f: RS }, { h: "Why", w: 50 }],
    r.suggest.map((x) => [x.suppliers.join(" + "), Math.round(x.spend), x.reasons.join(", ")]));
  table(wb, "Change history", "Every change to groups, brand classes and validation checks", "Old and new value, who and when (UTC). Kept permanently; nothing here can be edited.",
    [{ h: "When (UTC)", w: 18 }, { h: "What", w: 20 }, { h: "Supplier or brand", w: 34 }, { h: "Was", w: 30 }, { h: "Now", w: 30 }, { h: "By", w: 26 }],
    history.map((c) => [c.at, WHAT[c.object] ?? c.object, c.key, c.old ?? "(not set)", c.new ?? "(removed)", c.by]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
