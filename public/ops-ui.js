/* Admin "Zenjeevani Daily Ops" (owner 2026-12-01): the Apps Script sheet, inside the CRM. One day: orders by hour, COD confirmation, the delivery funnel by attempt.
   Data: /api/cc/ops/zenjeevani?date=YYYY-MM-DD (lib/shipTrack.js). Uses helpers from admin.html ($, esc, api). Lands under "More reports". */
(function () {
  var TZ = 'Asia/Kolkata';
  var tabsEl = $('tabs'), anchor = $('p-log');
  var t = document.createElement('div'); t.className = 'tab'; t.dataset.p = 'zops'; t.textContent = 'Zenjeevani Daily Ops';
  tabsEl.appendChild(t);
  var p = document.createElement('div'); p.className = 'pane'; p.id = 'p-zops'; anchor.parentNode.appendChild(p);

  var css = '.zo{padding:6px 0 28px;color:var(--ds-text)}.zo-top{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:6px}.zo-title{font-size:1.25rem;font-weight:800;margin-right:auto}' +
    '.zo input[type=date]{background:var(--ds-surface);border:1px solid var(--ds-border-strong);color:var(--ds-text);padding:8px 10px;border-radius:8px;font-family:inherit;font-size:0.875rem}' +
    '.zo-btn{background:var(--ds-surface);color:var(--ds-text);border:1px solid var(--ds-border-strong);border-radius:8px;padding:9px 14px;font-weight:700;font-size:0.875rem;cursor:pointer;font-family:inherit}' +
    '.zo h3{font-size:1rem;font-weight:800;margin:22px 0 4px}.zo-sub{font-size:0.75rem;color:var(--ds-muted);margin-bottom:8px;line-height:1.5}' +
    '.zo-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}.zo-t{background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:8px;padding:12px}' +
    '.zo-t .l{font-size:0.75rem;font-weight:700;color:var(--ds-muted)}.zo-t .v{font-size:1.625rem;font-weight:800;line-height:1.15;margin:4px 0;font-variant-numeric:tabular-nums}.zo-t .c{font-size:0.75rem;color:var(--ds-muted)}' +
    '.zo-t.key{border-color:var(--ds-brand)}.zo-t.key .v{color:var(--ds-brand)}' +
    '.zo-tw{overflow-x:auto;border:1px solid var(--ds-border);border-radius:8px;background:var(--ds-surface)}.zo table{width:100%;border-collapse:collapse;font-size:0.875rem;min-width:520px}' +
    '.zo th{background:var(--ds-surface-2);color:var(--ds-muted);font-size:0.75rem;font-weight:700;padding:8px 10px;text-align:right;white-space:nowrap}.zo th:first-child,.zo td:first-child{text-align:left}' +
    '.zo td{padding:8px 10px;text-align:right;border-top:1px solid var(--ds-border);font-variant-numeric:tabular-nums;white-space:nowrap}.zo tr.tot td{font-weight:800;background:var(--ds-surface-2)}' +
    '.zo-note{font-size:0.75rem;color:var(--ds-muted);line-height:1.5;margin-top:8px}.zo-warn{background:var(--ds-warn-tint);border:1px solid #ecd68a;border-radius:8px;padding:10px 12px;font-size:0.875rem;margin:10px 0}' +
    '.zo-err{background:var(--ds-danger-tint);color:var(--ds-danger);border-radius:8px;padding:10px 12px;font-size:0.875rem}.zo-load{padding:30px;text-align:center;color:var(--ds-muted)}';
  var stl = document.createElement('style'); stl.textContent = css; document.head.appendChild(stl);

  function today() { return new Date().toLocaleDateString('en-CA', { timeZone: TZ }); }
  function n(x) { return Number(x || 0).toLocaleString('en-IN'); }
  function pc(x) { return x == null ? '–' : x + '%'; }
  function share(a, b) { return b ? Math.round(a * 1000 / b) / 10 + '%' : '–'; }
  function tile(l, v, c, key) { return '<div class="zo-t' + (key ? ' key' : '') + '"><div class="l">' + esc(l) + '</div><div class="v">' + v + '</div><div class="c">' + (c || '') + '</div></div>'; }
  function hr12(h) { var f = function (x) { return (x % 12 || 12) + (x % 24 >= 12 ? ' PM' : ' AM'); }; return f(h) + '–' + f(h + 1); }

  p.innerHTML = '<div class="zo"><div class="zo-top"><div class="zo-title">Zenjeevani Daily Ops</div><input type="date" id="zo-day"><button class="zo-btn" id="zo-go">Show</button></div>' +
    '<div class="zo-sub">Orders, COD confirmation and deliveries for one day (India time). Deliveries come from every courier scan of every AWB (Shiprocket), checked every few minutes.</div><div id="zo-body"></div></div>';

  function attemptTable(R, k) {
    var o = R.out_for_delivery[k], d = R.delivered_same_day_of_out[k], all = R.delivered[k], rt = R.rates[k];
    var row = function (label, a, b, r) { return '<tr><td>' + label + '</td><td>' + n(a) + '</td><td>' + n(b) + '</td><td>' + pc(r) + '</td></tr>'; };
    return '<div class="zo-tw"><table><tr><th>Attempt</th><th>Out for delivery</th><th>Delivered (of those)</th><th>Delivery rate</th></tr>' +
      row('1st attempt', o.first, d.first, rt.first) + row('2nd attempt', o.second, d.second, rt.second) + row('3rd attempt or later', o.third, d.third, rt.third) +
      '<tr class="tot"><td>All</td><td>' + n(o.total) + '</td><td>' + n(d.total) + '</td><td>' + pc(rt.delivered_of_out) + '</td></tr></table></div>' +
      '<div class="zo-note">Delivered this day in total (including parcels that went out on an earlier day): <b>' + n(all.total) + '</b> — 1st attempt ' + n(all.first) + ', 2nd ' + n(all.second) + ', 3rd or later ' + n(all.third) + '.</div>';
  }

  function draw(D) {
    var h = '', O = D.orders, C = D.cod_confirmation, R = D.delivery;
    h += '<h3>Orders placed</h3><div class="zo-sub">Every Shopify order of the day, as the sheet counted it.</div><div class="zo-grid">' +
      tile('Orders', n(O.total)) + tile('COD', n(O.cod), share(O.cod, O.total)) + tile('Prepaid', n(O.prepaid), share(O.prepaid, O.total)) + tile('Revenue', '₹' + n(O.revenue)) + '</div>';
    h += '<h3>COD confirmation</h3><div class="zo-sub">' + esc(C.note) + '</div><div class="zo-grid">' +
      tile('COD orders', n(C.orders)) + tile('Confirmed', n(C.confirmed), pc(C.confirmed_pct) + ' · goal 95%', true) + tile('Cancelled', n(C.cancelled), share(C.cancelled, C.orders)) +
      tile('Still open', n(C.open), share(C.open, C.orders)) + tile('Customer reached', n(C.reached), share(C.reached, C.orders)) + '</div>';
    if (!D.shiprocket_configured) h += '<div class="zo-warn">Shiprocket is not set in the web service, so there are no delivery numbers.</div>';
    else if (D.tracker_error) h += '<div class="zo-err">Tracker error: ' + esc(D.tracker_error) + '</div>';
    if (R) {
      var T = R.tracker;
      if (T.not_checked_yet > 0) h += '<div class="zo-warn">The tracker is still checking shipments: ' + n(T.checked) + ' done, ' + n(T.not_checked_yet) + ' waiting. Delivery numbers fill in as it goes (about 300 a minute).</div>';
      var fa = R.first_attempt.all;
      h += '<h3>Deliveries</h3><div class="zo-sub">A delivery attempt is a day with an "out for delivery" scan. The rate is delivered out of the SAME parcels that went out that day, so it can never pass 100%.</div><div class="zo-grid">' +
        tile('1st-attempt delivery rate', pc(R.rates.all.first_attempt_rate), n(fa.delivered) + ' of ' + n(fa.out) + ' out for the first time', true) +
        tile('COD 1st attempt', pc(R.rates.cod.first_attempt_rate), n(R.first_attempt.cod.delivered) + ' of ' + n(R.first_attempt.cod.out)) +
        tile('Prepaid 1st attempt', pc(R.rates.prepaid.first_attempt_rate), n(R.first_attempt.prepaid.delivered) + ' of ' + n(R.first_attempt.prepaid.out)) +
        tile('Out for delivery', n(R.out_for_delivery.all.total), 'COD ' + n(R.out_for_delivery.cod.total) + ' · Prepaid ' + n(R.out_for_delivery.prepaid.total)) +
        tile('Delivered', n(R.delivered.all.total), 'COD ' + n(R.delivered.cod.total) + ' · Prepaid ' + n(R.delivered.prepaid.total)) +
        tile('Picked up', n(R.picked_up.all), 'COD ' + n(R.picked_up.cod) + ' · Prepaid ' + n(R.picked_up.prepaid)) + '</div>';
      h += '<h3>COD by attempt</h3>' + attemptTable(R, 'cod') + '<h3>Prepaid by attempt</h3>' + attemptTable(R, 'prepaid') + '<h3>Combined by attempt</h3>' + attemptTable(R, 'all');
      var N = R.now;
      h += '<h3>Open right now</h3><div class="zo-sub">The state of the shipments now' + (D.today ? '' : ' (today, not on ' + esc(D.day) + ')') + '.</div><div class="zo-grid">' +
        tile('Active NDR', n(N.ndr.all), 'COD ' + n(N.ndr.cod) + ' · Prepaid ' + n(N.ndr.prepaid)) + tile('Active RTO', n(N.rto.all), 'COD ' + n(N.rto.cod) + ' · Prepaid ' + n(N.rto.prepaid)) + '</div>';
      if (N.ndr_reasons.length) h += '<h3>Top NDR reasons</h3><div class="zo-tw"><table><tr><th>Reason (courier\'s words)</th><th>Shipments</th></tr>' + N.ndr_reasons.map(function (x) { return '<tr><td style="white-space:normal">' + esc(x.reason) + '</td><td>' + n(x.n) + '</td></tr>'; }).join('') + '</table></div>';
      var ag = N.ofd_pickup_age, keys = ['0-2d', '2-4d', '4-8d', '8-15d', '15d+', 'unknown'];
      h += '<h3>Out for delivery now, by days since pickup</h3><div class="zo-tw"><table><tr><th></th>' + keys.map(function (k) { return '<th>' + (k === 'unknown' ? 'No pickup date' : k) + '</th>'; }).join('') + '</tr>' +
        ['cod', 'prepaid'].map(function (k) { return '<tr><td>' + (k === 'cod' ? 'COD' : 'Prepaid') + '</td>' + keys.map(function (b) { return '<td>' + n(ag[k][b]) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table></div>';
      h += '<div class="zo-note">Tracker: ' + n(T.shipments) + ' shipments from the last 40 days · ' + n(T.checked) + ' tracked · ' + n(T.not_found) + ' not found on Shiprocket (NimbusPost shipments need the NimbusPost key) · last check ' +
        (T.last_check ? new Date(T.last_check).toLocaleString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' }) : 'not yet') + '.</div>';
    }
    if (O.by_hour.length) {
      h += '<h3>Orders by hour</h3><div class="zo-tw"><table><tr><th>Hour</th><th>Orders</th><th>COD</th><th>Prepaid</th><th>Revenue</th></tr>' +
        O.by_hour.map(function (x) { return '<tr><td>' + hr12(x.hour) + '</td><td>' + n(x.total) + '</td><td>' + n(x.cod) + '</td><td>' + n(x.prepaid) + '</td><td>₹' + n(Math.round(x.revenue)) + '</td></tr>'; }).join('') +
        '<tr class="tot"><td>Total</td><td>' + n(O.total) + '</td><td>' + n(O.cod) + '</td><td>' + n(O.prepaid) + '</td><td>₹' + n(O.revenue) + '</td></tr></table></div>';
    }
    $('zo-body').innerHTML = h;
  }

  async function load() {
    var day = $('zo-day').value || today();
    $('zo-body').innerHTML = '<div class="zo-load">Loading…</div>';
    try { draw(await api('/api/cc/ops/zenjeevani?date=' + encodeURIComponent(day))); }
    catch (e) { $('zo-body').innerHTML = '<div class="zo-err">Could not load: ' + esc(e.message) + '</div>'; }
  }
  var loaded = false;
  $('zo-day').value = today();
  $('zo-go').onclick = load;
  t.addEventListener('click', function () {
    document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
    document.querySelectorAll('.pane').forEach(function (x) { x.classList.remove('active'); });
    t.classList.add('active'); p.classList.add('active');
    if (!loaded) { loaded = true; load(); }
  });
})();
