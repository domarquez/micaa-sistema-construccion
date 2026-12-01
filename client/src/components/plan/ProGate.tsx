import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { Link } from "wouter";
import { usePlan, openPaywall, type PaywallReason } from "@/lib/plan";

/** Crear algo nuevo (proyecto, plantilla) requiere Pro. Lo que el usuario ya tenía sigue abierto. */
export function ProGate({ children, reason = "budgets" }: { children: ReactNode; reason?: PaywallReason }) {
  const plan = usePlan();
  if (plan.isPro) return <>{children}</>;
  return (
    <div className="mx-auto my-10 max-w-md rounded-xl border bg-white p-6 text-center shadow-sm" data-testid="pro-gate">
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--micaa-accent-soft)]">
        <Lock className="h-5 w-5 text-[var(--micaa-accent)]" />
      </div>
      <h2 className="font-display text-lg font-semibold">Base de datos actualizada de materiales</h2>
      <p className="mt-1 text-sm text-[var(--micaa-muted)]">
        Crear proyectos y presupuestos nuevos, con cómputos y precios al día, es parte del plan Pro. Tus proyectos
        existentes siguen abiertos.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        <button type="button" className="btn-micaa-primary" onClick={() => openPaywall(reason)}>Suscribite a Pro</button>
        <Link href="/planes" className="text-sm text-[var(--micaa-accent)] underline">Ver planes</Link>
        <Link href="/proyectos" className="text-sm text-[var(--micaa-muted)] underline">Ir a mis proyectos</Link>
      </div>
    </div>
  );
}
