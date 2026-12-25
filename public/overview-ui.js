/* Overview: the last 7 full days. Data: /api/cc/overview. Uses the Day report's styles, so load day-report-ui.js first.
   OverviewUI.mount(el)  (admin and Aman only: the API refuses everyone else) */
(function () {
  var TZ = 'Asia/Kolkata';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function day(iso) { return new Date(iso + 'T12:00:00+05:30').toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' }); }
  function when(iso) { return new Date(iso).toLocaleString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }); }
  function tile(cls, label, value, note) { return '<div class="dr-tile ' + cls + '"><div class="l">' + label + '</div><div class="v">' + value + '</div><div class="c">' + note + '</div></div>'; }

  function html(d) {
    var b = d.backup, bad = d.audit && !d.audit.ok
      ? '<div class="dr-err">Integrity check failed: ' + esc(d.audit.failures.map(function (f) { return f.check + ': ' + f.detail; }).join('; ')) + '</div>' : '';
    var backup = !b.known ? tile('warn', 'Last backup', 'Unknown', 'The backup list could not be read.')
      : !b.at ? tile('bad', 'Last backup', 'None', 'No copy found.')
        : tile(b.ok ? 'ok' : 'bad', 'Last backup', esc(when(b.at)), num(b.copies) + ' copies kept.' + (b.ok ? '' : ' Older than a day: check it.'));
    var out = bad + '<div class="dr-top"><div class="dr-title">Overview: ' + esc(day(d.from)) + ' to ' + esc(day(d.to)) + '</div></div><div class="dr-goal">' +
      tile(d.confirmed_pct >= d.goal ? 'ok' : 'bad', 'Confirmed', d.confirmed_pct == null ? '-' : d.confirmed_pct.toFixed(1) + '%',
        num(d.confirmed) + ' of ' + num(d.orders) + ' orders. Goal ' + d.goal + '%: ' + (d.need_for_goal ? num(d.need_for_goal) + ' more needed.' : 'reached.')) +
      tile('warn', 'Still open', num(d.pending + d.unreachable), num(d.pending) + ' pending, ' + num(d.unreachable) + ' unreachable, ' + num(d.cancelled) + ' cancelled.') +
      tile(d.duplicates.length ? 'warn' : 'ok', 'Duplicates to decide', num(d.duplicates.length), 'Open, but the customer already confirmed another order.') +
      tile('', 'Open, never tried by IVR', d.ivr_not_tried == null ? '-' : num(d.ivr_not_tried), 'Not counting the duplicates.') +
      backup + '</div>';
    if (d.duplicates.length) {
      out += '<details style="margin-top:10px"><summary style="cursor:pointer;font-size:0.875rem;padding:8px 0">Show the ' + num(d.duplicates.length) + ' duplicate orders</summary><div class="what">' +
        'Check each one and cancel only the real duplicates. Nothing is cancelled automatically.</div><div class="what">' +
        d.duplicates.map(function (o) { return esc(o.order_name) + ' (' + esc(day(o.day)) + ')'; }).join(', ') + '</div></details>';
    }
    return out;
  }

  window.OverviewUI = {
    mount: function (el) {
      if (!el) return;
      el.innerHTML = '<div class="dr"><div class="dr-load">Loading the overview...</div></div>';
      fetch('/api/cc/overview', { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) { el.innerHTML = '<div class="dr">' + html(d) + '</div>'; })
        .catch(function (e) { el.innerHTML = '<div class="dr"><div class="dr-err">Could not load the overview: ' + esc(e.message) + '</div></div>'; });
    },
  };
})();
