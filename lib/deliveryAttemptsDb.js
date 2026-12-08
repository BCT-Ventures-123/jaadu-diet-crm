// Database side of the Delivery Attempts report (rules in lib/deliveryAttempts.js): reads the shipment tracker joined to the orders (pincode, state, courier).
// Read-only apart from one small fill-in: shipments tracked before this report existed get their first in-transit / first out-for-delivery time from the scans already stored.
const da = require('./deliveryAttempts');

let filled = null;
function fillTimes(db) {
  if (!filled) filled = db(`UPDATE shipment_tracking t SET
      shipped_at = (SELECT MIN((e->>'at')::timestamptz) FROM jsonb_array_elements(t.events) e WHERE e->>'status' = 'shipped' AND COALESCE(e->>'text', '') !~* 'pick'),
      first_ofd_at = (SELECT MIN((e->>'at')::timestamptz) FROM jsonb_array_elements(t.events) e WHERE e->>'status' = 'out_for_delivery')
    WHERE t.shipped_at IS NULL AND t.first_ofd_at IS NULL AND jsonb_typeof(t.events) = 'array' AND jsonb_array_length(t.events) > 0`).catch((e) => { filled = null; throw e; });
  return filled;
}

// Every tracked shipment whose order was placed between two India days (inclusive).
async function rows(db, from, to) {
  await fillTimes(db);
  return db(`SELECT t.awb, t.is_cod, t.found, t.status, t.courier, o.courier_name, t.pickup_at, t.shipped_at, t.first_ofd_at, t.delivered_at, t.ofd_days, t.ndr_reason, t.checked_at, t.placed_at,
      COALESCE(NULLIF(o.shipping_zip, ''), t.ship_pincode) AS shipping_zip, COALESCE(NULLIF(o.shipping_province, ''), t.ship_state) AS shipping_province
    FROM shipment_tracking t LEFT JOIN orders_master o ON o.id = t.order_id
    WHERE t.placed_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND t.placed_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`, [from, to]);
}

// query: { from, to (day-wise range), groups: [{ label, from, to }] }  ->  the report
async function report(db, query, now = new Date()) {
  const cg = da.cleanGroups(query.groups);
  const days = [query.from, query.to].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')));
  const all = days.concat(cg.groups.flatMap((g) => [g.from, g.to])).sort();
  if (!all.length) return da.build([], { ...query, groups: [], now });
  return da.build(await rows(db, all[0], all[all.length - 1]), { ...query, now });
}

module.exports = { rows, report };
