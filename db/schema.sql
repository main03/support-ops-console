-- Single migration. Money is integer cents everywhere. Safe to re-run.
CREATE TABLE IF NOT EXISTS customers (
  id    int PRIMARY KEY,
  name  text NOT NULL,
  email text NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS orders (
  id                int PRIMARY KEY,
  customer_id       int  NOT NULL REFERENCES customers(id),
  status            text NOT NULL CHECK (status IN ('pending','processing','shipped','delivered','cancelled')),
  amount_paid_cents int  NOT NULL CHECK (amount_paid_cents >= 0),
  payment_label     text NOT NULL,
  items             jsonb NOT NULL DEFAULT '[]',
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tickets (
  id                int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id       int  NOT NULL REFERENCES customers(id),
  message           text NOT NULL,
  status            text NOT NULL DEFAULT 'processing'
                    CHECK (status IN ('processing','auto_resolved','awaiting_review','approved','rejected','failed','closed')),
  decision          text CHECK (decision IN ('auto_executed','escalated','no_action')),
  escalation_reason text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS actions (
  id             int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id      int  NOT NULL UNIQUE REFERENCES tickets(id), -- one proposal per ticket
  type           text NOT NULL CHECK (type IN ('refund','cancel','replacement')),
  order_id       int  NOT NULL REFERENCES orders(id),
  amount_cents   int CHECK (amount_cents >= 0),               -- NULL for replacements
  rationale      text NOT NULL,
  checks         jsonb NOT NULL,
  order_snapshot jsonb NOT NULL,
  status         text NOT NULL DEFAULT 'pending_approval'
                 CHECK (status IN ('pending_approval','executed','rejected','failed')),
  decided_by     text,
  decided_at     timestamptz,
  note           text,
  failure_code   text,
  version        int  NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refunds (
  id           int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id     int  NOT NULL REFERENCES orders(id),
  amount_cents int  NOT NULL CHECK (amount_cents > 0),   -- GUARDRAIL G2 (DB backstop)
  action_id    int  REFERENCES actions(id),              -- NULL only for seeded history
  executed_by  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refunds_one_per_order  UNIQUE (order_id),   -- CONCURRENCY C1: DB guarantees one refund per order (G3 backstop)
  CONSTRAINT refunds_one_per_action UNIQUE (action_id)   -- CONCURRENCY C1: idempotency per action
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id          int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id   int  NOT NULL REFERENCES tickets(id),
  model       text NOT NULL,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  stop_reason text,
  error       text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS agent_steps (
  id        int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id    int  NOT NULL REFERENCES agent_runs(id),
  seq       int  NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('llm','tool_call','tool_result','guardrail','policy')),
  tool_name text,
  input     jsonb,
  output    jsonb,
  is_error  boolean NOT NULL DEFAULT false,
  UNIQUE (run_id, seq)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity     text NOT NULL,
  entity_id  int  NOT NULL,
  event      text NOT NULL,
  actor      text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- audit_events is append-only: UPDATE and DELETE raise. (TRUNCATE is left for the demo reset.)
CREATE OR REPLACE FUNCTION audit_append_only() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_events is append-only'; END $$;
CREATE OR REPLACE TRIGGER audit_no_rewrite BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_append_only();

CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_events (entity, entity_id);
CREATE INDEX IF NOT EXISTS runs_ticket_idx ON agent_runs (ticket_id);
