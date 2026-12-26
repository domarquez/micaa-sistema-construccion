/**
 * Prueba de la carga en lote (ApuReadCache) de GET /api/integrations/prefab-models.
 * Compara, contra la base de datos, el cálculo anterior (consulta por consulta) con el cálculo precargado en lote:
 * la respuesta completa de cada presupuesto debe ser idéntica (salvo computedAt).
 *   npm run test:read-cache                 → usa todos los presupuestos de PREFAB_OWNER_USERNAME (default casasprefabricadas)
 *   npx tsx scripts/test-apu-read-cache.ts 72,73,74,94
 * Sin DATABASE_URL se omite (no falla).
 */
import assert from "node:assert/strict";

if (!process.env.DATABASE_URL) {
  console.log("Sin DATABASE_URL: se omite la prueba de carga en lote contra la base.");
  process.exit(0);
}

const { pool } = await import("../server/db");
const { computePrefabBudget } = await import("../server/prefab-integration");
const { preloadPrefabBudgets } = await import("../server/prefab-preload");
const { DEFAULT_SPEC_MAP } = await import("../server/prefab-integration-core");

const owner = process.env.PREFAB_OWNER_USERNAME || "casasprefabricadas";

let queries = 0;
const origQuery = pool.query.bind(pool);
(pool as any).query = (...args: any[]) => {
  queries++;
  return (origQuery as any)(...args);
};

const strip = (m: any) => {
  if (!m) return m;
  const { computedAt, ...rest } = m;
  return rest;
};

(async () => {
  let ids = String(process.argv[2] ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) {
    const r: any = await pool.query(
      `SELECT b.id FROM budgets b JOIN projects p ON p.id = b.project_id JOIN users u ON u.id = p.user_id
        WHERE u.username = $1 ORDER BY b.id LIMIT 40`,
      [owner],
    );
    ids = (Array.isArray(r) ? r : r.rows).map((x: any) => Number(x.id));
  }
  if (!ids.length) {
    console.log(`El usuario "${owner}" no tiene presupuestos: nada que comparar.`);
    await pool.end();
    return;
  }

  queries = 0;
  const oldRes: any[] = [];
  for (const id of ids) oldRes.push(await computePrefabBudget(id, owner, null, 9, DEFAULT_SPEC_MAP, new Map() as any));
  const oldQ = queries;

  queries = 0;
  const pre = await preloadPrefabBudgets(ids, owner);
  const newRes: any[] = [];
  for (const id of ids) newRes.push(await computePrefabBudget(id, owner, null, 9, DEFAULT_SPEC_MAP, new Map() as any, pre));
  const newQ = queries;

  let compared = 0;
  for (let i = 0; i < ids.length; i++) {
    assert.deepEqual(strip(newRes[i]), strip(oldRes[i]), `Presupuesto ${ids[i]}: la carga en lote cambió el resultado`);
    if (newRes[i]) compared++;
    console.log(`✓ presupuesto ${ids[i]}: ${newRes[i] ? `total ${newRes[i].total}` : "no es del dueño (null)"} idéntico`);
  }
  assert.ok(compared > 0, "Ningún presupuesto comparado");
  if (ids.length >= 2) assert.ok(newQ < oldQ, `La carga en lote no redujo consultas (${newQ} vs ${oldQ})`);
  console.log(`Consultas SQL: antes ${oldQ}, con carga en lote ${newQ}`);
  console.log(`\n${compared} presupuestos idénticos`);
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try { await pool.end(); } catch { /* ignorar */ }
  process.exit(1);
});
