/* Checkpoint table (every login, own numbers), and for the admin the combined report and health. Data: kpi_routes.js.
   KpiUI.mount(el, { admin: false, tab: '.tab[data-tab="kpi"]' })   KpiUI.health(el, tabSelector) */
(function () {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return n == null ? '—' : Number(n).toLocaleString('en-IN'); }
  function p(v) { return v == null ? '—' : v + '%'; }
  function get(url) { return fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); }); }
  if (!document.getElementById('kpi-css')) {
    var st = document.createElement('style'); st.id = 'kpi-css';
    st.textContent = '.kp{padding:16px;max-width:1000px;color:var(--ds-ink,inherit)}.kp h3{margin:22px 0 8px;font-size:1rem}.kp .kp-tw{overflow-x:auto}' +
      '.kp table{border-collapse:collapse;width:100%;font-size:0.875rem}.kp th,.kp td{padding:8px 10px;border-bottom:1px solid var(--ds-line,#8884);text-align:right;white-space:nowrap}' +
      '.kp th:first-child,.kp td:first-child{text-align:left}.kp button{padding:8px 14px;margin:0 6px 6px 0;border:1px solid var(--ds-line,#8886);border-radius:8px;background:transparent;color:inherit;cursor:pointer}' +
      '.kp button.on{outline:2px solid var(--ds-brand,#f59e0b)}.kp .note{font-size:0.8125rem;opacity:.75;margin:6px 0}.kp .warn{border:1px solid #c2410c;border-radius:8px;padding:10px;margin:8px 0;font-weight:600}' +
      '@media (max-width:500px){.kp{padding:10px 0}.kp table{font-size:0.8125rem}.kp th,.kp td{padding:7px 5px}.kp td:first-child{white-space:normal}}';
    document.head.appendChild(st);
  }
  function table(head, rows) {
    if (!rows.length) return '<div class="note">Nothing in these dates.</div>';
    return '<div class="kp-tw"><table><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</table></div>';
  }
  var NAMES = { whatsapp: 'WhatsApp', ivr: 'IVR', call_centre: 'Call centre', aman: 'Aman', other_manual: 'Other / manual' };
  var SLOT = { 12: '12 PM', 14: '2 PM', 17: '5 PM', 18: '6 PM' };

  function checkpoints(d) {
    var rows = [['Orders', 'orders', num], ['Calls made', 'attempts', num], ['Orders called', 'tried', num], ['Orders connected', 'connected', num], ['Connected % of called', 'connectivity_pct', p],
      ['Confirmed', 'confirmed', num], ['Confirmed % of all orders', 'confirm_pct', p], ['Closed % (any channel)', 'burn_down_pct', p], ['Not touched yet', 'untouched', num], ['4-attempt discipline', 'discipline_pct', p]];
    return ['fresh', 'old'].map(function (k) {
      return '<h3>' + (k === 'fresh' ? 'Fresh: ordered in the last 24 hours' : 'Old: more than 24 hours, up to 7 days') + '</h3>' +
        table([''].concat(d.slots.map(function (s) { return SLOT[s.slot]; })), rows.map(function (r) {
          return [r[0]].concat(d.slots.map(function (s) { return s[k] ? r[2](s[k][r[1]]) : '<span class="note">not yet</span>'; }));
        }));
    }).join('') + (d.days > 1 ? '<div class="note">' + d.from + ' to ' + d.to + ', added up. An order open on several days counts once on each day.</div>' : '');
  }

  function adminExtra(a) {
    var R = a.reconciliation, w = a.whatsapp, v = a.ivr, h = '';
    if (a.heartbeat.alert) h += '<div class="warn">IVR keypress alert: ' + num(a.heartbeat.calls_2h) + ' calls in 2 hours and no key press received. Check the IVR webhook.</div>';
    h += '<h3>Who confirmed (one source per order)</h3>' + table(['Source', 'Confirmed', 'Median minutes'], Object.keys(NAMES).map(function (k) { return [NAMES[k], num(R.by_source[k]), num(a.median_minutes_to_confirm.by_source[k])]; })
      .concat([['<b>Total</b>', '<b>' + num(R.total_confirmed) + '</b>', num(a.median_minutes_to_confirm.all)]])) +
      (R.ok ? '<div class="note">Check passed: the sources add up to the total. ' + num(a.late_duplicates) + ' later confirms on the same order were recorded and not counted.</div>'
        : '<div class="warn">Check failed: ' + num(R.variance) + ' confirmed orders have no source.</div>');
    h += '<h3>Before the 2 PM cut-off</h3><div class="note">' + num(a.before_2pm.confirmed_by_2pm) + ' of ' + num(a.before_2pm.orders) + ' orders placed before 2 PM were confirmed by 2 PM (' + p(a.before_2pm.pct) + ').</div>';
    h += '<h3>Funnel (each order once per step)</h3>' + table(['Step', 'Orders', '% of COD orders'], a.funnel.map(function (f) { return [f.step, num(f.orders), p(f.pct)]; }));
    h += '<h3>Why cancelled</h3>' + table(['Reason', 'Orders'], a.cancelled_reasons.map(function (r) { return [esc(r.reason), num(r.orders)]; }));
    h += '<h3>Open and not reached</h3>' + table(['Reason', 'Orders'], a.unreached_reasons.map(function (r) { return [esc(r.reason), num(r.orders)]; }));
    h += '<h3>WhatsApp</h3>' + table(['Sent', 'Delivered', 'Read', 'Undeliverable'], [[num(w.sent), num(w.delivered) + ' (' + p(w.delivered_pct) + ')', num(w.read) + ' (' + p(w.read_pct) + ')', num(w.undeliverable)]]) +
      table(['Confirmed from message', 'Orders'], w.confirmed_by_message.map(function (m) { return ['Message ' + m.message, num(m.confirmed)]; })) +
      table(['Tapped Confirm', 'Tapped Change address', 'Tapped Cancel'], [[num(w.buttons.confirm || 0), num(w.buttons.change_address || 0), num(w.buttons.cancel || 0)]]) +
      '<div class="note">Undeliverable today and still open: ' + num(w.undeliverable_today.length) + ', of which ' + num(w.undeliverable_today.filter(function (x) { return x.late; }).length) + ' have had no IVR or call after 15 minutes.</div>' +
      table(['Order', 'Minutes', 'Followed up'], w.undeliverable_today.filter(function (x) { return x.late; }).slice(0, 30).map(function (x) { return [esc(x.order_name), num(x.minutes), 'No']; }));
    h += '<h3>IVR</h3>' + table(['Eligible', 'Dialled', 'Pressed a key', 'No key (dropped)', 'Confirmed by key 1'], [[num(v.eligible), num(v.dialled), num(v.answered), num(v.no_key), num(v.key1_confirmed)]]) +
      table(['Asked for a call (key 2 or 3)', 'Called', 'Within 60 minutes', 'Still waiting'], [[num(v.callbacks.asked), num(v.callbacks.called), num(v.callbacks.within_60_min) + ' (' + p(v.callbacks.within_60_pct) + ')', num(v.callbacks.waiting)]]);
    h += '<h3>Call 1 to 4: how often it connects</h3>' + table(['Call', 'Fresh calls', 'Connected', 'Backlog calls', 'Connected'], a.attempt_decay.map(function (x) { return [x.call, num(x.fresh.calls), p(x.fresh.connected_pct), num(x.backlog.calls), p(x.backlog.connected_pct)]; }));
    function mix(title, list, key) { return '<h3>' + title + '</h3>' + table(['', 'Orders', 'Confirmed', '%'], list.map(function (r) { return [esc(r[key]), num(r.orders), num(r.confirmed), p(r.confirm_pct)]; })); }
    h += mix('Channels that touched the order', a.channel_mix, 'mix') + mix('By message language', a.by_language, 'language') + mix('By state', a.by_state, 'state');
    h += '<h3>Hour of confirmation</h3>' + table(['Hour', 'Confirmed', ''], a.confirm_hours.map(function (x) { return [x.hour + ':00', num(x.confirmed), x.hour < 14 ? 'before 2 PM' : 'after 2 PM']; }));
    return h;
  }

  function mount(el, opts) {
    if (!el) return;
    opts = opts || {};
    var range = 'today', scope = 'all', asked = 0;
    function buttons(list, val, attr) { return list.map(function (x) { return '<button type="button" data-' + attr + '="' + x[0] + '" class="' + (x[0] === val ? 'on' : '') + '">' + x[1] + '</button>'; }).join(''); }
    function load() {
      var mine = ++asked;
      el.innerHTML = '<div class="kp"><div>' + buttons([['today', 'Today'], ['7d', '7 days'], ['30d', '30 days']], range, 'r') +
        (opts.admin ? '&nbsp; ' + buttons([['all', 'Everyone'], ['cc', 'Call centre'], ['aman', 'Aman']], scope, 's') : '') + '</div><div class="kp-a"><div class="note">Loading...</div></div><div class="kp-b"></div></div>';
      [].forEach.call(el.querySelectorAll('button[data-r]'), function (b) { b.onclick = function () { range = b.dataset.r; load(); }; });
      [].forEach.call(el.querySelectorAll('button[data-s]'), function (b) { b.onclick = function () { scope = b.dataset.s; load(); }; });
      var A = el.querySelector('.kp-a'), B = el.querySelector('.kp-b');
      function err(into) { return function (e) { if (mine === asked) into.innerHTML = '<div class="warn">Could not load: ' + esc(e.message) + '</div>'; }; }
      get('/api/cc/checkpoints?range=' + range + '&scope=' + scope).then(function (d) { if (mine === asked) A.innerHTML = checkpoints(d); }).catch(err(A));
      if (opts.admin) { B.innerHTML = '<div class="note">Loading the combined report...</div>'; get('/api/admin/kpi?range=' + range).then(function (d) { if (mine === asked) B.innerHTML = adminExtra(d); }).catch(err(B)); }
    }
    var tab = document.querySelector(opts.tab);
    if (tab) tab.addEventListener('click', load); else load();
  }

  function health(el, tabSelector) {
    if (!el) return;
    function load() {
      el.innerHTML = '<div class="kp"><div class="note">Loading...</div></div>';
      get('/api/admin/health').then(function (d) {
        var b = d.backup, hb = d.ivr_heartbeat;
        el.innerHTML = '<div class="kp"><h3>Nightly database backup</h3><div class="' + (b.ok ? 'note' : 'warn') + '">' +
          (b.known ? (b.at ? 'Last copy ' + esc(new Date(b.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })) + '. ' + num(b.copies) + ' copies stored.' + (b.ok ? '' : ' It is older than 30 hours.') : 'No backup copy found.') : 'Could not read the backup list.') + '</div>' +
          '<h3>IVR keypress webhook</h3><div class="' + (hb.alert ? 'warn' : 'note') + '">' + num(hb.calls_2h) + ' calls and ' + num(hb.presses_2h) + ' key presses in the last 2 hours. Last key press: ' +
          (hb.last_press ? esc(new Date(hb.last_press).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })) : 'none') + '.</div>' +
          '<h3>Change these passwords and keys (25 December server move)</h3>' + table(['Item', 'Done', ''], d.rotation.map(function (r) {
            return [esc(r.label), r.done_at ? esc(new Date(r.done_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' by ' + r.done_by) : 'Not done',
              '<button type="button" data-i="' + esc(r.item) + '" data-d="' + (r.done_at ? '0' : '1') + '">' + (r.done_at ? 'Undo' : 'Mark done') + '</button>'];
          })) + '</div>';
        [].forEach.call(el.querySelectorAll('button[data-i]'), function (x) {
          x.onclick = function () { fetch('/api/admin/health/rotation', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item: x.dataset.i, done: x.dataset.d === '1' }) }).then(load); };
        });
      }).catch(function (e) { el.innerHTML = '<div class="kp"><div class="warn">Could not load: ' + esc(e.message) + '</div></div>'; });
    }
    var tab = document.querySelector(tabSelector);
    if (tab) tab.addEventListener('click', load); else load();
  }

  window.KpiUI = { mount: mount, health: health };
})();
