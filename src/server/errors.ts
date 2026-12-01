// Every refusal the API can make, in one place. The `code` is the stable,
// machine-readable part; `message` is for humans; `details` carries whatever
// a client needs to act on the error (offending fields, allowed moves...).

export type ErrorCode =
  | "MALFORMED_JSON"
  | "INVALID_QUERY"
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "INVALID_TRANSITION"
  | "REQUEST_LOCKED"
  | "NOT_REMOVABLE"
  | "DUPLICATE_LIVE_REQUEST"
  | "CONSTRAINT_VIOLATION"
  | "METHOD_NOT_ALLOWED"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const notFound = (reference: string) =>
  new ApiError(404, "NOT_FOUND", `Return request ${reference} does not exist`);
