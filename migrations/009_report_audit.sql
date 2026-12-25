-- Only the five sources may be written, and the results of the report integrity checks are kept.
ALTER TABLE orders_master DROP CONSTRAINT IF EXISTS orders_confirmed_by_check;
ALTER TABLE orders_master ADD CONSTRAINT orders_confirmed_by_check
  CHECK (confirmed_by IN ('whatsapp','ivr','call_centre','aman','other_manual'));

CREATE TABLE IF NOT EXISTS report_audit_runs (
  id    BIGSERIAL PRIMARY KEY,
  at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ok    BOOLEAN NOT NULL,
  data  JSONB NOT NULL
);
