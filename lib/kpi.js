// Checkpoint report (12, 2, 5 and 6 PM) and the admin's combined numbers. Read-only for orders; it only writes its own snapshot table.
//   Base: real COD tea orders, duplicates left out. Every order is counted once; calls are never counted as orders.
//   Fresh = placed in the 24 hours before the checkpoint. Old = older (up to 7 days) and still open when the day began.
//   Confirmed = the single source in orders_master.confirmed_by (migrations/008). Percentages are of all orders in the cell.
const overview = require('./overview');
const productsLib = require('./products');
const cfg = require('./config');
const { SOURCES } = require('./confirmSource');

const DAY = 864e5, HOUR = 3600e3, TZ = 'Asia/Kolkata';
const SLOTS = [12, 14, 17, 18];
const SCOPES = ['cc', 'aman', 'all'];
const SOURCE_OF_SCOPE = { cc: 'call_centre', aman: 'aman' };
const ROLE_OF_SCOPE = { cc: ['agent'], aman: ['aman'], all: ['agent', 'aman', 'admin'] };

const pct = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : null);
const istDate = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
const istStart = (date) => new Date(date + 'T00:00:00+05:30');
const istHour = (d) => new Date(new Date(d).getTime() + 19800000).getUTCHours();
const daysBack = (n, now) => Array.from({ length: n }, (_, i) => istDate(new Date(now.getTime() - (n - 1 - i) * DAY)));

const ROWS_SQL = `
  SELECT o.id, o.confirmation_status AS status, o.confirmed_by, o.assigned_to AS team, o.shipping_province AS province,
         o.cancel_reason_code, o.cancellation_reason, COALESCE(o.shopify_created_at, o.created_at) AS placed, o.confirmed_at, o.cancelled_at,
         (SELECT COALESCE(json_agg(json_build_object('t', g.created_at, 'role', ag.role, 'd', g.disposition) ORDER BY g.created_at), '[]'::json)
            FROM lead_call_log g LEFT JOIN agents ag ON ag.id = g.agent_id WHERE g.order_id = o.id AND g.disposition = ANY($5)) AS calls
    FROM orders_master o
   WHERE COALESCE(o.shopify_created_at, o.created_at) >= $1 AND COALESCE(o.shopify_created_at, o.created_at) < $2
     AND COALESCE(o.is_duplicate, FALSE) = FALSE
     ${overview.BASE_WHERE}`;

async function loadRows(db, start, end) {
  const rows = await db(ROWS_SQL, [start, end, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES, cfg.CALL_DISPOSITIONS]);
  return rows.map(prepare);
}

function prepare(r) {
  const at = (v) => (v ? new Date(v) : null);
  const placed = new Date(r.placed);
  const calls = (r.calls || []).map(c => ({ t: new Date(c.t), role: c.role, connected: cfg.CONNECTED_DISPOSITIONS.includes(c.d) }));
  return { ...r, placed, calls, confirmedAt: r.status === 'confirmed' ? at(r.confirmed_at) || placed : null, cancelledAt: r.status === 'cancelled' ? at(r.cancelled_at) || placed : null };
}

const decidedAt = (o) => o.confirmedAt || o.cancelledAt;

// One checkpoint of one day for one team. null = that time has not come yet.
function checkpoint(rows, date, slot, scope, now = new Date()) {
  const start = istStart(date), cut = new Date(start.getTime() + slot * HOUR);
  if (cut > now) return null;
  const freshFrom = new Date(cut.getTime() - DAY), roles = ROLE_OF_SCOPE[scope], source = SOURCE_OF_SCOPE[scope];
  const mine = (o) => scope === 'all' || (scope === 'cc' ? o.team === 'CC'
    : o.team === 'InHouse' || o.calls.some(c => c.role === 'aman' && c.t >= start && c.t < cut));      // Aman's own leads, plus what he covers (Saturday)
  const cell = (list, windowStart) => {
    let attempts = 0, tried = 0, connected = 0, confirmed = 0, closed = 0, untouched = 0, need = 0, did = 0;
    for (const o of list) {
      const from = windowStart(o);
      const inWindow = o.calls.filter(c => roles.includes(c.role) && c.t >= from && c.t < cut);
      attempts += inWindow.length;
      if (inWindow.length) tried++;
      if (inWindow.some(c => c.connected)) connected++;
      const d = decidedAt(o), decided = !!d && d < cut;
      if (decided) closed++;
      if (o.confirmedAt && o.confirmedAt >= from && o.confirmedAt < cut && (scope === 'all' || o.confirmed_by === source)) confirmed++;
      const before = o.calls.filter(c => c.t < cut);
      if (!decided && !before.length) untouched++;
      // 4-attempt discipline: open, never reached, and old enough (8 hours) to have had all four tries
      if (!decided && o.placed <= new Date(cut.getTime() - 8 * HOUR) && !before.some(c => c.connected)) { need++; if (before.length >= 4) did++; }
    }
    return { orders: list.length, attempts, tried, connected, confirmed, closed, untouched, discipline_need: need, discipline_done: did };
  };
  const base = rows.filter(o => o.placed < cut && mine(o));
  return {
    fresh: cell(base.filter(o => o.placed >= freshFrom), (o) => o.placed),
    old: cell(base.filter(o => o.placed < freshFrom && o.placed >= new Date(start.getTime() - 7 * DAY) && !(decidedAt(o) && decidedAt(o) < start)), () => start),
  };
}

const KEYS = ['orders', 'attempts', 'tried', 'connected', 'confirmed', 'closed', 'untouched', 'discipline_need', 'discipline_done'];
function addCells(a, b) { const out = {}; for (const k of KEYS) out[k] = (a ? a[k] : 0) + b[k]; return out; }
function withPct(c) {
  return { ...c, connectivity_pct: pct(c.connected, c.tried), confirm_pct: pct(c.confirmed, c.orders), burn_down_pct: pct(c.closed, c.orders), discipline_pct: pct(c.discipline_done, c.discipline_need) };
}

// Finished checkpoints are stored once and read back; one not yet stored is worked out and saved.
async function report(db, { days = 1, scope = 'all', now = new Date() } = {}) {
  if (!SCOPES.includes(scope)) throw new Error('unknown scope');
  const dates = daysBack(days, now);
  const stored = new Map((await db(`SELECT day::text AS day, slot, data FROM daily_kpi_snapshots WHERE scope = $1 AND day >= $2`, [scope, dates[0]])).map(r => [r.day + '|' + r.slot, r.data]));
  const due = [];
  for (const date of dates) for (const slot of SLOTS) if (!stored.has(date + '|' + slot) && istStart(date).getTime() + slot * HOUR <= now.getTime()) due.push([date, slot]);
  if (due.length) {
    const rows = await loadRows(db, new Date(istStart(due[0][0]).getTime() - 8 * DAY), now);
    for (const [date, slot] of due) {
      const data = checkpoint(rows, date, slot, scope, now);
      stored.set(date + '|' + slot, data);
      await db(`INSERT INTO daily_kpi_snapshots (day, slot, scope, data) VALUES ($1, $2, $3, $4) ON CONFLICT (day, slot, scope) DO NOTHING`, [date, slot, scope, JSON.stringify(data)]);
    }
  }
  const slots = SLOTS.map(slot => {
    let fresh = null, old = null, have = 0;
    for (const date of dates) { const d = stored.get(date + '|' + slot); if (!d) continue; have++; fresh = addCells(fresh, d.fresh); old = addCells(old, d.old); }
    return { slot, days: have, fresh: have ? withPct(fresh) : null, old: have ? withPct(old) : null };
  });
  return { scope, days, from: dates[0], to: dates[dates.length - 1], slots };
}

async function snapshotAll(db, now = new Date()) {
  for (const scope of SCOPES) await report(db, { days: 2, scope, now });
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

module.exports = { SLOTS, loadRows, prepare, checkpoint, report, snapshotAll, reconcile, combined, daysBack, istStart, istDate };
