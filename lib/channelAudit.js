// Was every WhatsApp and IVR order handled properly? Plain database checks, computed when asked. Every count is the length of its list. No phone numbers leave the server.
const productsLib = require('./products');

const LIMIT = 300;
// "No person has acted": nobody saved a call outcome on the order after the moment in question.
const noCall = (after) => `NOT EXISTS (SELECT 1 FROM lead_call_log g WHERE g.order_id = o.id AND g.disposition <> 'note' AND g.created_at > ${after})`;
const open = `o.confirmation_status = 'pending' AND o.order_status = 'new'`;
const has = async (db, t) => !!(await db(`SELECT to_regclass($1) AS t`, [t]))[0].t;

async function whatsapp(db, days) {
  if (!(await has(db, 'wa_messages'))) return { stats: {}, checks: [] };
  const since = `NOW() - ($1::int * INTERVAL '1 day')`;
  const stats = (await db(`SELECT COUNT(*) FILTER (WHERE sent_at IS NOT NULL)::int AS sent, COUNT(*) FILTER (WHERE delivered_at IS NOT NULL OR read_at IS NOT NULL)::int AS delivered,
      COUNT(*) FILTER (WHERE read_at IS NOT NULL)::int AS read, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed FROM wa_messages WHERE NOT is_test AND created_at > ${since}`, [days]))[0];
  const check = async (key, label, meaning, sql) => ({ key, label, meaning, rows: await db(sql, [days]) });
  return { stats, checks: [
    await check('wa_tap_no_call', 'Asked to cancel or change, nobody called', 'The customer tapped Cancel or Change address, or wrote a reply, over 2 hours ago. The order is still open and no call is saved since.',
      `SELECT o.order_name, MAX(e.received_at) AS at, STRING_AGG(DISTINCT REPLACE(REPLACE(e.event, 'clicked_', ''), '_', ' '), ', ') AS detail FROM wa_events e JOIN orders_master o ON o.id = e.order_id
        WHERE e.event IN ('clicked_cancel', 'clicked_change_address', 'replied_text') AND e.applied = 'followup_set' AND e.received_at > ${since} AND e.received_at < NOW() - INTERVAL '2 hours' AND ${open} AND ${noCall('e.received_at')}
        GROUP BY o.id, o.order_name ORDER BY at LIMIT ${LIMIT}`),
    await check('wa_failed_no_call', 'Message failed, nobody called', 'The first WhatsApp message could not be delivered. The order is still open and has no saved call.',
      `SELECT o.order_name, m.created_at AS at, COALESCE(m.error_code, '') AS detail FROM wa_messages m JOIN orders_master o ON o.id = m.order_id
        WHERE m.step = 0 AND m.status = 'failed' AND NOT m.is_test AND m.created_at > ${since} AND ${open} AND ${noCall('m.created_at')} ORDER BY m.created_at LIMIT ${LIMIT}`),
    await check('wa_never_sent', 'No message and no call', 'Open COD tea orders older than 1 hour with no WhatsApp message and no saved call.',
      `SELECT o.order_name, COALESCE(o.shopify_created_at, o.created_at) AS at, o.assigned_to AS detail FROM orders_master o
        WHERE ${open} AND UPPER(COALESCE(o.payment_method, 'COD')) = 'COD' AND o.total_price >= ${Number(productsLib.MIN_PRICE)} AND ${productsLib.callableSql('o')} AND COALESCE(o.is_duplicate, FALSE) = FALSE AND COALESCE(o.dnc, FALSE) = FALSE
          AND COALESCE(o.shopify_created_at, o.created_at) BETWEEN ${since} AND NOW() - INTERVAL '1 hour'
          AND NOT EXISTS (SELECT 1 FROM wa_messages m WHERE m.order_id = o.id) AND ${noCall("'-infinity'::timestamptz")} ORDER BY at LIMIT ${LIMIT}`),
    await check('wa_confirm_not_saved', 'Tapped Confirm, order still open', 'The customer tapped Confirm but the order was not marked confirmed.',
      `SELECT DISTINCT o.order_name, e.received_at AS at, COALESCE(e.applied, '') AS detail FROM wa_events e JOIN orders_master o ON o.id = e.order_id
        WHERE e.event = 'clicked_confirm' AND e.received_at > ${since} AND ${open} ORDER BY at LIMIT ${LIMIT}`),
    await check('wa_to_stopped', 'Sent to someone who opted out or is blacklisted', 'A message went out after the number opted out, or to a number on your blacklist.',
      `SELECT m.order_name, m.sent_at AS at, CASE WHEN x.phone10 IS NOT NULL THEN 'opted out' ELSE 'blacklisted' END AS detail FROM wa_messages m
        LEFT JOIN wa_optouts x ON x.phone10 = m.phone10 AND m.sent_at > x.created_at
        WHERE NOT m.is_test AND m.sent_at > ${since} AND (x.phone10 IS NOT NULL OR EXISTS (SELECT 1 FROM risk_customers_blacklist bl WHERE RIGHT(REGEXP_REPLACE(bl.phone, '[^0-9]', '', 'g'), 10) = m.phone10)) ORDER BY at LIMIT ${LIMIT}`),
  ] };
}

async function ivr(db, days) {
  if (!(await has(db, 'ivr_calls'))) return { stats: {}, checks: [] };
  await require('./ivrProvider').ensureTables(db);
  const since = `NOW() - ($1::int * INTERVAL '1 day')`;
  const stats = (await db(`SELECT COUNT(*) FILTER (WHERE i.status IN ('placed', 'answered'))::int AS placed, COUNT(*) FILTER (WHERE p.outcome = 'answered' OR i.result IS NOT NULL)::int AS answered,
      COUNT(*) FILTER (WHERE p.outcome = 'missed')::int AS missed, COUNT(*) FILTER (WHERE i.result = 'confirmed')::int AS pressed_1, COUNT(*) FILTER (WHERE i.result = 'address_change')::int AS pressed_2,
      COUNT(*) FILTER (WHERE i.result = 'cancel_requested')::int AS pressed_3, COUNT(*) FILTER (WHERE i.status = 'failed')::int AS failed, ROUND(AVG(p.seconds) FILTER (WHERE p.outcome = 'answered'))::int AS avg_secs
      FROM ivr_calls i LEFT JOIN LATERAL (SELECT outcome, seconds FROM ivr_provider_calls x WHERE x.ivr_call_id = i.id LIMIT 1) p ON TRUE WHERE NOT i.is_test AND i.placed_at > ${since}`, [days]))[0];
  const check = async (key, label, meaning, sql) => ({ key, label, meaning, rows: await db(sql, [days]) });
  const rec = `(SELECT x.provider_log_id FROM ivr_provider_calls x WHERE x.ivr_call_id = i.id AND x.recording_url IS NOT NULL LIMIT 1) AS recording,
      (SELECT x.transcript_redacted FROM ivr_provider_calls x WHERE x.ivr_call_id = i.id LIMIT 1) AS transcript`;
  return { stats, checks: [
    await check('ivr_key_no_call', 'Pressed 2 or 3, nobody called', 'The customer asked to change the address or cancel over 2 hours ago. The order is still open and no call is saved since.',
      `SELECT o.order_name, i.result_at AS at, CASE i.result WHEN 'cancel_requested' THEN 'pressed 3, cancel' ELSE 'pressed 2, address' END AS detail, ${rec} FROM ivr_calls i JOIN orders_master o ON o.id = i.order_id
        WHERE NOT i.is_test AND i.result IN ('cancel_requested', 'address_change') AND i.result_at > ${since} AND i.result_at < NOW() - INTERVAL '2 hours' AND ${open} AND ${noCall('i.result_at')} ORDER BY i.result_at LIMIT ${LIMIT}`),
    await check('ivr_confirm_not_saved', 'Pressed 1, order still open', 'The customer pressed 1 but the order was not marked confirmed.',
      `SELECT o.order_name, i.result_at AS at, COALESCE(i.note, '') AS detail, ${rec} FROM ivr_calls i JOIN orders_master o ON o.id = i.order_id
        WHERE NOT i.is_test AND i.result = 'confirmed' AND i.result_at > ${since} AND ${open} ORDER BY i.result_at LIMIT ${LIMIT}`),
    await check('ivr_answered_no_key', 'Picked up, pressed nothing', 'The customer answered but pressed no key. The order is still open and no call is saved since. Listen to see why.',
      `SELECT DISTINCT ON (o.id) o.order_name, i.placed_at AS at, p.seconds || ' s on the line' AS detail, CASE WHEN p.recording_url IS NOT NULL THEN p.provider_log_id END AS recording, p.transcript_redacted AS transcript
         FROM ivr_calls i JOIN ivr_provider_calls p ON p.ivr_call_id = i.id JOIN orders_master o ON o.id = i.order_id
        WHERE NOT i.is_test AND i.result IS NULL AND p.outcome = 'answered' AND i.placed_at > ${since} AND ${open} AND ${noCall('i.placed_at')} ORDER BY o.id, i.placed_at DESC LIMIT ${LIMIT}`),
  ] };
}

async function run(db, { days = 7 } = {}) {
  const d = Math.max(1, Math.min(31, Math.round(Number(days)) || 7));
  const last = (await has(db, 'ivr_provider_calls')) ? (await db(`SELECT MAX(call_time) AS t FROM ivr_provider_calls`))[0].t : null;
  return { days: d, provider_log_up_to: last, whatsapp: await whatsapp(db, d), ivr: await ivr(db, d) };
}

module.exports = { run };
