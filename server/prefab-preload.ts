/**
 * Precarga en lote para GET /api/integrations/prefab-models.
 *
 * Antes, cada ítem de cada presupuesto disparaba ~10 consultas secuenciales (proyecto, actividad, composiciones,
 * overrides, mano de obra, equipo, factores de ciudad, material, cotizaciones de personas y de proveedores):
 * ~1.114 consultas de ~107 ms contra el pooler de Supabase ≈ 117 s para 4 presupuestos.
 *
 * Aquí se leen los mismos datos en pocas consultas por lote y se guardan en un ApuReadCache que computeActivityApu
 * usa en lugar de consultar. Cada consulta en lote replica filtros y orden de la consulta original, así que el
 * cálculo (y los totales) no cambian. Solo lectura.
 */
import { sql, and, eq, desc, inArray, or, isNull, gte, lte } from "drizzle-orm";
import { db } from "./db";
import {
  projects,
  activities,
  userActivities,
  laborCategories,
  tools,
  materials,
  materialCategories,
  userMaterialPrices,
  materialSupplierPrices,
  supplierCompanies,
  companyAdvertisements,
  users,
  cityPriceFactors,
  projectPriceOverrides,
} from "../shared/schema";
import { overridesTableExists } from "./apu-live";
import type { ApuReadCache } from "./apu-read-cache";

const rowsOf = (r: any): any[] => (Array.isArray(r) ? r : (r?.rows ?? []));

const idList = (ids: number[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);

export interface PrefabPreload {
  cache: ApuReadCache;
  /** Cabecera del presupuesto (misma consulta que computePrefabBudget), solo presupuestos del dueño. */
  heads: Map<number, any>;
  /** Ítems por presupuesto (misma consulta y orden que computePrefabBudget). */
  itemsByBudget: Map<number, any[]>;
  /** Cantidad de consultas SQL ejecutadas por la precarga (diagnóstico). */
  queries: number;
}

export async function preloadPrefabBudgets(budgetIds: number[], ownerUsername: string): Promise<PrefabPreload> {
  let queries = 0;
  const q = async <T>(p: Promise<T>): Promise<T> => {
    queries++;
    return p;
  };

  const ids = Array.from(new Set(budgetIds.filter((n) => Number.isInteger(n) && n > 0)));
  const heads = new Map<number, any>();
  const itemsByBudget = new Map<number, any[]>();
  const cache: ApuReadCache = {};
  if (!ids.length) return { cache, heads, itemsByBudget, queries };

  const headRows = rowsOf(await q(db.execute(sql`
    SELECT b.id, b.project_id, b.total, b.transport_cost, b.status, b.updated_at, p.name AS project_name, p.city
      FROM budgets b
      JOIN projects p ON p.id = b.project_id
      JOIN users u ON u.id = p.user_id
     WHERE b.id IN (${idList(ids)}) AND u.username = ${ownerUsername}
     ORDER BY b.id`)));
  for (const h of headRows) if (!heads.has(Number(h.id))) heads.set(Number(h.id), h);

  const foundIds = Array.from(heads.keys());
  if (foundIds.length) {
    const itemRows = rowsOf(await q(db.execute(sql`
      SELECT bi.budget_id, bi.id, bi.activity_id, bi.quantity, bi.unit_price, a.name, a.unit, cp.name AS phase_name
        FROM budget_items bi
        JOIN activities a ON a.id = bi.activity_id
        LEFT JOIN construction_phases cp ON cp.id = bi.phase_id
       WHERE bi.budget_id IN (${idList(foundIds)})
       ORDER BY bi.budget_id, bi.id`)));
    for (const id of foundIds) itemsByBudget.set(id, []);
    for (const it of itemRows) itemsByBudget.get(Number(it.budget_id))!.push(it);
  }

  const projectIds = Array.from(new Set(Array.from(heads.values()).map((h) => Number(h.project_id))));
  const activityIds = new Set<number>();
  for (const arr of Array.from(itemsByBudget.values())) for (const it of arr) activityIds.add(Number(it.activity_id));
  const stdActivityIds = Array.from(activityIds).filter((id) => !(id > 10000));
  const customActivityIds = Array.from(activityIds).filter((id) => id > 10000).map((id) => id - 10000);

  // Proyectos (drizzle: mismos tipos que db.select().from(projects))
  cache.projects = new Map();
  if (projectIds.length) {
    for (const p of await q(db.select().from(projects).where(inArray(projects.id, projectIds)))) cache.projects.set(p.id, p);
  }

  // Actividades + composiciones (SELECT * igual que el original, orden id)
  cache.activities = new Map();
  cache.compositions = new Map();
  if (stdActivityIds.length) {
    for (const a of await q(db.select().from(activities).where(inArray(activities.id, stdActivityIds)))) {
      cache.activities.set(a.id, a);
    }
    for (const id of stdActivityIds) cache.compositions.set(id, []);
    const comps = rowsOf(await q(db.execute(sql`
      SELECT * FROM activity_compositions WHERE activity_id IN (${idList(stdActivityIds)}) ORDER BY activity_id, id`)));
    for (const c of comps) cache.compositions.get(Number(c.activity_id))?.push(c);
  }
  cache.userActivities = new Map();
  cache.userCompositions = new Map();
  if (customActivityIds.length) {
    for (const a of await q(db.select().from(userActivities).where(inArray(userActivities.id, customActivityIds)))) {
      cache.userActivities.set(a.id, a);
    }
    for (const id of customActivityIds) cache.userCompositions.set(id, []);
    const comps = rowsOf(await q(db.execute(sql`
      SELECT * FROM user_activity_compositions WHERE user_activity_id IN (${idList(customActivityIds)}) ORDER BY user_activity_id, id`)));
    for (const c of comps) cache.userCompositions.get(Number(c.user_activity_id))?.push(c);
  }

  const allComps: any[] = [];
  for (const arr of Array.from(cache.compositions.values())) allComps.push(...arr);
  for (const arr of Array.from(cache.userCompositions.values())) allComps.push(...arr);
  const materialIds = Array.from(new Set(allComps.map((c) => c.material_id).filter((x) => x != null).map(Number)));
  const laborIds = Array.from(new Set(allComps.map((c) => c.labor_id).filter((x) => x != null).map(Number)));
  const toolIds = Array.from(new Set(allComps.map((c) => c.tool_id).filter((x) => x != null).map(Number)));

  cache.labor = new Map();
  if (laborIds.length) {
    for (const l of await q(db.select().from(laborCategories).where(inArray(laborCategories.id, laborIds)))) cache.labor.set(l.id, l);
  }
  cache.tools = new Map();
  if (toolIds.length) {
    for (const t of await q(db.select().from(tools).where(inArray(tools.id, toolIds)))) cache.tools.set(t.id, t);
  }

  // Materiales: mismas consultas que getPublicMaterialPrice, en lote.
  cache.materials = new Map();
  if (materialIds.length) {
    const matRows = await q(db
      .select({ material: materials, category: materialCategories })
      .from(materials)
      .leftJoin(materialCategories, eq(materials.categoryId, materialCategories.id))
      .where(inArray(materials.id, materialIds)));
    const personRows = await q(db
      .select({ ump: userMaterialPrices, user: users })
      .from(userMaterialPrices)
      .leftJoin(users, eq(userMaterialPrices.userId, users.id))
      .where(and(inArray(userMaterialPrices.materialId, materialIds), eq(userMaterialPrices.isPublic, true)))
      .orderBy(desc(userMaterialPrices.updatedAt)));
    const supplierRows = await q(db
      .select({ msp: materialSupplierPrices, supplier: supplierCompanies })
      .from(materialSupplierPrices)
      .innerJoin(supplierCompanies, eq(materialSupplierPrices.supplierId, supplierCompanies.id))
      .where(
        and(
          inArray(materialSupplierPrices.materialId, materialIds),
          eq(materialSupplierPrices.isActive, true),
          eq(supplierCompanies.isActive, true),
        ),
      )
      .orderBy(desc(materialSupplierPrices.lastUpdated)));

    for (const id of materialIds) cache.materials.set(id, { row: null, personRows: [], supplierRows: [] });
    // Si un material diera varias filas, la consulta original usa LIMIT 1 → primera fila.
    for (const r of matRows) {
      const snap = cache.materials.get(r.material.id);
      if (snap && !snap.row) snap.row = r;
    }
    for (const r of personRows) {
      const snap = r.ump.materialId != null ? cache.materials.get(r.ump.materialId) : undefined;
      snap?.personRows.push(r);
    }
    for (const r of supplierRows) cache.materials.get(r.msp.materialId)?.supplierRows.push(r);
  }

  // Factores de ciudad (tabla completa de activos, como la consulta original)
  cache.cityFactors = await q(db.select().from(cityPriceFactors).where(eq(cityPriceFactors.isActive, true)));

  // Overrides por proyecto (todas las filas; computeActivityApu filtra igual que el WHERE original)
  if (projectIds.length && (await q(overridesTableExists()))) {
    try {
      const rows = await q(db.select().from(projectPriceOverrides).where(inArray(projectPriceOverrides.projectId, projectIds)));
      cache.overridesByProject = new Map();
      for (const pid of projectIds) cache.overridesByProject.set(pid, []);
      for (const o of rows) cache.overridesByProject.get(o.projectId)?.push(o);
    } catch (err: any) {
      const code = err?.code || err?.cause?.code;
      if (code !== "42P01" && code !== "42703") throw err;
      // Sin tabla: se deja sin precargar y loadOverrides resuelve como siempre.
    }
  }

  // Anuncios activos y vigentes (mismo criterio que activeAdSupplierIds)
  const now = new Date();
  cache.activeAds = await q(db
    .select({ supplierId: companyAdvertisements.supplierId, linkUrl: companyAdvertisements.linkUrl })
    .from(companyAdvertisements)
    .where(
      and(
        eq(companyAdvertisements.isActive, true),
        or(isNull(companyAdvertisements.startDate), lte(companyAdvertisements.startDate, now)),
        or(isNull(companyAdvertisements.endDate), gte(companyAdvertisements.endDate, now)),
      ),
    ));

  return { cache, heads, itemsByBudget, queries };
}
