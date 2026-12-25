// WhatsApp and IVR numbers for the admin, the IVR keypress heartbeat, and the two switched-off recovery helpers. Read-only.
const { istStart, istDate } = require('./kpi');
const productsLib = require('./products');
const overview = require('./overview');

// Only real COD tea orders count. $3 = minimum price, $4 = tea title prefixes.
const clean = (col) => `EXISTS (SELECT 1 FROM orders_master o WHERE o.id = ${col} AND COALESCE(o.is_duplicate, FALSE) = FALSE ${overview.BASE_WHERE})`;

const HOUR = 3600e3, DAY = 864e5;
const pct = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : null);
const istHour = (d) => new Date(new Date(d).getTime() + 19800000).getUTCHours();
const ids = (rows) => new Set(rows.map(r => r.order_id));

// "Not on WhatsApp" is often reported after the message was accepted: it keeps status 'sent' with an error code and is never delivered.
const undeliverable = (p) => `(${p}status = 'failed' OR (${p}error_code IS NOT NULL AND ${p}delivered_at IS NULL AND ${p}read_at IS NULL))`;

// Which of these orders each channel touched.
async function marks(db, orderIds) {
  await require('./waBridge').ensureTables(db);
  await require('./ivrDb').ensureTables(db);
  const [wa, tap, ivr] = await Promise.all([
    db(`SELECT order_id, bool_or(sent_at IS NOT NULL) AS sent, bool_or(delivered_at IS NOT NULL OR read_at IS NOT NULL) AS delivered FROM wa_messages WHERE order_id = ANY($1) AND step <= 4 AND NOT is_test GROUP BY order_id`, [orderIds]),
    db(`SELECT DISTINCT order_id FROM wa_events WHERE order_id = ANY($1) AND event IN ('clicked_confirm','clicked_cancel','clicked_change_address','replied_text')`, [orderIds]),
    db(`SELECT order_id, bool_or(result IS NOT NULL) AS pressed FROM ivr_calls WHERE order_id = ANY($1) AND NOT is_test AND status NOT IN ('failed','skipped','failed_system') GROUP BY order_id`, [orderIds]),
  ]);
  return { waSent: ids(wa.filter(r => r.sent)), waDelivered: ids(wa.filter(r => r.delivered)), waTapped: ids(tap), ivrDialled: ids(ivr), ivrPressed: ids(ivr.filter(r => r.pressed)) };
}

async function whatsapp(db, start, end, now = new Date()) {
  const p = [start, end, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES];
  // sent = it left us (a delivery or read report proves it too), so delivered, read and undeliverable are all parts of sent
  const sent = '(m.sent_at IS NOT NULL OR m.delivered_at IS NOT NULL OR m.read_at IS NOT NULL)';
  const [m] = await db(`SELECT COUNT(*) FILTER (WHERE ${sent})::int AS sent, COUNT(*) FILTER (WHERE m.delivered_at IS NOT NULL OR m.read_at IS NOT NULL)::int AS delivered,
      COUNT(*) FILTER (WHERE m.read_at IS NOT NULL)::int AS read, COUNT(*) FILTER (WHERE ${sent} AND ${undeliverable('m.')})::int AS undeliverable,
      COUNT(*) FILTER (WHERE m.status = 'failed' AND NOT ${sent})::int AS rejected
      FROM wa_messages m WHERE m.step <= 4 AND NOT m.is_test AND m.created_at >= $1 AND m.created_at < $2 AND ${clean('m.order_id')}`, p);
  const steps = await db(`SELECT m.step, COUNT(DISTINCT e.order_id)::int AS confirmed FROM wa_events e JOIN wa_messages m ON m.send_id = e.send_id
      WHERE e.event = 'clicked_confirm' AND e.applied = 'confirmed_order' AND NOT m.is_test AND e.at >= $1 AND e.at < $2 AND ${clean('e.order_id')} GROUP BY m.step ORDER BY m.step`, p);
  const buttons = await db(`SELECT e.event, COUNT(DISTINCT e.order_id)::int AS orders FROM wa_events e JOIN wa_messages m ON m.send_id = e.send_id
      WHERE e.event IN ('clicked_confirm','clicked_change_address','clicked_cancel') AND NOT m.is_test AND e.at >= $1 AND e.at < $2 AND ${clean('e.order_id')} GROUP BY e.event`, p);
  const dayStart = istStart(istDate(now));
  const stuck = await db(`SELECT o.order_name, m.created_at,
        (SELECT MIN(x.t) FROM (SELECT MIN(placed_at) AS t FROM ivr_calls WHERE order_id = o.id AND NOT is_test UNION ALL SELECT MIN(created_at) FROM lead_call_log WHERE order_id = o.id) x) AS followed_at
      FROM wa_messages m JOIN orders_master o ON o.id = m.order_id
      WHERE m.step = 0 AND ${undeliverable('m.')} AND NOT m.is_test AND m.created_at >= $1 AND o.confirmation_status = 'pending' ORDER BY m.created_at DESC LIMIT 100`, [dayStart]);
  return {
    ...m, delivered_pct: pct(m.delivered, m.sent), read_pct: pct(m.read, m.sent),
    confirmed_by_message: steps.map(s => ({ message: s.step + 1, confirmed: s.confirmed })),
    buttons: Object.fromEntries(buttons.map(b => [b.event.replace('clicked_', ''), b.orders])),
    undeliverable_today: stuck.map(r => ({ order_name: r.order_name, minutes: Math.round((now - new Date(r.created_at)) / 60000), followed: !!r.followed_at, late: !r.followed_at && now - new Date(r.created_at) > 15 * 60000 })),
  };
}

async function ivr(db, start, end, now = new Date()) {
  const p = [start, end, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES];
  const real = "c.status NOT IN ('failed','skipped','failed_system')";
  // one order is counted once: eligible = dialled, or skipped by the IVR and left to a person
  const [x] = await db(`SELECT COUNT(DISTINCT c.order_id) FILTER (WHERE ${real} OR c.status = 'skipped')::int AS eligible,
      COUNT(DISTINCT c.order_id) FILTER (WHERE ${real})::int AS dialled, COUNT(DISTINCT c.order_id) FILTER (WHERE ${real} AND c.result IS NOT NULL)::int AS answered,
      COUNT(DISTINCT c.order_id) FILTER (WHERE ${real} AND c.result = 'confirmed' AND c.applied)::int AS key1_confirmed
      FROM ivr_calls c WHERE NOT c.is_test AND c.placed_at >= $1 AND c.placed_at < $2 AND ${clean('c.order_id')}`, p);
  const backs = await db(`SELECT c.order_id, c.result, c.result_at, (SELECT MIN(g.created_at) FROM lead_call_log g WHERE g.order_id = c.order_id AND g.created_at > c.result_at) AS called_at
      FROM ivr_calls c WHERE NOT c.is_test AND c.result IN ('address_change','cancel_requested') AND c.result_at >= $1 AND c.result_at < $2 AND ${clean('c.order_id')}`, [start, end, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES]);
  const mins = backs.filter(b => b.called_at).map(b => (new Date(b.called_at) - new Date(b.result_at)) / 60000);
  return {
    eligible: x.eligible, dialled: x.dialled, left_to_person: x.eligible - x.dialled, answered: x.answered, no_key: x.dialled - x.answered, key1_confirmed: x.key1_confirmed,
    callbacks: { asked: backs.length, called: mins.length, within_60_min: mins.filter(v => v <= 60).length, within_60_pct: pct(mins.filter(v => v <= 60).length, backs.length), waiting: backs.length - mins.length },
  };
}

// Calls going out but no key press arriving at all for 2 hours means the webhook is probably broken.
async function heartbeat(db, now = new Date()) {
  await require('./ivrDb').ensureTables(db);
  const since = new Date(now.getTime() - 2 * HOUR);
  const [r] = await db(`SELECT (SELECT COUNT(*) FROM ivr_calls WHERE NOT is_test AND status NOT IN ('failed','skipped','failed_system') AND placed_at >= $1 AND placed_at < $2)::int AS calls,
      (SELECT COUNT(*) FROM ivr_keypress_log WHERE received_at >= $1)::int AS presses, (SELECT MAX(received_at) FROM ivr_keypress_log) AS last_press`, [since, new Date(now.getTime() - 10 * 60000)]);
  const hour = istHour(now);
  const alert = hour >= 11 && hour < 21 && r.calls >= 20 && r.presses === 0;      // from 11 AM, so two working hours have passed
  return { alert, calls_2h: r.calls, presses_2h: r.presses, last_press: r.last_press };
}

// SWITCHED OFF unless IVR_RECOVERY=on. Orders to add to the IVR's backup list between 9 AM and 7 PM:
// message 3 went out 30 minutes ago with no tap or reply, or the first message could not be delivered.
async function recoveryIds(db, now = new Date(), env = process.env) {
  if (String(env.IVR_RECOVERY || '').toLowerCase() !== 'on') return [];
  const hour = istHour(now);
  if (hour < 9 || hour >= 19) return [];
  const rows = await db(`SELECT o.id FROM orders_master o WHERE o.confirmation_status = 'pending' AND UPPER(COALESCE(o.payment_method,'')) = 'COD' AND o.created_at >= $1
      AND EXISTS (SELECT 1 FROM wa_messages m WHERE m.order_id = o.id AND NOT m.is_test AND ((m.step = 0 AND ${undeliverable('m.')}) OR (m.step = 2 AND m.sent_at <= $2)))
      AND NOT EXISTS (SELECT 1 FROM wa_events e WHERE e.order_id = o.id AND e.event IN ('clicked_confirm','clicked_cancel','clicked_change_address','replied_text'))
      AND NOT EXISTS (SELECT 1 FROM ivr_calls c WHERE c.order_id = o.id AND NOT c.is_test AND c.status NOT IN ('failed','failed_system'))
      ORDER BY o.created_at DESC LIMIT 100`, [new Date(now.getTime() - 2 * DAY), new Date(now.getTime() - 30 * 60000)]);
  return rows.map(r => r.id);
}

module.exports = { marks, whatsapp, ivr, heartbeat, recoveryIds };
