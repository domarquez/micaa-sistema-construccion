/**
 * Núcleo PURO (sin DB) de la integración MICAA → página de casas prefabricadas (BuildYourCube5).
 * Se prueba con `npm run test:prefab`.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export type PrefabLevel = "basico" | "confort" | "premium";
export type SpecSlot = "walls" | "roof" | "floor" | "door" | "window";
export const SPEC_SLOTS: SpecSlot[] = ["walls", "roof", "floor", "door", "window"];

export interface PrefabLine {
  itemId: number;
  activityId: number;
  name: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  phase: string | null;
}

export interface SpecMapEntry {
  activityId: number;
  slots: SpecSlot[];
  /** Texto corto que aparece en la ficha de la página. */
  label: string;
  /** Añade la cantidad, p. ej. "(2 m²)" — útil para ventanas. */
  withQty?: boolean;
}

/**
 * Mapa actividad → característica de la ficha. El ORDEN del arreglo es el orden en que aparecen en el texto.
 * Se puede sobreescribir sin tocar código con system_settings.prefab_spec_map (JSON con el mismo formato).
 * Las actividades que no estén en el mapa no aparecen en las características (sí en `lines`).
 */
export const DEFAULT_SPEC_MAP: SpecMapEntry[] = [
  // Muros
  { activityId: 673, slots: ["walls"], label: "estructura steel frame PGC/PGU 100 mm con OSB 11 mm y barrera hidrófuga" },
  { activityId: 686, slots: ["walls", "roof"], label: "membrana térmica reflectiva" },
  { activityId: 687, slots: ["walls", "roof"], label: "doble membrana térmica reflectiva" },
  { activityId: 537, slots: ["walls"], label: "pintura látex exterior" },
  { activityId: 612, slots: ["walls"], label: "pintura látex interior" },
  { activityId: 679, slots: ["walls"], label: "placa de yeso 12,5 mm (interior)" },
  { activityId: 680, slots: ["walls"], label: "placa de fibrocemento 8 mm (interior)" },
  { activityId: 681, slots: ["walls"], label: "placa de fibrocemento 10 mm (interior)" },
  { activityId: 682, slots: ["walls"], label: "plancha trapezoidal (exterior)" },
  { activityId: 683, slots: ["walls"], label: "tablero fenólico pintado (exterior)" },
  { activityId: 684, slots: ["walls"], label: "tabloncitos de tajibo barnizados (exterior)" },
  // Techo
  { activityId: 678, slots: ["roof"], label: "estructura de techo en steel frame" },
  { activityId: 688, slots: ["roof"], label: "membrana hidrófuga bajo cubierta" },
  { activityId: 542, slots: ["roof"], label: "calamina trapezoidal" },
  { activityId: 689, slots: ["roof"], label: "tablero fenólico con shingle asfáltico" },
  { activityId: 669, slots: ["roof"], label: "cielo falso de drywall con junta invisible" },
  { activityId: 670, slots: ["roof"], label: "cielo de PVC imitación madera" },
  // Piso
  { activityId: 677, slots: ["floor"], label: "entrepiso steel frame con tablero fenólico 18 mm" },
  { activityId: 685, slots: ["floor"], label: "vinílico" },
  { activityId: 540, slots: ["floor"], label: "laminado flotante AC4" },
  { activityId: 91, slots: ["floor"], label: "machimbre de tajibo" },
  { activityId: 693, slots: ["floor"], label: "zócalo de tajibo" },
  // Puerta y ventana
  { activityId: 95, slots: ["door", "window"], label: "marcos de tajibo" },
  { activityId: 110, slots: ["door"], label: "puerta de placa de madera" },
  { activityId: 450, slots: ["door"], label: "chapa exterior" },
  { activityId: 133, slots: ["door"], label: "protección metálica" },
  { activityId: 631, slots: ["door"], label: "puerta de vidrio templado con herrajes" },
  { activityId: 78, slots: ["window"], label: "ventana de aluminio con vidrio de 4 mm (1 m²)" },
  { activityId: 690, slots: ["window"], label: "ventana de aluminio con vidrio templado", withQty: true },
  { activityId: 691, slots: ["window"], label: "ventana de aluminio con vidrio laminado", withQty: true },
];

export function parseSpecMap(raw: string | null | undefined): SpecMapEntry[] | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (!Array.isArray(j)) return null;
    const out: SpecMapEntry[] = [];
    for (const e of j) {
      if (
        e && Number.isInteger(e.activityId) && typeof e.label === "string" &&
        Array.isArray(e.slots) && e.slots.every((s: string) => (SPEC_SLOTS as string[]).includes(s))
      ) out.push({ activityId: e.activityId, slots: e.slots, label: e.label, withQty: !!e.withQty });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

function fmtQty(q: number, unit: string): string {
  const n = Math.round(q * 100) / 100;
  return String(n).replace(".", ",") + " " + (/^m2$/i.test(unit) ? "m²" : unit);
}

/** Textos de características por slot a partir de las partidas del presupuesto. Slots sin partidas → no se incluyen. */
export function buildSpecifications(lines: PrefabLine[], map: SpecMapEntry[] = DEFAULT_SPEC_MAP): Partial<Record<SpecSlot, string>> {
  const parts: Record<SpecSlot, string[]> = { walls: [], roof: [], floor: [], door: [], window: [] };
  const present = new Map<number, PrefabLine[]>();
  for (const l of lines) {
    const a = present.get(l.activityId) ?? [];
    a.push(l);
    present.set(l.activityId, a);
  }
  for (const e of map) {
    const ls = present.get(e.activityId);
    if (!ls) continue;
    const qty = ls.reduce((s, l) => s + l.quantity, 0);
    const text = e.withQty && /^m2$|^m²$/i.test(ls[0].unit) ? `${e.label} (${fmtQty(qty, ls[0].unit)})` : e.label;
    for (const s of e.slots) if (!parts[s].includes(text)) parts[s].push(text);
  }
  const out: Partial<Record<SpecSlot, string>> = {};
  for (const s of SPEC_SLOTS) {
    if (!parts[s].length) continue;
    const t = parts[s].join(", ");
    out[s] = t.charAt(0).toUpperCase() + t.slice(1);
  }
  return out;
}

/** "basico:72,confort:73,premium:74" → { basico: 72, ... }. Ignora lo que no sea válido. */
export function parseLevelBudgets(raw: string | undefined | null): Partial<Record<PrefabLevel, number>> {
  const out: Partial<Record<PrefabLevel, number>> = {};
  for (const part of String(raw ?? "").split(",")) {
    const [k, v] = part.split(":").map((s) => s.trim());
    const id = Number(v);
    if ((k === "basico" || k === "confort" || k === "premium") && Number.isInteger(id) && id > 0) out[k] = id;
  }
  return out;
}

/** Comparación en tiempo constante (hash previo para igualar longitudes). */
export function tokenMatches(provided: string | undefined | null, expected: string | undefined | null): boolean {
  if (!provided || !expected) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function extractToken(headers: Record<string, any>): string | null {
  const auth = headers["authorization"];
  if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const x = headers["x-integration-token"];
  return typeof x === "string" && x ? x.trim() : null;
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function summarizeByPhase(lines: PrefabLine[]): Array<{ phase: string; items: number; subtotal: number }> {
  const m = new Map<string, { phase: string; items: number; subtotal: number }>();
  for (const l of lines) {
    const k = l.phase || "Sin partida";
    const g = m.get(k) ?? { phase: k, items: 0, subtotal: 0 };
    g.items += 1;
    g.subtotal = round2(g.subtotal + l.subtotal);
    m.set(k, g);
  }
  return Array.from(m.values());
}
