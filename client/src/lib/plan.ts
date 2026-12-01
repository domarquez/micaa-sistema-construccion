import { useAuth } from "@/hooks/useAuth";
import { track } from "@/lib/analytics";
import { computePlan, subscribeWaUrl, type PlanInfo, type PlanPeriod } from "@shared/plan";

export { PLAN_PRICES, FREE_LATEST_LIMIT, MICAA_WA_NUMBER } from "@shared/plan";
export type { PlanInfo, PlanPeriod } from "@shared/plan";

/** Plan del usuario actual. Visitante = gratis. Admin = Pro. */
export function usePlan(): PlanInfo & { email: string | null; isAuthenticated: boolean } {
  const { user, isAuthenticated } = useAuth();
  const u: any = isAuthenticated ? user : null;
  const info: PlanInfo = u?.planInfo ?? computePlan(u);
  return { ...info, email: u?.email ?? null, isAuthenticated };
}

/** fetch con el token de sesión si existe (los endpoints de catálogo aceptan visitante). */
export function authFetch(url: string, init: RequestInit = {}) {
  const token = localStorage.getItem("auth_token");
  const headers = new Headers(init.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(url, { ...init, headers, credentials: "include" });
}

/**
 * «Suscribirme»: abre el WhatsApp de MICAA con el mensaje prellenado (plan + correo de la cuenta)
 * y, si hay sesión, marca la solicitud como pendiente para el panel admin. El servidor no envía nada.
 */
export function startSubscribe(period: PlanPeriod, email: string | null, renew = false) {
  const url = subscribeWaUrl(period, email, renew);
  const w = window.open(url, "_blank", "noopener");
  if (!w) window.location.href = url;
  if (email) {
    authFetch("/api/plan/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ period }),
    }).catch(() => {});
  }
  try {
    track("plan_subscribe_click", { period, renew });
  } catch {}
}

export type PaywallReason = "catalog" | "material" | "suppliers" | "budgets" | "computos" | "export" | "search";

/** Abre el modal de Pro desde cualquier lado. */
export function openPaywall(reason: PaywallReason = "catalog") {
  window.dispatchEvent(new CustomEvent("micaa-paywall", { detail: { reason } }));
}

export function formatDateBo(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("es-BO", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/La_Paz" });
}

/** «hoy», «ayer», «hace 3 días», o la fecha. */
export function updatedLabel(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days <= 0) return "actualizado hoy";
  if (days === 1) return "actualizado ayer";
  if (days < 14) return `actualizado hace ${days} días`;
  return `actualizado el ${formatDateBo(iso)}`;
}
