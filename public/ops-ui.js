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
    '.zs-grid td.tx{text-align:left}.zs-grid .rn{background:var(--ds-surface-2);color:var(--ds-muted);text-align:center;font-weight:600;min-width:34px;position:sticky;left:0}' +
    '.zs-grid thead .rn{z-index:2}.zs-note{font-size:0.75rem;color:var(--ds-muted);line-height:1.5;margin-top:8px}' +
    '.zs-err{background:var(--ds-danger-tint);color:var(--ds-danger);border-radius:8px;padding:10px 12px;font-size:0.875rem}.zs-load{padding:30px;text-align:center;color:var(--ds-muted)}';
  var stl = document.createElement('style'); stl.textContent = css; document.head.appendChild(stl);

  var TABS = [['delivery', 'Delivery Dashboard'], ['hourly', 'Hourly Orders'], ['daily', 'Daily Dashboard'], ['awb', 'AWB Cache']];
  var NOTES = {
    delivery: 'A row at 10 AM (MORNING_DELIVERY) and at 8 PM (EOD_DELIVERY), as in the sheet. Rows up to 1 Dec morning are copied from the sheet; later rows are made by the CRM, which checks every parcel with Shiprocket (Untracked stays near 0). An attempt = a day with an out-for-delivery scan. 1st Att Del Rate = of the parcels that went out for the first time that day, the share delivered that day.',
    hourly: 'A row every hour: orders placed since the previous row (all Shopify orders; COD = Shopify payment COD). Rows up to 1 Dec 4 PM are copied from the sheet.',
    daily: 'A row at 10 AM (MORNING) and at 8 PM (EOD). MORNING: yesterday\'s orders and their COD confirmation so far. EOD: today\'s orders\' COD confirmation, plus today\'s pickups and deliveries. COD confirmation numbers are the CRM ledger (same as every CRM page). COD OFD WA Sent stays blank: the CRM does not send that message. The first 4 rows are copied from the sheet.',
    awb: 'Every AWB the CRM tracks (last 40 days), checked with Shiprocket. Delivered, RTO delivered and lost parcels are not checked again.'
  };
  var cur = 'delivery', awbQ = '', awbPage = 0;

  p.innerHTML = '<div class="zs"><div class="zs-title">Zenjeevani Daily Ops Report</div><div class="zs-tabs" id="zs-tabs">' +
    TABS.map(function (x) { return '<button class="zs-tab" data-k="' + x[0] + '">' + esc(x[1]) + '</button>'; }).join('') +
    '</div><div id="zs-bar" class="zs-bar"></div><div id="zs-body"></div><div class="zs-note" id="zs-note"></div></div>';

  function isNum(v) { return v !== '' && v != null && !isNaN(Number(String(v).replace('%', ''))); }
  function stamp(v) {   // the sheet shows Hourly Orders time as M/D/YYYY H:mm:ss (India time)
    var d = new Date(v); if (isNaN(d)) return v;
    var s = new Date(d.getTime() + 19800000).toISOString();
    return Number(s.slice(5, 7)) + '/' + Number(s.slice(8, 10)) + '/' + s.slice(0, 4) + ' ' + Number(s.slice(11, 13)) + ':' + s.slice(14, 19);
  }
  function grid(headers, rows, firstRowNo) {
    var h = '<div class="zs-grid"><table><thead><tr><th class="rn">1</th>' + headers.map(function (x) { return '<th>' + esc(x) + '</th>'; }).join('') + '</tr></thead><tbody>';
    rows.forEach(function (r, i) {
      h += '<tr><td class="rn">' + (firstRowNo + i) + '</td>' + headers.map(function (_, j) {
        var v = r[j] == null ? '' : r[j];
        return '<td class="' + (isNum(v) ? '' : 'tx') + '">' + esc(v) + '</td>';
      }).join('') + '</tr>';
    });
    return h + '</tbody></table></div>';
  }
  function bar(html) { $('zs-bar').innerHTML = html || ''; }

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
      var s = await api('/api/cc/ops/sheet?tab=' + cur);
      var rows = s.rows.map(function (r) { var c = r.cells.slice(); if (cur === 'hourly') c[0] = stamp(c[0]); return c; });
      bar('<span>' + rows.length + ' rows</span><button class="zs-btn" id="zs-end">Go to last row</button>');
      $('zs-body').innerHTML = grid(s.headers, rows, 2);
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
