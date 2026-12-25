// The daily operations report (owner 2026-12-25): today through the day, the 7-day goal by order date, how old the open orders are, and how fast callbacks get a call. Read-only.
const kpi = require('./kpi');
const ccFlow = require('./ccFlow');
const audit = require('./reportAudit');
const productsLib = require('./products');
const overview = require('./overview');

const DAY = 864e5, HOUR = 3600e3, GOAL = 95;
const pct = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : null);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2); };

// The finished checkpoints of today and the present moment.
function today(rows, now, flow) {
  const date = kpi.istDate(now), start = kpi.istStart(date).getTime(), hour = (now.getTime() - start) / HOUR;
  const points = [...kpi.SLOTS.filter(s => s <= hour), hour].map((slot, i, all) => {
    const c = kpi.checkpoint(rows, date, slot, 'all', now, flow);
    return { slot, now: i === all.length - 1, days: 1, overlap: c.overlap, fresh: kpi.withPct(c.fresh), old: kpi.withPct(c.old) };
  });
  return { date, points, audit: audit.auditCheckpoints({ scope: 'all', days: 1, slots: points }) };
}

// The goal is "95% of each day's orders confirmed within 7 days".
function goalByDay(rows, now) {
  return kpi.daysBack(8, now).map(date => {
    const start = kpi.istStart(date).getTime(), list = rows.filter(o => o.placed >= start && o.placed < start + DAY);
    const count = (s) => list.filter(o => o.status === s).length;
    const confirmed = list.filter(o => o.status === 'confirmed' && o.confirmedAt - o.placed <= 7 * DAY).length;
    const age = Math.round((kpi.istStart(kpi.istDate(now)).getTime() - start) / DAY);
    return { date, orders: list.length, confirmed, pct: pct(confirmed, list.length), pending: count('pending'), cancelled: count('cancelled'), unreachable: count('unreachable'),
      late_or_other: list.length - confirmed - count('pending') - count('cancelled') - count('unreachable'), need: Math.max(0, Math.ceil(list.length * GOAL / 100) - confirmed), days_left: Math.max(0, 7 - age) };
  }).reverse();
}

// Today against yesterday and the same day last week, each up to the same time of day.
function compare(rows, now, flow) {
  return [['Today', 0], ['Yesterday', 1], ['Last week', 7]].map(([label, back]) => {
    const at = new Date(now.getTime() - back * DAY), date = kpi.istDate(at), hour = (at - kpi.istStart(date)) / HOUR;
    const c = kpi.checkpoint(rows, date, hour, 'all', now, flow), f = kpi.withPct(c.fresh), o = kpi.withPct(c.old);
    return { label, fresh_orders: f.orders, fresh_confirmed_pct: f.confirm_pct, old_confirmed_pct: o.confirm_pct, attempts: f.attempts + o.attempts, connected: f.connected + o.connected, confirmed: f.confirmed + o.confirmed };
  });
}

// Today's numbers for the owner's first block, everyone together.
function headline(rows, now, flow) {
  const date = kpi.istDate(now), start = kpi.istStart(date).getTime();
  const fresh = rows.filter(o => o.placed >= start && o.placed <= now);
  const calls = rows.flatMap(o => o.calls.filter(c => c.t >= start && c.t <= now));
  const c = kpi.checkpoint(rows, date, (now.getTime() - start) / HOUR, 'all', now, flow).fresh;
  const human = rows.filter(o => (o.confirmed_by === 'call_centre' || o.confirmed_by === 'aman') && o.confirmedAt >= start && o.confirmedAt <= now).length;
  const done = fresh.filter(o => o.status === 'confirmed');
  return { orders: c.orders, confirmed: c.confirmed, net_conversion_pct: pct(c.confirmed, c.orders), by_source: c.by_source,
    rpc_pct: pct(c.connected, c.tried), dial_pct: pct(calls.filter(x => x.connected).length, calls.length), dials: calls.length,
    yield_100: calls.length ? Math.round(human / calls.length * 1000) / 10 : null,
    stl_min: median(fresh.filter(o => o.calls.length).map(o => (o.calls[0].t - o.placed) / 60000).filter(x => x >= 0)),
    ttc_min: median(done.map(o => (o.confirmedAt - o.placed) / 60000).filter(x => x >= 0)),
    zero_touch: c.untouched_any, uncalled: c.not_called };
}

// Orders of the last 7 days, each step a part of the one above it.
function funnel(rows, now) {
  const since = kpi.istStart(kpi.istDate(now)).getTime() - 6 * DAY;
  const all = rows.filter(o => o.placed >= since && o.placed <= now);
  const answered = all.filter(o => o.status === 'confirmed' || o.status === 'cancelled' || o.calls.some(c => c.connected));
  const set = new Set(answered);
  const touched = all.filter(o => set.has(o) || o.calls.length || o.firstWa || o.firstIvr);
  return [['COD orders', all.length], ['Touched by any channel', touched.length], ['Customer answered', answered.length], ['Confirmed', answered.filter(o => o.status === 'confirmed').length]]
    .map(([step, orders]) => ({ step, orders, pct: pct(orders, all.length) }));
}

// Open orders of the last 7 days by how many days ago they were placed.
function ageing(rows, now) {
  const start = kpi.istStart(kpi.istDate(now)).getTime();
  const days = (o) => Math.ceil((start - o.placed) / DAY);                  // 0 = today
  return [['Today and yesterday', 0, 1], ['2 to 3 days ago', 2, 3], ['4 to 7 days ago', 4, 7]].map(([label, from, to]) => {
    const list = rows.filter(o => o.status === 'pending' && days(o) >= from && days(o) <= to);
    return { label, pending: list.length, never_called: list.filter(o => !o.calls.length).length };
  });
}

// requests: [{ order_id, order_name, source: 'IVR'|'WhatsApp', at, called_at, open }]
function callbackSpeed(requests, now) {
  return ['IVR', 'WhatsApp'].map(source => {
    const first = new Map();
    for (const r of requests.filter(x => x.source === source)) if (!first.has(r.order_id) || new Date(r.at) < new Date(first.get(r.order_id).at)) first.set(r.order_id, r);
    const list = [...first.values()], mins = list.filter(r => r.called_at).map(r => (new Date(r.called_at) - new Date(r.at)) / 60000);
    const waiting = list.filter(r => !r.called_at && r.open).map(r => ({ order_name: r.order_name, hours: Math.round((now - new Date(r.at)) / HOUR * 10) / 10 })).sort((a, b) => b.hours - a.hours);
    return { source, asked: list.length, called: mins.length, within_15: mins.filter(m => m <= 15).length, within_15_pct: pct(mins.filter(m => m <= 15).length, list.length), within_60: mins.filter(m => m <= 60).length, within_60_pct: pct(mins.filter(m => m <= 60).length, list.length), median_minutes: median(mins), waiting: waiting.length, waiting_list: waiting.slice(0, 15) };
  });
}

const real = (col) => `EXISTS (SELECT 1 FROM orders_master x WHERE x.id = ${col} AND COALESCE(x.is_duplicate, FALSE) = FALSE ${overview.BASE_WHERE.replace(/\bo\./g, 'x.')})`;
async function requests(db, since) {
  const p = [since, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES];
  const where = (col) => real(col).replace(/\$3\b/g, '$2').replace(/\$4\b/g, '$3');
  const called = (col, at) => `(SELECT MIN(g.created_at) FROM lead_call_log g WHERE g.order_id = ${col} AND g.created_at > ${at}) AS called_at`;
  const [ivr, wa] = await Promise.all([
    db(`SELECT c.order_id, o.order_name, 'IVR' AS source, c.result_at AS at, ${called('c.order_id', 'c.result_at')}, o.confirmation_status = 'pending' AS open
          FROM ivr_calls c JOIN orders_master o ON o.id = c.order_id WHERE NOT c.is_test AND c.result IN ('address_change','cancel_requested') AND c.result_at >= $1 AND ${where('c.order_id')}`, p),
    db(`SELECT e.order_id, o.order_name, 'WhatsApp' AS source, e.at AS at, ${called('e.order_id', 'e.at')}, o.confirmation_status = 'pending' AS open
          FROM wa_events e JOIN orders_master o ON o.id = e.order_id WHERE e.applied = 'followup_set' AND e.at >= $1 AND ${where('e.order_id')}`, p),
  ]);
  return [...ivr, ...wa];
}

async function load(db, now = new Date()) {
  const start = kpi.istStart(kpi.istDate(now)).getTime();
  const rows = await kpi.loadRows(db, new Date(start - 15 * DAY), now);
  const day = today(rows, now, ccFlow.settings(process.env)), goal = goalByDay(rows, now);
  const failures = [...day.audit, ...audit.auditRows(rows)];
  for (const g of goal) if (g.confirmed + g.pending + g.cancelled + g.unreachable + g.late_or_other !== g.orders || g.late_or_other < 0) failures.push({ check: 'status partition', where: 'goal ' + g.date, detail: 'statuses do not add up to the orders' });
  return { headline: headline(rows, now, ccFlow.settings(process.env)), funnel: funnel(rows, now), as_of: now.toISOString(), goal_pct: GOAL, date: day.date, points: day.points, compare: compare(rows, now, ccFlow.settings(process.env)), goal, ageing: ageing(rows, now),
    callbacks: callbackSpeed(await requests(db, new Date(now.getTime() - 7 * DAY)), now), audit: audit.summary(failures) };
}

module.exports = { load, headline, funnel, today, compare, goalByDay, ageing, callbackSpeed };
