const test = require('node:test');
const assert = require('node:assert/strict');
const k = require('../lib/kpi');
const ch = require('../lib/channelKpi');

const at = (hm, day = '2026-12-21') => new Date(`${day}T${hm}:00+05:30`);
const row = (id, placed, extra = {}) => k.prepare({ id, placed, status: 'pending', team: 'CC', calls: [], ...extra });
const call = (t, d = 'dnp', role = 'agent') => ({ t, d, role });
const now = at('20:00');

test('fresh and old are apart, each order counts once, percentages are of all orders', () => {
  const rows = [
    row(1, at('09:00'), { status: 'confirmed', confirmed_by: 'call_centre', confirmed_at: at('09:20'), calls: [call(at('09:03')), call(at('09:10')), call(at('09:20'), 'confirmed')] }),
    row(2, at('09:30'), { status: 'confirmed', confirmed_by: 'whatsapp', confirmed_at: at('09:31') }),
    row(3, at('10:00')),
    row(4, at('09:00', '2026-12-18'), { calls: [call(at('11:00'))] }),
  ];
  const c = k.checkpoint(rows, '2026-12-21', 12, 'cc', now);
  assert.equal(c.fresh.orders, 3); assert.equal(c.fresh.attempts, 3); assert.equal(c.fresh.tried, 1);
  assert.equal(c.fresh.confirmed, 1);        // the WhatsApp one is not the call centre's
  assert.equal(c.fresh.untouched, 1);
  assert.equal(c.old.orders, 1);
  assert.equal(k.checkpoint(rows, '2026-12-21', 18, 'all', now).fresh.confirmed, 2);
  assert.equal(k.checkpoint(rows, '2026-12-21', 18, 'cc', at('13:00')), null);
});

test('Aman sees only his leads and the orders he called', () => {
  const rows = [row(1, at('09:00')), row(2, at('09:00'), { team: 'InHouse' }), row(3, at('09:00'), { calls: [call(at('10:00'), 'dnp', 'aman')] })];
  assert.equal(k.checkpoint(rows, '2026-12-21', 12, 'aman', now).fresh.orders, 2);
});

test('sources add up to the confirmed total, and a missing source is reported', () => {
  const ok = [row(1, at('09:00'), { status: 'confirmed', confirmed_by: 'ivr' }), row(2, at('09:00'), { status: 'confirmed', confirmed_by: 'aman' }), row(3, at('09:00'))];
  assert.deepEqual([k.reconcile(ok).sum_by_source, k.reconcile(ok).variance, k.reconcile(ok).ok], [2, 0, true]);
  assert.equal(k.reconcile([row(4, at('09:00'), { status: 'confirmed' })]).ok, false);
});

test('IVR recovery stays off unless switched on', async () => {
  let asked = 0; const db = async () => { asked++; return [{ id: 'x' }]; };
  assert.deepEqual(await ch.recoveryIds(db, at('11:00'), {}), []);
  assert.equal(asked, 0);
  assert.deepEqual(await ch.recoveryIds(db, at('11:00'), { IVR_RECOVERY: 'on' }), ['x']);
  assert.deepEqual(await ch.recoveryIds(db, at('21:00'), { IVR_RECOVERY: 'on' }), []);
});
