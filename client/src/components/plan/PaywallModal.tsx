import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Link } from "wouter";
import { track } from "@/lib/analytics";
import type { PaywallReason } from "@/lib/plan";
import { FeatureList, PRO_FEATURES, PriceTiers } from "./PlanCards";

const REASON_TEXT: Record<PaywallReason, string> = {
  catalog: "Ese precio es parte de la base completa. Gratis ves los materiales actualizados más recientes.",
  material: "Ese material está fuera de los más recientes. Con Pro ves su precio y todas las cotizaciones.",
  suppliers: "Comparar proveedores por ciudad es parte del plan Pro.",
  budgets: "Crear proyectos y presupuestos nuevos es parte del plan Pro.",
  computos: "Los cómputos y presupuestos (APU) son parte del plan Pro.",
  export: "Exportar es parte del plan Pro.",
  search: "Con Pro tenés búsquedas sin límite sobre toda la base.",
};

/** Modal global: cualquier parte de la app lo abre con openPaywall(motivo). */
export function PaywallModal() {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<PaywallReason>("catalog");
  useEffect(() => {
    const h = (e: Event) => {
      const r = (e as CustomEvent).detail?.reason as PaywallReason | undefined;
      setReason(r || "catalog");
      setOpen(true);
      track("paywall_view", { reason: r || "catalog" });
    };
    window.addEventListener("micaa-paywall", h);
    return () => window.removeEventListener("micaa-paywall", h);
  }, []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex flex-col max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto rounded-2xl bg-[var(--micaa-bg)] p-5" data-testid="modal-paywall">
        <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-[var(--micaa-accent)]">
          <Lock className="h-4 w-4" />
          <span className="text-xs font-semibold uppercase tracking-[0.08em]">MICAA Pro</span>
        </div>
        <DialogTitle className="font-display text-xl leading-tight text-[var(--micaa-fg)]">
          Base de datos actualizada de materiales
        </DialogTitle>
        <DialogDescription className="text-sm text-[var(--micaa-muted)]">
          {REASON_TEXT[reason]} Precios actualizados en Bolivia, por ciudad y proveedor.
        </DialogDescription>
        <FeatureList items={PRO_FEATURES.slice(0, 4)} />
        <PriceTiers onDone={() => setOpen(false)} />
        <p className="text-center text-xs text-[var(--micaa-muted)]">
          Al tocar «Suscribirme» se abre el WhatsApp de MICAA con tu pedido listo; te pasamos el QR de pago.{" "}
          <Link href="/planes" onClick={() => setOpen(false)} className="underline">Ver todos los planes</Link>
        </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
