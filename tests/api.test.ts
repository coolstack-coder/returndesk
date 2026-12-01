// Integration tests for the API, run against a real Postgres.
// They call the route handlers directly with Request objects, so they test
// exactly what an HTTP client gets back: status codes and JSON bodies.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../db/migrate";
import { seed } from "../db/seed";
import { getPool } from "@/server/db";
import * as collection from "@/app/api/returns/route";
import * as item from "@/app/api/returns/[reference]/route";
import * as transitions from "@/app/api/returns/[reference]/transitions/route";
import * as notes from "@/app/api/returns/[reference]/notes/route";
import * as summary from "@/app/api/returns/summary/route";

const BASE = "http://test.local/api/returns";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(
  handler: (req: Request, ctx: { params: Promise<any> }) => Promise<Response>, // eslint-disable-line @typescript-eslint/no-explicit-any
  { url = BASE, method = "GET", body, params = {} }: { url?: string; method?: string; body?: unknown; params?: object },
) {
  const req = new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const res = await handler(req, { params: Promise.resolve(params) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}

const validRequest = (overrides: Json = {}) => ({
  customerName: "Test Customer",
  customerEmail: "test@example.com",
  customerPhone: "+91 98765 43210",
  orderNumber: `ORD-T${Math.random().toString(36).slice(2, 8)}`,
  itemSku: "SKU-1",
  itemName: "Test Item",
  quantity: 1,
  reason: "damaged",
  ...overrides,
});

const create = (overrides: Json = {}) => call(collection.POST, { method: "POST", body: validRequest(overrides) });
const move = (reference: string, body: Json) =>
  call(transitions.POST, { method: "POST", body, params: { reference } });
const approveAsRefund = (reference: string) => move(reference, { to: "approved", resolution: "refund", refundAmount: "100.00" });

beforeAll(async () => {
  await migrate(process.env.DATABASE_URL!, { log: false });
});

beforeEach(async () => {
  await getPool().query("TRUNCATE return_status_events, return_notes, return_requests RESTART IDENTITY");
});

afterAll(async () => {
  await getPool().end();
});

describe("raising a request", () => {
  it("creates a request with a generated reference and an open status", async () => {
    const res = await create({ reference: undefined });
    expect(res.status).toBe(201);
    expect(res.body.data.reference).toMatch(/^RD-\d+$/);
    expect(res.body.data.status).toBe("open");
    expect(res.body.data.history).toHaveLength(1);
  });

  it("rejects a client-supplied reference (unknown fields are refused)", async () => {
    const res = await create({ reference: "RD-1" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });

  it("reports every invalid field in a consistent shape", async () => {
    const res = await create({ customerEmail: "nope", quantity: 0, reason: "bored" });
    expect(res.status).toBe(422);
    const fields = res.body.error.details.fields.map((f: Json) => f.field);
    expect(fields).toEqual(expect.arrayContaining(["customerEmail", "quantity", "reason"]));
  });

  it("answers malformed JSON with 400, not 500", async () => {
    const res = await call(collection.POST, { method: "POST", body: "{not json" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MALFORMED_JSON");
  });
});

describe("rule 1: status flow", () => {
  it("walks the happy path open → in_review → approved → completed", async () => {
    const { reference } = (await create()).body.data;
    expect((await move(reference, { to: "in_review" })).status).toBe(200);
    expect((await approveAsRefund(reference)).status).toBe(200);
    const done = await move(reference, { to: "completed" });
    expect(done.status).toBe(200);
    expect(done.body.data.history.map((h: Json) => h.to)).toEqual(["open", "in_review", "approved", "completed"]);
  });

  it("refuses open → completed with 409 and lists the legal moves", async () => {
    const { reference } = (await create()).body.data;
    const res = await move(reference, { to: "completed" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INVALID_TRANSITION");
    expect(res.body.error.details.allowed).toEqual(["in_review"]);
  });

  it("treats rejected and completed as final", async () => {
    const { reference } = (await create()).body.data;
    await move(reference, { to: "in_review" });
    await move(reference, { to: "rejected" });
    for (const to of ["open", "in_review", "approved", "completed"]) {
      const res = await move(reference, { to, ...(to === "approved" ? { resolution: "replacement" } : {}) });
      expect(res.status).toBe(409);
    }
  });

  it("refuses an unknown status with 422", async () => {
    const { reference } = (await create()).body.data;
    expect((await move(reference, { to: "shipped" })).status).toBe(422);
  });
});

describe("rule 2: approval needs a resolution", () => {
  let reference: string;
  beforeEach(async () => {
    reference = (await create()).body.data.reference;
    await move(reference, { to: "in_review" });
  });

  it("refuses approval without a resolution", async () => {
    const res = await move(reference, { to: "approved" });
    expect(res.status).toBe(422);
    expect(res.body.error.details.fields[0].field).toBe("resolution");
  });

  it("refuses a refund without a positive amount", async () => {
    expect((await move(reference, { to: "approved", resolution: "refund" })).status).toBe(422);
    expect((await move(reference, { to: "approved", resolution: "refund", refundAmount: "0" })).status).toBe(422);
    expect((await move(reference, { to: "approved", resolution: "refund", refundAmount: -5 })).status).toBe(422);
  });

  it("refuses an amount on a non-refund resolution", async () => {
    const res = await move(reference, { to: "approved", resolution: "store_credit", refundAmount: "10" });
    expect(res.status).toBe(422);
    expect(res.body.error.details.fields[0].field).toBe("refundAmount");
  });

  it("stores the resolution and exact amount on a valid approval", async () => {
    const res = await move(reference, { to: "approved", resolution: "refund", refundAmount: 1499.5 });
    expect(res.status).toBe(200);
    expect(res.body.data.resolution).toBe("refund");
    expect(res.body.data.refundAmount).toBe("1499.50");
  });

  it("approves a replacement with no amount", async () => {
    const res = await move(reference, { to: "approved", resolution: "replacement" });
    expect(res.status).toBe(200);
    expect(res.body.data.refundAmount).toBeNull();
  });
});

describe("rule 3: one live request per order item", () => {
  it("refuses a second live request and points at the existing one", async () => {
    const first = (await create({ orderNumber: "ORD-1", itemSku: "SKU-A" })).body.data;
    const res = await create({ orderNumber: "ord-1", itemSku: "sku-a" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("DUPLICATE_LIVE_REQUEST");
    expect(res.body.error.details.existingReference).toBe(first.reference);
  });

  it("allows a different item on the same order", async () => {
    await create({ orderNumber: "ORD-1", itemSku: "SKU-A" });
    expect((await create({ orderNumber: "ORD-1", itemSku: "SKU-B" })).status).toBe(201);
  });

  it("allows a new request once the earlier one is rejected or completed", async () => {
    const { reference } = (await create({ orderNumber: "ORD-2", itemSku: "SKU-A" })).body.data;
    await move(reference, { to: "in_review" });
    await move(reference, { to: "rejected" });
    expect((await create({ orderNumber: "ORD-2", itemSku: "SKU-A" })).status).toBe(201);
  });

  it("also refuses an edit that would create a duplicate", async () => {
    await create({ orderNumber: "ORD-3", itemSku: "SKU-A" });
    const other = (await create({ orderNumber: "ORD-3", itemSku: "SKU-B" })).body.data;
    const res = await call(item.PATCH, { method: "PATCH", body: { itemSku: "SKU-A" }, params: { reference: other.reference } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("DUPLICATE_LIVE_REQUEST");
  });

  it("holds under concurrency: only one of two simultaneous creates wins", async () => {
    const results = await Promise.all([
      create({ orderNumber: "ORD-RACE", itemSku: "SKU-A" }),
      create({ orderNumber: "ORD-RACE", itemSku: "SKU-A" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe("rule 4: locked once decided", () => {
  it("allows correcting details while undecided", async () => {
    const { reference } = (await create()).body.data;
    const res = await call(item.PATCH, { method: "PATCH", body: { quantity: 3 }, params: { reference } });
    expect(res.status).toBe(200);
    expect(res.body.data.quantity).toBe(3);
  });

  it.each(["approved", "rejected", "completed"])("refuses edits once %s, but still accepts notes", async (target) => {
    const { reference } = (await create()).body.data;
    await move(reference, { to: "in_review" });
    if (target === "rejected") await move(reference, { to: "rejected" });
    else await approveAsRefund(reference);
    if (target === "completed") await move(reference, { to: "completed" });

    const edit = await call(item.PATCH, { method: "PATCH", body: { customerName: "Someone Else" }, params: { reference } });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe("REQUEST_LOCKED");

    const note = await call(notes.POST, { method: "POST", body: { author: "Agent", body: "Still talking to them" }, params: { reference } });
    expect(note.status).toBe(201);
  });
});

describe("rule 5: removal", () => {
  it("soft deletes an open request: gone from the API, still in the database", async () => {
    const { reference } = (await create()).body.data;
    expect((await call(item.DELETE, { method: "DELETE", params: { reference } })).status).toBe(204);
    expect((await call(item.GET, { params: { reference } })).status).toBe(404);
    const list = await call(collection.GET, { url: `${BASE}?q=${reference}` });
    expect(list.body.data).toHaveLength(0);
    const { rows } = await getPool().query("SELECT deleted_at FROM return_requests WHERE reference = $1", [reference]);
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it.each(["in_review", "approved", "completed"])("refuses to remove a request that is %s", async (target) => {
    const { reference } = (await create()).body.data;
    await move(reference, { to: "in_review" });
    if (target !== "in_review") await approveAsRefund(reference);
    if (target === "completed") await move(reference, { to: "completed" });
    const res = await call(item.DELETE, { method: "DELETE", params: { reference } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_REMOVABLE");
  });

  it("frees the order item for a new request once removed", async () => {
    const { reference } = (await create({ orderNumber: "ORD-9", itemSku: "SKU-A" })).body.data;
    await call(item.DELETE, { method: "DELETE", params: { reference } });
    expect((await create({ orderNumber: "ORD-9", itemSku: "SKU-A" })).status).toBe(201);
  });

  it("the database itself refuses a hard delete", async () => {
    const { reference } = (await create()).body.data;
    await expect(getPool().query("DELETE FROM return_requests WHERE reference = $1", [reference])).rejects.toThrow(
      /append-only/,
    );
  });
});

describe("notes", () => {
  it("returns notes in the order they were written", async () => {
    const { reference } = (await create()).body.data;
    for (const body of ["first", "second", "third"]) {
      await call(notes.POST, { method: "POST", body: { author: "Agent", body }, params: { reference } });
    }
    const res = await call(item.GET, { params: { reference } });
    expect(res.body.data.notes.map((n: Json) => n.body)).toEqual(["first", "second", "third"]);
  });

  it("cannot be edited or deleted, even directly in SQL", async () => {
    const { reference } = (await create()).body.data;
    await call(notes.POST, { method: "POST", body: { author: "Agent", body: "original" }, params: { reference } });
    await expect(getPool().query("UPDATE return_notes SET body = 'changed'")).rejects.toThrow(/append-only/);
    await expect(getPool().query("DELETE FROM return_notes")).rejects.toThrow(/append-only/);
  });
});

describe("finding requests", () => {
  beforeEach(async () => {
    await seed(process.env.DATABASE_URL!, { log: false });
  });

  it("pages on the server and reports totals", async () => {
    const res = await call(collection.GET, { url: `${BASE}?pageSize=10&page=2` });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(10);
    expect(res.body.meta).toMatchObject({ page: 2, pageSize: 10, total: 37, totalPages: 4 });
  });

  it("combines search, filters and sort", async () => {
    const res = await call(collection.GET, {
      url: `${BASE}?q=example.com&status=open,in_review&reason=damaged&sort=customerName&order=asc`,
    });
    expect(res.status).toBe(200);
    const rows = res.body.data as Json[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(["open", "in_review"]).toContain(r.status);
      expect(r.reason).toBe("damaged");
    }
    const names = rows.map((r) => r.customerName.toLowerCase());
    expect(names).toEqual([...names].sort());
  });

  it("finds a request by reference, order number or customer", async () => {
    const all = (await call(collection.GET, { url: `${BASE}?pageSize=1` })).body.data[0];
    for (const q of [all.reference, all.orderNumber, all.customerName.split(" ")[0]]) {
      const res = await call(collection.GET, { url: `${BASE}?q=${encodeURIComponent(q)}` });
      expect(res.body.data.map((r: Json) => r.reference)).toContain(all.reference);
    }
  });

  it("treats % and _ in search as literal characters", async () => {
    const res = await call(collection.GET, { url: `${BASE}?q=${encodeURIComponent("%")}` });
    expect(res.body.data).toHaveLength(0);
  });

  it("rejects unknown filter values with 400", async () => {
    const res = await call(collection.GET, { url: `${BASE}?status=lost` });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QUERY");
  });

  it("never lists removed requests", async () => {
    const res = await call(collection.GET, { url: `${BASE}?q=ORD-239999` });
    expect(res.body.data).toHaveLength(0);
  });
});

describe("summary", () => {
  beforeEach(async () => {
    await seed(process.env.DATABASE_URL!, { log: false });
  });

  it("counts every status and agrees with the list", async () => {
    const res = await call(summary.GET, { url: `${BASE}/summary` });
    expect(res.status).toBe(200);
    const counts = res.body.data.byStatus as Record<string, number>;
    expect(Object.keys(counts).sort()).toEqual(["approved", "completed", "in_review", "open", "rejected"]);
    for (const [status, n] of Object.entries(counts)) {
      const list = await call(collection.GET, { url: `${BASE}?status=${status}&pageSize=1` });
      expect(list.body.meta.total).toBe(n);
    }
  });

  it("follows the search and reason filters", async () => {
    const all = await call(summary.GET, { url: `${BASE}/summary` });
    const damaged = await call(summary.GET, { url: `${BASE}/summary?reason=damaged` });
    const sum = (r: Json) => Object.values(r.body.data.byStatus as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(sum(damaged)).toBeLessThan(sum(all));
    const list = await call(collection.GET, { url: `${BASE}?reason=damaged&pageSize=1` });
    expect(sum(damaged)).toBe(list.body.meta.total);
  });

  it("reports approved refunds still to be issued", async () => {
    const res = await call(summary.GET, { url: `${BASE}/summary` });
    expect(Number(res.body.data.refundsToIssue)).toBeGreaterThan(0);
    expect(res.body.data.awaitingDecision).toBe(res.body.data.byStatus.open + res.body.data.byStatus.in_review);
  });
});
