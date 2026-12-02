/* Admin "Zenjeevani Daily Ops" (owner 2026-12-01: "same to same as the sheet"). The Google Sheet "Zenjeevani Daily Ops Report" inside the CRM:
   the same tabs (Delivery Dashboard, Hourly Orders, Daily Dashboard, AWB Cache), the same columns in the same order, rows added at the same times.
   Data: /api/cc/ops/sheet?tab=delivery|hourly|daily|awb (lib/opsSheet.js). Uses helpers from admin.html ($, esc, api). Lands under "More reports". */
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
    '.zs-btn:disabled{opacity:.45;cursor:default}' +
    '.zs-grid{overflow:auto;max-height:72vh;border:1px solid var(--ds-border-strong);background:var(--ds-surface)}' +
    '.zs-grid table{border-collapse:collapse;font-size:0.8125rem;font-variant-numeric:tabular-nums}' +
    '.zs-grid th,.zs-grid td{border:1px solid var(--ds-border);padding:4px 8px;white-space:nowrap;text-align:right}' +
    '.zs-grid thead th{position:sticky;top:0;background:var(--ds-surface-2);font-weight:800;color:var(--ds-text);text-align:left;z-index:1}' +
    '.zs-grid td.tx{text-align:left}.zs-grid td.pc{background:var(--ds-brand-tint, rgba(99,102,241,.08));font-weight:700}.zs-grid thead th.pc{background:var(--ds-brand-tint, rgba(99,102,241,.14))}.zs-grid .rn{background:var(--ds-surface-2);color:var(--ds-muted);text-align:center;font-weight:600;min-width:34px;position:sticky;left:0}' +
    '.zs-grid thead .rn{z-index:2}.zs-grid .rn.s-rebuilt{font-style:italic}.zs-grid .rn.s-sheet{text-decoration:line-through}.zs-bar label{display:flex;gap:6px;align-items:center;cursor:pointer}.zs-bar input[type=date],.zs-bar input[type=checkbox]{min-width:0}.zs-note{font-size:0.75rem;color:var(--ds-muted);line-height:1.5;margin-top:8px}' +
    '.zs-grid td.dl{cursor:pointer;text-decoration:underline dotted;color:var(--ds-brand)}.zs-grid td.dl:hover{outline:2px solid var(--ds-brand);outline-offset:-2px}' +
    '.zs-dh{margin:14px 0 8px;font-size:0.875rem;display:flex;gap:10px;align-items:center;flex-wrap:wrap}.zs-grid a{color:var(--ds-brand)}' +
    '.zs-err{background:var(--ds-danger-tint);color:var(--ds-danger);border-radius:8px;padding:10px 12px;font-size:0.875rem}.zs-load{padding:30px;text-align:center;color:var(--ds-muted)}';
  var stl = document.createElement('style'); stl.textContent = css; document.head.appendChild(stl);

  var TABS = [['delivery', 'Delivery Dashboard'], ['hourly', 'Hourly Orders'], ['daily', 'Daily Dashboard'], ['awb', 'AWB Cache']];
  var NOTES = {
    delivery: 'Every day from 19 Nov: a row at 10 AM (MORNING_DELIVERY) and at 8 PM (EOD_DELIVERY). From today the rows are taken live at those times; earlier days (row number in italics) are rebuilt from each parcel\'s Shiprocket scans as they stood at 10 AM / 8 PM that day. Every parcel is checked, so Untracked stays near 0. An attempt = a day with an out-for-delivery scan. 1st Att Del Rate = of the parcels that went out for the first time that day, the share delivered that day. On the 8 PM rows each delivery count sits in a group of three: Went Out (every parcel with an "out for delivery" scan that day on that attempt, delivered or not) | Delivered | Del % (shaded) = Delivered ÷ Went Out. The "(still out)" OFD columns are different: only the parcels still out for delivery at 10 AM / 8 PM. Click any underlined number to see the AWBs behind it, each linked to Shiprocket tracking. All numbers come from the Shiprocket tracking API, scan by scan. Tick "Show old sheet rows" to also see the Google Sheet\'s own rows (struck-out row numbers).',
    hourly: 'Every hour of every day from 19 Nov. Timestamp = the end of the hour; the numbers = orders placed in that hour (all Shopify orders; COD = Shopify payment COD; Revenue = order totals). Tick "Show old sheet rows" to also see the Google Sheet\'s own rows.',
    daily: 'Every day from 19 Nov: a row at 10 AM (MORNING) and at 8 PM (EOD). MORNING: yesterday\'s orders and their COD confirmation. EOD: today\'s orders\' COD confirmation, plus today\'s pickups and deliveries. COD confirmation = the CRM ledger (same as every CRM page); on rebuilt past days (row number in italics) it shows the final numbers. COD OFD WA Sent stays blank: the CRM does not send that message.',
    awb: 'Every AWB the CRM tracks (last 40 days), checked with Shiprocket. Delivered, RTO delivered and lost parcels are not checked again.'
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
  function grid(headers, rows, firstRowNo, srcs) {
    var pc = headers.map(function (x) { return / %$/.test(x); });   // the % columns sit right after their Delivered column, lightly shaded
    var h = '<div class="zs-grid"><table><thead><tr><th class="rn">1</th>' + headers.map(function (x, j) { return '<th' + (pc[j] ? ' class="pc"' : '') + '>' + esc(x) + '</th>'; }).join('') + '</tr></thead><tbody>';
    rows.forEach(function (r, i) {
      var sc = srcs ? srcs[i] : '';
      h += '<tr><td class="rn' + (sc ? ' s-' + sc : '') + '" title="' + (SRC[sc] || '') + '">' + (firstRowNo + i) + '</td>' + headers.map(function (_, j) {
        var v = r[j] == null ? '' : r[j];
        return '<td data-r="' + i + '" data-j="' + j + '" class="' + (pc[j] ? 'pc' : isNum(v) ? '' : 'tx') + '">' + esc(v) + '</td>';
      }).join('') + '</tr>';
    });
    return h + '</tbody></table></div>';
  }
  function bar(html) { $('zs-bar').innerHTML = html || ''; }

  // Click a Went Out / Delivered / % number on an 8 PM row: the AWBs behind it, each with a link to Shiprocket tracking.
  var DRILL = /(Went Out( (1st|2nd|3rd\+))?|Delivered|Del (1st|2nd|3rd\+)( %)?|Del %)$/;
  async function drill(day, h) {
    var box = $('zs-drill'); box.innerHTML = '<div class="zs-load">Loading the AWBs…</div>';
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var pay = /^COD/.test(h) ? 'cod' : /^Prepaid/.test(h) ? 'prepaid' : 'all';
    var att = /1st/.test(h) ? 1 : /2nd/.test(h) ? 2 : /3rd/.test(h) ? 3 : 0;
    var onlyDel = /Delivered$|Del (1st|2nd|3rd\+)$/.test(h);
    try {
      var d = await api('/api/cc/ops/drill?day=' + encodeURIComponent(day));
      var list = d.rows.filter(function (x) { return (pay === 'all' || x.pay === pay) && (!att || Math.min(x.attempt, 3) === att) && (!onlyDel || x.delivered); });
      list.sort(function (a, b) { return (b.delivered - a.delivered) || (a.attempt - b.attempt); });
      var del = list.filter(function (x) { return x.delivered; }).length;
      var who = (pay === 'all' ? 'COD + Prepaid' : pay === 'cod' ? 'COD' : 'Prepaid') + (att ? ', attempt ' + (att === 3 ? '3 or more' : att) : ', all attempts');
      var head = '<div class="zs-dh"><b>' + esc(day) + ' · ' + esc(who) + '</b> — ' + (onlyDel ? del + ' delivered' : list.length + ' went out, ' + del + ' delivered' + (list.length ? ' = ' + (del * 100 / list.length).toFixed(1) + '%' : '')) +
        ' <button class="zs-btn" id="zs-dclose">Close</button></div>';
      var t = '<div class="zs-grid" style="max-height:60vh"><table><thead><tr><th class="rn">#</th><th>AWB</th><th>Order#</th><th>Courier</th><th>Attempt</th><th>Delivered that day</th><th>Status at 8 PM</th><th>Status now</th><th>Scans that day (India time)</th></tr></thead><tbody>' +
        list.map(function (x, i) { return '<tr><td class="rn">' + (i + 1) + '</td><td class="tx"><a target="_blank" rel="noopener" href="https://shiprocket.co/tracking/' + encodeURIComponent(x.awb) + '">' + esc(x.awb) + '</a></td><td class="tx">' + esc(x.order) + '</td><td class="tx">' + esc(x.courier) +
          '</td><td>' + x.attempt + '</td><td class="tx">' + (x.delivered ? 'Yes' : 'No') + '</td><td class="tx">' + esc(x.status_then) + '</td><td class="tx">' + esc(x.status_now) + '</td><td class="tx" style="white-space:normal;min-width:380px">' + esc(x.scans_that_day.join(' → ')) + '</td></tr>'; }).join('') +
        '</tbody></table></div>';
      box.innerHTML = head + t;
      $('zs-dclose').onclick = function () { box.innerHTML = ''; };
    } catch (e) { box.innerHTML = '<div class="zs-err">Could not load: ' + esc(e.message) + '</div>'; }
  }

  async function load() {
    document.querySelectorAll('#zs-tabs .zs-tab').forEach(function (b) { b.classList.toggle('on', b.dataset.k === cur); });
    $('zs-note').textContent = NOTES[cur];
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
      $('zs-body').innerHTML = grid(s.headers, rows, 2, s.rows.map(function (r) { return r.source; })) + '<div id="zs-drill"></div>';
      if (cur === 'delivery') {
        rows.forEach(function (c, i) { if (c[1] !== 'EOD_DELIVERY') return;
          s.headers.forEach(function (h, j) { if (DRILL.test(h) && c[j] !== '') { var td = document.querySelector('#zs-body td[data-r="' + i + '"][data-j="' + j + '"]'); if (td) td.classList.add('dl'); } }); });
        document.querySelector('#zs-body .zs-grid').onclick = function (e) {
          var td = e.target.closest('td.dl'); if (!td) return;
          drill(rows[td.dataset.r][0], s.headers[td.dataset.j]);
        };
      }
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
