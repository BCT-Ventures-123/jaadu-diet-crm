// ORDER-WISE DAY REPORT (owner 2026-12-25): every order is ONE row, however many times it was called.
//   * Fresh = orders placed on the day. Old = older orders still open when the day began. Duplicates are left out and counted on their own.
//   * Attempt N = the order's Nth call by a person (call centre or Aman), counted over the order's whole life up to the report time.
//   * Every percentage is a share of ALL the orders in that column, never of the connected ones.
// Pure functions. rows and touches are what cc_routes.js loads for the Daily report (fetchCohortRows, loadTouches).
const ledgerLib = require('./ledger');

const DAY = 864e5, TZ = 'Asia/Kolkata';
const SLOTS = [12, 14, 17, 19];          // report times the team sends: 12, 2, 5 and 7 PM
const MAX = 4;                           // the calling process is 4 attempts
// The goal is 7 days, so "old" goes back 7 days. Open orders older than that are only counted on one line.
const OLD_DAYS = 7;
const HUMAN = ['cc', 'aman'];
const pct = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : null);

function asOfFor(date, slot, now) {
  const start = new Date(date + 'T00:00:00+05:30');
  const end = SLOTS.includes(slot) ? new Date(start.getTime() + slot * 3600e3) : new Date(start.getTime() + DAY);
  return { start, asOf: new Date(Math.min(end.getTime(), now.getTime())) };
}

function orderFacts(o, touches, start, asOf) {
  const placed = new Date(o.order_at);
  const decided = o.status === 'confirmed' || o.status === 'cancelled';
  const decAt = decided ? (o.decided_at ? new Date(o.decided_at) : placed) : null;
  const status = decided && decAt <= asOf ? o.status : 'open';
  const calls = (touches.get(o.id) || []).filter(x => HUMAN.includes(x.team)).map(x => ({ t: new Date(x.t), connected: !!x.connected }))
    .filter(x => x.t <= asOf).sort((a, b) => a.t - b.t);
  const by = status === 'open' ? null : ledgerLib.decidedBy(o);
  return {
    name: o.order_name, placed, status, calls, by,
    byCall: HUMAN.includes(by) && calls.length > 0,
    type: placed >= start ? 'Fresh' : 'Old',
    openAtStart: !(decided && decAt < start),
    duplicate: !!o.is_duplicate,
  };
}

function column(list) {
  const n = list.length, cell = (c) => ({ n: c, pct: pct(c, n) });
  const noCall = list.filter(f => !f.calls.length);
  const attempts = [];
  for (let i = 1; i <= MAX; i++) {
    const had = list.filter(f => f.calls.length >= i);
    attempts.push({
      attempt: i,
      orders: cell(had.length),
      connected: cell(had.filter(f => f.calls[i - 1].connected).length),
      not_connected: cell(had.filter(f => !f.calls[i - 1].connected).length),
      // confirmed by a person after exactly this many calls (the last row also holds 5 or more)
      confirmed: cell(list.filter(f => f.status === 'confirmed' && f.byCall && (i === MAX ? f.calls.length >= MAX : f.calls.length === i)).length),
    });
  }
  return {
    orders: n,
    not_called: cell(noCall.filter(f => f.status === 'open').length),
    closed_without_call: cell(noCall.filter(f => f.status !== 'open').length),
    attempts,
    confirmed: cell(list.filter(f => f.status === 'confirmed').length),
    confirmed_by_call: cell(list.filter(f => f.status === 'confirmed' && f.byCall).length),
    confirmed_other: cell(list.filter(f => f.status === 'confirmed' && !f.byCall).length),
    cancelled: cell(list.filter(f => f.status === 'cancelled').length),
    open: cell(list.filter(f => f.status === 'open').length),
  };
}

function build(rows, touches, { date, slot = null, now = new Date() } = {}) {
  const { start, asOf } = asOfFor(date, slot, now);
  const all = rows.filter(o => new Date(o.order_at) < asOf).map(o => orderFacts(o, touches, start, asOf)).filter(f => f.type === 'Fresh' || f.openAtStart);
  const oldest = new Date(start.getTime() - OLD_DAYS * DAY);
  const single = all.filter(f => !f.duplicate);
  const orders = single.filter(f => f.placed >= oldest).sort((a, b) => (a.type === b.type ? a.placed - b.placed : a.type === 'Fresh' ? -1 : 1));
  return {
    date, slot: SLOTS.includes(slot) ? slot : null, as_of: asOf.toISOString(), duplicates_left_out: all.length - single.length, older_left_out: single.length - orders.length,
    fresh: column(orders.filter(f => f.type === 'Fresh')),
    old: column(orders.filter(f => f.type === 'Old')),
    total: column(orders),
    orders,
  };
}

const when = (d) => d.toLocaleString('en-IN', { timeZone: TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; };
const NAMES = { cc: 'Call centre', aman: 'Aman', ivr: 'IVR', whatsapp: 'WhatsApp', wa: 'WhatsApp' };

// One sheet: the summary on top, then one line per order. No customer names or phone numbers, so it is safe to post in a group.
function toCsv(R) {
  const L = [['Order-wise report', R.date, 'as of ' + when(new Date(R.as_of))], ['Percentages are of all orders in the column'], [],
    ['', 'Fresh', 'Fresh %', 'Old', 'Old %', 'Total', 'Total %']];
  const cols = [R.fresh, R.old, R.total];
  const line = (label, pick) => L.push([label, ...cols.flatMap(c => { const x = pick(c); return [x.n, x.pct == null ? '' : x.pct.toFixed(1) + '%']; })]);
  L.push(['Orders', R.fresh.orders, '', R.old.orders, '', R.total.orders, '']);
  line('Not called yet', c => c.not_called);
  line('Closed without a call', c => c.closed_without_call);
  for (let i = 0; i < MAX; i++) {
    const nth = ['1st', '2nd', '3rd', '4th'][i];
    line(nth + ' attempt done', c => c.attempts[i].orders);
    line(nth + ' attempt connected', c => c.attempts[i].connected);
    line('Confirmed on ' + nth + (i === MAX - 1 ? ' or later' : '') + ' attempt', c => c.attempts[i].confirmed);
  }
  line('Confirmed (all)', c => c.confirmed);
  line('Confirmed without a call', c => c.confirmed_other);
  line('Cancelled', c => c.cancelled);
  line('Still open', c => c.open);
  L.push([], ['Duplicate orders left out', R.duplicates_left_out], ['Open orders older than 7 days, left out', R.older_left_out], []);
  L.push(['Order', 'Type', 'Placed', '1st call', '1st result', '2nd call', '2nd result', '3rd call', '3rd result', '4th call', '4th result', 'Total calls', 'Status', 'Closed by']);
  for (const f of R.orders) {
    const calls = [];
    for (let i = 0; i < MAX; i++) calls.push(f.calls[i] ? when(f.calls[i].t) : '', f.calls[i] ? (f.calls[i].connected ? 'Connected' : 'Not connected') : '');
    L.push([f.name, f.type, when(f.placed), ...calls, f.calls.length, f.status, f.status === 'open' ? '' : (NAMES[f.by] || 'Sheet or system')]);
  }
  return '﻿' + L.map(r => r.map(q).join(',')).join('\r\n');
}

module.exports = { build, toCsv, SLOTS };
