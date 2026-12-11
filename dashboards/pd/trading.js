// Trading charts from Snowflake (Hydromancer fills) and PostHog.
//
// Six cards in the TRADING section of dashboards/pd/index.html (and so v3):
// interface vs API, volume by category, volume by event, retention by weekly
// cohort, new and returning traders, traders by size. Data comes from
// /api/pd/trading?chart=interface|category|events|wallets&c=<campaign>.
//
// Counting rules (match api/_pd/trading.js):
//   - trades only (buys and sells); each fill side carries half the trade value
//   - wallet history starts at the first Outcome-code fill on 19 May
//   - launch days 29 to 30 Aug fold into the week of 31 Aug
(function () {
  'use strict';

  var CAMP = document.documentElement.getAttribute('data-campaign') || 'pd';
  var P = window.PDDerive;
  var CINFO = (P && P.CAMPAIGNS && P.CAMPAIGNS[CAMP]) || null;

  var COL = {
    g: '#45E85C', blue: '#3B82F6', teal: '#1FCFA0', pur: '#9B7CFF', or: '#F58220',
    pink: '#FF5C9E', lime: '#C4E84A', grey: '#5A6272', sky: '#7DD3FC', oth: '#3A3F4A',
  };
  // Category order: bottom of the stack first in the legend.
  var CATS = [
    ['Soccer', 'g'], ['NBA', 'blue'], ['NFL', 'teal'], ['Esports', 'pink'],
    ['Other sports', 'sky'], ['Crypto', 'or'], ['Tradfi', 'pur'], ['Macro & IPO', 'lime'],
  ];
  var CATCOL = {};
  CATS.forEach(function (c) { CATCOL[c[0]] = COL[c[1]]; });
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function $(id) { return document.getElementById(id); }
  function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fm(v) {
    var a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(v / 1e3) + 'K';
    return '$' + Math.round(v);
  }
  function fn(v) { return Math.round(v).toLocaleString('en-GB'); }
  function pc(v, d) { return isFinite(v) ? (v * 100).toFixed(d || 0) + '%' : '–'; }
  function lab(iso) { var p = iso.split('-'); return Number(p[2]) + ' ' + MON[Number(p[1]) - 1]; }
  function nice(v) {
    var p = Math.pow(10, Math.floor(Math.log10(v || 1)));
    var m = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < m.length; i++) if (m[i] * p >= v) return m[i] * p;
    return 10 * p;
  }
  function ratio(a, b) { return b > 0 ? a / b : 0; }

  // ---------------------------------------------------------------- tooltip --
  var tip = document.createElement('div');
  tip.className = 'chart-tip';
  document.body.appendChild(tip);
  function hideTip() { tip.classList.remove('on'); }
  function showTip(e, head, rows) {
    tip.innerHTML = '<div class="chart-tip-head">' + esc(head) + '</div>' + rows.map(function (r) {
      return '<div class="chart-tip-row"><span class="sw" style="background:' + r[2] + '"></span>' +
        '<span class="lb">' + esc(r[0]) + '</span><span class="vl">' + esc(r[1]) + '</span></div>';
    }).join('');
    tip.classList.add('on');
    var x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    var y = Math.max(8, e.clientY - tip.offsetHeight - 12);
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }
  document.addEventListener('scroll', hideTip, { passive: true });

  // One ResizeObserver per chart element; redraws replace the old one.
  var OBS = {};
  function observe(el, draw) {
    if (OBS[el.id]) OBS[el.id].disconnect();
    draw();
    if (window.ResizeObserver) {
      var last = el.clientWidth;
      var ro = new ResizeObserver(function () {
        if (el.clientWidth !== last) { last = el.clientWidth; draw(); }
      });
      ro.observe(el);
      OBS[el.id] = ro;
    }
  }

  function svgOpen(W, H) {
    return '<svg class="chart-svg tr-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">';
  }

  // Stacked bars, optional 100% mode, optional line on its own right axis.
  function stack(el, labels, series, o) {
    o = o || {};
    observe(el, function () {
      var W = el.clientWidth, H = el.clientHeight;
      if (!W || !H) return;
      var L = 52, R = o.line ? 46 : 10, T = 12, B = 24, pw = W - L - R, ph = H - T - B, n = labels.length, bw = pw / Math.max(n, 1);
      var tot = labels.map(function (_, i) { return sum(series.map(function (s) { return s.data[i] || 0; })); });
      var max = o.pct ? 1 : nice(Math.max.apply(null, tot.concat([1])) / 4) * 4; // round quarter ticks
      var fmt = o.fmt || fm;
      var h = svgOpen(W, H);
      for (var g = 0; g <= 4; g++) {
        var y = T + ph - ph * g / 4;
        h += '<line class="chart-grid-line" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/>';
        h += '<text class="tr-ax" x="' + (L - 8) + '" y="' + (y + 3) + '" text-anchor="end">' + (o.pct ? g * 25 + '%' : esc(fmt(max * g / 4))) + '</text>';
        if (o.line) h += '<text class="tr-ax" x="' + (W - R + 8) + '" y="' + (y + 3) + '" style="fill:' + o.line.color + '">' + Number((o.line.max * g / 4 * 100).toFixed(1)) + '%</text>';
      }
      var step = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(pw / 54))));
      labels.forEach(function (lb, i) {
        var y = T + ph, x = L + i * bw + bw * 0.14, w = Math.max(bw * 0.72, 1.5);
        series.forEach(function (s) {
          var v = o.pct ? ratio(s.data[i] || 0, tot[i]) : (s.data[i] || 0);
          var hh = Math.max(v / max * ph, 0);
          y -= hh;
          h += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + hh.toFixed(1) + '" rx="1.5" fill="' + s.color + '"/>';
        });
        if (i % step === 0) h += '<text class="tr-ax" x="' + (L + i * bw + bw / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(lb) + '</text>';
        h += '<rect class="tr-hit" data-i="' + i + '" x="' + (L + i * bw) + '" y="' + T + '" width="' + bw + '" height="' + ph + '" fill="transparent"/>';
      });
      if (o.line) {
        var pts = o.line.data.map(function (v, i) { return [L + i * bw + bw / 2, T + ph - Math.min(v / o.line.max, 1) * ph]; });
        h += '<polyline points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ') +
          '" fill="none" stroke="' + o.line.color + '" stroke-width="2.2" stroke-linejoin="round"/>';
        if (n <= 40) pts.forEach(function (p) { h += '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="2.6" fill="' + o.line.color + '"/>'; });
      }
      el.innerHTML = h + '</svg>';
      Array.prototype.forEach.call(el.querySelectorAll('.tr-hit'), function (r) {
        r.addEventListener('mousemove', function (e) {
          var i = Number(r.getAttribute('data-i'));
          var rows = series.slice().reverse().map(function (s) {
            return [s.name, o.pct ? pc(ratio(s.data[i] || 0, tot[i]), 1) : fmt(s.data[i] || 0), s.color];
          });
          if (o.line) rows.push([o.line.name, pc(o.line.data[i], 1), o.line.color]);
          showTip(e, labels[i], rows);
        });
        r.addEventListener('mouseleave', hideTip);
      });
    });
  }

  function legend(el, items) {
    el.innerHTML = items.map(function (it) {
      if (it.note) return '<div class="legend-item" style="color:rgba(255,255,255,0.3)">' + esc(it.note) + '</div>';
      return '<div class="legend-item"><div class="' + (it.line ? 'legend-line' : 'legend-swatch') + '" style="background:' + it.color + '"></div>' + esc(it.label) + '</div>';
    }).join('');
  }

  // ---------------------------------------------------------------- states ---
  function setState(ids, html) {
    ids.forEach(function (id) { var el = $(id); if (el) { if (OBS[id]) { OBS[id].disconnect(); delete OBS[id]; } el.innerHTML = html; } });
  }
  function loading(ids) { setState(ids, '<div class="skeleton" style="height:100%;min-height:60px"></div>'); }
  function failed(ids, err, retry) {
    if (err && err.message === 'snowflake_not_configured') {
      setState(ids, '<div class="empty-note">Snowflake not connected yet</div>');
      return;
    }
    setState(ids.slice(0, 1), '<div class="panel-error"><span>Could not load trading data.</span>' +
      '<button class="retry-btn">Retry</button></div>');
    var btn = $(ids[0]).querySelector('.retry-btn');
    if (btn) btn.addEventListener('click', retry);
    setState(ids.slice(1), '');
  }

  function get(chart) {
    return fetch('/api/pd/trading?chart=' + chart + '&c=' + encodeURIComponent(CAMP), { headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.json().catch(function () { return { ok: false, error: 'http_' + r.status }; });
      })
      .then(function (j) {
        if (!j || j.ok !== true) throw new Error((j && j.error) || 'bad_response');
        return j;
      });
  }
  function stamp(id, j) {
    var el = $(id);
    if (!el || !j.fetchedAt) return;
    var base = el.getAttribute('data-base') || el.textContent;
    el.setAttribute('data-base', base);
    var d = new Date(j.fetchedAt);
    el.textContent = base + ' · updated ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
  }
  function toggle(groupId, onPick) {
    var g = $(groupId);
    if (!g) return;
    Array.prototype.forEach.call(g.querySelectorAll('.metric-btn'), function (b) {
      b.addEventListener('click', function () {
        Array.prototype.forEach.call(g.querySelectorAll('.metric-btn'), function (x) { x.classList.toggle('active', x === b); });
        onPick(b.getAttribute('data-v'));
      });
    });
  }
  function active(groupId) {
    var b = $(groupId) && $(groupId).querySelector('.metric-btn.active');
    return b ? b.getAttribute('data-v') : null;
  }

  // ------------------------------------------------------- 1. interface ----
  var IF = null;
  function drawIface() {
    if (!IF) return;
    var el = $('trIfaceChart');
    if (active('trIfaceSwitch') === 't') {
      var wk = IF.weeks;
      var other = wk.map(function (w) { return Math.max(w.wallets - w.interface, 0); });
      stack(el, wk.map(function (w) { return lab(w.week); }), [
        { name: 'API and bot wallets', color: COL.grey, data: other },
        { name: 'Interface traders', color: COL.g, data: wk.map(function (w) { return w.interface; }) },
      ], { fmt: fn, line: { name: 'Interface share of wallets', color: COL.or, max: 1, data: wk.map(function (w) { return ratio(w.interface, w.wallets); }) } });
      legend($('trIfaceLegend'), [
        { label: 'API and bot wallets', color: COL.grey }, { label: 'Interface traders', color: COL.g },
        { label: 'Interface share of wallets, right axis', color: COL.or, line: true }, { note: 'Weekly, from launch' },
      ]);
    } else {
      var ds = IF.days;
      var share = ds.map(function (d) { return ratio(d.interface, d.outcome); });
      var mx = Math.max(0.1, Math.ceil(Math.max.apply(null, share.concat([0])) * 20) / 20);
      stack(el, ds.map(function (d) { return lab(d.date); }), [
        { name: 'API and bots', color: COL.grey, data: ds.map(function (d) { return Math.max(d.outcome - d.interface, 0); }) },
        { name: 'Placed on outcome.xyz', color: COL.g, data: ds.map(function (d) { return Math.min(d.interface, d.outcome); }) },
      ], { line: { name: 'Interface share', color: COL.or, max: mx, data: share } });
      legend($('trIfaceLegend'), [
        { label: 'API and bots', color: COL.grey }, { label: 'Placed on outcome.xyz', color: COL.g },
        { label: 'Interface share of volume, right axis', color: COL.or, line: true }, { note: 'Daily, campaign to date' },
      ]);
    }
  }
  function loadIface() {
    if (!IF) loading(['trIfaceChart']);
    return get('interface').then(function (j) { IF = j; drawIface(); stamp('trIfaceSource', j); })
      .catch(function (e) { failed(['trIfaceChart'], e, loadIface); });
  }

  // ------------------------------------------------------- 2. category ----
  var CT = null;
  function drawCat() {
    if (!CT) return;
    var key = active('trCatSwitch') === 'outcome' ? 'outcome' : 'all';
    var cats = CATS.filter(function (c) { return CT.cats[c[0]] && sum(CT.cats[c[0]][key]) > 0; });
    stack($('trCatChart'), CT.days.map(lab), cats.map(function (c) {
      return { name: c[0], color: COL[c[1]], data: CT.cats[c[0]][key] };
    }), { pct: true });
    legend($('trCatLegend'), cats.map(function (c) { return { label: c[0], color: COL[c[1]] }; }));
    var tots = cats.map(function (c) { return [c[0], sum(CT.cats[c[0]][key]), COL[c[1]]]; })
      .sort(function (a, b) { return b[1] - a[1]; });
    var T = sum(tots.map(function (t) { return t[1]; }));
    var top = tots.length ? tots[0][1] : 1;
    $('trCatShare').innerHTML = '<div class="tr-share-head">Share, campaign to date</div>' + tots.map(function (t) {
      return '<div class="tr-hb"><span>' + esc(t[0]) + '</span><span class="tr-track"><i style="width:' + (t[1] / top * 100).toFixed(1) +
        '%;background:' + t[2] + '"></i></span><b>' + pc(ratio(t[1], T), 1) + '</b></div>';
    }).join('');
  }
  function loadCat() {
    if (!CT) loading(['trCatChart']);
    return get('category').then(function (j) { CT = j; drawCat(); stamp('trCatSource', j); })
      .catch(function (e) { failed(['trCatChart', 'trCatShare'], e, loadCat); });
  }

  // --------------------------------------------------------- 3. events ----
  var EV = null, SEL = null, BANDS = null, ETOT = null;
  function drawEvents() {
    if (!EV) return;
    var el = $('trEventChart');
    var days = EV.days, ND = days.length;
    observe(el, function () {
      var W = el.clientWidth, H = el.clientHeight;
      if (!W || !H || !ND) return;
      var L = 44, R = 22, T = 12, B = 24, pw = W - L - R, ph = H - T - B;
      var X = function (d) { return ND === 1 ? L + pw / 2 : L + pw * d / (ND - 1); };
      var h = svgOpen(W, H), cum = days.map(function () { return 0; });
      BANDS.forEach(function (b) {
        var lo = cum.slice();
        cum = cum.map(function (c, d) { return c + ratio(b.v[d], ETOT[d]); });
        if (!b.v.some(function (v) { return v > 0; })) return;
        var up = cum.map(function (c, d) { return X(d).toFixed(1) + ',' + (T + ph - c * ph).toFixed(1); });
        var dn = lo.map(function (c, d) { return X(d).toFixed(1) + ',' + (T + ph - c * ph).toFixed(1); }).reverse();
        var op = SEL === null ? b.op : (b === SEL ? 1 : 0.15);
        h += '<polygon points="' + up.concat(dn).join(' ') + '" fill="' + b.c + '" fill-opacity="' + op + '" stroke="#0A0A0B" stroke-width=".25"/>';
      });
      for (var g = 0; g <= 4; g++) {
        var y = T + ph - ph * g / 4;
        h += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" stroke="rgba(255,255,255,.12)" stroke-dasharray="2 4"/>' +
          '<text class="tr-ax" x="' + (L - 8) + '" y="' + (y + 3) + '" text-anchor="end">' + g * 25 + '%</text>';
      }
      var step = Math.max(1, Math.ceil(ND / Math.max(3, Math.floor(pw / 54))));
      days.forEach(function (d, i) { if (i % step === 0) h += '<text class="tr-ax" x="' + X(i) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(lab(d)) + '</text>'; });
      h += '<rect class="tr-area-hit" x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '" fill="transparent" style="cursor:pointer"/>';
      el.innerHTML = h + '</svg>';
      var hit = el.querySelector('.tr-area-hit');
      var at = function (e) {
        var r = el.getBoundingClientRect();
        var d = ND === 1 ? 0 : Math.max(0, Math.min(ND - 1, Math.round((e.clientX - r.left - L) / pw * (ND - 1))));
        var f = 1 - (e.clientY - r.top - T) / ph, c = 0, pick = BANDS[BANDS.length - 1];
        for (var k = 0; k < BANDS.length; k++) { c += ratio(BANDS[k].v[d], ETOT[d]); if (c >= f) { pick = BANDS[k]; break; } }
        return [d, pick];
      };
      hit.addEventListener('mousemove', function (e) {
        var a = at(e), d = a[0], b = a[1];
        showTip(e, lab(days[d]), [[b.lbl, pc(ratio(b.v[d], ETOT[d]), 1), b.c], [b.sub, fm(b.v[d]), 'transparent'], ['Click for daily volume', '', 'transparent']]);
      });
      hit.addEventListener('click', function (e) {
        var b = at(e)[1];
        SEL = b === SEL ? null : b;
        hideTip();
        drawEvents();
        drill();
      });
      hit.addEventListener('mouseleave', hideTip);
    });
  }
  function drill() {
    var p = $('trEventDrill');
    if (!SEL) { p.hidden = true; return; }
    p.hidden = false;
    var days = EV.days, t = sum(SEL.v), pk = SEL.v.indexOf(Math.max.apply(null, SEL.v));
    var sh = SEL.v.map(function (v, d) { return ratio(v, ETOT[d]); });
    var mx = Math.max.apply(null, sh);
    $('trDrillTitle').textContent = SEL.lbl;
    $('trDrillSub').textContent = SEL.sub + ' · ' + fm(t) + ' campaign to date · peak ' + fm(SEL.v[pk]) + ' on ' + lab(days[pk]);
    stack($('trDrillChart'), days.map(lab), [{ name: 'Daily volume', color: COL.g, data: SEL.v }],
      { line: { name: 'Share of the day', color: COL.or, data: sh, max: Math.min(1, Math.ceil(mx * 25) / 25 || 0.04) } });
  }
  function loadEvents() {
    if (!EV) loading(['trEventChart']);
    return get('events').then(function (j) {
      EV = j; SEL = null;
      ETOT = j.days.map(function (_, d) { return j.other[d] + sum(j.events.map(function (e) { return e.v[d]; })); });
      var shade = {};
      BANDS = j.events.map(function (e) {
        shade[e.cat] = (shade[e.cat] || 0) + 1;
        return { lbl: e.label, sub: e.sub, c: CATCOL[e.cat] || COL.grey, op: shade[e.cat] % 2 ? 1 : 0.7, v: e.v };
      }).concat([{
        lbl: 'All other markets', sub: fn(Math.max(j.eventCount - j.events.length, 0)) + ' smaller markets',
        c: COL.oth, op: 1, v: j.other,
      }]);
      drawEvents(); drill();
      var seen = {};
      j.events.forEach(function (e) { seen[e.cat] = 1; });
      legend($('trEventLegend'), CATS.filter(function (c) { return seen[c[0]]; }).map(function (c) { return { label: c[0], color: COL[c[1]] }; })
        .concat([{ label: 'All other markets', color: COL.oth }, { note: 'Click a band for its daily volume' }]));
      stamp('trEventSource', j);
    }).catch(function (e) { failed(['trEventChart'], e, loadEvents); });
  }

  // -------------------------------------------- 4 to 6. wallet charts ----
  var WL = null;
  function wkLabels() { return WL.weeks.map(function (w) { return lab(w.week); }); }
  function drawRet() {
    var startWk = null;
    if (CINFO && CINFO.start) {
      var d = new Date(CINFO.start + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      startWk = d.toISOString().slice(0, 10);
    }
    var endDay = CINFO && CINFO.end;
    var rows = WL.cohorts.map(function (c) {
      var inCamp = startWk && c.week >= startWk && (!endDay || c.week <= endDay);
      var h = '<tr' + (inCamp ? ' class="tr-camp"' : '') + '><td>' + esc(lab(c.week)) + '</td><td>' + fn(c.size) + '</td>';
      c.ret.forEach(function (v) {
        if (v === null || v === undefined) { h += '<td></td>'; return; }
        var p = ratio(v, c.size);
        h += '<td style="background:rgba(69,232,92,' + (p * 0.5).toFixed(2) + ');color:#F5F8FF" title="' + fn(v) + ' wallets">' + pc(p) + '</td>';
      });
      return h + '</tr>';
    });
    $('trRetBody').innerHTML = rows.join('') || '<tr><td colspan="8" class="empty-note">No cohorts yet</td></tr>';
  }
  function drawNew() {
    stack($('trNewChart'), wkLabels(), [
      { name: 'Returning', color: COL.g, data: WL.weeks.map(function (w) { return w.returning; }) },
      { name: 'New', color: COL.teal, data: WL.weeks.map(function (w) { return w.new; }) },
    ], { fmt: fn });
  }
  var BANDN = [['Retail', COL.grey], ['Explorer', COL.teal], ['Power', COL.blue], ['Systematic', COL.g]];
  function drawSize() {
    var vol = active('trSizeSwitch') === 'v';
    stack($('trSizeChart'), wkLabels(), BANDN.map(function (b, k) {
      return { name: b[0], color: b[1], data: WL.weeks.map(function (w) { return (vol ? w.volume : w.bands)[k]; }) };
    }), vol ? { pct: true } : { fmt: fn });
  }
  function loadWallets() {
    if (!WL) loading(['trNewChart', 'trSizeChart']);
    return get('wallets').then(function (j) {
      WL = j; drawRet(); drawNew(); drawSize();
      ['trRetSource', 'trNewSource', 'trSizeSource'].forEach(function (id) { stamp(id, j); });
    }).catch(function (e) {
      failed(['trNewChart', 'trSizeChart'], e, loadWallets);
      $('trRetBody').innerHTML = '';
    });
  }

  function init() {
    if (!$('trIfaceChart')) return;
    toggle('trIfaceSwitch', drawIface);
    toggle('trCatSwitch', drawCat);
    toggle('trSizeSwitch', function () { if (WL) drawSize(); });
    $('trDrillClose').addEventListener('click', function () { SEL = null; drawEvents(); drill(); });
    loadIface(); loadCat(); loadEvents(); loadWallets();
    // Fills land in Snowflake within about an hour; the route caches for 15 minutes.
    setInterval(function () { loadIface(); loadCat(); loadWallets(); }, 15 * 60 * 1000);
    setInterval(function () { if (!SEL) loadEvents(); }, 15 * 60 * 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
