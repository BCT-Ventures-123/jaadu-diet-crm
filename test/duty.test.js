// Duty from the CRM login, the fast flow for whoever is on duty, the 6-minute IVR backup and the IVR self-check (owner 2026-12-11).
const test = require('node:test');
const assert = require('node:assert');
const du = require('../lib/duty');
const f = require('../lib/ccFlow');
const iv = require('../lib/ivrValue');
const ivr = require('../lib/ivrPlan');

const at = (iso) => new Date(iso + '+05:30');
const fs = f.settings({ CC_FLOW_FROM: '2026-12-09', CC_FLOW_TO: '2026-12-31', CC_FLOW_CLOSE: '19:00', DUTY_FROM: '2026-12-12' });

test('duty: a heartbeat in the last 15 minutes puts a team on duty; Log out or 15 quiet minutes take it off', () => {
  const now = at('2026-12-14T10:00:00');
  assert.deepEqual(du.onDuty([{ team: 'cc', last_seen_at: at('2026-12-14T09:50:00') }], now), { cc: true, aman: false });
  assert.deepEqual(du.onDuty([{ team: 'cc', last_seen_at: at('2026-12-14T09:44:00') }], now), { cc: false, aman: false });                  // quiet for 16 minutes
  assert.deepEqual(du.onDuty([{ team: 'aman', last_seen_at: at('2026-12-14T09:58:00'), logged_out_at: at('2026-12-14T09:59:00') }], now).aman, false);   // pressed Log out
  assert.deepEqual(du.onDuty([{ team: 'aman', last_seen_at: at('2026-12-14T09:59:30'), logged_out_at: at('2026-12-14T09:00:00') }], now).aman, true);    // logged in again
  assert.equal(du.onDuty([{ team: 'cc', last_seen_at: at('2026-12-14T07:56:00') }], at('2026-12-14T07:58:00')).cc, true);                 // logging in at 7:55 starts the day
  assert.equal(du.onDuty([{ team: 'cc', last_seen_at: null }], now).cc, false);
});

test('duty routing: the call centre first Sunday to Friday, Aman first on Saturday, the other team when only it is logged in', () => {
  const both = { cc: true, aman: true };
  assert.equal(du.route(at('2026-12-14T11:00:00'), both).assigned_to, 'CC');                     // Monday
  assert.equal(du.route(at('2026-12-13T11:00:00'), both).assigned_to, 'CC');                     // Sunday
  assert.equal(du.route(at('2026-12-12T11:00:00'), both).assigned_to, 'InHouse');                // Saturday: Aman
  assert.equal(du.route(at('2026-12-14T11:00:00'), { cc: false, aman: true }).assigned_to, 'InHouse');   // weekday, call centre not logged in: Aman takes it
  assert.equal(du.route(at('2026-12-12T11:00:00'), { cc: true, aman: false }).assigned_to, 'CC');        // Saturday, Aman not logged in, the call centre is: the call centre
  assert.equal(du.route(at('2026-12-15T11:00:00'), both, 'cc').assigned_to, 'InHouse');          // the call centre marked off today
});

test('duty routing with nobody logged in: the team that works the next morning (first list at its login)', () => {
  const none = { cc: false, aman: false };
  const fri = du.route(at('2026-12-11T22:30:00'), none);
  assert.equal(fri.assigned_to, 'InHouse'); assert.equal(fri.waiting, true);                    // Friday night: Saturday is Aman's
  assert.equal(du.route(at('2026-12-12T21:00:00'), none).assigned_to, 'CC');                     // Saturday night: Sunday is the call centre's
  assert.equal(du.route(at('2026-12-13T06:00:00'), none).assigned_to, 'CC');                     // Sunday 6 AM: today is the call centre's
  assert.equal(du.route(at('2026-12-12T07:00:00'), none).assigned_to, 'InHouse');                // Saturday 7 AM: Aman's
  assert.equal(du.route(at('2026-12-14T21:00:00'), none, 'none', 'cc').assigned_to, 'InHouse');   // Monday night, the call centre marked off on Tuesday: Aman
});

test('fast flow: an order after the close is the next morning\'s first list, not backlog', () => {
  const o = { created_at: at('2026-12-14T21:30:00'), attempts: 0 };
  assert.equal(f.workDayOf(o.created_at, fs), '2026-12-15');
  assert.equal(f.startOf(o.created_at, fs).toISOString(), at('2026-12-15T08:57:00').toISOString());
  const p = f.place(o, at('2026-12-15T09:10:00'), fs);
  assert.equal(p.where, 'live'); assert.equal(p.step, 1);                                        // fresh in Call now, not "from an earlier day"
  assert.equal(f.place({ created_at: at('2026-12-14T15:00:00'), attempts: 1 }, at('2026-12-15T09:10:00'), fs).where, 'live');   // under 24 hours old: still fresh (owner 2026-12-18)
  assert.equal(f.place({ created_at: at('2026-12-14T15:00:00'), attempts: 1 }, at('2026-12-15T15:00:00'), fs).reason, 'older_order');
  assert.equal(f.place(o, at('2026-12-16T09:10:00'), fs).reason, 'older_order');                 // a day later it is backlog
  assert.equal(f.inHours(at('2026-12-14T21:30:00'), fs), false); assert.equal(f.inHours(at('2026-12-14T11:00:00'), fs), true);
});

test('fast flow ownership: every call-centre order, and Aman\'s duty orders from DUTY_FROM; never his risky, repeat or duplicate orders', () => {
  const sat = at('2026-12-12T11:00:00');
  assert.equal(f.flowOwned({ assigned_to: 'CC', created_at: at('2026-12-10T11:00:00') }, fs), true);
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: sat, risk_score: 10 }, fs), true);
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: sat, risk_score: 45 }, fs), false);
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: sat, is_repeat_customer: true }, fs), false);
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: sat, is_duplicate: true }, fs), false);
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: at('2026-12-11T11:00:00') }, fs), false);   // before DUTY_FROM: the old routing's orders stay as they were
});

// A database stub that answers the open-orders query with the given rows and every other query with nothing.
const stubDb = (rows) => async (sql) => (/FROM orders_master o/.test(sql) ? rows : []);
const row = (id, o) => ({ id, assigned_to: 'CC', risk_score: 0, flow_attempts: 0, flow_first_dial_at: null, callback_at: null, ...o });

test('IVR backup: a daytime order of a logged-in team that nobody pressed Call on for 6 minutes', async () => {
  const fdb = require('../lib/ccFlowDb'); fdb._reset();
  const env = { CC_FLOW_FROM: '2026-12-09', CC_FLOW_TO: '2026-12-31', CC_FLOW_CLOSE: '19:00', DUTY_FROM: '2026-12-12', AMAN_ROLE: 'off' };   // the older rule: Aman's weekday orders run the flow too (his new role: see test/amanRole.test.js)
  const now = at('2026-12-14T11:10:00');
  const rows = [
    row('due', { order_at: at('2026-12-14T11:03:00') }),                                       // 7 minutes, nobody called: backup
    row('young', { order_at: at('2026-12-14T11:05:00') }),                                     // 5 minutes: not yet
    row('dialled', { order_at: at('2026-12-14T11:00:00'), flow_first_dial_at: at('2026-12-14T11:02:00') }),   // the agent pressed Call
    row('called', { order_at: at('2026-12-14T11:00:00'), flow_attempts: 1 }),                 // call 1 done
    row('night', { order_at: at('2026-12-13T22:00:00') }),                                      // last night's order: first list, people call it
    row('aman', { order_at: at('2026-12-14T11:00:00'), assigned_to: 'InHouse' }),              // Aman's order, Aman is not logged in
  ];
  assert.deepEqual(await fdb.backupCandidates(stubDb(rows), now, env, { cc: true, aman: false }), ['due']);
  assert.deepEqual(await fdb.backupCandidates(stubDb(rows), now, env, { cc: false, aman: false }), []);         // nobody on duty: no backup (the cover rules decide)
  assert.deepEqual((await fdb.backupCandidates(stubDb(rows), now, env, { cc: true, aman: true })).sort(), ['aman', 'due']);
  const { AMAN_ROLE, ...newRole } = env;                                                            // Aman's new role: his weekday orders have no flow, so no backup call either
  assert.deepEqual((await fdb.backupCandidates(stubDb(rows), now, newRole, { cc: true, aman: true })).sort(), ['due']);
});

test('fast-flow lists: Call now shows the viewer\'s own new orders; the backlog shows both owners\' leftovers', async () => {
  const fdb = require('../lib/ccFlowDb'); fdb._reset();
  const env = { CC_FLOW_FROM: '2026-12-09', CC_FLOW_TO: '2026-12-31', CC_FLOW_CLOSE: '19:00', CC_FLOW_ROUTE_FROM: '2026-12-08T18:30:00+05:30', DUTY_FROM: '2026-12-12', AMAN_ROLE: 'off' };   // the older rule (his new role: test/amanRole.test.js)
  const now = at('2026-12-13T10:00:00');                                                         // Sunday
  const rows = [row('cc-new', { order_at: at('2026-12-13T09:55:00') }), row('sat-left', { assigned_to: 'InHouse', order_at: at('2026-12-12T15:00:00') }),
    row('aman-new', { assigned_to: 'InHouse', order_at: at('2026-12-13T09:58:00') })];
  const cc = await fdb.lists(stubDb(rows), now, env, 'cc');
  assert.deepEqual(cc.live.map(x => x.id), ['cc-new']);
  assert.deepEqual(cc.backlog.map(x => x.id), ['sat-left']);                                    // Saturday's open order joins the call centre's backlog on Sunday
  const am = await fdb.lists(stubDb(rows), now, env, 'aman');
  assert.deepEqual(am.live.map(x => x.id), ['aman-new', 'sat-left']);                      // his Saturday order is under 24 hours old: still fresh for him, after the new one
  const all = await fdb.lists(stubDb(rows), now, env, null);
  assert.equal(all.live.length, 3);
});

test('IVR: the backup call does not wait for the WhatsApp head start, but never calls a customer who answered on WhatsApp', () => {
  const s = ivr.settings({ IVR_MODE: 'on', IVR_WA_WAIT_MINUTES: '15' }), now = at('2026-12-14T11:10:00');
  const l = { id: 'x', placed_at: at('2026-12-14T11:03:00'), wa_first_at: at('2026-12-14T11:03:30'), attempts: 0 };
  assert.equal(ivr.blockedReason(l, now, s, null), 'waiting_for_whatsapp');
  assert.equal(ivr.blockedReason({ ...l, backup: true }, now, s, null), null);
  assert.equal(ivr.blockedReason({ ...l, backup: true, wa_responded: true }, now, s, null), 'whatsapp_answered');
  assert.equal(ivr.settings({}).callHoldMinutes, 4);                                              // an IVR call hides the lead only while it rings
});

test('IVR self-check: a kind of call that costs more than Rs 50 per confirmation switches itself off, with 10 re-test calls a week; the backup never', () => {
  const env = { IVR_COST_PER_CALL: '2', IVR_MAX_COST_PER_CONFIRM: '50' }, now = at('2026-12-14T12:00:00');
  const mk = (kind, hhmm, n, conf, day = '2026-12-01') => Array.from({ length: n }, (_, i) => ({ kind, placed_at: at(day + 'T' + hhmm + ':00'), result: i < conf ? 'confirmed' : null }));
  const calls = [...mk('retry', '11:10', 50, 1), ...mk('retry', '19:10', 50, 5), ...mk('backup', '10:10', 50, 0), ...mk('fresh', '19:00', 20, 0)];
  const v = iv.summarize(calls, now, iv.settings(env));
  const by = Object.fromEntries(v.slots.map(x => [x.slot, x]));
  assert.equal(by.retry_11.status, 'off'); assert.equal(by.retry_11.cost_per_confirm, 100);     // 50 calls x Rs 2 = Rs 100 for 1 confirmation
  assert.equal(by.retry_19.status, 'on'); assert.equal(by.retry_19.cost_per_confirm, 20);
  assert.equal(by.backup.status, 'always_on');
  assert.equal(by.new.status, 'learning');                                                       // only 20 calls: not judged yet
  assert.equal(iv.allowed(v, 'retry', at('2026-12-14T11:30:00')), true);                         // off, but its re-test calls are left this week
  const recent = iv.summarize([...mk('retry', '11:10', 50, 0, '2026-12-13')], now, iv.settings(env));   // 50 calls in the last week, all re-tests used
  assert.equal(recent.slots[0].status, 'off'); assert.equal(iv.allowed(recent, 'retry', at('2026-12-14T11:30:00')), false);
  assert.equal(iv.allowed(recent, 'backup', at('2026-12-14T11:30:00')), true);
  const free = iv.summarize(calls, now, iv.settings({}));                                        // no cost per call set: nothing is switched off
  assert.equal(free.off.size, 0);
});
