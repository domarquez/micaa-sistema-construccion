/**
 * Plan MICAA (freemium). Lo que se vende: «Base de datos actualizada de materiales».
 * Gratis: los materiales actualizados más recientemente. Pro: toda la base, cómputos, presupuestos/APU,
 * comparar proveedores y exportar. Admin = Pro siempre. Pro vence solo en planPaidUntil.
 */
export const MICAA_WA_NUMBER = "59176105183";
export const FREE_LATEST_LIMIT = 40;
export const RENEWAL_WARNING_DAYS = 5;

export type PlanPeriod = "mensual" | "anual";
export const PLAN_PRICES: Record<PlanPeriod, { bs: number; days: number; label: string; per: string }> = {
  mensual: { bs: 69, days: 30, label: "Mensual", per: "mes" },
  anual: { bs: 690, days: 365, label: "Anual", per: "año" },
};

export function isPlanPeriod(x: unknown): x is PlanPeriod {
  return x === "mensual" || x === "anual";
}

export interface PlanUserFields {
  role?: string | null;
  plan?: string | null;
  planPeriod?: string | null;
  planPaidUntil?: Date | string | null;
  planRequestedAt?: Date | string | null;
  planRequestedPeriod?: string | null;
}

export type PlanStatus = "admin" | "active" | "expiring" | "expired" | "free";

export interface PlanInfo {
  plan: "free" | "pro";
  isPro: boolean;
  status: PlanStatus;
  period: PlanPeriod | null;
  paidUntil: string | null;
  daysLeft: number | null;
  requestedAt: string | null;
  requestedPeriod: PlanPeriod | null;
}

const DAY = 86_400_000;

function toDate(x: Date | string | null | undefined): Date | null {
  if (!x) return null;
  const d = x instanceof Date ? x : new Date(x);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function computePlan(user: PlanUserFields | null | undefined, now: Date = new Date()): PlanInfo {
  const base: PlanInfo = {
    plan: "free",
    isPro: false,
    status: "free",
    period: null,
    paidUntil: null,
    daysLeft: null,
    requestedAt: null,
    requestedPeriod: null,
  };
  if (!user) return base;
  const req = toDate(user.planRequestedAt);
  base.requestedAt = req ? req.toISOString() : null;
  base.requestedPeriod = isPlanPeriod(user.planRequestedPeriod) ? user.planRequestedPeriod : null;
  if (user.role === "admin") return { ...base, plan: "pro", isPro: true, status: "admin" };
  const until = toDate(user.planPaidUntil);
  const period = isPlanPeriod(user.planPeriod) ? user.planPeriod : null;
  if (user.plan === "pro" && until) {
    const daysLeft = Math.ceil((until.getTime() - now.getTime()) / DAY);
    if (until.getTime() > now.getTime()) {
      return {
        ...base,
        plan: "pro",
        isPro: true,
        status: daysLeft <= RENEWAL_WARNING_DAYS ? "expiring" : "active",
        period,
        paidUntil: until.toISOString(),
        daysLeft,
      };
    }
    return { ...base, status: "expired", period, paidUntil: until.toISOString(), daysLeft };
  }
  return base;
}

/** Nueva fecha de vencimiento: suma desde hoy, o desde el vencimiento actual si todavía no venció (renovación anticipada). */
export function nextPaidUntil(current: Date | string | null | undefined, period: PlanPeriod, now: Date = new Date()): Date {
  const cur = toDate(current);
  const start = cur && cur.getTime() > now.getTime() ? cur : now;
  return new Date(start.getTime() + PLAN_PRICES[period].days * DAY);
}

/** Mensaje prellenado para WhatsApp de MICAA (no se envía nada desde el servidor). */
export function subscribeMessage(period: PlanPeriod, email?: string | null, renew = false): string {
  const p = PLAN_PRICES[period];
  const lines = [
    `Hola MICAA, quiero ${renew ? "renovar" : "suscribirme al"} plan Pro ${p.label.toLowerCase()} (Bs ${p.bs}/${p.per}) — Base de datos actualizada de materiales.`,
    email ? `Mi cuenta: ${email}` : "Todavía no tengo cuenta (mi correo es: ...)",
    "¿Me pasan el QR de pago, por favor?",
  ];
  return lines.join("\n");
}

export function subscribeWaUrl(period: PlanPeriod, email?: string | null, renew = false): string {
  return `https://wa.me/${MICAA_WA_NUMBER}?text=${encodeURIComponent(subscribeMessage(period, email, renew))}`;
}
