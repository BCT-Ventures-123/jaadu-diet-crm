-- 006: call only the full-price tea.
-- Two Shopify products share the Black Leaf title: the real one (Rs 549) and a Rs 30 one, so the title
-- cannot separate them and the unit price does. An order holding ANY tea line under Rs 100 is not called,
-- a mixed order included. Columns are unchanged, so CREATE OR REPLACE is safe. Source: lib/products.js.

CREATE OR REPLACE VIEW v_aman_fresh_leads AS
SELECT
  id, shopify_order_id, order_name, customer_name, customer_phone,
  shipping_address1, shipping_address2,
  shipping_city, shipping_province, shipping_zip,
  total_price, payment_method, line_items,
  risk_score, risk_flags, address_is_short,
  call_attempts, last_call_at,
  lead_locked_by, lead_locked_at,
  utm_source, utm_campaign,
  shopify_created_at, created_at,
  EXTRACT(EPOCH FROM (NOW() - created_at))/60 AS age_minutes
FROM orders_master
WHERE assigned_to = 'InHouse'
  AND confirmation_status = 'pending'
  AND payment_method = 'COD'
  AND COALESCE(order_status, 'new') = 'new'
  AND shipped_at IS NULL
  AND awb_number IS NULL
  AND is_duplicate = FALSE
  AND is_repeat_customer = FALSE
  AND LOWER(customer_name) NOT IN ('test test', 'test', 'test order', 'dummy')
  -- Only full-price tea: the Rs 30 twin of the Black Leaf tea is never called (lib/products.js callableSql).
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(orders_master.line_items) = 'array' THEN orders_master.line_items ELSE '[]'::jsonb END) li
    WHERE NULLIF(li->>'price', '')::numeric < 100
      AND EXISTS (SELECT 1 FROM unnest(ARRAY['Dr. Bimal''s Arjuna Cardio Care Tea with Ashwagandha, Shankhpushpi & Daalchini', 'Dr. Bimal''s Arjuna Cardio Care Black Tea with Ashwagandha, Brahmi & Daalchini', 'Dr.Bimal''s Arjuna Cardio Care Black Leaf Tea', 'Bundle of 2 - Dr. Bimal''s Arjuna Cardio Care Tea', 'Bundle of 3 - Dr. Bimal''s Arjuna Cardio Care Tea']) pfx WHERE starts_with(COALESCE(li->>'title', ''), pfx)))
ORDER BY risk_score DESC, created_at ASC;

CREATE OR REPLACE VIEW v_cc_fresh_leads AS
SELECT
  id, shopify_order_id, order_name, customer_name, customer_phone,
  shipping_address1, shipping_address2,
  shipping_city, shipping_province, shipping_zip,
  total_price, payment_method, line_items,
  risk_score, risk_flags, address_is_short,
  call_attempts, last_call_at,
  lead_locked_by, lead_locked_at,
  utm_source, utm_campaign,
  shopify_created_at, created_at,
  EXTRACT(EPOCH FROM (NOW() - created_at))/60 AS age_minutes,
  callback_at, callback_note
FROM orders_master o
WHERE assigned_to = 'CC'
  AND confirmation_status = 'pending'
  AND payment_method = 'COD'
  AND COALESCE(order_status, 'new') = 'new'
  AND shipped_at IS NULL
  AND awb_number IS NULL
  AND is_duplicate = FALSE
  AND is_repeat_customer = FALSE
  AND dnc = FALSE
  AND LOWER(o.customer_name) NOT IN ('test test', 'test', 'test order', 'dummy')
  AND (callback_at IS NULL OR callback_at <= NOW())
  AND NOT EXISTS (
    SELECT 1 FROM orders_master p
    WHERE p.customer_phone = o.customer_phone
      AND p.id <> o.id
      AND p.created_at < o.created_at
      AND COALESCE(p.order_status, 'new') <> 'cancelled'
  )
  -- Only full-price tea: the Rs 30 twin of the Black Leaf tea is never called (lib/products.js callableSql).
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.line_items) = 'array' THEN o.line_items ELSE '[]'::jsonb END) li
    WHERE NULLIF(li->>'price', '')::numeric < 100
      AND EXISTS (SELECT 1 FROM unnest(ARRAY['Dr. Bimal''s Arjuna Cardio Care Tea with Ashwagandha, Shankhpushpi & Daalchini', 'Dr. Bimal''s Arjuna Cardio Care Black Tea with Ashwagandha, Brahmi & Daalchini', 'Dr.Bimal''s Arjuna Cardio Care Black Leaf Tea', 'Bundle of 2 - Dr. Bimal''s Arjuna Cardio Care Tea', 'Bundle of 3 - Dr. Bimal''s Arjuna Cardio Care Tea']) pfx WHERE starts_with(COALESCE(li->>'title', ''), pfx)))
ORDER BY (callback_at IS NOT NULL) DESC, created_at ASC;
