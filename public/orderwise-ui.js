/* Order-wise day report. Data: /api/cc/order-wise?date=&slot= (lib/orderWise.js). Uses the Day report's styles.
   OrderWiseUI.mount(el)  (admin and Aman only: the API refuses everyone else) */
(function () {
  var TZ = 'Asia/Kolkata';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return Number(n || 0).toLocaleString('en-IN'); }
  function today() { return new Date().toLocaleDateString('en-CA', { timeZone: TZ }); }
  var SLOTS = [['', 'Full day'], ['12', '12 PM'], ['14', '2 PM'], ['17', '5 PM'], ['19', '7 PM']];

  function cell(x) { return '<td><b>' + num(x.n) + '</b>' + (x.pct == null ? '' : '<i>' + x.pct.toFixed(1) + '%</i>') + '</td>'; }
  function table(d) {
    var cols = [d.fresh, d.old, d.total];
    function row(label, pick, cls) { return '<tr class="' + (cls || '') + '"><td class="l">' + label + '</td>' + cols.map(function (c) { return cell(pick(c)); }).join('') + '</tr>'; }
    var h = '<div class="dr-tw"><table><tr><th></th><th>Fresh<small>ordered that day</small></th><th>Old<small>open, from last 7 days</small></th><th>Total</th></tr>' +
      '<tr class="key"><td class="l">Orders</td>' + cols.map(function (c) { return '<td><b>' + num(c.orders) + '</b></td>'; }).join('') + '</tr>' +
      row('Not called yet', function (c) { return c.not_called; }, 'warn') +
      row('Closed without a call', function (c) { return c.closed_without_call; });
    ['1st', '2nd', '3rd', '4th'].forEach(function (nth, i) {
      h += row(nth + ' attempt done', function (c) { return c.attempts[i].orders; }, 'key') +
        row('Connected', function (c) { return c.attempts[i].connected; }, 'sub') +
        row('Not connected', function (c) { return c.attempts[i].not_connected; }, 'sub') +
        row('Confirmed after ' + (i === 3 ? '4 or more calls' : i + 1 + (i ? ' calls' : ' call')), function (c) { return c.attempts[i].confirmed; }, 'sub ok');
    });
    return h + row('Confirmed (all)', function (c) { return c.confirmed; }, 'key ok') +
      row('By a call', function (c) { return c.confirmed_by_call; }, 'sub') +
      row('Without a call', function (c) { return c.confirmed_other; }, 'sub') +
      row('Cancelled', function (c) { return c.cancelled; }) +
      row('Still open', function (c) { return c.open; }, 'warn') + '</table></div>';
  }

  window.OrderWiseUI = {
    mount: function (el) {
      if (!el) return;
      el.innerHTML = '<div class="dr"><div class="dr-top"><div class="dr-title">Order-wise report</div><input type="date" class="ow-date" value="' + today() + '" max="' + today() + '">' +
        SLOTS.map(function (s) { return '<button class="dr-btn ow-slot" data-s="' + s[0] + '">' + s[1] + '</button>'; }).join('') +
        '<a class="dr-btn ow-dl" style="text-decoration:none;display:inline-flex;align-items:center">Download</a></div>' +
        '<div class="what">Every order is counted once, however many times it was called. Every percentage is of all the orders in that column.</div><div class="ow-body"></div></div>';
      var date = el.querySelector('.ow-date'), body = el.querySelector('.ow-body'), slot = '', asked = 0;
      function load() {
        var mine = ++asked, q = '?date=' + encodeURIComponent(date.value) + (slot ? '&slot=' + slot : '');
        el.querySelector('.ow-dl').href = '/api/cc/order-wise' + q + '&format=csv';
        [].forEach.call(el.querySelectorAll('.ow-slot'), function (b) { b.style.outline = b.dataset.s === slot ? '2px solid var(--ds-brand)' : 'none'; });
        body.innerHTML = '<div class="dr-load">Loading...</div>';
        fetch('/api/cc/order-wise' + q, { credentials: 'same-origin' })
          .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
          .then(function (d) {
            if (mine !== asked) return;
            var as = new Date(d.as_of).toLocaleString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
            var bad = d.audit && !d.audit.ok ? '<div class="dr-err">Integrity check failed: ' + esc(d.audit.failures.map(function (f) { return f.check + ' ' + f.where + ': ' + f.detail; }).join('; ')) + '</div>' : '';
            body.innerHTML = bad + '<div class="what">Numbers as of ' + esc(as) + '. ' + num(d.duplicates_left_out) + ' duplicate orders are left out. ' + num(d.older_left_out) + ' open orders older than 7 days are not in this table.</div>' + table(d);
          })
          .catch(function (e) { if (mine === asked) body.innerHTML = '<div class="dr-err">Could not load the report: ' + esc(e.message) + '</div>'; });
      }
      date.onchange = load;
      [].forEach.call(el.querySelectorAll('.ow-slot'), function (b) { b.onclick = function () { slot = b.dataset.s; load(); }; });
      var tab = document.querySelector('.tab[data-p="orderwise"]');
      if (tab) tab.addEventListener('click', load); else load();
    },
  };
})();
