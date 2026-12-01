// Thin fetch wrapper for the browser. Every failure becomes an ApiClientError
// carrying the server's code, message and details, so components can show
// the real reason instead of a generic "something went wrong".

export type FieldIssue = { field: string | null; message: string };

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: { fields?: FieldIssue[]; [key: string]: unknown },
  ) {
    super(message);
    this.name = "ApiClientError";
  }

  /** Field errors keyed by field name, for forms. */
  get fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const f of this.details?.fields ?? []) if (f.field && !out[f.field]) out[f.field] = f.message;
    return out;
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { "content-type": "application/json", ...init.headers },
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiClientError(0, "NETWORK_ERROR", "Could not reach the server. Check your connection and try again.");
  }

  if (res.status === 204) return undefined as T;

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const e = body?.error;
    throw new ApiClientError(
      res.status,
      e?.code ?? "UNKNOWN_ERROR",
      e?.message ?? `The server answered ${res.status} without an explanation.`,
      e?.details,
    );
  }
  return body as T;
}

export const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : "Something unexpected went wrong.";
