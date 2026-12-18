/* The Day report. Data: /api/cc/day-report?date=YYYY-MM-DD. One day, fresh leads and backlog counted apart, per order.
   DayReportUI.mount(el)  (admin and Aman only: the API refuses everyone else) */
(function () {
  var TZ = 'Asia/Kolkata';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function today() { return new Date().toLocaleDateString('en-CA', { timeZone: TZ }); }
  function addDays(iso, n) { var d = new Date(iso + 'T12:00:00+05:30'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA', { timeZone: TZ }); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function p(v) { return v == null ? '-' : v + '%'; }
  function nice(iso) { return new Date(iso + 'T12:00:00+05:30').toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }); }
  function short(iso) { return new Date(iso + 'T12:00:00+05:30').toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }); }
  function clock(iso) { return new Date(iso).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }); }

  var css = '.dr{color:var(--ds-text);font-family:inherit;padding:14px 16px}.dr *{box-sizing:border-box}' +
    '.dr-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}.dr-title{font-size:1.125rem;font-weight:800;margin-right:auto}' +
    '.dr-btn{background:var(--ds-surface);border:1px solid var(--ds-border);color:var(--ds-text);border-radius:9px;padding:8px 12px;font-weight:700;font-size:0.875rem;cursor:pointer;font-family:inherit;min-height:40px}' +
    '.dr input[type=date]{background:var(--ds-bg);border:1px solid var(--ds-border);color:var(--ds-text);padding:8px 10px;border-radius:9px;font-size:0.875rem;font-family:inherit;min-height:40px}' +
    '.dr h3{font-size:0.875rem;text-transform:uppercase;letter-spacing:.6px;color:var(--ds-muted);margin:22px 0 6px;font-weight:800}.dr .what{font-size:0.8125rem;color:var(--ds-muted);margin-bottom:8px;line-height:1.5}' +
    '.dr-goal{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px}' +
    '.dr-tile{background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:13px;padding:12px 14px}.dr-tile .l{font-size:0.75rem;text-transform:uppercase;letter-spacing:.5px;color:var(--ds-muted);font-weight:700}' +
    '.dr-tile .v{font-size:1.75rem;font-weight:800;line-height:1.15;margin:3px 0}.dr-tile .c{font-size:0.8125rem;color:var(--ds-muted);line-height:1.45}.dr-tile.ok .v{color:var(--ds-brand)}.dr-tile.bad .v{color:var(--ds-danger)}.dr-tile.warn .v{color:var(--ds-warn-ink)}' +
    '.dr-tw{overflow-x:auto;border:1px solid var(--ds-border);border-radius:13px;background:var(--ds-surface)}.dr table{width:100%;border-collapse:collapse;font-size:0.875rem}' +
    '.dr th{background:var(--ds-surface-2);color:var(--ds-faint);text-transform:uppercase;font-size:0.75rem;letter-spacing:.5px;padding:9px 12px;text-align:right}.dr th:first-child,.dr td:first-child{text-align:left}' +
    '.dr th small{display:block;text-transform:none;letter-spacing:0;font-weight:500;color:var(--ds-muted);margin-top:1px}' +
    '.dr td{padding:9px 12px;text-align:right;border-top:1px solid rgba(30,45,74,.6)}.dr td.l small{display:block;color:var(--ds-muted);font-size:0.75rem;margin-top:1px}' +
    '.dr td b{font-size:1rem}.dr td i{font-style:normal;color:var(--ds-muted);font-size:0.75rem;margin-left:5px}' +
    '.dr tr.key td{background:var(--ds-surface-2)}.dr tr.sub td:first-child{padding-left:26px}.dr tr.ok b{color:var(--ds-brand)}.dr tr.bad b{color:var(--ds-danger)}.dr tr.warn b{color:var(--ds-warn-ink)}' +
    '.dr-def{font-size:0.8125rem;color:var(--ds-muted);line-height:1.6;margin:0;padding-left:18px}.dr-err{background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.4);color:var(--ds-danger);border-radius:10px;padding:10px 12px;font-size:0.875rem}.dr-load{padding:30px;text-align:center;color:var(--ds-muted)}' +
    '@media(max-width:560px){.dr{padding:12px 10px}.dr th,.dr td{padding:8px 8px}.dr-title{flex-basis:100%}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  // One comparison table: the rows are the same for every lane.
  function laneTable(lanes) {
    var head = '<tr><th></th>' + lanes.map(function (l) { return '<th>' + esc(l.title) + '<small>' + esc(l.note) + '</small></th>'; }).join('') + '</tr>';
    function cell(l, k, kp) { return '<td><b>' + num(l[k]) + '</b>' + (kp && l[kp] != null ? '<i>' + p(l[kp]) + '</i>' : '') + '</td>'; }
    function row(label, k, kp, o) {
      o = o || {};
      return '<tr class="' + (o.key ? 'key ' : '') + (o.sub ? 'sub ' : '') + (o.cls || '') + '"><td class="l">' + label + (o.hint ? '<small>' + o.hint + '</small>' : '') + '</td>' + lanes.map(function (l) { return cell(l, k, kp); }).join('') + '</tr>';
    }
    return '<div class="dr-tw"><table>' + head +
      row('Orders', 'orders', null, { key: true, hint: 'every one is counted once' }) +
      row('Closed by WhatsApp or IVR', 'closed_by_auto', null, { sub: true, hint: 'nobody had to call them' }) +
      row('Need a call', 'need_call', null, { key: true }) +
      row('Called', 'called', 'called_pct', { sub: true, hint: 'a person dialled it today, % of need a call' }) +
      row('Not called yet', 'not_called', 'not_called_pct', { sub: true, hint: 'still waiting for a first call today', cls: 'warn' }) +
      row('Connected', 'connected', 'connected_pct', { key: true, hint: 'the customer answered, % of called' }) +
      row('Not connected', 'not_connected', 'not_connected_pct', { sub: true, hint: 'called, nobody answered' }) +
      row('Confirmed after a call', 'confirmed_by_call', null, { sub: true, cls: 'ok' }) +
      row('Cancelled after a call', 'cancelled_by_call', null, { sub: true }) +
      row('Confirmed today (all ways)', 'confirmed', 'confirmed_pct', { key: true, cls: 'ok', hint: '% of orders' }) +
      row('Cancelled today (all ways)', 'cancelled', 'cancelled_pct') +
      row('Still open', 'open', 'open_pct', { key: true, cls: 'warn', hint: 'no final answer yet' }) +
      row('Callback waiting', 'callbacks', null, { sub: true, hint: 'customer asked to be called later' }) +
      row('Calls made', 'calls', null, { hint: 'dials today on these orders' }) +
      row('Calls per called order', 'calls_per_order', null) +
      '</table></div>';
  }

  function freshTable(f) {
    function row(label, v, pc, o) {
      o = o || {};
      return '<tr class="' + (o.key ? 'key ' : '') + (o.sub ? 'sub ' : '') + (o.cls || '') + '"><td class="l">' + label + (o.hint ? '<small>' + o.hint + '</small>' : '') + '</td><td><b>' + num(v) + '</b>' + (pc != null ? '<i>' + p(pc) + '</i>' : '') + '</td></tr>';
    }
    return '<div class="dr-tw"><table><tr><th></th><th>Orders</th></tr>' +
      row('New orders', f.orders, null, { key: true }) +
      row('Closed by WhatsApp or IVR', f.closed_by_auto, null, { sub: true, hint: 'no call needed' }) +
      row('Placed in working hours, need a call', f.in_hours, null, { key: true }) +
      row('Called within 3 minutes', f.within_3, f.within_3_pct, { sub: true, cls: 'ok' }) +
      row('Called later than 3 minutes', f.after_3, null, { sub: true, cls: 'warn' }) +
      row('Not called', f.not_called_in_hours, null, { sub: true, cls: 'bad' }) +
      row('Placed outside working hours, need a call', f.outside_hours, null, { key: true, hint: 'no 3 minute promise' }) +
      row('Of these, called', f.outside_called, null, { sub: true }) +
      row('Connected', f.connected, f.connected_pct, { key: true, hint: '% of called' }) +
      row('Confirmed', f.confirmed, f.confirmed_pct, { key: true, cls: 'ok', hint: '% of new orders' }) +
      row('Cancelled', f.cancelled, f.cancelled_pct) +
      row('Still open', f.open, f.open_pct, { cls: 'warn' }) +
      '</table></div>';
  }

  function render(d) {
    var wk = d.week, b = d.batch, wkCls = wk.confirmed_pct != null && wk.confirmed_pct >= d.goal ? 'ok' : 'bad';
    var bCls = b.orders && b.confirmed_pct != null && b.confirmed_pct >= d.goal ? 'ok' : 'warn';
    var goal = '<div class="dr-goal">' +
      '<div class="dr-tile ' + wkCls + '"><div class="l">Last 7 days: confirmed</div><div class="v">' + p(wk.confirmed_pct) + '</div><div class="c">Goal ' + d.goal + '%. ' + num(wk.confirmed) + ' of ' + num(wk.orders) + ' orders confirmed, ' + num(wk.cancelled) + ' cancelled, ' + num(wk.open) + ' open. ' + (wk.need_for_goal ? num(wk.need_for_goal) + ' more must be confirmed to reach the goal.' : 'The goal is reached.') + '</div></div>' +
      '<div class="dr-tile ' + bCls + '"><div class="l">' + d.cutoff_hour + ':00 dispatch batch</div><div class="v">' + p(b.confirmed_pct) + '</div><div class="c">Orders from ' + esc(short(addDays(d.date, -1))) + ' ' + clock(b.from) + ' to ' + esc(short(d.date)) + ' ' + clock(b.to) + ': ' + num(b.orders) + ' orders, ' + num(b.confirmed) + ' confirmed, ' + num(b.cancelled) + ' cancelled, <b>' + num(b.open) + ' still open</b>. These ship today only if they are confirmed before the cut-off.</div></div></div>';
    var cc = d.lanes.filter(function (l) { return l.team === 'Call centre'; }), am = d.lanes.filter(function (l) { return l.team === 'Aman'; });
    var hours = '<div class="dr-tw"><table><tr><th>Hour</th><th>Calls</th><th>Connected</th><th>Connectivity</th></tr>' + d.hours.map(function (h) {
      var hh = h.hour > 12 ? (h.hour - 12) + ' PM' : (h.hour === 12 ? '12 PM' : h.hour + ' AM');
      return '<tr><td>' + hh + '</td><td><b>' + num(h.calls) + '</b></td><td>' + num(h.connected) + '</td><td>' + p(h.connected_pct) + '</td></tr>';
    }).join('') + '</table></div>';
    var days = '<div class="dr-tw"><table><tr><th>Order day</th><th>Orders</th><th>Confirmed</th><th>Cancelled</th><th>Open</th><th>Confirmed %</th></tr>' + wk.days.map(function (x) {
      return '<tr><td>' + esc(short(x.day)) + '</td><td>' + num(x.orders) + '</td><td>' + num(x.confirmed) + '</td><td>' + num(x.cancelled) + '</td><td>' + num(x.open) + '</td><td><b>' + p(x.confirmed_pct) + '</b></td></tr>';
    }).join('') + '<tr class="key"><td><b>7 days</b></td><td><b>' + num(wk.orders) + '</b></td><td><b>' + num(wk.confirmed) + '</b></td><td><b>' + num(wk.cancelled) + '</b></td><td><b>' + num(wk.open) + '</b></td><td><b>' + p(wk.confirmed_pct) + '</b></td></tr></table></div>';
    return goal +
      '<h3>Fresh orders</h3><div class="what">Ordered on ' + esc(short(d.date)) + ', each followed for its first 24 hours, whichever team holds it. Working hours ' + d.hours_from + ' AM to ' + (d.hours_to - 12) + ' PM.</div>' + freshTable(d.fresh) +
      '<h3>Backlog (call centre)</h3><div class="what">Ordered earlier and still open when the day began.</div>' + laneTable(cc) +
      '<h3>Calls by hour (call centre)</h3>' + hours +
      '<h3>Aman</h3><div class="what">His daily leads and the duplicate orders are kept apart and are not part of the call-centre numbers above.</div>' + laneTable(am) +
      '<h3>Last 7 order days</h3><div class="what">Goal: ' + d.goal + '% of every day\'s COD orders confirmed. Percentages are of that day\'s orders.</div>' + days +
      '<h3>How to read this</h3><ul class="dr-def"><li>Everything is counted per order, never per call. Four calls on one order are one called order.</li><li>Called and connected only count a person (call centre or Aman): for fresh orders in the first 24 hours, for the backlog on this day. WhatsApp and IVR answers are shown on their own line.</li><li>Orders are real COD tea orders: no test orders, no prepaid, nothing under the minimum price.</li><li>Backlog and Aman are shown as they stood at the end of the day; fresh orders as they stood 24 hours after ordering.</li></ul>';
  }

  function mount(el) {
    var S = { date: today() };
    el.classList.add('dr');
    el.innerHTML = '<div class="dr-top"><div class="dr-title" id="drTitle">Day report</div><button class="dr-btn" data-d="-1">&larr; Previous</button><input type="date" data-d="date"><button class="dr-btn" data-d="+1">Next &rarr;</button><button class="dr-btn" data-d="today">Today</button></div><div id="drBody"><div class="dr-load">Loading...</div></div>';
    function load() {
      el.querySelector('[data-d="date"]').value = S.date;
      el.querySelector('#drTitle').textContent = nice(S.date) + (S.date === today() ? ' (today)' : '');
      el.querySelector('#drBody').innerHTML = '<div class="dr-load">Loading...</div>';
      fetch('/api/cc/day-report?date=' + S.date).then(function (res) {
        if (res.status === 401) { location.href = '/login.html?next=' + location.pathname; throw new Error('login'); }
        return res.json().then(function (j) { if (!res.ok) throw new Error(j.error || 'Could not load the report'); return j; });
      }).then(function (d) { el.querySelector('#drBody').innerHTML = render(d); }).catch(function (e) { if (e.message !== 'login') el.querySelector('#drBody').innerHTML = '<div class="dr-err">' + esc(e.message) + '</div>'; });
    }
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-d]'); if (!b) return;
      var k = b.getAttribute('data-d');
      if (k === '-1') S.date = addDays(S.date, -1); else if (k === '+1') { if (S.date < today()) S.date = addDays(S.date, 1); } else if (k === 'today') S.date = today();
      load();
    });
    el.addEventListener('change', function (e) { if (e.target.getAttribute('data-d') === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && e.target.value <= today()) { S.date = e.target.value; load(); } });
    load();
    return { refresh: load };
  }
  window.DayReportUI = { mount: mount };
})();
