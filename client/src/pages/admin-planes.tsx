import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatDateBo } from "@/lib/plan";

type Row = {
  id: number;
  username: string;
  email: string;
  name: string | null;
  phone: string | null;
  role: string;
  planInfo: { status: string; period: string | null; paidUntil: string | null; daysLeft: number | null; requestedAt: string | null; requestedPeriod: string | null };
};
type Resp = { pending: Row[]; active: Row[]; expired: Row[]; search: Row[] };

function UserRow({ r, onAct, busy }: { r: Row; onAct: (id: number, action: string, period?: string) => void; busy: boolean }) {
  const p = r.planInfo;
  return (
    <div className="rounded-xl border border-[var(--micaa-line)] bg-[var(--micaa-bg-elev)] p-3" data-testid={`plan-row-${r.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium">{r.name || r.username}</div>
          <div className="truncate text-sm text-[var(--micaa-muted)]">{r.email}{r.phone ? ` · ${r.phone}` : ""}</div>
          <div className="mt-1 text-xs text-[var(--micaa-muted)]">
            {p.status === "free" && "Gratis"}
            {p.status === "admin" && "Administrador (Pro siempre)"}
            {(p.status === "active" || p.status === "expiring") && `Pro ${p.period || ""} · vence ${formatDateBo(p.paidUntil)} (${p.daysLeft} días)`}
            {p.status === "expired" && `Vencido el ${formatDateBo(p.paidUntil)}`}
            {p.requestedAt && ` · pidió ${p.requestedPeriod || ""} el ${formatDateBo(p.requestedAt)}`}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className="rounded-lg bg-[var(--micaa-accent)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" onClick={() => onAct(r.id, "activate", "mensual")}>
            Activar mensual (+30 días)
          </button>
          <button disabled={busy} className="rounded-lg bg-[var(--micaa-charcoal)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" onClick={() => onAct(r.id, "activate", "anual")}>
            Activar anual (+365 días)
          </button>
          {(p.status !== "free" && p.status !== "admin") && (
            <button disabled={busy} className="rounded-lg border border-[var(--micaa-line-strong)] px-3 py-1.5 text-sm disabled:opacity-50" onClick={() => onAct(r.id, "reset")}>
              Volver a Gratis
            </button>
          )}
          {p.requestedAt && (
            <button disabled={busy} className="rounded-lg border border-[var(--micaa-line-strong)] px-3 py-1.5 text-sm disabled:opacity-50" onClick={() => onAct(r.id, "dismiss-request")}>
              Descartar pedido
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ title, rows, onAct, busy }: { title: string; rows: Row[]; onAct: any; busy: boolean }) {
  return (
    <section className="mt-6">
      <h2 className="font-display text-lg font-semibold">{title} <span className="text-sm font-normal text-[var(--micaa-muted)]">({rows.length})</span></h2>
      <div className="mt-2 flex flex-col gap-2">
        {rows.length === 0 && <p className="text-sm text-[var(--micaa-muted)]">Nada por acá.</p>}
        {rows.map((r) => <UserRow key={r.id} r={r} onAct={onAct} busy={busy} />)}
      </div>
    </section>
  );
}

export default function AdminPlanes() {
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const key = ["/api/admin/plans", { q: q.trim().length >= 2 ? q.trim() : undefined }];
  const { data, isLoading } = useQuery<Resp>({ queryKey: key });
  const mut = useMutation({
    mutationFn: async (v: { id: number; action: string; period?: string }) => {
      const res = await apiRequest("POST", `/api/admin/plans/${v.id}`, { action: v.action, period: v.period });
      return res.json();
    },
    onSuccess: (d) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/plans"] });
      toast({ title: "Plan actualizado", description: d?.user?.email });
    },
    onError: (e: any) => { toast({ title: "No se pudo actualizar", description: String(e?.message || e), variant: "destructive" }); },
  });
  const act = (id: number, action: string, period?: string) => {
    if (action === "reset" && !window.confirm("¿Volver este usuario a Gratis?")) return;
    mut.mutate({ id, action, period });
  };
  return (
    <div className="mx-auto max-w-4xl p-2 sm:p-4" data-testid="page-admin-planes">
      <h1 className="text-title-fluid">Planes Pro</h1>
      <p className="mt-1 text-sm text-[var(--micaa-muted)]">
        Buscá al usuario por correo, nombre o teléfono, o mirá los pedidos pendientes. Al activar se suman 30 o 365 días
        (desde hoy, o desde el vencimiento si todavía está vigente).
      </p>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar usuario (correo, nombre, teléfono)…"
        className="mt-4 h-11 w-full rounded-lg border border-[var(--micaa-line)] bg-white px-3"
        data-testid="input-buscar-usuario"
      />
      {isLoading && <p className="mt-4 text-sm">Cargando…</p>}
      {data && (
        <>
          {q.trim().length >= 2 && <Section title="Resultados de búsqueda" rows={data.search} onAct={act} busy={mut.isPending} />}
          <Section title="Pedidos pendientes" rows={data.pending} onAct={act} busy={mut.isPending} />
          <Section title="Pro activos" rows={data.active} onAct={act} busy={mut.isPending} />
          <Section title="Vencidos" rows={data.expired} onAct={act} busy={mut.isPending} />
        </>
      )}
    </div>
  );
}
