import { all } from "./db.ts";

export const TARGET_COVER_DAYS = 45;   // never plan to hold more than this
export const OVERSTOCK_COVER_DAYS = 60;
export const DEAD_DAYS = 60;           // no sale in this long, with stock = dead

export type Status = "dead" | "overstocked" | "reorder" | "healthy";

interface ItemRow {
  id: number; brand: string; name: string; size: string; band: string;
  cost: number; price: number; pack_size: number; lead_days: number;
  on_hand: number; last_received: string | null;
  q28: number | null; last_sale: string | null;
}

export interface ItemMetric {
  id: number; brand: string; label: string; band: string;
  onHand: number; stockValue: number; velocity: number; cover: number | null;
  daysSinceSale: number | null; status: Status; trapped: number;
  suggestQty: number; suggestCost: number; action: string; leadDays: number;
}

function daysBetween(a: string) {
  return Math.floor((Date.now() - new Date(a).getTime()) / 864e5);
}

export function orgMetrics(orgId: number) {
  const rows = all<ItemRow>(
    `SELECT i.*, s.q28, s.last_sale FROM items i
     LEFT JOIN (SELECT item_id, SUM(CASE WHEN day >= date('now','-28 day') THEN qty END) q28, MAX(day) last_sale
                FROM sales GROUP BY item_id) s ON s.item_id = i.id
     WHERE i.org_id = ?`, orgId);

  const items: ItemMetric[] = rows.map((r) => {
    const velocity = (r.q28 ?? 0) / 28;
    const cover = velocity > 0 ? r.on_hand / velocity : null;
    const sinceSale = r.last_sale ? daysBetween(r.last_sale) : null;
    const value = r.on_hand * r.cost;
    let status: Status = "healthy";
    let trapped = 0;
    let action = "Keep buying as normal";
    if (r.on_hand > 0 && (sinceSale === null || sinceSale >= DEAD_DAYS)) {
      status = "dead"; trapped = value;
      action = sinceSale === null || sinceSale >= 90 ? "Return to vendor or liquidate" : "Markdown ~30% and stop buying";
    } else if (cover !== null && cover > OVERSTOCK_COVER_DAYS) {
      status = "overstocked";
      trapped = Math.max(0, r.on_hand - velocity * TARGET_COVER_DAYS) * r.cost;
      action = "Stop buying; bundle or mark down ~15%";
    } else if (velocity > 0 && (cover ?? 0) < r.lead_days + 7) {
      status = "reorder";
      action = "Reorder now";
    }
    let suggestQty = 0;
    if (velocity > 0 && status !== "dead" && status !== "overstocked") {
      const upTo = Math.min(velocity * (r.lead_days + 7) * 1.25, velocity * TARGET_COVER_DAYS);
      const need = upTo - r.on_hand;
      if (need > 0) suggestQty = Math.ceil(need / r.pack_size) * r.pack_size;
    }
    return {
      id: r.id, brand: r.brand, label: `${r.name} ${r.size} · ${r.band}`, band: r.band,
      onHand: r.on_hand, stockValue: value, velocity, cover, daysSinceSale: sinceSale,
      status, trapped, suggestQty, suggestCost: suggestQty * r.cost, action, leadDays: r.lead_days,
    };
  });

  const margin28 = new Map(rows.map((r) => [r.id, (r.q28 ?? 0) * (r.price - r.cost)]));
  const cogs28 = rows.reduce((a, r) => a + (r.q28 ?? 0) * r.cost, 0);

  const byStatus: Record<Status, number> = { dead: 0, overstocked: 0, reorder: 0, healthy: 0 };
  for (const i of items) byStatus[i.status] += i.stockValue;
  const inventory = items.reduce((a, i) => a + i.stockValue, 0);

  const brands = [...new Set(items.map((i) => i.brand))].map((brand) => {
    const mine = items.filter((i) => i.brand === brand);
    const inv = mine.reduce((a, i) => a + i.stockValue, 0);
    const deadInv = mine.reduce((a, i) => a + i.trapped, 0);
    const annualMargin = mine.reduce((a, i) => a + (margin28.get(i.id) ?? 0), 0) * (365 / 28);
    const gmroi = inv > 0 ? annualMargin / inv : 0;
    const verdict = gmroi >= 3 ? "Scale up" : gmroi >= 1.5 ? "Hold" : "Cut back";
    return { brand, inv, trapped: deadInv, trappedPct: inv ? deadInv / inv : 0, gmroi, verdict };
  }).sort((a, b) => b.gmroi - a.gmroi);

  const weekly = all<{ wk: string; rev: number }>(
    `SELECT strftime('%Y-%W', s.day) wk, SUM(s.qty * i.price) rev
     FROM sales s JOIN items i ON i.id = s.item_id
     WHERE s.org_id = ? AND s.day >= date('now','-84 day') GROUP BY wk ORDER BY wk`, orgId);

  return {
    items,
    brands,
    weekly,
    byStatus,
    kpi: {
      inventory,
      trapped: items.reduce((a, i) => a + i.trapped, 0),
      atRisk: items.filter((i) => i.status === "reorder").length,
      reorderCash: items.reduce((a, i) => a + i.suggestCost, 0),
      turns: inventory > 0 ? (cogs28 * (365 / 28)) / inventory : 0,
    },
  };
}
