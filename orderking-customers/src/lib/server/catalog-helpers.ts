import { getSql } from "@/lib/db";
import type { HourWindow } from "@/lib/hours";

export function num(v: string | number | null | undefined): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function deliveryFee(distance: number, base: number, perKm: number, freeOver: number | null): number {
  if (freeOver != null && freeOver <= 0) return 0;
  const raw = Math.max(0, base + Math.round(distance * perKm));
  return Math.round(raw / 100) * 100;
}

export async function loadHours(outletIds?: string[]): Promise<Map<string, HourWindow[]>> {
  const map = new Map<string, HourWindow[]>();
  try {
    const sql = await getSql();
    const rows = outletIds && outletIds.length > 0
      ? await sql.query<{
          outlet_id: string;
          weekday: number;
          open_minute: number;
          close_minute: number;
        }>(
          `select outlet_id, weekday, open_minute, close_minute from restaurant_hours where outlet_id = any($1)`,
          [outletIds],
        )
      : await sql<{
          outlet_id: string;
          weekday: number;
          open_minute: number;
          close_minute: number;
        }>`select outlet_id, weekday, open_minute, close_minute from restaurant_hours`;
    for (const row of rows) {
      const list = map.get(row.outlet_id) ?? [];
      list.push({ weekday: row.weekday, openMinute: row.open_minute, closeMinute: row.close_minute });
      map.set(row.outlet_id, list);
    }
  } catch (err) {
    console.warn("[catalog-helpers] restaurant_hours lookup failed:", err);
  }
  return map;
}
