// The API's response shapes, as seen by the browser. Types only, so the
// server module is never bundled into client code.
import type { getReturn, getSummary, ReturnRequest } from "@/server/returns-service";

export type { ReturnRequest };
export type ReturnDetail = Awaited<ReturnType<typeof getReturn>>;
export type Note = ReturnDetail["notes"][number];
export type ListMeta = { page: number; pageSize: number; total: number; totalPages: number };
export type Summary = Awaited<ReturnType<typeof getSummary>>;
