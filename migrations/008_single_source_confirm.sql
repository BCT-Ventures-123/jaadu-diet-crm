-- One order, one confirming source (2026-12-25).
-- Every confirm path writes a 'confirmed' line to order_status_events. The trigger below gives the order to the FIRST one
-- and records every later one. It never changes an order's status and never cancels anything.
ALTER TABLE orders_master ADD COLUMN IF NOT EXISTS confirmed_by TEXT;

CREATE TABLE IF NOT EXISTS confirm_attempts (
  id       BIGSERIAL PRIMARY KEY,
  order_id UUID NOT NULL,
  source   TEXT NOT NULL CHECK (source IN ('whatsapp','ivr','call_centre','aman','other_manual')),
  actor    TEXT,
  outcome  TEXT NOT NULL CHECK (outcome IN ('WINNER','ALREADY_CONFIRMED')),
  at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS confirm_attempts_order_idx ON confirm_attempts (order_id);

CREATE OR REPLACE FUNCTION confirm_source_of(p_actor TEXT) RETURNS TEXT AS $$
  SELECT CASE
    WHEN LOWER(COALESCE(p_actor,'')) IN ('whatsapp','whatsapp_late') THEN 'whatsapp'
    WHEN LOWER(COALESCE(p_actor,'')) IN ('ivr_call','ivr_late') THEN 'ivr'
    ELSE COALESCE((SELECT CASE role WHEN 'agent' THEN 'call_centre' WHEN 'aman' THEN 'aman' END
                     FROM agents WHERE display_name = p_actor ORDER BY is_active DESC, role LIMIT 1), 'other_manual')
  END
$$ LANGUAGE sql STABLE;

-- Also called directly by the channels when a confirm arrives for an order that is already confirmed.
CREATE OR REPLACE FUNCTION claim_confirm(p_order UUID, p_actor TEXT) RETURNS TEXT AS $$
DECLARE src TEXT := confirm_source_of(p_actor); won UUID;
BEGIN
  UPDATE orders_master SET confirmed_by = src, confirmed_at = COALESCE(confirmed_at, NOW())
   WHERE id = p_order AND confirmed_by IS NULL AND confirmation_status = 'confirmed' RETURNING id INTO won;
  IF won IS NOT NULL THEN
    INSERT INTO confirm_attempts (order_id, source, actor, outcome) VALUES (p_order, src, p_actor, 'WINNER');
    -- the order is decided: free a machine's hold and drop the WhatsApp asks that have not gone out yet
    UPDATE orders_master SET lead_locked_by = NULL, lead_locked_at = NULL WHERE id = p_order AND lead_locked_by IN ('IVR','WHATSAPP');
    IF to_regclass('wa_messages') IS NOT NULL THEN
      UPDATE wa_messages SET status = 'skipped', lease_until = NULL WHERE order_id = p_order AND status = 'queued' AND step <= 4 AND NOT is_test;
    END IF;
    RETURN 'WINNER';
  END IF;
  IF EXISTS (SELECT 1 FROM orders_master WHERE id = p_order AND confirmation_status = 'confirmed') THEN
    INSERT INTO confirm_attempts (order_id, source, actor, outcome) VALUES (p_order, src, p_actor, 'ALREADY_CONFIRMED');
    RETURN 'ALREADY_CONFIRMED';
  END IF;
  RETURN 'NOT_CONFIRMED';
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_claim_confirm() RETURNS trigger AS $$
BEGIN
  PERFORM claim_confirm(NEW.order_id, NEW.actor);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'claim_confirm failed for %: %', NEW.order_id, SQLERRM;   -- the history line must never be lost
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS order_confirm_claim ON order_status_events;
CREATE TRIGGER order_confirm_claim AFTER INSERT ON order_status_events
  FOR EACH ROW WHEN (NEW.event_type = 'confirmed') EXECUTE FUNCTION trg_claim_confirm();

-- Orders confirmed before today: the first 'confirmed' line wins; with no line at all it is other_manual.
UPDATE orders_master o SET confirmed_by = confirm_source_of(f.actor)
  FROM (SELECT DISTINCT ON (order_id) order_id, actor FROM order_status_events WHERE event_type = 'confirmed' ORDER BY order_id, created_at, id) f
 WHERE f.order_id = o.id AND o.confirmation_status = 'confirmed' AND o.confirmed_by IS NULL;
UPDATE orders_master SET confirmed_by = 'other_manual' WHERE confirmation_status = 'confirmed' AND confirmed_by IS NULL;

-- Stored report numbers, so the panels do not recompute old days.
CREATE TABLE IF NOT EXISTS daily_kpi_snapshots (
  day         DATE NOT NULL,
  slot        INT  NOT NULL,
  scope       TEXT NOT NULL CHECK (scope IN ('cc','aman','all')),
  data        JSONB NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day, slot, scope)
);
