// Checkpoint report (12, 2, 5 and 6 PM) and the admin's combined numbers. Read-only for orders; it only writes its own snapshot table.
//   Base: real COD tea orders, duplicates left out. Every order is counted once; calls are never counted as orders.
//   A day is fixed: Fresh = placed from 00:00 IST that day up to the checkpoint. Old = placed before 00:00 (up to 7 days) and not
//   confirmed or cancelled when the day began. So the counts only build up during the day.
//   All checkpoints of one day are worked out together from the same data, so they always agree with each other.
//   Confirmed = the single source in orders_master.confirmed_by (migrations/008). Status, calls and touches are "as at the checkpoint".
const overview = require('./overview');
const productsLib = require('./products');
const ccFlow = require('./ccFlow');
const cfg = require('./config');
const { SOURCES } = require('./confirmSource');

const DAY = 864e5, HOUR = 3600e3, TZ = 'Asia/Kolkata', VERSION = 2;
const SLOTS = [12, 14, 17, 18];
const SCOPES = ['cc', 'aman', 'all'];
const SOURCE_OF_SCOPE = { cc: 'call_centre', aman: 'aman' };
const ROLE_OF_SCOPE = { cc: ['agent'], aman: ['aman'], all: ['agent', 'aman', 'admin'] };
const LOG_SLACK = 5 * 60000;      // the call is logged a moment after the confirm it records

const pct = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : null);
const istDate = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
const istStart = (date) => new Date(date + 'T00:00:00+05:30');
const istHour = (d) => new Date(new Date(d).getTime() + 19800000).getUTCHours();
const daysBack = (n, now) => Array.from({ length: n }, (_, i) => istDate(new Date(now.getTime() - (n - 1 - i) * DAY)));

const ROWS_SQL = `
  SELECT o.id, o.confirmation_status AS status, o.confirmed_by, o.assigned_to AS team, o.shipping_province AS province,
         o.cancel_reason_code, o.cancellation_reason, COALESCE(o.shopify_created_at, o.created_at) AS placed,
         o.confirmed_at, o.cancelled_at, o.unreachable_at, o.updated_at, o.callback_at,
         o.payment_method, o.total_price, o.converted_to_prepaid, o.customer_name, o.line_items,
         (SELECT COALESCE(json_agg(json_build_object('t', g.created_at, 'role', ag.role, 'who', ag.display_name, 'd', g.disposition) ORDER BY g.created_at), '[]'::json)
            FROM lead_call_log g LEFT JOIN agents ag ON ag.id = g.agent_id WHERE g.order_id = o.id AND g.disposition = ANY($5)) AS calls,
         (SELECT MIN(m.sent_at) FROM wa_messages m WHERE m.order_id = o.id AND NOT m.is_test
             AND NOT (m.error_code IS NOT NULL AND m.delivered_at IS NULL AND m.read_at IS NULL)) AS first_wa,
         (SELECT MIN(c.placed_at) FROM ivr_calls c WHERE c.order_id = o.id AND NOT c.is_test AND c.status NOT IN ('skipped','failed','failed_system')) AS first_ivr
    FROM orders_master o
   WHERE COALESCE(o.shopify_created_at, o.created_at) >= $1 AND COALESCE(o.shopify_created_at, o.created_at) < $2
     AND COALESCE(o.is_duplicate, FALSE) = FALSE
     ${overview.BASE_WHERE}`;

async function loadRows(db, start, end) {
  await require('./waBridge').ensureTables(db);
  await require('./ivrDb').ensureTables(db);
  const rows = await db(ROWS_SQL, [start, end, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES, cfg.CALL_DISPOSITIONS]);
  return rows.map(prepare);
}

// A wrong number cannot be reached, so it is counted with Unreachable.
function prepare(row) {
  const r = row.status === 'wrong_number' ? { ...row, status: 'unreachable' } : row;
  const at = (v) => (v ? new Date(v) : null);
  const placed = new Date(r.placed);
  const calls = (r.calls || []).map(c => ({ t: new Date(c.t), role: c.role, who: c.who, connected: cfg.CONNECTED_DISPOSITIONS.includes(c.d) }));
  return {
    ...r, placed, calls, firstWa: at(r.first_wa), firstIvr: at(r.first_ivr),
    confirmedAt: r.status === 'confirmed' ? at(r.confirmed_at) || placed : null,
    cancelledAt: r.status === 'cancelled' ? at(r.cancelled_at) || at(r.updated_at) || placed : null,
    unreachableAt: r.status === 'unreachable' ? at(r.unreachable_at) || at(r.updated_at) || placed : null,
  };
}

// The status the order had at a moment. An unknown status is returned as 'other' so the audit can see it.
function statusAt(o, cut) {
  if (o.status === 'pending') return 'pending';
  const at = { confirmed: o.confirmedAt, cancelled: o.cancelledAt, unreachable: o.unreachableAt }[o.status];
  if (at === undefined) return 'other';
  return at && at < cut ? o.status : 'pending';
}
const closedAt = (o) => o.confirmedAt || o.cancelledAt;

// When all four calls should have been made: 5 PM of the day the order's clock started (the next day for a late afternoon order).
function fourCallDeadline(placed, flow) {
  const t0 = ccFlow.startOf(placed, flow);
  let due = istStart(istDate(t0)).getTime() + flow.call4AtMin * 60000;
  if (t0.getTime() + flow.call3Min * 60000 > due) due += DAY;
  return new Date(due);
}

const NUMBERS = ['orders', 'attempts', 'tried', 'connected', 'confirmed', 'team_confirmed', 'cancelled', 'unreachable', 'pending', 'other_status', 'not_called', 'untouched_any',
  'discipline_need', 'discipline_done', 'cc_connected', 'aman_connected', 'cc_without_call', 'aman_without_call'];
const emptyCell = () => ({ ...Object.fromEntries(NUMBERS.map(k => [k, 0])), by_source: Object.fromEntries(SOURCES.map(s => [s, 0])) });

function cellOf(list, windowStart, cut, scope, flow) {
  const c = emptyCell(), roles = ROLE_OF_SCOPE[scope], source = SOURCE_OF_SCOPE[scope];
  for (const o of list) {
    const from = windowStart(o);
    const inWindow = o.calls.filter(x => roles.includes(x.role) && x.t >= from && x.t < cut);
    const connectedBy = (role) => o.calls.some(x => x.role === role && x.connected && x.t < cut.getTime() + LOG_SLACK);
    c.orders++;
    c.attempts += inWindow.length;
    if (inWindow.length) c.tried++; else c.not_called++;
    if (inWindow.some(x => x.connected)) c.connected++;
    const s = statusAt(o, cut);
    c[s === 'other' ? 'other_status' : s]++;
    const ccc = connectedBy('agent'), amc = connectedBy('aman');
    if (ccc) c.cc_connected++;
    if (amc) c.aman_connected++;
    if (s === 'confirmed') {
      if (c.by_source[o.confirmed_by] !== undefined) c.by_source[o.confirmed_by]++;
      if (scope === 'all' || o.confirmed_by === source) c.team_confirmed++;
      if (o.confirmed_by === 'call_centre' && !ccc) c.cc_without_call++;
      if (o.confirmed_by === 'aman' && !amc) c.aman_without_call++;
    }
    const before = o.calls.filter(x => x.t < cut);
    if (!before.length && !(o.firstIvr && o.firstIvr < cut) && !(o.firstWa && o.firstWa < cut)) c.untouched_any++;
    // 4-attempt discipline: only orders whose four-call schedule has fully passed, still open and never reached by then
    const due = fourCallDeadline(o.placed, flow);
    if (due < cut && !(closedAt(o) && closedAt(o) < due) && !before.some(x => x.connected && x.t < due)) {
      c.discipline_need++;
      if (before.length >= (flow.maxCalls || 4)) c.discipline_done++;
    }
  }
  return c;
}

// One checkpoint of one day for one team. null = that time has not come yet.
function checkpoint(rows, date, slot, scope, now = new Date(), flow = ccFlow.settings(process.env)) {
  const start = istStart(date), cut = new Date(start.getTime() + slot * HOUR);
  if (cut > now) return null;
  const mine = (o) => scope === 'all' || (scope === 'cc' ? o.team === 'CC'
    : o.team === 'InHouse' || o.calls.some(c => c.role === 'aman' && c.t >= start && c.t < cut));      // Aman's own leads, plus what he covers (Saturday)
  const base = rows.filter(o => o.placed < cut && mine(o));
  const fresh = base.filter(o => o.placed >= start);
  const old = base.filter(o => o.placed < start && o.placed >= new Date(start.getTime() - 7 * DAY) && !(closedAt(o) && closedAt(o) < start));
  const inFresh = new Set(fresh.map(o => o.id));
  return { v: VERSION, fresh: cellOf(fresh, (o) => o.placed, cut, scope, flow), old: cellOf(old, () => start, cut, scope, flow), overlap: old.filter(o => inFresh.has(o.id)).length };
}

function addCells(a, b) {
  const out = emptyCell();
  for (const k of NUMBERS) out[k] = a[k] + b[k];
  for (const s of SOURCES) out.by_source[s] = a.by_source[s] + b.by_source[s];
  return out;
}
function withPct(c) {
  return {
    ...c, connectivity_pct: pct(c.connected, c.tried), true_connectivity_pct: pct(c.connected, c.attempts), confirm_pct: pct(c.confirmed, c.orders),
    team_confirm_pct: pct(c.team_confirmed, c.orders), closed_pct: pct(c.confirmed + c.cancelled, c.orders), discipline_pct: pct(c.discipline_done, c.discipline_need),
  };
}

// Today for one day; for 7 and 30 days, the last full days (today joins once its 6 PM has passed), so every column holds the same days.
function reportDates(days, now) {
  const today = istDate(now);
  if (days === 1) return [today];
  const complete = now.getTime() >= istStart(today).getTime() + SLOTS[SLOTS.length - 1] * HOUR;
  return daysBack(days, complete ? now : new Date(now.getTime() - DAY));
}

async function report(db, { days = 1, scope = 'all', now = new Date() } = {}) {
  if (!SCOPES.includes(scope)) throw new Error('unknown scope');
  const dates = reportDates(days, now);
  const stored = new Map((await db(`SELECT day::text AS day, slot, data FROM daily_kpi_snapshots WHERE scope = $1 AND day >= $2`, [scope, dates[0]]))
    .filter(r => r.data && r.data.v === VERSION).map(r => [r.day + '|' + r.slot, r.data]));
  const dueSlots = (date) => SLOTS.filter(slot => istStart(date).getTime() + slot * HOUR <= now.getTime());
  const todo = dates.filter(date => dueSlots(date).some(slot => !stored.has(date + '|' + slot)));
  if (todo.length) {
    const rows = await loadRows(db, new Date(istStart(todo[0]).getTime() - 8 * DAY), now);
    for (const date of todo) for (const slot of dueSlots(date)) {
      const data = checkpoint(rows, date, slot, scope, now);
      stored.set(date + '|' + slot, data);
      await db(`INSERT INTO daily_kpi_snapshots (day, slot, scope, data) VALUES ($1, $2, $3, $4)
                ON CONFLICT (day, slot, scope) DO UPDATE SET data = EXCLUDED.data, computed_at = NOW()`, [date, slot, scope, JSON.stringify(data)]);
    }
  }
  const slots = SLOTS.map(slot => {
    let fresh = emptyCell(), old = emptyCell(), overlap = 0, have = 0;
    for (const date of dates) { const d = stored.get(date + '|' + slot); if (!d) continue; have++; fresh = addCells(fresh, d.fresh); old = addCells(old, d.old); overlap += d.overlap; }
    return { slot, days: have, overlap, fresh: have ? withPct(fresh) : null, old: have ? withPct(old) : null };
  });
  const out = { scope, days, from: dates[0], to: dates[dates.length - 1], slots };
  return { ...out, audit: require('./reportAudit').summary(require('./reportAudit').auditCheckpoints(out)) };
}

async function snapshotAll(db, now = new Date()) {
  for (const scope of SCOPES) await report(db, { days: 1, scope, now });
}

// ---------------------------------------------------------------- admin: everyone combined
// SUM(confirmed by source) must equal the number of confirmed orders; anything without a source is the variance.
function reconcile(rows) {
  const confirmed = rows.filter(o => o.status === 'confirmed');
  const by = Object.fromEntries(SOURCES.map(s => [s, confirmed.filter(o => o.confirmed_by === s).length]));
  const sum = SOURCES.reduce((n, s) => n + by[s], 0);
  return { total_confirmed: confirmed.length, by_source: by, sum_by_source: sum, variance: confirmed.length - sum, ok: confirmed.length === sum };
}

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2); };
const group = (list, keyOf) => { const m = new Map(); for (const o of list) { const k = keyOf(o); if (!m.has(k)) m.set(k, []); m.get(k).push(o); } return m; };
const rate = (list) => ({ orders: list.length, confirmed: list.filter(o => o.status === 'confirmed').length, confirm_pct: pct(list.filter(o => o.status === 'confirmed').length, list.length) });

// marks: { waSent, waDelivered, ivrDialled, ivrPressed, waTapped } = sets of order ids
function combined(rows, marks, langOf = () => 'en') {
  const early = rows.filter(o => istHour(o.placed) < 14);
  const by2 = early.filter(o => o.confirmedAt && o.confirmedAt <= new Date(istStart(istDate(o.placed)).getTime() + 14 * HOUR));
  const minutes = (list) => list.map(o => (o.confirmedAt - o.placed) / 60000).filter(x => x >= 0);
  const confirmed = rows.filter(o => o.status === 'confirmed');
  const has = (set, o) => set.has(o.id);
  const reached = (o) => o.calls.some(c => c.connected) || has(marks.ivrPressed, o) || has(marks.waTapped, o);
  const funnel = [
    ['COD orders', rows.length],
    ['WhatsApp sent', rows.filter(o => has(marks.waSent, o)).length],
    ['WhatsApp delivered', rows.filter(o => has(marks.waDelivered, o)).length],
    ['IVR dialled', rows.filter(o => has(marks.ivrDialled, o)).length],
    ['Person called', rows.filter(o => o.calls.length).length],
    ['Customer responded', rows.filter(reached).length],
    ['Confirmed', confirmed.length],
  ].map(([step, orders]) => ({ step, orders, pct: pct(orders, rows.length) }));
  const reasons = (list, keyOf) => [...group(list, keyOf)].map(([reason, l]) => ({ reason, orders: l.length })).sort((a, b) => b.orders - a.orders);
  const notReached = rows.filter(o => (o.status === 'unreachable' || o.status === 'pending') && !reached(o));
  const channel = (o) => [has(marks.waSent, o) && 'WhatsApp', has(marks.ivrDialled, o) && 'IVR', o.calls.length && 'Call'].filter(Boolean).join(' + ') || 'None';
  const decay = [1, 2, 3, 4].map(n => {
    const side = (keep) => { const l = rows.filter(o => o.calls[n - 1] && keep(o.calls[n - 1].t - o.placed)); const c = l.filter(o => o.calls[n - 1].connected).length; return { calls: l.length, connected: c, connected_pct: pct(c, l.length) }; };
    return { call: n, fresh: side(ms => ms <= DAY), backlog: side(ms => ms > DAY) };
  });
  return {
    orders: rows.length,
    cancelled: rows.filter(o => o.status === 'cancelled').length,
    reconciliation: reconcile(rows),
    before_2pm: { orders: early.length, confirmed_by_2pm: by2.length, pct: pct(by2.length, early.length) },
    median_minutes_to_confirm: { all: median(minutes(confirmed)), by_source: Object.fromEntries(SOURCES.map(s => [s, median(minutes(confirmed.filter(o => o.confirmed_by === s)))])) },
    funnel,
    cancelled_reasons: reasons(rows.filter(o => o.status === 'cancelled'), o => o.cancel_reason_code || o.cancellation_reason || 'no reason given'),
    unreached_reasons: reasons(notReached, o => (!o.calls.length && !has(marks.ivrDialled, o) && !has(marks.waSent, o) ? 'never contacted' : !o.calls.length ? 'no person has called' : o.calls.length >= 4 ? '4 or more calls, no answer' : 'fewer than 4 calls, no answer')),
    confirm_hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, confirmed: confirmed.filter(o => o.confirmedAt && istHour(o.confirmedAt) === h).length })).filter(x => x.confirmed),
    channel_mix: [...group(rows, channel)].map(([mix, l]) => ({ mix, ...rate(l) })).sort((a, b) => b.orders - a.orders),
    attempt_decay: decay,
    by_state: [...group(rows, o => String(o.province || 'unknown').trim() || 'unknown')].map(([state, l]) => ({ state, ...rate(l) })).sort((a, b) => b.orders - a.orders).slice(0, 12),
    by_language: [...group(rows, o => langOf(o.province).toUpperCase())].map(([language, l]) => ({ language, ...rate(l) })).sort((a, b) => b.orders - a.orders),
  };
}

module.exports = { SLOTS, SCOPES, loadRows, prepare, statusAt, fourCallDeadline, checkpoint, withPct, report, reportDates, snapshotAll, reconcile, combined, daysBack, istStart, istDate };
