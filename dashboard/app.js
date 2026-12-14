// Token Radar v4 page: evidence-first cover, sortable/filterable board,
// per-protocol detail with model breakdown and costed farm plan.
// Data arrives as window.RADAR (data.js, written by main.ts beside the page).
(function () {
  'use strict';
  var D = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  if (!D) { $('rows').innerHTML = '<tr><td>No radar data loaded.</td></tr>'; return; }

  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var money = function (v) {
    var neg = v < 0; v = Math.abs(v);
    var s = v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B'
      : v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M'
      : v >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'k'
      : '$' + v.toFixed(0);
    return (neg ? '-' : '') + s;
  };
  var pct = function (v) { return (v * 100).toFixed(0) + '%'; };

  // ---------------------------------------------------------- cover: formula
  $('formula').innerHTML =
    '<b>implied value = launch value × token odds</b>' +
    '<div class="row"><span>launch value</span><span>median of 3 Huber curves, ' + D.value.peers + ' peers</span></div>' +
    '<div class="row"><span>curve</span><span>log(mcap) = ' + D.value.intercept + ' + ' + D.value.slope + '·log(TVL) + family</span></div>' +
    '<div class="row"><span>families</span><span>' + D.value.familyAdj.map(function (f) {
      return esc(f.family) + ' ' + (f.adj >= 0 ? '+' : '') + f.adj;
    }).join(' · ') + '</span></div>' +
    '<div class="row"><span>token odds</span><span>ridge logistic, category + chain identity, ' + D.odds.universe + ' protocols</span></div>' +
    '<div class="row"><span>snapshot</span><span>' + esc(D.asOf) + ' · DefiLlama</span></div>';

  // ------------------------------------------------------------ cover: cards
  var vc = D.verdictCounts;
  var cards = [
    ['×' + D.value.wfMiss, 'walk-forward miss', 'train older → test newer, n=' + D.value.wfN +
      '; TVL-only baseline ×' + D.value.wfBaselineMiss],
    ['×' + D.value.cvMiss, '5-fold CV miss', 'held-out median; baseline ×' + D.value.cvBaselineMiss +
      ' on ' + D.value.peers + ' traded peers'],
    [D.odds.auc, 'token-odds AUC', 'Brier ' + D.odds.brier + ' vs base ' + D.odds.baseBrier +
      ', 5-fold CV on ' + D.odds.universe],
    [D.lanes.ranked + ' <em>ranked</em>', 'pre-token board', 'watchlist ' + D.lanes.watchlistCovered +
      '/' + D.lanes.watchlist + ' covered'],
    [D.lanes.total + ' <em>accounted</em>', 'every protocol', D.lanes.ranked + ' ranked + ' +
      D.lanes.token + ' token + ' + D.lanes.setAside + ' set aside'],
    [vc.FARM + ' <em>FARM</em>', 'verdicts', vc.MARGINAL + ' marginal · ' + vc.WAIT + ' wait · ' + vc.SKIP + ' skip'],
  ];
  $('cards').innerHTML = cards.map(function (c) {
    return '<div class="card"><div class="big">' + c[0] + '</div><div class="lab">' + c[1] +
      '</div><div class="sub">' + c[2] + '</div></div>';
  }).join('');

  // ------------------------------------------------------------ cover: lanes
  var L = D.lanes;
  var w = function (n) { return (100 * n / L.total).toFixed(1) + '%'; };
  $('lanes').innerHTML =
    '<div class="lanebar">' +
    '<div class="lane-ranked" style="width:' + w(L.ranked) + '">' + L.ranked + ' ranked pre-token</div>' +
    '<div class="lane-token" style="width:' + w(L.token) + '">' + L.token + ' already record a token</div>' +
    '<div class="lane-aside" style="width:' + w(L.setAside) + '">' + L.setAside + ' set aside</div></div>' +
    '<div class="lanenote"><b>' + L.ranked + ' + ' + L.token + ' + ' + L.setAside + ' = ' + L.total + '.</b> ' +
    'Set aside = no token recorded, but a product of one that trades: ' +
    L.setAsideByReason.map(function (r) { return esc(r.reason) + ' ' + r.n; }).join(' · ') +
    '. Ranked includes all ' + L.watchlist + ' watchlist protocols (floor ' + money(D.floorUsd) + ' TVL) plus every smaller genuine pre-token protocol.</div>';

  // ------------------------------------------------------- integrity self-check
  var rows = D.rows;
  var sorted = rows.every(function (r, i) { return i === 0 || rows[i - 1].implied >= r.implied; });
  var ranksOk = rows.every(function (r, i) { return r.rank === i + 1; });
  var stepsOk = rows.every(function (r) {
    return r.steps.length >= 3 && r.steps.length <= 12 &&
      r.steps.every(function (s) { return s.trim().length >= 20 && s.trim().length <= 600; });
  });
  var checks = [
    ['lanes sum', L.ranked + L.token + L.setAside === L.total, L.ranked + '+' + L.token + '+' + L.setAside + '=' + L.total],
    ['watchlist', L.watchlistCovered === L.watchlist, L.watchlistCovered + '/' + L.watchlist + ' on board'],
    ['ranks 1..' + rows.length, ranksOk, 'contiguous, no gaps'],
    ['implied sorted', sorted, 'non-increasing with rank'],
    ['farm steps', stepsOk, rows.length + ' plans × ' + rows[0].steps.length + ' costed steps'],
    ['value = launch × odds', rows.every(function (r) {
      return Math.abs(r.launchValue * r.odds - r.implied) <= Math.max(2, r.implied * 0.01);
    }), 'recomputed in your browser'],
  ];
  $('integrity').innerHTML = checks.map(function (c) {
    return '<span class="check-chip"><b>' + (c[1] ? '✓ PASS' : '✗ FAIL') + '</b>' + esc(c[0]) + ' · ' + esc(c[2]) + '</span>';
  }).join('');

  // ------------------------------------------------------------- term tests
  $('termtests').innerHTML = D.value.termTests.map(function (t) {
    return '<div class="termrow"><span>' + esc(t.term) + '</span><span class="miss">CV ×' + t.cvMiss +
      ' · WF ×' + t.wfMiss + '</span><span class="' + (t.kept ? 'kept' : 'dropped') + '">' +
      (t.kept ? 'KEPT' : 'REJECTED') + '</span></div>';
  }).join('') + D.odds.termTests.map(function (t) {
    return '<div class="termrow"><span>' + esc(t.term) + '</span><span class="miss">AUC ' + t.auc +
      ' · Brier ' + t.brier + '</span><span class="' + (t.kept ? 'kept' : 'dropped') + '">' +
      (t.kept ? 'KEPT' : 'SUPERSEDED') + '</span></div>';
  }).join('');
  $('modelnotes').textContent =
    'Every candidate is scored by the same deterministic 5-fold CV and walk-forward; the final ensemble is the median ' +
    'of the three kept members. Category families pool sparse categories (9–28 peers per family adjustment instead of 1–14 ' +
    'per category), which is what moved both value scores. For token odds, chain identity is the v4 gain: ecosystems differ ' +
    'in how often their protocols record a token, and home-chain plus presence effects lift held-out AUC from 0.812 to 0.829, ' +
    'with name traits and continuous age taking it to 0.834 (Brier 0.173 to 0.162). Age failed for launch value but stays in ' +
    'token odds. Walk-forward folds: ' +
    D.value.wfFolds.map(function (f) {
      return 'train ≤' + f.trainUntil.slice(0, 4) + ' (' + f.train + ') → next year (' + f.test + ') ×' + f.miss;
    }).join('; ') +
    '. Value ranges are the CV residual interquartile band (×' + D.value.rangeLoMult + ' to ×' + D.value.rangeHiMult +
    '); rank ranges are P10–P90 over 60 bootstrap refits of both models.';

  // ---------------------------------------------------------------- scatter
  var canvas = $('scatter');
  var ctx = canvas.getContext('2d');
  var verdictColor = { FARM: '#2fbf8f', MARGINAL: '#5aa9ff', WAIT: '#f5b84c', SKIP: '#8a97ab' };
  var points = [];
  (function drawScatter() {
    var W = canvas.width, H = canvas.height, padL = 58, padB = 34, padT = 14, padR = 14;
    var xs = rows.map(function (r) { return Math.log10(r.tvl); });
    var ys = rows.map(function (r) { return Math.log10(r.implied); });
    var x0 = Math.floor(Math.min.apply(null, xs)), x1 = Math.ceil(Math.max.apply(null, xs));
    var y0 = Math.floor(Math.min.apply(null, ys)), y1 = Math.ceil(Math.max.apply(null, ys));
    var X = function (v) { return padL + (v - x0) / (x1 - x0) * (W - padL - padR); };
    var Y = function (v) { return H - padB - (v - y0) / (y1 - y0) * (H - padB - padT); };
    ctx.clearRect(0, 0, W, H);
    ctx.font = '11px Liberation Sans, Arial';
    for (var gx = x0; gx <= x1; gx++) {
      ctx.strokeStyle = 'rgba(70,95,135,.25)';
      ctx.beginPath(); ctx.moveTo(X(gx), padT); ctx.lineTo(X(gx), H - padB); ctx.stroke();
      ctx.fillStyle = '#93a5bf'; ctx.textAlign = 'center';
      ctx.fillText(money(Math.pow(10, gx)), X(gx), H - padB + 18);
    }
    for (var gy = y0; gy <= y1; gy++) {
      ctx.strokeStyle = 'rgba(70,95,135,.25)';
      ctx.beginPath(); ctx.moveTo(padL, Y(gy)); ctx.lineTo(W - padR, Y(gy)); ctx.stroke();
      ctx.fillStyle = '#93a5bf'; ctx.textAlign = 'right';
      ctx.fillText(money(Math.pow(10, gy)), padL - 7, Y(gy) + 4);
    }
    ctx.fillStyle = '#647691'; ctx.textAlign = 'left';
    ctx.fillText('TVL →', W - padR - 42, H - 6);
    ctx.save(); ctx.translate(13, H / 2); ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center'; ctx.fillText('implied value', 0, 0); ctx.restore();
    rows.forEach(function (r) {
      var px = X(Math.log10(r.tvl)), py = Y(Math.log10(r.implied));
      points.push({ x: px, y: py, row: r });
      ctx.beginPath();
      ctx.arc(px, py, r.rank <= 10 ? 5 : 3.4, 0, 2 * Math.PI);
      ctx.fillStyle = verdictColor[r.verdict];
      ctx.globalAlpha = 0.82; ctx.fill(); ctx.globalAlpha = 1;
      if (r.rank <= 5) {
        ctx.fillStyle = '#e8eef7';
        if (px > W - 240) { ctx.textAlign = 'right'; ctx.fillText('#' + r.rank + ' ' + r.name, px - 9, py + 4); }
        else { ctx.textAlign = 'left'; ctx.fillText('#' + r.rank + ' ' + r.name, px + 8, py + 4); }
      }
    });
    var lx = padL + 8;
    Object.keys(verdictColor).forEach(function (v) {
      ctx.beginPath(); ctx.arc(lx + 5, padT + 8, 4, 0, 2 * Math.PI);
      ctx.fillStyle = verdictColor[v]; ctx.fill();
      ctx.fillStyle = '#c6d2e4'; ctx.textAlign = 'left';
      ctx.fillText(v, lx + 14, padT + 12);
      lx += 14 + ctx.measureText(v).width + 22;
    });
  })();
  canvas.addEventListener('click', function (ev) {
    var rect = canvas.getBoundingClientRect();
    var mx = (ev.clientX - rect.left) * canvas.width / rect.width;
    var my = (ev.clientY - rect.top) * canvas.height / rect.height;
    var best = null, bestD = 1e9;
    points.forEach(function (pt) {
      var d = (pt.x - mx) * (pt.x - mx) + (pt.y - my) * (pt.y - my);
      if (d < bestD) { bestD = d; best = pt; }
    });
    if (best && bestD < 900) openDetail(best.row.slug, true);
  });

  // ------------------------------------------------------------------ board
  var columns = [
    ['rank', 'Rank'], ['name', 'Protocol'], ['tvl', 'TVL'], ['growth7d', '7d'],
    ['ageYears', 'Age'], ['launchValue', 'Launch value'], ['odds', 'Token odds'],
    ['implied', 'Implied value'], ['verdict', 'Verdict'], ['net', 'Net EV'],
  ];
  $('headrow').innerHTML = columns.map(function (c) {
    return '<th data-key="' + c[0] + '">' + c[1] + '</th>';
  }).join('');

  var categories = {}, chains = {};
  rows.forEach(function (r) {
    categories[r.category] = 1;
    r.chains.forEach(function (c) { chains[c] = 1; });
  });
  Object.keys(categories).sort().forEach(function (c) {
    $('category').innerHTML += '<option>' + esc(c) + '</option>';
  });
  Object.keys(chains).sort().forEach(function (c) {
    $('chain').innerHTML += '<option>' + esc(c) + '</option>';
  });

  var sortKey = 'rank', sortDir = 1, selected = null;
  function visibleRows() {
    var q = $('q').value.trim().toLowerCase();
    var cat = $('category').value, chain = $('chain').value, verdict = $('verdict').value;
    var wlOnly = $('watchlist').checked;
    var out = rows.filter(function (r) {
      return (!q || r.name.toLowerCase().indexOf(q) >= 0 || r.slug.indexOf(q) >= 0) &&
        (!cat || r.category === cat) &&
        (!chain || r.chains.indexOf(chain) >= 0) &&
        (!verdict || r.verdict === verdict) &&
        (!wlOnly || r.watchlist);
    });
    out.sort(function (a, b) {
      var va = a[sortKey], vb = b[sortKey];
      if (va === null || va === undefined) va = -Infinity;
      if (vb === null || vb === undefined) vb = -Infinity;
      if (typeof va === 'string') return sortDir * va.localeCompare(vb);
      return sortDir * (va - vb);
    });
    return out;
  }
  function render() {
    var out = visibleRows();
    $('count').textContent = out.length + ' of ' + rows.length + ' ranked protocols';
    $('empty').hidden = out.length > 0;
    $('rows').innerHTML = out.map(function (r) {
      var growth = r.growth7d === null ? '—'
        : '<span class="' + (r.growth7d >= 0 ? 'pos' : 'neg') + '">' +
          (r.growth7d >= 0 ? '+' : '') + r.growth7d.toFixed(1) + '%</span>';
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === selected ? ' class="selected"' : '') + '>' +
        '<td><span class="rank">#' + r.rank + '</span><span class="rankrange">range ' + r.rankLo + '–' + r.rankHi + '</span></td>' +
        '<td><span class="pname">' + esc(r.name) + (r.watchlist ? '<span class="wl">WATCHLIST</span>' : '') + '</span>' +
          '<span class="psub">' + esc(r.category) + ' · ' + r.chainCount + ' chain' + (r.chainCount === 1 ? '' : 's') +
          ' · farm on ' + esc(r.farmChain) + '</span></td>' +
        '<td>' + money(r.tvl) + '</td><td>' + growth + '</td>' +
        '<td>' + (r.ageYears === null ? '—' : r.ageYears.toFixed(1) + 'y') + '</td>' +
        '<td>' + money(r.launchValue) + '</td>' +
        '<td><span class="oddsbar"><i style="width:' + pct(r.odds) + '"></i></span>' + pct(r.odds) + '</td>' +
        '<td><b>' + money(r.implied) + '</b><span class="range">' + money(r.impliedLo) + ' – ' + money(r.impliedHi) + '</span></td>' +
        '<td><span class="verdict v-' + r.verdict + '">' + r.verdict + '</span></td>' +
        '<td class="' + (r.net >= 0 ? 'pos' : 'neg') + '">' + money(r.net) + '</td></tr>';
    }).join('');
    Array.prototype.forEach.call($('rows').children, function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-slug'), false); });
    });
  }
  ['q', 'category', 'chain', 'verdict', 'watchlist'].forEach(function (id) {
    $(id).addEventListener('input', render);
    $(id).addEventListener('change', render);
  });
  Array.prototype.forEach.call($('headrow').children, function (th) {
    th.addEventListener('click', function () {
      var key = th.getAttribute('data-key');
      if (sortKey === key) sortDir = -sortDir;
      else { sortKey = key; sortDir = key === 'rank' || key === 'name' ? 1 : -1; }
      render();
    });
  });

  // ----------------------------------------------------------------- detail
  function openDetail(slug, scroll) {
    var r = rows.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    selected = slug;
    var kv = function (k, v) { return '<div class="kv"><span>' + k + '</span><span>' + v + '</span></div>'; };
    $('detail').innerHTML =
      '<div class="detail"><div class="detail-head"><div>' +
      '<h2>#' + r.rank + ' ' + esc(r.name) + ' <span class="verdict v-' + r.verdict + '">' + r.verdict + '</span></h2>' +
      '<div class="sub">' + esc(r.category) + ' (' + esc(r.family) + ' family) · ' + esc(r.chains.join(', ')) +
      (r.watchlist ? ' · watchlist' : '') + ' · rank range ' + r.rankLo + '–' + r.rankHi + ' (bootstrap P10–P90)</div></div>' +
      '<button class="close" id="close-detail">Close</button></div>' +
      '<div class="detail-grid"><div><h2>Model breakdown</h2>' +
      kv('TVL', money(r.tvl)) +
      kv('7-day TVL change', r.growth7d === null ? 'not reported' : r.growth7d.toFixed(1) + '%') +
      kv('Listed', r.listedAt || 'date not recorded') +
      kv('Age with no token recorded', r.ageYears === null ? 'unknown' : r.ageYears.toFixed(1) + ' years') +
      kv('Launch value if token issued', money(r.launchValue)) +
      kv('Token odds (peer model)', pct(r.odds)) +
      kv('Implied value = launch × odds', money(r.implied)) +
      kv('Implied range (CV interquartile)', money(r.impliedLo) + ' – ' + money(r.impliedHi)) +
      '<h2 style="margin-top:18px">Farm economics (' + D.assumptions.weeks + ' weeks)</h2>' +
      kv('Deposit sized at net optimum', money(r.deposit) + ' on ' + esc(r.farmChain)) +
      kv('Expected gross (diluted ' + D.assumptions.dilution + '×)', money(r.expectedGross)) +
      kv('Gas + bridge', money(r.gasCost)) +
      kv('Carry hurdle ' + D.assumptions.carryRatePct + '%', money(r.carryCost)) +
      kv('Net expected value', money(r.net) + ' (' + money(r.netPerHour) + '/hour)') +
      kv('Upkeep', r.minutesPerWeek + ' min/week') +
      '</div><div><h2>Costed farm plan</h2><ol class="steps">' +
      r.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
      '</ol></div></div></div>';
    $('close-detail').addEventListener('click', function () {
      $('detail').innerHTML = ''; selected = null; render();
    });
    render();
    if (scroll) $('detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('footernote').textContent =
    'Method: launch value is the median of three Huber-robust log-log size curves (chain count, chains≥5 indicator, and ' +
    'clipped 7-day growth variants), each with a shrunk category-family adjustment, fitted on ' + D.value.peers +
    ' comparable protocols whose token already trades (mcap recorded, placeholders excluded); token odds are a ridge logistic ' +
    'model with one-hot category and chain-identity effects (home chain + presence, top-12 chains) on ' + D.odds.universe +
    ' protocols outside bridge/CEX/liquid-staking categories, using size, age, growth, chain count and name traits. ' +
    'Market-cap presence is never an odds feature: it is recorded only for token protocols, so it would leak the label. ' +
    'A protocol is pre-token when its DefiLlama record carries no CoinGecko id or symbol — that is what the record says, never proof it has no token. ' +
    'Implied value does not predict whether or when a token is issued, and is this entry\u2019s own claim, never make.fun\u2019s. ' +
    'Farm verdicts assume pro-rata share diluted ' + D.assumptions.dilution + '×, a ' + D.assumptions.carryRatePct +
    '% carry hurdle over ' + D.assumptions.weeks + ' weeks, and chain-tier gas; check the protocol\u2019s own site before sending funds. ' +
    'Snapshot ' + D.asOf + ', source: ' + D.source + '.';

  // Deep links for screenshots and sharing: #detail=<slug>, #verdict=FARM, #category=Dexs
  var hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (hash.get('verdict')) $('verdict').value = hash.get('verdict');
  if (hash.get('category')) $('category').value = hash.get('category');
  if (hash.get('chain')) $('chain').value = hash.get('chain');
  if (hash.get('q')) $('q').value = hash.get('q');
  render();
  // Focus modes for deep links: #detail=<slug> shows the detail view alone,
  // a filter hash shows controls + board from the top. No scrolling needed,
  // so captures and shared links land exactly on the relevant view.
  if (hash.get('detail')) {
    openDetail(hash.get('detail'), false);
    document.body.classList.add('focus-detail');
  } else if (hash.get('verdict') || hash.get('category') || hash.get('q')) {
    document.body.classList.add('focus-board');
  }
})();
