/**
 * Tests del núcleo puro de la integración con la página de casas prefabricadas (sin DB ni red).
 *   npx tsx scripts/test-prefab-integration.ts
 */
import assert from "node:assert/strict";
import {
  buildSpecifications, extractToken, parseLevelBudgets, parseSpecMap, summarizeByPhase, tokenMatches, round2,
  type PrefabLine,
} from "../server/prefab-integration-core";

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed++; console.log(`✓ ${name}`); }

const L = (activityId: number, quantity: number, unit = "m2", subtotal = 100, phase: string | null = "Muros"): PrefabLine =>
  ({ itemId: activityId, activityId, name: "x", unit, quantity, unitPrice: subtotal / quantity, subtotal, phase });

test("tokenMatches: igual / distinto / vacío", () => {
  assert.equal(tokenMatches("a".repeat(30), "a".repeat(30)), true);
  assert.equal(tokenMatches("a".repeat(30), "b".repeat(30)), false);
  assert.equal(tokenMatches("", "x"), false);
  assert.equal(tokenMatches(undefined, "x"), false);
  assert.equal(tokenMatches("x", undefined), false);
});

test("extractToken: Bearer y X-Integration-Token", () => {
  assert.equal(extractToken({ authorization: "Bearer abc" }), "abc");
  assert.equal(extractToken({ "x-integration-token": "xyz" }), "xyz");
  assert.equal(extractToken({}), null);
});

test("parseLevelBudgets", () => {
  assert.deepEqual(parseLevelBudgets("basico:72, confort:73,premium:74"), { basico: 72, confort: 73, premium: 74 });
  assert.deepEqual(parseLevelBudgets("foo:1,basico:x,premium:5"), { premium: 5 });
  assert.deepEqual(parseLevelBudgets(undefined), {});
});

test("buildSpecifications Básico: muros, techo, piso, puerta, ventana", () => {
  const s = buildSpecifications([L(673, 25.91), L(686, 34.91), L(679, 25.91), L(682, 25.91), L(678, 11), L(542, 11), L(669, 9), L(677, 9), L(685, 9), L(95, 2, "UND"), L(110, 1, "UND"), L(78, 1, "UND")]);
  assert.match(s.walls!, /^Estructura steel frame/);
  assert.match(s.walls!, /membrana térmica reflectiva/i);
  assert.match(s.roof!, /calamina trapezoidal/);
  assert.match(s.roof!, /membrana térmica reflectiva/i); // el aislante cuenta en muros Y techo
  assert.match(s.floor!, /vinílico/);
  assert.match(s.door!, /marcos de tajibo/i);
  assert.match(s.window!, /vidrio de 4 mm/);
});

test("buildSpecifications Premium: ventana con cantidad en m²", () => {
  const s = buildSpecifications([L(691, 3), L(95, 2, "UND")]);
  assert.equal(s.window, "Marcos de tajibo, ventana de aluminio con vidrio laminado (3 m²)");
});

test("buildSpecifications: actividades fuera del mapa se ignoran; sin partidas no hay clave", () => {
  const s = buildSpecifications([L(9999, 1), L(546, 2, "pto")]);
  assert.deepEqual(s, {});
});

test("buildSpecifications: respeta el orden del mapa y no repite textos", () => {
  const s = buildSpecifications([L(686, 1), L(673, 1), L(686, 2)]);
  assert.equal(s.walls, "Estructura steel frame PGC/PGU 100 mm con OSB 11 mm y barrera hidrófuga, membrana térmica reflectiva");
});

test("parseSpecMap: JSON válido, inválido y slots desconocidos", () => {
  assert.equal(parseSpecMap("no json"), null);
  assert.equal(parseSpecMap("[]"), null);
  assert.equal(parseSpecMap('[{"activityId":1,"slots":["walls"],"label":"a"},{"activityId":2,"slots":["x"],"label":"b"}]')!.length, 1);
});

test("summarizeByPhase agrupa y suma", () => {
  const r = summarizeByPhase([L(1, 1, "m2", 10, "A"), L(2, 1, "m2", 5.5, "A"), L(3, 1, "m2", 7, null)]);
  assert.deepEqual(r, [{ phase: "A", items: 2, subtotal: 15.5 }, { phase: "Sin partida", items: 1, subtotal: 7 }]);
});

test("precio por m² = total / 9 (redondeo a 2 decimales)", () => {
  assert.equal(round2(53453.82 / 9), 5939.31);
  assert.equal(round2(69567.31 / 9), 7729.70);
  assert.equal(round2(86816.56 / 9), 9646.28);
});

console.log(`\n${passed} pruebas OK`);
