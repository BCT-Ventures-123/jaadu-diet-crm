/* Call-centre fast flow screens, shared by cc-crm.html and aman-crm.html (rules: lib/ccFlow.js).
   Adds two tabs: "Call now" (new orders with their order time, the next call and a live countdown) and "Call centre backlog" (everything still open after 2 calls, the next day, or the 6:30 PM sweep).
   Nothing is shown while the flow is off or outside its dates. The phone link records the dial before it rings, so the admin report knows when each call started. */
(function () {
  var AMAN = /aman/i.test(location.pathname), TZ = 'Asia/Kolkata', STATE = null, TIMER = null, MANUAL = false, AUTOSWITCHED = false, DAY = '';   // DAY: order date picked on Aman's By date tab
  function dayKey(d) { return new Date(d.order_at || d.created_at).toLocaleDateString('en-CA', { timeZone: TZ }); }
  function dayName(k) { return new Date(k + 'T12:00:00+05:30').toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' }); }
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hm(s) { return s ? new Date(s).toLocaleTimeString('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true }) : '—'; }
  function fmt(s) { return window.CRMX ? CRMX.fmtDate(s) : new Date(s).toLocaleString('en-IN'); }
  function clock(ms) { var a = Math.abs(Math.round(ms / 1000)), m = Math.floor(a / 60), s = a % 60; return m + ':' + (s < 10 ? '0' : '') + s; }
  function api(path, body) {
    var opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    return fetch(path, opt).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || ('Error ' + r.status)); return d; }); });
  }

  var css = '.fw-banner{margin:0 24px 12px;padding:10px 14px;border-radius:10px;font-size:0.875rem;font-weight:700;border:1px solid var(--ds-brand);background:rgba(99,102,241,.14);color:var(--ds-text)}' +
    '.fw-steps{margin:0 24px 10px;font-size:0.75rem;color:var(--ds-muted)}' +
    '.fw-cd{display:inline-block;min-width:74px;text-align:center;border-radius:8px;padding:4px 9px;font-weight:800;font-variant-numeric:tabular-nums;background:rgba(16,185,129,.16);color:var(--ds-brand)}' +
    '.fw-cd.soon{background:rgba(245,158,11,.2);color:var(--ds-warn-ink)}.fw-cd.late{background:rgba(239,68,68,.2);color:var(--ds-danger)}' +
    '.fw-step{display:inline-block;border-radius:6px;padding:2px 8px;font-size:0.75rem;font-weight:800;background:var(--ds-brand);color:#04170f}' +
    '.fw-why{display:inline-block;border-radius:6px;padding:2px 8px;font-size:0.75rem;font-weight:700;background:var(--ds-surface-2);color:var(--ds-muted);border:1px solid var(--ds-border)}' +
    '.fw-lock{font-size:0.75rem;color:var(--ds-warn-ink);font-weight:700}' +
    '.fw-day{font-size:0.75rem;font-weight:700;color:var(--ds-muted);display:inline-flex;align-items:center;gap:6px;margin-left:auto}.fw-day select{min-height:36px;padding:4px 8px;border-radius:8px;border:1px solid var(--ds-border);background:var(--ds-surface-2);color:var(--ds-text);font:inherit;font-size:0.875rem}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function build() {
    var bar = document.querySelector('.tabs-bar');
    if (!bar || $('flowTabNow')) return !!$('flowTabNow');
    var first = bar.querySelector('.tab');
    function tab(key, label, id) {
      var t = document.createElement('div'); t.className = 'tab'; t.id = id; t.setAttribute('data-tab', key); t.style.display = 'none';
      t.innerHTML = label + ' <span class="count" id="' + id + 'N">0</span>';
      bar.insertBefore(t, first); return t;
    }
    var tNow = tab('flownow', 'Call now', 'flowTabNow'), tBack = tab('flowback', 'Retry queue', 'flowTabBack');       // Call now first, the backlog second, then the page's own tabs
    var anchor = document.querySelector('.tab-content');
    function pane(key, inner) { var d = document.createElement('div'); d.className = 'tab-content'; d.id = 'tab-' + key; d.innerHTML = inner; anchor.parentNode.insertBefore(d, anchor); }
    var head = '<thead><tr><th>Order time</th><th>Order</th><th>Customer</th><th>Phone</th><th>Next</th><th>Timer</th><th>Calls</th><th>Amount</th><th>Address</th><th>Actions</th></tr></thead>';
    pane('flownow', '<div id="flowBanner"></div><div class="fw-steps" id="flowSteps"></div><div class="toolbar"><span class="toolbar-info" id="flowNowInfo">Loading…</span><button class="btn-refresh" onclick="FlowUI.refresh()">Refresh</button></div>' +
      '<div class="table-wrap"><table>' + head + '<tbody id="flowNowBody"></tbody></table></div>');
    pane('flowback', '<div id="flowBanner2"></div><div class="toolbar"><span class="toolbar-info" id="flowBackInfo">Loading…</span><button class="btn-refresh" onclick="FlowUI.refresh()">Refresh</button></div>' +
      '<div class="table-wrap"><table>' + head.replace('<th>Next</th><th>Timer</th>', '<th>Why here</th><th>Callback</th>') + '<tbody id="flowBackBody"></tbody></table></div>');
    var mine = [tNow, tBack];
    if (AMAN) {
      mine.push(tab('flowday', 'By date', 'flowTabDay'));
      pane('flowday', '<div class="toolbar"><span class="toolbar-info" id="flowDayInfo">Loading…</span><label class="fw-day">Order date <select id="flowDaySel"></select></label><button class="btn-refresh" onclick="FlowUI.refresh()">Refresh</button></div>' +
        '<div class="table-wrap"><table>' + head.replace('<th>Next</th><th>Timer</th>', '<th>Last call</th><th>Callback</th>') + '<tbody id="flowDayBody"></tbody></table></div>');
      $('flowDaySel').addEventListener('change', function () { DAY = this.value; render(); });
    }
    mine.forEach(function (t) {
      t.addEventListener('click', function () {
        MANUAL = true;
        document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
        document.querySelectorAll('.tab-content').forEach(function (x) { x.classList.remove('active'); });
        t.classList.add('active'); $('tab-' + t.getAttribute('data-tab')).classList.add('active');
      });
    });
    // the other tabs must also hide our panes (the pages' own handlers only know their own tabs)
    document.querySelectorAll('.tab').forEach(function (t) { if (mine.indexOf(t) >= 0) return; t.addEventListener('click', function () { MANUAL = true; mine.forEach(function (m) { m.classList.remove('active'); $('tab-' + m.getAttribute('data-tab')).classList.remove('active'); }); }); });
    return true;
  }

  var WHY = { calls_done: 'All calls done', older_order: 'Older than 24 hours', other_team: 'Left from an earlier day', after_close: 'Day sweep (closing time)' };
  function phone(d) { return '<a href="tel:' + esc(d.customer_phone) + '"' + (window.CC_DIALER ? ' data-call="' + esc(d.id) + '"' : '') + ' data-flow-order="' + esc(d.id) + '" class="phone-link">' + esc(d.customer_phone) + '</a>'; }
  function common(d) {
    return '<td>' + esc(fmt(d.order_at || d.created_at)) + '</td><td><div class="order-id">' + esc(d.order_name || '') + '</div><div class="sub-text">' + esc(d.payment_method || '') + (d.is_duplicate ? ' · duplicate order' : '') + '</div>' + (d.tier ? '<span class="tier tier-' + d.tier.tier + '">' + esc(d.tier.label) + (d.tier.red ? ' · over 15m' : '') + '</span>' : '') + '</td>' +
      '<td>' + esc(d.customer_name || '—') + (d.lead_locked_by && d.lead_locked_by !== 'WHATSAPP' ? '<div class="fw-lock">' + esc(d.lead_locked_by) + ' is on it</div>' : '') + '</td><td>' + phone(d) + '</td>';
  }
  function tail(d) { return '<td>' + (window.CRMX ? CRMX.buttons(d) : '') + '</td>'; }
  function mid(d) { return '<td><strong>₹' + esc(d.total_price) + '</strong></td><td class="addr">' + (window.CRMX ? CRMX.addrCell(d) : esc(d.shipping_city || '')) + '</td>'; }

  function render() {
    if (!STATE || !build()) return;
    var on = !!STATE.active;
    $('flowTabNow').style.display = on ? '' : 'none'; $('flowTabBack').style.display = on ? '' : 'none'; if (AMAN) $('flowTabDay').style.display = on ? '' : 'none';
    if (!on) { ['flownow', 'flowback', 'flowday'].forEach(function (k) { if ($('tab-' + k)) $('tab-' + k).classList.remove('active'); }); return; }
    if (window.CRMX) { CRMX.register(STATE.live); CRMX.register(STATE.backlog); CRMX.register(STATE.by_date || []); }
    if (AMAN) renderDay();
    $('flowTabNowN').textContent = STATE.live.length; $('flowTabBackN').textContent = STATE.backlog.length;
    var b = STATE.banner ? '<div class="fw-banner">' + esc(STATE.banner.text) + '</div>' : '';
    $('flowBanner').innerHTML = b; $('flowBanner2').innerHTML = b;
    var s = STATE.steps;
    $('flowSteps').textContent = 'Every new order: WhatsApp at once, call 1 at ' + s.call1_min + ' min, second WhatsApp at ' + s.wa2_min + ' min, call 2 at ' + s.call2_min + ' min, call 3 about 2 hours later, call 4 in the evening. An order stays here for 24 hours, then moves to the backlog.' + (STATE.later_waiting ? ' ' + STATE.later_waiting + ' order(s) wait for their next call.' : '') + (STATE.callbacks_waiting ? ' ' + STATE.callbacks_waiting + ' order(s) wait for their callback time.' : '');
    $('flowNowInfo').textContent = STATE.live.length + ' new order(s) to call · ' + new Date().toLocaleTimeString();
    $('flowNowBody').innerHTML = STATE.live.length ? STATE.live.map(function (d) {
      var f = d.flow, due = new Date(f.due).getTime();
      return '<tr>' + common(d) + '<td><span class="fw-step">Call ' + f.step + '</span><div class="sub-text">due ' + hm(f.due) + '</div></td>' +
        '<td><span class="fw-cd" data-due="' + due + '">…</span><div class="sub-text">order ' + hm(f.t0) + '</div></td><td>' + (d.flow_attempts || 0) + '</td>' + mid(d) + tail(d) + '</tr>';
    }).join('') : '<tr><td colspan="10"><div class="empty-state"><div class="empty-title">Call now is clear</div>' + (STATE.backlog.length ? 'Work the Retry queue now (' + STATE.backlog.length + ' waiting). New orders appear here the moment they arrive.' : 'New orders appear here the moment they arrive.') + '</div></td></tr>';
    $('flowBackInfo').textContent = STATE.backlog.length + ' open order(s) · all calls done, older than 24 hours, or left at closing time · first and second calls on top, newest first · ' + new Date().toLocaleTimeString();
    $('flowBackBody').innerHTML = STATE.backlog.length ? STATE.backlog.map(function (d) {
      return '<tr>' + common(d) + '<td><span class="fw-why">' + esc(WHY[d.flow.reason] || d.flow.reason) + '</span></td><td>' + (d.callback_at ? '<span class="badge badge-purple">' + esc(fmt(d.callback_at)) + '</span>' + (Date.now() - new Date(d.callback_at).getTime() > 900000 ? ' <b class="cb-late-tag">Overdue</b>' : '') : '—') + '</td>' +
        '<td>' + (d.flow_attempts || 0) + '</td>' + mid(d) + tail(d) + '</tr>';
    }).join('') : '<tr><td colspan="10"><div class="empty-state"><div class="empty-title">Retry queue is clear</div></div></td></tr>';
    tick();
    // the last 30 minutes: work only the backlog (switch once, the agent can still go back)
    if (STATE.banner && STATE.banner.mode === 'backlog_only' && !MANUAL && !AUTOSWITCHED) { AUTOSWITCHED = true; $('flowTabBack').click(); MANUAL = false; }
  }

  // Aman's By date tab: pick an order date, work that day's open orders (both teams).
  function renderDay() {
    var all = STATE.by_date || [], perDay = {};
    all.forEach(function (d) { var k = dayKey(d); perDay[k] = (perDay[k] || 0) + 1; });
    if (DAY && !perDay[DAY]) DAY = '';                                  // the picked date is finished
    var opts = '<option value="">Pick a date</option>' + Object.keys(perDay).sort().reverse().map(function (k) { return '<option value="' + k + '">' + esc(dayName(k)) + ' (' + perDay[k] + ' open)</option>'; }).join('');
    var sel = $('flowDaySel');
    if (sel.getAttribute('data-opts') !== opts) { sel.innerHTML = opts; sel.setAttribute('data-opts', opts); }   // untouched when nothing changed, so an open list does not close
    sel.value = DAY;
    var rows = DAY ? all.filter(function (d) { return dayKey(d) === DAY; }) : [];
    $('flowTabDayN').textContent = rows.length;
    $('flowDayInfo').textContent = DAY ? rows.length + ' open order(s) from ' + dayName(DAY) + ' · never called first' : 'Pick an order date to see its open orders';
    $('flowDayBody').innerHTML = rows.length ? rows.map(function (d) {
      return '<tr>' + common(d) + '<td>' + (d.flow_last_call_at ? esc(fmt(d.flow_last_call_at)) : 'never') + (d.owner_team === 'cc' ? '<div class="sub-text">call centre order</div>' : '') + '</td><td>' + (d.callback_at ? '<span class="badge badge-purple">' + esc(fmt(d.callback_at)) + '</span>' + (Date.now() - new Date(d.callback_at).getTime() > 900000 ? ' <b class="cb-late-tag">Overdue</b>' : '') : '—') + '</td>' +
        '<td>' + (d.flow_attempts || 0) + '</td>' + mid(d) + tail(d) + '</tr>';
    }).join('') : '<tr><td colspan="10"><div class="empty-state"><div class="empty-title">' + (DAY ? 'Nothing left for this date' : 'Pick a date above') + '</div></div></td></tr>';
  }

  function tick() {
    var now = Date.now();
    document.querySelectorAll('.fw-cd[data-due]').forEach(function (el) {
      var ms = Number(el.getAttribute('data-due')) - now;
      el.textContent = ms >= 0 ? clock(ms) : 'late ' + clock(ms);
      el.className = 'fw-cd' + (ms < 0 ? ' late' : ms <= 60000 ? ' soon' : '');
    });
  }

  function refresh() {
    // Which page this is, so an admin opening Aman's CRM sees Aman's lists and not the call centre's (cc_routes /flow/lists).
    var side = /aman/i.test(location.pathname) ? 'aman' : /cc-crm/i.test(location.pathname) ? 'cc' : '';
    return api('/api/cc/flow/lists' + (side ? '?team=' + side : '')).then(function (d) { STATE = d; render(); }).catch(function () { /* the other lists keep working */ });
  }

  // Record the moment the agent presses Call (the page's own dialler still places the call).
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[data-flow-order]') : null;
    if (a) api('/api/cc/flow/dial', { order_id: a.getAttribute('data-flow-order') }).catch(function () {});
  }, true);

  window.FlowUI = { refresh: refresh };
  // every save on the page reloads the lists: reload these too
  if (typeof window.loadAll === 'function') { var la = window.loadAll; window.loadAll = function () { refresh(); return la.apply(this, arguments); }; }
  refresh(); setInterval(refresh, 15000); TIMER = setInterval(tick, 1000);
})();
