/* A calling team's screen. Caller view = 3 blocks (what to call, the target, my numbers); team lead view = 5 blocks. Detail tables open in a drawer.
   Data: /api/cc/my-work (lib/myWork.js). MyWorkUI.mount(el, { tab, team, admin }) */
(function () {
  var M = window.MNC, p = M.p, card = M.card, table = M.table, tile = M.tile;
  var LISTS = [['flownow', 'flowTabNow', 'Call now'], ['flowback', 'flowTabBack', 'Retry queue'], ['fresh', null, 'Leads to call'], ['callbacks', null, 'Callbacks waiting']];
  function count(id) { var e = document.getElementById(id); return e ? (parseInt(e.textContent, 10) || 0) : 0; }
  function shown(id) { var e = document.getElementById(id); return !!e && e.style.display !== 'none'; }
  var TONE = { P1: 'bad', P2: 'warn', NEW: 'good', P3: '', DONE: '', AGED: '', LATER: '' };

  function main(d) {
    var n = d.max_calls;
    return [['Calling'], ['Orders', 'orders', 'key'], ['Uncalled Orders (no human call yet)', 'uncalled', 'sub2'], ['Zero-Touch Orders (no channel)', 'zero_touch', 'sub2'], ['Orders called today', 'called'], ['Calls made today', 'attempts'], ['Right-Party Contact (orders)', 'connected'], ['Right-Party Contact (RPC) %', 'rpc_pct', '', true], ['True Dial Connectivity %', 'dial_pct', '', true], [n + '-Attempt Compliance %', 'compliance_pct', '', true],
      ['Where they stand'], ['Confirmed by the team', 'confirmed', 'key'], ['Customer confirmed after your call', 'customer'], ['Net Conversion %', 'total_confirmed_pct', 'key', true], ['of which by the team', 'confirmed_pct', 'sub2', true], ['Yield / 100 Dials', 'yield_100'], ['Cancelled', 'cancelled'], ['Could not be reached', 'unreachable'],
      ['Still pending', 'left', 'key'], ['not called today', 'left_not_called', 'sub2'], ['called once', 'left_once', 'sub2'], ['called twice', 'left_twice', 'sub2'], ['called 3 times or more', 'left_more', 'sub2'],
      ['Time'], ['Speed-to-Lead (median to 1st call)', 'stl_min', '', false, M.dur], ['Time-to-Confirm (median)', 'ttc_min', '', false, M.dur]];
  }
  var BLOCK = [['Fresh orders called', 'fresh_orders'], ['Old orders called', 'old_orders'], ['Calls to fresh', 'fresh_dials'], ['Calls to old', 'old_dials'], ['All calls', 'dials', 'key'], ['Calls that connected', 'connected_dials'], ['True Dial Connectivity %', 'connect_pct', 'sub2', true], ['Confirmed by the team', 'confirmed', 'key']];
  var COMPARE = [['Fresh orders', 'fresh_orders'], ['Fresh called %', 'fresh_called_pct', '', true], ['Fresh Net Conversion %', 'fresh_confirmed_pct', 'key', true], ['Orders called', 'called'], ['Calls made', 'attempts'], ['RPC %', 'connect_pct', '', true], ['Confirmed by the team', 'confirmed', 'key']];

  function todo(d) {
    var f = d.today, o = d.older, out = [], q = {};
    d.queue.forEach(function (r) { q[r.key] = r; });
    if (q.P1.orders) out.push('Call back <b>' + q.P1.orders + '</b> customers who are waiting' + (q.P1.red ? ', <b>' + q.P1.red + '</b> of them over 15 minutes' : '') + '.');
    if (f.left_not_called) out.push('Call the <b>' + f.left_not_called + '</b> fresh orders nobody has called today.');
    if (f.left_once) out.push('Make the second call to <b>' + f.left_once + '</b> fresh orders.');
    if (o.left_not_called) out.push('Call the <b>' + o.left_not_called + '</b> old orders not called today.');
    var first = d.attempts[0], late = d.attempts[3];
    if (late.dials >= 20 && first.dials >= 20 && late.connect_pct < first.connect_pct / 3) out.push('A 4th or later call connects <b>' + p(late.connect_pct) + '</b> of the time, a 1st call <b>' + p(first.connect_pct) + '</b>. Finish first and second calls before repeating.');
    var top = d.hours.filter(function (h) { return h.dials >= 20; }).sort(function (a, b) { return b.connect_pct - a.connect_pct; });
    if (top.length > 1) out.push('Best hour in the last 7 days: <b>' + M.hour(top[0].hour) + '</b> (' + p(top[0].connect_pct) + '), weakest <b>' + M.hour(top[top.length - 1].hour) + '</b> (' + p(top[top.length - 1].connect_pct) + ').');
    return out;
  }

  function targetCard(d) {
    var f = d.today, t = d.target;
    if (d.quota) return card('Today\'s ' + d.quota + ' leads', '', '<div class="big">' + d.now.called + ' called</div><div class="meter"><i style="width:' + Math.min(100, d.now.called / d.quota * 100) + '%"></i></div><div>' + d.now.connected + ' reached, ' + d.now.confirmed + ' confirmed by you.</div>');
    return card('Target: ' + t.goal_pct.toFixed(1) + '% of fresh orders confirmed', '',
      '<div class="big">' + p(f.total_confirmed_pct) + '</div><div class="meter"><i style="width:' + (f.total_confirmed_pct || 0) + '%"></i><b style="left:' + t.goal_pct + '%"></b></div>' +
      '<div>' + f.total_confirmed + ' of ' + f.orders + ' confirmed. ' + (t.need ? '<b>' + t.need + ' more</b> needed, ' + t.pending + ' still pending.' : '<b>Target reached.</b>') + '</div>');
  }
  function queuePills(d) { return '<div class="pills">' + M.cutoffPill() + d.queue.filter(function (r) { return r.orders; }).map(function (r) { return M.pill(TONE[r.key], r.label + ': ' + r.orders + (r.red ? ' (' + r.red + ' over 15m)' : '')); }).join('') + '</div>'; }
  var more = function (label) { return '<div class="go" style="margin-top:14px"><button type="button" class="btn2" data-drill>' + label + '</button></div>'; };

  function detail(d) {
    return card('Fresh and old orders', 'Fresh: placed today. Old: placed earlier and still open this morning.', table([{ head: 'Fresh', data: d.today }, { head: 'Old', data: d.older }, { head: 'Total', data: d.now }], main(d))) +
      card('Compared with yesterday and last week', 'Each day up to this time', table(d.compare.map(function (c) { return { head: c.label, data: c.data }; }), COMPARE)) +
      card('By time of day', '', table(d.blocks.map(function (b) { return { head: b.label, data: b.data }; }), BLOCK)) +
      card('Which call connects', 'Today, by which call to the order it was', table(d.attempts.map(function (a) { return { head: a.label, data: a }; }), [['Calls made', 'dials'], ['Connected', 'connected'], ['Connected %', 'connect_pct', 'key', true]])) +
      card('Best hour to call', 'Last 7 days and today', d.hours.length ? M.bars(d.hours.map(function (h) { return [M.hour(h.hour), h.connect_pct, p(h.connect_pct) + ' of ' + h.dials]; })) : '<div class="sub">No calls yet.</div>');
  }

  function render(el, d, opt) {
    if (d.blocked) { el.innerHTML = M.blocked(d); return; }
    el._data = d;
    var n = d.now, list = todo(d);
    if (opt && opt.lead) {
      el.innerHTML = targetCard(d).replace('<div class="big">', '<div class="pills">' + M.cutoffPill() + '</div><div class="big">') +
        card('Queue now', 'Open orders by tier, in the order they should be worked', '<div class="pills">' + d.queue.map(function (r) { return M.pill(r.orders ? TONE[r.key] : '', r.label + ': ' + r.orders); }).join('') + '</div>' + (list.length ? '<ol><li>' + list.join('</li><li>') + '</li></ol>' : '')) +
        card('Today, yesterday, last week', 'Each day up to this time', table(d.compare.map(function (c) { return { head: c.label, data: c.data }; }), COMPARE)) +
        card('Which attempt connects, at which hour', 'Share of calls that connected, last 7 days and today. A dot means fewer than 5 calls.', M.heatmap(d.heat)) +
        card('Callers today', 'A confirmation counts for the person who made the last call before it', (d.callers.length ? '<div class="tw"><table><tr><th>Name</th><th>Calls</th><th>Orders</th><th>Reached</th><th>RPC %</th><th>Confirmed</th></tr>' + d.callers.map(function (c) { return '<tr><td>' + M.esc(c.name) + '</td><td>' + c.dials + '</td><td>' + c.orders + '</td><td>' + c.connected + '</td><td>' + p(c.connect_pct) + '</td><td>' + c.confirmed + '</td></tr>'; }).join('') + '</table></div>' : '<div class="sub">No calls yet today.</div>') + more('Open order counts and time of day'));
      return;
    }
    el.innerHTML = '<div class="card"><h3>Next to call</h3>' + queuePills(d) + '<div class="mw-now"></div>' + (list.length ? '<div class="sub" style="margin:10px 0 0">First: ' + list[0] + '</div>' : '') + '</div>' +
      targetCard(d) +
      card('My numbers today', d.quota ? '' : 'Your team only', M.tiles([tile('Right-Party Contact', p(n.rpc_pct), n.connected + ' of ' + n.called + ' orders'), tile('True Dial Connectivity', p(n.dial_pct), n.connected_dials + ' of ' + n.attempts + ' calls'), tile('Net Conversion', p(n.total_confirmed_pct), n.total_confirmed + ' of ' + n.orders), tile('Yield / 100 Dials', M.num(n.yield_100), n.confirmed + ' confirmed by you'), tile('Speed-to-Lead', M.dur(d.today.stl_min), 'today\'s orders'), tile('Uncalled Orders', n.uncalled, n.zero_touch + ' zero-touch')]) + more('All my numbers'));
  }

  // opt.team: 'aman' on Aman's page. opt.admin: the team lead view, with a team switch and no calling lists.
  function mount(el, opt) {
    var team = opt.team || 'cc';
    el.innerHTML = '<div class="x">' + (opt.admin ? '<div class="go" style="margin-top:4px"><button type="button" class="btn2" data-team="cc">Call centre</button><button type="button" class="btn2" data-team="aman">Aman</button></div>' : '') + '<div class="mw-body">Loading...</div></div>';
    var body = el.querySelector('.mw-body');

    function lists() {
      var box = body.querySelector('.mw-now');
      if (opt.admin || !box) return;
      var flow = shown('flowTabNow');
      var use = LISTS.filter(function (l) { return team === 'aman' ? l[0] === 'fresh' || (flow && l[0] === 'flownow') : l[0] === 'callbacks' || (flow ? l[0] !== 'fresh' : l[0] === 'fresh'); });
      box.innerHTML = '<div class="go">' + use.map(function (l, i) { var c = count(l[1] ? l[1] + 'N' : l[0] === 'fresh' ? 'countFresh' : 'countCb'); return '<button type="button" class="btn2' + (i ? '' : ' main') + '" data-go="' + l[0] + '">' + l[2] + '<b>' + c + '</b></button>'; }).join('') + '</div>';
    }
    function mark() { el.querySelectorAll('[data-team]').forEach(function (b) { b.classList.toggle('main', b.getAttribute('data-team') === team); }); }
    function load() {
      mark();
      fetch('/api/cc/my-work?team=' + team, { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) { render(body, d, { lead: opt.admin }); lists(); })
        .catch(function (e) { body.innerHTML = '<div class="err">Could not load your numbers: ' + M.esc(e.message) + '</div>'; });
    }
    el.addEventListener('click', function (e) {
      var t = e.target.closest('button[data-team]'), g = e.target.closest('button[data-go]');
      if (t) { team = t.getAttribute('data-team'); body.innerHTML = 'Loading...'; load(); }
      else if (g) { var tab = document.querySelector('.tab[data-tab="' + g.getAttribute('data-go') + '"]'); if (tab) tab.click(); }
      else if (e.target.closest('[data-drill]')) M.drawer('All numbers', detail(body._data));
    });
    var tabEl = document.querySelector(opt.tab);
    if (tabEl) tabEl.addEventListener('click', load);
    setInterval(function () { if (el.offsetParent) load(); }, 60000);
    load();
  }
  window.MyWorkUI = { mount: mount, render: render };
})();