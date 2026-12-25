const test = require('node:test');
const assert = require('node:assert/strict');
const k = require('../lib/kpi');
const ch = require('../lib/channelKpi');
const ccFlow = require('../lib/ccFlow');

const flow = ccFlow.settings({});
const at = (hm, day = '2026-12-21') => new Date(`${day}T${hm}:00+05:30`);
const row = (id, placed, extra = {}) => k.prepare({ id, placed, status: 'pending', team: 'CC', calls: [], ...extra });
const call = (t, d = 'dnp', role = 'agent') => ({ t, d, role });
const now = at('20:00');

test('Fresh is the fixed calendar day, each order counts once, and the statuses split the orders', () => {
  const rows = [
    row(1, at('09:00'), { status: 'confirmed', confirmed_by: 'call_centre', confirmed_at: at('09:20'), calls: [call(at('09:03')), call(at('09:10')), call(at('09:20'), 'confirmed')] }),
    row(2, at('09:30'), { status: 'confirmed', confirmed_by: 'whatsapp', confirmed_at: at('09:31') }),
    row(3, at('10:00'), { status: 'cancelled', cancelled_at: at('13:00') }),
    row(4, at('23:00', '2026-12-20')),        // last night: under 24 hours old, but not today's order
    row(5, at('09:00', '2026-12-18'), { calls: [call(at('11:00'))] }),
  ];
  const c = k.checkpoint(rows, '2026-12-21', 12, 'cc', now, flow);
  assert.equal(c.fresh.orders, 3); assert.equal(c.old.orders, 2); assert.equal(c.overlap, 0);
  assert.equal(c.fresh.attempts, 3); assert.equal(c.fresh.tried, 1); assert.equal(c.fresh.not_called, 2);
  assert.deepEqual([c.fresh.confirmed, c.fresh.team_confirmed, c.fresh.by_source.whatsapp, c.fresh.pending, c.fresh.cancelled], [2, 1, 1, 1, 0]);
  assert.equal(k.checkpoint(rows, '2026-12-21', 14, 'cc', now, flow).fresh.cancelled, 1);
  assert.equal(k.checkpoint(rows, '2026-12-21', 18, 'cc', at('13:00'), flow), null);
});

test('Aman sees only his leads and the orders he called', () => {
  const rows = [row(1, at('09:00')), row(2, at('09:00'), { team: 'InHouse' }), row(3, at('09:00'), { calls: [call(at('10:00'), 'dnp', 'aman')] })];
  assert.equal(k.checkpoint(rows, '2026-12-21', 12, 'aman', now, flow).fresh.orders, 2);
});

test("today's order is graded on four calls only after 5 PM", () => {
  const rows = [row(1, at('09:30'), { calls: [call(at('09:33')), call(at('09:40'))] })];
  for (const slot of [12, 14, 17]) assert.equal(k.checkpoint(rows, '2026-12-21', slot, 'cc', now, flow).fresh.discipline_need, 0);
  const six = k.checkpoint(rows, '2026-12-21', 18, 'cc', now, flow).fresh;
  assert.deepEqual([six.discipline_need, six.discipline_done], [1, 0]);
  // ordered at 4 PM: the fourth call belongs to the next day
  assert.equal(k.fourCallDeadline(at('16:00'), flow).getTime(), at('17:00', '2026-12-22').getTime());
});

test('sources add up to the confirmed total, and a missing source is reported', () => {
  const ok = [row(1, at('09:00'), { status: 'confirmed', confirmed_by: 'ivr' }), row(2, at('09:00'), { status: 'confirmed', confirmed_by: 'aman' }), row(3, at('09:00'))];
  assert.deepEqual([k.reconcile(ok).sum_by_source, k.reconcile(ok).variance, k.reconcile(ok).ok], [2, 0, true]);
  assert.equal(k.reconcile([row(4, at('09:00'), { status: 'confirmed' })]).ok, false);
});

test('7 days uses full days only until today passes 6 PM', () => {
  assert.equal(k.reportDates(7, at('15:00')).at(-1), '2026-12-20');
  assert.equal(k.reportDates(7, at('18:05')).at(-1), '2026-12-21');
  assert.deepEqual(k.reportDates(1, at('15:00')), ['2026-12-21']);
});

test('IVR recovery stays off unless switched on', async () => {
  let asked = 0; const db = async () => { asked++; return [{ id: 'x' }]; };
  assert.deepEqual(await ch.recoveryIds(db, at('11:00'), {}), []);
  assert.equal(asked, 0);
  assert.deepEqual(await ch.recoveryIds(db, at('11:00'), { IVR_RECOVERY: 'on' }), ['x']);
  assert.deepEqual(await ch.recoveryIds(db, at('21:00'), { IVR_RECOVERY: 'on' }), []);
});
