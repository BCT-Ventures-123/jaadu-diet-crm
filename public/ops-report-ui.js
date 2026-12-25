/* Daily operations report for the admin: summary first, then charts, what to do, and the detail folded away. Data: /api/admin/ops-report (lib/opsReport.js).
   OpsReportUI.mount(el, { tab }) */
(function () {
  var TZ = 'Asia/Kolkata';
  var SRC = [['call_centre', 'Call centre', '#257de0'], ['whatsapp', 'WhatsApp', '#f47230'], ['ivr', 'IVR', '#00b894'], ['aman', 'Aman', '#f2a600'], ['other_manual', 'Other manual', '#ee7fac']];
  var css = '.op{padding:16px;max-width:1100px;margin:0 auto;color:var(--ds-text);font-variant-numeric:tabular-nums}' +
    '.op .card{background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:14px;padding:16px;margin-top:12px}.op h3{font-size:1rem;margin:0 0 2px}.op .sub{font-size:0.75rem;color:var(--ds-muted);margin-bottom:10px}' +
    '.op .g4{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}.op .g2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}' +
    '.op .kpi .l{font-size:0.75rem;font-weight:600;color:var(--ds-muted)}.op .kpi .v{font-size:2rem;font-weight:800;line-height:1.15;margin:4px 0}.op .st{font-size:0.75rem;font-weight:700}' +
    '.op .good{color:#0b7a35}.op .warn{color:#b25e00}.op .bad{color:#c4281c}.op ul{list-style:none;padding:0;margin:0}.op li{padding:6px 0;border-top:1px solid var(--ds-border);font-size:0.875rem}.op li:first-child{border:0}' +
    '.op svg{width:100%;height:auto;display:block}.op .bar{display:flex;gap:2px;height:30px;margin:4px 0 12px}.op .bar span{display:flex;align-items:center;justify-content:center;font-size:0.75rem;font-weight:700;color:#101828;min-width:3px;overflow:hidden}' +
    '.op .leg{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:0.75rem;color:var(--ds-muted)}.op .leg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px}' +
    '.op .tw{overflow-x:auto}.op table{width:100%;border-collapse:collapse;font-size:0.875rem}.op th,.op td{padding:8px;border-bottom:1px solid var(--ds-border);text-align:right;white-space:nowrap}.op th{font-size:0.75rem;color:var(--ds-muted)}.op th:first-child,.op td:first-child{text-align:left}' +
    '.op .meter{display:inline-block;width:110px;height:8px;border-radius:4px;background:var(--ds-border);position:relative;vertical-align:middle;margin-right:8px}.op .meter i{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:#0f6b3f}.op .meter b{position:absolute;top:-3px;width:2px;height:14px;background:var(--ds-text)}' +
    '.op details summary{cursor:pointer;font-weight:700}.op .flag{background:#fdecea;border:1px solid #c4281c;color:#8f1d14;border-radius:10px;padding:10px 12px;font-size:0.875rem;margin-bottom:8px}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function p(v) { return v == null ? '—' : Number(v).toFixed(1) + '%'; }
  function day(iso) { return new Date(iso + 'T12:00:00+05:30').toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }); }
  function clock(iso) { return new Date(iso).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }); }
  function head(x, asOf) { return x.now ? 'Now' : ({ 12: '12 PM', 14: '2 PM', 17: '5 PM', 18: '6 PM' })[x.slot] || clock(asOf); }
  function table(cols, rows) { return '<div class="tw"><table><tr>' + cols.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</table></div>'; }
  function dur(m) { return m == null ? '—' : m < 60 ? m + ' min' : (Math.round(m / 6) / 10) + ' h'; }

  function chart(d) {
    var n = d.points.length, x = function (i) { return n === 1 ? 220 : 60 + i * (320 / (n - 1)); }, y = function (v) { return 180 - (v || 0) * 1.6; };
    var line = function (key, colour, up) {
      if (!d.points.some(function (q) { return q[key].orders; })) return '';
      return '<polyline fill="none" stroke="' + colour + '" stroke-width="2.5" points="' + d.points.map(function (q, i) { return x(i) + ',' + y(q[key].confirm_pct); }).join(' ') + '"/>' +
        d.points.map(function (q, i) { var v = q[key].confirm_pct; return '<circle cx="' + x(i) + '" cy="' + y(v) + '" r="5" fill="' + colour + '" stroke="#fff" stroke-width="2"/><text x="' + x(i) + '" y="' + (y(v) + (up ? -10 : 19)) + '" font-size="11" font-weight="700" text-anchor="middle" fill="currentColor">' + p(v) + '</text>'; }).join('');
    };
    return '<svg viewBox="0 0 420 210" role="img" aria-label="Confirmed percentage through the day"><g stroke="currentColor" stroke-opacity=".12"><path d="M34 180H405M34 140H405M34 100H405M34 60H405M34 20H405"/></g>' +
      '<g font-size="10" text-anchor="end" fill="currentColor" fill-opacity=".6">' + [0, 25, 50, 75, 100].map(function (v) { return '<text x="28" y="' + (y(v) + 3) + '">' + v + '</text>'; }).join('') + '</g>' +
      '<path d="M34 ' + y(d.goal_pct) + 'H405" stroke="currentColor" stroke-dasharray="5 4"/>' + line('fresh', '#257de0', false) + line('old', '#f47230', false) +
      '<g font-size="11" text-anchor="middle" fill="currentColor" fill-opacity=".65">' + d.points.map(function (q, i) { return '<text x="' + x(i) + '" y="202">' + head(q, d.as_of) + '</text>'; }).join('') + '</g></svg>';
  }
  function who(title, c) {
    return '<b>' + title + ': ' + c.confirmed + '</b><div class="bar">' + SRC.map(function (s) { var v = c.by_source[s[0]]; return v ? '<span style="flex:' + v + ';background:' + s[2] + '" title="' + s[1] + ' ' + v + '">' + v + '</span>' : ''; }).join('') + '</div>';
  }

  function render(el, d) {
    var now = d.points[d.points.length - 1], f = now.fresh, o = now.old;
    var pending = d.ageing.reduce(function (s, a) { return s + a.pending; }, 0);
    var waiting = d.callbacks.reduce(function (s, c) { return s + c.waiting; }, 0), asked = d.callbacks.reduce(function (s, c) { return s + c.asked; }, 0), quick = d.callbacks.reduce(function (s, c) { return s + c.within_60; }, 0);
    var quickPct = asked ? quick / asked * 100 : null;
    var done = d.goal.filter(function (g) { return g.days_left === 0; })[0] || d.goal[d.goal.length - 1];
    var need = f.orders ? Math.max(0, Math.ceil(f.orders * d.goal_pct / 100) - f.confirmed) : 0;
    var worst = d.ageing.slice().sort(function (a, b) { return b.pending - a.pending; })[0];

    var lines = [
      '<span class="st ' + (need ? 'warn' : 'good') + '">Today\'s orders:</span> ' + f.confirmed + ' of ' + f.orders + ' confirmed (' + p(f.confirm_pct) + '). ' + (need ? need + ' more would make ' + d.goal_pct + '%.' : 'At the goal.'),
      '<span class="st bad">Open orders:</span> ' + pending + ' still pending, most of them from ' + esc(worst.label.toLowerCase()) + ' (' + worst.pending + ').',
      '<span class="st ' + (waiting ? 'bad' : 'good') + '">Callbacks:</span> ' + (asked ? quick + ' of ' + asked + ' customers who asked were called within an hour; ' + waiting + ' still waiting.' : 'nobody asked for one in the last 7 days.')
    ];
    var actions = [];
    if (waiting) actions.push(['Call the customers waiting for a callback', waiting, 'Call centre', 'bad', 'High']);
    d.ageing.slice().reverse().forEach(function (a) { if (a.pending) actions.push(['Call pending orders from ' + a.label.toLowerCase(), a.pending, 'Call centre, Aman', /^4/.test(a.label) ? 'bad' : 'warn', /^4/.test(a.label) ? 'High' : 'Medium']); });
    var unreach = d.goal.reduce(function (s, g) { return s + g.unreachable; }, 0);
    if (unreach) actions.push(['Check numbers that cannot be reached', unreach, 'Call centre', 'warn', 'Medium']);

    var kpi = function (label, value, note, tone) { return '<div class="card kpi"><div class="l">' + label + '</div><div class="v">' + value + '</div><div class="st ' + tone + '">' + note + '</div></div>'; };
    var rows = [['Orders', 'orders'], ['Calls made', 'attempts'], ['Orders called', 'tried'], ['Orders connected', 'connected'], ['Connected % of called', 'connectivity_pct'], ['Confirmed', 'confirmed'], ['Confirmed %', 'confirm_pct'], ['Cancelled', 'cancelled'], ['Unreachable', 'unreachable'], ['Pending', 'pending'], ['4-attempt discipline', 'discipline_pct']];
    var detail = ['fresh', 'old'].map(function (k) {
      return '<div class="sub" style="margin-top:10px">' + (k === 'fresh' ? "Today's orders" : 'Older orders, up to 7 days, open when the day began') + '</div>' +
        table([''].concat(d.points.map(function (q) { return head(q, d.as_of); })), rows.map(function (r) { return [r[0]].concat(d.points.map(function (q) { var v = q[k][r[1]]; return /pct/.test(r[1]) ? p(v) : v; })); }));
    }).join('');

    el.innerHTML = '<div class="op">' +
      (d.audit.ok ? '' : '<div class="flag">Integrity check failed. Do not rely on these numbers yet: ' + d.audit.failures.slice(0, 4).map(function (x) { return esc(x.check + ' (' + x.where + '): ' + x.detail); }).join('; ') + '</div>') +
      '<div class="card"><h3>Summary</h3><div class="sub">' + day(d.date) + ', as at ' + clock(d.as_of) + (d.audit.ok ? ' · all integrity checks passed' : '') + '</div><ul><li>' + lines.join('</li><li>') + '</li></ul></div>' +
      '<div class="g4">' + kpi("Today's orders confirmed", p(f.confirm_pct), need ? need + ' short of ' + d.goal_pct + '%' : 'At the goal', need ? 'warn' : 'good') +
      kpi('Orders from ' + day(done.date) + ' (7 days done)', p(done.pct), done.need ? done.need + ' short of ' + d.goal_pct + '%' : 'Goal met', done.need ? 'bad' : 'good') +
      kpi('Still pending, last 7 days', pending, o.pending + ' of them older orders', pending ? 'warn' : 'good') +
      kpi('Callbacks made within 1 hour', p(quickPct), waiting + ' waiting now', waiting ? 'bad' : 'good') + '</div>' +
      '<div class="g2"><div class="card"><h3>Confirmed % through the day</h3><div class="sub">Dashed line is the ' + d.goal_pct + '% goal</div>' + chart(d) + '<div class="leg"><span><i style="background:#257de0"></i>Today\'s orders</span><span><i style="background:#f47230"></i>Older orders</span></div></div>' +
      '<div class="card"><h3>Who confirmed</h3><div class="sub">Each order is credited to one source only</div>' + who("Today's orders", f) + who('Older orders', o) + '<div class="leg">' + SRC.map(function (s) { return '<span><i style="background:' + s[2] + '"></i>' + s[1] + '</span>'; }).join('') + '</div></div></div>' +
      (d.compare ? '<div class="card"><h3>Compared with yesterday and last week</h3><div class="sub">All teams, each day up to this time</div>' + table([''].concat(d.compare.map(function (c) { return c.label; })), [['Fresh orders', 'fresh_orders'], ['Fresh confirmed %', 'fresh_confirmed_pct'], ['Old confirmed %', 'old_confirmed_pct'], ['Calls made', 'attempts'], ['Orders connected', 'connected'], ['Orders confirmed', 'confirmed']].map(function (r) { return [r[0]].concat(d.compare.map(function (c) { return /pct/.test(r[1]) ? p(c[r[1]]) : c[r[1]]; })); })) + '</div>' : '') +
      '<div class="card"><h3>What to do now</h3><div class="sub">Counts can overlap: a customer waiting for a callback is also a pending order</div>' + (actions.length ? table(['Action', 'Orders', 'Who', 'Priority'], actions.map(function (a) { return [a[0], a[1], a[2], '<span class="st ' + a[3] + '">&#9679; ' + a[4] + '</span>']; })) : '<div class="st good">Nothing waiting.</div>') + '</div>' +
      '<div class="card"><h3>7-day goal by order date</h3><div class="sub">Share of each day\'s COD orders confirmed within 7 days. The mark is ' + d.goal_pct + '%</div>' +
      table(['Order date', 'Orders', 'Confirmed', 'Progress', 'Needed for ' + d.goal_pct + '%', 'Still pending', 'Days left'], d.goal.map(function (g) {
        return [day(g.date), g.orders, g.confirmed, '<span class="meter"><i style="width:' + (g.pct || 0) + '%"></i><b style="left:' + d.goal_pct + '%"></b></span>' + p(g.pct), g.need, g.pending, g.days_left || 'done'];
      })) + '</div>' +
      '<div class="g2"><div class="card"><h3>How old the pending orders are</h3><div class="sub">By order date</div>' + table(['Age', 'Pending', 'Never called'], d.ageing.map(function (a) { return [a.label, a.pending, a.never_called]; })) + '</div>' +
      '<div class="card"><h3>Callback speed, last 7 days</h3><div class="sub">From the customer\'s request to the first call</div>' + table(['Asked on', 'Asked', 'Called', 'Within 1 h', 'Typical wait', 'Waiting'], d.callbacks.map(function (c) { return [c.source, c.asked, c.called, p(c.within_60_pct), dur(c.median_minutes), c.waiting]; })) +
      d.callbacks.filter(function (c) { return c.waiting_list.length; }).map(function (c) { return '<div class="sub" style="margin-top:10px">Longest waiting on ' + c.source + ': ' + c.waiting_list.slice(0, 8).map(function (w) { return esc(w.order_name) + ' (' + w.hours + ' h)'; }).join(', ') + '</div>'; }).join('') + '</div></div>' +
      '<div class="card"><details><summary>Full detail by checkpoint</summary>' + detail + '</details></div></div>';
  }

  function mount(el, opt) {
    var busy = false;
    function load() {
      if (busy) return; busy = true;
      if (!el.firstChild) el.innerHTML = '<div class="op">Loading the report...</div>';
      fetch('/api/admin/ops-report', { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) { render(el, d); })
        .catch(function (e) { el.innerHTML = '<div class="op"><div class="flag">Could not load the report: ' + esc(e.message) + '</div></div>'; })
        .then(function () { busy = false; });
    }
    var tab = document.querySelector(opt.tab);
    if (tab) tab.addEventListener('click', load);
    setInterval(function () { if (el.offsetParent && !el.querySelector('details[open]')) load(); }, 120000);
  }
  window.OpsReportUI = { mount: mount, render: render };
})();
