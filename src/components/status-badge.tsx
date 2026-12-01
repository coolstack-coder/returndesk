import { STATUS_LABELS, type Status } from "@/lib/domain/returns";

// Colour + dot + label: readable at a glance and still distinguishable
// without relying on colour alone.
const STYLES: Record<Status, string> = {
  open: "bg-sky-50 text-sky-700 ring-sky-600/20 [--dot:var(--color-sky-500)]",
  in_review: "bg-amber-50 text-amber-800 ring-amber-600/25 [--dot:var(--color-amber-500)]",
  approved: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 [--dot:var(--color-emerald-500)]",
  rejected: "bg-rose-50 text-rose-700 ring-rose-600/20 [--dot:var(--color-rose-500)]",
  completed: "bg-slate-100 text-slate-700 ring-slate-500/20 [--dot:var(--color-slate-500)]",
};

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${STYLES[status]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--dot)]" aria-hidden />
      {STATUS_LABELS[status]}
    </span>
  );
}
