// "My work": the call centre's own day and nothing else (owner 2026-12-25).
//   Their orders = the call centre's COD tea orders: today's, plus older ones still open when the day began.
//   An order the customer closed (WhatsApp, IVR or anyone else) before the call centre ever called it is not counted at all.
//   All columns are worked out together from one set of orders, so calls and confirmations only build up through the day.
const kpi = require('./kpi');

const DAY = 864e5, HOUR = 3600e3;
const closedAt = (o) => o.confirmedAt || o.cancelledAt;

function theirs(o, start) {
  const closed = closedAt(o);
  if (closed && closed < start) return false;
  if (!closed || o.confirmed_by === 'call_centre') return true;
  return o.calls.some(c => c.role === 'agent' && c.t < closed);
}

function cell(orders, start, cut) {
  const c = { orders: 0, attempts: 0, called: 0, connected: 0, confirmed: 0, cancelled: 0, left: 0 };
  for (const o of orders) {
    if (o.placed >= cut) continue;
    const mine = o.calls.filter(x => x.role === 'agent' && x.t >= start && x.t < cut);
    const status = kpi.statusAt(o, cut);
    c.orders++;
    c.attempts += mine.length;
    if (mine.length) c.called++;
    if (mine.some(x => x.connected)) c.connected++;
    if (status === 'confirmed' && o.confirmed_by === 'call_centre') c.confirmed++;
    if (status === 'cancelled') c.cancelled++;
    if (status === 'pending') c.left++;
  }
  c.confirmed_pct = c.orders ? Math.round(c.confirmed / c.orders * 1000) / 10 : null;
  return c;
}

function build(rows, now = new Date()) {
  const date = kpi.istDate(now), start = kpi.istStart(date);
  const orders = rows.filter(o => o.team === 'CC' && o.placed >= new Date(start.getTime() - 7 * DAY) && theirs(o, start));
  const slots = kpi.SLOTS.map(slot => {
    const cut = new Date(start.getTime() + slot * HOUR);
    return { slot, data: cut > now ? null : cell(orders, start, cut) };
  });
  return { date, slots, now: cell(orders, start, now) };
}

async function load(db, now = new Date()) {
  const start = kpi.istStart(kpi.istDate(now));
  return build(await kpi.loadRows(db, new Date(start.getTime() - 8 * DAY), now), now);
}

module.exports = { build, load };
