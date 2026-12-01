# ReturnDesk

[![CI](https://github.com/coolstack-coder/returndesk/actions/workflows/ci.yml/badge.svg)](https://github.com/coolstack-coder/returndesk/actions/workflows/ci.yml)
![Next.js 15](https://img.shields.io/badge/Next.js-15-black?logo=nextdotjs)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-38bdf8?logo=tailwindcss&logoColor=white)

A returns desk for a small online store. Support agents raise return requests against orders, find them quickly in a busy queue, and move each one through review, a decision (refund, replacement or store credit) and completion, keeping notes along the way.

**Live app:** https://returndesk-zeta.vercel.app

Built with Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4 and PostgreSQL through raw SQL (`node-postgres`).

![The ReturnDesk desk: KPI tiles, search, status filters with counts, and the request list](docs/screenshots/desk.jpg)

---

## Contents

- [What's done](#whats-done)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Run it locally](#run-it-locally)
- [API](#api)
- [Data model](#data-model)
- [How the business rules are enforced](#how-the-business-rules-are-enforced)
- [Design decisions](#design-decisions)
- [Assumptions](#assumptions)
- [What's not done / what I'd do next](#whats-not-done--what-id-do-next)
- [Project layout](#project-layout)
- [Time spent](#time-spent)

---

## What's done

Everything in the brief is implemented and working:

| Area | Status |
| --- | --- |
| Raise a request with a server-generated reference (`RD-10001`, `RD-10002`, …) | ✅ |
| Search (customer name/email, order, reference), filter by status + reason, sort, paginate, **all in SQL** | ✅ |
| Request detail with every note in order, plus a full status history | ✅ |
| Append-only notes, allowed in every status | ✅ |
| Lifecycle transitions, editing undecided requests, soft removal | ✅ |
| All 5 business rules enforced on the server (and backed by the database) | ✅ |
| Consistent JSON errors with honest status codes | ✅ |
| UI: status badges, only legal actions shown, debounced search, loading/empty/error states, server errors surfaced, usable at 375px | ✅ |
| Seed script: 37 visible requests across every status and reason, 60 notes | ✅ |
| Deployed with seed data | ✅ (link above) |

Extras. Most of the spare time went into making what exists harder to break, plus one feature a desk lead would actually use:

- **39 integration tests** (`npm test`) that call the real route handlers against a real Postgres and check status codes and error codes for every rule, including a concurrency test for the duplicate rule.
- **CI on every push** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): lint, typecheck, build the database from empty and seed it, run the tests against Postgres 16, then a production build. So "setup works from a clean machine" is checked by CI, not just claimed.
- **Desk overview**: KPI tiles (needs a decision, approved but not completed, refunds still to issue, average time to decision), and each status filter shows how many results it would give for the current search. Served by `GET /api/returns/summary` using the same filter builder as the list, so the two can never disagree.
- Press <kbd>/</kbd> anywhere on the desk to jump to search.
- **Database-level backstops** for the rules (check constraints, a partial unique index, append-only triggers), so they hold even if someone bypasses the API.
- **Status history**: every transition is recorded in an audit table and shown on the request timeline.
- **Row locking** on every state-dependent write, so e.g. an edit cannot slip past a concurrent approval.
- JSON responses for unknown API routes (404) and wrong methods (405) instead of Next's HTML defaults.

---

## Screenshots

All taken from the live deployment.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/approve-needs-resolution.jpg" alt="Approving a request: a refund without an amount is refused with a clear message">
      <p><b>Rule 2 in the UI.</b> Approving asks how the customer is made whole. A refund without an amount is stopped with the same message the API would return.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/locked-after-approval.jpg" alt="An approved request: details locked, only Mark completed is offered">
      <p><b>Rules 1 and 4.</b> Once approved, the details lock and the only action offered is the next legal move. Notes and status changes share one timeline.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/duplicate-refused.jpg" alt="Raising a duplicate request is refused with a link to the existing one">
      <p><b>Rule 3.</b> A second live request for the same order item is refused by the server. The UI shows the reason, the error code, and a link to the request in the way.</p>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/mobile.jpg" alt="The desk at 375px wide: KPIs stack, the table becomes cards" width="260">
      <p><b>375px wide.</b> KPIs stack, filters wrap, and the table turns into cards.</p>
    </td>
  </tr>
</table>

---

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["Pages and components<br/>(desk, detail, forms)"]
    end

    subgraph Shared["src/lib/domain (no server or browser imports)"]
        LC["returns.ts<br/>lifecycle rules"]
        ZS["schemas.ts<br/>zod input schemas"]
    end

    subgraph Server["Next.js route handlers (Node)"]
        RH["app/api/returns/**<br/>thin handlers"]
        HTTP["http.ts<br/>parse, validate, map errors to JSON"]
        SVC["returns-service.ts<br/>queries and business logic"]
    end

    DB[("PostgreSQL<br/>constraints, partial unique index,<br/>append-only triggers")]

    UI -- "fetch JSON" --> RH
    RH --> HTTP --> SVC
    SVC -- "parameterised SQL,<br/>row locks" --> DB
    UI -. "instant feedback" .-> ZS
    UI -. "which buttons to show" .-> LC
    HTTP -. "validate input" .-> ZS
    SVC -. "enforce" .-> LC
```

The same two domain files drive what the UI offers and what the server enforces, so validation is written once. The database is the last line of defence for every rule that can be expressed as data integrity.

### What happens when an agent approves a request

```mermaid
sequenceDiagram
    autonumber
    actor Agent
    participant UI as Detail page
    participant API as POST /transitions
    participant SVC as returns-service
    participant DB as PostgreSQL

    Agent->>UI: Approve, Refund, ₹1,999
    UI->>UI: transitionSchema check (same as server)
    UI->>API: { to: "approved", resolution: "refund", refundAmount: "1999" }
    API->>API: transitionSchema.parse (rule 2)
    alt invalid payload
        API-->>UI: 422 VALIDATION_FAILED + field errors
    end
    API->>SVC: transitionReturn(reference, input)
    SVC->>DB: BEGIN, SELECT … FOR UPDATE
    DB-->>SVC: current row (locked)
    SVC->>SVC: canTransition(from, to) (rule 1)
    alt illegal move
        SVC->>DB: ROLLBACK
        SVC-->>UI: 409 INVALID_TRANSITION + allowed moves
    end
    SVC->>DB: UPDATE status, resolution, refund_amount
    SVC->>DB: INSERT status event
    SVC->>DB: COMMIT (check constraints re-verify rule 2)
    SVC-->>UI: 200 + request with next allowed actions
    UI-->>Agent: Badge turns Approved, details lock
```

---

## Run it locally

**Requirements:** Node.js 20+ and PostgreSQL 14+ (local install, Docker, or a free Neon database).

### 1. Get a database

Any of these works. With Docker:

```bash
docker run --name returndesk-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=returndesk -p 5432:5432 -d postgres:16
docker exec returndesk-db createdb -U postgres returndesk_test   # only needed for tests
```

With a local Postgres: `createdb returndesk` (and `createdb returndesk_test` for tests).

With Neon: create a project and copy the connection string.

The schema uses the `pg_trgm` extension, which ships with standard Postgres, Docker images, Neon and Supabase.

### 2. Install and configure

```bash
git clone https://github.com/coolstack-coder/returndesk.git
cd returndesk
npm install
cp .env.example .env      # then edit DATABASE_URL if yours differs
```

### 3. Build the database and load the seed data

```bash
npm run db:setup          # = db:migrate + db:seed
```

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies any pending files in `db/migrations/` (tracked in `schema_migrations`). Safe to re-run. |
| `npm run db:seed` | **Wipes** the ReturnDesk tables and loads the demo desk. Safe to re-run. |
| `npm run db:setup` | Both, in order. Use this on a fresh database. |
| `npm run db:deploy` | Migrates, then seeds **only if the desk is empty**. Runs on every Vercel deploy. |

### 4. Run

```bash
npm run dev               # http://localhost:3000
```

### Tests

```bash
npm test
```

Tests need `TEST_DATABASE_URL` pointing at a **separate** database (they truncate it). The test setup refuses to run if it equals `DATABASE_URL`.

Other checks: `npm run typecheck`, `npm run lint`.

### Deployment

Deployed on Vercel with a Neon Postgres database. The `vercel-build` script runs `db:deploy` before `next build`, so a brand-new database is migrated and seeded on the first deploy, and later deploys only apply new migrations. Migrations use `DATABASE_URL_UNPOOLED` when it is set (Neon's direct connection); the app uses the pooled `DATABASE_URL`.

---

## API

All endpoints are JSON. A request's public identifier is its **reference**; the internal numeric id never leaves the server.

| Method | Path | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/returns` | List / search / filter / sort / page | `200` |
| `POST` | `/api/returns` | Raise a request | `201` + `Location` |
| `GET` | `/api/returns/:reference` | One request with notes and status history | `200` |
| `PATCH` | `/api/returns/:reference` | Correct customer / item details (undecided only) | `200` |
| `DELETE` | `/api/returns/:reference` | Take it off the desk (soft delete) | `204` |
| `POST` | `/api/returns/:reference/transitions` | Move to another status | `200` |
| `POST` | `/api/returns/:reference/notes` | Add a note | `201` |
| `GET` | `/api/returns/summary?q=&reason=` | Status counts for the current search + desk KPIs | `200` |

### Listing

```
GET /api/returns?q=sharma&status=open,in_review&reason=damaged&sort=createdAt&order=desc&page=1&pageSize=20
```

| Param | Values | Default |
| --- | --- | --- |
| `q` | Matches reference, order number, customer name or email (case-insensitive substring) | — |
| `status` | Comma-separated: `open`, `in_review`, `approved`, `rejected`, `completed` | all |
| `reason` | Comma-separated: `damaged`, `wrong_item`, `size_issue`, `not_as_described`, `changed_mind` | all |
| `sort` | `createdAt`, `updatedAt`, `reference`, `customerName`, `status` | `createdAt` |
| `order` | `asc`, `desc` | `desc` |
| `page`, `pageSize` | `page ≥ 1`, `1 ≤ pageSize ≤ 100` | `1`, `20` |

```json
{
  "data": [ { "reference": "RD-10037", "status": "open", "...": "..." } ],
  "meta": { "page": 1, "pageSize": 20, "total": 37, "totalPages": 2 }
}
```

### Raising a request

```http
POST /api/returns
{
  "customerName": "Aarav Sharma",
  "customerEmail": "aarav@example.com",
  "customerPhone": "+91 98200 11223",
  "orderNumber": "ORD-240101",
  "itemSku": "CUSH-ORTHO-01",
  "itemName": "Orthopedic Seat Cushion",
  "quantity": 1,
  "reason": "damaged"
}
```

`customerPhone` is optional. Unknown fields (including `reference` or `status`) are refused.

### Transitions

```http
POST /api/returns/RD-10001/transitions
{ "to": "in_review" }

POST /api/returns/RD-10001/transitions
{ "to": "approved", "resolution": "refund", "refundAmount": "1999.00" }

POST /api/returns/RD-10001/transitions
{ "to": "approved", "resolution": "store_credit" }
```

`resolution` and `refundAmount` are only accepted when `to` is `approved`. Money is a decimal string (numbers are accepted and normalised) and is stored as `numeric(10,2)`, so it never passes through a float.

### Every response tells the client what it can do next

Each request in a response carries:

```json
"actions": { "transitions": ["approved", "rejected"], "canEdit": true, "canRemove": false }
```

These are computed by the same functions the server uses to enforce the rules. The UI renders its buttons from this and nothing else.

### Errors

Every error has the same shape and an honest status code:

```json
{
  "error": {
    "code": "INVALID_TRANSITION",
    "message": "RD-10001 cannot move from Open to Completed. Allowed next: In Review.",
    "details": { "from": "open", "to": "completed", "allowed": ["in_review"] }
  }
}
```

| Status | `code` | When |
| --- | --- | --- |
| `400` | `MALFORMED_JSON` | Body is not valid JSON |
| `400` | `INVALID_QUERY` | Unknown or invalid list parameter (`details.fields`) |
| `404` | `NOT_FOUND` | No such request, it was removed, or no such API route |
| `405` | `METHOD_NOT_ALLOWED` | Wrong HTTP method (with an `Allow` header) |
| `409` | `INVALID_TRANSITION` | Rule 1: illegal status move (`details.allowed` lists the legal ones) |
| `409` | `DUPLICATE_LIVE_REQUEST` | Rule 3: a live request already exists (`details.existingReference`) |
| `409` | `REQUEST_LOCKED` | Rule 4: editing a decided request |
| `409` | `NOT_REMOVABLE` | Rule 5: removing something that is not Open or Rejected |
| `422` | `VALIDATION_FAILED` | Invalid input, including rule 2 (`details.fields: [{ field, message }]`) |
| `422` | `CONSTRAINT_VIOLATION` | A database constraint caught something validation missed (should not happen) |
| `500` | `INTERNAL_ERROR` | Genuinely unexpected; logged server-side, no internals leaked |

**409 vs 422:** a `409` means the request is fine in itself, but it conflicts with the current state of the resource; retrying it later (after the state changes) could succeed. A `422` means the payload itself is wrong and will never succeed as sent.

---

## Data model

Defined in [`db/migrations/001_init.sql`](db/migrations/001_init.sql).

```mermaid
erDiagram
    return_requests ||--o{ return_notes : "has (append-only)"
    return_requests ||--o{ return_status_events : "has (append-only)"

    return_requests {
        bigint id PK "identity, internal only"
        text reference UK "RD- plus sequence, server generated"
        text customer_name
        text customer_email "lowercased, checked"
        text customer_phone "optional"
        text order_number
        text item_sku
        text item_name
        int quantity "1 to 1000"
        return_reason reason "enum"
        return_status status "enum, default open"
        return_resolution resolution "only when approved or completed"
        numeric refund_amount "10,2 - refunds only, above 0"
        timestamptz created_at
        timestamptz updated_at
        timestamptz decided_at
        timestamptz deleted_at "soft delete"
    }

    return_notes {
        bigint id PK
        bigint request_id FK "ON DELETE RESTRICT"
        text author
        text body
        timestamptz created_at
    }

    return_status_events {
        bigint id PK
        bigint request_id FK "ON DELETE RESTRICT"
        return_status from_status "null when created"
        return_status to_status
        timestamptz created_at
    }
```

- **Enums** for status, reason and resolution: the set of values is part of the domain, and Postgres rejects anything else. The status enum is declared in lifecycle order, so sorting by status sorts by progress.
- **References** come from a dedicated sequence (`RD-10001` onwards): short, unique, readable over the phone, and impossible for a client to choose.
- **Check constraints** for lengths, email shape, quantity range and the resolution/amount rules (see below).
- **Indexes** are all partial on `deleted_at IS NULL`, because every read ignores removed rows. There are composite indexes for the default sort and for status / reason filters, and a **trigram GIN index** over `reference || order_number || customer_name || customer_email` so the `ILIKE '%term%'` search is index-backed instead of a sequential scan. The search query uses exactly the indexed expression.
- **Foreign keys** are `ON DELETE RESTRICT`: history can never be orphaned or cascaded away.

---

## How the business rules are enforced

Each rule is enforced in the API, and where it can be expressed as data integrity, the database refuses it too. The tests in [`tests/api.test.ts`](tests/api.test.ts) cover each one through the HTTP handlers.

### The lifecycle (rule 1), and what each state allows

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Open : POST /api/returns
    Open --> InReview : start review
    InReview --> Approved : approve (needs a resolution, rule 2)
    InReview --> Rejected : reject
    Approved --> Completed : mark completed
    Rejected --> [*]
    Completed --> [*]

    InReview : In Review
```

Any move not drawn here (for example Open → Completed, or anything out of Rejected/Completed) is refused with `409 INVALID_TRANSITION`.

| State | Next legal moves | Edit details (rule 4) | Remove (rule 5) | Add notes |
| --- | --- | :---: | :---: | :---: |
| Open | In Review | ✅ | ✅ | ✅ |
| In Review | Approved, Rejected | ✅ | ❌ | ✅ |
| Approved | Completed | ❌ | ❌ | ✅ |
| Rejected | none (final) | ❌ | ✅ | ✅ |
| Completed | none (final) | ❌ | ❌ | ✅ |

Every API response includes this row for the request (`actions.transitions`, `canEdit`, `canRemove`), and the UI shows only what it allows.

### Where each rule is enforced

| Rule | API (single source in code) | Database backstop |
| --- | --- | --- |
| **1. Status flow** | `TRANSITIONS` map in [`src/lib/domain/returns.ts`](src/lib/domain/returns.ts); checked after `SELECT … FOR UPDATE` → `409 INVALID_TRANSITION` | Enum restricts values. (The *sequence* of moves is a workflow rule, so it lives in code, in one place.) |
| **2. Approval needs a resolution** | `transitionSchema` in [`src/lib/domain/schemas.ts`](src/lib/domain/schemas.ts) → `422` | `resolution_required_when_approved`, `resolution_only_after_approval`, `refund_amount_matches_resolution`, `refund_amount_positive` |
| **3. One live request per item** | Unique violation is caught and turned into `409 DUPLICATE_LIVE_REQUEST` naming the existing reference | Partial unique index on `(lower(order_number), lower(item_sku)) WHERE status NOT IN ('rejected','completed') AND deleted_at IS NULL` |
| **4. Locked once decided** | `isLocked()` checked under a row lock → `409 REQUEST_LOCKED`. Notes have no such check. | — |
| **5. Removal** | `isRemovable()` checked under a row lock → `409 NOT_REMOVABLE`; sets `deleted_at` | `only_open_or_rejected_removed` check, and a trigger that makes `DELETE` on requests impossible |
| Notes are never edited or deleted | No `PATCH`/`DELETE` route exists | Trigger rejects any `UPDATE`/`DELETE` on `return_notes` and `return_status_events` |

Why rule 3 is a unique index and not a "check, then insert": two agents raising the same request at the same moment would both pass the check. The index makes the second insert fail atomically. There is a test that fires two creates concurrently and expects exactly one `201` and one `409`.

---

## Design decisions

**Raw SQL with `node-postgres`, no ORM.** The brief says the queries will be read, so the queries in the code are the exact queries that run. Every value is parameterised; the only dynamic SQL fragments (sort column, `WHERE` clauses) come from whitelists in code, never from input. The trade-off is hand-written row mapping, which is one small function here.

**Plain `.sql` migrations with a 40-line runner** ([`db/migrate.ts`](db/migrate.ts)) instead of a migration framework. Each file runs in a transaction and is recorded in `schema_migrations`. That is enough for one schema and leaves nothing hidden.

**Next.js route handlers, not a separate Express service.** One deployable, one codebase, shared types. The handlers stay thin: parse → call the service → respond. All logic sits in [`src/server/returns-service.ts`](src/server/returns-service.ts), so it could move behind Express without changes.

**Validation written once.** The zod schemas in `src/lib/domain/schemas.ts` validate API input *and* run in the browser forms for instant feedback. The lifecycle functions in `src/lib/domain/returns.ts` drive both server enforcement and which buttons the UI shows. Neither file imports server or browser code.

**Transitions are a sub-resource** (`POST /:reference/transitions`) rather than `PATCH { status }`. A transition has its own rules, its own payload (the resolution) and writes an audit event. Mixing that into a generic field update would blur "correct a typo" and "make a decision", which follow different rules (rule 4). It also keeps `PATCH` simple: it never changes status.

**The reference is the URL identifier.** Agents talk about `RD-10042`, not row ids, and it keeps sequential database ids out of the API.

**Soft delete with `deleted_at`.** Removed requests behave as if they do not exist (404, excluded from lists and from rule 3), but the row, its notes and its history stay. The database itself forbids hard deletes.

**Row locks for state-dependent writes.** Edit, transition and remove all `SELECT … FOR UPDATE` the row inside a transaction before checking the rule. Without that, an edit could read "Open", an approval could commit, and the edit would then change a locked request.

**Offset pagination.** It is simple, supports "page X of Y", and is fine at desk scale. Total count is a separate `count(*)` with the same `WHERE`, run in parallel with the page query.

**URL-driven list state.** Search, filters, sort and page live in the query string, so a filtered view survives a refresh and can be shared. Search input is debounced (350 ms), and an in-flight request is aborted when a newer one starts, so results never arrive out of order.

**Server-provided `actions`.** The UI does not re-derive what is allowed; it renders `actions.transitions`, `canEdit` and `canRemove` from the response. If the server refuses anyway (for example, someone else changed it in the meantime), the server's message is shown.

---

## Assumptions

Where the brief left a gap, I made a call and wrote it down:

1. **"Live" excludes removed requests.** Rule 3 blocks a second request while the first is not Rejected/Completed. A request that was taken off the desk is treated as no longer live, so it does not block a new one (there is a test for this).
2. **Uniqueness is per order + item, case-insensitive.** An order belongs to exactly one customer, so "same customer, same order, same item" reduces to order + SKU. `ord-1`/`ORD-1` count as the same order.
3. **Orders and products are captured on the request, not looked up.** There is no order system to validate against, so the request stores a snapshot (order number, SKU, item name, quantity). In a real store these would be foreign keys into orders/order_items, and quantity would be capped at the quantity ordered.
4. **The resolution is decided at approval and kept afterwards.** It is only accepted on the `→ approved` transition; Completed keeps it. Rejected requests never carry one.
5. **The reason is editable while undecided**, along with customer and item details, since a misfiled reason is exactly the kind of correction agents make. It locks with everything else.
6. **No authentication.** The brief does not mention agents logging in. Note authors are free text; the UI remembers the last name used in `localStorage` (a UI preference, not application data).
7. **Currency is INR**, shown as ₹. Amounts are up to 99,999,999.99 with 2 decimals.
8. **Email is normalised to lowercase**; phone is optional.

---

## What's not done / what I'd do next

Nothing in the brief is missing. With more time, in priority order:

1. **Authentication and real agent identity**, so notes and transitions record *who* did them from the session, not a text field.
2. **Optimistic concurrency on edits** (`If-Match` / a `version` column). Row locks prevent edits slipping past a decision, but two agents editing *different* fields at once still means last write wins.
3. **Orders and order items as real tables**, so a request references an actual line item and quantity is validated against what was bought.
4. **UI tests** (Playwright) for the main flows; today the tests cover the API layer, which is where the rules live.
5. **Keyset pagination** if the desk grew to hundreds of thousands of rows.
6. Agent conveniences: bulk actions, saved filters, counts per status on the filter chips.

---

## Project layout

```
db/
  migrations/001_init.sql   schema, constraints, indexes, triggers
  migrate.ts                migration runner
  seed.ts                   demo data
scripts/db.ts               CLI behind the db:* npm scripts
src/
  lib/domain/
    returns.ts              statuses, reasons, lifecycle rules (shared)
    schemas.ts              zod input schemas (shared)
  lib/client/               browser-only: fetch wrapper, formatting, hooks
  server/
    db.ts                   pg pool + transaction helper
    errors.ts               ApiError and the list of error codes
    http.ts                 route wrapper: JSON errors, body/query parsing
    returns-service.ts      all queries and business logic
  app/
    api/returns/...         route handlers (thin)
    page.tsx                the desk (list)
    returns/new/            raise a request
    returns/[reference]/    request detail
  components/               UI components
tests/api.test.ts           integration tests against Postgres
```

---

## Time spent

Roughly **6 hours**.
