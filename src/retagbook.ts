/**
 * The retagging report as an Excel workbook, to keep each month and hand to the owner, an auditor or a store manager on demand.
 * One sheet per question: Summary, Red flags, All retags, Due for retag, Gone without a sale, patterns by supplier / brand /
 * section / month, and Bundles. Flat tables (one row per finding) so they filter and pivot.
 */
import ExcelJS from "exceljs";
import { FLAGS } from "./retag.ts";
import type { dueForRetag, findRetags, Group, retagSummary } from "./retag.ts";
import type { bundlesAndCampaigns } from "./bundles.ts";
import { itemName } from "./bundles.ts";

export const AMBER = "FFF2AC3C", INK = "FF111111", GREY = "FF8A8D8D", RED = "FFB02A00";
export const RS = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"##,##0';
export const PCT = "0%";

export type Col = { h: string; w: number; f?: string };
export function table(wb: ExcelJS.Workbook, name: string, title: string, note: string, cols: Col[], rows: (string | number | null)[][], tint?: (r: number) => string | null) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 4 }] });
  ws.getCell("A1").value = title; ws.getCell("A1").font = { bold: true, size: 14 };
  ws.getCell("A2").value = note; ws.getCell("A2").font = { color: { argb: GREY } };
  const head = ws.getRow(4);
  cols.forEach((c, i) => { head.getCell(i + 1).value = c.h; ws.getColumn(i + 1).width = c.w; if (c.f) ws.getColumn(i + 1).numFmt = c.f; });
  head.height = 32;
  head.eachCell((c) => { c.font = { bold: true, color: { argb: INK } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AMBER } }; c.alignment = { vertical: "middle", wrapText: true }; });
  rows.forEach((r, i) => {
    const row = ws.getRow(5 + i); row.values = r;
    const t = tint?.(i); if (t) row.eachCell((c) => { c.font = { color: { argb: t } }; });
  });
  if (rows.length) ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: cols.length } };
  else ws.getCell("A5").value = "Nothing to show.";
  return ws;
}

const flagText = (f: string[]) => f.map((x) => FLAGS[x as keyof typeof FLAGS]?.text ?? x).join(" ");

export async function retagWorkbook(o: { company: string; r: ReturnType<typeof findRetags>; sum: ReturnType<typeof retagSummary>; due: ReturnType<typeof dueForRetag> | null;
  pat: { supplier: Group[]; brand: Group[]; section: Group[]; month: Group[] }; b: ReturnType<typeof bundlesAndCampaigns> }): Promise<Buffer> {
  const { r, sum, due, pat, b } = o;
  const wb = new ExcelJS.Workbook(); wb.creator = "Cashflow"; wb.created = new Date();

  const s = wb.addWorksheet("Summary");
  s.getColumn(1).width = 58; s.getColumn(2).width = 22;
  s.getCell("A1").value = `Retagging report: ${o.company}`; s.getCell("A1").font = { bold: true, size: 16 };
  s.getCell("A2").value = `Data through ${r.through}. Agreed rule: retag only after ${r.after} days in stock with no sale. Prices include tax; money figures are before tax.`;
  s.getCell("A2").font = { color: { argb: GREY } };
  const lines: [string, string | number | null, string?][] = [
    ["Price cuts found", sum.count], ["Pieces re-priced", Math.round(sum.pieces)], ["Markdown given on pieces sold at the new price (₹, before tax)", Math.round(sum.givenAway), RS],
    ["Red flags (below cost, or cut and sold within 2 days)", sum.red], ["Amber flags (too early, still selling, very deep, cut again)", sum.amber],
    ["Cuts below cost plus tax", sum.belowCost], ["Cuts before the agreed number of days", sum.early],
    ["Share of re-priced pieces sold within 7 days", sum.sold7Share, PCT], ["Share of re-priced pieces sold within 30 days", sum.soldShare, PCT],
    ["Cuts that sold nothing in 30 days", sum.noSale30], ["New-tag retags (matched, need confirming in Quanto)", sum.inferred],
    ["Due for a retag now (lots)", due ? due.total.lots : "needs a stock report"], ["Due for a retag now (₹ at cost)", due ? Math.round(due.total.value) : null, RS],
    ["Stock gone without a sale (lots)", r.missing.length], ["Stock gone without a sale (₹ at cost)", Math.round(r.missing.reduce((a, m) => a + m.cost, 0)), RS],
  ];
  lines.forEach(([k, v, f], i) => { const c = s.getCell(4 + i, 2); s.getCell(4 + i, 1).value = k; c.value = v; if (f) c.numFmt = f; c.font = { bold: true }; });
  s.getCell(4 + lines.length + 1, 1).value = "The data does not say who changed a price. Every flag is a prompt to check, not proof. New-tag retags are matched by item and cost and must be confirmed in Quanto.";
  s.getCell(4 + lines.length + 1, 1).font = { italic: true, color: { argb: GREY } };

  const retagCols: Col[] = [{ h: "Level", w: 8 }, { h: "Barcode now", w: 14 }, { h: "Old barcode", w: 14 }, { h: "How", w: 12 }, { h: "Section", w: 18 }, { h: "Product", w: 14 }, { h: "Brand", w: 14 }, { h: "Supplier", w: 20 },
    { h: "Old price (₹)", w: 10, f: RS }, { h: "New price (₹)", w: 10, f: RS }, { h: "Cut", w: 7, f: PCT }, { h: "Lowest price above cost (₹)", w: 11, f: RS }, { h: "Old price last seen", w: 12 }, { h: "New price first seen", w: 12 },
    { h: "Days in stock at the cut", w: 9 }, { h: "Days since last sale", w: 9 }, { h: "Pieces", w: 7 }, { h: "Sold in 7 days", w: 8 }, { h: "Sold in 30 days", w: 8 }, { h: "Cash in 30 days (₹)", w: 11, f: RS },
    { h: "Markdown given (₹)", w: 11, f: RS }, { h: "In clearance plan", w: 9 }, { h: "Why flagged", w: 70 }];
  const retagRow = (x: (typeof r.list)[number]) => [x.level, x.barcode, x.oldBarcode ?? "", x.how === "same" ? "same tag" : x.likely ? "new tag (likely)" : "new tag (possible)", x.section, x.product, x.brand, x.supplier,
    x.oldPrice, x.newPrice, x.cut, x.floor, x.since, x.on, x.ageAt, x.idleAt, Math.round(x.qty * 10) / 10, x.sold7, x.sold30, Math.round(x.cash30), Math.round(x.givenAway), x.planned ? "yes" : "no", flagText(x.flags)];
  const flagged = r.list.filter((x) => x.level !== "ok").sort((a, c) => (a.level === c.level ? 0 : a.level === "red" ? -1 : 1));
  table(wb, "Red flags", "Price cuts to check", "Red first. Share with the owner or the senior person responsible.", retagCols, flagged.map(retagRow), (i) => (flagged[i].level === "red" ? RED : null));
  table(wb, "All retags", "Every price cut found", "Same tag: the barcode's price dropped. New tag: an old barcode left stock unsold and a cheaper one for the same item appeared.", retagCols, r.list.map(retagRow), (i) => (r.list[i].level === "red" ? RED : null));

  if (due) table(wb, "Due for retag", `Due for a retag: in stock ${due.after}+ days, no sale for ${due.after}+ days`, "Suggested price is 20% off, never below cost plus tax. Reprice in Quanto.",
    [{ h: "Barcode", w: 14 }, { h: "Section", w: 18 }, { h: "Product", w: 14 }, { h: "Brand", w: 14 }, { h: "Supplier", w: 20 }, { h: "Size", w: 7 }, { h: "Pieces", w: 7 }, { h: "Price now (₹)", w: 10, f: RS },
      { h: "Suggested price (₹)", w: 10, f: RS }, { h: "Lowest price above cost (₹)", w: 11, f: RS }, { h: "Days in stock", w: 9 }, { h: "Days since last sale", w: 9 }, { h: "Stock at cost (₹)", w: 11, f: RS }],
    due.due.map((d) => [d.barcode, d.section, d.product, d.brand, d.supplier, d.size ?? "", d.qty, d.mrp, d.price, d.floor, d.age, d.idle, Math.round(d.value)]));

  table(wb, "Gone without a sale", "Stock that left between two stock reports without a sale or a matching new tag", "Could be a return to the supplier, a move to another branch, a retag we could not match, or missing stock. Check each.",
    [{ h: "Barcode", w: 14 }, { h: "Section", w: 18 }, { h: "Product", w: 14 }, { h: "Brand", w: 14 }, { h: "Supplier", w: 20 }, { h: "Pieces", w: 7 }, { h: "At cost (₹)", w: 11, f: RS }, { h: "In stock on", w: 12 }, { h: "Gone by", w: 12 }],
    r.missing.map((m) => [m.barcode, m.section, m.product, m.brand, m.supplier, m.units, Math.round(m.cost), m.from, m.to]));

  const gCols = (h: string): Col[] => [{ h, w: 24 }, { h: "Price cuts", w: 9 }, { h: "Cuts per 100 lots", w: 9 }, { h: "Pieces re-priced", w: 9 }, { h: "Markdown given (₹)", w: 12, f: RS }, { h: "Red", w: 6 }, { h: "Amber", w: 7 }, { h: "Sold within 30 days", w: 9, f: PCT }];
  const gRows = (g: Group[]) => g.map((x) => [x.name, x.retags, x.lots ? Math.round(x.rate * 1000) / 10 : null, Math.round(x.pieces), Math.round(x.givenAway), x.red, x.amber, x.window30 ? x.sold30 / x.window30 : null]);
  table(wb, "By supplier", "Retags by supplier", "A supplier whose lots are often cut is a buying problem: buy less from them or agree returns.", gCols("Supplier"), gRows(pat.supplier));
  table(wb, "By brand", "Retags by brand", "", gCols("Brand"), gRows(pat.brand));
  table(wb, "By section", "Retags by section", "", gCols("Section"), gRows(pat.section));
  table(wb, "By month", "Retags by month", "", gCols("Month"), gRows(pat.month));

  table(wb, "Bundles", "Bundle slow stock with what it is bought with", b.hasBills ? `From ${b.bills.toLocaleString("en-IN")} bills in the last 12 months. Discount never takes the slow piece below cost plus tax.` : "Needs BILL NO in the sales report.",
    [{ h: "Slow item", w: 30 }, { h: "Stock at cost (₹)", w: 12, f: RS }, { h: "Pieces", w: 8 }, { h: "Pair it with", w: 30 }, { h: "Bills with both", w: 9 }, { h: "Share of partner's bills", w: 10, f: PCT }, { h: "Times more than chance", w: 10 }, { h: "Offer up to", w: 8, f: PCT }],
    b.bundles.map((x) => [itemName(x.slow.key), Math.round(x.slow.value), x.slow.pieces, itemName(x.partner), x.together, x.share, Math.round(x.lift * 10) / 10, x.off]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
