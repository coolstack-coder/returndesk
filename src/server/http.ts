import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { ApiError } from "./errors";

// Postgres error codes we know how to explain. Anything mapped here is a
// refusal the database made on our behalf, not a crash, so it must never
// surface as a 500.
const PG_CHECK_VIOLATION = "23514";
const PG_INVALID_TEXT = "22P02";

type ErrorBody = { error: { code: string; message: string; details?: Record<string, unknown> } };

export function errorResponse(err: ApiError) {
  const body: ErrorBody = { error: { code: err.code, message: err.message } };
  if (err.details) body.error.details = err.details;
  return NextResponse.json(body, { status: err.status });
}

function fieldIssues(err: ZodError) {
  return err.issues.map((i) => ({ field: i.path.join(".") || null, message: i.message }));
}

function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) {
    return new ApiError(422, "VALIDATION_FAILED", err.issues[0]?.message ?? "Invalid input", {
      fields: fieldIssues(err),
    });
  }
  const pgCode = (err as { code?: unknown })?.code;
  if (pgCode === PG_CHECK_VIOLATION || pgCode === PG_INVALID_TEXT) {
    // Our validation should have caught this first; if it didn't, the
    // database constraint is the last line of defence and still deserves
    // an honest 422 rather than a 500.
    return new ApiError(422, "CONSTRAINT_VIOLATION", "The data breaks a database constraint", {
      constraint: (err as { constraint?: string }).constraint ?? null,
    });
  }
  console.error("Unhandled API error", err);
  return new ApiError(500, "INTERNAL_ERROR", "Something went wrong on our side. Please try again.");
}

type RouteContext<P> = { params: Promise<P> };

// Wraps a route handler so every failure leaves as the same JSON shape with
// an honest status code.
export function route<P = Record<string, never>>(
  fn: (req: Request, params: P) => Promise<Response>,
) {
  return async (req: Request, ctx: RouteContext<P>) => {
    try {
      return await fn(req, await ctx.params);
    } catch (err) {
      return errorResponse(toApiError(err));
    }
  };
}

export async function readJson<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "MALFORMED_JSON", "Request body must be valid JSON");
  }
  return schema.parse(raw);
}

export function readQuery<T>(req: Request, schema: ZodType<T>): T {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw new ApiError(400, "INVALID_QUERY", parsed.error.issues[0]?.message ?? "Invalid query", {
      fields: fieldIssues(parsed.error),
    });
  }
  return parsed.data;
}

export const ok = (data: unknown, init?: { status?: number; meta?: unknown; headers?: HeadersInit }) =>
  NextResponse.json(init?.meta === undefined ? { data } : { data, meta: init.meta }, {
    status: init?.status ?? 200,
    headers: init?.headers,
  });

// Next answers unsupported methods with an empty 405; we answer with the
// same JSON error shape as everything else, plus the Allow header.
export const methodNotAllowed = (allow: string) => (req: Request) =>
  NextResponse.json(
    { error: { code: "METHOD_NOT_ALLOWED", message: `${req.method} is not supported here. Allowed: ${allow}` } },
    { status: 405, headers: { Allow: allow } },
  );
