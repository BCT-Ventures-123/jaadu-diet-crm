// Delivery Attempts report: day-wise rows, free date groups, the COD analysis and the Excel file.
const test = require('node:test');
const assert = require('node:assert');
const da = require('../lib/deliveryAttempts');
const xl = require('../lib/deliveryAttemptsXlsx');
const ExcelJS = require('exceljs');

// placed = India time noon of the day. ofd = number of out-for-delivery days.
let n = 0;
const row = (day, o = {}) => ({ awb: 'A' + (++n), is_cod: true, found: true, checked_at: '2026-12-01T00:00:00Z', status: 'delivered', ofd_days: ['2026-11-02'], courier: 'Delhivery Air', shipping_zip: '110001', shipping_province: 'Delhi',
  placed_at: day + 'T06:30:00Z', pickup_at: day + 'T12:30:00Z', shipped_at: day + 'T18:30:00Z', first_ofd_at: null, delivered_at: null, ndr_reason: null, ...o });
const days = (k) => Array.from({ length: k }, (_, i) => '2026-11-' + String(i + 1).padStart(2, '0'));

test('a day: delivered by attempt, RTO by attempt, other', () => {
  const rows = [row('2026-11-01'), row('2026-11-01', { ofd_days: ['a', 'b'] }), row('2026-11-01', { ofd_days: ['a', 'b', 'c', 'd'] }), row('2026-11-01', { status: 'rto_delivered', ofd_days: ['a'] }), row('2026-11-01', { status: 'rto_in_transit', ofd_days: [] }),
    row('2026-11-01', { status: 'out_for_delivery' }), row('2026-11-01', { status: 'lost' }), row('2026-11-01', { is_cod: false })];
  const r = da.build(rows, { from: '2026-11-01', to: '2026-11-01' });
  assert.strictEqual(r.days.length, 1);
  const c = r.days[0].cod;
  assert.deepStrictEqual([c.tot, c.D, c.R, c.O], [7, [1, 1, 1], [2, 0, 0], 2]);     // 0-attempt RTO counts under 1st
  assert.strictEqual(r.days[0].prepaid.tot, 1); assert.strictEqual(r.days[0].all.tot, 8);
  assert.strictEqual(c.tot, c.D.concat(c.R).reduce((a, b) => a + b, 0) + c.O);
});

test('placed day is the India day: 20:00 UTC belongs to the next India day', () => {
  const r = da.build([row('2026-11-01', { placed_at: '2026-11-01T20:00:00Z' }), row('2026-11-01', { placed_at: '2026-11-01T18:20:00Z' })], { from: '2026-11-01', to: '2026-11-02' });
  assert.deepStrictEqual(r.days.map((d) => d.all.tot), [1, 1]);
});

test('groups: any dates, overlap and gaps work, each counted from its own dates', () => {
  const rows = days(20).map((d) => row(d));
  const r = da.build(rows, { groups: [{ label: 'A', from: '2026-11-01', to: '2026-11-10' }, { label: '', from: '2026-11-05', to: '2026-11-07' }, { label: 'Z', from: '2026-11-15', to: '2026-11-15' }] });
  assert.deepStrictEqual(r.groups.map((g) => g.cod.tot), [10, 3, 1]);
  assert.strictEqual(r.groups[1].label, '2026-11-05 to 2026-11-07');
  assert.strictEqual(r.groups[2].label, 'Z');
  assert.strictEqual(r.days.length, 0);
  assert.ok(r.summary.length > 0);
});

test('bad groups are skipped with a reason, never crash', () => {
  const r = da.build([row('2026-11-01')], { groups: [{ from: '2026-11-10', to: '2026-11-01' }, { from: '', to: '2026-11-01' }, null, { from: '2026-02-31', to: '2026-03-01' }, { label: 'ok', from: '2026-11-01', to: '2026-11-01' }] });
  assert.strictEqual(r.groups.length, 1); assert.strictEqual(r.skipped.length, 4);
  assert.strictEqual(da.build([], { groups: 'nonsense' }).groups.length, 0);
  assert.strictEqual(da.build([], {}).days.length, 0);
  assert.strictEqual(da.cleanGroups(Array.from({ length: 60 }, () => ({ from: '2026-11-01', to: '2026-11-02' }))).groups.length, da.MAX_GROUPS);
});

test('an empty group has all zeros and no analysis', () => {
  const r = da.build([row('2026-11-01')], { groups: [{ from: '2026-12-01', to: '2026-12-05' }] });
  assert.strictEqual(r.groups[0].cod.tot, 0); assert.deepStrictEqual(r.groups[0].tables, []);
  assert.deepStrictEqual(da.rowCells(r.groups[0].cod).slice(0, 4), [0, 0, 0, 0]);
});

test('shipments not checked yet are Other and counted as unchecked', () => {
  const r = da.build([row('2026-11-01', { checked_at: null, status: null }), row('2026-11-01', { found: false, status: null })], { from: '2026-11-01', to: '2026-11-01', groups: [{ from: '2026-11-01', to: '2026-11-01' }] });
  assert.strictEqual(r.days[0].cod.O, 2); assert.strictEqual(r.coverage.unchecked, 2); assert.strictEqual(r.groups[0].unchecked, 2);
});

test('couriers are merged, zone comes from the pincode', () => {
  assert.strictEqual(da.normCourier('Delhivery Surface'), 'Delhivery'); assert.strictEqual(da.normCourier('Bluedart brands 500 g Surface'), 'Blue Dart');
  assert.strictEqual(da.normCourier('Xpressbees Air'), 'Xpressbees Surface'); assert.strictEqual(da.normCourier(''), 'Unknown');
  const p = da.prep(row('2026-11-01', { shipping_zip: '110001' })); assert.ok(/^z_[a-e]$/.test(p.zone));
  assert.strictEqual(da.prep(row('2026-11-01', { shipping_zip: '000000' })).zone, '');
});

test('COD analysis tables: outcome adds up, buckets and weekday present', () => {
  const rows = days(10).flatMap((d, i) => [row(d, { first_ofd_at: d + 'T20:00:00Z', delivered_at: d + 'T23:00:00Z' }), row(d, { status: 'rto_delivered', ofd_days: ['a', 'b'] }), row(d, { status: 'in_transit' })]);
  const g = da.build(rows, { groups: [{ from: '2026-11-01', to: '2026-11-10' }] }).groups[0];
  const out = g.tables.find((t) => t.id === 'outcome');
  assert.deepStrictEqual(out.rows.map((r) => r[1]), [30, 10, 0, 10, 10]);
  assert.deepStrictEqual(g.tables.map((t) => t.id), ['outcome', 'zone', 'state', 'pin', 'courier', 'speed', 'reason', 'timing', 'b3a', 'b3b', 'b3c', 'b4a', 'weekday']);
  assert.strictEqual(g.tables.find((t) => t.id === 'weekday').rows.reduce((a, r) => a + r[1], 0), 30);
  g.tables.forEach((t) => t.rows.forEach((r) => assert.strictEqual(r.length, t.head.length)));
});

test('summary compares groups; same-age check uses delivery time', () => {
  const rows = [row('2026-11-01', { delivered_at: '2026-11-03T10:00:00Z' }), row('2026-11-01', { delivered_at: '2026-11-20T10:00:00Z' }), row('2026-11-12')];
  const r = da.build(rows, { groups: [{ label: 'G1', from: '2026-11-01', to: '2026-11-01' }, { label: 'G2', from: '2026-11-12', to: '2026-11-12' }], now: '2026-12-01T00:00:00Z' });
  const same7 = r.summary[0].rows.find((x) => /within 7 days/.test(x[0]));
  assert.strictEqual(same7[1], 0.5);   // one of two delivered within 7 days
  assert.deepStrictEqual(r.summary[0].head, ['Measure', 'G1', 'G2']);
});

test('Excel: Summary, Day-wise, Groups, per-group sheets, Notes; formulas carry results', async () => {
  const rows = days(12).flatMap((d) => [row(d), row(d, { status: 'rto_delivered' }), row(d, { is_cod: false })]);
  const rep = da.build(rows, { from: '2026-11-01', to: '2026-11-12', groups: [{ label: 'First half', from: '2026-11-01', to: '2026-11-06' }, { label: 'Odd/name:[x]*?', from: '2026-11-07', to: '2026-11-12' }] });
  const wb = xl.build(ExcelJS, rep);
  const names = wb.worksheets.map((w) => w.name);
  assert.deepStrictEqual(names.slice(0, 3), ['Summary', 'Day-wise', 'Groups']);
  assert.ok(names.includes('G1 Attempts First half') && names.includes('G2 Analysis Odd name x'), names.join('|'));
  assert.strictEqual(names[names.length - 1], 'Notes'); assert.ok(names.every((x) => x.length <= 31));
  const buf = await wb.xlsx.writeBuffer(), back = new ExcelJS.Workbook(); await back.xlsx.load(buf);
  const wd = back.getWorksheet('Day-wise');
  assert.strictEqual(wd.getCell(5, 1).value, '2026-11-01'); assert.strictEqual(wd.getCell(5, 2).value, 2);                 // COD rows: 1 delivered + 1 RTO
  assert.strictEqual(wd.getCell(5, 3).value.result, 1); assert.strictEqual(wd.getCell(5, 4).value.result, 0.5);           // formula cells keep their result
  assert.strictEqual(wd.getCell(5, 3).value.formula, 'SUM(F5:H5)');
  const tot = wd.getCell(5 + 12, 1).value; assert.strictEqual(tot, 'Total'); assert.strictEqual(wd.getCell(5 + 12, 2).value, 24);
  const wa = back.getWorksheet('G1 Attempts First half'); assert.strictEqual(wa.getCell(5, 2).value, 12);
});
