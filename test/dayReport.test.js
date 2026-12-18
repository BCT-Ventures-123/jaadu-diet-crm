// The day report (owner 2026-12-17): fresh leads and backlog counted apart, per order, per day.
const test = require('node:test');
const assert = require('node:assert');
const dr = require('../lib/dayReport');

const at = (iso) => new Date(iso + '+05:30');
const NOW = at('2026-12-17T16:00:00');
const row = (id, o = {}) => ({ id, team: 'CC', status: 'pending', is_duplicate: false, order_at: at('2026-12-17T10:00:00'), day: '2026-12-17', decided_at: null, actor: null, actor_role: null, callback_at: null, ...o });
const T = (entries) => new Map(Object.entries(entries));
const call = (iso, connected, team = 'cc') => ({ t: at(iso), team, connected });
const lane = (rep, k) => rep.lanes.find(l => l.key === k);

test('fresh leads and backlog are counted apart, and each order is counted once', () => {
  const rows = [
    row('f1'), row('f2'), row('f3'), row('f4'),
    row('b1', { order_at: at('2026-12-15T11:00:00'), day: '2026-12-15' }), row('b2', { order_at: at('2026-12-14T11:00:00'), day: '2026-12-14' }),
  ];
  const touches = T({
    f1: [call('2026-12-17T10:30:00', true)], f2: [call('2026-12-17T11:00:00', false), call('2026-12-17T13:00:00', false)],
    b1: [call('2026-12-17T12:00:00', true)],
  });
  const rep = dr.build(rows, touches, { date: '2026-12-17', now: NOW });
  const f = rep.fresh, b = lane(rep, 'cc_backlog');
  assert.deepEqual([f.orders, f.called, f.connected], [4, 2, 1]);
  assert.deepEqual([b.orders, b.called, b.connected, b.not_called], [2, 1, 1, 1]);
});

test('orders decided before the day are not in the backlog; orders decided today are', () => {
  const rows = [
    row('old', { order_at: at('2026-12-10T10:00:00'), day: '2026-12-10', status: 'confirmed', decided_at: at('2026-12-12T10:00:00'), actor_role: 'agent' }),
    row('today', { order_at: at('2026-12-10T10:00:00'), day: '2026-12-10', status: 'confirmed', decided_at: at('2026-12-17T12:00:00'), actor_role: 'agent' }),
  ];
  const rep = dr.build(rows, T({ today: [call('2026-12-17T11:59:00', true)] }), { date: '2026-12-17', now: NOW });
  const b = lane(rep, 'cc_backlog');
  assert.equal(b.orders, 1);
  assert.deepEqual([b.confirmed, b.confirmed_by_call, b.open], [1, 1, 0]);
});

test('an order closed by WhatsApp needs no call and is taken out of the call base', () => {
  const rows = [row('w', { status: 'confirmed', decided_at: at('2026-12-17T10:20:00'), actor: 'whatsapp' }), row('x')];
  const f = dr.build(rows, T({}), { date: '2026-12-17', now: NOW }).fresh;
  assert.deepEqual([f.orders, f.closed_by_auto, f.need_call, f.not_called_in_hours, f.called_pct], [2, 1, 1, 1, 0]);
});

test('Aman: his duplicates and his leads are separate lanes, and the other numbers never contain duplicates', () => {
  const rows = [row('a', { team: 'InHouse', order_at: at('2026-12-16T10:00:00'), day: '2026-12-16' }), row('d', { team: 'InHouse', is_duplicate: true }), row('c', { is_duplicate: true })];
  const rep = dr.build(rows, T({ a: [call('2026-12-17T09:30:00', true, 'aman')] }), { date: '2026-12-17', now: NOW });
  assert.equal(lane(rep, 'aman_leads').orders, 1);
  assert.equal(lane(rep, 'aman_leads').connected, 1);
  assert.equal(lane(rep, 'aman_dups').orders, 2);
  assert.equal(rep.fresh.orders, 0);
});

test('the 2 PM batch and the 7-day goal use all COD orders and count only what was decided by then', () => {
  const rows = [
    row('p1', { order_at: at('2026-12-16T15:00:00'), day: '2026-12-16', status: 'confirmed', decided_at: at('2026-12-17T09:00:00') }),
    row('p2', { order_at: at('2026-12-17T08:00:00'), status: 'cancelled', decided_at: at('2026-12-17T09:30:00') }),
    row('p3', { order_at: at('2026-12-17T13:00:00') }),
    row('late', { order_at: at('2026-12-17T14:30:00') }),                 // after the cut-off: not in today's batch
  ];
  const rep = dr.build(rows, T({}), { date: '2026-12-17', now: NOW });
  assert.deepEqual([rep.batch.orders, rep.batch.confirmed, rep.batch.cancelled, rep.batch.open], [3, 1, 1, 1]);
  assert.equal(rep.week.orders, 4);
  assert.equal(rep.week.days.length, 7);
  assert.equal(rep.week.need_for_goal, 4 - 1);                           // 95% of 4 rounds up to 4, one is confirmed
});

test('a past day is shown as it stood at the end of that day', () => {
  const rows = [row('z', { order_at: at('2026-12-15T10:00:00'), day: '2026-12-15', status: 'confirmed', decided_at: at('2026-12-16T11:00:00'), actor_role: 'agent' })];
  const rep = dr.build(rows, T({}), { date: '2026-12-15', now: NOW });
  assert.deepEqual([rep.fresh.orders, rep.fresh.open, rep.fresh.confirmed], [1, 1, 0]);      // confirmed 25 hours after ordering: outside its first 24 hours
});

test('the 3 minute promise: judged from the Call press; night orders are counted apart', () => {
  const rows = [
    row('fast'), row('slow'), row('never'),
    row('night', { order_at: at('2026-12-17T07:00:00') }), row('amans', { team: 'InHouse' }),
  ];
  const dials = new Map([['fast', [at('2026-12-17T10:02:00')]], ['amans', [at('2026-12-17T10:01:00')]]]);
  const f = dr.build(rows, T({ fast: [call('2026-12-17T10:08:00', true)], slow: [call('2026-12-17T10:30:00', false)] }), { date: '2026-12-17', now: NOW, dials }).fresh;
  assert.deepEqual([f.in_hours, f.within_3, f.after_3, f.not_called_in_hours, f.outside_hours], [4, 2, 1, 1, 1]);
  assert.equal(f.within_3_pct, 50);
});

test('a fresh order is followed for 24 hours only', () => {
  const rows = [row('z', { order_at: at('2026-12-15T10:00:00'), day: '2026-12-15', status: 'confirmed', decided_at: at('2026-12-16T11:00:00'), actor_role: 'agent' })];
  const f = dr.build(rows, T({}), { date: '2026-12-15', now: NOW }).fresh;
  assert.deepEqual([f.orders, f.open, f.confirmed], [1, 1, 0]);
});

test('calls by hour: call-centre calls only, 9 AM to 7 PM', () => {
  const rows = [row('h')];
  const rep = dr.build(rows, T({ h: [call('2026-12-17T09:10:00', false), call('2026-12-17T09:50:00', true), call('2026-12-17T20:10:00', true), call('2026-12-17T10:00:00', true, 'aman')] }), { date: '2026-12-17', now: NOW });
  assert.equal(rep.hours.length, 10);
  assert.deepEqual([rep.hours[0].hour, rep.hours[0].calls, rep.hours[0].connected, rep.hours[0].connected_pct], [9, 2, 1, 50]);
  assert.equal(rep.hours.reduce((s, h) => s + h.calls, 0), 2);
});
