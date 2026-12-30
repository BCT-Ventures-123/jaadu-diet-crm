/* Caller page: today's 5-minute coaching card, approved training clips and the certification quiz. Own data only (the server enforces it). Uses window.MNC. */
(function () {
  var M = window.MNC, esc = M.esc;
  var st = document.createElement('style');
  st.textContent = '.co{margin:10px 16px;border:1px solid var(--ds-border);border-radius:14px;background:var(--ds-surface);padding:12px 14px;color:var(--ds-text);font-size:.875rem;line-height:1.5}.co h3{margin:0 0 6px;font:800 1rem "Plus Jakarta Sans",system-ui,sans-serif}.co button,.co-q button{min-height:44px;padding:8px 14px;border-radius:10px;border:1px solid var(--ds-border);background:var(--ds-surface);color:var(--ds-text);font:700 .875rem Inter,system-ui,sans-serif;cursor:pointer;margin:6px 8px 0 0}.co button.main,.co-q button.main{background:var(--ds-brand);border-color:var(--ds-brand);color:#fff}.co-q label{display:flex;gap:10px;align-items:center;min-height:44px}.co-q input{width:20px;height:20px;flex:none}';
  document.head.appendChild(st);

  function call(url, body) {
    return fetch(url, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Server error'); return d; }); });
  }

  function training(done) {
    call('/api/cc/training/library').then(function (d) {
      var clips = d.clips.length ? d.clips.map(function (c) { return M.card(c.kind === 'best' ? 'A good call' : 'A call to learn from', c.score + '/100', '<div style="white-space:pre-wrap">' + esc(c.excerpt) + '</div>'); }).join('') : M.card('Training clips', '', '<div class="sub">No approved clips yet.</div>');
      var quiz = d.quiz.map(function (q, i) {
        return '<div style="margin:12px 0"><b>' + (i + 1) + '. ' + esc(q.q) + '</b>' + q.options.map(function (o, n) { return '<label><input type="radio" name="' + q.id + '" value="' + n + '">' + esc(o) + '</label>'; }).join('') + '</div>';
      }).join('');
      M.drawer('Training', clips + M.card('Certification quiz', 'Pass mark 80%, with no serious mistake.', '<div class="co-q">' + quiz + '<button type="button" class="main" id="coSend">Submit answers</button><div id="coOut" role="status"></div></div>'));
      document.getElementById('coSend').onclick = function () {
        var answers = {}, missing = 0;
        d.quiz.forEach(function (q) { var c = document.querySelector('input[name="' + q.id + '"]:checked'); if (c) answers[q.id] = Number(c.value); else missing++; });
        var out = document.getElementById('coOut');
        if (missing) { out.textContent = missing + ' question(s) not answered.'; return; }
        call('/api/cc/training/quiz/submit', { answers: answers }).then(function (r) {
          out.textContent = r.passed ? 'Passed with ' + r.score + '%. You are certified.' : 'Not passed: ' + r.score + '%' + (r.fatal_errors ? ', ' + r.fatal_errors + ' serious mistake(s)' : '') + '. Read the clips and try again.';
          if (r.passed) done();
        }, function (e) { out.textContent = e.message; });
      };
    }).catch(function (e) { alert(e.message); });
  }

  function mount(before) {
    var el = document.createElement('div'); el.className = 'co'; el.style.display = 'none';
    before.parentNode.insertBefore(el, before);
    function load() {
      call('/api/cc/coaching/today').then(function (d) {
        var c = d.card, fresh = c && !c.acked_at;
        el.innerHTML = (fresh ? '<h3>Today’s 5 minutes</h3><div><b>Good:</b> ' + esc(c.win) + '</div><div><b>Fix:</b> ' + esc(c.fix) + '</div><div><b>Say this today:</b> “' + esc(c.say_line) + '”</div><button type="button" class="main" data-ack="' + c.id + '">Got it</button>' : '') +
          '<button type="button" data-train>Training' + (d.certified ? ' · certified' : '') + '</button>' + (d.last7 && d.last7.n ? ' <span class="pill">My call score, 7 days: ' + d.last7.avg + ' (' + d.last7.n + ' calls)</span>' : '');
        el.style.display = '';
      }).catch(function () { el.style.display = 'none'; });
    }
    el.addEventListener('click', function (e) {
      var a = e.target.closest('[data-ack]');
      if (a) { a.disabled = true; call('/api/cc/coaching/' + a.getAttribute('data-ack') + '/ack', {}).then(load, load); }
      if (e.target.closest('[data-train]')) training(load);
    });
    load();
  }
  window.CoachingUI = { mount: mount };
})();
