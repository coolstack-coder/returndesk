import { transitionSchema } from "@/lib/domain/schemas";
import { ok, readJson, route } from "@/server/http";
import { transitionReturn } from "@/server/returns-service";

// POST /api/returns/RD-10001/transitions  { "to": "approved", "resolution": "refund", "refundAmount": "499.00" }
//
// Status changes are their own resource rather than a PATCH of `status`:
// a transition has its own rules, its own payload (resolution) and leaves an
// audit event, none of which fit "set this field to that value".
export const POST = route<{ reference: string }>(async (req, { reference }) =>
  ok(await transitionReturn(reference, await readJson(req, transitionSchema))),
);
