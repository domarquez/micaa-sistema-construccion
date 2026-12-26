/**
 * GET /api/integrations/prefab-models
 * Solo lectura, protegido por token (PREFAB_INTEGRATION_TOKEN). Lo consume el sincronizador de la página de casas
 * (BuildYourCube5). Calcula en VIVO con el APU (computeActivityApu): refleja precios de insumos y overrides actuales,
 * no el subtotal guardado. No escribe nada en la base de datos.
 * Ver docs/INTEGRACION-PREFAB.md.
 */
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { computeActivityApu, type ComputeApuOptions } from "./apu-live";
import { preloadPrefabBudgets, type PrefabPreload } from "./prefab-preload";
import {
  buildSpecifications, extractToken, parseLevelBudgets, parseSpecMap, round2, summarizeByPhase, tokenMatches,
  DEFAULT_SPEC_MAP, type PrefabLevel, type PrefabLine,
} from "./prefab-integration-core";

const DEFAULT_LEVEL_BUDGETS = "basico:72,confort:73,premium:74";

const rowsOf = (r: any): any[] => (Array.isArray(r) ? r : (r?.rows ?? []));
const num = (v: unknown, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// Límite simple por IP (el token ya protege; esto frena abuso si se filtra)
const hits = new Map<string, number[]>();
function rateLimited(ip: string, max = 30, windowMs = 60_000): boolean {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > max;
}

async function loadSpecMap() {
  try {
    const r = rowsOf(await db.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = 'prefab_spec_map' LIMIT 1`));
    return parseSpecMap(r[0]?.setting_value) ?? DEFAULT_SPEC_MAP;
  } catch {
    return DEFAULT_SPEC_MAP;
  }
}

export async function computePrefabBudget(
  budgetId: number,
  ownerUsername: string,
  level: PrefabLevel | null,
  moduleAreaM2: number,
  specMap = DEFAULT_SPEC_MAP,
  materialCache?: ComputeApuOptions["materialCache"],
  /** Datos precargados en lote (preloadPrefabBudgets). Sin esto se consulta la base como antes. */
  preload?: PrefabPreload,
) {
  const head = preload ? preload.heads.get(budgetId) : rowsOf(await db.execute(sql`
    SELECT b.id, b.project_id, b.total, b.transport_cost, b.status, b.updated_at, p.name AS project_name, p.city
      FROM budgets b
      JOIN projects p ON p.id = b.project_id
      JOIN users u ON u.id = p.user_id
     WHERE b.id = ${budgetId} AND u.username = ${ownerUsername}
     LIMIT 1`))[0];
  if (!head) return null;
  const items = preload ? (preload.itemsByBudget.get(budgetId) ?? []) : rowsOf(await db.execute(sql`
    SELECT bi.id, bi.activity_id, bi.quantity, bi.unit_price, a.name, a.unit, cp.name AS phase_name
      FROM budget_items bi
      JOIN activities a ON a.id = bi.activity_id
      LEFT JOIN construction_phases cp ON cp.id = bi.phase_id
     WHERE bi.budget_id = ${budgetId}
     ORDER BY bi.id`));
  const projectId = Number(head.project_id);
  const lines: PrefabLine[] = [];
  const warnings: string[] = [];
  for (const it of items) {
    const quantity = num(it.quantity);
    let unitPrice = num(it.unit_price);
    try {
      const apu = await computeActivityApu(Number(it.activity_id), projectId, Number(it.id), { includeOptions: false, materialCache, readCache: preload?.cache });
      if (apu.rows.length > 0 && apu.totalUnitPrice > 0) unitPrice = round2(apu.totalUnitPrice);
      else warnings.push(`Ítem ${it.id} (${it.name}): sin insumos, se usó el precio guardado`);
    } catch (e: any) {
      warnings.push(`Ítem ${it.id} (${it.name}): APU en vivo falló (${e?.message ?? e}), se usó el precio guardado`);
    }
    lines.push({
      itemId: Number(it.id), activityId: Number(it.activity_id), name: String(it.name), unit: String(it.unit),
      quantity, unitPrice, subtotal: round2(unitPrice * quantity), phase: it.phase_name ?? null,
    });
  }
  const total = round2(lines.reduce((s, l) => s + l.subtotal, 0));
  return {
    level,
    budgetId,
    projectId,
    projectName: String(head.project_name),
    city: head.city ?? null,
    // total de la casa-módulo: suma de partidas con APU en vivo (ya incluye recargo/gastos/utilidad/IT del APU).
    // Excluye la línea de transporte del presupuesto: la página calcula su propio transporte.
    total,
    moduleAreaM2,
    pricePerM2: round2(total / moduleAreaM2),
    includesMarkup: true,
    transportExcluded: true,
    storedBudgetTotal: num(head.total),
    storedTransportCost: num(head.transport_cost),
    computedAt: new Date().toISOString(),
    itemCount: lines.length,
    partidas: summarizeByPhase(lines),
    specifications: buildSpecifications(lines, specMap),
    lines,
    warnings,
  };
}

export function registerPrefabIntegrationRoutes(app: Express) {
  app.get("/api/integrations/prefab-models", async (req: Request, res: Response) => {
    const expected = process.env.PREFAB_INTEGRATION_TOKEN;
    if (!expected || expected.length < 24) {
      return res.status(503).json({ error: "Integración no configurada (PREFAB_INTEGRATION_TOKEN)" });
    }
    if (rateLimited(String(req.ip))) return res.status(429).json({ error: "Demasiadas solicitudes" });
    if (!tokenMatches(extractToken(req.headers as any), expected)) {
      return res.status(401).json({ error: "Token inválido" });
    }
    try {
      const owner = process.env.PREFAB_OWNER_USERNAME || "casasprefabricadas";
      const area = num(process.env.PREFAB_MODULE_AREA_M2, 9) || 9;
      const levelBudgets = parseLevelBudgets(process.env.PREFAB_LEVEL_BUDGETS || DEFAULT_LEVEL_BUDGETS);
      const byBudget = new Map<number, PrefabLevel | null>();
      for (const [lvl, id] of Object.entries(levelBudgets)) byBudget.set(id as number, lvl as PrefabLevel);
      // ?budgetIds=72,73,80 permite pedir presupuestos extra (p. ej. un modelo con precio propio); solo los del dueño configurado.
      const extra = String(req.query.budgetIds ?? "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
      for (const id of extra.slice(0, 40)) if (!byBudget.has(id)) byBudget.set(id, null);
      const specMap = await loadSpecMap();
      const materialCache: NonNullable<ComputeApuOptions["materialCache"]> = new Map();
      // Carga en lote: pocas consultas para todos los presupuestos en vez de ~10 por ítem.
      // ?budgetIds=... solo AGREGA presupuestos; 72/73/74 (o PREFAB_LEVEL_BUDGETS) siguen incluidos, como espera
      // BuildYourCube5 (micaa-sync pide solo los extras y catalog-lines busca sus ids en `models`).
      const preload = await preloadPrefabBudgets(Array.from(byBudget.keys()), owner);
      const models: any[] = [];
      const missing: number[] = [];
      for (const [budgetId, level] of Array.from(byBudget.entries())) {
        const m = await computePrefabBudget(budgetId, owner, level, area, specMap, materialCache, preload);
        if (m) models.push(m); else missing.push(budgetId);
      }
      res.set("Cache-Control", "no-store");
      res.json({ generatedAt: new Date().toISOString(), source: "micaa", currency: "BOB", owner, models, missingBudgetIds: missing });
    } catch (e: any) {
      console.error("prefab-models:", e?.message ?? e);
      res.status(500).json({ error: "No se pudo calcular" });
    }
  });
}
