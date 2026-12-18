// The DAY REPORT (owner 2026-12-17): what was done on ONE day, with fresh leads and backlog counted apart, so you can see where the work is.
//   * Fresh    = COD orders placed on that day, followed for their first 24 hours, whichever team holds them.
//   * Backlog  = older orders that were still open when the day began. Duplicates are a line of their own. Never added together.
//   * The 3 minute promise counts only orders placed 9 AM to 7 PM; it is met when a caller pressed Call (or saved a result) within 3 minutes.
//   * Everything is counted per ORDER, not per call. "Called" = a person (call centre or Aman) dialled it that day. "Connected" = the customer answered that person that day.
//   * An order closed by WhatsApp or the IVR needs no call: it is shown on its own line and taken out of "needs a call".
//   * Also: the 2 PM dispatch batch, the 95 percent goal over the last 7 order days, and calls by hour (call centre 9 AM - 7 PM).
// Pure functions, no database. The rows and touches are the ones cc_routes.js already loads for the Daily report (fetchCohortRows, loadTouches).
const ledgerLib = require('./ledger');
const IST = 19800000, DAY = 864e5;
const GOAL = 95, CUTOFF_HOUR = 14, HOURS = [9, 19];
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const istStart = (day) => new Date(day + 'T00:00:00+05:30');
const addDays = (day, n) => new Date(istStart(day).getTime() + n * DAY + 12 * 3600e3).toISOString().slice(0, 10);          // noon keeps it clear of any day edge
const HUMAN = ['cc', 'aman'];
const PROMISE_MS = 3 * 60e3;

// The fresh table: was each new order called, and how fast. An order closed by WhatsApp or the IVR needs no call.
function freshFacts(list, touches, dials, now) {
  const fx = list.map(o => {
    const placed = new Date(o.order_at), end = new Date(placed.getTime() + DAY);
    const f = facts(o, touches, placed, end, now);
    const tries = [...(dials.get(o.id) || []), ...(touches.get(o.id) || []).filter(x => HUMAN.includes(x.team)).map(x => x.t)]
      .map(t => new Date(t)).filter(t => t >= placed && t < end && t <= now);
    const first = tries.length ? new Date(Math.min(...tries)) : null;
    const h = new Date(placed.getTime() + IST).getUTCHours();
    return { ...f, first, inHours: h >= HOURS[0] && h < HOURS[1], due: now - placed >= PROMISE_MS };
  });
  const auto = fx.filter(f => f.decidedOnDay && !HUMAN.includes(f.by) && !f.first);
  const autoSet = new Set(auto), need = fx.filter(f => !autoSet.has(f));
  const day = need.filter(f => f.inHours), night = need.filter(f => !f.inHours);
  const within = day.filter(f => f.first && f.first - f.placed <= PROMISE_MS);
  const late = day.filter(f => f.first && f.first - f.placed > PROMISE_MS);
  const never = day.filter(f => !f.first && f.statusAtEnd === 'open' && f.due);
  const called = need.filter(f => f.first), connected = need.filter(f => f.connected);
  const confirmed = fx.filter(f => f.decidedOnDay && f.statusAtEnd === 'confirmed').length, cancelled = fx.filter(f => f.decidedOnDay && f.statusAtEnd === 'cancelled').length;
  const open = fx.filter(f => f.statusAtEnd === 'open').length;
  return {
    orders: fx.length, closed_by_auto: auto.length, need_call: need.length,
    in_hours: day.length, within_3: within.length, within_3_pct: pct(within.length, within.length + late.length + never.length),
    after_3: late.length, not_called_in_hours: never.length,
    outside_hours: night.length, outside_called: night.filter(f => f.first).length,
    called: called.length, called_pct: pct(called.length, need.length),
    connected: connected.length, connected_pct: pct(connected.length, called.length),
    confirmed, confirmed_pct: pct(confirmed, fx.length), cancelled, cancelled_pct: pct(cancelled, fx.length), open, open_pct: pct(open, fx.length),
  };
}

// Facts about one order on the chosen day.
function facts(o, touches, start, end, now) {
  const placed = new Date(o.order_at), asOf = new Date(Math.min(end.getTime(), now.getTime()));
  const decided = o.status === 'confirmed' || o.status === 'cancelled';
  const decAt = decided ? (o.decided_at ? new Date(o.decided_at) : placed) : null;
  const statusAtEnd = decided && decAt <= asOf ? o.status : 'open';
  const ts = (touches.get(o.id) || []).map(x => ({ ...x, t: new Date(x.t) })).filter(x => HUMAN.includes(x.team) && x.t >= start && x.t < end);
  return {
    o, placed, decAt, statusAtEnd,
    by: decided ? ledgerLib.decidedBy(o) : null,
    decidedOnDay: !!decAt && decAt >= start && decAt < end && statusAtEnd !== 'open',
    openAtStart: !(decided && decAt < start),
    calls: ts.length, connected: ts.some(x => x.connected),
  };
}

// The numbers for one lane (a list of facts). Each line is one field the page shows.
function lane(list) {
  const auto = list.filter(f => f.decidedOnDay && !HUMAN.includes(f.by) && !f.calls);              // closed by WhatsApp / IVR / the sheet, nobody had to call
  const autoSet = new Set(auto);
  const need = list.filter(f => !autoSet.has(f));
  const called = need.filter(f => f.calls > 0), connected = need.filter(f => f.connected);
  const notCalled = need.filter(f => !f.calls && f.statusAtEnd === 'open');
  const wasCalled = (st) => need.filter(f => f.decidedOnDay && f.statusAtEnd === st && (HUMAN.includes(f.by) || f.calls > 0)).length;
  const base = list.length, n = need.length;
  const confirmed = list.filter(f => f.decidedOnDay && f.statusAtEnd === 'confirmed').length, cancelled = list.filter(f => f.decidedOnDay && f.statusAtEnd === 'cancelled').length;
  const open = list.filter(f => f.statusAtEnd === 'open');
  return {
    orders: base,
    closed_by_auto: auto.length, closed_auto_confirmed: auto.filter(f => f.statusAtEnd === 'confirmed').length, closed_auto_cancelled: auto.filter(f => f.statusAtEnd === 'cancelled').length,
    need_call: n,
    called: called.length, called_pct: pct(called.length, n),
    not_called: notCalled.length, not_called_pct: pct(notCalled.length, n),
    connected: connected.length, connected_pct: pct(connected.length, called.length),
    not_connected: called.length - connected.length, not_connected_pct: pct(called.length - connected.length, called.length),
    confirmed_by_call: wasCalled('confirmed'), cancelled_by_call: wasCalled('cancelled'),
    confirmed, cancelled, confirmed_pct: pct(confirmed, base), cancelled_pct: pct(cancelled, base),
    open: open.length, open_pct: pct(open.length, base), callbacks: open.filter(f => f.o.callback_at).length,
    calls: called.reduce((s, f) => s + f.calls, 0), calls_per_order: called.length ? Math.round(called.reduce((s, f) => s + f.calls, 0) / called.length * 10) / 10 : null,
  };
}

// Confirmed share of a set of orders as they stood at the end of the day (or now, for today).
function share(list, now, end) {
  const asOf = new Date(Math.min(end.getTime(), now.getTime()));
  let c = 0, x = 0;
  for (const o of list) {
    if (o.status !== 'confirmed' && o.status !== 'cancelled') continue;
    const at = o.decided_at ? new Date(o.decided_at) : new Date(o.order_at);
    if (at > asOf) continue;
    if (o.status === 'confirmed') c++; else x++;
  }
  const n = list.length;
  return { orders: n, confirmed: c, cancelled: x, open: n - c - x, confirmed_pct: pct(c, n), need_for_goal: Math.max(0, Math.ceil(GOAL / 100 * n) - c) };
}

function build(rows, touches, { date, now = new Date(), dials = new Map() } = {}) {
  const start = istStart(date), end = new Date(start.getTime() + DAY);
  const fx = rows.map(o => facts(o, touches, start, end, now));
  const placedOnDay = (f) => f.placed >= start && f.placed < end;
  const inScope = fx.filter(f => f.placed < end && (placedOnDay(f) || f.openAtStart));            // fresh, or older and still open when the day began
  const cc = inScope.filter(f => f.o.team === 'CC' && !f.o.is_duplicate);
  const am = inScope.filter(f => f.o.team === 'InHouse' && !f.o.is_duplicate);
  const fresh = freshFacts(rows.filter(o => { const p = new Date(o.order_at); return p >= start && p < end && !o.is_duplicate; }), touches, dials, now);
  const lanes = [
    { key: 'cc_backlog', team: 'Call centre', title: 'Backlog', note: 'ordered earlier, still open when the day began', ...lane(cc.filter(f => !placedOnDay(f))) },
    { key: 'aman_leads', team: 'Aman', title: 'Aman\'s leads', note: 'older orders he holds', ...lane(am.filter(f => !placedOnDay(f))) },
    { key: 'aman_dups', team: 'Aman', title: 'Duplicate orders', note: 'same customer ordered again', ...lane(inScope.filter(f => f.o.is_duplicate)) },
  ];
  // The 2 PM dispatch batch: orders placed from yesterday 2 PM to today 2 PM ship today if they are confirmed in time. All COD orders, every team.
  const bFrom = new Date(addDays(date, -1) + 'T' + String(CUTOFF_HOUR).padStart(2, '0') + ':00:00+05:30'), bTo = new Date(date + 'T' + String(CUTOFF_HOUR).padStart(2, '0') + ':00:00+05:30');
  const batch = { from: bFrom.toISOString(), to: bTo.toISOString(), ...share(rows.filter(o => { const p = new Date(o.order_at); return p >= bFrom && p < bTo; }), now, end) };
  // The goal over the last 7 order days: every day on its own and all of them together.
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = addDays(date, -i); days.push({ day: d, ...share(rows.filter(o => o.day === d), now, end) }); }
  const wk = days.reduce((a, d) => ({ orders: a.orders + d.orders, confirmed: a.confirmed + d.confirmed, cancelled: a.cancelled + d.cancelled, open: a.open + d.open }), { orders: 0, confirmed: 0, cancelled: 0, open: 0 });
  const week = { days, ...wk, confirmed_pct: pct(wk.confirmed, wk.orders), need_for_goal: Math.max(0, Math.ceil(GOAL / 100 * wk.orders) - wk.confirmed) };
  // Call-centre calls by India hour on this day (calls, not orders).
  const hours = [];
  for (let h = HOURS[0]; h < HOURS[1]; h++) hours.push({ hour: h, calls: 0, connected: 0, connected_pct: null });
  for (const o of rows) for (const x of (touches.get(o.id) || [])) {
    if (x.team !== 'cc') continue; const t = new Date(x.t); if (t < start || t >= end) continue;
    const h = new Date(t.getTime() + IST).getUTCHours(), slot = hours.find(s => s.hour === h);
    if (slot) { slot.calls++; if (x.connected) slot.connected++; }
  }
  hours.forEach(s => { s.connected_pct = pct(s.connected, s.calls); });
  return { date, goal: GOAL, cutoff_hour: CUTOFF_HOUR, hours_from: HOURS[0], hours_to: HOURS[1], generated_at: now.toISOString(), fresh, lanes, batch, week, hours };
}

module.exports = { build, lane, GOAL, CUTOFF_HOUR };
