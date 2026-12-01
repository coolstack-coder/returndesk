"use client";

import Link from "next/link";
import { useState } from "react";
import { REASON_LABELS, REASONS } from "@/lib/domain/returns";
import { createReturnSchema } from "@/lib/domain/schemas";
import { ApiClientError } from "@/lib/client/api";
import type { ReturnRequest } from "@/lib/client/types";
import { ErrorBanner, Spinner } from "./feedback";

export type ReturnFormValues = {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  orderNumber: string;
  itemSku: string;
  itemName: string;
  quantity: string;
  reason: string;
};

export const emptyForm: ReturnFormValues = {
  customerName: "",
  customerEmail: "",
  customerPhone: "",
  orderNumber: "",
  itemSku: "",
  itemName: "",
  quantity: "1",
  reason: "",
};

export const formFromRequest = (r: ReturnRequest): ReturnFormValues => ({
  customerName: r.customerName,
  customerEmail: r.customerEmail,
  customerPhone: r.customerPhone ?? "",
  orderNumber: r.orderNumber,
  itemSku: r.itemSku,
  itemName: r.itemName,
  quantity: String(r.quantity),
  reason: r.reason,
});

type Props = {
  initial: ReturnFormValues;
  submitLabel: string;
  onSubmit: (values: ReturnFormValues) => Promise<void>;
  onCancel?: () => void;
};

// Used both to raise a request and to correct one. Runs the same zod schema
// as the server for instant feedback; the server's answer always wins.
export function ReturnForm({ initial, submitLabel, onSubmit, onCancel }: Props) {
  const [values, setValues] = useState(initial);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);

  const set = (key: keyof ReturnFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    setFieldErrors((f) => ({ ...f, [key]: "" }));
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const check = createReturnSchema.safeParse(values);
    if (!check.success) {
      const errs: Record<string, string> = {};
      for (const issue of check.error.issues) {
        const key = String(issue.path[0]);
        errs[key] ??= issue.message;
      }
      setFieldErrors(errs);
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(values);
    } catch (err) {
      if (err instanceof ApiClientError) setFieldErrors(err.fieldErrors);
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  const existing =
    error instanceof ApiClientError && error.code === "DUPLICATE_LIVE_REQUEST"
      ? (error.details?.existingReference as string | null)
      : null;

  const input = (key: keyof ReturnFormValues, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <input
        value={values[key]}
        onChange={set(key)}
        aria-invalid={Boolean(fieldErrors[key])}
        aria-describedby={fieldErrors[key] ? `${key}-error` : undefined}
        className="field"
        {...props}
      />
      {fieldErrors[key] && (
        <span id={`${key}-error`} className="mt-1 block text-xs text-rose-600">
          {fieldErrors[key]}
        </span>
      )}
    </label>
  );

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      {error != null && (
        <div className="space-y-2">
          <ErrorBanner error={error} onDismiss={() => setError(null)} />
          {existing && (
            <Link href={`/returns/${existing}`} className="inline-block text-sm font-medium text-indigo-600 hover:text-indigo-800">
              Open {existing} →
            </Link>
          )}
        </div>
      )}

      <fieldset className="space-y-4">
        <legend className="mb-2 text-sm font-semibold tracking-wide text-slate-500 uppercase">Customer</legend>
        {input("customerName", "Full name", { autoComplete: "off", placeholder: "Aarav Sharma" })}
        <div className="grid gap-4 sm:grid-cols-2">
          {input("customerEmail", "Email", { type: "email", placeholder: "aarav@example.com" })}
          {input("customerPhone", "Phone (optional)", { type: "tel", placeholder: "+91 98200 11223" })}
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="mb-2 text-sm font-semibold tracking-wide text-slate-500 uppercase">Order &amp; item</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          {input("orderNumber", "Order number", { placeholder: "ORD-240101" })}
          {input("itemSku", "Item SKU", { placeholder: "CUSH-ORTHO-01" })}
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
          {input("itemName", "Item name", { placeholder: "Orthopedic Seat Cushion" })}
          {input("quantity", "Units", { type: "number", min: 1, max: 1000, inputMode: "numeric" })}
        </div>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">Reason for return</span>
          <select value={values.reason} onChange={set("reason")} aria-invalid={Boolean(fieldErrors.reason)} className="field">
            <option value="" disabled>
              Choose a reason…
            </option>
            {REASONS.map((r) => (
              <option key={r} value={r}>
                {REASON_LABELS[r]}
              </option>
            ))}
          </select>
          {fieldErrors.reason && <span className="mt-1 block text-xs text-rose-600">{fieldErrors.reason}</span>}
        </label>
      </fieldset>

      <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn-secondary" disabled={submitting}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn-primary" disabled={submitting}>
          {submitting && <Spinner />}
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
