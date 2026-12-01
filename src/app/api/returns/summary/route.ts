import { summaryQuerySchema } from "@/lib/domain/schemas";
import { ok, readQuery, route } from "@/server/http";
import { getSummary } from "@/server/returns-service";

export const dynamic = "force-dynamic";

// GET /api/returns/summary?q=&reason=
// Status counts for the current search (to label the status filters) plus
// desk-wide KPIs. A static segment, so it never collides with :reference.
export const GET = route(async (req) => ok(await getSummary(readQuery(req, summaryQuerySchema))));
