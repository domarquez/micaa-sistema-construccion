import { Lock } from "lucide-react";
import { openPaywall, type PaywallReason } from "@/lib/plan";

/** «Base de datos actualizada — suscribite» */
export function LockedCta({ reason = "catalog", compact = false }: { reason?: PaywallReason; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openPaywall(reason);
      }}
      className={
        compact
          ? "inline-flex items-center gap-1 text-xs font-medium text-[var(--micaa-accent)]"
          : "inline-flex items-center gap-2 rounded-lg border border-[var(--micaa-accent)] bg-[var(--micaa-accent-soft)] px-3 py-2 text-sm font-medium text-[var(--micaa-accent)]"
      }
      data-testid="cta-locked"
    >
      <Lock className={compact ? "h-3 w-3" : "h-4 w-4"} />
      Base de datos actualizada — suscribite
    </button>
  );
}
