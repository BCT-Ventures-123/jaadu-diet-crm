/* Shared pieces of the dashboards: styles, percentage and time formats, countdown pills, the drill-down drawer and the charts. window.MNC */
(function () {
  var css = '.x{padding:12px 16px 40px;color:var(--ds-text);max-width:980px;font-variant-numeric:tabular-nums}.x h3{font-family:var(--ds-head);font-weight:800;letter-spacing:-.01em;font-size:1rem;margin:0 0 4px;color:var(--ds-text)}' +
    '.x .card{background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:14px;box-shadow:var(--ds-shadow);padding:16px;margin-top:14px;min-width:0}.x .sub{font-size:.75rem;color:var(--ds-muted);margin-bottom:10px}' +
    '.x .big{font-family:var(--ds-head);font-size:2.5rem;font-weight:800;line-height:1.05;letter-spacing:-.02em;color:var(--ds-brand)}' +
    '.x .meter{height:10px;border-radius:6px;background:var(--ds-surface-2);position:relative;margin:10px 0}.x .meter i{position:absolute;left:0;top:0;bottom:0;border-radius:6px;background:#10b981}.x .meter b{position:absolute;top:-3px;width:2px;height:16px;background:var(--ds-text)}' +
    '.x .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px;margin-top:12px}.x .tile{border:1px solid var(--ds-border);border-radius:12px;padding:10px 12px}.x .tile .l{font-size:.75rem;color:var(--ds-muted)}.x .tile .v{font-family:var(--ds-head);font-size:1.375rem;font-weight:800}.x .tile .n{font-size:.75rem;color:var(--ds-muted)}' +
    '.x .pills{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px}.pill{display:inline-flex;gap:6px;align-items:center;border-radius:999px;padding:4px 10px;font-size:.75rem;font-weight:700;white-space:nowrap;background:var(--ds-surface-2);color:var(--ds-muted)}.pill.good{background:#d1fae5;color:#065f46}.pill.warn{background:#fef3c7;color:#92400e}.pill.bad{background:#ffe4e6;color:#9f1239}' +
    '.x .go{display:flex;gap:8px;flex-wrap:wrap}.x .btn2{min-height:44px;padding:8px 14px;border-radius:12px;border:1px solid var(--ds-border);background:var(--ds-surface);color:var(--ds-text);font:inherit;font-weight:700;cursor:pointer}.x .btn2 b{margin-left:8px;font-size:1.25rem}.x .btn2.main{background:var(--ds-brand);border-color:var(--ds-brand);color:#fff}' +
    '.x .tw{overflow-x:auto}.x table{width:100%;border-collapse:collapse;font-size:.875rem}.x th,.x td{padding:8px 6px;border-bottom:1px solid var(--ds-border);text-align:right;white-space:nowrap}.x th{font-size:.75rem;color:var(--ds-muted)}.x th:first-child,.x td:first-child{text-align:left;white-space:normal}' +
    '.x tr.key td{font-weight:800}.x tr.sub2 td{color:var(--ds-muted)}.x tr.sub2 td:first-child{padding-left:18px}.x tr.head td{font-size:.75rem;font-weight:700;color:var(--ds-muted);padding-top:14px}' +
    '.x .row{display:grid;grid-template-columns:minmax(96px,150px) 1fr minmax(92px,auto);gap:8px;align-items:center;font-size:.8125rem;padding:4px 0}.x .row .t{height:16px;border-radius:5px;background:var(--ds-surface-2);overflow:hidden}.x .row .t i{display:block;height:100%;background:#10b981}.x .row .n{text-align:right;color:var(--ds-muted)}' +
    '.x .cohort{display:flex;gap:6px;height:190px;align-items:flex-end}.x .cohort div{flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%;min-width:0;text-align:center;font-size:.75rem;color:var(--ds-muted)}.x .cohort .bar{position:relative;height:140px;background:var(--ds-surface-2);border-radius:6px 6px 0 0}.x .cohort .bar i{position:absolute;left:0;right:0;bottom:0;border-radius:6px 6px 0 0;background:#10b981}.x .cohort .bar i.low{background:#f59e0b}.x .cohort .bar b{position:absolute;left:0;right:0;border-top:2px dashed #0f172a}' +
    '.x .heat{display:grid;gap:3px;font-size:.6875rem;min-width:520px}.x .heat span{padding:6px 2px;text-align:center;border-radius:5px;background:var(--ds-surface-2)}.x .heat .h{background:none;color:var(--ds-muted);font-weight:700}' +
    '.x ol,.x ul.todo{margin:6px 0 0;padding-left:20px;font-size:.875rem}.x li{padding:4px 0}.x .err{color:var(--ds-danger);font-size:.875rem}.x .stop{border:1px solid #fda4af;background:#fff1f2;color:#9f1239;border-radius:14px;padding:16px;margin-top:14px}' +
    '.drawer-back{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:200}.drawer{position:fixed;top:0;right:0;bottom:0;width:min(760px,100%);background:var(--ds-bg);z-index:201;overflow:auto;box-shadow:-12px 0 32px rgba(15,23,42,.2)}.drawer header{position:sticky;top:0;display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 16px;background:var(--ds-surface);border-bottom:1px solid var(--ds-border);z-index:1}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function p(v) { return v == null ? '—' : Number(v).toFixed(1) + '%'; }
  function num(v) { return v == null ? '—' : v; }
  function dur(m) { return m == null ? '—' : m < 60 ? Math.round(m) + ' min' : m < 2880 ? (m / 60).toFixed(1) + ' h' : (m / 1440).toFixed(1) + ' days'; }
  function hour(h) { return (h % 12 || 12) + (h < 12 ? ' AM' : ' PM'); }
  function card(title, sub, body) { return '<div class="card"><h3>' + title + '</h3>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + body + '</div>'; }
  function tile(label, value, note) { return '<div class="tile"><div class="l">' + label + '</div><div class="v">' + value + '</div>' + (note ? '<div class="n">' + note + '</div>' : '') + '</div>'; }
  function tiles(list) { return '<div class="tiles">' + list.join('') + '</div>'; }
  function pill(tone, text) { return '<span class="pill ' + tone + '">' + text + '</span>'; }
  // 2:00 PM India time, the same-day shipping cut-off
  function cutoffText() {
    var ist = new Date(Date.now() + 19800000), left = 14 * 60 - (ist.getUTCHours() * 60 + ist.getUTCMinutes());
    if (left <= 0) return { tone: '', text: '2 PM cut-off passed' };
    return { tone: left <= 60 ? 'bad' : left <= 180 ? 'warn' : 'good', text: '2 PM cut-off in ' + Math.floor(left / 60) + 'h ' + (left % 60) + 'm' };
  }
  function cutoffPill() { var c = cutoffText(); return '<span class="pill ' + c.tone + '" data-cutoff>' + c.text + '</span>'; }
  setInterval(function () { var c = cutoffText(); document.querySelectorAll('[data-cutoff]').forEach(function (e) { e.className = 'pill ' + c.tone; e.textContent = c.text; }); }, 20000);

  // rows: [label, key, class, isPercent, format]; a row with no key is a section heading
  function table(cols, rows) {
    return '<div class="tw"><table><tr><th></th>' + cols.map(function (c) { return '<th>' + c.head + '</th>'; }).join('') + '</tr>' + rows.map(function (r) {
      if (!r[1]) return '<tr class="head"><td colspan="' + (cols.length + 1) + '">' + r[0] + '</td></tr>';
      return '<tr' + (r[2] ? ' class="' + r[2] + '"' : '') + '><td>' + r[0] + '</td>' + cols.map(function (c) { var v = c.data ? c.data[r[1]] : null; return '<td>' + (r[4] ? r[4](v) : r[3] ? p(v) : num(v)) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</table></div>';
  }
  function bars(rows) { return rows.map(function (r) { return '<div class="row"><span>' + r[0] + '</span><span class="t"><i style="width:' + (r[1] || 0) + '%"></i></span><span class="n">' + r[2] + '</span></div>'; }).join(''); }
  function cohort(list, goal) {
    return '<div class="cohort">' + list.map(function (g) {
      return '<div><span>' + (g.pct == null ? '—' : g.pct.toFixed(1)) + '</span><span class="bar" title="' + g.confirmed + ' of ' + g.orders + ' confirmed"><i class="' + (g.pct < goal ? 'low' : '') + '" style="height:' + (g.pct || 0) + '%"></i><b style="bottom:' + goal + '%"></b></span><span>' + g.label + '</span></div>';
    }).join('') + '</div>';
  }
  // cells: [{attempt 1..4, hour, dials, connected, connect_pct}]
  function heatmap(cells) {
    if (!cells.length) return '<div class="sub">No calls yet.</div>';
    var hours = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18], h = '<span class="h"></span>' + hours.map(function (x) { return '<span class="h">' + hour(x) + '</span>'; }).join('');
    ['1st call', '2nd call', '3rd call', '4th or later'].forEach(function (label, i) {
      h += '<span class="h">' + label + '</span>' + hours.map(function (x) {
        var c = cells.filter(function (e) { return e.attempt === i + 1 && e.hour === x; })[0];
        if (!c || c.dials < 5) return '<span title="' + (c ? c.dials : 0) + ' calls: too few to judge">·</span>';
        var a = Math.min(1, .12 + c.connect_pct / 80);
        return '<span title="' + c.connected + ' of ' + c.dials + ' calls connected" style="background:rgba(4,120,87,' + a.toFixed(2) + ');color:' + (a > .5 ? '#fff' : '#0f172a') + '">' + c.connect_pct.toFixed(1) + '%</span>';
      }).join('');
    });
    return '<div class="tw"><div class="heat" style="grid-template-columns:84px repeat(10,1fr)">' + h + '</div></div>';
  }
  function closeDrawer() { document.querySelectorAll('.drawer,.drawer-back').forEach(function (e) { e.remove(); }); }
  function drawer(title, html) {
    closeDrawer();
    var back = document.createElement('div'); back.className = 'drawer-back'; back.onclick = closeDrawer;
    var d = document.createElement('div'); d.className = 'drawer'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', title);
    d.innerHTML = '<header><strong>' + esc(title) + '</strong><button type="button" class="pill" style="border:0;cursor:pointer">Close</button></header><div class="x">' + html + '</div>';
    d.querySelector('button').onclick = closeDrawer;
    document.body.appendChild(back); document.body.appendChild(d); d.querySelector('button').focus();
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDrawer(); });
  function blocked(d) { return '<div class="stop"><b>These numbers are hidden.</b> They failed a report check, so they could be wrong: ' + d.failures.slice(0, 4).map(function (f) { return esc(f.check + ' (' + f.where + '): ' + f.detail); }).join('; ') + '</div>'; }

  window.MNC = { esc: esc, p: p, num: num, dur: dur, hour: hour, card: card, tile: tile, tiles: tiles, pill: pill, cutoffPill: cutoffPill, table: table, bars: bars, cohort: cohort, heatmap: heatmap, drawer: drawer, closeDrawer: closeDrawer, blocked: blocked };
})();