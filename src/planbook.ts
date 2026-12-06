/**
 * The buy plan as an Excel workbook with two sheets, so each reads on its own:
 *   Summary    one row per section: what to buy this cycle and why (the top-level plan)
 *   Brand plan one row per section and brand: how much of the section's budget goes to each brand, and in which price range
 * Real .xlsx (not CSV), so the rupee sign, Indian number grouping and column widths survive in Excel on any machine.
 */
import ExcelJS from "exceljs";
import type { buyPlan } from "./reports.ts";
import type { TipsResult } from "./tips.ts";

type Plan = ReturnType<typeof buyPlan>;

const AMBER = "FFF2AC3C", INK = "FF111111", GREY = "FF8A8D8D", BAND = "FFF3EFE3";
/** Indian digit grouping (12,34,567) with a rupee sign, in a number format Excel, Numbers and LibreOffice all read. */
const RS = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"##,##0';
const money = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const range = (r: [number, number] | null) => (r ? `₹${r[0].toLocaleString("en-IN")} to ₹${r[1].toLocaleString("en-IN")}` : "not enough sales to say");

function header(ws: ExcelJS.Worksheet, row: number, labels: string[]) {
  const r = ws.getRow(row);
  labels.forEach((l, i) => { r.getCell(i + 1).value = l; });
  r.height = 34;
  r.eachCell((c) => {
    c.font = { bold: true, color: { argb: INK }, size: 11 };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AMBER } };
    c.alignment = { vertical: "middle", wrapText: true };
    c.border = { bottom: { style: "medium", color: { argb: INK } } };
  });
}

export async function planWorkbook(plan: Plan, tips: TipsResult, o: { company: string; cover: number; adjust: number }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Cashflow"; wb.created = new Date();
  const tipOf = new Map(tips.brands.map((b) => [b.brand, b]));

  // ---- Sheet 1: Summary ----
  const s = wb.addWorksheet("Summary", { views: [{ state: "frozen", ySplit: 5 }] });
  s.getCell("A1").value = `Buy plan: ${o.company}`; s.getCell("A1").font = { bold: true, size: 16 };
  s.getCell("A2").value = `For the 30 days after ${plan.asOf}. Amounts are at cost, before tax.`;
  s.getCell("A3").value = `Target stock cover ${o.cover} days · sales adjustment ${o.adjust >= 0 ? "+" : ""}${o.adjust}% · the coming season is included automatically`;
  if (plan.staleStock) { s.getCell("A4").value = `Careful: the stock report is dated ${plan.staleStock.stockDate} but sales run to ${plan.staleStock.salesTo}. Buying since then is not counted as stock, so amounts may be too high.`; s.getCell("A4").font = { bold: true, color: { argb: "FFB02A00" } }; }
  s.getCell("A2").font = s.getCell("A3").font = { color: { argb: GREY } };
  header(s, 5, ["Section", "Plan", "Buy this much (₹)", "About (pieces)", "Price range to buy", "Where to place it", "Days of sellable stock now", "Expected sales, next 30 days (₹ at cost)", "Sellable stock now (₹)", "Why, and what to go easy on"]);
  let r = 6;
  const order = [...plan.plans].sort((a, b) => b.amount - a.amount);
  for (const p of order) {
    const bands = [...p.bands].sort((a, b) => b.share - a.share).slice(0, 2).map((b) => `${b.name} (${Math.round(b.share * 100)}%)`).join(", ");
    const sup = p.suppliers.slice(0, 3).map((x) => `${x.name} (${Math.round(x.share * 100)}%)`).join(", ");
    const note = [p.reason, p.avoidBrands.length ? `Go easy on these brands, they sell slowly here: ${p.avoidBrands.join(", ")}.` : "", p.avoid.length ? `Go easy on these suppliers: ${p.avoid.join(", ")}.` : ""].filter(Boolean).join("\n");
    const row = s.getRow(r++);
    row.values = [p.section, p.action, p.action === "Buy" ? Math.round(p.amount) : 0, p.action === "Buy" ? p.units : null, p.action === "Buy" ? bands : "", p.action === "Buy" ? sup : "",
      p.cover === null ? null : Math.round(p.cover), Math.round(p.forecast), Math.round(p.usableStock), note];
    row.getCell(10).alignment = { wrapText: true, vertical: "top" };
    row.getCell(5).alignment = row.getCell(6).alignment = { wrapText: true, vertical: "top" };
    row.getCell(2).font = { bold: true, color: { argb: p.action === "Buy" ? "FF2A6E2E" : GREY } };
    if (p.action !== "Buy") row.eachCell((c) => { if (Number(c.col) !== 2) c.font = { color: { argb: GREY } }; });
    row.getCell(3).font = { bold: true, color: { argb: p.action === "Buy" ? INK : GREY } };
    row.height = Math.max(32, 15 * Math.ceil(note.length / 70));
    row.eachCell((c) => { c.alignment = { ...(c.alignment ?? {}), vertical: "top" }; });
  }
  const last = r - 1;
  const tot = s.getRow(r++);
  tot.values = ["Total", "", { formula: `SUM(C6:C${last})`, result: Math.round(order.reduce((a, p) => a + p.amount, 0)) }, { formula: `SUM(D6:D${last})`, result: order.reduce((a, p) => a + (p.action === "Buy" ? p.units : 0), 0) }];
  tot.eachCell((c) => { c.font = { bold: true }; c.border = { top: { style: "thin", color: { argb: INK } } }; });
  s.autoFilter = { from: "A5", to: `J${last}` };
  for (let i = 6; i <= r; i++) { s.getCell(`C${i}`).numFmt = RS; s.getCell(`H${i}`).numFmt = RS; s.getCell(`I${i}`).numFmt = RS; s.getCell(`D${i}`).numFmt = "#,##0"; }
  s.columns = [{ width: 24 }, { width: 11 }, { width: 18 }, { width: 13 }, { width: 30 }, { width: 38 }, { width: 14 }, { width: 22 }, { width: 18 }, { width: 70 }];
  r += 1;
  for (const line of [
    `You usually buy about ${money(plan.monthlyBuy)} a month; this plan suggests ${money(plan.total)}.`,
    "This is a planning guide from your own sales and stock. It does not know about supplier minimums, lead times, cash on hand or what is already on order.",
    "The Brand plan sheet shows how each section's amount is split across brands.",
  ]) { s.getCell(`A${r++}`).value = line; s.getCell(`A${r - 1}`).font = { italic: true, color: { argb: GREY } }; }

  // ---- Sheet 2: Brand plan ----
  const b = wb.addWorksheet("Brand plan", { views: [{ state: "frozen", ySplit: 3 }] });
  b.getCell("A1").value = `Brand plan: ${o.company}`; b.getCell("A1").font = { bold: true, size: 16 };
  b.getCell("A2").value = "How each section's amount is split across its brands. Sections with nothing to buy are not listed."; b.getCell("A2").font = { color: { argb: GREY } };
  header(b, 3, ["Section", "Brand", "Buy this much (₹)", "About (pieces)", "Share of section", "Price range to buy", "Main supplier", "How it sells", "Most to order now, all sections (₹)", "Already on the shelf (₹)", "Note"]);
  let br = 4, shade = false;
  for (const p of order.filter((x) => x.action === "Buy" && x.brands.length)) {
    shade = !shade;
    for (const x of p.brands) {
      const t = tipOf.get(x.name);
      const row = b.getRow(br++);
      row.values = [p.section, x.name, Math.round(x.amount), x.units, x.share, range(x.range ?? (t?.range ? [t.range.low, t.range.high] : null)), x.supplier,
        t ? t.kind : "Too little data", t && t.kind !== "Too little data" ? Math.round(t.capCost) : null, t?.onShelf != null ? Math.round(t.onShelf) : null,
        [t?.kind === "Buy carefully" ? "Its lots take longer to sell: check what is on the shelf before ordering." : t?.kind === "Reorder freely" ? "New lots sell soon after arriving: reorder when you run low, in small orders." : "",
          t && t.kind !== "Too little data" && x.amount > t.capCost ? (t.capCost <= 0 ? "You already hold enough of this brand on the shelf: hold off ordering it until stock comes down." : `More than the most to order now (${money(t.capCost)}): place it as ${Math.ceil(x.amount / t.capCost)} or more smaller orders over the month.`) : ""].filter(Boolean).join(" ")];
      row.eachCell((c) => { c.alignment = { vertical: "top", wrapText: Number(c.col) === 11 }; if (shade) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } }; });
      row.getCell(3).numFmt = RS; row.getCell(9).numFmt = RS; row.getCell(10).numFmt = RS; row.getCell(4).numFmt = "#,##0"; row.getCell(5).numFmt = "0%";
      row.getCell(3).font = { bold: true };
      if (x.verdict === "Scale up") row.getCell(2).font = { bold: true, color: { argb: "FF2A6E2E" } };
    }
  }
  if (br === 4) b.getCell("A4").value = "No section has a brand-level split yet. This needs more purchase history.";
  else b.autoFilter = { from: "A3", to: `K${br - 1}` };
  b.columns = [{ width: 24 }, { width: 24 }, { width: 18 }, { width: 13 }, { width: 12 }, { width: 24 }, { width: 28 }, { width: 16 }, { width: 22 }, { width: 20 }, { width: 62 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}
