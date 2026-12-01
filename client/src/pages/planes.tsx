import { Link } from "wouter";
import { Check, Lock, Minus } from "lucide-react";
import { formatDateBo, usePlan } from "@/lib/plan";
import { FREE_LATEST_LIMIT } from "@shared/plan";
import { FeatureList, FREE_FEATURES, PRO_FEATURES, PriceTiers } from "@/components/plan/PlanCards";

const ROWS: Array<[string, string | boolean, string | boolean]> = [
  [`Materiales más recientes (últimos ${FREE_LATEST_LIMIT})`, true, true],
  ["Base completa de materiales", false, true],
  ["Fecha de actualización de cada precio", true, true],
  ["Precios por ciudad y proveedor", false, true],
  ["Comparar proveedores", false, true],
  ["Búsquedas sin límite de resultados", false, true],
  ["Cómputos y presupuestos (APU)", false, true],
  ["Exportar a PDF", false, true],
];

function Cell({ v }: { v: string | boolean }) {
  if (v === true) return <Check className="mx-auto h-4 w-4 text-[var(--micaa-ok)]" aria-label="Incluido" />;
  if (v === false) return <Minus className="mx-auto h-4 w-4 text-[var(--micaa-line-strong)]" aria-label="No incluido" />;
  return <span>{v}</span>;
}

export default function PlanesPage() {
  const plan = usePlan();
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:py-12" data-testid="page-planes">
      <div className="text-center">
        <span className="stamp">Precio de lanzamiento</span>
        <h1 className="text-title-fluid mt-3 text-[var(--micaa-fg)]">Base de datos actualizada de materiales</h1>
        <div className="accent-rule mx-auto mt-3" />
        <p className="mx-auto mt-3 max-w-xl text-base text-[var(--micaa-muted)]">
          Precios actualizados en Bolivia, por ciudad y proveedor. Gratis ves los últimos materiales actualizados;
          con Pro tenés toda la base, cómputos y presupuestos.
        </p>
      </div>

      {plan.status === "active" || plan.status === "expiring" || plan.status === "expired" ? (
        <div className="mx-auto mt-6 max-w-xl rounded-xl border border-[var(--micaa-line)] bg-[var(--micaa-bg-elev)] p-3 text-center text-sm" data-testid="plan-status">
          {plan.status === "expired" ? "Tu plan Pro venció el " : "Tu plan Pro está activo hasta el "}
          <strong>{formatDateBo(plan.paidUntil)}</strong>
          {plan.status === "expired" ? ". Renovalo abajo." : "."}
        </div>
      ) : plan.status === "admin" ? (
        <div className="mx-auto mt-6 max-w-xl rounded-xl border border-[var(--micaa-line)] bg-[var(--micaa-bg-elev)] p-3 text-center text-sm">
          Sos administrador: tenés Pro siempre.
        </div>
      ) : null}

      <div className="mt-8"><PriceTiers /></div>
      <p className="mt-3 text-center text-xs text-[var(--micaa-muted)]">
        Cómo se paga: tocás «Suscribirme», se abre el WhatsApp de MICAA con tu plan y tu correo, y te pasamos el QR de
        pago. Cuando pagás, activamos tu plan.
      </p>

      <div className="mt-10 grid gap-4 sm:grid-cols-2">
        <section className="tech-card p-4">
          <h2 className="font-display text-lg font-semibold">Gratis</h2>
          <p className="mb-3 text-sm text-[var(--micaa-muted)]">Para consultar lo más reciente.</p>
          <FeatureList items={FREE_FEATURES} />
        </section>
        <section className="tech-card border-[var(--micaa-accent)] p-4">
          <h2 className="font-display text-lg font-semibold">Pro</h2>
          <p className="mb-3 text-sm text-[var(--micaa-muted)]">Para presupuestar con precios al día.</p>
          <FeatureList items={PRO_FEATURES} />
        </section>
      </div>

      <h2 className="mt-10 font-display text-lg font-semibold">Gratis vs Pro</h2>
      <div className="mt-3 overflow-hidden rounded-xl border border-[var(--micaa-line)] bg-[var(--micaa-bg-elev)]">
        <table className="w-full text-sm" data-testid="table-comparison">
          <thead>
            <tr className="border-b border-[var(--micaa-line)] bg-[var(--micaa-bg)] text-left">
              <th className="px-3 py-2 font-medium">Función</th>
              <th className="w-16 px-2 py-2 text-center font-medium">Gratis</th>
              <th className="w-16 px-2 py-2 text-center font-medium text-[var(--micaa-accent)]">Pro</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([name, f, p]) => (
              <tr key={name} className="border-b border-[var(--micaa-line)] last:border-0">
                <td className="px-3 py-2.5">{name}</td>
                <td className="px-2 py-2.5 text-center"><Cell v={f} /></td>
                <td className="px-2 py-2.5 text-center"><Cell v={p} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-6 flex items-center justify-center gap-2 text-center text-sm text-[var(--micaa-muted)]">
        <Lock className="h-4 w-4" />
        ¿Dudas? Escribinos al WhatsApp de MICAA o mirá primero los{" "}
        <Link href="/materiales" className="text-[var(--micaa-accent)] underline">materiales recientes</Link>.
      </p>
    </div>
  );
}
