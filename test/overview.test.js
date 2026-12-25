const test = require('node:test');
const assert = require('node:assert/strict');
const o = require('../lib/overview');

const row = (id, status, extra = {}) => ({ id, order_name: '#' + id, status, is_duplicate: false, day: '2026-12-20', phone: '90000000' + String(id).padStart(2, '0'), ...extra });

test('rate, goal gap, duplicates and IVR gap', () => {
  const rows = [row(1, 'confirmed'), row(2, 'confirmed'), row(3, 'cancelled'), row(4, 'pending'), row(5, 'unreachable'),
    row(6, 'pending', { is_duplicate: true, phone: '9000000001' }), row(7, 'pending', { is_duplicate: true })];
  const d = o.build(rows, { confirmedPhones: new Map([['9000000001', [1]]]), ivrIds: new Set([4]) });
  assert.equal(d.orders, 7);
  assert.equal(d.confirmed_pct, 28.6);
  assert.equal(d.need_for_goal, 5);
  assert.deepEqual(d.duplicates.map(x => x.order_name), ['#6']);
  assert.equal(d.ivr_not_tried, 2);   // #5 and #7; #6 is counted as a duplicate
});

test('no orders gives no percentage', () => {
  const d = o.build([]);
  assert.equal(d.confirmed_pct, null);
  assert.equal(d.need_for_goal, 0);
});

test('the window is the 7 full India days before today', () => {
  const w = o.window7(new Date('2026-12-25T01:00:00+05:30'));
  assert.equal(w.from, '2026-12-18');
  assert.equal(w.to, '2026-12-24');
});

test('backup: fresh, stale and unreadable', async () => {
  const now = new Date('2026-12-26T09:00:00Z');
  const http = (times) => ({ get: async (url) => (/metadata/.test(url) ? { data: { access_token: 'x' } } : { data: { items: times.map(t => ({ timeCreated: t })) } }) });
  assert.equal((await o.lastBackup({ http: http(['2026-12-25T21:00:00Z', '2026-12-23T09:00:00Z']), now })).ok, true);
  assert.equal((await o.lastBackup({ http: http(['2026-12-23T09:00:00Z']), now })).ok, false);
  const bad = await o.lastBackup({ http: { get: async () => { throw new Error('offline'); } }, now });
  assert.equal(bad.known, false);
  assert.equal(bad.ok, false);
});
