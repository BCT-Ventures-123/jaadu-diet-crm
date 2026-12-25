const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../lib/ccFlow');
const k = require('../lib/kpi');
const work = require('../lib/myWork');
const ops = require('../lib/opsReport');

const at = (day, hm) => new Date(`2026-12-${day}T${hm}:00+05:30`);
const now = at('22', '16:00');

test('backlog: a due callback first, then orders waiting for a 1st or 2nd call, then the rest, newest first inside each', () => {
  const row = (id, placed, flow_attempts, callback_at = null) => ({ id, order_at: placed, flow_attempts, callback_at });
  const rows = [row('third', at('22', '09:00'), 2), row('second', at('21', '09:00'), 1), row('never', at('20', '09:00'), 0), row('due', at('19', '09:00'), 3, at('22', '15:00')), row('later', at('21', '12:00'), 4, at('23', '10:00'))];
  assert.deepEqual(rows.sort(flow.backlogOrder(now)).map(r => r.id), ['due', 'second', 'never', 'third', 'later']);
});

test('call now: among other due calls a second call comes before a third or fourth', () => {
  const row = (id, step, due_ms) => ({ id, order_at: at('21', '09:00'), flow: { rank: 3, step, due_ms } });
  assert.deepEqual([row('fourth', 4, -500), row('third', 3, -900), row('second', 2, -100)].sort(flow.byWork).map(r => r.id), ['second', 'third', 'fourth']);
});

const order = (id, placed, extra = {}) => k.prepare({ id, placed, status: 'pending', team: 'CC', calls: [], ...extra });
const call = (day, hm, role, d = 'confirmed') => ({ t: at(day, hm), d, role, who: role });

test('my work: each team sees only its own calls, and yesterday is shown as it stood at the same time', () => {
  const rows = [
    order(1, at('22', '09:00'), { status: 'confirmed', confirmed_at: at('22', '10:00'), confirmed_by: 'call_centre', calls: [call('22', '10:00', 'agent')] }),
    order(2, at('21', '09:00'), { status: 'confirmed', confirmed_at: at('21', '18:00'), confirmed_by: 'whatsapp' }),     // still open yesterday at 4 PM
    order(3, at('21', '09:00'), { team: 'InHouse', status: 'confirmed', confirmed_at: at('22', '11:00'), confirmed_by: 'aman', calls: [call('22', '11:00', 'aman')] }),
  ];
  const cc = work.build(rows, now), aman = work.build(rows, now, 'aman', {});
  assert.deepEqual([cc.now.orders, cc.now.confirmed, cc.now.attempts], [1, 1, 1]);
  assert.deepEqual([cc.compare[1].data.fresh_orders, cc.compare[1].data.fresh_confirmed_pct], [1, 0]);
  assert.deepEqual([aman.now.orders, aman.now.confirmed, aman.now.attempts, aman.quota], [1, 1, 1, 30]);
});

test('operations report: today, yesterday and last week up to the same time of day', () => {
  const rows = [order(1, at('22', '09:00')), order(2, at('21', '09:00'), { status: 'confirmed', confirmed_at: at('21', '15:00'), confirmed_by: 'whatsapp' }), order(3, at('15', '18:00'))];
  const out = ops.compare(rows, now, flow.settings({}));
  assert.deepEqual(out.map(c => [c.label, c.fresh_orders, c.confirmed]), [['Today', 1, 0], ['Yesterday', 1, 1], ['Last week', 0, 0]]);
});
