/**
 * Caché de lectura por solicitud para el APU en vivo (opcional).
 *
 * computeActivityApu / getPublicMaterialPrice hacen ~10 consultas secuenciales por ítem. Contra una base remota
 * (pooler de Supabase, ~100 ms por consulta) un presupuesto de 30 ítems tarda ~30 s y la integración
 * /api/integrations/prefab-models superaba el tiempo de espera de la página de casas.
 *
 * La integración precarga en pocas consultas por lote todo lo que esos ítems van a leer y lo pasa en esta caché.
 * Con la caché, el cálculo es exactamente el mismo (mismas filas, mismo orden); solo cambian de dónde salen los datos.
 * Sin caché (todos los demás usos) el comportamiento no cambia.
 */
import type { ProjectPriceOverride } from "../shared/schema";

export interface MaterialPriceSnapshot {
  /** Fila de materials + categoría, igual que el join de getPublicMaterialPrice. null = el material no existe. */
  row: { material: any; category: any } | null;
  /** user_material_prices públicos (+ usuario), orden updated_at desc, igual que la consulta original. */
  personRows: Array<{ ump: any; user: any }>;
  /** material_supplier_prices activos con proveedor activo, orden last_updated desc. */
  supplierRows: Array<{ msp: any; supplier: any }>;
}

export interface ApuReadCache {
  projects?: Map<number, any>;
  activities?: Map<number, any>;
  userActivities?: Map<number, any>;
  /** activity_compositions (SELECT *, orden id) por activity_id. */
  compositions?: Map<number, any[]>;
  /** user_activity_compositions (SELECT *, orden id) por user_activity_id. */
  userCompositions?: Map<number, any[]>;
  labor?: Map<number, any>;
  tools?: Map<number, any>;
  /** Filas de project_price_overrides por project_id (todas; se filtran igual que la consulta original). */
  overridesByProject?: Map<number, ProjectPriceOverride[]>;
  /** Filas activas de city_price_factors (tabla completa, como la consulta original). */
  cityFactors?: any[];
  materials?: Map<number, MaterialPriceSnapshot>;
  /** Anuncios activos y vigentes de company_advertisements (para linkUnlocked de proveedores). */
  activeAds?: Array<{ supplierId: number | null; linkUrl: string | null }>;
}
