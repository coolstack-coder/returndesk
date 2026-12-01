import { createNoteSchema } from "@/lib/domain/schemas";
import { ok, readJson, route } from "@/server/http";
import { addNote } from "@/server/returns-service";

// POST /api/returns/RD-10001/notes  { "author": "Priya", "body": "Called the customer." }
// Notes are append-only: there is deliberately no PATCH or DELETE here.
export const POST = route<{ reference: string }>(async (req, { reference }) =>
  ok(await addNote(reference, await readJson(req, createNoteSchema)), { status: 201 }),
);
