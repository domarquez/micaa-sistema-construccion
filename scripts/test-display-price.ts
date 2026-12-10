/**
 * Unit tests for shared/display-price.ts (no DB).
 * Run: npx tsx scripts/test-display-price.ts
 */
import { resolveDisplayPrice, medianOf } from "../shared/display-price";

let failed = 0;
function assert(cond: boolean, msg: string) {
  if (!cond) { console.error("FAIL:", msg); failed++; } else console.log("ok:", msg);
}
const q = (price: number, ageDays: number, label: string, date = "2026-10-31") => ({ price, ageDays, label, date });

// Tubo 40x40x2.0 (id 2312): 2 recientes + base kg
let r = resolveDisplayPrice({ price: 201.45, kind: "kg" }, [q(192.46, 40, "Monterrey"), q(199.02, 56, "Ferrotodo", "2026-10-15")]);
assert(r.priceSource === "proveedores" && r.displayPrice === 195.74, "2312: mediana de 2 cotizaciones = 195.74");
assert(r.supplierCount === 2 && r.priceDate === "2026-10-31" && r.priceFlag === null, "2312: 2 proveedores, fecha más reciente");

// Sin cotizaciones: Base según tipo
r = resolveDisplayPrice({ price: 100, kind: "kg" }, []);
assert(r.priceSource === "base_kg" && r.displayPrice === 100 && r.supplierCount === 0, "sin cotizaciones: base_kg");
r = resolveDisplayPrice({ price: 100, kind: "stored", date: "2026-09-19" }, []);
assert(r.priceSource === "base" && r.priceDate === "2026-09-19", "sin cotizaciones: base guardada con fecha");
r = resolveDisplayPrice({ price: 131.03, kind: "estimated" }, []);
assert(r.priceSource === "base_estimada" && r.displayPrice === 131.03, "sin cotizaciones y sin rebased_price: base_estimada");

// Cotizaciones viejas (>90 d) se ignoran
r = resolveDisplayPrice({ price: 100, kind: "stored" }, [q(300, 91, "Viejo")]);
assert(r.priceSource === "base" && r.supplierCount === 0, ">90 días se ignora");
r = resolveDisplayPrice({ price: 100, kind: "stored" }, [q(100, 90, "Justo")]);
assert(r.priceSource === "proveedores", "90 días exactos cuenta");

// Una sola cotización: dentro del 40% → se usa; >40% → Base con bandera
r = resolveDisplayPrice({ price: 222.03, kind: "kg" }, [q(249.19, 41, "Metales del Oriente")]);
assert(r.priceSource === "proveedores" && r.displayPrice === 249.19 && r.priceFlag === null, "una cotización a +12%: se usa");
r = resolveDisplayPrice({ price: 4500, kind: "stored" }, [q(2355, 44, "Mi Piscina")]);
assert(r.priceSource === "base" && r.displayPrice === 4500 && r.priceFlag === "cotizacion_unica_lejana" && r.supplierCount === 1 && r.discardedQuotePrice === 2355, "una cotización a -48%: Base + bandera");
r = resolveDisplayPrice({ price: 100, kind: "stored" }, [q(140, 10, "Borde")]);
assert(r.priceSource === "proveedores", "exactamente 40%: se usa (solo > 40% se descarta)");
r = resolveDisplayPrice({ price: 100, kind: "stored" }, [q(141, 10, "Borde")]);
assert(r.priceFlag === "cotizacion_unica_lejana", "41%: se descarta");
// Con 2+ cotizaciones la regla del 40% no aplica
r = resolveDisplayPrice({ price: 100, kind: "stored" }, [q(300, 10, "A"), q(320, 10, "B")]);
assert(r.priceSource === "proveedores" && r.displayPrice === 310, "2 cotizaciones lejanas se respetan");
// Base 0 + cotización → cotización
r = resolveDisplayPrice({ price: 0, kind: "stored" }, [q(112.5, 20, "Decorax")]);
assert(r.priceSource === "proveedores" && r.displayPrice === 112.5, "base 0: usa la cotización");
r = resolveDisplayPrice({ price: 0, kind: "stored" }, []);
assert(r.priceSource === "sin_precio" && r.displayPrice === null, "base 0 y sin cotizaciones: sin precio");

// Mismo proveedor dos veces: cuenta una (la más reciente)
r = resolveDisplayPrice({ price: 100, kind: "stored" }, [q(100, 50, "Ferrotodo"), q(110, 10, "ferrotodo"), q(90, 20, "Otro")]);
assert(r.supplierCount === 2 && r.displayPrice === 100, "dedupe por proveedor, mediana de 110 y 90 = 100");
assert(medianOf([1, 3, 2]) === 2 && medianOf([1, 2]) === 1.5 && medianOf([]) === null, "medianOf");

if (failed) { console.error(`\n${failed} test(s) failed`); process.exit(1); }
console.log("\nall display-price tests passed");
