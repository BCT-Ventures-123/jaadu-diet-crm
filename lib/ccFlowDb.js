// Database side of the call-centre fast flow (lib/ccFlow.js holds the rules): the dial log, the Call now / Backlog lists and the rows for the two reports.
const cfg = require('./config');
const flow = require('./ccFlow');
const productsLib = require('./products');

// What the customer did with a WhatsApp message, as lib/waBridge.js records it.
const TAP_EVENTS = ['clicked_confirm', 'clicked_cancel', 'clicked_change_address', 'replied_text'];

let ready = false;
async function ensureTables(db) {
  if (ready) return;
  await db(`CREATE TABLE IF NOT EXISTS cc_flow_dials (id BIGSERIAL PRIMARY KEY, order_id UUID NOT NULL, agent_name TEXT, dialled_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db(`CREATE INDEX IF NOT EXISTS cc_flow_dials_order_idx ON cc_flow_dials (order_id, dialled_at)`);
  ready = true;
}
const _reset = () => { ready = false; };

// The moment an agent pressed Call on an order (the page records it before dialling). Two clicks within 20 seconds are one dial.
async function logDial(db, orderId, agentName, now = new Date()) {
  await ensureTables(db);
  const r = await db(`INSERT INTO cc_flow_dials (order_id, agent_name, dialled_at)
      SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM cc_flow_dials WHERE order_id = $1 AND dialled_at > $3::timestamptz - INTERVAL '20 seconds') RETURNING id`, [orderId, String(agentName || '').slice(0, 80), new Date(now)]);
  return { logged: r.length > 0 };
}

// Every open fast-flow order the lists can show: the call centre's, and (owner 2026-12-11) Aman's duty orders (ccFlow.flowOwned). The same rules as the Fresh list view (v_cc_fresh_leads) except that a callback in the future does not hide the order (the lists decide that themselves).
async function openOrders(db, now = new Date(), env = process.env) {
  await ensureTables(db);
  const s = flow.settings(env);
  // Aman's new role (lib/amanRole.js): repeat customers' orders go to the call centre too, so its lists must show them (before, Aman's Repeat tab did). Duplicate orders stay with Aman and out of these lists.
  const all = require('./amanRole').settings(env).on;
  const repeatRules = all ? `AND (COALESCE(o.is_duplicate, FALSE) = FALSE OR o.assigned_to = 'CC')` : `AND COALESCE(o.is_duplicate, FALSE) = FALSE AND COALESCE(o.is_repeat_customer, FALSE) = FALSE`;
  const earlierRule = all ? '' : `AND NOT EXISTS (SELECT 1 FROM orders_master p WHERE p.customer_phone = o.customer_phone AND p.id <> o.id AND p.created_at < o.created_at AND COALESCE(p.order_status, 'new') <> 'cancelled')`;
  return db(`SELECT o.id, o.shopify_order_id, o.order_name, o.customer_name, o.customer_phone, o.shipping_city, o.shipping_province, o.shipping_zip, o.total_price, o.payment_method, o.line_items,
      o.risk_score, o.risk_flags, o.is_duplicate, o.address_is_short, o.call_attempts, o.last_call_at, o.lead_locked_by, o.lead_locked_at, o.utm_source, o.utm_campaign, o.created_at,
      EXTRACT(EPOCH FROM (NOW() - COALESCE(o.shopify_created_at, o.created_at)))/60 AS age_minutes, o.shipping_address1, o.shipping_address2, o.callback_at, o.callback_note,
      COALESCE(o.shopify_created_at, o.created_at) AS order_at, o.assigned_to, o.risk_score,
      (SELECT COUNT(*)::int FROM lead_call_log g WHERE g.order_id = o.id AND g.disposition = ANY($1)) AS flow_attempts,
      (SELECT MAX(g.created_at) FROM lead_call_log g WHERE g.order_id = o.id AND g.disposition = ANY($1)) AS flow_last_call_at,
      (SELECT MIN(d.dialled_at) FROM cc_flow_dials d WHERE d.order_id = o.id) AS flow_first_dial_at
    FROM orders_master o
    WHERE (o.assigned_to = 'CC' OR (o.assigned_to = 'InHouse' AND COALESCE(o.risk_score, 0) < 40 AND COALESCE(o.shopify_created_at, o.created_at) >= $3::timestamptz))
      AND o.confirmation_status = 'pending' AND o.order_status = 'new'
      ${repeatRules} AND COALESCE(o.dnc, FALSE) = FALSE AND ${require('./queueGuard').notBlacklisted('o')}
      AND UPPER(COALESCE(o.payment_method, 'COD')) = 'COD'
      AND COALESCE(o.shopify_created_at, o.created_at) >= $2::timestamptz
      ${earlierRule}
      AND ${productsLib.callableSql('o')}
    ORDER BY COALESCE(o.shopify_created_at, o.created_at) ASC LIMIT 2000`, [cfg.CALL_DISPOSITIONS, cfg.CALLING_STARTED_ON + 'T00:00:00+05:30', s.dutyFrom]);
}
// team: 'cc' (the call centre's page), 'aman' (Aman's page) or null (admin: everything). "Call now" shows the viewer's own new orders.
// The backlog shows every leftover of both owners, so the call centre clears Aman's Saturday on Sunday - but NOT the other way
// round while Aman's new role is on (lib/amanRole.js): his whole day is the 30 leads he is given, so the call centre's backlog
// is not his to work and must not appear on his page (owner 2026-12-18: "Aman ko kuch nahi jayega, bas purana wala 30").

// { active, banner, live: [row + flow], backlog: [row + flow], callbacks_waiting: n } for right now.
async function lists(db, now = new Date(), env = process.env, team = null) {
  const s = flow.settings(env);
  const amanOnly = require('./amanRole').settings(env).on && team === 'aman';      // his page shows his own work and nothing else
  const out = { active: flow.active(now, s), banner: flow.bannerFor(now, s), now: new Date(now).toISOString(), live: [], backlog: [], flow_from: s.flowFrom, flow_to: new Date(s.flowTo.getTime() - 86400e3), steps: { call1_min: s.call1Min, wa2_min: s.wa2Min, call2_min: s.call2Min }, callbacks_waiting: 0, later_waiting: 0 };
  if (team === 'aman') out.by_date = [];                                          // Aman's By date tab: every open order of both teams; the page shows one order date at a time
  if (!out.active) return out;
  for (const row of await openOrders(db, now, env)) {
    if (out.by_date) out.by_date.push({ ...row, owner_team: ownerOf(row.assigned_to) });
    if (!flow.flowOwned(row, s)) continue;
    if (amanOnly && ownerOf(row.assigned_to) !== 'aman') continue;
    const p = flow.place({ created_at: row.order_at, attempts: row.flow_attempts, callback_at: row.callback_at, last_call_at: row.flow_last_call_at }, now, s);
    if (p.where === 'backlog') out.backlog.push({ ...row, flow: { reason: p.reason } });
    else if (p.where === 'live' && team && ownerOf(row.assigned_to) !== team) { if (flow.parts(row.order_at).key < flow.parts(now).key) out.backlog.push({ ...row, flow: { reason: 'other_team' } }); }
    else if (p.where === 'live') out.live.push({ ...row, flow: { step: p.step, rank: p.rank, due: p.due.toISOString(), due_ms: p.due_ms, t0: p.t0.toISOString(), call1: p.call1.toISOString(), wa2: p.wa2.toISOString(), call2: p.call2.toISOString() } });
    else if (p.where === 'callback' && (!team || ownerOf(row.assigned_to) === team)) out.callbacks_waiting++;
    else if (p.where === 'later' && (!team || ownerOf(row.assigned_to) === team)) out.later_waiting++;
  }
  out.live.sort(flow.byWork);                                                   // live orders first, then the night orders (owner 2026-12-18)
  out.backlog.sort(flow.backlogOrder(now));                                     // first and second calls first, newest first
  if (out.by_date) out.by_date.sort((a, b) => (a.flow_attempts || 0) - (b.flow_attempts || 0) || new Date(a.flow_last_call_at || 0) - new Date(b.flow_last_call_at || 0));   // never called first, then the longest untouched
  const priority = require('./priority');
  for (const r of [...out.live, ...out.backlog, ...(out.by_date || [])]) r.tier = priority.tierOf({ created_at: r.order_at, attempts: r.flow_attempts, callback_at: r.callback_at }, now, s.maxCalls);
  if (require('./agents').enabled('prioritizer', env)) for (const list of [out.live, out.backlog]) list.sort((a, b) => priority.compareTiers(a.tier, b.tier));
  return out;
}

// IVR BACKUP (owner 2026-12-11): a new order placed in the working hours whose team is on duty, where nobody has pressed Call
// IVR_BACKUP_MINUTES (6) after the order, gets one IVR call as its call 1. The IVR is a backup only: it never calls an order a person is about to call.
// duty: { cc: bool, aman: bool } from lib/duty.js. Returns the order ids, the longest waiting first.
async function backupCandidates(db, now = new Date(), env = process.env, duty = {}) {
  const s = flow.settings(env);
  if (!flow.active(now, s)) return [];
  const t = new Date(now).getTime(), out = [];
  for (const row of await openOrders(db, now, env)) {
    if (!flow.flowOwned(row, s) || !flow.inHours(row.order_at, s)) continue;               // night orders are the first list of the next login: people call them
    if (!duty[ownerOf(row.assigned_to)]) continue;                                           // the owner's team is not logged in: the cover rules decide
    if (Number(row.flow_attempts || 0) > 0 || row.flow_first_dial_at) continue;               // a person already called, or pressed Call
    if (t - new Date(row.order_at).getTime() < s.backupMin * 60000) continue;
    const p = flow.place({ created_at: row.order_at, attempts: 0, callback_at: row.callback_at }, now, s);
    if (p.where === 'live' && p.step === 1) out.push(row.id);
  }
  return out;
}

// The page's own dial record and the 9ance record of the same click are one dial (within 90 seconds).
const sameClick = (list) => list.filter((t, i) => i === 0 || t - list[i - 1] > 90e3);
const decidedBy = (actor, role, changeAddr) => {
  if (changeAddr) return 'whatsapp';
  const a = String(actor || '').toLowerCase();
  if (a === 'whatsapp' || a === 'whatsapp_late') return 'whatsapp';
  if (a === 'ivr_call' || a === 'ivr_late') return 'ivr';
  if (role === 'agent') return 'call_centre';
  if (role === 'aman' || role === 'admin') return 'aman';
  return a ? 'other' : null;
};

// Who an order was routed to. The report covers every COD order, not only the call centre's (owner 2026-12-11),
// so each row carries its owner and the page can filter and download by it. orders_master.assigned_to is
// 'CC' / 'InHouse' / 'unassigned'; anything unrecognised is counted as unassigned rather than silently dropped.
const ownerOf = (a) => { const v = String(a == null ? '' : a).trim(); return v.toUpperCase() === 'CC' ? 'cc' : v.toLowerCase() === 'inhouse' ? 'aman' : 'unassigned'; };

// Rows for lib/ccFlow.buildReports: real COD tea orders (no test, at least the minimum price) placed on flow
// days in the range, whoever they were routed to. Aman's orders have no 1 / 3 / 5 / 10 minute timeline of
// their own, so their speed columns come out blank; they are here to be counted and for their outcome.
async function reportRows(db, range, env = process.env) {
  await ensureTables(db);
  const s = flow.settings(env);
  const lo = new Date(Math.max(range.start.getTime(), s.flowFrom.getTime())), hi = new Date(Math.min(range.end.getTime(), s.flowTo.getTime()));
  if (!(hi > lo)) return { rows: [], s };
  const ITEMS = `(CASE WHEN jsonb_typeof(o.line_items) = 'array' THEN o.line_items ELSE '[]'::jsonb END)`;
  const TEST = `(LOWER(TRIM(COALESCE(o.customer_name,''))) IN ('test test','test','test order','dummy') OR COALESCE(o.customer_name,'') ~* '^\\s*test\\M')`;
  const orders = await db(`SELECT o.id, o.order_name, o.total_price AS amount, o.confirmation_status AS status, o.callback_at, o.assigned_to, COALESCE(o.shopify_created_at, o.created_at) AS order_at,
        COALESCE(o.confirmed_at, o.cancelled_at) AS decided_fallback,
        (SELECT e.actor FROM order_status_events e WHERE e.order_id = o.id AND e.event_type IN ('confirmed','cancelled') ORDER BY e.created_at DESC LIMIT 1) AS actor,
        (SELECT e.created_at FROM order_status_events e WHERE e.order_id = o.id AND e.event_type IN ('confirmed','cancelled') ORDER BY e.created_at DESC LIMIT 1) AS decided_at,
        (SELECT ag.role FROM agents ag WHERE ag.display_name = (SELECT e.actor FROM order_status_events e WHERE e.order_id = o.id AND e.event_type IN ('confirmed','cancelled') ORDER BY e.created_at DESC LIMIT 1) ORDER BY ag.is_active DESC, ag.role LIMIT 1) AS role,
        (SELECT json_agg(json_build_object('t', g.created_at, 'd', g.disposition) ORDER BY g.created_at) FROM lead_call_log g WHERE g.order_id = o.id AND g.disposition = ANY($3)) AS calls,
        (SELECT array_agg(d.dialled_at ORDER BY d.dialled_at) FROM cc_flow_dials d WHERE d.order_id = o.id) AS dials
      FROM orders_master o
      WHERE COALESCE(o.shopify_created_at, o.created_at) >= $1 AND COALESCE(o.shopify_created_at, o.created_at) < $2
        AND UPPER(COALESCE(o.payment_method,'')) = 'COD' AND COALESCE(o.converted_to_prepaid, FALSE) = FALSE AND NOT ${TEST}
        AND o.total_price >= $4 AND EXISTS (SELECT 1 FROM jsonb_array_elements(${ITEMS}) li, unnest($5::text[]) p WHERE starts_with(COALESCE(li->>'title',''), p))
        AND ${productsLib.callableSql('o')}
      ORDER BY COALESCE(o.shopify_created_at, o.created_at)`, [lo, hi, cfg.CALL_DISPOSITIONS, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES]);
  const ids = orders.map(o => o.id);
  const wa = new Map(), n9 = new Map(), chg = new Set(), taps = new Map();
  if (ids.length) {
    try { (await db(`SELECT order_id, step, sent_at, send_id FROM wa_messages WHERE order_id = ANY($1) AND NOT is_test AND sent_at IS NOT NULL AND step <= 4 ORDER BY sent_at`, [ids])).forEach(m => { if (!wa.has(m.order_id)) wa.set(m.order_id, []); wa.get(m.order_id).push({ step: m.step, at: m.sent_at, send_id: m.send_id }); }); } catch (e) { /* no WhatsApp tables yet */ }
    // What the customer did with a message: the tap carries the send_id, so it can be tied to message 1 or message 2.
    try { (await db(`SELECT order_id, event, at, send_id FROM wa_events WHERE order_id = ANY($1) AND event = ANY($2) AND at IS NOT NULL ORDER BY at`, [ids, TAP_EVENTS])).forEach(e => { if (!taps.has(e.order_id)) taps.set(e.order_id, []); taps.get(e.order_id).push({ event: e.event, at: e.at, send_id: e.send_id }); }); } catch (e) { /* no WhatsApp tables yet */ }
    try { (await db(`SELECT order_id, initiated_at FROM nineance_calls WHERE order_id = ANY($1) AND initiated_at IS NOT NULL ORDER BY initiated_at`, [ids])).forEach(m => { if (!n9.has(m.order_id)) n9.set(m.order_id, []); n9.get(m.order_id).push(m.initiated_at); }); } catch (e) { /* 9ance not set up */ }
    try { (await db(`SELECT DISTINCT order_id FROM wa_events WHERE order_id = ANY($1) AND event = 'clicked_change_address'`, [ids])).forEach(x => chg.add(x.order_id)); } catch (e) { /* no WhatsApp tables yet */ }
  }
  const rows = orders.map(o => ({
    id: o.id, order_name: o.order_name, order_at: o.order_at, amount: o.amount, status: o.status, callback_at: o.callback_at, owner: ownerOf(o.assigned_to),
    calls: o.calls || [], dials: sameClick([...(o.dials || []), ...(n9.get(o.id) || [])].map(x => new Date(x)).sort((a, b) => a - b)), wa_sent: wa.get(o.id) || [], wa_taps: taps.get(o.id) || [],
    decided_at: o.decided_at || o.decided_fallback, decided_by: o.status === 'pending' ? null : decidedBy(o.actor, o.role, o.status === 'confirmed' && chg.has(o.id)),
  }));
  return { rows, s };
}

module.exports = { ensureTables, logDial, openOrders, lists, backupCandidates, reportRows, decidedBy, sameClick, ownerOf, _reset };

