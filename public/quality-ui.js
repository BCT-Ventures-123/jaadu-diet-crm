/* Admin: the four menu groups and the screens Today, Call quality, Links and Agent OS. Uses window.MNC. */
(function () {
  var M = window.MNC, esc = M.esc, card = M.card;
  var css = '.qa-groups{display:flex;flex-wrap:wrap;gap:8px;padding:10px 16px 0}.qa-groups button{min-height:44px;padding:8px 16px;border-radius:999px;border:1px solid var(--ds-border);background:var(--ds-surface);color:var(--ds-text);font:700 .875rem "Plus Jakarta Sans",system-ui,sans-serif;cursor:pointer}.qa-groups button.on{background:#0C231D;border-color:#0C231D;color:#fff}' +
    '.qa-k{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:12px}.qa-k button{text-align:left;min-height:44px;background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:14px;padding:14px;cursor:pointer;color:var(--ds-text);font:inherit;min-width:0}' +
    '.qa-k .l{font:700 .8125rem "Plus Jakarta Sans",system-ui,sans-serif}.qa-k .v{display:block;font:800 2rem "Plus Jakarta Sans",system-ui,sans-serif;font-variant-numeric:tabular-nums;margin:4px 0}.qa-k .d{display:block;font-size:.75rem;color:var(--ds-muted);margin-top:6px}' +
    '.qa-mono{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:.8125rem}.qa-act{display:flex;gap:6px;flex-wrap:wrap}.qa-act button{min-height:44px;padding:6px 14px;border-radius:10px;border:1px solid var(--ds-border-strong,#C2CFC8);background:var(--ds-surface);color:var(--ds-text);font:600 .8125rem Inter,system-ui,sans-serif;cursor:pointer}' +
    '.qa-t{width:100%;border-collapse:collapse;font-size:.875rem}.x .qa-t th,.x .qa-t td{text-align:left;white-space:normal;padding:8px 6px;border-bottom:1px solid var(--ds-border);vertical-align:top;overflow-wrap:anywhere}.qa-t th{font-size:.75rem;color:var(--ds-muted)}' +
    '.qa-text{white-space:pre-wrap;background:var(--ds-surface);border:1px solid var(--ds-border);border-radius:10px;padding:12px;font-size:.875rem;line-height:1.6}.qa-ta{width:100%;min-height:320px;font-family:"JetBrains Mono",monospace;font-size:.75rem}' +
    '@media(max-width:768px){.qa-t thead{display:none}.qa-t,.qa-t tbody,.qa-t tr,.qa-t td{display:block;width:100%}.qa-t tr{border:1px solid var(--ds-border);border-radius:12px;padding:8px 10px;margin:8px 0;background:var(--ds-surface)}.qa-t td{border:0;padding:4px 0}.qa-t td[data-label]:before{content:attr(data-label);display:block;font-size:.6875rem;font-weight:700;color:var(--ds-muted)}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function when(t) { return t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'; }
  function call(url, body) {
    return fetch(url, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error ' + r.status); return d; }); });
  }
  // rows are lists of ready-escaped cells
  function table(heads, rows, empty) {
    if (!rows.length) return '<div class="sub">' + empty + '</div>';
    return '<table class="qa-t"><thead><tr>' + heads.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c, i) { return '<td data-label="' + heads[i] + '">' + c + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
  }
  function kpi(key, label, value, tone, state, def) {
    return '<button type="button" data-kpi="' + key + '" title="' + esc(def) + '"><span class="l">' + label + '</span><span class="v">' + value + '</span>' + M.pill(tone, state) + '<span class="d">' + def + '</span></button>';
  }
  function screen(el, load) {
    var run = function () {
      load(el).catch(function (e) { el.innerHTML = '<div class="x"><div class="stop">Could not load: ' + esc(e.message) + '</div></div>'; });
    };
    return run;
  }
  function act(el, fn, reload) {
    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-do]'); if (!b) return;
      var p = fn(b.getAttribute('data-do'), b.getAttribute('data-id'), b);
      if (p) { b.disabled = true; p.then(reload, function (x) { b.disabled = false; alert(x.message); }); }
    });
  }

  // ---------------------------------------------------------------- Today's action
  function today(el) {
    var data;
    var run = screen(el, function () {
      return call('/api/admin/agent-os/today').then(function (d) {
        data = d;
        var n = function (l) { return l.length; };
        el.innerHTML = '<div class="x"><div class="pills">' + M.cutoffPill() + M.pill('', 'as of ' + when(d.as_of)) + '</div><div class="qa-k">' +
          kpi('pending_cutoff', 'Open orders for today’s dispatch', n(d.pending_cutoff), n(d.pending_cutoff) ? 'warn' : 'good', n(d.pending_cutoff) ? 'TO CALL' : 'CLEAR', 'COD tea orders still pending, placed before 2 PM today (last 7 days). No duplicates, do-not-call or blacklisted numbers.') +
          kpi('overdue_callbacks', 'Overdue callbacks', n(d.overdue_callbacks), n(d.overdue_callbacks) ? 'bad' : 'good', n(d.overdue_callbacks) ? 'LATE' : 'ON TIME', 'Pending orders whose promised callback time passed more than 15 minutes ago.') +
          kpi('fatal_flags', 'Open fatal call flags', n(d.fatal_flags), n(d.fatal_flags) ? 'bad' : 'good', n(d.fatal_flags) ? 'REVIEW' : 'NONE', 'Suspected fake confirmation, health claim, wrong price or rudeness, not yet upheld or dismissed. Needs call audit to be on.') +
          kpi('ship_holds', 'Hold before shipping', n(d.ship_holds), n(d.ship_holds) ? 'bad' : 'good', n(d.ship_holds) ? 'CHECK CALL' : 'NONE', 'Unshipped orders with an open suspected fake confirmation. Marked HOLD on the ship list; nothing is cancelled.') +
          '</div></div>';
      });
    });
    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-kpi]'); if (!b || !data) return;
      var key = b.getAttribute('data-kpi'), rows = data[key], flags = key === 'fatal_flags' || key === 'ship_holds';
      var html = flags
        ? table(['Order', 'Flag', 'Caller', 'Why'], rows.map(function (r) { return ['<span class="qa-mono">' + esc(r.order_name || '—') + '</span>', esc(r.flag_type.replace(/_/g, ' ')), esc(r.caller || '—'), esc(r.evidence || '')]; }), 'Nothing here.')
        : key === 'overdue_callbacks'
          ? table(['Order', 'Callback was due', 'Team', 'Note'], rows.map(function (r) { return ['<span class="qa-mono">' + esc(r.order_name) + '</span>', esc(when(r.callback_at)), esc(r.assigned_to || '—'), esc(r.callback_note || '')]; }), 'Nothing here.')
          : table(['Order', 'Ordered', 'Amount', 'Attempts', 'Team'], rows.map(function (r) { return ['<span class="qa-mono">' + esc(r.order_name) + '</span>', esc(when(r.order_at)), '<span class="qa-mono">₹' + esc(r.total_price) + '</span>', esc(r.call_attempts || 0), esc(r.assigned_to || '—')]; }), 'Nothing here.');
      M.drawer(b.querySelector('.l').textContent + ' (' + rows.length + ')', html);
    });
    return run;
  }

  // ---------------------------------------------------------------- Quality & coaching
  function quality(el) {
    var cache = {};
    var run = screen(el, function () {
      return Promise.all([call('/api/admin/qa/scores'), call('/api/admin/qa/flags'), call('/api/admin/training/overview')]).then(function (all) {
        var s = all[0], f = all[1].flags, t = all[2];
        cache = { scores: s.scores, rules: s.rules };
        var passed = s.scores.filter(function (x) { return x.passed; }).length;
        el.innerHTML = '<div class="x">' +
          M.tiles([M.tile('Calls scored', s.scores.length, 'latest 200'), M.tile('Passed', s.scores.length ? M.p(passed / s.scores.length * 100) : '—', passed + ' of ' + s.scores.length), M.tile('Open flags', f.length, 'need a decision'), M.tile('Queued', (s.queue.filter(function (q) { return q.qa_status === 'queued'; })[0] || {}).n || 0, 'for tonight')]) +
          card('Flags to decide', 'A flag is a suspicion. Listen or read before you decide. Dismiss teaches the scorer to ignore the same wording.', table(['Flag', 'Order', 'Caller', 'What was found', 'Decide'], f.map(function (r) {
            return [M.pill(r.severity === 'fatal' ? 'bad' : 'warn', esc(r.flag_type.replace(/_/g, ' '))), '<span class="qa-mono">' + esc(r.order_name || '—') + '</span>', esc(r.caller || '—'), esc(r.evidence || ''), '<span class="qa-act"><button data-do="uphold" data-id="' + r.id + '">Uphold</button><button data-do="dismiss" data-id="' + r.id + '">Dismiss</button></span>'];
          }), 'No open flags.')) +
          card('Scored calls', 'Text has phone numbers, addresses and order numbers removed.', '<div class="qa-act" style="margin-bottom:8px"><button data-do="sample">Queue 20 calls for audit</button></div>' + table(['When', 'Caller', 'Order', 'Score', 'Open'], s.scores.map(function (r) {
            return [esc(when(r.created_at)), esc(r.caller || '—'), '<span class="qa-mono">' + esc(r.order_name || '—') + '</span>', M.pill(r.passed ? 'good' : 'bad', r.score + (r.review_status !== 'unreviewed' ? ' · ' + r.review_status : '')), '<span class="qa-act"><button data-do="open" data-id="' + r.id + '">Transcript</button></span>'];
          }), 'No calls scored yet. Call audit is off until you turn it on.')) +
          card('Training clips waiting', 'Callers only see clips you approve.', table(['Kind', 'Score', 'Text', 'Status'], t.library.map(function (c) {
            return [esc(c.kind), c.score, esc(c.excerpt), c.status === 'pending_approval' ? '<span class="qa-act"><button data-do="approve" data-id="' + c.id + '">Approve</button><button data-do="reject" data-id="' + c.id + '">Reject</button></span>' : esc(c.status)];
          }), 'No clips proposed yet.')) +
          card('Caller certification', '', table(['Caller', 'Certified', 'Best quiz', 'Read last card'], t.callers.map(function (c) { return [esc(c.display_name), M.pill(c.is_certified ? 'good' : 'warn', c.is_certified ? 'YES' : 'NO'), c.best_quiz == null ? '—' : c.best_quiz + '%', esc(when(c.last_ack))]; }), 'No caller logins.')) +
          card('Scoring words learned', '', table(['Flag', 'Words', 'Rule', 'By'], s.rules.map(function (r) { return [esc(r.flag_type.replace(/_/g, ' ')), esc(r.phrase), esc(r.action), esc(r.created_by || '—')]; }), 'Nothing learned yet.')) + '</div>';
      });
    });
    act(el, function (what, id) {
      if (what === 'uphold' || what === 'dismiss') return call('/api/admin/qa/flags/' + id + '/resolve', { action: what });
      if (what === 'approve' || what === 'reject') return call('/api/admin/training/library/' + id + '/approve', { reject: what === 'reject' });
      if (what === 'sample') return call('/api/admin/qa/run-sample', { limit: 20 }).then(function (r) { alert(r.queued + ' calls queued. They run ' + r.will_run + '.'); });
      if (what === 'open') {
        var r = cache.scores.filter(function (x) { return String(x.id) === id; })[0]; if (!r) return;
        var m = r.audio_metrics_json || {};
        M.drawer('Call ' + (r.order_name || '') + ' · ' + r.score + '/100', card('Audio', '', '<div class="sub">Talk ' + esc(r.talk_secs) + 's · silence ' + esc(m.silence_pct) + '% · longest gap ' + esc(m.longest_silence_secs) + 's · loud spikes ' + esc(m.peak_spike_count) + (m.abrupt_end ? ' · ended abruptly' : '') + '</div>') +
          card('Checklist', '', table(['Item', 'Points', 'Heard'], (r.items_json || []).map(function (i) { return [esc(i.label), i.weight, M.pill(i.passed ? 'good' : 'bad', i.passed ? 'YES' : 'NO')]; }), '')) +
          card('Transcript', 'One mixed channel: agent and customer are not separated.', '<div class="qa-text">' + esc(r.transcript_redacted || '') + '</div>') +
          card('Your decision', '', '<div class="qa-act"><button id="qaUp">Score is right</button><button id="qaOv">Change score</button></div>'));
        var send = function (body) { call('/api/admin/qa/scores/' + r.id + '/review', body).then(function () { M.closeDrawer(); run(); }, function (e) { alert(e.message); }); };
        document.getElementById('qaUp').onclick = function () { send({ action: 'uphold' }); };
        document.getElementById('qaOv').onclick = function () { var v = prompt('Correct score (0 to 100)'); if (v !== null && v !== '') send({ action: 'override', score: Number(v), note: prompt('Why?') || '' }); };
      }
    }, function () { run(); });
    return run;
  }

  // ---------------------------------------------------------------- IVR and WhatsApp handling
  function channels(el) {
    var data, days = 7;
    var run = screen(el, function () {
      return call('/api/admin/audit/channels?days=' + days).then(function (d) {
        data = d;
        var block = function (title, part, tiles) {
          return card(title, 'Last ' + d.days + ' days. Press a box to see the orders.', M.tiles(tiles) + '<div class="qa-k">' + part.checks.map(function (c) {
            return kpi(c.key, esc(c.label), c.rows.length, c.rows.length ? 'bad' : 'good', c.rows.length ? 'FIX' : 'OK', esc(c.meaning));
          }).join('') + '</div>');
        };
        var w = d.whatsapp.stats, i = d.ivr.stats, n = function (v) { return v == null ? '—' : v; };
        el.innerHTML = '<div class="x"><div class="qa-act">' + [1, 7, 30].map(function (x) { return '<button data-do="days" data-id="' + x + '">' + (x === 1 ? 'Last 24 hours' : x + ' days') + '</button>'; }).join('') + '</div>' +
          block('IVR calls', d.ivr, [M.tile('Placed', n(i.placed)), M.tile('Picked up', n(i.answered), 'per provider log'), M.tile('Pressed 1 / 2 / 3', n(i.pressed_1) + ' / ' + n(i.pressed_2) + ' / ' + n(i.pressed_3)), M.tile('Average on line', i.avg_secs == null ? '—' : i.avg_secs + ' s')]) +
          '<div class="sub">Provider call log received up to ' + esc(when(d.provider_log_up_to)) + '.</div>' +
          block('WhatsApp', d.whatsapp, [M.tile('Sent', n(w.sent)), M.tile('Delivered', n(w.delivered)), M.tile('Read', n(w.read)), M.tile('Failed', n(w.failed))]) + '</div>';
      });
    });
    el.addEventListener('click', function (e) {
      var k = e.target.closest('[data-kpi]');
      if (k && data) {
        var c = data.ivr.checks.concat(data.whatsapp.checks).filter(function (x) { return x.key === k.getAttribute('data-kpi'); })[0];
        M.drawer(c.label + ' (' + c.rows.length + ')', '<div class="sub">' + esc(c.meaning) + '</div>' + table(['Order', 'When', 'Detail', 'Recording'], c.rows.map(function (r) {
          return ['<span class="qa-mono">' + esc(r.order_name || '—') + '</span>', esc(when(r.at)), esc(r.detail || '') + (r.transcript ? '<div class="qa-text">' + esc(r.transcript) + '</div>' : ''),
            r.recording ? '<audio controls preload="none" style="max-width:100%" src="/api/admin/audit/ivr/recording/' + encodeURIComponent(r.recording) + '"></audio>' : '—'];
        }), 'Nothing here.'));
      }
      var b = e.target.closest('[data-do="days"]');
      if (b) { days = Number(b.getAttribute('data-id')); run(); }
    });
    return run;
  }

  // ---------------------------------------------------------------- Links
  function links(el) {
    var run = screen(el, function () {
      return call('/api/admin/wa/link-audits').then(function (d) {
        el.innerHTML = '<div class="x">' + card('Link check', 'Opens each link and reads only the status. No message is sent. Daily run is ' + (d.enabled ? 'on' : 'off') + '.',
          '<div class="qa-act" style="margin-bottom:8px"><button data-do="run">Check now</button></div>' + table(['Problem', 'Type', 'Where', 'Link', 'Detail'], d.rows.map(function (r) {
            return [M.pill('bad', esc(r.problem.replace(/_/g, ' '))), esc(r.kind.replace(/_/g, ' ')), esc(r.source || ''), '<span class="qa-mono">' + esc(r.url || '—') + '</span>', esc((r.http_status ? 'HTTP ' + r.http_status + ' ' : '') + (r.detail || ''))];
          }), 'No problem recorded in the last check.')) + '</div>';
      });
    });
    act(el, function (what) { if (what === 'run') return call('/api/admin/wa/link-audits/run', {}).then(function (r) { alert(r.checked + ' links checked, ' + r.problems + ' problem(s).'); }); }, function () { run(); });
    return run;
  }

  // ---------------------------------------------------------------- Agent OS
  function agentos(el) {
    var products = [];
    var run = screen(el, function () {
      return Promise.all([call('/api/admin/agent-os/registry'), call('/api/admin/agent-os/products')]).then(function (all) {
        var d = all[0]; products = all[1].products;
        var subs = d.agents.filter(function (a) { return a.kind === 'sub'; });
        var built = subs.filter(function (a) { return a.implemented; }).length;
        var groups = d.agents.filter(function (a) { return a.kind === 'supervisor'; });
        el.innerHTML = '<div class="x">' + M.tiles([M.tile('Sub-agents built', built + ' of ' + subs.length, 'the rest are planned'), M.tile('AI cost, 7 days', '₹' + d.runs.reduce(function (s, r) { return s + (r.cost_inr || 0); }, 0), 'all on our own server'), M.tile('Errors, 7 days', d.runs.reduce(function (s, r) { return s + r.errors; }, 0), 'all agents'), M.tile('Phone sync', when((d.sync.filter(function (x) { return x.name === 'last_sync_at'; })[0] || {}).updated_at), '9ance calls')]) +
          groups.map(function (g) {
            return card(esc(g.name), '', table(['Agent', 'What it does', 'Server setting', 'State'], subs.filter(function (a) { return a.parent_key === g.key; }).map(function (a) {
              return ['<b>' + esc(a.name) + '</b>', esc(a.description || ''), a.env_flag ? '<span class="qa-mono">' + esc(a.env_flag) + '</span> ' + esc(a.server_switch) : '—',
                !a.implemented ? M.pill('', 'PLANNED') : '<span class="qa-act"><button data-do="' + (a.mode === 'off' ? 'on' : 'off') + '" data-id="' + esc(a.key) + '">' + (a.mode === 'off' ? 'Off · turn on' : 'On · turn off') + '</button></span>'];
            }), ''));
          }).join('') +
          card('Runs, last 7 days', '', table(['Agent', 'Runs', 'Errors', 'Last run'], d.runs.map(function (r) { return [esc(r.agent_name), r.runs, r.errors, esc(when(r.last_run))]; }), 'No runs yet.')) +
          card('Products', 'The call checklist and words for each product. A new product is added here, with no code change.', table(['Product', 'Pass mark', 'Checklist', 'Edit'], products.map(function (p) { return ['<b>' + esc(p.name) + '</b> <span class="qa-mono">' + esc(p.key) + '</span>', p.pass_score, p.rubric.length + ' items', '<span class="qa-act"><button data-do="edit" data-id="' + esc(p.key) + '">Open</button></span>']; }), 'No product profile.')) +
          card('Backup drill', 'Run once a week on the server. It restores the newest backup into a throw-away database and compares row counts.', '<div class="qa-mono">scripts/verify_backup_restore.sh</div>') + '</div>';
      });
    });
    act(el, function (what, id) {
      if (what === 'on' || what === 'off') return call('/api/admin/agent-os/registry/' + encodeURIComponent(id) + '/mode', { mode: what === 'on' ? 'rules' : 'off' });
      if (what === 'edit') {
        var p = products.filter(function (x) { return x.key === id; })[0];
        M.drawer('Product ' + p.name, '<textarea class="qa-ta" id="qaProd"></textarea><div class="qa-act"><button id="qaSave">Save</button></div><div class="sub">To add a product, change "key" and "name" and save. Weights must add up to 100.</div>');
        document.getElementById('qaProd').value = JSON.stringify({ key: p.key, name: p.name, price_tolerance: p.price_tolerance, pass_score: p.pass_score, links: p.links, rubric: p.rubric, lexicon: p.lexicon }, null, 2);
        document.getElementById('qaSave').onclick = function () {
          var body; try { body = JSON.parse(document.getElementById('qaProd').value); } catch (e) { alert('That is not valid JSON: ' + e.message); return; }
          call('/api/admin/agent-os/products', body).then(function () { M.closeDrawer(); run(); }, function (e) { alert(e.message); });
        };
      }
    }, function () { run(); });
    return run;
  }

  // ---------------------------------------------------------------- the four menu groups
  var GROUPS = [
    ['Today’s Action', ['home', 'today', 'ops', 'daily', 'team', 'plan', 'tower']],
    ['Quality & Coaching', ['quality', 'channelaudit', 'agents', 'agent', 'teamperf', 'callyzer', 'log', 'dnc', 'blacklist']],
    ['Funnel, WA & Links', ['links', 'funnel', 'channels', 'flow', 'scoreboard', 'orderwise', 'inc', 'reports', 'repeat', 'pincodes', 'refunds', 'courier']],
    ['Agent OS & Health', ['agentos', 'control', 'health', 'kpi', 'zops']],
  ];
  function groupOf(k) { for (var i = 0; i < GROUPS.length; i++) if (GROUPS[i][1].indexOf(k) >= 0) return i; return GROUPS.length - 1; }

  function mount() {
    var tabs = document.getElementById('tabs'); if (!tabs) return;
    var NEW = [['today', 'Morning brief', today], ['quality', 'Call quality', quality], ['channelaudit', 'IVR & WhatsApp', channels], ['links', 'Link check', links], ['agentos', 'Control room', agentos]];
    var host = document.getElementById('p-ops').parentNode;
    NEW.forEach(function (n) {
      var t = document.createElement('div'); t.className = 'tab'; t.dataset.p = n[0]; t.textContent = n[1];
      var keys = GROUPS[groupOf(n[0])][1], first = tabs.querySelector('.tab[data-p="' + keys[keys.indexOf(n[0]) + 1] + '"]');
      tabs.insertBefore(t, first);
      var p = document.createElement('div'); p.className = 'pane'; p.id = 'p-' + n[0]; p.style.padding = '0'; host.appendChild(p);
      var run = n[2](p);
      t.onclick = function () {
        document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
        document.querySelectorAll('.pane').forEach(function (x) { x.classList.remove('active'); });
        t.classList.add('active'); p.classList.add('active'); run();
      };
    });
    var bar = document.createElement('div'); bar.className = 'qa-groups';
    bar.innerHTML = GROUPS.map(function (g, i) { return '<button type="button" data-g="' + i + '">' + g[0] + '</button>'; }).join('');
    tabs.parentNode.insertBefore(bar, tabs);
    function sync() {
      var a = tabs.querySelector('.tab.active'), g = a ? groupOf(a.dataset.p) : 0;
      bar.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', Number(b.dataset.g) === g); });
      tabs.querySelectorAll('.tab').forEach(function (t) { var d = t.dataset.p && groupOf(t.dataset.p) === g ? '' : 'none'; if (t.style.display !== d) t.style.display = d; });
    }
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-g]'); if (!b) return;
      var keys = GROUPS[Number(b.dataset.g)][1];
      for (var i = 0; i < keys.length; i++) { var t = tabs.querySelector('.tab[data-p="' + keys[i] + '"]'); if (t) { t.click(); break; } }
      sync();
    });
    new MutationObserver(sync).observe(tabs, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    // a link like /admin.html#quality opens that screen
    function fromHash() { var k = location.hash.slice(1); if (/^[a-z]+$/.test(k)) { var t = tabs.querySelector('.tab[data-p="' + k + '"]'); if (t) t.click(); } }
    window.addEventListener('hashchange', fromHash);
    setTimeout(fromHash, 0);
    sync();
  }
  window.QualityUI = { mount: mount };
})();
