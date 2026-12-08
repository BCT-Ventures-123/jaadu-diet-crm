const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../lib/ccFlow');
const s = f.settings({});
const at = (iso) => new Date(iso + '+05:30');

test('settings: defaults, off switch, overrides', () => {
  assert.equal(s.on, true);
  assert.equal(s.openMin, 8 * 60 + 57); assert.equal(s.closeMin, 18 * 60 + 30);
  assert.equal(f.settings({ CC_FLOW: 'off' }).on, false);
  assert.equal(f.settings({ CC_FLOW_TO: '2026-12-20' }).flowTo.toISOString(), at('2026-12-21T00:00:00').toISOString());
  assert.equal(f.settings({ CC_FLOW_OPEN: '09:15' }).openMin, 9 * 60 + 15);
});

test('active: starts at 18:30 on 2026-12-08, ends after the last flow day, off switch', () => {
  assert.equal(f.active(at('2026-12-08T18:29:00'), s), false);
  assert.equal(f.active(at('2026-12-08T18:30:00'), s), true);
  assert.equal(f.active(at('2026-12-16T23:59:00'), s), true);
  assert.equal(f.active(at('2026-12-17T00:00:00'), s), false);
  assert.equal(f.active(at('2026-12-10T12:00:00'), f.settings({ CC_FLOW: 'off' })), false);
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
  assert.equal(r('2026-12-17T10:00:00'), null);            // after the flow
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
  assert.deepEqual(f.place(o('2026-12-09T09:00:00', 2), at('2026-12-09T09:06:00'), s), { where: 'backlog', reason: 'two_calls_done' });
  assert.equal(f.place(o('2026-12-09T09:00:00', 3), at('2026-12-09T09:06:00'), s).where, 'backlog');
  assert.equal(f.place(o('2026-12-08T11:00:00', 0), at('2026-12-09T10:00:00'), s).reason, 'older_order');      // yesterday's order
  assert.equal(f.place(o('2026-12-09T17:00:00', 1), at('2026-12-09T18:30:00'), s).reason, 'after_close');       // the 6:30 sweep takes everything
  assert.equal(f.place(o('2026-12-09T17:00:00', 1), at('2026-12-09T18:29:00'), s).where, 'live');
  assert.equal(f.place(o('2026-12-09T09:00:00', 1, { callback_at: at('2026-12-09T15:00:00') }), at('2026-12-09T09:06:00'), s).where, 'callback');
  assert.equal(f.place(o('2026-12-09T09:00:00', 1, { callback_at: at('2026-12-09T09:05:00') }), at('2026-12-09T09:06:00'), s).where, 'live');   // callback time has passed
  // today's order placed before the flow days: still in the normal Fresh list until the sweep
  assert.equal(f.place(o('2026-12-08T10:00:00', 0), at('2026-12-08T18:00:00'), s).where, 'fresh');
  assert.equal(f.place(o('2026-12-08T10:00:00', 0), at('2026-12-08T18:30:00'), s).where, 'backlog');
  // outside the flow everything is Fresh again
  assert.equal(f.place(o('2026-12-09T09:00:00', 5), at('2026-12-18T09:00:00'), s).where, 'fresh');
  assert.equal(f.place(o('2026-12-09T09:00:00', 0), at('2026-12-09T09:01:00'), f.settings({ CC_FLOW: 'off' })).where, 'fresh');
});

test('banner: last hour is backlog only, closed after 18:30 and before opening', () => {
  assert.equal(f.bannerFor(at('2026-12-09T12:00:00'), s), null);
  assert.equal(f.bannerFor(at('2026-12-09T17:30:00'), s).mode, 'backlog_only');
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

test('reports: an order with two calls and still open is counted as backlog', () => {
  const rows = [ord('1', '2026-12-09T09:00:00', { dials: [at('2026-12-09T09:03:00'), at('2026-12-09T09:10:00')], calls: [{ t: at('2026-12-09T09:04:00'), d: 'dnp' }, { t: at('2026-12-09T09:11:00'), d: 'dnp' }] })];
  const { report1, report2 } = f.buildReports(rows, s, at('2026-12-09T09:30:00'));
  assert.equal(report1.rows[0].calls_made, 2); assert.equal(report2.totals.calls_in_10_min, 2); assert.equal(report2.totals.in_backlog_now, 1);
});

test('reports: empty list is all zeros', () => {
  const r = f.buildReports([], s, at('2026-12-09T09:30:00'));
  assert.equal(r.report1.totals.orders, 0); assert.equal(r.report1.totals.within_3_min_pct, 0); assert.equal(r.report2.totals.confirmed_in_10_min, 0);
});



// ---- WhatsApp message 2 of the fast flow (lib/waBridge.js)
const wa = require('../lib/waBridge');
test('WhatsApp: flow orders get message 2 at +5 minutes, even after a person spoke or at night; normal orders keep the 4-hour rule', () => {
  const ws = wa.settings({ WA_MODE: 'on', WA_GO_LIVE: '2026-12-01T00:00:00+05:30' });
  const base = { created_at: at('2026-12-09T09:00:00'), phone: '9876543210', last_step: 0, last_status: 'sent', last_sent_at: at('2026-12-09T09:00:30'), person_spoke_at: at('2026-12-09T09:04:00') };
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
