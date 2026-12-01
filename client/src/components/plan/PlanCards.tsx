import { Check, Lock } from "lucide-react";
import { PLAN_PRICES, startSubscribe, usePlan, type PlanPeriod } from "@/lib/plan";
import { useLocation } from "wouter";

export const PRO_FEATURES = [
  "Toda la base de datos actualizada de materiales",
  "Precios por ciudad y por proveedor",
  "Comparar proveedores de cada material",
  "Cómputos y presupuestos (APU) completos",
  "Búsquedas sin límite de resultados",
  "Exportar presupuestos a PDF",
];

export const FREE_FEATURES = [
  "Ver los materiales actualizados más recientes",
  "Fecha de última actualización de cada precio",
  "Armar tu lista de materiales",
];

/** Botón «Suscribirme»: abre WhatsApp de MICAA con el mensaje listo; si no hay cuenta, primero pide entrar. */
export function SubscribeButton({
  period,
  className = "btn-micaa-primary w-full",
  label = "Suscribirme",
  onDone,
}: {
  period: PlanPeriod;
  className?: string;
  label?: string;
  onDone?: () => void;
}) {
  const plan = usePlan();
  const [, setLocation] = useLocation();
  return (
    <button
      type="button"
      className={className}
      data-testid={`button-suscribirme-${period}`}
      onClick={() => {
        if (!plan.isAuthenticated) {
          setLocation("/login");
          onDone?.();
          return;
        }
        startSubscribe(period, plan.email, plan.status === "expired" || plan.status === "expiring");
        onDone?.();
      }}
    >
      {plan.isAuthenticated ? label : "Entrar para suscribirme"}
    </button>
  );
}

export function PriceTiers({ onDone }: { onDone?: () => void }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
      <div className="tech-card flex flex-col p-4" data-testid="tier-mensual">
        <div className="text-sm font-medium text-[var(--micaa-muted)]">Mensual</div>
        <div className="mt-1 flex items-baseline gap-1">
          <span className="font-display text-3xl font-semibold text-[var(--micaa-fg)]">Bs {PLAN_PRICES.mensual.bs}</span>
          <span className="text-sm text-[var(--micaa-muted)]">/ mes</span>
        </div>
        <div className="mt-1 text-xs text-[var(--micaa-accent)]">Precio de lanzamiento</div>
        <div className="mt-4"><SubscribeButton period="mensual" onDone={onDone} /></div>
      </div>
      <div className="tech-card relative flex flex-col border-[var(--micaa-accent)] p-4 ring-1 ring-[var(--micaa-accent)]" data-testid="tier-anual">
        <span className="stamp absolute -top-2.5 right-3 bg-[var(--micaa-bg-elev)]">Ahorrás 2 meses</span>
        <div className="text-sm font-medium text-[var(--micaa-muted)]">Anual</div>
        <div className="mt-1 flex items-baseline gap-1">
          <span className="font-display text-3xl font-semibold text-[var(--micaa-fg)]">Bs {PLAN_PRICES.anual.bs}</span>
          <span className="text-sm text-[var(--micaa-muted)]">/ año</span>
        </div>
        <div className="mt-1 text-xs text-[var(--micaa-muted)]">Equivale a Bs 57,50 por mes</div>
        <div className="mt-4"><SubscribeButton period="anual" onDone={onDone} /></div>
      </div>
    </div>
  );
}

export function FeatureList({ items, locked = false }: { items: string[]; locked?: boolean }) {
  return (
    <ul className="space-y-2 text-sm">
      {items.map((t) => (
        <li key={t} className="flex items-start gap-2">
          {locked ? (
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--micaa-muted)]" />
          ) : (
            <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--micaa-ok)]" />
          )}
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}
