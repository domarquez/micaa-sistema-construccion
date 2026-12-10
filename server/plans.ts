/**
 * Plan MICAA Pro (freemium). Ver shared/plan.ts.
 * - GET  /api/catalog/materials          catálogo con candado: Gratis ve los últimos actualizados.
 * - GET  /api/catalog/material-access/:id ¿este material está abierto para el usuario?
 * - GET  /api/plan/me                     plan del usuario (o gratis si es visitante)
 * - POST /api/plan/request                el usuario tocó «Suscribirme» (marca pendiente; NO envía nada)
 * - GET  /api/admin/plans                 admin: pendientes / activos / vencidos / búsqueda
 * - POST /api/admin/plans/:userId         admin: activar (+30 / +365 días) o volver a Gratis
 * Nunca escribe en materials ni borra filas; solo actualiza columnas plan_* de users.
 */
import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { and, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "./db";
import { users, materials, materialCategories, projects, budgets } from "../shared/schema";
import { getDisplayPrices } from "./material-price";
import {
  FREE_LATEST_LIMIT,
  computePlan,
  isPlanPeriod,
  nextPaidUntil,
  subscribeWaUrl,
  type PlanInfo,
} from "../shared/plan";

type Mw = (req: any, res: Response, next: NextFunction) => any;
const rowsOf = (r: any): any[] => (Array.isArray(r) ? r : r?.rows ?? []);

const NOT_DEACTIVATED = sql`(coalesce(m.price_origin, '') <> 'duplicado' AND m.name NOT LIKE '[DUPLICADO%')`;

/** Fecha real de actualización: catálogo, cotización pública (WA/mercado/persona) o precio de proveedor. */
const UPDATED_AT_SQL = sql`greatest(m.last_updated, u.t, s.t)`;
const UPDATED_JOINS = sql`
  LEFT JOIN (SELECT material_id, max(coalesce(updated_at, created_at)) t FROM user_material_prices
             WHERE is_public AND material_id IS NOT NULL GROUP BY material_id) u ON u.material_id = m.id
  LEFT JOIN (SELECT material_id, max(last_updated) t FROM material_supplier_prices
             WHERE is_active GROUP BY material_id) s ON s.material_id = m.id`;

type LatestRow = { id: number; updatedAt: string | null };
let latestCache: { at: number; rows: LatestRow[] } | null = null;
const LATEST_TTL_MS = 5 * 60_000;
const LATEST_MAX = 100;

/** Los LATEST_MAX materiales actualizados más recientemente (cache 5 min). */
export async function latestUpdated(): Promise<LatestRow[]> {
  if (latestCache && Date.now() - latestCache.at < LATEST_TTL_MS) return latestCache.rows;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT m.id, ${UPDATED_AT_SQL} AS "updatedAt"
        FROM materials m ${UPDATED_JOINS}
       WHERE ${NOT_DEACTIVATED}
       ORDER BY ${UPDATED_AT_SQL} DESC NULLS LAST, m.id DESC
       LIMIT ${LATEST_MAX}`),
  ).map((r: any) => ({ id: Number(r.id), updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null }));
  latestCache = { at: Date.now(), rows };
  return rows;
}

export async function freeMaterialIds(): Promise<Set<number>> {
  return new Set((await latestUpdated()).slice(0, FREE_LATEST_LIMIT).map((r) => r.id));
}

async function updatedAtFor(ids: number[]): Promise<Map<number, string | null>> {
  const out = new Map<number, string | null>();
  if (!ids.length) return out;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT m.id, ${UPDATED_AT_SQL} AS "updatedAt"
        FROM materials m ${UPDATED_JOINS}
       WHERE m.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`),
  );
  for (const r of rows) out.set(Number(r.id), r.updatedAt ? new Date(r.updatedAt).toISOString() : null);
  return out;
}

function jwtSecret(): string | null {
  return process.env.JWT_SECRET || null;
}

/** Usuario opcional (visitante = null). Nunca responde 401. */
export async function optionalUser(req: Request): Promise<any | null> {
  try {
    const h = req.headers.authorization;
    const secret = jwtSecret();
    if (!h || !h.startsWith("Bearer ") || !secret) return null;
    const decoded: any = jwt.verify(h.substring(7), secret);
    if (!decoded?.userId) return null;
    const [u] = await db.select().from(users).where(eq(users.id, decoded.userId)).limit(1);
    return u && u.isActive !== false ? u : null;
  } catch {
    return null;
  }
}

export function planOf(user: any): PlanInfo {
  return computePlan(user);
}

/** Después de requireAuth: corta con 402 si el usuario no es Pro (admin siempre pasa). */
export const requirePro: Mw = (req, res, next) => {
  const info = computePlan(req.user);
  if (info.isPro) return next();
  return res.status(402).json({
    code: "pro_required",
    message: "Función del plan Pro: base de datos actualizada de materiales, cómputos y presupuestos. Mirá /planes.",
    plan: info,
  });
};

/**
 * Crear presupuesto: Pro, o usuario Gratis que ya tiene un presupuesto en ese proyecto (grandfathering:
 * sigue editando lo que ya tenía). Proyectos/plantillas nuevos siguen exigiendo Pro (requirePro).
 */
export const requireProOrOwnBudget: Mw = async (req, res, next) => {
  if (computePlan(req.user).isPro) return next();
  try {
    const projectId = parseInt(String(req.body?.projectId), 10);
    if (Number.isFinite(projectId)) {
      const rows = await db
        .select({ id: budgets.id })
        .from(budgets)
        .innerJoin(projects, eq(projects.id, budgets.projectId))
        .where(and(eq(budgets.projectId, projectId), eq(projects.userId, req.user.id)))
        .limit(1);
      if (rows.length) return next();
    }
  } catch (e) {
    console.error("requireProOrOwnBudget error:", e);
  }
  return requirePro(req, res, next);
};

function publicUserRow(u: any) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    name: [u.firstName, u.lastName].filter(Boolean).join(" ") || null,
    phone: u.phone ?? null,
    role: u.role,
    createdAt: u.createdAt,
    lastLogin: u.lastLogin,
    planActivatedAt: u.planActivatedAt ?? null,
    planInfo: computePlan(u),
  };
}

export function registerPlanRoutes(app: any, requireAuth: Mw, requireAdmin: Mw) {
  app.get("/api/plan/me", async (req: Request, res: Response) => {
    const u = await optionalUser(req);
    res.json({ authenticated: !!u, email: u?.email ?? null, ...computePlan(u) });
  });

  app.post("/api/plan/request", requireAuth, async (req: any, res: Response) => {
    try {
      const period = isPlanPeriod(req.body?.period) ? req.body.period : "mensual";
      const renew = computePlan(req.user).status !== "free";
      await db
        .update(users)
        .set({ planRequestedAt: new Date(), planRequestedPeriod: period })
        .where(eq(users.id, req.user.id));
      res.json({ ok: true, period, waUrl: subscribeWaUrl(period, req.user.email, renew) });
    } catch (e) {
      console.error("plan request error:", e);
      res.status(500).json({ message: "No se pudo registrar la solicitud" });
    }
  });

  app.get("/api/catalog/materials", async (req: Request, res: Response) => {
    try {
      const user = await optionalUser(req);
      const plan = computePlan(user);
      const q = String(req.query.q || "").trim().slice(0, 120);
      const limitRaw = parseInt(String(req.query.limit || "100"), 10);
      const limit = Math.min(Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 100, 100);
      const latest = await latestUpdated();
      const freeIds = new Set(latest.slice(0, FREE_LATEST_LIMIT).map((r) => r.id));
      const rank = new Map(latest.map((r, i) => [r.id, i]));

      let rows: any[];
      if (q) {
        const tokens = q.split(/\s+/).map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 6);
        const terms = tokens.length ? tokens : [q];
        rows = await db
          .select()
          .from(materials)
          .where(
            and(
              sql`(coalesce(${materials.priceOrigin}, '') <> 'duplicado' AND ${materials.name} NOT LIKE '[DUPLICADO%')`,
              ...terms.map((t) => or(ilike(materials.name, `%${t}%`), ilike(materials.description, `%${t}%`))),
            ),
          )
          .limit(limit);
      } else {
        const ids = latest.slice(0, limit).map((r) => r.id); // Gratis: los primeros FREE_LATEST_LIMIT abiertos, el resto con candado
        rows = ids.length
          ? await db.select().from(materials).where(sql`${materials.id} IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)
          : [];
      }

      const cats = await db.select().from(materialCategories);
      const catName = new Map(cats.map((c) => [c.id, c.name]));
      const upd = await updatedAtFor(rows.map((r) => r.id));
      // Precio único (misma función que la ficha). Solo para materiales abiertos: el candado no cambia.
      const cityParam = typeof req.query.city === "string" && req.query.city.trim() ? req.query.city.trim().slice(0, 60) : null;
      const openRows = rows.filter((m) => plan.isPro || freeIds.has(m.id));
      const display = await getDisplayPrices(
        openRows.map((m) => ({ material: m, categoryName: catName.get(m.categoryId) || "Sin categoría" })),
        cityParam,
      ).catch((e) => {
        console.error("display price error:", e);
        return new Map();
      });
      const items = rows.map((m) => {
        const locked = !plan.isPro && !freeIds.has(m.id);
        const dp = locked ? null : display.get(m.id) ?? null;
        return {
          displayPrice: dp ? dp.displayPrice : null,
          priceSource: dp ? dp.priceSource : null,
          priceDate: dp ? dp.priceDate : null,
          supplierCount: dp ? dp.supplierCount : 0,
          priceFlag: dp ? dp.priceFlag : null,
          id: m.id,
          name: m.name,
          unit: m.unit,
          category: { id: m.categoryId, name: catName.get(m.categoryId) || "Sin Categoría" },
          price: locked ? null : m.price,
          rebasedPrice: locked ? null : m.rebasedPrice,
          updatedAt: upd.get(m.id) ?? (m.lastUpdated ? new Date(m.lastUpdated).toISOString() : null),
          locked,
        };
      });
      items.sort((a, b) => {
        if (a.locked !== b.locked) return a.locked ? 1 : -1;
        const ra = rank.get(a.id) ?? 1e9;
        const rb = rank.get(b.id) ?? 1e9;
        if (ra !== rb) return ra - rb;
        return String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) || a.name.localeCompare(b.name);
      });

      const [{ n }] = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM materials m WHERE ${NOT_DEACTIVATED}`));
      res.json({
        items,
        isPro: plan.isPro,
        planStatus: plan.status,
        freeLimit: FREE_LATEST_LIMIT,
        totalMaterials: Number(n) || 0,
        lockedCount: items.filter((i) => i.locked).length,
        latestUpdatedAt: latest[0]?.updatedAt ?? null,
      });
    } catch (e) {
      console.error("catalog materials error:", e);
      res.status(500).json({ message: "No se pudo cargar el catálogo" });
    }
  });

  app.get("/api/catalog/material-access/:id", async (req: Request, res: Response) => {
    try {
      const id = parseInt(String(req.params.id), 10);
      if (!Number.isFinite(id)) return res.status(400).json({ message: "ID inválido" });
      const user = await optionalUser(req);
      const plan = computePlan(user);
      const free = await freeMaterialIds();
      const upd = await updatedAtFor([id]);
      res.json({
        materialId: id,
        isPro: plan.isPro,
        planStatus: plan.status,
        locked: !plan.isPro && !free.has(id),
        inLatest: free.has(id),
        updatedAt: upd.get(id) ?? null,
        freeLimit: FREE_LATEST_LIMIT,
      });
    } catch (e) {
      console.error("material access error:", e);
      res.status(500).json({ message: "Error" });
    }
  });

  app.get("/api/admin/plans", requireAdmin, async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || "").trim().slice(0, 80);
      const tracked = await db
        .select()
        .from(users)
        .where(sql`${users.plan} = 'pro' OR ${users.planRequestedAt} IS NOT NULL OR ${users.planPaidUntil} IS NOT NULL`)
        .limit(500);
      const rows = tracked.map(publicUserRow);
      const pending = rows.filter((r) => r.planInfo.requestedAt && r.planInfo.status !== "active" && r.planInfo.status !== "admin");
      const active = rows.filter((r) => r.planInfo.status === "active" || r.planInfo.status === "expiring");
      const expired = rows.filter((r) => r.planInfo.status === "expired");
      pending.sort((a, b) => String(b.planInfo.requestedAt).localeCompare(String(a.planInfo.requestedAt)));
      active.sort((a, b) => String(a.planInfo.paidUntil).localeCompare(String(b.planInfo.paidUntil)));
      let search: any[] = [];
      if (q.length >= 2) {
        const digits = q.replace(/\D/g, "");
        const found = await db
          .select()
          .from(users)
          .where(
            or(
              ilike(users.email, `%${q}%`),
              ilike(users.username, `%${q}%`),
              ilike(users.firstName, `%${q}%`),
              ilike(users.lastName, `%${q}%`),
              ...(digits.length >= 4 ? [ilike(users.phone, `%${digits}%`)] : []),
            ),
          )
          .limit(20);
        search = found.map(publicUserRow);
      }
      res.json({ pending, active, expired, search });
    } catch (e) {
      console.error("admin plans error:", e);
      res.status(500).json({ message: "Error al listar planes" });
    }
  });

  app.post("/api/admin/plans/:userId", requireAdmin, async (req: any, res: Response) => {
    try {
      const userId = parseInt(String(req.params.userId), 10);
      if (!Number.isFinite(userId)) return res.status(400).json({ message: "ID inválido" });
      const action = String(req.body?.action || "");
      const [target] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!target) return res.status(404).json({ message: "Usuario no encontrado" });
      let patch: Record<string, any>;
      if (action === "activate") {
        const period = req.body?.period;
        if (!isPlanPeriod(period)) return res.status(400).json({ message: "period debe ser mensual o anual" });
        const current = computePlan(target);
        const until = nextPaidUntil(current.status === "active" || current.status === "expiring" ? target.planPaidUntil : null, period);
        patch = {
          plan: "pro",
          planPeriod: period,
          planPaidUntil: until,
          planActivatedAt: new Date(),
          planActivatedBy: req.user?.id ?? null,
          planRequestedAt: null,
          planRequestedPeriod: null,
        };
      } else if (action === "reset") {
        patch = { plan: "free", planPeriod: null, planPaidUntil: null, planRequestedAt: null, planRequestedPeriod: null };
      } else if (action === "dismiss-request") {
        patch = { planRequestedAt: null, planRequestedPeriod: null };
      } else {
        return res.status(400).json({ message: "action: activate | reset | dismiss-request" });
      }
      const [updated] = await db.update(users).set(patch).where(eq(users.id, userId)).returning();
      console.log(`[plans] admin ${req.user?.id} ${action} user ${userId}${patch.planPaidUntil ? " until " + patch.planPaidUntil.toISOString() : ""}`);
      res.json({ ok: true, user: publicUserRow(updated) });
    } catch (e) {
      console.error("admin plan update error:", e);
      res.status(500).json({ message: "No se pudo actualizar el plan" });
    }
  });
}
