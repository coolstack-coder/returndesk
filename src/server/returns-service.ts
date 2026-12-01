import type { PoolClient } from "pg";
import {
  allowedTransitions,
  canTransition,
  isLocked,
  isRemovable,
  STATUS_LABELS,
  STATUSES,
  type Reason,
  type Resolution,
  type Status,
} from "@/lib/domain/returns";
import type {
  CreateNoteInput,
  CreateReturnInput,
  ListQuery,
  SortField,
  TransitionInput,
  UpdateReturnInput,
} from "@/lib/domain/schemas";
import { getPool, withTransaction, type Queryable } from "./db";
import { ApiError, notFound } from "./errors";

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

type ReturnRow = {
  id: string;
  reference: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  order_number: string;
  item_sku: string;
  item_name: string;
  quantity: number;
  reason: Reason;
  status: Status;
  resolution: Resolution | null;
  refund_amount: string | null;
  created_at: Date;
  updated_at: Date;
  decided_at: Date | null;
};

const RETURN_COLUMNS = `
  r.id, r.reference, r.customer_name, r.customer_email, r.customer_phone,
  r.order_number, r.item_sku, r.item_name, r.quantity, r.reason, r.status,
  r.resolution, r.refund_amount, r.created_at, r.updated_at, r.decided_at`;

// The internal numeric id never leaves the server; the reference is the
// public identifier everywhere (URLs, API, UI).
function toReturn(row: ReturnRow) {
  return {
    reference: row.reference,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
    orderNumber: row.order_number,
    itemSku: row.item_sku,
    itemName: row.item_name,
    quantity: row.quantity,
    reason: row.reason,
    status: row.status,
    resolution: row.resolution,
    refundAmount: row.refund_amount,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    decidedAt: row.decided_at?.toISOString() ?? null,
    // What the caller may legally do next, computed by the same rules the
    // API enforces. The UI renders actions from this and nothing else.
    actions: {
      transitions: allowedTransitions(row.status),
      canEdit: !isLocked(row.status),
      canRemove: isRemovable(row.status),
    },
  };
}
export type ReturnRequest = ReturnType<typeof toReturn>;

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

// Whitelisted ORDER BY targets: user input never reaches the SQL text.
const SORT_SQL: Record<SortField, string> = {
  createdAt: "r.created_at",
  updatedAt: "r.updated_at",
  reference: "r.id", // references are issued from a sequence, so id order == reference order
  customerName: "lower(r.customer_name)",
  status: "r.status", // enum order follows the lifecycle
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// Builds the WHERE clause shared by the list and the summary, so "what
// matches the current filters" is defined in exactly one place.
function buildFilters(query: Pick<ListQuery, "q" | "status" | "reason">) {
  const where = ["r.deleted_at IS NULL"];
  const params: unknown[] = [];
  const param = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (query.q) {
    // Matches the expression of the trigram index, so Postgres can use it.
    where.push(
      `(r.reference || ' ' || r.order_number || ' ' || r.customer_name || ' ' || r.customer_email) ILIKE ${param(
        `%${escapeLike(query.q)}%`,
      )}`,
    );
  }
  if (query.status.length) where.push(`r.status = ANY(${param(query.status)}::return_status[])`);
  if (query.reason.length) where.push(`r.reason = ANY(${param(query.reason)}::return_reason[])`);

  return { whereSql: where.join(" AND "), params, param };
}

export async function listReturns(query: ListQuery) {
  const { whereSql, params, param } = buildFilters(query);
  const dir = query.order === "asc" ? "ASC" : "DESC";
  const filterParams = [...params];
  const limit = param(query.pageSize);
  const offset = param((query.page - 1) * query.pageSize);

  const pool = getPool();
  const [rows, count] = await Promise.all([
    pool.query<ReturnRow>(
      `SELECT ${RETURN_COLUMNS}
         FROM return_requests r
        WHERE ${whereSql}
        ORDER BY ${SORT_SQL[query.sort]} ${dir}, r.id ${dir}
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    ),
    pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM return_requests r WHERE ${whereSql}`,
      filterParams,
    ),
  ]);

  const total = count.rows[0].total;
  return {
    items: rows.rows.map(toReturn),
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

// ---------------------------------------------------------------------------
// Summary: the numbers a desk lead wants at a glance
// ---------------------------------------------------------------------------

export async function getSummary(query: Pick<ListQuery, "q" | "reason">) {
  // Status counts follow the search and reason filters but ignore the status
  // filter, so each status chip can show how many results it would give.
  const { whereSql, params } = buildFilters({ ...query, status: [] });
  const pool = getPool();
  const [counts, kpis] = await Promise.all([
    pool.query<{ status: Status; n: number }>(
      `SELECT r.status, count(*)::int AS n FROM return_requests r WHERE ${whereSql} GROUP BY r.status`,
      params,
    ),
    // Desk-wide health, independent of filters.
    pool.query<{
      awaiting_decision: number;
      awaiting_completion: number;
      refunds_to_issue: string;
      avg_hours: number | null;
    }>(
      `SELECT count(*) FILTER (WHERE status IN ('open', 'in_review'))::int             AS awaiting_decision,
              count(*) FILTER (WHERE status = 'approved')::int                         AS awaiting_completion,
              coalesce(sum(refund_amount) FILTER (WHERE status = 'approved'), 0)::text AS refunds_to_issue,
              round(avg(extract(epoch FROM decided_at - created_at) / 3600)::numeric, 1)::float AS avg_hours
         FROM return_requests
        WHERE deleted_at IS NULL`,
    ),
  ]);

  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const row of counts.rows) byStatus[row.status] = row.n;
  const k = kpis.rows[0];
  return {
    byStatus,
    awaitingDecision: k.awaiting_decision,
    awaitingCompletion: k.awaiting_completion,
    refundsToIssue: Number(k.refunds_to_issue).toFixed(2),
    avgHoursToDecision: k.avg_hours,
  };
}

// ---------------------------------------------------------------------------
// Reading one request
// ---------------------------------------------------------------------------

async function findRow(db: Queryable, reference: string, { forUpdate = false } = {}) {
  const { rows } = await db.query<ReturnRow>(
    `SELECT ${RETURN_COLUMNS}
       FROM return_requests r
      WHERE r.reference = $1 AND r.deleted_at IS NULL
      ${forUpdate ? "FOR UPDATE" : ""}`,
    [reference.toUpperCase()],
  );
  if (!rows[0]) throw notFound(reference);
  return rows[0];
}

type NoteRow = { id: string; author: string; body: string; created_at: Date };
type EventRow = { id: string; from_status: Status | null; to_status: Status; created_at: Date };

const toNote = (n: NoteRow) => ({ id: Number(n.id), author: n.author, body: n.body, createdAt: n.created_at.toISOString() });

export async function getReturn(reference: string) {
  const pool = getPool();
  const row = await findRow(pool, reference);
  const [notes, events] = await Promise.all([
    pool.query<NoteRow>(
      `SELECT id, author, body, created_at FROM return_notes WHERE request_id = $1 ORDER BY created_at, id`,
      [row.id],
    ),
    pool.query<EventRow>(
      `SELECT id, from_status, to_status, created_at FROM return_status_events
        WHERE request_id = $1 ORDER BY created_at, id`,
      [row.id],
    ),
  ]);
  return {
    ...toReturn(row),
    notes: notes.rows.map(toNote),
    history: events.rows.map((e) => ({
      from: e.from_status,
      to: e.to_status,
      at: e.created_at.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

async function recordEvent(client: PoolClient, requestId: string, from: Status | null, to: Status) {
  await client.query(
    `INSERT INTO return_status_events (request_id, from_status, to_status) VALUES ($1, $2, $3)`,
    [requestId, from, to],
  );
}

const ONE_LIVE_INDEX = "one_live_request_per_order_item";

// Rule 3 is enforced by a partial unique index. When it fires we look up the
// request that is in the way so the agent can go straight to it.
async function duplicateError(orderNumber: string, itemSku: string) {
  const { rows } = await getPool().query<{ reference: string; status: Status }>(
    `SELECT reference, status FROM return_requests
      WHERE lower(order_number) = lower($1) AND lower(item_sku) = lower($2)
        AND status NOT IN ('rejected', 'completed') AND deleted_at IS NULL
      LIMIT 1`,
    [orderNumber, itemSku],
  );
  const existing = rows[0];
  return new ApiError(
    409,
    "DUPLICATE_LIVE_REQUEST",
    existing
      ? `Order ${orderNumber} already has a live request (${existing.reference}, ${STATUS_LABELS[existing.status]}) for item ${itemSku}. It must be rejected or completed before another can be raised.`
      : `Order ${orderNumber} already has a live request for item ${itemSku}.`,
    { existingReference: existing?.reference ?? null },
  );
}

function isUniqueViolation(err: unknown, constraint: string) {
  const e = err as { code?: string; constraint?: string };
  return e?.code === "23505" && e.constraint === constraint;
}

export async function createReturn(input: CreateReturnInput) {
  try {
    const reference = await withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string; reference: string }>(
        `INSERT INTO return_requests
           (customer_name, customer_email, customer_phone, order_number, item_sku, item_name, quantity, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, reference`,
        [
          input.customerName,
          input.customerEmail.toLowerCase(),
          input.customerPhone ?? null,
          input.orderNumber,
          input.itemSku,
          input.itemName,
          input.quantity,
          input.reason,
        ],
      );
      await recordEvent(client, rows[0].id, null, "open");
      return rows[0].reference;
    });
    return getReturn(reference);
  } catch (err) {
    if (isUniqueViolation(err, ONE_LIVE_INDEX)) throw await duplicateError(input.orderNumber, input.itemSku);
    throw err;
  }
}

const EDITABLE_COLUMNS: Record<keyof UpdateReturnInput, string> = {
  customerName: "customer_name",
  customerEmail: "customer_email",
  customerPhone: "customer_phone",
  orderNumber: "order_number",
  itemSku: "item_sku",
  itemName: "item_name",
  quantity: "quantity",
  reason: "reason",
};

export async function updateReturn(reference: string, patch: UpdateReturnInput) {
  let current: ReturnRow | undefined;
  try {
    await withTransaction(async (client) => {
      // Lock the row so a concurrent approval cannot slip in between the
      // "is it locked?" check and the update.
      current = await findRow(client, reference, { forUpdate: true });

      // Rule 4.
      if (isLocked(current.status)) {
        throw new ApiError(
          409,
          "REQUEST_LOCKED",
          `${current.reference} is ${STATUS_LABELS[current.status]}, so its customer and item details can no longer be changed. Notes can still be added.`,
          { status: current.status },
        );
      }

      const sets: string[] = [];
      const params: unknown[] = [];
      for (const [key, value] of Object.entries(patch) as [keyof UpdateReturnInput, unknown][]) {
        if (value === undefined) continue;
        params.push(key === "customerEmail" ? String(value).toLowerCase() : value);
        sets.push(`${EDITABLE_COLUMNS[key]} = $${params.length}`);
      }
      params.push(current.id);
      await client.query(
        `UPDATE return_requests SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length}`,
        params,
      );
    });
  } catch (err) {
    if (isUniqueViolation(err, ONE_LIVE_INDEX) && current) {
      throw await duplicateError(patch.orderNumber ?? current.order_number, patch.itemSku ?? current.item_sku);
    }
    throw err;
  }
  return getReturn(reference);
}

export async function transitionReturn(reference: string, input: TransitionInput) {
  await withTransaction(async (client) => {
    const current = await findRow(client, reference, { forUpdate: true });

    // Rule 1.
    if (!canTransition(current.status, input.to)) {
      const allowed = allowedTransitions(current.status);
      throw new ApiError(
        409,
        "INVALID_TRANSITION",
        allowed.length
          ? `${current.reference} cannot move from ${STATUS_LABELS[current.status]} to ${STATUS_LABELS[input.to]}. Allowed next: ${allowed.map((s) => STATUS_LABELS[s]).join(", ")}.`
          : `${current.reference} is ${STATUS_LABELS[current.status]}, which is final. It cannot change status any more.`,
        { from: current.status, to: input.to, allowed },
      );
    }

    // Rule 2 was validated by transitionSchema before we got here; the
    // resolution columns are only ever written on approval.
    const approving = input.to === "approved";
    const deciding = approving || input.to === "rejected";
    await client.query(
      `UPDATE return_requests
          SET status = $2,
              resolution = CASE WHEN $3 THEN $4::return_resolution ELSE resolution END,
              refund_amount = CASE WHEN $3 THEN $5::numeric ELSE refund_amount END,
              decided_at = CASE WHEN $6 THEN now() ELSE decided_at END,
              updated_at = now()
        WHERE id = $1`,
      [current.id, input.to, approving, input.resolution ?? null, input.refundAmount ?? null, deciding],
    );
    await recordEvent(client, current.id, current.status, input.to);
  });
  return getReturn(reference);
}

export async function addNote(reference: string, input: CreateNoteInput) {
  // Notes are allowed in every status, including final ones.
  const pool = getPool();
  const row = await findRow(pool, reference);
  const { rows } = await pool.query<NoteRow>(
    `INSERT INTO return_notes (request_id, author, body) VALUES ($1, $2, $3)
     RETURNING id, author, body, created_at`,
    [row.id, input.author, input.body],
  );
  return toNote(rows[0]);
}

export async function removeReturn(reference: string) {
  await withTransaction(async (client) => {
    const current = await findRow(client, reference, { forUpdate: true });
    // Rule 5.
    if (!isRemovable(current.status)) {
      throw new ApiError(
        409,
        "NOT_REMOVABLE",
        `${current.reference} is ${STATUS_LABELS[current.status]}. Only Open or Rejected requests can be removed from the desk.`,
        { status: current.status },
      );
    }
    await client.query(`UPDATE return_requests SET deleted_at = now(), updated_at = now() WHERE id = $1`, [
      current.id,
    ]);
  });
}
