/*
 * Cluster Cup additions to HexGL:
 *  - branding from window.HEXGL_CONFIG (served by nginx, set through Helm values)
 *  - callsign + global leaderboard (api service, Redis-backed)
 *  - AI race commentator shown on the results screen
 *  - badge showing which Kubernetes pods served the page and the API
 *
 * Loaded after launch.js. Wraps HexGL.prototype.displayScore instead of editing the
 * original game files.
 */
(function () {
  'use strict';

  var cfg = window.HEXGL_CONFIG || {};
  var API = 'api';                       // relative, so the game also works under a sub-path
  var NAME_KEY = 'hexgl.callsign';
  var NAME_STRIP = /[^A-Za-z0-9 _.\-]/g;

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function fmt(ms) {
    var t = bkcore.Timer.msToTimeString(ms);
    return t.m + "'" + t.s + "''" + t.ms;
  }

  function api(path, opts) {
    return fetch(API + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
        return body;
      });
    });
  }

  // ---------- branding ----------
  if (cfg.title) { $('pl-title').textContent = cfg.title; }
  if (cfg.subtitle) { $('pl-subtitle').textContent = cfg.subtitle; }
  document.title = [cfg.title || 'HexGL', cfg.subtitle || 'Cluster Cup'].join(': ');

  // ---------- callsign ----------
  var input = $('pl-callsign');

  function cleanName(v) { return String(v || '').replace(NAME_STRIP, '').trim().slice(0, 16); }

  function callsign() {
    var v = cleanName(input.value);
    if (!v) {
      v = 'Racer-' + Math.floor(1000 + Math.random() * 9000);
      input.value = v;
    }
    try { localStorage.setItem(NAME_KEY, v); } catch (e) { /* private mode */ }
    return v;
  }

  try { input.value = localStorage.getItem(NAME_KEY) || ''; } catch (e) { /* ignore */ }
  callsign();
  input.addEventListener('input', function () {
    var c = input.value.replace(NAME_STRIP, '');
    if (c !== input.value) input.value = c;
  });
  input.addEventListener('change', callsign);
  // Keep menu clicks on the input from toggling menu items.
  input.addEventListener('click', function (e) { e.stopPropagation(); });

  // ---------- leaderboard ----------
  function renderBoard(list, scores, me) {
    list.textContent = '';
    if (!scores || !scores.length) {
      list.appendChild(el('li', 'pl-muted', 'No times yet. Be the first!'));
      return;
    }
    scores.forEach(function (s) {
      var li = el('li', s.name === me ? 'pl-me' : '');
      li.appendChild(el('span', 'pl-name', s.name));
      li.appendChild(el('span', 'pl-time', fmt(s.timeMs)));
      list.appendChild(li);
    });
  }

  function loadBoard() {
    var list = $('pl-board-list');
    api('/scores?limit=10')
      .then(function (d) { renderBoard(list, d.scores, cleanName(input.value)); })
      .catch(function () {
        list.textContent = '';
        list.appendChild(el('li', 'pl-muted', 'Leaderboard offline'));
      });
  }
  loadBoard();

  // ---------- pod badge ----------
  var badge = $('pl-badge');
  function setBadge(apiInfo) {
    var parts = [];
    if (cfg.pod) parts.push('game pod ' + cfg.pod);
    if (apiInfo && apiInfo.pod) parts.push('api pod ' + apiInfo.pod);
    if (apiInfo && apiInfo.store) parts.push('store ' + apiInfo.store);
    if (cfg.version) parts.push('v' + cfg.version);
    badge.textContent = parts.join('  ·  ');
  }
  setBadge(null);
  api('/info').then(setBadge).catch(function () { setBadge(null); });

  // ---------- results screen ----------
  var result = $('pl-result');

  function showResult(d, name) {
    result.textContent = '';

    var rank = el('div', 'pl-rank');
    rank.textContent = '#' + d.rank + ' of ' + d.total + ' racers';
    if (d.personalBest) rank.appendChild(el('span', 'pl-pb', 'Personal best'));
    result.appendChild(rank);

    var c = el('blockquote', 'pl-commentary');
    var tag = el('span', 'pl-tag', 'COMMENTATOR');
    var line = el('span', 'pl-muted-line', 'The commentator is catching their breath…');
    c.appendChild(tag);
    c.appendChild(line);
    result.appendChild(c);

    var list = el('ol', 'pl-mini-board');
    renderBoard(list, (d.top || []).slice(0, 5), name);
    result.appendChild(list);

    return { tag: tag, line: line, box: c };
  }

  function post(path, body) {
    return api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function submit(timeMs, laps) {
    var name = callsign();
    var race = { timeMs: Math.round(timeMs), laps: (laps || []).map(Math.round) };
    result.textContent = 'Posting your time…';

    post('/scores', { name: name, timeMs: race.timeMs, laps: race.laps })
      .then(function (d) {
        var ui = showResult(d, name);
        // Commentary is a second, slower call so the rank shows up immediately.
        return post('/commentary', {
          timeMs: race.timeMs, laps: race.laps,
          rank: d.rank, total: d.total, personalBest: d.personalBest
        }).then(function (cm) {
          ui.line.className = '';
          ui.line.textContent = cm.line;
          if (cm.source === 'ai') {
            ui.tag.textContent = 'LIVE AI';
            ui.tag.className = 'pl-tag pl-live';
          }
        }).catch(function () { ui.box.style.display = 'none'; });
      })
      .catch(function (e) { result.textContent = 'Could not save your time (' + e.message + ').'; });
  }

  var proto = bkcore.hexgl.HexGL.prototype;
  var originalDisplayScore = proto.displayScore;
  proto.displayScore = function (finishTime, lapTimes) {
    var gp = this.gameplay;
    var finished = !!gp && gp.result === gp.results.FINISH;
    var cheated = !!this.godmode;
    var out = originalDisplayScore.apply(this, arguments);

    if (finished && !cheated) {
      submit(finishTime, lapTimes);
    } else {
      result.textContent = cheated ? 'Godmode run: time not recorded.' : 'Ship destroyed: no time recorded.';
    }
    return out;
  };
})();
