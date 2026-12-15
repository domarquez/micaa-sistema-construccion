/**
 * Lista "por investigar": materiales cuyo precio mostrado NO es un precio actualizado y verificado
 * (se está usando el precio rebasado por inflación/TC) y que no tienen cotizaciones recientes.
 * Solo lectura. Regla de verificado: shared/pricing.ts → isVerifiedCurrentPrice.
 */
import { db } from "./db";
import { sql } from "drizzle-orm";
import { isVerifiedCurrentPrice } from "../shared/pricing";

export type ResearchStatus =
  | "cotizacion_reciente" // ≥1 cotización pública/proveedor ≤ 90 días → el precio vivo viene del mercado
  | "verificado" // price_origin='mercado' o cargado después del rebase global → se usa tal cual
  | "anclado_red" // base derivada de anclas de mercado (red_acero / red_cemento / kg en vivo)
  | "sin_precio" // precio 0 y sin base: falta investigar todo
  | "por_investigar"; // se usa el precio rebasado (inflación/TC) mientras llega el precio de mercado

export interface ResearchRow {
  id: number;
  name: string;
  unit: string;
  category: string | null;
  price: number;
  rebasedPrice: number | null;
  priceOrigin: string | null;
  lastUpdated: string | null;
  recentQuotes: number;
  status: ResearchStatus;
}

const rowsOf = (r: any): any[] => (Array.isArray(r) ? r : r?.rows ?? []);

export async function listMaterialResearchStatus(): Promise<ResearchRow[]> {
  const r: any = await db.execute(sql`
    SELECT m.id, m.name, m.unit, c.name AS category, m.price, m.rebased_price, m.price_origin, m.last_updated,
      ( (SELECT count(*) FROM user_material_prices u
          WHERE u.material_id = m.id AND u.is_public = true AND u.price > 0
            AND coalesce(u.updated_at, u.created_at) > now() - interval '90 days')
      + (SELECT count(*) FROM material_supplier_prices s
          WHERE s.material_id = m.id AND s.is_active = true AND s.price > 0
            AND s.last_updated > now() - interval '90 days') )::int AS recent_quotes
    FROM materials m
    LEFT JOIN material_categories c ON c.id = m.category_id
    WHERE coalesce(m.price_origin, '') <> 'duplicado' AND m.name NOT LIKE '[DUPLICADO%'
    ORDER BY m.id`);
  return rowsOf(r).map((x) => {
    const price = Number(x.price) || 0;
    const rebased = x.rebased_price != null ? Number(x.rebased_price) : null;
    const origin: string | null = x.price_origin ?? null;
    const recentQuotes = Number(x.recent_quotes) || 0;
    let status: ResearchStatus;
    if (recentQuotes > 0) status = "cotizacion_reciente";
    else if (isVerifiedCurrentPrice({ price, priceOrigin: origin, rebasedPrice: rebased, lastUpdated: x.last_updated }))
      status = "verificado";
    else if (origin && origin.startsWith("red_")) status = "anclado_red";
    else if (!(price > 0) && !(rebased != null && rebased > 0)) status = "sin_precio";
    else status = "por_investigar";
    return {
      id: Number(x.id),
      name: String(x.name),
      unit: String(x.unit),
      category: x.category ?? null,
      price,
      rebasedPrice: rebased,
      priceOrigin: origin,
      lastUpdated: x.last_updated ? new Date(x.last_updated).toISOString().slice(0, 10) : null,
      recentQuotes,
      status,
    };
  });
}

export function summarizeResearch(rows: ResearchRow[]) {
  const counts: Record<ResearchStatus, number> = {
    cotizacion_reciente: 0, verificado: 0, anclado_red: 0, sin_precio: 0, por_investigar: 0,
  };
  for (const r of rows) counts[r.status]++;
  return { total: rows.length, counts, toResearch: counts.por_investigar + counts.sin_precio };
}

export function researchToCsv(rows: ResearchRow[]): string {
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = ["id", "nombre", "unidad", "categoria", "precio_catalogo", "precio_rebasado", "origen", "ultima_actualizacion", "estado"];
  return [head.join(","), ...rows.map((r) => [r.id, r.name, r.unit, r.category, r.price, r.rebasedPrice, r.priceOrigin, r.lastUpdated, r.status].map(esc).join(","))].join("\n") + "\n";
}
