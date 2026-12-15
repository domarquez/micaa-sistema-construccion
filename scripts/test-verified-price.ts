import { isVerifiedCurrentPrice, rebaseCatalogPrice, DEFAULT_MACRO } from "../shared/pricing";
let fail = 0;
const t = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(ok ? "ok  " : "FAIL", name, got); };
// mercado marcado → verificado aunque tenga rebased_price distinto
t("mercado", isVerifiedCurrentPrice({ price: 419, priceOrigin: "mercado", rebasedPrice: 577.9, lastUpdated: "2025-06-01" }), true);
// cargado después del rebase global, sin rebased_price → verificado
t("nuevo sin rebase", isVerifiedCurrentPrice({ price: 419, priceOrigin: null, rebasedPrice: null, lastUpdated: "2026-12-15" }), true);
t("policarbonato 28/09", isVerifiedCurrentPrice({ price: 48, priceOrigin: "nacional", rebasedPrice: null, lastUpdated: "2026-09-28" }), true);
// catálogo viejo con rebase guardado → NO verificado (sigue rebasado)
t("catalogo 2025 rebasado", isVerifiedCurrentPrice({ price: 100, priceOrigin: "mixto", rebasedPrice: 137.9, lastUpdated: "2025-06-01" }), false);
// sin rebase pero viejo → NO verificado (rebase al vuelo)
t("viejo sin rebase", isVerifiedCurrentPrice({ price: 100, priceOrigin: null, rebasedPrice: null, lastUpdated: "2025-06-01" }), false);
// precio 0 → no verificado
t("precio 0", isVerifiedCurrentPrice({ price: 0, priceOrigin: "mercado", rebasedPrice: null, lastUpdated: "2026-12-15" }), false);
// el rebase sigue inflando 38-56% (motivo del cambio)
t("rebase 419", rebaseCatalogPrice(419, "FENOLICO", DEFAULT_MACRO, "Multilaminado fenólico pino 18 mm").basePrice > 560, true);
process.exit(fail ? 1 : 0);
