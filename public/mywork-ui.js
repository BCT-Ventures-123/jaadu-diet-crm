/* "My work" for the call centre: what is left to call, then their own numbers for today. Data: /api/cc/my-work (lib/myWork.js).
   The "left to call" numbers are the counts on the page's own lists, so they always match them.
   MyWorkUI.mount(el, { tab }) */
(function () {
  var SLOT = { 12: '12 PM', 14: '2 PM', 17: '5 PM', 18: '6 PM' };
  var ROWS = [['Orders to call', 'orders'], ['Calls made', 'attempts'], ['Orders called', 'called'], ['Connected', 'connected'],
    ['Confirmed by us', 'confirmed'], ['Cancelled', 'cancelled'], ['Still left', 'left'], ['Our confirmation %', 'confirmed_pct']];
  var LISTS = [['flownow', 'flowTabNow', 'Call now'], ['flowback', 'flowTabBack', 'Backlog'], ['fresh', null, 'Leads to call'], ['callbacks', null, 'Callbacks waiting']];
  var css = '.mw{padding:20px 16px;color:var(--ds-text);max-width:760px}.mw h3{font-size:1rem;margin:22px 0 8px}' +
    '.mw .big{font-size:3rem;font-weight:800;line-height:1;color:var(--ds-brand)}.mw .lab{font-size:0.875rem;color:var(--ds-muted);margin-top:4px}' +
    '.mw .go{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.mw .go button{min-height:48px;padding:8px 16px;border-radius:12px;border:1px solid var(--ds-border);background:var(--ds-surface);color:var(--ds-text);font:inherit;font-weight:700;cursor:pointer}.mw .go b{margin-left:8px;font-size:1.25rem}' +
    '.mw .tw{overflow-x:auto}.mw table{width:100%;border-collapse:collapse;font-size:0.875rem}.mw th,.mw td{padding:9px 8px;border-bottom:1px solid var(--ds-border);text-align:right;white-space:nowrap}.mw th:first-child,.mw td:first-child{text-align:left;white-space:normal}' +
    '.mw tr.key td{font-weight:800;font-size:1rem}.mw .note{font-size:0.75rem;color:var(--ds-muted);margin-top:8px}.mw .err{color:var(--ds-danger);font-size:0.875rem}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function count(id) { var e = document.getElementById(id); return e ? (parseInt(e.textContent, 10) || 0) : 0; }
  function shown(id) { var e = document.getElementById(id); return !!e && e.style.display !== 'none'; }

  function mount(el, opt) {
    el.innerHTML = '<div class="mw"><div class="mw-now"></div><h3>My work today</h3><div class="mw-day">Loading...</div></div>';
    var now = el.querySelector('.mw-now'), day = el.querySelector('.mw-day');

    function left() {
      var flow = shown('flowTabNow');
      var lists = LISTS.filter(function (l) { return l[0] === 'callbacks' || (flow ? l[0] !== 'fresh' : l[0] === 'fresh'); });
      var n = lists.map(function (l) { return count(l[1] ? l[1] + 'N' : l[0] === 'fresh' ? 'countFresh' : 'countCb'); });
      var total = lists.reduce(function (s, l, i) { return s + (l[0] === 'callbacks' ? 0 : n[i]); }, 0);
      now.innerHTML = '<div class="big">' + total + '</div><div class="lab">orders left to call now</div><div class="go">' +
        lists.map(function (l, i) { return '<button type="button" data-go="' + l[0] + '">' + l[2] + '<b>' + n[i] + '</b></button>'; }).join('') + '</div>';
    }
    function load() {
      left();
      fetch('/api/cc/my-work', { credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); })
        .then(function (d) {
          var cols = d.slots.map(function (s) { return { head: SLOT[s.slot], data: s.data }; }).concat([{ head: 'Now', data: d.now }]);
          day.innerHTML = '<div class="tw"><table><tr><th></th>' + cols.map(function (c) { return '<th>' + c.head + '</th>'; }).join('') + '</tr>' +
            ROWS.map(function (r) {
              return '<tr' + (r[1] === 'confirmed' ? ' class="key"' : '') + '><td>' + r[0] + '</td>' + cols.map(function (c) {
                var v = c.data ? c.data[r[1]] : null;
                return '<td>' + (v == null ? '—' : r[1] === 'confirmed_pct' ? v.toFixed(1) + '%' : v) + '</td>';
              }).join('') + '</tr>';
            }).join('') + '</table></div><div class="note">Only your team\'s orders and calls. Orders that customers closed before you called them are not counted.</div>';
        })
        .catch(function (e) { day.innerHTML = '<div class="err">Could not load your numbers: ' + String(e.message).replace(/</g, '&lt;') + '</div>'; });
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
  window.MyWorkUI = { mount: mount };
})();
