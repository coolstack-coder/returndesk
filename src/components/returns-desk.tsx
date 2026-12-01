"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { REASON_LABELS, REASONS, STATUS_LABELS, STATUSES, type Reason, type Status } from "@/lib/domain/returns";
import { api } from "@/lib/client/api";
import { formatDate, formatMoney } from "@/lib/client/format";
import type { ListMeta, ReturnRequest, Summary } from "@/lib/client/types";
import { useDebouncedValue } from "@/lib/client/use-debounced-value";
import { EmptyState, ErrorBanner, Spinner } from "./feedback";
import { StatusBadge } from "./status-badge";

const PAGE_SIZE = 15;

const SORT_OPTIONS = [
  { value: "createdAt:desc", label: "Newest first" },
  { value: "createdAt:asc", label: "Oldest first" },
  { value: "updatedAt:desc", label: "Recently updated" },
  { value: "reference:asc", label: "Reference" },
  { value: "customerName:asc", label: "Customer A–Z" },
  { value: "status:asc", label: "Status (lifecycle order)" },
] as const;

const csv = (v: string | null) => (v ? v.split(",").filter(Boolean) : []);

type ListState =
  | { kind: "loading"; rows?: ReturnRequest[]; meta?: ListMeta }
  | { kind: "ready"; rows: ReturnRequest[]; meta: ListMeta }
  | { kind: "error"; error: unknown; rows?: ReturnRequest[]; meta?: ListMeta };

export function ReturnsDesk() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  // The URL is the single source of truth for what the desk shows, so a
  // filtered view can be refreshed, bookmarked or shared.
  const q = params.get("q") ?? "";
  const statuses = csv(params.get("status")) as Status[];
  const reason = (params.get("reason") ?? "") as Reason | "";
  const sort = `${params.get("sort") ?? "createdAt"}:${params.get("order") ?? "desc"}`;
  const page = Math.max(1, Number(params.get("page")) || 1);
  const removed = params.get("removed");

  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  // Search: typing updates local state immediately, but the URL (and so the
  // API call) only changes once the agent pauses.
  const [search, setSearch] = useState(q);
  const debouncedSearch = useDebouncedValue(search.trim());
  useEffect(() => {
    if (debouncedSearch !== q) setParams({ q: debouncedSearch || null, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only react to the debounced value
  }, [debouncedSearch]);
  useEffect(() => {
    // Back/forward navigation changes the URL under us; follow it.
    setSearch((current) => (current.trim() === q ? current : q));
  }, [q]);

  const apiQuery = useMemo(() => {
    const [sortField, order] = sort.split(":");
    const s = new URLSearchParams({ sort: sortField, order, page: String(page), pageSize: String(PAGE_SIZE) });
    if (q) s.set("q", q);
    if (statuses.length) s.set("status", statuses.join(","));
    if (reason) s.set("reason", reason);
    return s.toString();
  }, [q, statuses, reason, sort, page]);

  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState((prev) => ({ kind: "loading", rows: prev.rows, meta: prev.meta }));
    api<{ data: ReturnRequest[]; meta: ListMeta }>(`/api/returns?${apiQuery}`, { signal: controller.signal })
      .then((res) => setState({ kind: "ready", rows: res.data, meta: res.meta }))
      .catch((error) => {
        if ((error as Error).name === "AbortError") return; // superseded by a newer request
        setState((prev) => ({ kind: "error", error, rows: prev.rows, meta: prev.meta }));
      });
    return () => controller.abort();
  }, [apiQuery, reloadKey]);

  // Status counts for the current search + reason (and desk KPIs). Fetched
  // separately so a failure here never blocks the list itself.
  const [summary, setSummary] = useState<Summary | null>(null);
  const summaryQuery = useMemo(() => {
    const s = new URLSearchParams();
    if (q) s.set("q", q);
    if (reason) s.set("reason", reason);
    return s.toString();
  }, [q, reason]);
  useEffect(() => {
    const controller = new AbortController();
    api<{ data: Summary }>(`/api/returns/summary?${summaryQuery}`, { signal: controller.signal })
      .then((res) => setSummary(res.data))
      .catch((err) => {
        // Counts are a nicety; the list above already reports real errors.
        if ((err as Error).name !== "AbortError") setSummary(null);
      });
    return () => controller.abort();
  }, [summaryQuery, reloadKey]);

  // "/" jumps to search from anywhere on the desk, as in most tools agents use.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key !== "/" || target.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleStatus = (s: Status) => {
    const next = statuses.includes(s) ? statuses.filter((x) => x !== s) : [...statuses, s];
    setParams({ status: next.join(",") || null, page: null });
  };

  const hasFilters = Boolean(q || statuses.length || reason);
  const clearFilters = () => {
    setSearch("");
    setParams({ q: null, status: null, reason: null, page: null });
  };

  const rows = state.rows;
  const meta = state.meta;
  const firstLoad = state.kind === "loading" && !rows;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Return requests</h1>
          <p className="text-sm text-slate-500">
            {meta ? `${meta.total} request${meta.total === 1 ? "" : "s"}${hasFilters ? " match" : " on the desk"}` : "Loading the desk…"}
          </p>
        </div>
      </div>

      {removed && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span>
            <span className="font-mono font-medium">{removed}</span> was taken off the desk. Its record is kept.
          </span>
          <button type="button" onClick={() => setParams({ removed: null })} aria-label="Dismiss" className="text-emerald-600 hover:text-emerald-900">
            ✕
          </button>
        </div>
      )}

      {summary && <KpiStrip summary={summary} />}

      {/* Toolbar */}
      <div className="card space-y-3 p-3 sm:p-4">
        <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <label className="relative block">
            <span className="sr-only">Search requests</span>
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, email, order or RD- reference"
              className="field pr-9 pl-9"
            />
            <kbd className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded border border-slate-200 px-1.5 font-mono text-[10px] text-slate-400 sm:block">
              /
            </kbd>
            <svg className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
              <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 1 0 3.47 9.77l3.63 3.63a.75.75 0 1 0 1.06-1.06l-3.63-3.63A5.5 5.5 0 0 0 9 3.5ZM5 9a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z" clipRule="evenodd" />
            </svg>
          </label>
          <label>
            <span className="sr-only">Reason</span>
            <select value={reason} onChange={(e) => setParams({ reason: e.target.value || null, page: null })} className="field">
              <option value="">All reasons</option>
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASON_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">Sort by</span>
            <select
              value={sort}
              onChange={(e) => {
                const [s, o] = e.target.value.split(":");
                setParams({ sort: s, order: o, page: null });
              }}
              className="field"
            >
              {SORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium tracking-wide text-slate-500 uppercase">Status</span>
          {STATUSES.map((s) => {
            const active = statuses.includes(s);
            return (
              <button
                key={s}
                type="button"
                aria-pressed={active}
                onClick={() => toggleStatus(s)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                  active
                    ? "border-indigo-600 bg-indigo-600 text-white"
                    : "border-slate-300 bg-white text-slate-600 hover:border-slate-400"
                }`}
              >
                {STATUS_LABELS[s]}
                {summary && (
                  <span className={`ml-1.5 tabular-nums ${active ? "text-indigo-100" : "text-slate-400"}`}>
                    {summary.byStatus[s]}
                  </span>
                )}
              </button>
            );
          })}
          {hasFilters && (
            <button type="button" onClick={clearFilters} className="ml-auto text-xs font-medium text-indigo-600 hover:text-indigo-800">
              Clear filters
            </button>
          )}
        </div>
      </div>

      {state.kind === "error" && <ErrorBanner error={state.error} onRetry={() => setReloadKey((k) => k + 1)} />}

      {/* Results */}
      <div className="card relative overflow-hidden">
        {state.kind === "loading" && rows && (
          <div className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-indigo-500" aria-hidden />
        )}

        {firstLoad ? (
          <div className="flex items-center justify-center gap-2 px-6 py-16 text-sm text-slate-500" role="status">
            <Spinner /> Loading requests…
          </div>
        ) : !rows ? (
          <EmptyState title="Requests could not be loaded">Use “Try again” above once the problem is fixed.</EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState title={hasFilters ? "No requests match these filters" : page > 1 ? "This page is empty" : "No return requests yet"}>
            {hasFilters ? (
              <button type="button" onClick={clearFilters} className="font-medium text-indigo-600 hover:text-indigo-800">
                Clear filters
              </button>
            ) : page > 1 ? (
              <button type="button" onClick={() => setParams({ page: null })} className="font-medium text-indigo-600 hover:text-indigo-800">
                Go to the first page
              </button>
            ) : (
              <Link href="/returns/new" className="font-medium text-indigo-600 hover:text-indigo-800">
                Raise the first one
              </Link>
            )}
          </EmptyState>
        ) : (
          <div className={state.kind === "loading" ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={state.kind === "loading"}>
            <ResultsTable rows={rows} />
            <ResultsCards rows={rows} />
          </div>
        )}
      </div>

      {meta && rows && rows.length > 0 && (
        <nav className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600" aria-label="Pagination">
          <p>
            Showing <strong>{(meta.page - 1) * meta.pageSize + 1}</strong>–
            <strong>{(meta.page - 1) * meta.pageSize + rows.length}</strong> of <strong>{meta.total}</strong>
          </p>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" disabled={meta.page <= 1} onClick={() => setParams({ page: meta.page - 1 > 1 ? String(meta.page - 1) : null })}>
              ← Previous
            </button>
            <span className="tabular-nums">
              Page {meta.page} of {meta.totalPages}
            </span>
            <button type="button" className="btn-secondary" disabled={meta.page >= meta.totalPages} onClick={() => setParams({ page: String(meta.page + 1) })}>
              Next →
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}

function KpiStrip({ summary }: { summary: Summary }) {
  const hours = summary.avgHoursToDecision;
  const tiles = [
    { label: "Needs a decision", value: summary.awaitingDecision, hint: "Open + In Review" },
    { label: "Approved, not completed", value: summary.awaitingCompletion, hint: "Waiting to be closed out" },
    { label: "Refunds to issue", value: formatMoney(summary.refundsToIssue), hint: "Approved refunds" },
    {
      label: "Avg. time to decision",
      value: hours === null ? "—" : hours >= 48 ? `${(hours / 24).toFixed(1)} days` : `${hours} h`,
      hint: "Raised → approved/rejected",
    },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="card px-4 py-3">
          <dt className="text-xs font-medium text-slate-500">{t.label}</dt>
          <dd className="mt-1 text-xl font-semibold tracking-tight tabular-nums">{t.value}</dd>
          <dd className="text-xs text-slate-400">{t.hint}</dd>
        </div>
      ))}
    </dl>
  );
}

function ResultsTable({ rows }: { rows: ReturnRequest[] }) {
  const router = useRouter();
  return (
    <table className="hidden w-full text-left text-sm md:table">
      <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium tracking-wide text-slate-500 uppercase">
        <tr>
          <th className="px-4 py-3">Reference</th>
          <th className="px-4 py-3">Status</th>
          <th className="px-4 py-3">Customer</th>
          <th className="px-4 py-3">Order · Item</th>
          <th className="px-4 py-3">Reason</th>
          <th className="px-4 py-3 text-right">Raised</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => (
          <tr key={r.reference} onClick={() => router.push(`/returns/${r.reference}`)} className="cursor-pointer hover:bg-slate-50">
            <td className="px-4 py-3">
              <Link href={`/returns/${r.reference}`} onClick={(e) => e.stopPropagation()} className="font-mono font-medium text-indigo-700 hover:underline">
                {r.reference}
              </Link>
            </td>
            <td className="px-4 py-3">
              <StatusBadge status={r.status} />
            </td>
            <td className="px-4 py-3">
              <div className="font-medium">{r.customerName}</div>
              <div className="text-xs text-slate-500">{r.customerEmail}</div>
            </td>
            <td className="px-4 py-3">
              <div className="font-mono text-xs text-slate-600">{r.orderNumber}</div>
              <div className="max-w-56 truncate" title={r.itemName}>
                {r.itemName} <span className="text-slate-500">× {r.quantity}</span>
              </div>
            </td>
            <td className="px-4 py-3 text-slate-700">{REASON_LABELS[r.reason]}</td>
            <td className="px-4 py-3 text-right whitespace-nowrap text-slate-500">{formatDate(r.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ResultsCards({ rows }: { rows: ReturnRequest[] }) {
  return (
    <ul className="divide-y divide-slate-100 md:hidden">
      {rows.map((r) => (
        <li key={r.reference}>
          <Link href={`/returns/${r.reference}`} className="block space-y-1.5 px-4 py-3 active:bg-slate-50">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-sm font-medium text-indigo-700">{r.reference}</span>
              <StatusBadge status={r.status} />
            </div>
            <div className="text-sm font-medium">{r.customerName}</div>
            <div className="truncate text-sm text-slate-600">
              {r.itemName} × {r.quantity} · <span className="font-mono text-xs">{r.orderNumber}</span>
            </div>
            <div className="flex justify-between text-xs text-slate-500">
              <span>{REASON_LABELS[r.reason]}</span>
              <span>{formatDate(r.createdAt)}</span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
