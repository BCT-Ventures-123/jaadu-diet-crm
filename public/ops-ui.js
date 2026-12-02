/* Admin "Zenjeevani Daily Ops" (owner 2026-12-01: "same to same as the sheet"). Tabs: Delivery Dashboard, Hourly Orders, Daily Dashboard, AWB Cache. Uses helpers from admin.html ($, esc, api). Lands under "More reports".
   Delivery Dashboard (owner 2026-12-02) = the Delivery Attempts report: orders by the day they were placed, DAY BY DAY and in ANY number of free date groups, with the COD analysis of each group,
   all downloadable as Excel. Data: /api/cc/ops/attempts (lib/deliveryAttempts.js) and /api/cc/ops/attempts/download. The other tabs: /api/cc/ops/sheet?tab=hourly|daily|awb (lib/opsSheet.js). */
(function () {
  var tabsEl = $('tabs'), anchor = $('p-log');
  var t = document.createElement('div'); t.className = 'tab'; t.dataset.p = 'zops'; t.textContent = 'Zenjeevani Daily Ops';
  tabsEl.appendChild(t);
  var p = document.createElement('div'); p.className = 'pane'; p.id = 'p-zops'; anchor.parentNode.appendChild(p);

  var css = '.zs{padding:6px 0 28px;color:var(--ds-text)}.zs-title{font-size:1.25rem;font-weight:800;margin:0 0 10px}' +
    '.zs-tabs{display:flex;gap:2px;border-bottom:1px solid var(--ds-border-strong);margin-bottom:10px;overflow-x:auto}' +
    '.zs-tab{padding:9px 16px;font-weight:700;font-size:0.875rem;cursor:pointer;color:var(--ds-muted);border:1px solid transparent;border-bottom:none;border-radius:8px 8px 0 0;white-space:nowrap;background:none;font-family:inherit}' +
    '.zs-tab.on{color:var(--ds-brand);background:var(--ds-surface);border-color:var(--ds-border-strong);margin-bottom:-1px}' +
    '.zs-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;font-size:0.8125rem;color:var(--ds-muted)}' +
    '.zs-bar input{background:var(--ds-surface);border:1px solid var(--ds-border-strong);color:var(--ds-text);padding:7px 10px;border-radius:8px;font-family:inherit;font-size:0.875rem;min-width:220px}' +
    '.zs-btn{background:var(--ds-surface);color:var(--ds-text);border:1px solid var(--ds-border-strong);border-radius:8px;padding:7px 12px;font-weight:700;font-size:0.8125rem;cursor:pointer;font-family:inherit}' +
    '.zs-btn:disabled{opacity:.45;cursor:default}.zs-btn.pri{background:var(--ds-brand);color:#fff;border-color:var(--ds-brand)}.zs-btn.on{background:var(--ds-brand-tint, rgba(99,102,241,.14));color:var(--ds-brand);border-color:var(--ds-brand)}' +
    '.zs-grid{overflow:auto;max-height:72vh;border:1px solid var(--ds-border-strong);background:var(--ds-surface)}' +
    '.zs-grid table{border-collapse:collapse;font-size:0.8125rem;font-variant-numeric:tabular-nums}' +
    '.zs-grid th,.zs-grid td{border:1px solid var(--ds-border);padding:4px 8px;white-space:nowrap;text-align:right}' +
    '.zs-grid thead th{position:sticky;top:0;background:var(--ds-surface-2);font-weight:800;color:var(--ds-text);text-align:left;z-index:1}' +
    '.zs-grid td.tx{text-align:left}.zs-grid td.pc{background:var(--ds-brand-tint, rgba(99,102,241,.08));font-weight:700}.zs-grid thead th.pc{background:var(--ds-brand-tint, rgba(99,102,241,.14))}.zs-grid .rn{background:var(--ds-surface-2);color:var(--ds-muted);text-align:center;font-weight:600;min-width:34px;position:sticky;left:0}' +
    '.zs-grid thead .rn{z-index:2}.zs-grid .rn.s-rebuilt{font-style:italic}.zs-grid .rn.s-sheet{text-decoration:line-through}.zs-bar label{display:flex;gap:6px;align-items:center;cursor:pointer}.zs-bar input[type=date],.zs-bar input[type=checkbox]{min-width:0}.zs-note{font-size:0.75rem;color:var(--ds-muted);line-height:1.5;margin-top:8px}' +
    '.zs-err{background:var(--ds-danger-tint);color:var(--ds-danger);border-radius:8px;padding:10px 12px;font-size:0.875rem}.zs-load{padding:30px;text-align:center;color:var(--ds-muted)}' +
    '.zs-h{font-size:0.9375rem;font-weight:800;margin:18px 0 6px}.zs-sub{font-size:0.75rem;color:var(--ds-muted);margin:0 0 6px;line-height:1.5}' +
    '.zs-groups{border:1px solid var(--ds-border-strong);background:var(--ds-surface);border-radius:8px;padding:10px 12px;margin-bottom:10px}.zs-grow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}' +
    '.zs-grow input[type=text]{min-width:150px;width:190px}.zs-warn{background:var(--ds-warn-tint, rgba(245,158,11,.12));border-radius:8px;padding:8px 12px;font-size:0.8125rem;margin:0 0 8px;line-height:1.5}' +
    '.zs-det{margin:8px 0 4px;padding:10px 12px;border:1px solid var(--ds-border-strong);border-radius:8px;background:var(--ds-surface)}.zs-det .zs-grid{max-height:none;margin-bottom:10px;display:inline-block;vertical-align:top;margin-right:10px}';
  var stl = document.createElement('style'); stl.textContent = css; document.head.appendChild(stl);

  var TABS = [['delivery', 'Delivery Dashboard'], ['hourly', 'Hourly Orders'], ['daily', 'Daily Dashboard'], ['awb', 'AWB Cache']];
  var NOTES = {
    delivery: 'Orders are grouped by the day they were placed (India time) and followed to what happened: delivered on the 1st / 2nd / 3rd+ attempt, RTO (after which attempt), or still open. An attempt = a day with an out-for-delivery scan. Everything comes from the Shiprocket tracking scans the CRM keeps for every AWB. Pick any dates for the groups: they can overlap or leave gaps. Newer days are less complete (parcels are still on the way). The Excel has the same tables: Summary, Day-wise, Groups, and for each group an Attempts and an Analysis sheet. Zone is worked out from the pincode (the tracker has no zone).',
    hourly: 'Every hour of every day from 19 Nov. Timestamp = the end of the hour; the numbers = orders placed in that hour (all Shopify orders; COD = Shopify payment COD; Revenue = order totals). Tick "Show old sheet rows" to also see the Google Sheet\'s own rows.',
    daily: 'Every day from 19 Nov: a row at 10 AM (MORNING) and at 8 PM (EOD). MORNING: yesterday\'s orders and their COD confirmation. EOD: today\'s orders\' COD confirmation, plus today\'s pickups and deliveries. COD confirmation = the CRM ledger (same as every CRM page); on rebuilt past days (row number in italics) it shows the final numbers. COD OFD WA Sent stays blank: the CRM does not send that message.',
    awb: 'Every AWB the CRM tracks, checked with Shiprocket. Delivered, RTO delivered and lost parcels are not checked again.'
  };
  var cur = 'delivery', awbQ = '', awbPage = 0, fFrom = '2026-11-19', fTo = '', fOld = false;
  var SRC = { sheet: 'Copied from the Google Sheet', rebuilt: 'Rebuilt from the Shiprocket scans of that day', crm: 'Made by the CRM at that time' };

  p.innerHTML = '<div class="zs"><div class="zs-title">Zenjeevani Daily Ops Report</div><div class="zs-tabs" id="zs-tabs">' +
    TABS.map(function (x) { return '<button class="zs-tab" data-k="' + x[0] + '">' + esc(x[1]) + '</button>'; }).join('') +
    '</div><div id="zs-bar" class="zs-bar"></div><div id="zs-body"></div><div class="zs-note" id="zs-note"></div></div>';

  function isNum(v) { return v !== '' && v != null && !isNaN(Number(String(v).replace('%', ''))); }
  function stamp(v) {   // the sheet shows Hourly Orders time as M/D/YYYY H:mm:ss (India time)
    var d = new Date(v); if (isNaN(d)) return v;
    var s = new Date(d.getTime() + 19800000).toISOString();
    return Number(s.slice(5, 7)) + '/' + Number(s.slice(8, 10)) + '/' + s.slice(0, 4) + ' ' + Number(s.slice(11, 13)) + ':' + s.slice(14, 19);
  }
  function grid(headers, rows, firstRowNo, srcs, noNo) {
    var pc = headers.map(function (x) { return / %$/.test(x); });   // the % columns are lightly shaded
    var h = '<div class="zs-grid"><table><thead><tr>' + (noNo ? '' : '<th class="rn">1</th>') + headers.map(function (x, j) { return '<th' + (pc[j] ? ' class="pc"' : '') + '>' + esc(x) + '</th>'; }).join('') + '</tr></thead><tbody>';
    rows.forEach(function (r, i) {
      var sc = srcs ? srcs[i] : '';
      h += '<tr>' + (noNo ? '' : '<td class="rn' + (sc ? ' s-' + sc : '') + '" title="' + (SRC[sc] || '') + '">' + (firstRowNo + i) + '</td>') + headers.map(function (_, j) {
        var v = r[j] == null ? '' : r[j];
        return '<td class="' + (pc[j] ? 'pc' : isNum(v) ? '' : 'tx') + '">' + esc(v) + '</td>';
      }).join('') + '</tr>';
    });
    return h + '</tbody></table></div>';
  }
  function bar(html) { $('zs-bar').innerHTML = html || ''; }

  // ================= Delivery Dashboard = the Delivery Attempts report =================
  var PAYS = [['cod', 'COD'], ['prepaid', 'Prepaid'], ['all', 'Combined']];
  var A = { from: '', to: '', pay: 'cod', groups: [], open: {} };
  function istDay(off) { return new Date(Date.now() + 19800000 - (off || 0) * 86400000).toISOString().slice(0, 10); }
  function loadState() {
    A.from = istDay(30); A.to = istDay(0);
    A.groups = [{ label: 'Oct 1-31', from: '2026-10-01', to: '2026-10-31' }, { label: 'Nov 1-10', from: '2026-11-01', to: '2026-11-10' }, { label: 'Nov 11-20', from: '2026-11-11', to: '2026-11-20' }, { label: 'Nov 21-27', from: '2026-11-21', to: '2026-11-27' }];
    try { var s = JSON.parse(localStorage.getItem('zops-attempts') || 'null'); if (s) { if (s.from) A.from = s.from; if (s.to) A.to = s.to; if (Array.isArray(s.groups)) A.groups = s.groups; if (s.pay) A.pay = s.pay; } } catch (e) {}
  }
  function saveState() { try { localStorage.setItem('zops-attempts', JSON.stringify({ from: A.from, to: A.to, groups: A.groups, pay: A.pay })); } catch (e) {} }
  var pct = function (v) { return v == null ? '' : (v * 100).toFixed(1) + '%'; };
  function fv(v, f) { if (v == null) return ''; if (f === 'p') return pct(v); if (f === 'd') return Number(v).toFixed(2); if (f === 'n') return Number(v).toLocaleString('en-IN'); return v; }
  // The 14 cells of one day / group row, from a block { tot, D: [3], R: [3], O } (same as lib/deliveryAttempts.rowCells).
  function cells(c) {
    var t = c.tot, d = c.D[0] + c.D[1] + c.D[2], r = c.R[0] + c.R[1] + c.R[2], q = function (v) { return t ? v / t : 0; };
    return [fv(t, 'n'), fv(d, 'n'), pct(q(d)), pct(q(c.D[0])), c.D[0], c.D[1], c.D[2], fv(r, 'n'), pct(q(r)), c.R[0], c.R[1], c.R[2], fv(c.O, 'n'), pct(q(c.O))];
  }
  function sumBlocks(list) { return list.reduce(function (a, b) { return { tot: a.tot + b.tot, D: a.D.map(function (v, i) { return v + b.D[i]; }), R: a.R.map(function (v, i) { return v + b.R[i]; }), O: a.O + b.O }; }, { tot: 0, D: [0, 0, 0], R: [0, 0, 0], O: 0 }); }
  function blockHtml(title, c) {
    var t = c.tot, d = c.D[0] + c.D[1] + c.D[2], r = c.R[0] + c.R[1] + c.R[2];
    var rows = [['Total Orders', t, pct(t ? 1 : 0), '', '', ''], ['Delivered', d, pct(t ? d / t : 0), c.D[0], c.D[1], c.D[2]], ['RTO', r, pct(t ? r / t : 0), c.R[0], c.R[1], c.R[2]], ['In Transit / Other', c.O, pct(t ? c.O / t : 0), '', '', '']];
    var dd = [['Delivered on 1st attempt', c.D[0], pct(d ? c.D[0] / d : 0)], ['Delivered on 2nd attempt', c.D[1], pct(d ? c.D[1] / d : 0)], ['Delivered on 3+ attempts', c.D[2], pct(d ? c.D[2] / d : 0)]];
    var rr = [['RTO after 1st attempt', c.R[0], pct(r ? c.R[0] / r : 0)], ['RTO after 2nd attempt', c.R[1], pct(r ? c.R[1] / r : 0)], ['RTO after 3+ attempts', c.R[2], pct(r ? c.R[2] / r : 0)]];
    return '<div><div class="zs-sub"><b>' + esc(title) + '</b></div>' + grid([title, 'Orders', '% of Total', '1st Attempt', '2nd Attempt', '3+ Attempts'], rows, 0, null, true) +
      grid(['Delivered — attempt', 'Orders', '% of Delivered'], dd, 0, null, true) + grid(['RTO — attempt', 'Orders', '% of RTO'], rr, 0, null, true) + '</div>';
  }
  function tableHtml(tb) {
    var rows = tb.rows.map(function (r, ri) { return r.map(function (v, ci) { var f = tb.rowFmt ? tb.rowFmt[ri][ci] : (tb.fmt && tb.fmt[ci]); return typeof v === 'number' ? fv(v, f) : (v == null ? '' : v); }); });
    return '<div class="zs-h">' + esc(tb.title) + '</div>' + (tb.note ? '<div class="zs-sub">' + esc(tb.note) + '</div>' : '') + grid(tb.head, rows, 0, null, true);
  }
  function groupsEditor() {
    return '<div class="zs-groups"><div class="zs-h" style="margin-top:0">Date groups <span class="zs-sub">(orders placed from – to; any dates, any number)</span></div>' +
      A.groups.map(function (g, i) {
        return '<div class="zs-grow" data-gi="' + i + '"><input type="text" class="g-label" placeholder="Name (optional)" value="' + esc(g.label || '') + '"> <input type="date" class="g-from" value="' + esc(g.from || '') + '"> to <input type="date" class="g-to" value="' + esc(g.to || '') + '"> <button class="zs-btn g-del">Remove</button></div>';
      }).join('') + '<div class="zs-grow"><button class="zs-btn" id="g-add">+ Add group</button><button class="zs-btn pri" id="g-run">Show report</button><button class="zs-btn" id="g-xls">Download Excel</button><span id="g-msg"></span></div></div>';
  }
  function readGroups() {
    A.groups = Array.prototype.map.call(document.querySelectorAll('#zs-body .zs-grow[data-gi]'), function (row) {
      return { label: row.querySelector('.g-label').value.trim(), from: row.querySelector('.g-from').value, to: row.querySelector('.g-to').value };
    });
    A.from = $('zs-from').value || A.from; A.to = $('zs-to').value || A.to;
    saveState();
  }
  function query() {
    var g = A.groups.filter(function (x) { return x.from && x.to; });
    return 'from=' + encodeURIComponent(A.from) + '&to=' + encodeURIComponent(A.to) + '&groups=' + encodeURIComponent(JSON.stringify(g));
  }
  function download() {
    readGroups(); var m = $('g-msg'); m.textContent = 'Making the Excel…';
    fetch('/api/cc/ops/attempts/download?' + query(), { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) return r.text().then(function (x) { var e = 'Download failed'; try { e = JSON.parse(x).error || e; } catch (z) {} throw new Error(e); });
      return r.blob();
    }).then(function (b) { var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'Delivery_Attempts_' + A.from + '_to_' + A.to + '.xlsx'; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500); m.textContent = 'Excel downloaded.'; })
      .catch(function (e) { m.textContent = e.message; });
  }
  async function loadAttempts() {
    if (!A.from) loadState();
    bar('Day-wise rows: From <input type="date" id="zs-from" value="' + esc(A.from) + '"> To <input type="date" id="zs-to" value="' + esc(A.to) + '"> ' +
      PAYS.map(function (x) { return '<button class="zs-btn pay' + (A.pay === x[0] ? ' on' : '') + '" data-pay="' + x[0] + '">' + x[1] + '</button>'; }).join(''));
    $('zs-body').innerHTML = groupsEditor() + '<div id="zs-rep"><div class="zs-load">Loading…</div></div>';
    var body = $('zs-body');
    body.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.id === 'g-add') { readGroups(); A.groups.push({ label: '', from: '', to: '' }); saveState(); loadAttempts(); }
      else if (b.classList.contains('g-del')) { readGroups(); A.groups.splice(Number(b.parentNode.dataset.gi), 1); saveState(); loadAttempts(); }
      else if (b.id === 'g-run') { readGroups(); loadAttempts(); }
      else if (b.id === 'g-xls') download();
      else if (b.classList.contains('g-open')) { A.open[b.dataset.k] = !A.open[b.dataset.k]; renderReport(); }
    };
    document.querySelectorAll('#zs-bar .pay').forEach(function (b) { b.onclick = function () { A.pay = b.dataset.pay; saveState(); document.querySelectorAll('#zs-bar .pay').forEach(function (x) { x.classList.toggle('on', x === b); }); if (REP) renderReport(); }; });
    $('zs-from').onchange = $('zs-to').onchange = function () { A.from = $('zs-from').value || A.from; A.to = $('zs-to').value || A.to; saveState(); };
    var mine = ++SEQ;   // two quick clicks: only the newest answer is drawn
    try { var got = await api('/api/cc/ops/attempts?' + query()); if (mine !== SEQ) return; REP = got; renderReport(); }
    catch (e) { if (mine !== SEQ) return; REP = null; $('zs-rep').innerHTML = '<div class="zs-err">Could not load: ' + esc(e.message) + '</div>'; }
  }
  var REP = null, SEQ = 0;
  function renderReport() {
    var R = REP, pay = A.pay, head = ['Group', 'From', 'To'].concat(R.row_head), h = '';
    var cov = R.coverage;
    h += '<div class="zs-sub">' + cov.shipments.toLocaleString('en-IN') + ' shipments loaded (orders placed ' + esc(cov.earliest || '-') + ' to ' + esc(cov.latest || '-') + ')' + (cov.unchecked ? ', ' + cov.unchecked + ' not checked with Shiprocket yet (counted under Other)' : '') + '. Made ' + esc(R.generated_at.slice(0, 16).replace('T', ' ')) + ' UTC.</div>';
    R.skipped.forEach(function (s) { h += '<div class="zs-warn">' + esc(s) + '</div>'; });
    if (R.groups.length) {
      h += '<div class="zs-h">' + (pay === 'cod' ? 'COD' : pay === 'prepaid' ? 'Prepaid' : 'Combined') + ' — by date group</div>';
      h += grid(head, R.groups.map(function (g) { return [g.label, g.from, g.to].concat(cells(g[pay])); }), 0, null, true);
      h += '<div class="zs-grow">' + R.groups.map(function (g, i) { return '<button class="zs-btn g-open' + (A.open['g' + i] ? ' on' : '') + '" data-k="g' + i + '">' + (A.open['g' + i] ? 'Hide ' : 'Open ') + esc(g.label) + '</button>'; }).join('') + '</div>';
      R.groups.forEach(function (g, i) {
        if (!A.open['g' + i]) return;
        h += '<div class="zs-det"><div class="zs-h" style="margin-top:0">' + esc(g.label) + ' · orders placed ' + esc(g.from) + ' to ' + esc(g.to) + '</div><div class="zs-sub">Delivery Attempts</div>' +
          blockHtml('COD', g.cod) + blockHtml('Prepaid', g.prepaid) + blockHtml('Combined', g.all) + '<div class="zs-h">COD analysis</div>' + (g.tables.length ? g.tables.map(tableHtml).join('') : '<div class="zs-sub">No COD orders in this group.</div>') + '</div>';
      });
      R.summary.forEach(function (tb) { h += tableHtml(tb); });
    } else { h += '<div class="zs-sub">No date groups yet: add one above to compare periods.</div>'; }
    h += '<div class="zs-h">' + (pay === 'cod' ? 'COD' : pay === 'prepaid' ? 'Prepaid' : 'Combined') + ' — day by day (order date)</div>';
    if (R.days.length) {
      var rows = R.days.map(function (d) { return [d.day].concat(cells(d[pay])); }); rows.push(['Total'].concat(cells(R.days_total[pay])));
      h += grid(['Order date'].concat(R.row_head), rows, 0, null, true);
    } else h += '<div class="zs-sub">Pick a From and To date for the day-wise rows.</div>';
    $('zs-rep').innerHTML = h;
  }

  async function load() {
    document.querySelectorAll('#zs-tabs .zs-tab').forEach(function (b) { b.classList.toggle('on', b.dataset.k === cur); });
    $('zs-note').textContent = NOTES[cur];
    if (cur === 'delivery') return loadAttempts();
    $('zs-body').onclick = null;
    $('zs-body').innerHTML = '<div class="zs-load">Loading…</div>';
    try {
      if (cur === 'awb') {
        var d = await api('/api/cc/ops/sheet?tab=awb&page=' + awbPage + (awbQ ? '&q=' + encodeURIComponent(awbQ) : ''));
        var pages = Math.max(1, Math.ceil(d.total / 200));
        bar('<input id="zs-q" placeholder="Search AWB or order number" value="' + esc(awbQ) + '"><button class="zs-btn" id="zs-find">Search</button>' +
          '<span>' + d.total.toLocaleString('en-IN') + ' AWBs · page ' + (d.page + 1) + ' of ' + pages + '</span>' +
          '<button class="zs-btn" id="zs-prev"' + (d.page <= 0 ? ' disabled' : '') + '>Previous</button><button class="zs-btn" id="zs-next"' + (d.page + 1 >= pages ? ' disabled' : '') + '>Next</button>');
        $('zs-find').onclick = function () { awbQ = $('zs-q').value.trim(); awbPage = 0; load(); };
        $('zs-q').onkeydown = function (e) { if (e.key === 'Enter') $('zs-find').onclick(); };
        $('zs-prev').onclick = function () { awbPage--; load(); };
        $('zs-next').onclick = function () { awbPage++; load(); };
        $('zs-body').innerHTML = grid(d.headers, d.rows, 2 + d.page * 200);
        return;
      }
      var s = await api('/api/cc/ops/sheet?tab=' + cur + '&from=' + encodeURIComponent(fFrom) + '&to=' + encodeURIComponent(fTo) + (fOld ? '&old=1' : ''));
      var rows = s.rows.map(function (r) { var c = r.cells.slice(); if (cur === 'hourly') c[0] = stamp(c[0]); return c; });
      bar('From <input type="date" id="zs-from" value="' + esc(fFrom) + '" min="2026-11-19"> To <input type="date" id="zs-to" value="' + esc(fTo) + '">' +
        '<button class="zs-btn" id="zs-apply">Show</button><label><input type="checkbox" id="zs-old"' + (fOld ? ' checked' : '') + '> Show old sheet rows</label>' +
        '<span>' + rows.length + ' rows</span><button class="zs-btn" id="zs-end">Go to last row</button>');
      $('zs-apply').onclick = function () { fFrom = $('zs-from').value || '2026-11-19'; fTo = $('zs-to').value || ''; load(); };
      $('zs-old').onchange = function () { fOld = this.checked; load(); };
      $('zs-body').innerHTML = grid(s.headers, rows, 2, s.rows.map(function (r) { return r.source; }));
      $('zs-end').onclick = function () { var g = document.querySelector('#zs-body .zs-grid'); if (g) g.scrollTop = g.scrollHeight; };
    } catch (e) { $('zs-body').innerHTML = '<div class="zs-err">Could not load: ' + esc(e.message) + '</div>'; bar(''); }
  }
  document.querySelectorAll('#zs-tabs .zs-tab').forEach(function (b) { b.onclick = function () { cur = b.dataset.k; load(); }; });

  var loaded = false;
  t.addEventListener('click', function () {
    document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
    document.querySelectorAll('.pane').forEach(function (x) { x.classList.remove('active'); });
    t.classList.add('active'); p.classList.add('active');
    if (!loaded) { loaded = true; load(); }
  });
})();
