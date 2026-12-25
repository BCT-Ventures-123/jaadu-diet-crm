// "My work": the call centre's own day and nothing else (owner 2026-12-25).
//   Their orders = the call centre's COD tea orders: today's (Fresh), plus older ones still open when the day began (Old).
//   An order the customer closed (WhatsApp, IVR or anyone else) before the call centre ever called it is not counted at all.
//   Words used on the screen: called = orders dialled today, dials = calls made, connected = orders where the customer was reached.
const kpi = require('./kpi');

const DAY = 864e5, HOUR = 3600e3, GOAL = 95;
const BLOCKS = [['Before 12', 0, 12], ['12 to 2', 12, 14], ['2 to 5', 14, 17], ['After 5', 17, 24]];
const closedAt = (o) => o.confirmedAt || o.cancelledAt;
const pct = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : null);
const istHour = (t) => new Date(t.getTime() + 19800000).getUTCHours();

function theirs(o, start) {
  const closed = closedAt(o);
  if (closed && closed < start) return false;
  if (!closed || o.confirmed_by === 'call_centre') return true;
  return o.calls.some(c => c.role === 'agent' && c.t < closed);
}
const today = (o, start, cut) => o.calls.filter(x => x.role === 'agent' && x.t >= start && x.t < cut);

function cell(orders, start, cut) {
  // orders = confirmed + customer + cancelled + unreachable + left, always
  const c = { orders: 0, attempts: 0, called: 0, connected: 0, confirmed: 0, customer: 0, cancelled: 0, unreachable: 0, left: 0, left_not_called: 0, left_once: 0, left_twice: 0, left_more: 0, left_spoke: 0 };
  for (const o of orders) {
    if (o.placed >= cut) continue;
    const mine = today(o, start, cut);
    const status = kpi.statusAt(o, cut);
    c.orders++;
    c.attempts += mine.length;
    if (mine.length) c.called++;
    if (mine.some(x => x.connected)) c.connected++;
    if (status === 'confirmed') c[o.confirmed_by === 'call_centre' ? 'confirmed' : 'customer']++;
    else if (status === 'cancelled') c.cancelled++;
    else if (status === 'pending') {
      c.left++;
      c[['left_not_called', 'left_once', 'left_twice', 'left_more'][Math.min(mine.length, 3)]]++;
      if (mine.some(x => x.connected)) c.left_spoke++;
    } else c.unreachable++;
  }
  c.total_confirmed = c.confirmed + c.customer;
  c.called_pct = pct(c.called, c.orders);
  c.connect_pct = pct(c.connected, c.called);
  c.conversion_pct = pct(c.confirmed, c.connected);
  c.confirmed_pct = pct(c.confirmed, c.orders);
  c.total_confirmed_pct = pct(c.total_confirmed, c.orders);
  return c;
}

// What was done in each part of the day.
function timeBlocks(orders, start, now) {
  return BLOCKS.map(([label, from, to]) => {
    const a = new Date(start.getTime() + from * HOUR), b = new Date(Math.min(start.getTime() + to * HOUR, now.getTime() + 1));
    if (a > now) return { label, data: null };
    const d = { fresh_orders: 0, old_orders: 0, fresh_dials: 0, old_dials: 0, dials: 0, connected_dials: 0, confirmed: 0 };
    for (const o of orders) {
      const calls = today(o, a, b), kind = o.placed >= start ? 'fresh' : 'old';
      if (calls.length) d[kind + '_orders']++;
      d[kind + '_dials'] += calls.length;
      d.dials += calls.length;
      d.connected_dials += calls.filter(x => x.connected).length;
      if (o.confirmed_by === 'call_centre' && o.confirmedAt >= a && o.confirmedAt < b) d.confirmed++;
    }
    d.connect_pct = pct(d.connected_dials, d.dials);
    return { label, data: d };
  });
}

// Today's calls by which call to that order it was: 1st, 2nd, 3rd, 4th or later.
function byAttempt(orders, start, now) {
  const out = ['1st call', '2nd call', '3rd call', '4th or later'].map(label => ({ label, dials: 0, connected: 0 }));
  for (const o of orders) o.calls.filter(x => x.role === 'agent').forEach((x, i) => {
    if (x.t < start || x.t > now) return;
    const row = out[Math.min(i, 3)];
    row.dials++;
    if (x.connected) row.connected++;
  });
  return out.map(r => ({ ...r, connect_pct: pct(r.connected, r.dials) }));
}

// Best time to call: share of calls that connected, by hour, over the last 7 days and today.
function byHour(rows, since, now) {
  const hours = new Map();
  for (const o of rows) for (const x of o.calls) {
    if (x.role !== 'agent' || x.t < since || x.t > now) continue;
    const h = istHour(x.t);
    if (h < 9 || h > 18) continue;
    const e = hours.get(h) || { hour: h, dials: 0, connected: 0 };
    e.dials++;
    if (x.connected) e.connected++;
    hours.set(h, e);
  }
  return [...hours.values()].sort((a, b) => a.hour - b.hour).map(e => ({ ...e, connect_pct: pct(e.connected, e.dials) }));
}

// One line per caller. A confirmation belongs to whoever made the last call before it.
function callers(orders, start, now) {
  const by = new Map();
  const of = (name) => by.get(name || 'Unknown') || by.set(name || 'Unknown', { name: name || 'Unknown', dials: 0, orders: new Set(), reached: new Set(), confirmed: 0 }).get(name || 'Unknown');
  for (const o of orders) {
    for (const x of today(o, start, now)) {
      const p = of(x.who);
      p.dials++;
      p.orders.add(o.id);
      if (x.connected) p.reached.add(o.id);
    }
    if (o.confirmed_by === 'call_centre' && o.confirmedAt >= start && o.confirmedAt <= now) {
      const last = today(o, start, new Date(o.confirmedAt.getTime() + 5 * 60000)).pop();
      if (last) of(last.who).confirmed++;
    }
  }
  return [...by.values()].map(p => ({ name: p.name, dials: p.dials, orders: p.orders.size, connected: p.reached.size, connect_pct: pct(p.reached.size, p.orders.size), confirmed: p.confirmed }))
    .sort((a, b) => b.confirmed - a.confirmed || b.dials - a.dials);
}

// The goal is on today's orders. calls = how many more orders to call at today's rate of confirmations per order called.
function target(fresh) {
  const need = Math.max(0, Math.ceil(fresh.orders * GOAL / 100) - fresh.total_confirmed);
  const rate = fresh.called ? fresh.confirmed / fresh.called : 0;
  return { goal_pct: GOAL, need, pending: fresh.left, calls: need && rate ? Math.ceil(need / rate) : null };
}

function build(rows, now = new Date()) {
  const date = kpi.istDate(now), start = kpi.istStart(date);
  const team = rows.filter(o => o.team === 'CC' && o.placed >= new Date(start.getTime() - 7 * DAY));
  const orders = team.filter(o => theirs(o, start));
  const slots = kpi.SLOTS.map(slot => {
    const cut = new Date(start.getTime() + slot * HOUR);
    return { slot, data: cut > now ? null : cell(orders, start, cut) };
  });
  const fresh = cell(orders.filter(o => o.placed >= start), start, now);
  return { date, as_of: now.toISOString(), slots, now: cell(orders, start, now), today: fresh, older: cell(orders.filter(o => o.placed < start), start, now),
    target: target(fresh), blocks: timeBlocks(orders, start, now), attempts: byAttempt(orders, start, now),
    hours: byHour(team, new Date(start.getTime() - 7 * DAY), now), callers: callers(orders, start, now) };
}

async function load(db, now = new Date()) {
  const start = kpi.istStart(kpi.istDate(now));
  return build(await kpi.loadRows(db, new Date(start.getTime() - 8 * DAY), now), now);
}

module.exports = { build, load };
