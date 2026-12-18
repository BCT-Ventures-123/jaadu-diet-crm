const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../lib/ccFlow');
const s = f.settings({});
const at = (iso) => new Date(iso + '+05:30');

test('settings: defaults, off switch, overrides', () => {
  assert.equal(s.on, true);
  assert.equal(s.openMin, 8 * 60 + 57); assert.equal(s.closeMin, 18 * 60 + 30);
  assert.equal(s.backlogOnlyFromMin, 18 * 60);                                                   // the last 30 minutes, not the last hour
  assert.equal(f.settings({ CC_FLOW_BACKLOG_FROM: '17:30' }).backlogOnlyFromMin, 17 * 60 + 30);   // still overridable
  assert.equal(f.settings({ CC_FLOW: 'off' }).on, false);
  assert.equal(f.settings({ CC_FLOW_TO: '2026-12-20' }).flowTo.toISOString(), at('2026-12-21T00:00:00').toISOString());
  assert.equal(f.settings({ CC_FLOW_OPEN: '09:15' }).openMin, 9 * 60 + 15);
});

test('active: starts at 18:30 on 2026-12-08, ends after the last flow day (when one is set), off switch', () => {
  const s = f.settings({ CC_FLOW_TO: '2026-12-16' });
  assert.equal(f.active(at('2026-12-08T18:29:00'), s), false);
  assert.equal(f.active(at('2026-12-08T18:30:00'), s), true);
  assert.equal(f.active(at('2026-12-16T23:59:00'), s), true);
  assert.equal(f.active(at('2026-12-17T00:00:00'), s), false);
  assert.equal(f.active(at('2026-12-10T12:00:00'), f.settings({ CC_FLOW: 'off' })), false);
});

test('active: with no end date set the flow keeps running (owner 2026-12-17)', () => {
  const open = f.settings({});
  assert.equal(f.active(at('2026-12-17T12:00:00'), open), true);
  assert.equal(f.active(at('2027-06-01T12:00:00'), open), true);
  assert.equal(f.active(at('2027-06-01T12:00:00'), f.settings({ CC_FLOW: 'off' })), false);
});

test('routing: night, morning, daytime, Saturday, Sunday, edges', () => {
  const r = (iso) => f.routeFor(at(iso), s) && f.routeFor(at(iso), s).assigned_to;
  assert.equal(r('2026-12-08T18:29:00'), null);            // before the flow starts: old routing
  assert.equal(r('2026-12-08T18:30:00'), 'InHouse');       // Tuesday 18:30 starts the night rule
  assert.equal(r('2026-12-09T08:56:00'), 'InHouse');       // Wednesday before 08:57
  assert.equal(r('2026-12-09T08:57:00'), 'CC');            // exactly at opening
  assert.equal(r('2026-12-09T18:29:00'), 'CC');
  assert.equal(r('2026-12-09T18:30:00'), 'InHouse');
  assert.equal(r('2026-12-12T11:00:00'), 'InHouse');       // Saturday all day
  assert.equal(r('2026-12-13T07:00:00'), 'CC');            // Sunday early: the call centre (Aman is off)
  assert.equal(r('2026-12-13T12:00:00'), 'CC');
  assert.equal(r('2026-12-13T19:00:00'), 'InHouse');       // Sunday night waits for Monday
  assert.equal(f.routeFor(at('2026-12-17T10:00:00'), f.settings({ CC_FLOW_TO: '2026-12-16' })), null);   // after the flow (when an end date is set)
  assert.equal(f.routeFor(at('2026-12-10T10:00:00'), f.settings({ CC_FLOW: 'off' })), null);
});

test('timeline: due times and the early-order clock start', () => {
  const d = f.dueTimes(at('2026-12-09T09:00:00'), s);
  assert.equal(d.call1.toISOString(), at('2026-12-09T09:03:00').toISOString());
  assert.equal(d.wa2.toISOString(), at('2026-12-09T09:05:00').toISOString());
  assert.equal(d.call2.toISOString(), at('2026-12-09T09:10:00').toISOString());
  const e = f.dueTimes(at('2026-12-13T07:00:00'), s);                 // Sunday early: the clock starts when the call centre opens
  assert.equal(e.t0.toISOString(), at('2026-12-13T08:57:00').toISOString());
  assert.equal(e.call1.toISOString(), at('2026-12-13T09:00:00').toISOString());
});

test('place: live steps, backlog reasons, callbacks, old orders', () => {
  const o = (created, attempts, extra) => ({ created_at: at(created), attempts, ...(extra || {}) });
  const p = f.place(o('2026-12-09T09:00:00', 0), at('2026-12-09T09:01:00'), s);
  assert.equal(p.where, 'live'); assert.equal(p.step, 1); assert.equal(p.due_ms, 2 * 60e3);
  const p2 = f.place(o('2026-12-09T09:00:00', 0), at('2026-12-09T09:04:00'), s);
  assert.equal(p2.where, 'live'); assert.equal(p2.due_ms, -60e3);        // overdue by 1 minute
  const p3 = f.place(o('2026-12-09T09:00:00', 1), at('2026-12-09T09:06:00'), s);
  assert.equal(p3.step, 2); assert.equal(p3.due_ms, 4 * 60e3);
  const third = f.place(o('2026-12-09T09:00:00', 2), at('2026-12-09T09:12:00'), s);                             // two calls done: still fresh, call 3 about 2 hours after the order
  assert.equal(third.where, 'later'); assert.equal(third.due.toISOString(), at('2026-12-09T11:00:00').toISOString());
  assert.equal(f.place(o('2026-12-09T09:00:00', 2), at('2026-12-09T11:01:00'), s).where, 'live');
  assert.equal(f.place(o('2026-12-09T09:00:00', 2, { last_call_at: at('2026-12-09T10:50:00') }), at('2026-12-09T11:01:00'), s).where, 'later');   // not twice within 90 minutes
  const fourth = f.place(o('2026-12-09T09:00:00', 3), at('2026-12-09T12:00:00'), s);
  assert.equal(fourth.where, 'later'); assert.equal(fourth.due.toISOString(), at('2026-12-09T17:00:00').toISOString());
  assert.deepEqual(f.place(o('2026-12-09T09:00:00', 4), at('2026-12-09T17:30:00'), s), { where: 'backlog', reason: 'calls_done' });
  assert.equal(f.place(o('2026-12-08T11:00:00', 0), at('2026-12-09T10:00:00'), s).where, 'fresh');             // placed before the flow days
  assert.equal(f.place(o('2026-12-09T11:00:00', 1), at('2026-12-10T10:00:00'), s).where, 'live');              // under 24 hours old: still fresh next morning
  assert.equal(f.place(o('2026-12-09T11:00:00', 1), at('2026-12-10T11:00:00'), s).reason, 'older_order');
  assert.equal(f.place(o('2026-12-09T17:00:00', 1), at('2026-12-09T18:30:00'), s).reason, 'after_close');       // the 6:30 sweep takes everything
  assert.equal(f.place(o('2026-12-09T17:00:00', 1), at('2026-12-09T18:29:00'), s).where, 'live');
  assert.equal(f.place(o('2026-12-09T09:00:00', 1, { callback_at: at('2026-12-09T15:00:00') }), at('2026-12-09T09:06:00'), s).where, 'callback');
  assert.equal(f.place(o('2026-12-09T09:00:00', 1, { callback_at: at('2026-12-09T09:05:00') }), at('2026-12-09T09:06:00'), s).where, 'live');   // callback time has passed
  // today's order placed before the flow days: still in the normal Fresh list until the sweep
  assert.equal(f.place(o('2026-12-08T10:00:00', 0), at('2026-12-08T18:00:00'), s).where, 'fresh');
  assert.equal(f.place(o('2026-12-08T10:00:00', 0), at('2026-12-08T18:30:00'), s).where, 'backlog');
  // outside the flow (an end date was set) everything is Fresh again
  assert.equal(f.place(o('2026-12-09T09:00:00', 5), at('2026-12-18T09:00:00'), f.settings({ CC_FLOW_TO: '2026-12-16' })).where, 'fresh');
  assert.equal(f.place(o('2026-12-09T09:00:00', 0), at('2026-12-09T09:01:00'), f.settings({ CC_FLOW: 'off' })).where, 'fresh');
});

test('Call now order: live orders first (newest first), then night orders, then retries', () => {
  const now = at('2026-12-10T09:30:00');
  const mk = (id, created, attempts) => ({ id, order_at: at(created), flow: f.place({ created_at: at(created), attempts }, now, s) });
  const rows = [mk('night1', '2026-12-09T22:00:00', 0), mk('retry', '2026-12-09T15:00:00', 1), mk('live_old', '2026-12-10T09:10:00', 0), mk('night2', '2026-12-10T02:00:00', 0), mk('live_new', '2026-12-10T09:29:00', 0)];
  assert.deepEqual(rows.sort(f.byWork).map(r => r.id), ['live_new', 'live_old', 'night2', 'night1', 'retry']);
});

test('banner: the last 30 minutes are backlog only, closed after 18:30 and before opening', () => {
  assert.equal(f.bannerFor(at('2026-12-09T12:00:00'), s), null);
  // owner 2026-12-11: fresh leads are called until 6, so 17:30 and 17:59 are still ordinary working time
  assert.equal(f.bannerFor(at('2026-12-09T17:30:00'), s), null);
  assert.equal(f.bannerFor(at('2026-12-09T17:59:00'), s), null);
  assert.equal(f.bannerFor(at('2026-12-09T18:00:00'), s).mode, 'backlog_only');
  assert.equal(f.bannerFor(at('2026-12-09T18:29:00'), s).mode, 'backlog_only');
  assert.equal(f.bannerFor(at('2026-12-09T18:30:00'), s).mode, 'closed');
  assert.equal(f.bannerFor(at('2026-12-09T08:00:00'), s).mode, 'closed');
  assert.equal(f.bannerFor(at('2026-12-20T12:00:00'), s), null);
});

const ord = (id, order, extra) => ({ id, order_name: '#' + id, order_at: at(order), amount: 599, status: 'pending', calls: [], dials: [], wa_sent: [], ...(extra || {}) });

test('reports: report 1 buckets, WhatsApp delay, who confirmed', () => {
  const rows = [
    ord('1', '2026-12-09T09:00:00', { dials: [at('2026-12-09T09:03:00')], calls: [{ t: at('2026-12-09T09:04:00'), d: 'confirmed' }], status: 'confirmed', decided_at: at('2026-12-09T09:04:00'), decided_by: 'call_centre', wa_sent: [{ step: 0, at: at('2026-12-09T09:00:40') }] }),
    ord('2', '2026-12-09T09:10:00', { dials: [at('2026-12-09T09:16:30')], calls: [{ t: at('2026-12-09T09:17:00'), d: 'dnp' }] }),                                        // called after 6.5 min
    ord('3', '2026-12-09T09:20:00', { status: 'confirmed', decided_at: at('2026-12-09T09:22:00'), decided_by: 'whatsapp', wa_sent: [{ step: 0, at: at('2026-12-09T09:20:30') }, { step: 1, at: at('2026-12-09T09:25:00') }] }),   // WhatsApp before any call
    ord('4', '2026-12-09T09:30:00', { dials: [at('2026-12-09T09:34:30')], calls: [] }),                                                                                     // dialled at 4.5 min
    ord('5', '2026-12-09T09:40:00', { calls: [{ t: at('2026-12-09T09:42:00'), d: 'dnp' }] }),                                                                                // no dial record: the result time stands in
    ord('6', '2026-12-09T09:50:00'),
  ];
  const { report1: r1, report2: r2 } = f.buildReports(rows, s, at('2026-12-09T10:30:00'));
  const t = r1.totals;
  assert.equal(t.orders, 6);
  assert.equal(t.called_within_3_min, 2);                           // order 1 (3:00 min) and order 5 (2 min, result time)
  assert.equal(t.called_within_5_min, 3);                           // plus order 4 (4.5 min)
  assert.equal(t.called_later, 1);
  assert.equal(t.not_called, 2);                                    // orders 3 and 6
  assert.equal(t.called_any + t.not_called, t.orders);
  assert.equal(t.confirmed, 2); assert.equal(t.confirmed_by_call_centre, 1); assert.equal(t.confirmed_by_whatsapp, 1);
  assert.equal(t.confirmed_by_call_centre + t.confirmed_by_whatsapp + t.confirmed_by_aman + t.confirmed_by_ivr + t.confirmed_by_other, t.confirmed);
  assert.equal(t.wa1_sent, 2); assert.equal(t.wa1_within_60s, 2);
  assert.equal(r1.rows[0].sec_to_first_call, 180); assert.equal(r1.rows[0].first_call_source, 'dial'); assert.equal(r1.rows[4].first_call_source, 'result');
  assert.equal(r1.rows[0].wa1_delay_sec, 40);
  assert.equal(t.open, 4);
  // report 2
  const u = r2.totals;
  assert.equal(u.confirmed_in_10_min, 2); assert.equal(u.confirmed_in_10_min_by_whatsapp, 1); assert.equal(u.confirmed_in_10_min_by_call_centre, 1);
  assert.equal(u.called_in_10_min, 4);                              // orders 1, 2 (6.5 min), 4 (4.5 min) and 5 (2 min) are called inside their 10 minutes; 3 and 6 are not
});

test('reports: a confirmation after the 10 minutes is not in the 10-minute column, and totals add up', () => {
  const rows = [ord('1', '2026-12-09T09:00:00', { status: 'confirmed', decided_at: at('2026-12-09T09:30:00'), decided_by: 'whatsapp' }), ord('2', '2026-12-09T09:00:00', { status: 'cancelled', decided_at: at('2026-12-09T09:05:00'), decided_by: 'call_centre' })];
  const { report2: r2 } = f.buildReports(rows, s, at('2026-12-09T12:00:00'));
  assert.equal(r2.totals.confirmed_in_10_min, 0); assert.equal(r2.totals.cancelled_in_10_min, 1); assert.equal(r2.totals.open_after_10_min, 1);
  assert.equal(r2.totals.confirmed_in_10_min + r2.totals.cancelled_in_10_min + r2.totals.open_after_10_min, r2.totals.orders);
});

test('reports: an order with two calls and still open stays fresh, not backlog', () => {
  const rows = [ord('1', '2026-12-09T09:00:00', { dials: [at('2026-12-09T09:03:00'), at('2026-12-09T09:10:00')], calls: [{ t: at('2026-12-09T09:04:00'), d: 'dnp' }, { t: at('2026-12-09T09:11:00'), d: 'dnp' }] })];
  const { report1, report2 } = f.buildReports(rows, s, at('2026-12-09T09:30:00'));
  assert.equal(report1.rows[0].calls_made, 2); assert.equal(report2.totals.calls_in_10_min, 2); assert.equal(report2.totals.in_backlog_now, 0);
});

test('reports: empty list is all zeros', () => {
  const r = f.buildReports([], s, at('2026-12-09T09:30:00'));
  assert.equal(r.report1.totals.orders, 0); assert.equal(r.report1.totals.within_3_min_pct, 0); assert.equal(r.report2.totals.confirmed_in_10_min, 0);
});



// ---- WhatsApp message 2 of the fast flow (lib/waBridge.js)
const wa = require('../lib/waBridge');
test('WhatsApp: flow orders get message 2 at +5 minutes unless call 1 connected; normal orders keep the 4-hour rule', () => {
  const ws = wa.settings({ WA_MODE: 'on', WA_GO_LIVE: '2026-12-01T00:00:00+05:30' });
  const base = { created_at: at('2026-12-09T09:00:00'), phone: '9876543210', last_step: 0, last_status: 'sent', last_sent_at: at('2026-12-09T09:00:30'), person_spoke_at: null };
  // call 1 connected at 9:04 (owner 2026-12-11): the customer was reached, message 2 is not sent at 9:05; the normal rules take over
  const reached = wa.decide({ ...base, flow_cc: true, person_spoke_at: at('2026-12-09T09:04:00') }, at('2026-12-09T09:05:00'), ws);
  assert.equal(reached.action, 'wait'); assert.notEqual(reached.reason, 'flow_second_message');
  const flow = { ...base, flow_cc: true };
  const d4 = wa.decide(flow, at('2026-12-09T09:04:30'), ws);
  assert.equal(d4.action, 'wait'); assert.equal(d4.reason, 'flow_wait'); assert.equal(d4.not_before.toISOString(), at('2026-12-09T09:05:00').toISOString());
  const d5 = wa.decide(flow, at('2026-12-09T09:05:00'), ws);
  assert.deepEqual([d5.action, d5.step, d5.template_key], ['offer', 1, 'reminder_1']);
  assert.equal(wa.decide(base, at('2026-12-09T09:05:00'), ws).action, 'wait');                              // a normal order still waits 4 hours
  // the message after that follows the normal rule: 4 hours after message 2 was sent
  const next = { ...flow, last_step: 1, last_sent_at: at('2026-12-09T09:05:10') };
  assert.equal(wa.decide(next, at('2026-12-09T10:00:00'), ws).action, 'wait');
  assert.equal(wa.decide({ ...next, person_spoke_at: null }, at('2026-12-09T13:05:10'), ws).step, 2);
  // opt-out and a customer who asked for a person still stop it
  assert.equal(wa.decide({ ...flow, opted_out: true }, at('2026-12-09T09:06:00'), ws).action, 'stop');
  assert.equal(wa.decide({ ...flow, wa_stop: true }, at('2026-12-09T09:06:00'), ws).action, 'stop');
});

// ---------------------------------------------------------------- report 3: the per-order timeline
const tl = (o) => f.timelineRow({ status: 'pending', wa_sent: [], wa_taps: [], dials: [], calls: [], ...o }, s);
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }) : null);

test('timeline: every step on time, confirmed on call 2', () => {
  const r = tl({ order_name: '#1', order_at: at('2026-12-09T10:00:00'), status: 'confirmed', decided_by: 'call_centre', decided_at: at('2026-12-09T10:11:00'),
    wa_sent: [{ step: 0, at: at('2026-12-09T10:00:30'), send_id: 'm1' }, { step: 1, at: at('2026-12-09T10:05:00'), send_id: 'm2' }],
    dials: [at('2026-12-09T10:03:00'), at('2026-12-09T10:10:00')],
    calls: [{ t: at('2026-12-09T10:03:30'), d: 'dnp' }, { t: at('2026-12-09T10:10:30'), d: 'confirmed' }] });
  assert.equal(r.wa1_delay_sec, 30); assert.equal(r.wa1_within_1_min, true);
  assert.equal(hm(r.call1_at), '10:03:00'); assert.equal(r.call1_within_3_min, true); assert.equal(r.call1_result, 'dnp');
  assert.equal(r.wa2_within_6_min, true); assert.equal(r.wa2_after_call1, true);
  assert.equal(r.call2_after_wa2_sec, 300); assert.equal(r.call2_within_5_min_of_wa2, true); assert.equal(r.call2_result, 'confirmed');
});

test('timeline: a tap is tied to its message by send_id', () => {
  const r = tl({ order_name: '#2', order_at: at('2026-12-09T12:00:00'), status: 'cancelled', decided_by: 'whatsapp', decided_at: at('2026-12-09T12:06:00'),
    wa_sent: [{ step: 0, at: at('2026-12-09T12:01:00'), send_id: 'b1' }, { step: 1, at: at('2026-12-09T12:05:00'), send_id: 'b2' }],
    wa_taps: [{ event: 'clicked_cancel', at: at('2026-12-09T12:06:00'), send_id: 'b2' }],
    dials: [at('2026-12-09T12:03:00')], calls: [{ t: at('2026-12-09T12:03:10'), d: 'dnp' }] });
  assert.equal(r.wa1_tap, 'None');
  assert.equal(r.wa2_tap, 'Cancel'); assert.equal(r.wa2_tap_after_sec, 60);
});

test('timeline: a tap with no send_id belongs to the last message sent before it', () => {
  const two = [{ step: 0, at: at('2026-12-09T13:01:00'), send_id: 'c1' }, { step: 1, at: at('2026-12-09T13:05:00'), send_id: 'c2' }];
  const late = tl({ order_at: at('2026-12-09T13:00:00'), wa_sent: two, wa_taps: [{ event: 'clicked_confirm', at: at('2026-12-09T13:07:00'), send_id: null }] });
  assert.equal(late.wa2_tap, 'Confirm'); assert.equal(late.wa1_tap, 'None');
  const early = tl({ order_at: at('2026-12-09T13:00:00'), wa_sent: two, wa_taps: [{ event: 'clicked_confirm', at: at('2026-12-09T13:03:00'), send_id: null }] });
  assert.equal(early.wa1_tap, 'Confirm'); assert.equal(early.wa2_tap, 'None');
});

test('timeline: a step settled before it fell due is not applicable, not a miss', () => {
  // confirmed on the WhatsApp tap at +2 min, so call 1 (due at +3) was never needed
  const r = tl({ order_at: at('2026-12-09T11:00:00'), status: 'confirmed', decided_by: 'whatsapp', decided_at: at('2026-12-09T11:02:00'),
    wa_sent: [{ step: 0, at: at('2026-12-09T11:00:40'), send_id: 'a1' }],
    wa_taps: [{ event: 'clicked_confirm', at: at('2026-12-09T11:02:00'), send_id: 'a1' }] });
  assert.equal(r.wa1_tap, 'Confirm'); assert.equal(r.wa1_tap_after_sec, 80);
  assert.equal(r.call1_at, null);
  assert.equal(r.call1_within_3_min, null);          // null, not false: no call was owed
  assert.equal(r.call2_within_5_min_of_wa2, null);   // message 2 never went out
});

test('timeline: an open order with no call IS a miss', () => {
  const r = tl({ order_at: at('2026-12-09T14:00:00'), status: 'pending',
    wa_sent: [{ step: 0, at: at('2026-12-09T14:03:00'), send_id: 'd1' }] });
  assert.equal(r.wa1_within_1_min, false);
  assert.equal(r.call1_within_3_min, false);         // still owed a call and never got one
  assert.equal(r.decided_by, null); assert.equal(r.sec_to_decision, null);
});

test('timeline: the clock starts at opening time for an early order', () => {
  const r = tl({ order_at: at('2026-12-09T06:00:00'), status: 'confirmed', decided_by: 'call_centre', decided_at: at('2026-12-09T09:01:00'),
    wa_sent: [{ step: 0, at: at('2026-12-09T08:57:30'), send_id: 'e1' }],
    dials: [at('2026-12-09T08:59:00')], calls: [{ t: at('2026-12-09T08:59:30'), d: 'confirmed' }] });
  assert.equal(hm(r.clock_started), '08:57:00');
  assert.equal(r.wa1_within_1_min, true); assert.equal(r.call1_within_3_min, true);
});

test('timeline: nothing happened, and the empty list', () => {
  const r = tl({ order_at: at('2026-12-09T15:00:00') });
  assert.equal(r.wa1_at, null); assert.equal(r.wa1_tap, null); assert.equal(r.calls_made, 0);
  assert.equal(f.buildTimeline([], s).totals.orders, 0);
});

test('timeline totals: every percentage is out of all the orders in the range', () => {
  const t = f.buildTimeline([
    // confirmed on WhatsApp before call 1 was due: never needed a call
    { order_name: '#1', order_at: at('2026-12-09T10:00:00'), status: 'confirmed', decided_by: 'whatsapp', decided_at: at('2026-12-09T10:02:00'),
      wa_sent: [{ step: 0, at: at('2026-12-09T10:00:30'), send_id: 'x' }], wa_taps: [{ event: 'clicked_confirm', at: at('2026-12-09T10:02:00'), send_id: 'x' }], dials: [], calls: [] },
    // called on time, still open
    { order_name: '#2', order_at: at('2026-12-09T11:00:00'), status: 'pending', decided_by: null, decided_at: null,
      wa_sent: [{ step: 0, at: at('2026-12-09T11:05:00'), send_id: 'y' }], wa_taps: [], dials: [at('2026-12-09T11:01:00')], calls: [{ t: at('2026-12-09T11:01:30'), d: 'dnp' }] },
  ], s).totals;
  assert.equal(t.orders, 2);
  assert.equal(t.wa1_sent, 2); assert.equal(t.wa1_within_1_min, 1); assert.equal(t.wa1_within_1_min_pct, 50);
  assert.equal(t.wa1_tapped, 1);
  assert.equal(t.not_needed, 1);                     // order 1 was settled first
  assert.equal(t.call1_expected, 1);                 // so only order 2 owed a call
  assert.equal(t.call1_within_3_min, 1);
  assert.equal(t.call1_within_3_min_pct, 50);        // 1 of 2 orders: the denominator is always the orders
  assert.equal(t.confirmed, 1); assert.equal(t.confirmed_pct, 50);
  assert.equal(t.open, 1); assert.equal(t.open_pct, 50);
  assert.equal(t.confirmed_by_whatsapp, 1); assert.equal(t.confirmed_by_whatsapp_pct, 50);
  assert.equal(t.confirmed_by_call_centre, 0); assert.equal(t.confirmed_by_call_centre_pct, 0);
});

test('timeline: call 2 is also measured against the 10 minute promise from the clock', () => {
  const on = tl({ order_at: at('2026-12-09T10:00:00'), status: 'confirmed', decided_by: 'call_centre', decided_at: at('2026-12-09T10:10:30'),
    wa_sent: [{ step: 0, at: at('2026-12-09T10:00:30'), send_id: 'm1' }, { step: 1, at: at('2026-12-09T10:05:00'), send_id: 'm2' }],
    dials: [at('2026-12-09T10:03:00'), at('2026-12-09T10:09:30')],
    calls: [{ t: at('2026-12-09T10:03:10'), d: 'dnp' }, { t: at('2026-12-09T10:10:00'), d: 'confirmed' }] });
  assert.equal(on.call2_within_10_min, true);        // 9m30s from the clock
  const late = tl({ order_at: at('2026-12-09T10:00:00'), status: 'pending',
    wa_sent: [{ step: 0, at: at('2026-12-09T10:00:30'), send_id: 'm1' }, { step: 1, at: at('2026-12-09T10:05:00'), send_id: 'm2' }],
    dials: [at('2026-12-09T10:03:00'), at('2026-12-09T10:14:00')],
    calls: [{ t: at('2026-12-09T10:03:10'), d: 'dnp' }, { t: at('2026-12-09T10:14:10'), d: 'dnp' }] });
  assert.equal(late.call2_within_10_min, false);     // 14 minutes
  assert.equal(late.call2_within_5_min_of_wa2, false);
});

test('timeline: exactly on the mark counts as within, and earlier certainly does', () => {
  const exact = tl({ order_at: at('2026-12-09T10:00:00'), status: 'pending',
    wa_sent: [{ step: 0, at: at('2026-12-09T10:01:00'), send_id: 'x' }], dials: [at('2026-12-09T10:03:00')], calls: [{ t: at('2026-12-09T10:03:00'), d: 'dnp' }] });
  assert.equal(exact.wa1_within_1_min, true);        // exactly 60 seconds
  assert.equal(exact.call1_within_3_min, true);      // exactly 3 minutes
  const early = tl({ order_at: at('2026-12-09T10:00:00'), status: 'pending',
    wa_sent: [{ step: 0, at: at('2026-12-09T10:00:10'), send_id: 'x' }], dials: [at('2026-12-09T10:02:00')], calls: [{ t: at('2026-12-09T10:02:00'), d: 'dnp' }] });
  assert.equal(early.call1_within_3_min, true);      // minute 2 is within 3 minutes
});

test('timeline: message 2 is judged at six minutes, the five it waits for plus the minute to send', () => {
  const base = { order_at: at('2026-12-09T10:00:00'), status: 'pending', dials: [], calls: [] };
  const wa2at = (t) => ({ ...base, wa_sent: [{ step: 0, at: at('2026-12-09T10:00:30'), send_id: 'a' }, { step: 1, at: at('2026-12-09T10:' + t), send_id: 'b' }] });
  // lib/waBridge.js does not even offer message 2 before five minutes, so five flat is the earliest
  // it can go out; anything inside the sender's minute after that is on time.
  assert.equal(tl(wa2at('05:00')).wa2_within_6_min, true);
  assert.equal(tl(wa2at('05:40')).wa2_within_6_min, true);   // the usual send lag: used to read as a miss
  assert.equal(tl(wa2at('06:00')).wa2_within_6_min, true);   // exactly on the mark
  assert.equal(tl(wa2at('06:01')).wa2_within_6_min, false);  // genuinely late
  assert.equal(tl(wa2at('09:00')).wa2_within_6_min, false);
  // message 1 keeps its own one minute, measured from the clock start
  assert.equal(tl({ ...base, wa_sent: [{ step: 0, at: at('2026-12-09T10:01:00'), send_id: 'a' }] }).wa1_within_1_min, true);
  assert.equal(tl({ ...base, wa_sent: [{ step: 0, at: at('2026-12-09T10:01:01'), send_id: 'a' }] }).wa1_within_1_min, false);
});
// ------------------------------------------------------------------ the report covers every COD order
// Owner 2026-12-11: the fast flow used to count only the call centre's orders, so Aman's were invisible
// and "98.8% confirmed" was a call-centre figure, not a business one. Now every COD order is in and each
// row says who it was routed to, so the page can filter and the CSV can be split afterwards.
const flowDb = require('../lib/ccFlowDb');
const fs = require('node:fs');
const path = require('node:path');
const src = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('owner: CC and InHouse map to the two callers, anything else is unassigned', () => {
  assert.equal(flowDb.ownerOf('CC'), 'cc');
  assert.equal(flowDb.ownerOf('cc'), 'cc');
  assert.equal(flowDb.ownerOf(' CC '), 'cc');
  assert.equal(flowDb.ownerOf('InHouse'), 'aman');
  assert.equal(flowDb.ownerOf('inhouse'), 'aman');
  // never silently dropped: an order with no routing still has to be counted somewhere
  assert.equal(flowDb.ownerOf('unassigned'), 'unassigned');
  assert.equal(flowDb.ownerOf(null), 'unassigned');
  assert.equal(flowDb.ownerOf(undefined), 'unassigned');
  assert.equal(flowDb.ownerOf(''), 'unassigned');
  assert.equal(flowDb.ownerOf('Something else'), 'unassigned');
});

test('report rows: every one of the three reports carries the owner', () => {
  const orders = [
    { id: 'a', order_name: '#1', owner: 'cc', order_at: at('2026-12-09T10:00:00'), amount: 549, status: 'confirmed', calls: [], dials: [], wa_sent: [], wa_taps: [], decided_at: at('2026-12-09T10:04:00'), decided_by: 'call_centre' },
    { id: 'b', order_name: '#2', owner: 'aman', order_at: at('2026-12-09T20:00:00'), amount: 549, status: 'confirmed', calls: [], dials: [], wa_sent: [], wa_taps: [], decided_at: at('2026-12-09T20:30:00'), decided_by: 'aman' },
  ];
  const rep = f.buildReports(orders, s, at('2026-12-09T23:00:00'));
  assert.deepEqual(rep.report1.rows.map(r => r.owner), ['cc', 'aman']);
  assert.deepEqual(rep.report2.rows.map(r => r.owner), ['cc', 'aman']);
  assert.deepEqual(rep.report3.rows.map(r => r.owner), ['cc', 'aman']);
  // an order that reached the report with no owner is still shown, not left blank
  const noOwner = f.buildReports([{ ...orders[0], owner: undefined }], s, at('2026-12-09T23:00:00'));
  assert.equal(noOwner.report3.rows[0].owner, 'unassigned');
});

test('report totals: by_owner splits the set and adds back up to it', () => {
  const mk = (id, owner) => ({ id, order_name: '#' + id, owner, order_at: at('2026-12-09T10:00:00'), amount: 549, status: 'pending', calls: [], dials: [], wa_sent: [], wa_taps: [], decided_at: null, decided_by: null });
  const rep = f.buildReports([mk('a', 'cc'), mk('b', 'cc'), mk('c', 'aman'), mk('d', 'unassigned')], s, at('2026-12-09T23:00:00'));
  const bo = rep.report3.totals.by_owner;
  assert.deepEqual(bo, { cc: 2, aman: 1, unassigned: 1 });
  assert.equal(bo.cc + bo.aman + bo.unassigned, rep.report3.totals.orders);
});

test("report totals: Aman's blank steps are not counted as missed calls", () => {
  // No dials, no WhatsApp, settled by Aman half an hour later. The call-centre promises were never
  // owed on this order, so they must not pull call1_within_3_min's denominator or read as a failure.
  const aman = { id: 'a', order_name: '#1', owner: 'aman', order_at: at('2026-12-09T20:00:00'), amount: 549, status: 'confirmed',
    calls: [], dials: [], wa_sent: [], wa_taps: [], decided_at: at('2026-12-09T20:30:00'), decided_by: 'aman' };
  const t3 = f.buildReports([aman], s, at('2026-12-09T23:00:00')).report3.totals;
  assert.equal(t3.orders, 1);
  assert.equal(t3.confirmed, 1);
  assert.equal(t3.confirmed_by_aman, 1);
  assert.equal(t3.call1_within_3_min, 0);
  assert.equal(t3.wa1_sent, 0);
});

// Drift guards: the whole point of the change is that these two things stay true.
test('guard: the report cohort no longer filters on assigned_to', () => {
  const db = src('lib/ccFlowDb.js');
  const report = db.slice(db.indexOf('async function reportRows'));
  assert.ok(!/assigned_to\s*=\s*'CC'/.test(report), "reportRows must not narrow to the call centre: Aman's orders belong in the report too");
  assert.ok(/o\.assigned_to/.test(report), 'reportRows must select assigned_to so every row knows its owner');
  assert.ok(/owner: ownerOf\(o\.assigned_to\)/.test(report), 'every report row carries its owner');
  // the rules that must NOT have been loosened along with it
  assert.ok(/UPPER\(COALESCE\(o\.payment_method,''\)\) = 'COD'/.test(report), 'still COD only');
  assert.ok(/converted_to_prepaid/.test(report), 'still excludes orders converted to prepaid');
  assert.ok(/productsLib\.callableSql\('o'\)/.test(report), 'still excludes the Rs 30 tea');
});

test('guard: the report route filters by owner server-side, so percentages share one denominator', () => {
  const routes = src('cc_routes.js');
  const r = routes.slice(routes.indexOf("app.get('/api/admin/flow/report'"), routes.indexOf("app.get('/api/admin/flow/report'") + 1600);
  assert.ok(/req\.query\.owner/.test(r), 'the route reads ?owner=');
  assert.ok(/FLOW_OWNERS\.includes\(asked\)/.test(r), 'only the known owners are accepted; anything else means all');
  assert.ok(/rows\.filter\(x => x\.owner === owner\)/.test(r), 'the filter is applied before the totals are built');
  assert.ok(/owner_counts: counts/.test(r), 'the page is told how the full set splits');
});
