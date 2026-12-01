// Input validation, written once and used by both the API and the forms.
// The server is the authority; the browser runs the same checks only so the
// agent gets instant feedback instead of a round trip.

import { z } from "zod";
import { REASONS, RESOLUTIONS, STATUSES } from "./returns";

const trimmed = (label: string, max: number) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

// Money travels as a decimal string ("49.90") so it never passes through a
// float. Numbers are accepted for convenience and normalised.
export const moneySchema = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === "number" ? String(v) : v.trim()))
  .refine((v) => /^\d{1,8}(\.\d{1,2})?$/.test(v), "Refund amount must be a positive amount with at most 2 decimals")
  .refine((v) => Number(v) > 0, "Refund amount must be greater than zero");

const requestFields = {
  customerName: trimmed("Customer name", 120),
  customerEmail: z.string().trim().pipe(z.email("Enter a valid email address")),
  customerPhone: z
    .string()
    .trim()
    .regex(/^\+?[0-9\s-]{6,20}$/, "Phone must be 6–20 digits, optionally starting with +")
    .nullish()
    .or(z.literal("").transform(() => null)),
  orderNumber: trimmed("Order number", 40),
  itemSku: trimmed("Item SKU", 40),
  itemName: trimmed("Item name", 200),
  quantity: z.coerce
    .number({ error: "Quantity must be a number" })
    .int("Quantity must be a whole number")
    .min(1, "Quantity must be at least 1")
    .max(1000, "Quantity must be at most 1000"),
  reason: z.enum(REASONS, { error: `Reason must be one of: ${REASONS.join(", ")}` }),
};

export const createReturnSchema = z.strictObject(requestFields);
export type CreateReturnInput = z.infer<typeof createReturnSchema>;

// Correcting details: any subset of the same fields, but at least one.
export const updateReturnSchema = z
  .strictObject(requestFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");
export type UpdateReturnInput = z.infer<typeof updateReturnSchema>;

// Rule 2 lives here: approval needs a resolution, a refund needs a positive
// amount, and nothing else may carry an amount.
export const transitionSchema = z
  .strictObject({
    to: z.enum(STATUSES, { error: `"to" must be one of: ${STATUSES.join(", ")}` }),
    resolution: z.enum(RESOLUTIONS, { error: `Resolution must be one of: ${RESOLUTIONS.join(", ")}` }).optional(),
    refundAmount: moneySchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.to !== "approved") {
      if (v.resolution !== undefined) {
        ctx.addIssue({ code: "custom", path: ["resolution"], message: "A resolution can only be set when approving" });
      }
      if (v.refundAmount !== undefined) {
        ctx.addIssue({ code: "custom", path: ["refundAmount"], message: "A refund amount can only be set when approving" });
      }
      return;
    }
    if (!v.resolution) {
      ctx.addIssue({
        code: "custom",
        path: ["resolution"],
        message: "Approval needs a resolution: refund, replacement or store credit",
      });
      return;
    }
    if (v.resolution === "refund" && v.refundAmount === undefined) {
      ctx.addIssue({ code: "custom", path: ["refundAmount"], message: "A refund needs a refund amount greater than zero" });
    }
    if (v.resolution !== "refund" && v.refundAmount !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["refundAmount"],
        message: "A refund amount can only be recorded when the resolution is a refund",
      });
    }
  });
export type TransitionInput = z.infer<typeof transitionSchema>;

export const createNoteSchema = z.strictObject({
  author: trimmed("Author", 80),
  body: trimmed("Note", 4000),
});
export type CreateNoteInput = z.infer<typeof createNoteSchema>;

// Listing: everything the agent can do to narrow the desk.
export const SORT_FIELDS = ["createdAt", "updatedAt", "reference", "customerName", "status"] as const;
export type SortField = (typeof SORT_FIELDS)[number];

const csvOf = <T extends readonly [string, ...string[]]>(values: T, label: string) =>
  z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []))
    .pipe(z.array(z.enum(values, { error: `${label} must be any of: ${values.join(", ")}` })));

export const listQuerySchema = z.strictObject({
  q: z.string().trim().max(100, "Search must be at most 100 characters").optional().default(""),
  status: csvOf(STATUSES, "status"),
  reason: csvOf(REASONS, "reason"),
  sort: z.enum(SORT_FIELDS, { error: `sort must be one of: ${SORT_FIELDS.join(", ")}` }).default("createdAt"),
  order: z.enum(["asc", "desc"], { error: "order must be asc or desc" }).default("desc"),
  page: z.coerce.number().int().min(1, "page must be 1 or more").default(1),
  pageSize: z.coerce.number().int().min(1).max(100, "pageSize must be at most 100").default(20),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

// The summary accepts the same search and reason filters as the list.
export const summaryQuerySchema = listQuerySchema.pick({ q: true, reason: true });
