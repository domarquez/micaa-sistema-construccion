import { Link } from "wouter";
import { formatDateBo, startSubscribe, usePlan } from "@/lib/plan";

/** Aviso de renovación: Pro por vencer (≤5 días) o ya vencido. */
export function RenewalBanner() {
  const plan = usePlan();
  if (plan.status !== "expiring" && plan.status !== "expired") return null;
  const expired = plan.status === "expired";
  return (
    <div
      className={`border-b px-4 py-2 text-center text-sm ${expired ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}
      data-testid="banner-renewal"
    >
      {expired
        ? `Tu plan Pro venció el ${formatDateBo(plan.paidUntil)}. `
        : `Tu plan Pro vence ${plan.daysLeft! <= 0 ? "hoy" : `en ${plan.daysLeft} ${plan.daysLeft === 1 ? "día" : "días"}`} (${formatDateBo(plan.paidUntil)}). `}
      <button
        type="button"
        className="font-semibold underline"
        onClick={() => startSubscribe(plan.period || "mensual", plan.email, true)}
      >
        Renovar por WhatsApp
      </button>{" "}
      · <Link href="/planes" className="underline">Ver planes</Link>
    </div>
  );
}
