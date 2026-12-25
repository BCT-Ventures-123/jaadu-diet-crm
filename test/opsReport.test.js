const test = require('node:test');
const assert = require('node:assert/strict');
const k = require('../lib/kpi');
const ops = require('../lib/opsReport');

const at = (day, hm) => new Date(`2026-12-${day}T${hm}:00+05:30`);
const row = (id, placed, extra = {}) => k.prepare({ id, placed, status: 'pending', team: 'CC', calls: [], ...extra });
const now = at('21', '20:00');

test('the 7-day goal counts each order date on its own, and says how many are still needed', () => {
  const rows = [row(1, at('14', '10:00'), { status: 'confirmed', confirmed_at: at('15', '10:00') }), row(2, at('14', '11:00')),
    row(3, at('14', '12:00'), { status: 'confirmed', confirmed_at: at('21', '13:00') })];          // more than 7 days later
  const old = ops.goalByDay(rows, now).find(g => g.date === '2026-12-14');
  assert.deepEqual([old.orders, old.confirmed, old.pending, old.late_or_other, old.need, old.days_left], [3, 1, 1, 1, 2, 0]);
});

test('pending orders are grouped by age', () => {
  const rows = [row(1, at('21', '09:00')), row(2, at('20', '09:00')), row(3, at('19', '09:00')), row(4, at('15', '09:00'), { calls: [{ t: at('16', '10:00'), d: 'dnp', role: 'agent' }] })];
  assert.deepEqual(ops.ageing(rows, now).map(a => [a.pending, a.never_called]), [[2, 2], [1, 1], [1, 0]]);
});

test('callback speed uses the first request of each order; a closed order is not waiting', () => {
  const req = (id, source, asked, called, open = true) => ({ order_id: id, order_name: '#' + id, source, at: asked, called_at: called, open });
  const [ivr, wa] = ops.callbackSpeed([req(1, 'IVR', at('21', '10:00'), at('21', '10:30')), req(1, 'IVR', at('21', '11:00'), null), req(2, 'IVR', at('21', '18:00'), null),
    req(3, 'IVR', at('21', '09:00'), null, false), req(4, 'WhatsApp', at('21', '09:00'), at('21', '12:00'))], now);
  assert.deepEqual([ivr.asked, ivr.called, ivr.within_60, ivr.waiting, ivr.waiting_list[0].hours], [3, 1, 1, 1, 2]);
  assert.deepEqual([wa.asked, wa.median_minutes, wa.within_60_pct], [1, 180, 0]);
});
