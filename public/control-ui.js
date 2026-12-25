/* Agent Control Room: which agents are on, what they did, and the suggestions waiting for the owner. Data: /api/admin/agent-control. ControlUI.mount(el, { tab }) */
(function () {
  var M = window.MNC, esc = M.esc, card = M.card;
  function when(t) { return t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'never'; }
  function summary(r) {
    var d = r.decision_json || {};
    if (d.error) return d.error;
    if (d.recommendation) return d.recommendation;
    if (r.agent_name === 'prioritizer') return d.queue + ' orders ranked: ' + Object.keys(d.counts || {}).map(function (k) { return k + ' ' + d.counts[k]; }).join(', ');
    if (r.agent_name === 'report_audit') return d.total ? d.total + ' failed checks, first: ' + (d.failures[0] || {}).check + ' in ' + (d.failures[0] || {}).report : d.checked + ' reports checked, all passed';
    if (r.agent_name === 'wa_optimizer') return (d.templates || []).length + ' templates read, ' + d.suggestions + ' suggestion(s)';
    return 'recording ' + r.target_id + (d.seconds ? ', ' + d.seconds + ' s' : '');
  }
  function render(el, d, filter) {
    var names = {};
    d.agents.forEach(function (a) { names[a.name] = a.title; });
    var option = function (v, label, cur) { return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + label + '</option>'; };
    el.innerHTML = '<div class="x">' +
      card('Agents', 'All four follow fixed rules, call no paid AI service, and never message, call or cancel anything.', '<div class="tw"><table><tr><th>Agent</th><th>State</th><th>Last run</th><th>Runs 24h</th><th>Errors 24h</th><th>Cost 30d (INR)</th></tr>' + d.agents.map(function (a) {
        return '<tr><td><b>' + a.title + '</b><div class="sub" style="margin:0">' + a.does + '<br>' + a.flag + '</div></td><td>' + M.pill(a.on ? (a.errors_24h ? 'bad' : 'good') : '', a.on ? (a.errors_24h ? 'ERRORS' : 'ACTIVE') : 'FLAG OFF') + '</td><td>' + when(a.last_run) + '</td><td>' + a.runs_24h + '</td><td>' + a.errors_24h + '</td><td>' + Number(a.cost_30d).toFixed(2) + '</td></tr>';
      }).join('') + '</table></div>') +
      card('Waiting for your decision', 'Approving records your decision. Nothing is sent or changed by it.', d.waiting.length ? d.waiting.map(function (r) {
        return '<div style="border-top:1px solid var(--ds-border);padding:10px 0"><div>' + esc(summary(r)) + '</div><div class="sub">' + names[r.agent_name] + ' · ' + when(r.created_at) + '</div><div class="go"><button type="button" class="btn2 main" data-yes="' + r.id + '">Approve</button><button type="button" class="btn2" data-no="' + r.id + '">Dismiss</button></div></div>';
      }).join('') : '<div class="sub">Nothing is waiting.</div>') +
      card('Recent runs', '', '<div class="go" style="margin-bottom:8px"><select data-f="agent">' + option('', 'All agents', filter.agent) + d.agents.map(function (a) { return option(a.name, a.title, filter.agent); }).join('') + '</select><select data-f="status">' + ['', 'ok', 'error', 'blocked', 'awaiting_approval', 'approved', 'dismissed', 'awaiting_transcript'].map(function (s) { return option(s, s ? s.replace(/_/g, ' ') : 'All states', filter.status); }).join('') + '</select></div>' +
        (d.runs.length ? '<div class="tw"><table><tr><th>When</th><th>Agent</th><th>State</th><th>Time (ms)</th><th style="text-align:left">What it decided</th></tr>' + d.runs.map(function (r) { return '<tr><td>' + when(r.created_at) + '</td><td>' + names[r.agent_name] + '</td><td>' + r.status.replace(/_/g, ' ') + '</td><td>' + M.num(r.latency_ms) + '</td><td style="text-align:left;white-space:normal;min-width:220px">' + esc(summary(r)) + '</td></tr>'; }).join('') + '</table></div>' : '<div class="sub">No runs yet. An agent writes here once its flag is on.</div>')) + '</div>';
  }
  function mount(el, opt) {
    var filter = { agent: '', status: '' };
    function load() {
      fetch('/api/admin/agent-control?agent=' + encodeURIComponent(filter.agent) + '&status=' + encodeURIComponent(filter.status), { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) { render(el, d, filter); })
        .catch(function (e) { el.innerHTML = '<div class="x"><div class="stop">Could not load: ' + esc(e.message) + '</div></div>'; });
    }
    el.addEventListener('change', function (e) { var f = e.target.getAttribute('data-f'); if (f) { filter[f] = e.target.value; load(); } });
    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-yes],[data-no]'); if (!b) return;
      b.disabled = true;
      fetch('/api/admin/agent-control/' + (b.getAttribute('data-yes') || b.getAttribute('data-no')) + '/decide', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approve: b.hasAttribute('data-yes') }) }).then(load, load);
    });
    var tab = document.querySelector(opt.tab);
    if (tab) tab.addEventListener('click', load);
  }
  window.ControlUI = { mount: mount, render: render };
})();