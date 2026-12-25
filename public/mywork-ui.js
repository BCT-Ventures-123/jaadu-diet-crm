/* "My work" for the call centre: today's target, Fresh and Old side by side, what to do next, then where connectivity can rise. Data: /api/cc/my-work (lib/myWork.js).
   The "ready to call" numbers are the counts on the page's own lists, so they always match them.
   MyWorkUI.mount(el, { tab }) */
(function () {
  var LISTS = [['flownow', 'flowTabNow', 'Call now'], ['flowback', 'flowTabBack', 'Backlog'], ['fresh', null, 'Leads to call'], ['callbacks', null, 'Callbacks waiting']];
  var css = '.mw{padding:12px 16px 32px;color:var(--ds-text);max-width:860px;font-variant-numeric:tabular-nums}.mw h3{font-size:1rem;margin:0 0 2px}.mw .sub,.mw .note{font-size:0.75rem;color:var(--ds-muted);margin-bottom:8px}' +
    '.mw .card{background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:14px;padding:14px;margin-top:12px}' +
    '.mw .big{font-size:2.5rem;font-weight:800;line-height:1.1;color:var(--ds-brand)}.mw .meter{height:10px;border-radius:5px;background:var(--ds-border);position:relative;margin:10px 0}.mw .meter i{position:absolute;left:0;top:0;bottom:0;border-radius:5px;background:var(--ds-brand)}.mw .meter b{position:absolute;top:-3px;width:2px;height:16px;background:var(--ds-text)}' +
    '.mw .go{display:flex;gap:8px;flex-wrap:wrap}.mw .go button{min-height:48px;padding:8px 16px;border-radius:12px;border:1px solid var(--ds-border);background:var(--ds-surface);color:var(--ds-text);font:inherit;font-weight:700;cursor:pointer}.mw .go b{margin-left:8px;font-size:1.25rem}' +
    '.mw .tw{overflow-x:auto}.mw table{width:100%;border-collapse:collapse;font-size:0.875rem}.mw th,.mw td{padding:8px 6px;border-bottom:1px solid var(--ds-border);text-align:right;white-space:nowrap}.mw th{font-size:0.75rem;color:var(--ds-muted)}.mw th:first-child,.mw td:first-child{text-align:left;white-space:normal}' +
    '.mw tr.key td{font-weight:800}.mw tr.sub2 td{color:var(--ds-muted)}.mw tr.sub2 td:first-child{padding-left:18px}.mw tr.head td{font-size:0.75rem;font-weight:700;color:var(--ds-muted);text-transform:uppercase;padding-top:14px}' +
    '.mw ol{margin:6px 0 0;padding-left:20px;font-size:0.875rem}.mw li{padding:4px 0}.mw .hr{display:grid;grid-template-columns:64px 1fr 120px;gap:8px;align-items:center;font-size:0.8125rem;padding:3px 0}.mw .hr .t{height:12px;border-radius:4px;background:var(--ds-border);overflow:hidden}.mw .hr .t i{display:block;height:100%;background:var(--ds-brand)}.mw .hr .n{text-align:right;color:var(--ds-muted)}' +
    '.mw .err{color:var(--ds-danger);font-size:0.875rem}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function count(id) { var e = document.getElementById(id); return e ? (parseInt(e.textContent, 10) || 0) : 0; }
  function shown(id) { var e = document.getElementById(id); return !!e && e.style.display !== 'none'; }
  function p(v) { return v == null ? '—' : v.toFixed(1) + '%'; }
  function hour(h) { return (h % 12 || 12) + (h < 12 ? ' AM' : ' PM'); }
  function card(title, sub, body) { return '<div class="card"><h3>' + title + '</h3>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + body + '</div>'; }
  // rows: [label, key, class, isPercent]; a row with no key is a section heading
  function table(cols, rows) {
    return '<div class="tw"><table><tr><th></th>' + cols.map(function (c) { return '<th>' + c.head + '</th>'; }).join('') + '</tr>' + rows.map(function (r) {
      if (!r[1]) return '<tr class="head"><td colspan="' + (cols.length + 1) + '">' + r[0] + '</td></tr>';
      return '<tr' + (r[2] ? ' class="' + r[2] + '"' : '') + '><td>' + r[0] + '</td>' + cols.map(function (c) { var v = c.data ? c.data[r[1]] : null; return '<td>' + (r[3] ? p(v) : v == null ? '—' : v) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</table></div>';
  }

  var MAIN = [['Calling'], ['Orders', 'orders', 'key'], ['Orders called', 'called'], ['Called %', 'called_pct', 'sub2', true], ['Calls made', 'attempts'], ['Connected', 'connected'], ['Connected % of called', 'connect_pct', 'sub2', true],
    ['Where they stand'], ['Confirmed by you', 'confirmed', 'key'], ['Your confirmations % of connected', 'conversion_pct', 'sub2', true], ['Customer confirmed after your call', 'customer'], ['Total confirmed %', 'total_confirmed_pct', 'key', true], ['Cancelled', 'cancelled'], ['Could not be reached', 'unreachable'],
    ['Still pending', 'left', 'key'], ['not called today', 'left_not_called', 'sub2'], ['called once', 'left_once', 'sub2'], ['called twice', 'left_twice', 'sub2'], ['called 3 times or more', 'left_more', 'sub2']];
  var BLOCK = [['Fresh orders called', 'fresh_orders'], ['Old orders called', 'old_orders'], ['Calls to fresh', 'fresh_dials'], ['Calls to old', 'old_dials'], ['All calls', 'dials', 'key'], ['Calls that connected', 'connected_dials'], ['Connected % of calls', 'connect_pct', 'sub2', true], ['Confirmed by you', 'confirmed', 'key']];

  function best(hours) { return hours.filter(function (h) { return h.dials >= 20; }).sort(function (a, b) { return b.connect_pct - a.connect_pct; }); }

  function todo(d) {
    var f = d.today, o = d.older, out = [], top = best(d.hours);
    if (f.left_not_called) out.push('Call the <b>' + f.left_not_called + '</b> fresh orders nobody has called today.');
    if (f.left_once) out.push('Make the second call to <b>' + f.left_once + '</b> fresh orders.');
    if (o.left_not_called) out.push('Call the <b>' + o.left_not_called + '</b> old orders not called today.');
    if (f.left_twice + f.left_more + o.left_once + o.left_twice + o.left_more) out.push('Try again, at a different hour: <b>' + (f.left_twice + f.left_more + o.left_once + o.left_twice + o.left_more) + '</b> orders already called today and still pending.');
    var first = d.attempts[0], late = d.attempts[3];
    if (late.dials >= 20 && first.dials >= 20 && late.connect_pct < first.connect_pct / 3) out.push('A 4th or later call connects <b>' + p(late.connect_pct) + '</b> of the time, a 1st call <b>' + p(first.connect_pct) + '</b>. Make all first and second calls before repeating further.');
    if (top.length > 1) out.push('Best hour in the last 7 days was <b>' + hour(top[0].hour) + '</b> (' + p(top[0].connect_pct) + ' connected), weakest <b>' + hour(top[top.length - 1].hour) + '</b> (' + p(top[top.length - 1].connect_pct) + '). Plan old orders for the best hours.');
    return out.length ? '<ol><li>' + out.join('</li><li>') + '</li></ol>' : '<div class="sub">Nothing pending.</div>';
  }

  var COMPARE = [['Fresh orders', 'fresh_orders'], ['Fresh called %', 'fresh_called_pct', '', true], ['Fresh confirmed %', 'fresh_confirmed_pct', 'key', true], ['Orders called', 'called'], ['Calls made', 'attempts'], ['Connected % of called', 'connect_pct', '', true], ['Confirmed by the team', 'confirmed', 'key']];

  function render(el, d) {
    var f = d.today, t = d.target;
    var head = d.quota ? card('Today\'s ' + d.quota + ' leads', '', '<div class="big">' + d.now.called + ' called</div><div class="meter"><i style="width:' + Math.min(100, d.now.called / d.quota * 100) + '%"></i></div><div>' + d.now.connected + ' connected, ' + d.now.confirmed + ' confirmed by you.</div>') : card('Today\'s target: ' + t.goal_pct + '% of fresh orders confirmed', '',
      '<div class="big">' + p(f.total_confirmed_pct) + '</div><div class="meter"><i style="width:' + (f.total_confirmed_pct || 0) + '%"></i><b style="left:' + t.goal_pct + '%"></b></div>' +
      '<div>' + f.total_confirmed + ' of ' + f.orders + ' confirmed. ' + (t.need ? '<b>' + t.need + ' more</b> needed, ' + t.pending + ' still pending.' + (!t.calls ? '' : t.calls <= t.pending ? ' At today\'s rate that is about <b>' + t.calls + ' more orders</b> to call.' : ' At today\'s rate that needs about ' + t.calls + ' orders, more than are pending, so call every one.') : '<b>Target reached.</b>') + '</div>');
    var hours = d.hours.map(function (h) { return '<div class="hr"><span>' + hour(h.hour) + '</span><span class="t"><i style="width:' + (h.connect_pct || 0) + '%"></i></span><span class="n">' + p(h.connect_pct) + ' of ' + h.dials + '</span></div>'; }).join('');
    el.innerHTML = head +
      card('Fresh and old orders', 'Fresh: placed today. Old: placed earlier and still open this morning.', table([{ head: 'Fresh', data: f }, { head: 'Old', data: d.older }, { head: 'Total', data: d.now }], MAIN) +
        '<div class="note">Your team only. Orders that customers closed before you called them are not counted.</div>') +
      card('What to do next', '', todo(d)) +
      card('Compared with yesterday and last week', 'Each day up to this time', table(d.compare.map(function (c) { return { head: c.label, data: c.data }; }), COMPARE)) +
      card('By time of day', 'What was done in each part of today', table(d.blocks.map(function (b) { return { head: b.label, data: b.data }; }), BLOCK)) +
      card('Which call connects', 'Today\'s calls by which call to that order it was', table(d.attempts.map(function (a) { return { head: a.label, data: a }; }),[['Calls made', 'dials'], ['Connected', 'connected'], ['Connected %', 'connect_pct', 'key', true]])) +
      card('Best time to call', 'Share of calls that connected, last 7 days and today', hours || '<div class="sub">No calls yet.</div>') +
      card('Callers today', 'A confirmation counts for the person who made the last call before it', d.callers.length ? '<div class="tw"><table><tr><th>Name</th><th>Calls</th><th>Orders</th><th>Connected</th><th>Connected %</th><th>Confirmed</th></tr>' +
        d.callers.map(function (c) { return '<tr><td>' + esc(c.name) + '</td><td>' + c.dials + '</td><td>' + c.orders + '</td><td>' + c.connected + '</td><td>' + p(c.connect_pct) + '</td><td>' + c.confirmed + '</td></tr>'; }).join('') + '</table></div>' : '<div class="sub">No calls yet today.</div>');
  }

  // opt.team: 'aman' on Aman's page. opt.admin: the admin picks which team to look at; there are no calling lists to show.
  function mount(el, opt) {
    var team = opt.team || 'cc';
    el.innerHTML = '<div class="mw">' + (opt.admin ? '<div class="go" style="margin-top:12px"><button type="button" data-team="cc">Call centre</button><button type="button" data-team="aman">Aman</button></div>' : '') + '<div class="mw-now"></div><div class="mw-body">Loading...</div></div>';
    var now = el.querySelector('.mw-now'), body = el.querySelector('.mw-body');
    if (opt.admin) el.querySelector('.go').addEventListener('click', function (e) { var b = e.target.closest('button[data-team]'); if (b) { team = b.getAttribute('data-team'); body.innerHTML = 'Loading...'; load(); } });

    function left() {
      if (opt.admin) return;
      var flow = shown('flowTabNow');
      var lists = LISTS.filter(function (l) { return team === 'aman' ? l[0] === 'fresh' || (flow && l[0] === 'flownow') : l[0] === 'callbacks' || (flow ? l[0] !== 'fresh' : l[0] === 'fresh'); });
      var n = lists.map(function (l) { return count(l[1] ? l[1] + 'N' : l[0] === 'fresh' ? 'countFresh' : 'countCb'); });
      var total = lists.reduce(function (s, l, i) { return s + (l[0] === 'callbacks' ? 0 : n[i]); }, 0);
      now.innerHTML = card(total + ' orders ready to call now', '', '<div class="go">' + lists.map(function (l, i) { return '<button type="button" data-go="' + l[0] + '">' + l[2] + '<b>' + n[i] + '</b></button>'; }).join('') + '</div>');
    }
    function load() {
      left();
      fetch('/api/cc/my-work?team=' + team, { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) { render(body, d); })
        .catch(function (e) { body.innerHTML = '<div class="err">Could not load your numbers: ' + esc(e.message) + '</div>'; });
    }
    now.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-go]'), t = b && document.querySelector('.tab[data-tab="' + b.getAttribute('data-go') + '"]');
      if (t) t.click();
    });
    var tab = document.querySelector(opt.tab);
    if (tab) tab.addEventListener('click', load);
    setInterval(function () { if (el.offsetParent) load(); }, 60000);
    load();
  }
  window.MyWorkUI = { mount: mount, render: render };
})();
