// Aman's new role (owner 2026-12-17): the call centre takes every order, Aman gets 30 of yesterday's leads a day, Saturday he works alone.
const test = require('node:test');
const assert = require('node:assert');
const ar = require('../lib/amanRole');
const f = require('../lib/ccFlow');

const at = (iso) => new Date(iso + '+05:30');
const NOW = at('2026-12-17T10:00:00');            // a Thursday

test('routing: the call centre takes every new order; Saturday (call centre off) Aman takes all; Sunday (Aman off) the call centre', () => {
  assert.equal(ar.routeNew('none').assigned_to, 'CC');
  assert.equal(ar.routeNew('cc').assigned_to, 'InHouse');
  assert.equal(ar.routeNew('aman').assigned_to, 'CC');
});

test('settings: on by default, quota 30, AMAN_ROLE=off switches it off', () => {
  assert.deepEqual([ar.settings({}).on, ar.settings({}).quota], [true, 30]);
  assert.equal(ar.settings({ AMAN_ROLE: 'off' }).on, false);
  assert.equal(ar.settings({ AMAN_DAILY_QUOTA: '20' }).quota, 20);
});

test('D-1 pick: only the call centre\'s open leads from yesterday, never called first, at most the quota', () => {
  const mk = (id, o = {}) => ({ id, team: 'CC', placed_at: at('2026-12-16T14:00:00'), attempts: 0, dnp_attempts: 0, spoke: false, today_attempts: 0, callback_at: null, ...o });
  const leads = [
    mk('a', { attempts: 2, dnp_attempts: 2 }), mk('b'), mk('c', { placed_at: at('2026-12-15T14:00:00') }),    // c is two days old
    mk('d', { placed_at: at('2026-12-17T08:00:00') }), mk('e', { team: 'InHouse' }), mk('f', { spoke: true }),
    mk('g', { callback_at: at('2026-12-17T16:00:00') }), mk('h', { today_attempts: 1 }), mk('i', { placed_at: at('2026-12-16T09:00:00') }),
  ];
  const m = ar.pickD1({ leads, now: NOW, need: 30 });
  assert.deepEqual(m.map(x => x.id), ['i', 'b', 'a']);                      // never called first (oldest first), then the one with tries
  assert.deepEqual(ar.pickD1({ leads, now: NOW, need: 1 }).map(x => x.id), ['i']);
  assert.equal(ar.pickD1({ leads, now: NOW, need: 0 }).length, 0);
  assert.ok(m.every(x => x.from === 'CC' && x.to === 'InHouse' && x.reason === 'aman_d1'));
  assert.deepEqual(ar.pickD1({ leads, now: NOW, need: 30, isReview: (l) => l.id === 'b' }).map(x => x.id), ['i', 'a']);
});

test('leftover: Aman\'s older leads go back to the call centre, except today\'s hand-over and a callback still to come', () => {
  const mk = (id, o = {}) => ({ id, team: 'InHouse', placed_at: at('2026-12-16T14:00:00'), callback_at: null, ...o });
  const leads = [mk('a'), mk('b'), mk('c', { callback_at: at('2026-12-17T16:00:00') }), mk('d', { placed_at: at('2026-12-17T09:00:00') }), mk('e', { team: 'CC' }), mk('f', { callback_at: at('2026-12-17T09:00:00') })];
  const m = ar.leftoverMoves({ leads, now: NOW, keep: new Set(['b']) });
  assert.deepEqual(m.map(x => x.id), ['a', 'f']);
  assert.ok(m.every(x => x.from === 'InHouse' && x.to === 'CC' && x.reason === 'aman_leftover'));
});

test('which days: the daily 30 only on a normal day; leftovers go back except on Saturday', () => {
  assert.equal(ar.allotToday('none'), true); assert.equal(ar.allotToday('cc'), false); assert.equal(ar.allotToday('aman'), false);
  assert.equal(ar.sweepToday('none'), true); assert.equal(ar.sweepToday('aman'), true); assert.equal(ar.sweepToday('cc'), false);
});

test('3 / 5 / 10 minute rule: the call centre always, Aman only for orders placed on Saturday', () => {
  const s = f.settings({ CC_FLOW_FROM: '2026-12-09', CC_FLOW_TO: '2026-12-31', DUTY_FROM: '2026-12-12' });
  assert.equal(f.flowOwned({ assigned_to: 'CC', created_at: at('2026-12-17T11:00:00') }, s), true);
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: at('2026-12-17T11:00:00'), risk_score: 5 }, s), false);   // Thursday
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: at('2026-12-19T11:00:00'), risk_score: 5 }, s), true);    // Saturday
  const off = f.settings({ CC_FLOW_FROM: '2026-12-09', CC_FLOW_TO: '2026-12-31', DUTY_FROM: '2026-12-12', AMAN_ROLE: 'off' });
  assert.equal(f.flowOwned({ assigned_to: 'InHouse', created_at: at('2026-12-17T11:00:00'), risk_score: 5 }, off), true);   // the older rule
});

// A database stub: answers by the text of the query.
function stub({ leads, given = [] }) {
  const log = [];
  const db = async (sql, p) => {
    log.push(sql);
    if (/FROM team_leave/.test(sql)) return [];
    if (/SELECT order_id FROM order_status_events/.test(sql)) return given.map(id => ({ order_id: id }));
    if (/FROM orders_master o\s+LEFT JOIN LATERAL/.test(sql)) return leads;
    if (/^\s*UPDATE orders_master/.test(sql)) return p[0].map(id => ({ id }));
    return [];
  };
  db.log = log; return db;
}
const L = (id, team, day, o = {}) => ({ id, team, placed_at: at(day + 'T14:00:00'), callback_at: null, attempts: 0, dnp_attempts: 0, dnp_days: 0, spoke: false, today_attempts: 0, ...o });

test('tick: hands over the quota from yesterday, sends leftovers back, and gives no more once the quota is reached', async () => {
  const leads = [L('y1', 'CC', '2026-12-16'), L('y2', 'CC', '2026-12-16'), L('old', 'InHouse', '2026-12-14')];
  const r = await ar.tick(stub({ leads }), NOW, { AMAN_DAILY_QUOTA: '1', AMAN_QUOTA_FROM: '2026-12-01' });
  assert.equal(r.planned, 2); assert.equal(r.moved, 2);
  assert.deepEqual(r.byReason, { aman_d1: 1, aman_leftover: 1 });
  const full = await ar.tick(stub({ leads: [L('y2', 'CC', '2026-12-16')], given: ['y1'] }), NOW, { AMAN_DAILY_QUOTA: '1', AMAN_QUOTA_FROM: '2026-12-01' });
  assert.equal(full.planned, 0);                                       // already given today: nothing more
});

test('tick: Saturday Aman keeps everything; Sunday the leftovers go back and he gets nothing; outside the hours or switched off nothing happens', async () => {
  const leads = [L('y1', 'CC', '2026-12-18'), L('old', 'InHouse', '2026-12-17')];
  const sat = at('2026-12-19T10:00:00'), sun = at('2026-12-20T10:00:00');
  assert.equal((await ar.tick(stub({ leads }), sat, { AMAN_QUOTA_FROM: '2026-12-01' })).planned, 0);
  const s = await ar.tick(stub({ leads }), sun, { AMAN_QUOTA_FROM: '2026-12-01' });
  assert.deepEqual(s.byReason, { aman_leftover: 1 });
  assert.equal((await ar.tick(stub({ leads }), at('2026-12-17T07:00:00'), {})).idle, 'outside the allot hours');
  assert.equal((await ar.tick(stub({ leads }), NOW, { AMAN_ROLE: 'off' })).on, false);
});

test('before the daily 30 start (default: from 18 Dec) Aman gets none and every lead he has, including today, goes to the call centre', async () => {
  const leads = [L('y1', 'CC', '2026-12-16'), L('old', 'InHouse', '2026-12-14'), L('today', 'InHouse', '2026-12-17'), L('cb', 'InHouse', '2026-12-16', { callback_at: at('2026-12-17T16:00:00') })];
  const r = await ar.tick(stub({ leads }), NOW, {});                     // Thursday 17 Dec, the default start is 18 Dec
  assert.deepEqual(r.byReason, { aman_leftover: 3 });
  assert.equal(r.moved, 3);
  const next = await ar.tick(stub({ leads: [L('y1', 'CC', '2026-12-17')] }), at('2026-12-18T10:00:00'), {});   // Friday: the 30 start (yesterday's lead)
  assert.deepEqual(next.byReason, { aman_d1: 1 });
  assert.equal(ar.leftoverMoves({ leads, now: NOW, everything: true }).length, 3);
});
test('call centre lists: with the new role they include repeat customers but never duplicates (those stay with Aman); the old role left repeat customers out', async () => {
  const fdb = require('../lib/ccFlowDb'); fdb._reset();
  const grab = async (env) => { let q = ''; await fdb.openOrders(async (sql) => { if (/FROM orders_master o/.test(sql)) q = sql; return []; }, NOW, env); return q; };
  const on = await grab({}), off = await grab({ AMAN_ROLE: 'off' });
  assert.ok(/is_duplicate/.test(on) && !/is_repeat_customer/.test(on) && !/p\.customer_phone = o\.customer_phone/.test(on));
  assert.ok(/is_duplicate/.test(off) && /is_repeat_customer/.test(off) && /p\.customer_phone = o\.customer_phone/.test(off));
});// ---------------------------------------------------------------- the sweep must see every lead he holds
// Owner 2026-12-18: he was holding far more than 30. His page lists open leads back to CALLING_STARTED_ON,
// but the sweep read only the last 10 days, so everything older was invisible to it and stayed with him.
test('sweepDays: covers every callable day, not just the last 10', () => {
  const on = (iso) => new Date(iso + '+05:30');
  // 54 callable days on 2026-12-18 with calling started 2026-10-26
  assert.equal(ar.sweepDays(on('2026-12-18T10:00:00'), { CALLING_STARTED_ON: '2026-10-26' }), 55);
  // never narrower than the old default, however new the start date
  assert.equal(ar.sweepDays(on('2026-10-26T10:00:00'), { CALLING_STARTED_ON: '2026-10-26' }), 10);
  assert.equal(ar.sweepDays(on('2026-10-28T10:00:00'), { CALLING_STARTED_ON: '2026-10-26' }), 10);
  // a junk or missing value must not produce NaN and silently load nothing
  assert.equal(ar.sweepDays(on('2026-12-18T10:00:00'), { CALLING_STARTED_ON: 'not-a-date' }), 55);
  assert.ok(ar.sweepDays(on('2026-12-18T10:00:00'), {}) >= 10);
  // and it is capped, so a very old start date cannot ask for an unbounded scan
  assert.equal(ar.sweepDays(on('2060-01-01T10:00:00'), { CALLING_STARTED_ON: '2026-10-26' }), 3650);
});

test('leftoverMoves: an old lead goes back even when it is far older than the sweep default', () => {
  const now = new Date('2026-12-18T10:00:00+05:30');
  const leads = [
    { id: 'old', team: 'InHouse', placed_at: new Date('2026-10-27T10:00:00+05:30') },   // 52 days old
    { id: 'd1', team: 'InHouse', placed_at: new Date('2026-12-17T10:00:00+05:30') },
    { id: 'today', team: 'InHouse', placed_at: new Date('2026-12-18T09:00:00+05:30') },
    { id: 'cb', team: 'InHouse', placed_at: new Date('2026-11-01T10:00:00+05:30'), callback_at: new Date('2026-12-18T18:00:00+05:30') },
    { id: 'cc', team: 'CC', placed_at: new Date('2026-10-27T10:00:00+05:30') },
  ];
  const ids = ar.leftoverMoves({ leads, now, keep: new Set(['d1']) }).map(m => m.id);
  assert.deepEqual(ids.sort(), ['old']);      // today's stays, the kept 30 stays, a promised callback stays, CC's is not his
});

test('guard: the sweep does not read loadLeads with its default 10-day window', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'amanRole.js'), 'utf8');
  assert.ok(!/loadLeads\(db\)/.test(src), 'loadLeads(db) with no options only sees 10 days: older leads would never leave Aman');
  assert.ok(/loadLeads\(db, \{ days: sweepDays\(now, env\), limit: 10000 \}\)/.test(src), 'the sweep reads the whole callable window, with a limit to match');
});
