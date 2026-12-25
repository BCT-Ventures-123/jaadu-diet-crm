/* The owner's view: 5 blocks (conversion, funnel, 7-day cohorts, deadlines, what needs attention). Order-wise tables open in a drawer.
   Data: /api/admin/ops-report (lib/opsReport.js). OpsReportUI.mount(el, { tab }) */
(function () {
  var M = window.MNC, p = M.p, card = M.card, tile = M.tile, esc = M.esc;
  var SRC = [['whatsapp', 'WhatsApp'], ['ivr', 'IVR'], ['call_centre', 'Call centre'], ['aman', 'Aman'], ['other_manual', 'Other']];
  function day(d) { return new Date(d + 'T12:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }); }
  function clock(t) { return new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }); }
  function grid(head, rows) { return '<div class="tw"><table><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</table></div>'; }

  function detail(d) {
    var rows = [['Orders', 'orders'], ['Calls made', 'attempts'], ['Orders called', 'tried'], ['Right-party contacts', 'connected'], ['RPC %', 'connectivity_pct'], ['Confirmed', 'confirmed'], ['Net Conversion %', 'confirm_pct'], ['Cancelled', 'cancelled'], ['Unreachable', 'unreachable'], ['Pending', 'pending'], ['Uncalled Orders', 'not_called'], ['Zero-Touch Orders', 'untouched_any'], ['Attempt Compliance %', 'discipline_pct']];
    return card('Compared with yesterday and last week', 'All teams, each day up to this time', grid([''].concat(d.compare.map(function (c) { return c.label; })), [['Fresh orders', 'fresh_orders'], ['Fresh Net Conversion %', 'fresh_confirmed_pct'], ['Old Net Conversion %', 'old_confirmed_pct'], ['Calls made', 'attempts'], ['Right-party contacts', 'connected'], ['Orders confirmed', 'confirmed']].map(function (r) { return [r[0]].concat(d.compare.map(function (c) { return /pct/.test(r[1]) ? p(c[r[1]]) : c[r[1]]; })); }))) +
      card('7-day goal by order date', '', grid(['Order date', 'Orders', 'Confirmed', '%', 'Needed', 'Pending', 'Days left'], d.goal.map(function (g) { return [day(g.date), g.orders, g.confirmed, p(g.pct), g.need, g.pending, g.days_left || 'done']; }))) +
      card('Pending orders by age', '', grid(['Placed', 'Pending', 'Never called'], d.ageing.map(function (a) { return [a.label, a.pending, a.never_called]; }))) +
      card('Callbacks, last 7 days', '', grid(['Asked on', 'Asked', 'Called', 'Within 15 min', 'Within 1 h', 'Typical wait', 'Waiting'], d.callbacks.map(function (c) { return [c.source, c.asked, c.called, p(c.within_15_pct), p(c.within_60_pct), M.dur(c.median_minutes), c.waiting]; })) +
        d.callbacks.filter(function (c) { return c.waiting_list.length; }).map(function (c) { return '<div class="sub" style="margin-top:10px">Longest waiting on ' + c.source + ': ' + c.waiting_list.slice(0, 8).map(function (w) { return esc(w.order_name) + ' (' + w.hours + ' h)'; }).join(', ') + '</div>'; }).join('')) +
      card('Checkpoints today', '', ['fresh', 'old'].map(function (k) { return '<div class="sub" style="margin-top:10px">' + (k === 'fresh' ? "Today's orders" : 'Older orders, up to 7 days, open when the day began') + '</div>' + grid([''].concat(d.points.map(function (q) { return q.now ? 'Now ' + clock(d.as_of) : M.hour(q.slot); })), rows.map(function (r) { return [r[0]].concat(d.points.map(function (q) { var v = q[k][r[1]]; return /pct/.test(r[1]) ? p(v) : v; })); })); }).join(''));
  }

  function render(el, d) {
    if (d.blocked) { el.innerHTML = '<div class="x">' + M.blocked(d) + '</div>'; return; }
    el._data = d;
    var h = d.headline, need = Math.max(0, Math.ceil(h.orders * d.goal_pct / 100) - h.confirmed);
    var waiting = d.callbacks.reduce(function (s, c) { return s + c.waiting; }, 0), pending = d.ageing.reduce(function (s, a) { return s + a.pending; }, 0);
    var cohorts = d.goal.slice().reverse().map(function (g) { return { label: day(g.date).replace(' ', '&nbsp;'), pct: g.pct, confirmed: g.confirmed, orders: g.orders }; });
    var done = d.goal.filter(function (g) { return !g.days_left; })[0] || d.goal[d.goal.length - 1];
    var actions = [];
    if (waiting) actions.push(['bad', 'P1: call back ' + waiting + ' customers who are waiting']);
    if (h.uncalled) actions.push(['warn', 'Call ' + h.uncalled + ' of today\'s orders that no person has called']);
    d.ageing.forEach(function (a) { if (a.never_called) actions.push(['warn', a.never_called + ' pending orders placed ' + a.label.toLowerCase() + ' were never called']); });
    if (done.need) actions.push(['bad', day(done.date) + ' finished ' + done.need + ' orders short of ' + d.goal_pct.toFixed(1) + '%']);

    el.innerHTML = '<div class="x">' +
      (d.audit.ok ? '' : '<div class="stop">A report check failed. Do not rely on these numbers yet: ' + d.audit.failures.slice(0, 4).map(function (x) { return esc(x.check + ' (' + x.where + '): ' + x.detail); }).join('; ') + '</div>') +
      card('Net Conversion today', day(d.date) + ', as at ' + clock(d.as_of) + (d.audit.ok ? ' · checks passed' : ''),
        '<div class="pills">' + M.cutoffPill() + M.pill(need ? 'warn' : 'good', need ? need + ' more for ' + d.goal_pct.toFixed(1) + '%' : 'Target reached') + '</div><div class="big">' + p(h.net_conversion_pct) + '</div><div class="meter"><i style="width:' + (h.net_conversion_pct || 0) + '%"></i><b style="left:' + d.goal_pct + '%"></b></div>' +
        '<div class="sub">' + h.confirmed + ' of ' + h.orders + ' of today\'s orders. By source: ' + SRC.filter(function (s) { return h.by_source[s[0]]; }).map(function (s) { return s[1] + ' ' + h.by_source[s[0]]; }).join(', ') + '</div>' +
        M.tiles([tile('Right-Party Contact', p(h.rpc_pct), 'of orders called'), tile('True Dial Connectivity', p(h.dial_pct), h.dials + ' calls'), tile('Yield / 100 Dials', M.num(h.yield_100), 'confirmed by people'), tile('Speed-to-Lead', M.dur(h.stl_min), 'median to 1st call'), tile('Time-to-Confirm', M.dur(h.ttc_min), 'median')])) +
      card('Conversion funnel, last 7 days', 'Each step is part of the one above it', M.bars(d.funnel.map(function (f) { return [f.step, f.pct, f.orders + ' · ' + p(f.pct)]; }))) +
      card('Confirmed by order date', 'Share confirmed within 7 days. The dashed line is ' + d.goal_pct.toFixed(1) + '%. Recent dates are still open.', M.cohort(cohorts, d.goal_pct)) +
      card('Deadlines', '', M.tiles(d.callbacks.map(function (c) { return tile(c.source + ' callbacks in 15 min', p(c.within_15_pct), c.waiting + ' waiting now'); }).concat([tile('Zero-Touch Orders', h.zero_touch, 'today, no channel yet'), tile('Uncalled Orders', h.uncalled, 'today, no human call'), tile('Pending, last 7 days', pending, 'orders')]))) +
      card('Needs attention', '', (actions.length ? actions.map(function (a) { return '<div style="padding:5px 0">' + M.pill(a[0], a[0] === 'bad' ? 'Now' : 'Today') + ' ' + esc(a[1]) + '</div>'; }).join('') : '<div class="sub">Nothing waiting.</div>') + '<div class="go" style="margin-top:14px"><button type="button" class="btn2" data-drill>Open order-wise numbers</button></div>') +
      '</div>';
  }

  function mount(el, opt) {
    var busy = false;
    function load() {
      if (busy) return; busy = true;
      if (!el.firstChild) el.innerHTML = '<div class="x">Loading the report...</div>';
      fetch('/api/admin/ops-report', { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) { render(el, d); })
        .catch(function (e) { el.innerHTML = '<div class="x"><div class="stop">Could not load the report: ' + esc(e.message) + '</div></div>'; })
        .then(function () { busy = false; });
    }
    el.addEventListener('click', function (e) { if (e.target.closest('[data-drill]')) M.drawer('Order-wise numbers', detail(el._data)); });
    var tab = document.querySelector(opt.tab);
    if (tab) tab.addEventListener('click', load);
    setInterval(function () { if (el.offsetParent) load(); }, 120000);
  }
  window.OpsReportUI = { mount: mount, render: render };
})();