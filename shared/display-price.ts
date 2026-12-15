/**
 * Precio único para mostrar (lista y ficha) — función pura, sin DB.
 *
 * Regla:
 *  1) Mediana de las cotizaciones recientes (≤ 90 días, misma ciudad) → "proveedores".
 *  2) Si no hay: la Base de la ficha (kg en vivo para acero, o rebased_price) → "base_kg" / "base".
 *  3) Si no hay rebased_price: ajuste de inflación al vuelo → "base_estimada".
 *  Excepción: si hay UNA sola cotización y se aleja > 40% de la Base, se usa la Base y se marca.
 *
 * NUNCA escribe materials.price ni rebased_price.
 */

export const DISPLAY_QUOTE_MAX_AGE_DAYS = 90;
export const SINGLE_QUOTE_MAX_DEVIATION = 0.4;

export type DisplayPriceSource = "proveedores" | "base_kg" | "base" | "base_estimada" | "sin_precio";
export type DisplayPriceFlag = "cotizacion_unica_lejana" | null;
export type DisplayBaseKind = "kg" | "stored" | "estimated";

export interface DisplayQuoteInput {
  price: number;
  ageDays: number;
  /** Proveedor / persona que cotizó (para no contar dos veces al mismo). */
  label: string;
  /** YYYY-MM-DD */
  date?: string | null;
}

export interface DisplayBaseInput {
  price: number;
  kind: DisplayBaseKind;
  /** Fecha de la Base guardada (rebased_at / last_updated), si aplica. */
  date?: string | null;
}

export interface DisplayPrice {
  displayPrice: number | null;
  priceSource: DisplayPriceSource;
  /** Fecha de la cotización más reciente usada (o de la Base). */
  priceDate: string | null;
  /** Cotizaciones recientes consideradas (proveedores distintos). */
  supplierCount: number;
  priceFlag: DisplayPriceFlag;
  /** Si hubo bandera: la cotización única que se descartó. */
  discardedQuotePrice?: number | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function medianOf(values: number[]): number | null {
  const a = values.filter((x) => Number.isFinite(x) && x > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return round2(a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2);
}

/** Una cotización por proveedor (la más reciente), solo ≤ maxAge días y precio > 0. */
export function recentDistinctQuotes(
  quotes: DisplayQuoteInput[],
  maxAgeDays = DISPLAY_QUOTE_MAX_AGE_DAYS,
): DisplayQuoteInput[] {
  const byLabel = new Map<string, DisplayQuoteInput>();
  for (const q of quotes) {
    if (!(q.price > 0) || !Number.isFinite(q.price)) continue;
    if (!(q.ageDays <= maxAgeDays)) continue;
    const key = (q.label || "").trim().toLowerCase() || `__anon_${byLabel.size}`;
    const prev = byLabel.get(key);
    if (!prev || q.ageDays < prev.ageDays) byLabel.set(key, q);
  }
  return Array.from(byLabel.values());
}

function baseResult(base: DisplayBaseInput, supplierCount: number, flag: DisplayPriceFlag, discarded?: number | null): DisplayPrice {
  if (!(base.price > 0) || !Number.isFinite(base.price)) {
    return { displayPrice: null, priceSource: "sin_precio", priceDate: null, supplierCount, priceFlag: flag, discardedQuotePrice: discarded ?? null };
  }
  const source: DisplayPriceSource =
    base.kind === "kg" ? "base_kg" : base.kind === "stored" ? "base" : "base_estimada";
  return {
    displayPrice: round2(base.price),
    priceSource: source,
    priceDate: base.date ?? null,
    supplierCount,
    priceFlag: flag,
    ...(flag ? { discardedQuotePrice: discarded ?? null } : {}),
  };
}

export function resolveDisplayPrice(base: DisplayBaseInput, quotes: DisplayQuoteInput[]): DisplayPrice {
  const recent = recentDistinctQuotes(quotes);
  if (recent.length === 0) return baseResult(base, 0, null);

  if (recent.length === 1 && base.price > 0) {
    const q = recent[0]!;
    if (Math.abs(q.price - base.price) / base.price > SINGLE_QUOTE_MAX_DEVIATION) {
      return baseResult(base, 1, "cotizacion_unica_lejana", q.price);
    }
  }

  const med = medianOf(recent.map((q) => q.price));
  if (med == null) return baseResult(base, 0, null);
  const dates = recent.map((q) => q.date).filter((d): d is string => !!d).sort();
  return {
    displayPrice: med,
    priceSource: "proveedores",
    priceDate: dates.length ? dates[dates.length - 1]! : null,
    supplierCount: recent.length,
    priceFlag: null,
  };
}
