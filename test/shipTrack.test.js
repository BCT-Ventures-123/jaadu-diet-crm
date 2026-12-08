const test = require('node:test');
const assert = require('node:assert');
const { parse, report } = require('../lib/shipTrack');

const act = (date, activity, label) => ({ date, activity, 'sr-status-label': label || '' });
const answer = (current, acts, extra = {}) => ({ tracking_data: { track_status: 1, shipment_track: [{ current_status: current, courier_name: 'Delhivery Air', pickup_date: '2026-11-27 16:10:00', ...extra }], shipment_track_activities: acts } });

test('two OFD scans on one day are one attempt; delivered on the second day = 2nd attempt', () => {
  const p = parse(answer('Delivered', [
    act('2026-11-27 16:10:00', 'Picked up', 'PICKED UP'),
    act('2026-11-29 09:00:00', 'Out for delivery', 'OUT FOR DELIVERY'),
    act('2026-11-29 13:00:00', 'Out for delivery', 'OUT FOR DELIVERY'),
    act('2026-11-29 18:00:00', 'Consignee unavailable', 'UNDELIVERED'),
    act('2026-11-30 10:00:00', 'Out for delivery', 'OUT FOR DELIVERY'),
    act('2026-11-30 14:30:00', 'Delivered', 'DELIVERED'),
  ]));
  assert.equal(p.found, true);
  assert.equal(p.status, 'delivered');
  assert.deepEqual(p.ofd_days, ['2026-11-29', '2026-11-30']);
  assert.equal(p.terminal, true);
  assert.equal(p.ndr_reason, 'Consignee unavailable');
});

test('RTO scans are never delivery attempts, and an RTO is not a delivery', () => {
  const p = parse(answer('RTO In Transit', [
    act('2026-11-28 10:00:00', 'Out for delivery', 'OUT FOR DELIVERY'),
    act('2026-11-28 18:00:00', 'Customer refused', 'UNDELIVERED'),
    act('2026-11-30 10:00:00', 'RTO Initiated', 'RTO INITIATED'),
    act('2026-12-01 10:00:00', 'RTO out for delivery', 'RTO OFD'),
  ]));
  assert.equal(p.status, 'rto_in_transit');
  assert.deepEqual(p.ofd_days, ['2026-11-28']);
  assert.equal(p.delivered_at, null);
  assert.equal(p.terminal, false);
});

test('an unknown AWB and an AWB-keyed answer', () => {
  assert.equal(parse({ tracking_data: { track_status: 0, error: 'Aahh! There is no activities found in our DB.' } }).found, false);
  const keyed = { '123': answer('Out For Delivery', [act('2026-12-01 09:30:00', 'Out for delivery', 'OUT FOR DELIVERY')]) };
  const p = parse(keyed);
  assert.equal(p.status, 'out_for_delivery');
  assert.deepEqual(p.ofd_days, ['2026-12-01']);
});

test('the day report: rate = delivered OUT OF the same parcels that went out, never over 100 percent', () => {
  const day = '2026-12-01', at = (h) => new Date(`${day}T${String(h).padStart(2, "0")}:00:00+05:30`), c = new Date();
  const rows = [
    { awb: 'a', is_cod: true, found: true, status: 'delivered', ofd_days: [day], delivered_at: at(14), pickup_at: new Date('2026-11-29T10:00:00+05:30'), checked_at: c },      // 1st attempt, delivered
    { awb: 'b', is_cod: true, found: true, status: 'ndr', ofd_days: [day], delivered_at: null, ndr_reason: 'Door locked', checked_at: c },                                           // 1st attempt, failed
    { awb: 'c', is_cod: true, found: true, status: 'delivered', ofd_days: ['2026-11-30', day], delivered_at: at(12), checked_at: c },                                               // 2nd attempt, delivered
    { awb: 'd', is_cod: false, found: true, status: 'out_for_delivery', ofd_days: [day], pickup_at: new Date('2026-11-25T10:00:00+05:30'), checked_at: c },                       // prepaid, still out
    { awb: 'e', is_cod: false, found: true, status: 'delivered', ofd_days: ['2026-11-30'], delivered_at: at(9), checked_at: c },                                                    // delivered today, went out yesterday (late scan)
    { awb: 'f', is_cod: true, found: true, status: 'rto_in_transit', ofd_days: ['2026-11-28'], checked_at: c },
    { awb: 'g', is_cod: true, found: null, checked_at: null },
    { awb: 'h', is_cod: true, found: false, checked_at: c },
  ];
  const r = report(rows, day);
  assert.deepEqual(r.out_for_delivery.cod, { total: 3, first: 2, second: 1, third: 0 });
  assert.deepEqual(r.delivered_same_day_of_out.cod, { total: 2, first: 1, second: 1, third: 0 });
  assert.equal(r.rates.cod.first, 50);
  assert.equal(r.rates.cod.second, 100);
  assert.equal(r.rates.all.first_attempt_rate, Math.round(1000 / 3) / 10);    // a delivered, b failed, d still out
  assert.equal(r.delivered.all.total, 3);                                       // a, c and the late one e
  assert.ok(r.rates.all.delivered_of_out <= 100);
  assert.equal(r.now.ndr.cod, 1);
  assert.equal(r.now.rto.cod, 1);
  assert.equal(r.now.ofd_pickup_age.prepaid['4-8d'], 1);
  assert.deepEqual(r.now.ndr_reasons, [{ reason: 'Door locked', n: 1 }]);
  assert.deepEqual([r.tracker.shipments, r.tracker.checked, r.tracker.not_checked_yet, r.tracker.not_found], [8, 6, 1, 1]);
});

test('Shiprocket order list: one row per AWB, name with #, COD flag, pincode, IST time, duplicates and empty AWBs dropped', () => {
  const { srOrderRows } = require('../lib/shipTrack');
  const rows = srOrderRows([
    { channel_order_id: '23131', channel_created_at: '2026-10-12 14:03:11', payment_method: 'cod', customer_pincode: '226 010', customer_state: 'Uttar Pradesh', shipments: [{ awb: ' 111 ', courier: 'Delhivery' }] },
    { channel_order_id: '#23132', created_at: '12 10 2026 09:00', payment_method: 'prepaid', customer_pincode: '110001', customer_state: 'Delhi', shipments: { awb: '222', courier: 'Xpressbees' } },
    { channel_order_id: '23133', payment_method: 'COD', shipments: [{ awb: '' }, { awb: '111' }] },
    null,
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].awb, rows[0].name, rows[0].cod, rows[0].pin, rows[0].state], ['111', '#23131', true, '226010', 'Uttar Pradesh']);
  assert.equal(rows[0].placed.toISOString(), '2026-10-12T08:33:11.000Z');           // 14:03 India time
  assert.deepEqual([rows[1].awb, rows[1].name, rows[1].cod, rows[1].courier], ['222', '#23132', false, 'Xpressbees']);
  assert.equal(rows[1].placed.toISOString(), '2026-10-12T03:30:00.000Z');
});
