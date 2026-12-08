// Zenjeevani Daily Ops (owner 2026-12-01): the delivery side, built from EVERY courier event of every AWB, not from the one status the order keeps.
// Replaces the Google Apps Script report. Pure functions here (no database, no network): lib/shipTrackDb.js loads and saves, the route builds the page.
//
// parse(json)  turns one Shiprocket tracking answer (GET /courier/track/awb/{awb}) into one clean shipment:
//   { found, status, raw_status, courier, pickup_at, delivered_at, rto_at, ofd_days: ['2026-11-30', ...], ndr_reason, last_event_at, terminal, events: [{ at, text, status }] }
//   status is one of: shipped, out_for_delivery, ndr, delivered, rto_initiated, rto_in_transit, rto_delivered, lost, damaged, courier_cancelled, pending (no scan yet).
//   A delivery ATTEMPT is a day with an "out for delivery" scan (couriers often scan OFD twice on one day; that is still one attempt). RTO scans are never attempts.
// report(rows, day, now)  the delivery numbers for one day (India time). rows: shipment_tracking rows (the parse() fields plus awb, order_name, is_cod).
const { classify, parseEventTime } = require('./courierWebhook');

const IST = 19800000;
const istDay = (d) => { const t = d ? new Date(d).getTime() : NaN; return isNaN(t) ? null : new Date(t + IST).toISOString().slice(0, 10); };
const TERMINAL = new Set(['delivered', 'rto_delivered', 'lost', 'damaged', 'courier_cancelled']);
const LABEL = { 'OUT FOR DELIVERY': 'out_for_delivery', DELIVERED: 'delivered', UNDELIVERED: 'ndr', 'RTO INITIATED': 'rto_initiated', 'RTO DELIVERED': 'rto_delivered',
  'RTO IN TRANSIT': 'rto_in_transit', 'RTO OFD': 'rto_in_transit', 'RTO NDR': 'rto_in_transit', LOST: 'lost', DAMAGED: 'damaged', CANCELED: 'courier_cancelled', CANCELLED: 'courier_cancelled',
  'PICKED UP': 'shipped', 'IN TRANSIT': 'shipped', SHIPPED: 'shipped', 'REACHED AT DESTINATION HUB': 'shipped', 'OUT FOR PICKUP': null, 'PICKUP SCHEDULED': null, 'PICKUP GENERATED': null };

// The status of one scan: the courier aggregator's own label first, then the words of the scan.
function scanStatus(a) {
  const lab = String(a['sr-status-label'] || '').trim().toUpperCase();
  if (lab && Object.prototype.hasOwnProperty.call(LABEL, lab)) return LABEL[lab];
  return classify(a.activity || a.status || '') || null;
}

function trackingData(json) {
  if (!json || typeof json !== 'object') return null;
  if (json.tracking_data) return json.tracking_data;
  const k = Object.keys(json)[0];                               // some answers are keyed by the AWB: { "1234": { tracking_data: {...} } }
  return k && json[k] && json[k].tracking_data ? json[k].tracking_data : null;
}

function parse(json) {
  const td = trackingData(json);
  if (!td || td.error || (!td.shipment_track && !td.shipment_track_activities)) return { found: false, error: td && td.error ? String(td.error).slice(0, 200) : 'no tracking data' };
  const st = (td.shipment_track || [])[0] || {};
  const events = (td.shipment_track_activities || []).map(a => ({ at: parseEventTime(a.date), text: String(a.activity || a.status || '').slice(0, 160), status: scanStatus(a), location: String(a.location || '').slice(0, 60) }))
    .filter(e => e.at).sort((a, b) => a.at - b.at);
  const ofd = new Set(); let ndrReason = '', deliveredAt = null, rtoAt = null, pickupAt = null, shippedAt = null, firstOfdAt = null;
  for (const e of events) {
    if (e.status === 'out_for_delivery' && !rtoAt) { ofd.add(istDay(e.at)); if (!firstOfdAt) firstOfdAt = e.at; }
    if (e.status === 'shipped' && !shippedAt && !/pick/i.test(e.text)) shippedAt = e.at;   // the courier's first in-transit scan (a pickup scan is not "shipped")
    if (e.status === 'ndr' && !rtoAt) ndrReason = e.text;
    if (e.status === 'delivered' && !rtoAt && !deliveredAt) deliveredAt = e.at;
    if (/^rto/.test(e.status || '') && !rtoAt) rtoAt = e.at;
    if (e.status === 'shipped' && !pickupAt) pickupAt = e.at;
  }
  const current = String(st.current_status || td.shipment_status_label || '').trim();
  let status = LABEL[current.toUpperCase()] !== undefined ? LABEL[current.toUpperCase()] : classify(current);
  if (!status) { const last = [...events].reverse().find(e => e.status); status = last ? last.status : 'pending'; }
  if (status === 'rto_in_transit' || status === 'rto_initiated' || status === 'rto_delivered') rtoAt = rtoAt || (events.length ? events[events.length - 1].at : null);
  if (status === 'delivered' && !deliveredAt) deliveredAt = parseEventTime(st.delivered_date) || (events.length ? events[events.length - 1].at : null);
  if (status === 'delivered' && deliveredAt) ofd.add(istDay(deliveredAt));   // delivered without an OFD scan: the delivery day was the attempt
  pickupAt = parseEventTime(st.pickup_date) || pickupAt;
  return { found: true, status, raw_status: current.slice(0, 60), courier: String(st.courier_name || '').slice(0, 60), pickup_at: pickupAt, shipped_at: shippedAt, first_ofd_at: firstOfdAt, delivered_at: status === 'delivered' ? deliveredAt : null,
    rto_at: /^rto/.test(status) ? rtoAt : null, ofd_days: [...ofd].sort(), ndr_reason: ndrReason, last_event_at: events.length ? events[events.length - 1].at : null,
    terminal: TERMINAL.has(status), events: events.slice(-40).map(e => ({ at: e.at.toISOString(), text: e.text, status: e.status })) };
}

const pct = (a, b) => (b ? Math.round((a * 1000) / b) / 10 : null);
const att = (n) => (n <= 1 ? 'first' : n === 2 ? 'second' : 'third');
const zero = () => ({ total: 0, first: 0, second: 0, third: 0 });
function addTo(o, n) { o.total++; o[att(n)]++; }

// One day of deliveries. All counts are SHIPMENTS (AWBs). "Rate" is always delivered OUT OF the same shipments that went out, so it can never pass 100 percent.
function report(rows, day, now = new Date()) {
  const kinds = ['cod', 'prepaid', 'all'];
  const mk = (f) => Object.fromEntries(kinds.map(k => [k, f()]));
  const out = mk(zero), delivered = mk(zero), sameDay = mk(zero), firstCohort = mk(() => ({ out: 0, delivered: 0 })), picked = mk(() => 0);
  const ndr = mk(() => 0), rto = mk(() => 0), ofdNow = mk(() => ({ '0-2d': 0, '2-4d': 0, '4-8d': 0, '8-15d': 0, '15d+': 0, unknown: 0 })), reasons = new Map();
  let checked = 0, notChecked = 0, notFound = 0, lastCheck = null;
  const dayMs = Date.parse(day + 'T00:00:00+05:30');
  for (const r of rows) {
    if (!r.checked_at) { notChecked++; continue; }
    if (!lastCheck || new Date(r.checked_at) > lastCheck) lastCheck = new Date(r.checked_at);
    if (r.found === false) { notFound++; continue; }
    checked++;
    const ks = [r.is_cod ? 'cod' : 'prepaid', 'all'];
    const days = Array.isArray(r.ofd_days) ? r.ofd_days : [];
    const idx = days.indexOf(day), delDay = istDay(r.delivered_at);
    if (istDay(r.pickup_at) === day) ks.forEach(k => picked[k]++);
    if (idx !== -1) {
      ks.forEach(k => addTo(out[k], idx + 1));
      if (delDay === day) ks.forEach(k => addTo(sameDay[k], idx + 1));
      if (idx === 0) ks.forEach(k => { firstCohort[k].out++; if (delDay === day) firstCohort[k].delivered++; });
    }
    if (delDay === day) { const n = Math.max(1, days.filter(d => d <= day).length); ks.forEach(k => addTo(delivered[k], n)); }
    // "Right now" numbers: only meaningful for today; for an older day they show the state today.
    if (r.status === 'ndr') { ks.forEach(k => ndr[k]++); const why = (r.ndr_reason || 'No reason given by the courier').replace(/\s+/g, ' ').trim().slice(0, 80); reasons.set(why, (reasons.get(why) || 0) + 1); }
    if (r.status === 'rto_initiated' || r.status === 'rto_in_transit') ks.forEach(k => rto[k]++);
    if (r.status === 'out_for_delivery') {
      const p = r.pickup_at ? (dayMs - Date.parse(istDay(r.pickup_at) + 'T00:00:00+05:30')) / 86400e3 : null;
      const b = p == null || isNaN(p) ? 'unknown' : p <= 2 ? '0-2d' : p <= 4 ? '2-4d' : p <= 8 ? '4-8d' : p <= 15 ? '8-15d' : '15d+';
      ks.forEach(k => ofdNow[k][b]++);
    }
  }
  const rates = Object.fromEntries(kinds.map(k => [k, {
    delivered_of_out: pct(sameDay[k].total, out[k].total),
    first: pct(sameDay[k].first, out[k].first), second: pct(sameDay[k].second, out[k].second), third: pct(sameDay[k].third, out[k].third),
    first_attempt_rate: pct(firstCohort[k].delivered, firstCohort[k].out) }]));
  return { day, out_for_delivery: out, delivered, delivered_same_day_of_out: sameDay, rates, first_attempt: firstCohort, picked_up: picked,
    now: { ndr, rto, ofd_pickup_age: ofdNow, ndr_reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([reason, n]) => ({ reason, n })) },
    tracker: { shipments: rows.length, checked, not_checked_yet: notChecked, not_found: notFound, last_check: lastCheck ? lastCheck.toISOString() : null } };
}

// Shiprocket's own order list (GET /orders): one clean row per AWB, so the tracker knows every parcel Shiprocket shipped, not only the ones saved on a CRM order.
// o: { channel_order_id, channel_created_at, payment_method, customer_pincode, customer_state, shipments: [{ awb, courier }] }
function srOrderRows(orders) {
  const out = [], seen = new Set();
  for (const o of orders || []) {
    if (!o || typeof o !== 'object') continue;
    const list = Array.isArray(o.shipments) ? o.shipments : (o.shipments && typeof o.shipments === 'object' ? [o.shipments] : []);
    const raw = String(o.channel_order_id || '').trim();
    const name = raw ? (raw.startsWith('#') ? raw : '#' + raw) : null;
    const placed = parseEventTime(o.channel_created_at) || parseEventTime(o.created_at);
    for (const s of list) {
      const awb = String((s && s.awb) || '').trim();
      if (!awb || seen.has(awb)) continue;
      seen.add(awb);
      out.push({ awb, name, cod: String(o.payment_method || '').trim().toLowerCase() === 'cod', courier: String((s && s.courier) || '').trim(), placed,
        pin: String(o.customer_pincode || '').replace(/\D/g, '').slice(0, 6), state: String(o.customer_state || '').trim() });
    }
  }
  return out;
}

module.exports = { parse, report, istDay, TERMINAL, scanStatus, srOrderRows };
