/** Texto del precio único (lista y ficha). Lo calcula el servidor (shared/display-price.ts). */
export type DisplayPriceFields = {
  displayPrice?: number | null;
  priceSource?: "proveedores" | "base_kg" | "base" | "base_estimada" | "sin_precio" | null;
  priceDate?: string | null;
  supplierCount?: number;
  priceFlag?: "cotizacion_unica_lejana" | null;
};

function shortDate(iso?: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}` : "";
}

/** Línea corta debajo del precio: de dónde sale y de cuándo es. */
export function priceCaption(p: DisplayPriceFields): string {
  const d = shortDate(p.priceDate);
  switch (p.priceSource) {
    case "proveedores": {
      const n = p.supplierCount ?? 0;
      const who = n <= 1 ? "1 proveedor" : `mediana de ${n} proveedores`;
      return d ? `${who} · ${d}` : who;
    }
    case "base_kg":
      return p.priceFlag ? "base por kg · cotización dudosa" : "base por kg (red de acero)";
    case "base":
      return p.priceFlag ? "base estimada · cotización dudosa" : d ? `base estimada · ${d}` : "base estimada";
    case "base_estimada":
      return p.priceFlag ? "estimada · cotización dudosa" : "estimada";
    default:
      return "";
  }
}
