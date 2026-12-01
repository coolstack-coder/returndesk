-- ReturnDesk initial schema.
--
-- Philosophy: the application layer owns the *workflow* (which transitions are
-- legal, what is editable when), but the database still refuses any row that
-- would be nonsense on its own. If someone bypasses the API and writes SQL by
-- hand, they still cannot store an approved request without a resolution, a
-- refund on a store-credit request, or two live requests for the same item.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE return_status AS ENUM ('open', 'in_review', 'approved', 'rejected', 'completed');

CREATE TYPE return_reason AS ENUM ('damaged', 'wrong_item', 'size_issue', 'not_as_described', 'changed_mind');

CREATE TYPE return_resolution AS ENUM ('refund', 'replacement', 'store_credit');

-- References look like RD-10042. A dedicated sequence keeps them short,
-- monotonic and impossible for the client to choose.
CREATE SEQUENCE return_reference_seq START WITH 10001;

CREATE TABLE return_requests (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference       text NOT NULL UNIQUE
                    DEFAULT ('RD-' || nextval('return_reference_seq')::text),

  customer_name   text NOT NULL CHECK (length(btrim(customer_name)) BETWEEN 1 AND 120),
  customer_email  text NOT NULL CHECK (customer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  customer_phone  text CHECK (customer_phone IS NULL OR length(customer_phone) BETWEEN 6 AND 20),

  order_number    text NOT NULL CHECK (length(btrim(order_number)) BETWEEN 1 AND 40),
  item_sku        text NOT NULL CHECK (length(btrim(item_sku)) BETWEEN 1 AND 40),
  item_name       text NOT NULL CHECK (length(btrim(item_name)) BETWEEN 1 AND 200),
  quantity        integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  reason          return_reason NOT NULL,

  status          return_status NOT NULL DEFAULT 'open',
  resolution      return_resolution,
  refund_amount   numeric(10, 2),

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  deleted_at      timestamptz,

  -- Rule 2: a decision to approve always carries a resolution...
  CONSTRAINT resolution_required_when_approved
    CHECK (status NOT IN ('approved', 'completed') OR resolution IS NOT NULL),
  -- ...and nothing that was never approved carries one.
  CONSTRAINT resolution_only_after_approval
    CHECK (status IN ('approved', 'completed') OR resolution IS NULL),
  -- Rule 2: refund amount exists if and only if the resolution is a refund.
  CONSTRAINT refund_amount_matches_resolution
    CHECK ((resolution = 'refund') = (refund_amount IS NOT NULL)),
  CONSTRAINT refund_amount_positive
    CHECK (refund_amount IS NULL OR refund_amount > 0),
  -- Rule 5: only open or rejected requests can be taken off the desk.
  CONSTRAINT only_open_or_rejected_removed
    CHECK (deleted_at IS NULL OR status IN ('open', 'rejected'))
);

-- Rule 3: at most one *live* request per order + item. "Live" means not
-- closed out (rejected/completed) and not removed from the desk. Being a
-- partial unique index, this is race-proof: two concurrent creates cannot
-- both win, which an application-level "SELECT then INSERT" cannot promise.
CREATE UNIQUE INDEX one_live_request_per_order_item
  ON return_requests (lower(order_number), lower(item_sku))
  WHERE status NOT IN ('rejected', 'completed') AND deleted_at IS NULL;

-- Listing: almost every query filters out removed rows, so every index is
-- partial on deleted_at IS NULL.
CREATE INDEX return_requests_created_idx ON return_requests (created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX return_requests_status_idx  ON return_requests (status, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX return_requests_reason_idx  ON return_requests (reason, created_at DESC) WHERE deleted_at IS NULL;

-- Free-text search uses ILIKE '%term%', which a btree cannot serve.
-- Trigram GIN indexes make substring search on these columns index-backed.
CREATE INDEX return_requests_search_trgm_idx ON return_requests
  USING gin ((reference || ' ' || order_number || ' ' || customer_name || ' ' || customer_email) gin_trgm_ops)
  WHERE deleted_at IS NULL;

-- Notes are an append-only log.
CREATE TABLE return_notes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id  bigint NOT NULL REFERENCES return_requests (id) ON DELETE RESTRICT,
  author      text NOT NULL CHECK (length(btrim(author)) BETWEEN 1 AND 80),
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX return_notes_request_idx ON return_notes (request_id, created_at, id);

-- Audit trail of every status change, written in the same transaction as the
-- change itself.
CREATE TABLE return_status_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id   bigint NOT NULL REFERENCES return_requests (id) ON DELETE RESTRICT,
  from_status  return_status,
  to_status    return_status NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX return_status_events_request_idx ON return_status_events (request_id, created_at, id);

-- "Never edited or deleted once written" is enforced at the lowest level we
-- have, so it holds no matter which code path touches the table.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER return_notes_append_only
  BEFORE UPDATE OR DELETE ON return_notes
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER return_status_events_append_only
  BEFORE UPDATE OR DELETE ON return_status_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Same rule for the requests themselves: removal is a soft delete only.
CREATE TRIGGER return_requests_no_hard_delete
  BEFORE DELETE ON return_requests
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
