"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  isFinal,
  REASON_LABELS,
  RESOLUTION_LABELS,
  RESOLUTIONS,
  STATUS_LABELS,
  TRANSITION_VERBS,
  type Resolution,
  type Status,
} from "@/lib/domain/returns";
import { transitionSchema } from "@/lib/domain/schemas";
import { api, ApiClientError } from "@/lib/client/api";
import { formatDateTime, formatMoney } from "@/lib/client/format";
import type { Note, ReturnDetail } from "@/lib/client/types";
import { EmptyState, ErrorBanner, Spinner } from "./feedback";
import { formFromRequest, ReturnForm, type ReturnFormValues } from "./return-form";
import { StatusBadge } from "./status-badge";

type LoadState = { kind: "loading" } | { kind: "ready"; data: ReturnDetail } | { kind: "error"; error: unknown };

export function ReturnDetailView({ reference }: { reference: string }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const path = `/api/returns/${encodeURIComponent(reference)}`;

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    api<{ data: ReturnDetail }>(path, { signal: controller.signal })
      .then((res) => setState({ kind: "ready", data: res.data }))
      .catch((error) => {
        if ((error as Error).name !== "AbortError") setState({ kind: "error", error });
      });
    return () => controller.abort();
  }, [path, attempt]);

  if (state.kind === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-sm text-slate-500" role="status">
        <Spinner /> Loading {reference}…
      </div>
    );
  }

  if (state.kind === "error") {
    const missing = state.error instanceof ApiClientError && state.error.status === 404;
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <BackLink />
        {missing ? (
          <div className="card">
            <EmptyState title={`${reference} is not on the desk`}>
              It may never have existed, or it was removed from the desk.
            </EmptyState>
          </div>
        ) : (
          <ErrorBanner error={state.error} onRetry={() => setAttempt((a) => a + 1)} />
        )}
      </div>
    );
  }

  return <Loaded data={state.data} path={path} onChange={(data) => setState({ kind: "ready", data })} />;
}

function BackLink() {
  return (
    <Link href="/" className="text-sm text-slate-500 hover:text-slate-800">
      ← Back to the desk
    </Link>
  );
}

function Loaded({ data, path, onChange }: { data: ReturnDetail; path: string; onChange: (d: ReturnDetail) => void }) {
  const [editing, setEditing] = useState(false);

  const saveEdits = async (values: ReturnFormValues) => {
    // Send only what actually changed.
    const before = formFromRequest(data);
    const patch = Object.fromEntries(
      Object.entries(values).filter(([k, v]) => v !== before[k as keyof ReturnFormValues]),
    );
    if (Object.keys(patch).length === 0) {
      setEditing(false);
      return;
    }
    const res = await api<{ data: ReturnDetail }>(path, { method: "PATCH", body: JSON.stringify(patch) });
    onChange(res.data);
    setEditing(false);
  };

  return (
    <div className="space-y-4">
      <BackLink />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="font-mono text-2xl font-semibold tracking-tight">{data.reference}</h1>
        <StatusBadge status={data.status} />
        <p className="w-full text-sm text-slate-500">
          Raised {formatDateTime(data.createdAt)} · Last updated {formatDateTime(data.updatedAt)}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-4">
          <section className="card p-4 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="font-semibold">Request details</h2>
              {data.actions.canEdit && !editing && (
                <button type="button" className="btn-secondary" onClick={() => setEditing(true)}>
                  Edit details
                </button>
              )}
            </div>
            {editing ? (
              <ReturnForm initial={formFromRequest(data)} submitLabel="Save changes" onSubmit={saveEdits} onCancel={() => setEditing(false)} />
            ) : (
              <DetailsGrid data={data} />
            )}
            {!data.actions.canEdit && (
              <p className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                🔒 Customer and item details are locked because this request is {STATUS_LABELS[data.status]}. Notes can still be added.
              </p>
            )}
          </section>

          <Activity data={data} path={path} onChange={onChange} />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <Actions data={data} path={path} onChange={onChange} />
        </aside>
      </div>
    </div>
  );
}

function DetailsGrid({ data }: { data: ReturnDetail }) {
  const item = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className="mt-0.5 text-sm break-words">{value}</dd>
    </div>
  );
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      {item("Customer", data.customerName)}
      {item(
        "Contact",
        <>
          <a href={`mailto:${data.customerEmail}`} className="text-indigo-700 hover:underline">
            {data.customerEmail}
          </a>
          {data.customerPhone && <div className="text-slate-600">{data.customerPhone}</div>}
        </>,
      )}
      {item("Order", <span className="font-mono">{data.orderNumber}</span>)}
      {item(
        "Item",
        <>
          {data.itemName} <span className="text-slate-500">× {data.quantity}</span>
          <div className="font-mono text-xs text-slate-500">{data.itemSku}</div>
        </>,
      )}
      {item("Reason", REASON_LABELS[data.reason])}
      {data.resolution &&
        item(
          "Resolution",
          <>
            {RESOLUTION_LABELS[data.resolution]}
            {data.refundAmount && <span className="font-medium"> · {formatMoney(data.refundAmount)}</span>}
          </>,
        )}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// Actions: only what the server says is legal right now.
// ---------------------------------------------------------------------------

function Actions({ data, path, onChange }: { data: ReturnDetail; path: string; onChange: (d: ReturnDetail) => void }) {
  const router = useRouter();
  const [pending, setPending] = useState<Status | "remove" | null>(null);
  const [confirming, setConfirming] = useState<Status | "remove" | null>(null);
  const [error, setError] = useState<unknown>(null);

  const run = async (key: Status | "remove", fn: () => Promise<void>) => {
    setPending(key);
    setError(null);
    try {
      await fn();
      setConfirming(null);
    } catch (err) {
      setError(err);
    } finally {
      setPending(null);
    }
  };

  const transition = (body: object) =>
    api<{ data: ReturnDetail }>(`${path}/transitions`, { method: "POST", body: JSON.stringify(body) }).then((res) =>
      onChange(res.data),
    );

  const remove = () =>
    run("remove", async () => {
      await api(path, { method: "DELETE" });
      router.push(`/?removed=${encodeURIComponent(data.reference)}`);
    });

  const { transitions, canRemove } = data.actions;

  return (
    <section className="card space-y-3 p-4">
      <h2 className="font-semibold">Actions</h2>
      {error != null && <ErrorBanner error={error} onDismiss={() => setError(null)} />}

      {transitions.length === 0 ? (
        <p className="text-sm text-slate-600">
          {STATUS_LABELS[data.status]} is final. The status can no longer change, but notes can still be added.
        </p>
      ) : (
        <div className="space-y-2">
          {transitions.map((to) =>
            to === "approved" ? (
              <ApproveAction key={to} busy={pending === "approved"} onApprove={(body) => run("approved", () => transition(body))} />
            ) : confirming === to ? (
              <ConfirmBox
                key={to}
                message={isFinal(to) ? `${TRANSITION_VERBS[to]}? This is final and cannot be undone.` : `${TRANSITION_VERBS[to]}?`}
                confirmLabel={TRANSITION_VERBS[to]}
                danger={to === "rejected"}
                busy={pending === to}
                onConfirm={() => run(to, () => transition({ to }))}
                onCancel={() => setConfirming(null)}
              />
            ) : (
              <button
                key={to}
                type="button"
                disabled={pending !== null}
                className={`${to === "rejected" ? "btn-danger" : "btn-primary"} w-full`}
                onClick={() => (isFinal(to) ? setConfirming(to) : run(to, () => transition({ to })))}
              >
                {pending === to && <Spinner />}
                {TRANSITION_VERBS[to]}
              </button>
            ),
          )}
        </div>
      )}

      {canRemove && (
        <div className="border-t border-slate-100 pt-3">
          {confirming === "remove" ? (
            <ConfirmBox
              message="Take this request off the desk? It disappears from the list, but the record is kept."
              confirmLabel="Remove"
              danger
              busy={pending === "remove"}
              onConfirm={remove}
              onCancel={() => setConfirming(null)}
            />
          ) : (
            <button type="button" className="btn-danger w-full" disabled={pending !== null} onClick={() => setConfirming("remove")}>
              Remove from desk
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function ConfirmBox(props: {
  message: string;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="text-sm text-slate-700">{props.message}</p>
      <div className="flex gap-2">
        <button type="button" className={`${props.danger ? "btn-danger" : "btn-primary"} flex-1`} disabled={props.busy} onClick={props.onConfirm}>
          {props.busy && <Spinner />}
          {props.confirmLabel}
        </button>
        <button type="button" className="btn-secondary" disabled={props.busy} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function ApproveAction({ busy, onApprove }: { busy: boolean; onApprove: (body: object) => void }) {
  const [open, setOpen] = useState(false);
  const [resolution, setResolution] = useState<Resolution | "">("");
  const [amount, setAmount] = useState("");
  const [issues, setIssues] = useState<Record<string, string>>({});

  if (!open) {
    return (
      <button type="button" className="btn-primary w-full" onClick={() => setOpen(true)}>
        Approve…
      </button>
    );
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      to: "approved",
      ...(resolution && { resolution }),
      ...(resolution === "refund" && amount.trim() && { refundAmount: amount.trim() }),
    };
    // Same rule 2 check the server runs, for instant feedback.
    const check = transitionSchema.safeParse(body);
    if (!check.success) {
      setIssues(Object.fromEntries(check.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setIssues({});
    onApprove(body);
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3" noValidate>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-800">How will the customer be made whole?</legend>
        <div className="space-y-1.5">
          {RESOLUTIONS.map((r) => (
            <label key={r} className="flex cursor-pointer items-center gap-2 rounded-md bg-white px-3 py-2 text-sm ring-1 ring-slate-200 has-checked:ring-2 has-checked:ring-indigo-500">
              <input type="radio" name="resolution" value={r} checked={resolution === r} onChange={() => setResolution(r)} className="accent-indigo-600" />
              {RESOLUTION_LABELS[r]}
            </label>
          ))}
        </div>
        {issues.resolution && <p className="mt-1 text-xs text-rose-600">{issues.resolution}</p>}
      </fieldset>

      {resolution === "refund" && (
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-800">Refund amount (₹)</span>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="1999.00"
            aria-invalid={Boolean(issues.refundAmount)}
            className="field"
          />
          {issues.refundAmount && <p className="mt-1 text-xs text-rose-600">{issues.refundAmount}</p>}
        </label>
      )}

      <div className="flex gap-2">
        <button type="submit" className="btn-primary flex-1" disabled={busy}>
          {busy && <Spinner />}
          Approve
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Activity: notes and status changes on one timeline, oldest first.
// ---------------------------------------------------------------------------

type TimelineEntry =
  | { kind: "note"; at: string; note: Note }
  | { kind: "status"; at: string; from: Status | null; to: Status };

const AUTHOR_KEY = "returndesk.author";

function Activity({ data, path, onChange }: { data: ReturnDetail; path: string; onChange: (d: ReturnDetail) => void }) {
  const entries: TimelineEntry[] = [
    ...data.notes.map((note) => ({ kind: "note" as const, at: note.createdAt, note })),
    ...data.history.map((h) => ({ kind: "status" as const, at: h.at, from: h.from, to: h.to })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const [author, setAuthor] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // Remember who is at the desk between visits. This is a UI preference,
  // not application data, so browser storage is fine here.
  useEffect(() => setAuthor(localStorage.getItem(AUTHOR_KEY) ?? ""), []);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        const res = await api<{ data: Note }>(`${path}/notes`, {
          method: "POST",
          body: JSON.stringify({ author, body }),
        });
        localStorage.setItem(AUTHOR_KEY, author.trim());
        onChange({ ...data, notes: [...data.notes, res.data] });
        setBody("");
      } catch (err) {
        setError(err);
      } finally {
        setBusy(false);
      }
    },
    [author, body, data, onChange, path],
  );

  return (
    <section className="card p-4 sm:p-6">
      <h2 className="mb-4 font-semibold">
        Activity <span className="text-sm font-normal text-slate-500">· {data.notes.length} note{data.notes.length === 1 ? "" : "s"}</span>
      </h2>

      <ol className="relative space-y-4 border-l border-slate-200 pl-5">
        {entries.map((e, i) => (
          <li key={i} className="relative">
            <span
              className={`absolute top-1.5 -left-[25px] h-2.5 w-2.5 rounded-full ring-4 ring-white ${e.kind === "note" ? "bg-indigo-500" : "bg-slate-400"}`}
              aria-hidden
            />
            {e.kind === "note" ? (
              <div>
                <p className="text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{e.note.author}</span> · {formatDateTime(e.at)}
                </p>
                <p className="mt-1 rounded-lg bg-slate-50 px-3 py-2 text-sm whitespace-pre-wrap text-slate-800">{e.note.body}</p>
              </div>
            ) : (
              <p className="text-sm text-slate-600">
                {e.from ? (
                  <>
                    Moved from <strong className="font-medium">{STATUS_LABELS[e.from]}</strong> to{" "}
                    <strong className="font-medium">{STATUS_LABELS[e.to]}</strong>
                  </>
                ) : (
                  <>Request raised</>
                )}
                <span className="text-xs text-slate-500"> · {formatDateTime(e.at)}</span>
              </p>
            )}
          </li>
        ))}
      </ol>

      <form onSubmit={submit} className="mt-6 space-y-2 border-t border-slate-100 pt-4">
        {error != null && <ErrorBanner error={error} onDismiss={() => setError(null)} />}
        <label className="block">
          <span className="sr-only">Note</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="Add a note. Notes are permanent and cannot be edited later."
            className="field resize-y"
          />
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="flex-1">
            <span className="sr-only">Your name</span>
            <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Your name" maxLength={80} className="field" />
          </label>
          <button type="submit" className="btn-primary" disabled={busy || !body.trim() || !author.trim()}>
            {busy && <Spinner />}
            Add note
          </button>
        </div>
      </form>
    </section>
  );
}
