import { updateReturnSchema } from "@/lib/domain/schemas";
import { methodNotAllowed, ok, readJson, route } from "@/server/http";
import { getReturn, removeReturn, updateReturn } from "@/server/returns-service";

type Params = { reference: string };

// GET /api/returns/RD-10001 — the full request, its notes and status history.
export const GET = route<Params>(async (_req, { reference }) => ok(await getReturn(reference)));

// PATCH /api/returns/RD-10001 — correct customer/item details while undecided.
export const PATCH = route<Params>(async (req, { reference }) =>
  ok(await updateReturn(reference, await readJson(req, updateReturnSchema))),
);

// DELETE /api/returns/RD-10001 — take it off the desk (soft delete).
export const DELETE = route<Params>(async (_req, { reference }) => {
  await removeReturn(reference);
  return new Response(null, { status: 204 });
});

export const PUT = methodNotAllowed("GET, PATCH, DELETE");
export const POST = PUT;
