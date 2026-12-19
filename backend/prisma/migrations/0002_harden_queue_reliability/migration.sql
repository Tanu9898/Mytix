-- Idempotent, non-destructive additive migration for PG-Boss queue hardening.
-- Run BEFORE deploying the hardened backend release.

-- 1. Order tracking columns for Stripe reconciliation, email dedup, and refund recovery
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stripe_payment_intent_id varchar(255) NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS confirmation_email_sent_at timestamptz(6) NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_recovery_required boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS orders_status_created_at_idx ON orders (status, created_at);

-- 2. Database-level inventory integrity constraints (prevent negative stock/sold counts)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_types_available_non_negative') THEN
    ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_available_non_negative CHECK (available >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ticket_types_sold_non_negative') THEN
    ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_sold_non_negative CHECK (sold >= 0);
  END IF;
END $$;

-- 3. Ensure at most one REFUND ledger entry per order
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_entries_unique_refund_order
  ON ledger_entries (order_id)
  WHERE type = 'REFUND';

-- 4. Transactional Outbox table for reliable PG-Boss job publishing
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OutboxStatus') THEN
    CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type varchar(64) NOT NULL,
  aggregate_id uuid NOT NULL,
  queue_name varchar(128) NOT NULL,
  payload jsonb NOT NULL,
  job_options jsonb NULL,
  status "OutboxStatus" NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz(6) NOT NULL DEFAULT now(),
  locked_at timestamptz(6) NULL,
  published_at timestamptz(6) NULL,
  last_error varchar(512) NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS outbox_events_status_next_attempt_at_idx
  ON outbox_events (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS outbox_events_aggregate_type_aggregate_id_idx
  ON outbox_events (aggregate_type, aggregate_id);

-- Lock down PG-Boss internal schema and outbox_events from Supabase anon/authenticated roles.
-- Safe to re-run (idempotent).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss') THEN
    REVOKE ALL ON SCHEMA pgboss FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON ALL TABLES IN SCHEMA pgboss FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA pgboss FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pgboss FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'outbox_events') THEN
    ALTER TABLE public.outbox_events ENABLE ROW LEVEL SECURITY;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.outbox_events FROM anon, authenticated;
  END IF;
END $$;
