// Call-centre fast flow (owner 2026-12-08). Pure rules, no database: routing, the per-order timeline, the backlog rule and the two reports.
//
// Routing (while the flow is active): an order placed after 18:30 or before 08:57 India time goes to Aman, Saturday goes to Aman, Sunday daytime goes to the call centre.
// Timeline of one call-centre order (t0 = the order time, or 08:57 when the order came in before the call centre opens):
//   t0 + 1 min  WhatsApp message 1 (the WhatsApp service sends it at once)    t0 + 3 min  call 1    t0 + 5 min  WhatsApp message 2 (unless confirmed / cancelled)    t0 + 10 min  call 2
//   Owner 2026-12-18: call 3 about 2 hours later, call 4 in the evening (17:00). An order that is not reached stays on Call now (fresh) for 24 hours.
//   It goes to the "Call centre backlog" after 4 calls, after 24 hours, or at closing time (it comes back next morning if it is still under 24 hours old).
// Everything is env-overridable and CC_FLOW=off switches the whole thing off (routing, WhatsApp timing and lists go back to the old behaviour).
const MIN = 60e3, IST = 5.5 * 3600e3;
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && v !== null && Number.isFinite(n) ? n : d; };
const plain = (v) => String(v === undefined || v === null ? '' : v).trim().replace(/^["']|["']$/g, '').trim();
const hhmm = (v, d) => { const m = /^(\d{1,2}):(\d{2})$/.exec(plain(v)); return m ? Number(m[1]) * 60 + Number(m[2]) : d; };
const dayStart = (key) => new Date(key + 'T00:00:00+05:30');

function settings(env = process.env) {
  const on = !['off', '0', 'false', 'no'].includes(plain(env.CC_FLOW || 'on').toLowerCase());
  const rf = new Date(plain(env.CC_FLOW_ROUTE_FROM) || '2026-12-08T18:30:00+05:30');
  const ff = dayStart(/^\d{4}-\d{2}-\d{2}$/.test(plain(env.CC_FLOW_FROM)) ? plain(env.CC_FLOW_FROM) : '2026-12-09');
  const ft = dayStart(/^\d{4}-\d{2}-\d{2}$/.test(plain(env.CC_FLOW_TO)) ? plain(env.CC_FLOW_TO) : '2099-12-31');   // no end date: the flow runs until the owner stops it (CC_FLOW=off, or CC_FLOW_TO=YYYY-MM-DD for a last day), owner 2026-12-17
  return {
    on, routeFrom: isNaN(rf) ? new Date('2026-12-08T18:30:00+05:30') : rf, flowFrom: ff, flowTo: new Date(ft.getTime() + 86400e3),    // flowTo is the LAST day, inclusive
    openMin: hhmm(env.CC_FLOW_OPEN, 8 * 60 + 57), closeMin: hhmm(env.CC_FLOW_CLOSE, 18 * 60 + 30), backlogOnlyFromMin: hhmm(env.CC_FLOW_BACKLOG_FROM, 18 * 60),
    // Duty orders (owner 2026-12-11): from this date an order Aman owns because he was the one on duty (lib/duty.js) runs the same fast flow.
    dutyFrom: (() => { const k = plain(env.DUTY_FROM); return dayStart(/^\d{4}-\d{2}-\d{2}$/.test(k) ? k : '2026-12-12'); })(),
    amanSaturdayOnly: plain(env.AMAN_ROLE || 'on').toLowerCase() !== 'off',
    backupMin: num(plain(env.IVR_BACKUP_MINUTES), 6),
    call1Min: num(plain(env.CC_FLOW_CALL1_MIN), 3), wa2Min: num(plain(env.CC_FLOW_WA2_MIN), 5), call2Min: num(plain(env.CC_FLOW_CALL2_MIN), 10),
    call3Min: num(plain(env.CC_FLOW_CALL3_MIN), 120), call4AtMin: hhmm(env.CC_FLOW_CALL4_AT, 17 * 60), retryGapMin: num(plain(env.CC_FLOW_RETRY_GAP_MIN), 90),
    maxCalls: num(plain(env.CC_FLOW_MAX_CALLS), 4), freshHours: num(plain(env.CC_FLOW_FRESH_HOURS), 24),
  };
}

// India-time parts of an instant: { key: 'YYYY-MM-DD', dow: 0 (Sunday) to 6, min: minutes since midnight }
function parts(t) {
  const d = new Date(new Date(t).getTime() + IST);
  return { key: d.toISOString().slice(0, 10), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

// Is the flow running at this moment (the night routing and the backlog sweep start at routeFrom; everything ends after the last flow day)?
const active = (now, s) => !!s.on && new Date(now) >= s.routeFrom && new Date(now) < s.flowTo;
// Was this order placed on a flow day (so the 3 / 5 / 10 minute timeline applies to it)?
const flowOrder = (createdAt, s) => !!s.on && !!createdAt && new Date(createdAt) >= s.flowFrom && new Date(createdAt) < s.flowTo;

// Who gets a brand-new order. null = the flow has no opinion (use the old routing).
function routeFor(createdAt, s) {
  if (!active(createdAt, s)) return null;
  const p = parts(createdAt);
  if (p.dow === 6) return { assigned_to: 'InHouse', reason: 'Saturday: every order goes to Aman' };
  if (p.min >= s.closeMin) return { assigned_to: 'InHouse', reason: 'Placed after the call centre closes: Aman calls until the call centre opens' };
  if (p.dow === 0) return { assigned_to: 'CC', reason: 'Sunday: the call centre takes the orders' };
  if (p.min < s.openMin) return { assigned_to: 'InHouse', reason: 'Placed before the call centre opens: Aman calls until the call centre opens' };
  return { assigned_to: 'CC', reason: 'Call centre hours: fast flow' };
}

// The India date whose working day an order belongs to: an order placed after the close belongs to the next morning's first list (owner 2026-12-11).
const nextDayKey = (key) => new Date(new Date(key + 'T00:00:00Z').getTime() + 86400e3).toISOString().slice(0, 10);
function workDayOf(createdAt, s) { const p = parts(createdAt); return p.min >= s.closeMin ? nextDayKey(p.key) : p.key; }
// The moment the clock starts for an order: the order time, or the opening time of its working day when the order came in outside the hours.
function startOf(createdAt, s) {
  const t = new Date(createdAt).getTime(), p = parts(t), key = workDayOf(t, s);
  return key !== p.key || p.min < s.openMin ? new Date(dayStart(key).getTime() + s.openMin * MIN) : new Date(t);
}
// Placed inside the working hours (not part of a first list)?
function inHours(createdAt, s) { const p = parts(createdAt); return p.min >= s.openMin && p.min < s.closeMin; }

// Is this order run by the fast flow? Every call-centre order, and (owner 2026-12-11) an order Aman owns because he was on duty,
// which is every order of his that was not sent to him for being risky, a repeat customer or a duplicate.
// row: { assigned_to, created_at | order_at, risk_score, is_repeat_customer, is_duplicate }
function flowOwned(row, s) {
  if (!row) return false;
  if (row.assigned_to === 'CC') return true;
  if (row.assigned_to !== 'InHouse') return false;
  const at = new Date(row.order_at || row.created_at);
  // Aman's new role (lib/amanRole.js, owner 2026-12-17): the 3 / 5 / 10 minute timeline is Aman's only on Saturday, when he takes every order alone.
  if (s.amanSaturdayOnly && parts(at).dow !== 6) return false;
  return !row.is_repeat_customer && !row.is_duplicate && Number(row.risk_score || 0) < 40 && at >= s.dutyFrom;
}
function dueTimes(createdAt, s) {
  const t0 = startOf(createdAt, s).getTime();
  return { t0: new Date(t0), call1: new Date(t0 + s.call1Min * MIN), wa2: new Date(t0 + s.wa2Min * MIN), call2: new Date(t0 + s.call2Min * MIN) };
}

// Why is this open order in the backlog (or null if it is not)? o: { created_at, attempts }. Fresh = the first 24 hours after its clock started.
function backlogReason(o, now, s) {
  if (!active(now, s)) return null;
  if (Number(o.attempts || 0) >= s.maxCalls) return 'calls_done';
  const n = parts(now);
  if (new Date(now).getTime() - startOf(o.created_at, s).getTime() >= s.freshHours * 60 * MIN) return 'older_order';
  if (n.min >= s.closeMin) return 'after_close';
  return null;
}

// Where does an open order show right now? 'backlog' | 'live' (Call now) | 'later' (call 3 or 4 not due yet) | 'fresh' (the normal Fresh list) | 'callback'.
// o: { created_at, attempts, callback_at, last_call_at }
// rank = the order of work on Call now: 0 today's new orders (3 minute rule), 1 due callbacks and second calls, 2 night / earlier orders never called, 3 other due calls, 4 not due yet.
function place(o, now, s) {
  const reason = backlogReason(o, now, s);
  if (reason) return { where: 'backlog', reason };
  if (!active(now, s) || !flowOrder(o.created_at, s)) return { where: 'fresh' };
  if (o.callback_at && new Date(o.callback_at) > new Date(now)) return { where: 'callback' };
  const d = dueTimes(o.created_at, s), n = Number(o.attempts || 0), t = new Date(now).getTime(), step = n + 1;
  let due = step === 1 ? d.call1 : d.call2;
  if (step >= 3) {
    let at = d.t0.getTime() + s.call3Min * MIN;
    if (step >= 4) at = Math.max(at, dayStart(parts(now).key).getTime() + s.call4AtMin * MIN);
    if (o.last_call_at) at = Math.max(at, new Date(o.last_call_at).getTime() + s.retryGapMin * MIN);
    due = new Date(at);
  }
  const calledBack = !!o.callback_at;                                            // a callback still to come returned above, so this one is due
  if (step >= 3 && due.getTime() > t && !calledBack) return { where: 'later', step, due };
  const today = inHours(o.created_at, s) && parts(o.created_at).key === parts(now).key;
  const rank = calledBack ? 1 : (n === 0 ? (today ? 0 : 2) : (due.getTime() > t ? 4 : (today && step === 2 ? 1 : 3)));
  return { where: 'live', step, rank, due, due_ms: due.getTime() - t, t0: d.t0, call1: d.call1, wa2: d.wa2, call2: d.call2 };
}

// 6:00 PM to 6:30 PM the callers work only the backlog: they call fresh leads until 6, then the last half hour
// clears the backlog (owner 2026-12-11, correcting the 5:30 start). Outside the call centre hours nothing is "live".
function bannerFor(now, s) {
  const p = parts(now);
  if (!active(now, s)) return null;
  if (p.min >= s.closeMin || p.min < s.openMin) return { mode: 'closed', text: 'Call centre is closed. Only the backlog is left for tomorrow.' };
  if (p.min >= s.backlogOnlyFromMin) return { mode: 'backlog_only', text: 'It is the last 30 minutes: work only the Call centre backlog now.' };
  return null;
}

// ------------------------------------------------------------------ reports
// One order per row: { id, order_name, order_at, amount, status ('pending'|'confirmed'|'cancelled'), calls: [{ t, d }], dials: [Date], wa_sent: [{ step, at }], decided_at, decided_by }
//   decided_by: 'whatsapp' | 'call_centre' | 'aman' | 'ivr' | 'other' | null
// A call counts from the moment the agent pressed Call (a dial record, or the 9ance record); until that exists the time the result was saved is used.
const secs = (a, b) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000);
const pct = (n, d) => (d > 0 ? Math.round(n * 1000 / d) / 10 : 0);
const BY = ['whatsapp', 'call_centre', 'aman', 'ivr', 'other'];

function callTimes(o) {
  const t = [...(o.dials || []).map(x => ({ t: new Date(x), src: 'dial' })), ...(o.calls || []).map(c => ({ t: new Date(c.t), src: 'result', d: c.d }))]
    .filter(x => !isNaN(x.t)).sort((a, b) => a.t - b.t);
  return t;
}

// ---------------------------------------------------------------- report 3: the timeline of one order
// Order -> message 1 -> call 1 -> message 2 -> call 2, with the customer's taps in between and a
// yes/no against each promise of the flow. A tap is tied to a message by its send_id; when the tap
// arrived without one (the provider matched it to the order instead), the last message sent before
// the tap owns it.
// The WhatsApp service is given a minute to put a message on the wire. Message 1 is offered the
// moment the clock starts and is judged against one minute, which already allows for that. Message 2
// is not offered until it falls due at five minutes (lib/waBridge.js waits for it), so judging it
// against five would be judging an instant delivery: it gets the same one-minute allowance, six.
const WA_SEND_ALLOWANCE_SEC = 60;

const TAP_LABEL = { clicked_confirm: 'Confirm', clicked_cancel: 'Cancel', clicked_change_address: 'Change address', replied_text: 'Replied' };

function timelineRow(o, s) {
  const d = dueTimes(o.order_at, s), t0 = d.t0;
  const sent = (step) => (o.wa_sent || []).filter(w => Number(w.step) === step)
    .map(w => ({ at: new Date(w.at), send_id: w.send_id || null })).filter(w => !isNaN(w.at)).sort((a, b) => a.at - b.at)[0] || null;
  const wa1 = sent(0), wa2 = sent(1);

  const taps = (o.wa_taps || []).map(t => ({ event: t.event, at: new Date(t.at), send_id: t.send_id || null }))
    .filter(t => !isNaN(t.at)).sort((a, b) => a.at - b.at);
  const owner = (t) => {
    if (t.send_id) { if (wa2 && t.send_id === wa2.send_id) return 1; if (wa1 && t.send_id === wa1.send_id) return 0; }
    if (wa2 && t.at >= wa2.at) return 1;
    if (wa1 && t.at >= wa1.at) return 0;
    return null;                                   // tapped before anything was sent: belongs to neither
  };
  const tap1 = taps.find(t => owner(t) === 0) || null, tap2 = taps.find(t => owner(t) === 1) || null;

  // Attempt i is the moment its i-th dial was pressed; with no dial record the time its i-th result was saved stands in.
  const times = callTimes(o), dialTimes = times.filter(x => x.src === 'dial').map(x => x.t), resTimes = times.filter(x => x.src === 'result').map(x => x.t);
  const attempts = [];
  for (let i = 0; i < Math.max(dialTimes.length, resTimes.length); i++) attempts.push(dialTimes[i] || resTimes[i]);
  const results = (o.calls || []).slice().sort((a, b) => new Date(a.t) - new Date(b.t)).map(c => c.d);
  const call1 = attempts[0] || null, call2 = attempts[1] || null;

  const iso = (x) => (x ? new Date(x).toISOString() : null);
  const gap = (a, b) => (a && b ? Math.max(0, secs(a, b)) : null);
  const decidedAt = o.decided_at ? new Date(o.decided_at) : null;
  // A step that was never needed is not a step that was missed: when the order was already settled
  // before the step fell due, the promise does not apply and the column stays empty (null) instead
  // of reading as a failure and pulling the percentage down.
  const settledBefore = (due) => !!(decidedAt && o.status !== 'pending' && due && decidedAt < due);

  return {
    id: o.id, order_name: o.order_name, owner: o.owner || 'unassigned', order_at: iso(o.order_at), clock_started: iso(t0), amount: o.amount,
    // message 1: the promise is within 60 seconds of the clock starting
    wa1_at: iso(wa1 && wa1.at), wa1_delay_sec: wa1 ? gap(t0, wa1.at) : null, wa1_within_1_min: wa1 ? gap(t0, wa1.at) <= 60 : null,
    wa1_tap: tap1 ? TAP_LABEL[tap1.event] || tap1.event : (wa1 ? 'None' : null), wa1_tap_at: iso(tap1 && tap1.at), wa1_tap_after_sec: tap1 && wa1 ? gap(wa1.at, tap1.at) : null,
    // call 1: the promise is within 3 minutes of the clock starting
    call1_at: iso(call1), call1_after_sec: call1 ? gap(t0, call1) : null,
    call1_within_3_min: call1 ? gap(t0, call1) <= s.call1Min * 60 : (settledBefore(d.call1) ? null : false),
    call1_result: results[0] || null,
    // message 2: the promise is 5 minutes after the clock started, and it should follow a call 1 that did not settle the order
    wa2_at: iso(wa2 && wa2.at), wa2_delay_sec: wa2 ? gap(t0, wa2.at) : null, wa2_within_6_min: wa2 ? gap(t0, wa2.at) <= s.wa2Min * 60 + WA_SEND_ALLOWANCE_SEC : null,
    wa2_after_call1: wa2 ? (call1 ? wa2.at >= call1 : null) : null,
    wa2_tap: tap2 ? TAP_LABEL[tap2.event] || tap2.event : (wa2 ? 'None' : null), wa2_tap_at: iso(tap2 && tap2.at), wa2_tap_after_sec: tap2 && wa2 ? gap(wa2.at, tap2.at) : null,
    // call 2: the promise is within 5 minutes of message 2 going out
    call2_at: iso(call2), call2_after_sec: call2 ? gap(t0, call2) : null, call2_after_wa2_sec: call2 && wa2 ? gap(wa2.at, call2) : null,
    call2_within_5_min_of_wa2: !wa2 ? null
      : (call2 ? gap(wa2.at, call2) <= s.wa2Min * 60 : (settledBefore(new Date(wa2.at.getTime() + s.wa2Min * MIN)) ? null : false)),
    call2_within_10_min: call2 ? gap(t0, call2) <= s.call2Min * 60 : (settledBefore(d.call2) ? null : false),
    call2_result: results[1] || null,
    calls_made: attempts.length, status: o.status,
    decided_at: iso(decidedAt), sec_to_decision: decidedAt && o.status !== 'pending' ? gap(t0, decidedAt) : null,
    decided_by: o.status === 'pending' ? null : (o.decided_by || 'other'),
  };
}

function buildTimeline(orders, s) {
  const rows = orders.map(o => timelineRow(o, s));
  const yes = (k) => rows.filter(x => x[k] === true).length;
  const applies = (k) => rows.filter(x => x[k] !== null && x[k] !== undefined).length;
  const totals = {
    orders: rows.length,
    wa1_sent: rows.filter(x => x.wa1_at).length, wa1_within_1_min: yes('wa1_within_1_min'), wa1_tapped: rows.filter(x => x.wa1_tap && x.wa1_tap !== 'None').length,
    call1_made: rows.filter(x => x.call1_at).length, call1_within_3_min: yes('call1_within_3_min'),
    wa2_sent: rows.filter(x => x.wa2_at).length, wa2_within_6_min: yes('wa2_within_6_min'), wa2_after_call1: yes('wa2_after_call1'), wa2_tapped: rows.filter(x => x.wa2_tap && x.wa2_tap !== 'None').length,
    call2_made: rows.filter(x => x.call2_at).length, call2_within_5_min_of_wa2: yes('call2_within_5_min_of_wa2'),
    confirmed: rows.filter(x => x.status === 'confirmed').length, cancelled: rows.filter(x => x.status === 'cancelled').length, open: rows.filter(x => x.status === 'pending').length,
  };
  totals.call2_within_10_min = yes('call2_within_10_min');
  // How this set splits by who it was routed to. The page shows it next to the filter so the parts are visibly the whole.
  totals.by_owner = { cc: 0, aman: 0, unassigned: 0 };
  rows.forEach(x => { totals.by_owner[x.owner] = (totals.by_owner[x.owner] || 0) + 1; });
  totals.call1_expected = applies('call1_within_3_min');            // orders that still needed a call
  totals.call2_expected = applies('call2_within_10_min');
  totals.not_needed = rows.length - totals.call1_expected;           // settled before call 1 fell due
  // Every percentage is measured over the orders in the range, so they share one denominator and
  // can be read against each other. A step that was never owed stays blank on its row but is still
  // counted below, which is why a channel can never reach 100% while another settles orders first.
  const over = (n) => pct(n, rows.length);
  totals.wa1_within_1_min_pct = over(totals.wa1_within_1_min);
  totals.wa1_tapped_pct = over(totals.wa1_tapped);
  totals.call1_within_3_min_pct = over(totals.call1_within_3_min);
  totals.wa2_within_6_min_pct = over(totals.wa2_within_6_min);
  totals.wa2_tapped_pct = over(totals.wa2_tapped);
  totals.call2_within_5_min_pct = over(totals.call2_within_5_min_of_wa2);
  totals.call2_within_10_min_pct = over(totals.call2_within_10_min);
  totals.confirmed_pct = over(totals.confirmed);
  totals.cancelled_pct = over(totals.cancelled);
  totals.open_pct = over(totals.open);
  // who settled the order, as a share of every order in the range
  BY.forEach(k => {
    totals['confirmed_by_' + k] = rows.filter(x => x.status === 'confirmed' && x.decided_by === k).length;
    totals['confirmed_by_' + k + '_pct'] = over(totals['confirmed_by_' + k]);
  });
  return { totals, rows };
}

function buildReports(orders, s, now = new Date()) {
  const r1 = [], r2 = [];
  for (const o of orders) {
    const d = dueTimes(o.order_at, s), t0 = d.t0.getTime();
    const times = callTimes(o);
    // the first call: the earliest dial; a result saved with no dial record stands in for the dial
    const dials = times.filter(x => x.src === 'dial'), firstCall = (dials[0] || times[0]) || null;
    // Attempt number i happened when its i-th dial was pressed; with no dial record the time its i-th result was saved stands in (a dial and its result are the same attempt).
    const resTimes = times.filter(x => x.src === 'result').map(x => x.t), dialTimes = dials.map(x => x.t), firstAttemptTimes = [];
    for (let i = 0; i < Math.max(resTimes.length, dialTimes.length); i++) firstAttemptTimes.push(dialTimes[i] || resTimes[i]);
    const firstResult = (o.calls || []).slice().sort((a, b) => new Date(a.t) - new Date(b.t))[0];
    const wa1 = (o.wa_sent || []).filter(w => Number(w.step) === 0).map(w => new Date(w.at)).sort((a, b) => a - b)[0] || null;
    const decidedAt = o.decided_at ? new Date(o.decided_at) : null, by = o.decided_by || null;
    const secToFirst = firstCall ? Math.max(0, secs(d.t0, firstCall.t)) : null;
    r1.push({ id: o.id, order_name: o.order_name, owner: o.owner || 'unassigned', order_at: new Date(o.order_at).toISOString(), clock_started: d.t0.toISOString(), amount: o.amount,
      wa1_sent_at: wa1 ? wa1.toISOString() : null, wa1_delay_sec: wa1 ? Math.max(0, secs(d.t0, wa1)) : null,
      first_call_at: firstCall ? firstCall.t.toISOString() : null, first_call_source: firstCall ? firstCall.src : null, sec_to_first_call: secToFirst,
      called: secToFirst === null ? 'not_called' : secToFirst <= s.call1Min * 60 ? 'within_3_min' : secToFirst <= 5 * 60 ? 'within_5_min' : 'later',
      first_result: firstResult ? firstResult.d : null, calls_made: firstAttemptTimes.length, status: o.status,
      confirmed_by: o.status === 'confirmed' ? (by || 'other') : null, decided_at: decidedAt ? decidedAt.toISOString() : null, sec_to_decision: decidedAt && o.status !== 'pending' ? Math.max(0, secs(d.t0, decidedAt)) : null });
    // report 2: the first 10 minutes after the order time
    const w = t0 + s.call2Min * MIN;
    const inWin = firstAttemptTimes.filter(x => x.getTime() <= w + 59e3).length;        // a call pressed at 10:00 still counts for the window
    const decidedInWin = decidedAt && o.status !== 'pending' && decidedAt.getTime() <= w + 59e3;
    const decidedBefore10 = decidedInWin ? o.status : 'open';
    const place_ = o.status === 'pending' ? place({ created_at: o.order_at, attempts: o.calls ? o.calls.length : 0, callback_at: o.callback_at }, now, s).where : null;
    r2.push({ id: o.id, order_name: o.order_name, owner: o.owner || 'unassigned', order_at: new Date(o.order_at).toISOString(), calls_in_10_min: inWin, state_at_10_min: decidedBefore10,
      confirmed_by_in_10_min: decidedInWin && o.status === 'confirmed' ? (by || 'other') : null, status_now: o.status, confirmed_by_now: o.status === 'confirmed' ? (by || 'other') : null,
      went_to_backlog: o.status === 'pending' && place_ === 'backlog' });
  }
  const n = orders.length;
  const t1 = { orders: n, called_within_3_min: r1.filter(x => x.called === 'within_3_min').length, called_within_5_min: r1.filter(x => x.called === 'within_3_min' || x.called === 'within_5_min').length,
    called_later: r1.filter(x => x.called === 'later').length, not_called: r1.filter(x => x.called === 'not_called').length, called_any: r1.filter(x => x.called !== 'not_called').length,
    wa1_sent: r1.filter(x => x.wa1_sent_at).length, wa1_within_60s: r1.filter(x => x.wa1_delay_sec !== null && x.wa1_delay_sec <= 60).length,
    confirmed: r1.filter(x => x.status === 'confirmed').length, cancelled: r1.filter(x => x.status === 'cancelled').length, open: r1.filter(x => x.status === 'pending').length };
  BY.forEach(k => { t1['confirmed_by_' + k] = r1.filter(x => x.confirmed_by === k).length; });
  t1.within_3_min_pct = pct(t1.called_within_3_min, n); t1.within_5_min_pct = pct(t1.called_within_5_min, n); t1.confirmed_pct = pct(t1.confirmed, n);
  const t2 = { orders: n, called_in_10_min: r2.filter(x => x.calls_in_10_min > 0).length, calls_in_10_min: r2.reduce((a, x) => a + x.calls_in_10_min, 0),
    confirmed_in_10_min: r2.filter(x => x.state_at_10_min === 'confirmed').length, cancelled_in_10_min: r2.filter(x => x.state_at_10_min === 'cancelled').length, open_after_10_min: r2.filter(x => x.state_at_10_min === 'open').length,
    still_open_now: r2.filter(x => x.status_now === 'pending').length, in_backlog_now: r2.filter(x => x.went_to_backlog).length };
  BY.forEach(k => { t2['confirmed_in_10_min_by_' + k] = r2.filter(x => x.confirmed_by_in_10_min === k).length; });
  t2.confirmed_in_10_min_pct = pct(t2.confirmed_in_10_min, n);
  return { report1: { totals: t1, rows: r1 }, report2: { totals: t2, rows: r2 }, report3: buildTimeline(orders, s) };
}

// The order of the Call now list: by rank; new orders newest first, everything else by due time. Rows are { order_at, flow: { rank, due_ms } }.
function byWork(a, b) {
  const r = a.flow.rank - b.flow.rank;
  if (r) return r;
  if (a.flow.rank === 0 || a.flow.rank === 2) return new Date(b.order_at) - new Date(a.order_at);
  // second calls before third and fourth ones: a later call connects far less often (owner 2026-12-25)
  if (a.flow.rank === 3 && (a.flow.step >= 3) !== (b.flow.step >= 3)) return a.flow.step >= 3 ? 1 : -1;
  return a.flow.due_ms - b.flow.due_ms;
}

// The backlog: a callback that is due, then orders waiting for their 1st or 2nd call, then the rest; newest first inside each.
// Rows are { order_at, callback_at, flow_attempts }. All four calls stay (owner 2026-12-25).
function backlogOrder(now) {
  const group = (r) => (r.callback_at && new Date(r.callback_at) <= new Date(now) ? 0 : Number(r.flow_attempts || 0) < 2 ? 1 : 2);
  return (a, b) => group(a) - group(b) || new Date(b.order_at) - new Date(a.order_at);
}

module.exports = { backlogOrder, byWork, workDayOf, inHours, flowOwned, settings, parts, active, flowOrder, routeFor, startOf, dueTimes, backlogReason, place, bannerFor, buildReports, buildTimeline, timelineRow, callTimes, dayStart, MIN };
