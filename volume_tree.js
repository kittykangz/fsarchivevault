try {
  var _theme = localStorage.getItem('theme');
  if (!_theme) { _theme = 'dark'; localStorage.setItem('theme', _theme); }
  document.documentElement.classList.toggle('dark', _theme === 'dark');
} catch (e) {}

function toggleDarkMode() {
  var isDark = document.documentElement.classList.toggle('dark');
  try { localStorage.setItem('theme', isDark ? 'dark' : 'light'); } catch (e) {}
}

function vtLog(path) {
  if (typeof logEvent === 'function') logEvent(path);
  else new Image().src = 'https://terril.duckdns.org/event/' + path;
}

document.documentElement.classList.add('loading');
document.body.classList.add('loading');

window.addEventListener('DOMContentLoaded', async function () {
  // one failing step must not leave the page loader up
  const run = step => { try { return step(); } catch (e) { console.error(e); } };
  const assets = await SitePartials.load();
  run(() => checkLogin());
  run(() => loadFavorites());
  await SitePartials.ready(assets);
  SitePartials.dismissLoader();
});

function fetchJSON(url) {
  return fetch(url, { cache: 'no-cache' }).then(function (r) {
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return r.json();
  });
}

(function stats() {
  var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };

  fetchJSON('unique_images.json').then(function (d) { set('unique-images', d.unique_images.toLocaleString()); })
    .catch(function (e) { console.error(e); });
  fetchJSON('unassigned_count.json').then(function (d) { set('unassigned-images', d.unassigned_count.toLocaleString()); })
    .catch(function (e) { console.error(e); });

  fetchJSON('member_counts_last.json').then(function (counts) {
    var groups = {}, total = 0, members = 0;
    Object.keys(counts).forEach(function (k) {
      if (k.charAt(0) === '_') return;
      var g = k.split('/')[0];
      groups[g] = (groups[g] || 0) + counts[k];
      total += counts[k];
      members++;
    });
    var nGroups = Object.keys(groups).length;
    var gb = counts._archive_size ? parseFloat(String(counts._archive_size).replace(/\s*GB/i, '')) : 0;

    set('total-images', total.toLocaleString());
    set('total-groups', nGroups);
    set('total-members', members);
    set('avg-images-per-group', Math.round(total / nGroups).toLocaleString());
    set('avg-images-per-member', Math.round(total / members).toLocaleString());
    set('archive-size', counts._archive_size || 'N/A');
    set('images-per-gb', gb > 0 ? Math.round(total / gb).toLocaleString() : 'N/A');
    set('avg-size-per-image', gb > 0 ? ((gb * 1024) / total).toFixed(2) + ' MB' : 'N/A');
  }).catch(function (e) { console.error(e); });
})();

var VT = { data: null, view: '2021', tiles: {} };
try { VT.view = localStorage.getItem('graph-view') === 'full' ? 'full' : '2021'; } catch (e) {}

function vtColor(i) {
  var l = document.documentElement.classList.contains('dark') ? 68 : 45;
  return 'hsl(' + ((i * 137.508) % 360).toFixed(1) + ', 65%, ' + l + '%)';
}

function vtEsc(s) {
  return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}

function vtFmtShort(n) {
  if (n >= 10000) return Math.round(n / 1000) + 'k';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}

function vtNiceMax(v) {
  if (v <= 0) return 10;
  var m = v * 1.08, p = Math.pow(10, Math.floor(Math.log10(m))), f = m / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

function vtStartIndex() {
  var d = VT.data.dates;
  if (VT.view === 'full') {
    var first = 0;
    outer: for (var i = 0; i < d.length; i++) {
      for (var g = 0; g < VT.data.groups.length; g++) {
        if (VT.data.totals[VT.data.groups[g]][i] > 0) { first = i; break outer; }
      }
    }
    return Math.max(0, first - 3);
  }
  var s = d.findIndex(function (x) { return x.slice(0, 4) >= '2021'; });
  return s < 0 ? 0 : s;
}

function vtSeriesFor(group) {
  var D = VT.data;
  if (group === 'All') {
    return D.groups.map(function (g, i) { return { name: g, values: D.totals[g], color: vtColor(i) }; });
  }
  var mm = D.members[group] || {};
  return Object.keys(mm).map(function (m, i) { return { name: m, values: mm[m], color: vtColor(i) }; });
}

function vtTicks(dates, s) {
  var n = dates.length, years = [];
  for (var i = s; i < n; i++) {
    var y = dates[i].slice(0, 4);
    if (i === s || y !== dates[i - 1].slice(0, 4)) years.push({ y: y, i: i });
  }
  var step = years.length > 12 ? 3 : years.length > 6 ? 2 : 1;
  var span = Math.max(1, n - 1 - s);
  return years.filter(function (t, k) { return k % step === 0; }).map(function (t) {
    return '<span style="left:' + (((t.i - s) / span) * 100).toFixed(2) + '%">' + (t.i === s ? t.y : "'" + t.y.slice(2)) + '</span>';
  }).join('');
}

function vtRenderTile(tile) {
  var D = VT.data, s = vtStartIndex(), n = D.dates.length, span = Math.max(1, n - 1 - s);
  var series = vtSeriesFor(tile.group);
  tile.series = series;
  tile.s = s;

  var max = 0;
  series.forEach(function (se) { for (var i = s; i < n; i++) if (se.values[i] > max) max = se.values[i]; });
  var ymax = vtNiceMax(max), W = 300, H = 100;

  var paths = '';
  [0.25, 0.5, 0.75].forEach(function (f) {
    paths += '<line class="grid" x1="0" x2="' + W + '" y1="' + (H * f) + '" y2="' + (H * f) + '"/>';
  });
  series.forEach(function (se, idx) {
    var pts = [];
    for (var i = s; i < n; i++) {
      pts.push(((i - s) / span * W).toFixed(1) + ',' + (H - 2 - (se.values[i] / ymax) * (H - 6)).toFixed(1));
    }
    paths += '<path class="ln" data-i="' + idx + '" stroke="' + se.color + '" d="M' + pts.join('L') + '"/>';
  });

  tile.svg.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' + paths + '</svg>';
  tile.yl.textContent = vtFmtShort(ymax);
  tile.ticks.innerHTML = vtTicks(D.dates, s);
  tile.el.removeAttribute('data-hi');

  if (tile.group === 'All') {
    document.querySelectorAll('.vt-group').forEach(function (g) {
      var i = D.groups.indexOf(g.dataset.group);
      var dot = g.querySelector('.vt-gdot');
      if (dot && i >= 0) dot.style.setProperty('--c', vtColor(i));
    });
  } else {
    var grp = document.querySelector('.vt-group[data-group="' + CSS.escape(tile.group) + '"]');
    if (grp) grp.querySelectorAll('.vt-row').forEach(function (row) {
      var i = Object.keys(D.members[tile.group] || {}).indexOf(row.dataset.member);
      row.querySelector('.vt-dot').style.setProperty('--c', i >= 0 ? vtColor(i) : 'transparent');
    });
  }
}

function vtBuildTile(group, totalText) {
  var el = document.createElement('div');
  el.className = 'vt-tile' + (group === 'All' ? ' vt-tile-all' : '');
  el.innerHTML =
    '<button type="button" class="vt-tile-head" title="Open the interactive graph">' +
      '<span class="vt-tile-name">' + vtEsc(group) + '</span><span class="vt-tile-total">' + vtEsc(totalText) + '</span></button>' +
    '<div class="vt-plot"><div class="vt-svg"></div><span class="vt-yl"></span><div class="vt-guide"></div></div>' +
    '<div class="vt-ticks"></div>';
  var tile = {
    group: group, el: el, series: [], s: 0,
    plot: el.querySelector('.vt-plot'), svg: el.querySelector('.vt-svg'),
    yl: el.querySelector('.vt-yl'), guide: el.querySelector('.vt-guide'), ticks: el.querySelector('.vt-ticks')
  };
  el.querySelector('.vt-svg').style.cssText = 'position:absolute;inset:0';

  el.querySelector('.vt-tile-head').addEventListener('click', function () { vtOpenModal(group); });

  var tip = document.getElementById('vt-tip');
  tile.plot.addEventListener('pointermove', function (e) {
    if (!tile.series.length) return;
    var r = tile.plot.getBoundingClientRect(), n = VT.data.dates.length, s = tile.s;
    var fx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    var idx = s + Math.round(fx * (n - 1 - s));
    var gx = ((idx - s) / Math.max(1, n - 1 - s)) * 100;
    tile.guide.style.display = 'block';
    tile.guide.style.left = gx + '%';

    var rows = tile.series.map(function (se) { return { name: se.name, v: se.values[idx], c: se.color }; })
      .sort(function (a, b) { return b.v - a.v; });
    tip.innerHTML = '<div class="vt-tip-date">' + vtEsc(VT.data.dates[idx].slice(0, 7)) + ' \u00b7 ' + vtEsc(group) + '</div>' +
      rows.map(function (x) {
        return '<div class="vt-tip-row"><i style="background:' + x.c + '"></i>' + vtEsc(x.name) + '<b>' + x.v.toLocaleString() + '</b></div>';
      }).join('');
    tip.style.display = 'block';
    var tw = tip.offsetWidth, th = tip.offsetHeight;
    var x = e.clientX + 14, y = e.clientY + 14;
    if (x + tw > window.innerWidth - 8) x = e.clientX - tw - 14;
    if (y + th > window.innerHeight - 8) y = window.innerHeight - th - 8;
    tip.style.left = x + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  });
  tile.plot.addEventListener('pointerleave', function () {
    tile.guide.style.display = 'none';
    tip.style.display = 'none';
  });
  return tile;
}

function vtRenderGraphs() {
  Object.keys(VT.tiles).forEach(function (k) { vtRenderTile(VT.tiles[k]); });
}

function vtInitGraphs() {
  var host = document.getElementById('vt-graphs');
  if (!host) return;

  var groups = Array.prototype.map.call(document.querySelectorAll('.vt-group'), function (g) {
    return { name: g.dataset.group, total: g.querySelector('.vt-group-total').textContent };
  });

  fetchJSON('member_activity.json').then(function (data) {
    VT.data = data;
    host.innerHTML = '';
    var allTotal = groups.reduce(function (a, g) { return a + parseInt(g.total.replace(/,/g, ''), 10); }, 0);
    var order = [{ name: 'All', total: allTotal.toLocaleString() }].concat(groups);
    order.forEach(function (g) {
      if (g.name !== 'All' && !data.members[g.name]) return;
      var tile = vtBuildTile(g.name, g.total);
      VT.tiles[g.name] = tile;
      host.appendChild(tile.el);
    });
    vtRenderGraphs();
    vtWireRows();

    var wasDark = document.documentElement.classList.contains('dark');
    new MutationObserver(function () {
      var d = document.documentElement.classList.contains('dark');
      if (d !== wasDark) { wasDark = d; vtRenderGraphs(); }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }).catch(function (e) {
    console.error('member_activity.json', e);
    host.innerHTML = '<div class="vt-empty">graph data unavailable</div>';
  });
}

function vtWireRows() {
  document.querySelectorAll('.vt-group').forEach(function (g) {
    var group = g.dataset.group;
    var tile = VT.tiles[group];
    var all = VT.tiles['All'];
    if (!tile) return;

    function clear(t) {
      t.el.removeAttribute('data-hi');
      t.svg.querySelectorAll('.ln.hi').forEach(function (p) { p.classList.remove('hi'); });
    }
    function light(t, i) {
      if (i < 0) return;
      t.el.dataset.hi = i;
      var p = t.svg.querySelector('.ln[data-i="' + i + '"]');
      if (p) p.classList.add('hi');
    }

    g.querySelectorAll('.vt-row').forEach(function (row) {
      row.addEventListener('mouseenter', function () {
        light(tile, Object.keys(VT.data.members[group] || {}).indexOf(row.dataset.member));
        if (all) light(all, VT.data.groups.indexOf(group));
      });
      row.addEventListener('mouseleave', function () {
        clear(tile);
        if (all) clear(all);
      });
    });

    var head = g.querySelector('.folder-label');
    if (head && all) {
      head.addEventListener('mouseenter', function () { light(all, VT.data.groups.indexOf(group)); });
      head.addEventListener('mouseleave', function () { clear(all); });
    }
  });
}

(function graphControls() {
  var btns = document.querySelectorAll('.graph-view-btn[data-graph-view]');
  function mark() { btns.forEach(function (b) { b.classList.toggle('active', b.dataset.graphView === VT.view); }); }
  mark();
  btns.forEach(function (b) {
    b.addEventListener('click', function () {
      VT.view = b.dataset.graphView;
      try { localStorage.setItem('graph-view', VT.view); } catch (e) {}
      mark();
      if (VT.data) vtRenderGraphs();
      vtLog('volume-tree-graph-view/' + VT.view);
    });
  });
})();

function vtOpenModal(group) {
  group = group || 'All';
  var modal = document.getElementById('interactive-graph-modal');
  var frame = document.getElementById('interactive-graph-frame');
  var win = frame.contentWindow;

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';

  if (win && win.__activityReady && typeof win.openMode === 'function') {
    var show = function () { frame.style.visibility = ''; };
    frame.style.visibility = 'hidden';
    win.openMode(group);
    win.requestAnimationFrame(function () { win.requestAnimationFrame(show); });
    setTimeout(show, 400);
  } else {
    frame.setAttribute('src', 'member-activity.html#' + encodeURIComponent(group));
  }
  vtLog('volume-tree-graph-interactive/' + group);
}

(function modal() {
  var modal = document.getElementById('interactive-graph-modal');
  if (!modal) return;
  document.body.appendChild(modal);
  function close() {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }
  document.getElementById('open-interactive-graph').addEventListener('click', function () { vtOpenModal('All'); });
  document.getElementById('close-interactive-graph').addEventListener('click', close);
  modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && modal.classList.contains('open')) close(); });
})();


var CL_ASSET_BASE = 'https://terril.duckdns.org/ASSETS/CL/';

function parseChangelog(text) {
  var lines = String(text).replace(/\r/g, '').split('\n');
  var entries = [], cur = null, sec = null;
  var DATE = '(\\d{6}|\\{date\\})';
  var reBlock = new RegExp('^##\\s+' + DATE + '\\s*(?:\\[([^\\]]*)\\])?\\s*(?:[\\u2013\\u2014-]\\s*(.*))?$');
  var reLegacy = new RegExp('^' + DATE + '\\s*(?:\\[([^\\]]*)\\])?\\s*[\\u2013\\u2014-]\\s*(.+)$');
  var reSection = /^###\s+(.+)$/;
  var reBullet = /^[*-]\s+(.+)$/;
  var tags = function (s) { return s ? s.split(',').map(function (t) { return t.trim(); }).filter(Boolean) : []; };
  var clean = function (s) { return s.trim().replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1'); };

  lines.forEach(function (raw) {
    var line = raw.trim(), m;
    if (!line) return;
    if ((m = reBlock.exec(line))) {
      cur = { date: m[1], tags: tags(m[2]), title: clean(m[3] || ''), sections: [], items: [], media: [] };
      entries.push(cur); sec = null; return;
    }
    if ((m = reLegacy.exec(line))) {
      cur = {
        date: m[1], tags: tags(m[2]), title: '', sections: [], media: [],
        items: m[3].split(/;\s*/).map(clean).filter(Boolean)
      };
      entries.push(cur); sec = null; return;
    }
    if (!cur) return;
    if (line.charAt(0) === '!') {
      // optional size after the paren: {162x124}, {162x}, {x124} or #wh162,124
      var im, reImg = /!\[([^\]]*)\]\(([^)\s]+)\)(?:\s*(?:\{\s*(\d*)\s*[x,]\s*(\d*)\s*\}|#wh(\d*)[x,](\d*)))?/g;
      while ((im = reImg.exec(line))) cur.media.push({
        alt: im[1].trim(),
        src: /^(https?:)?\/\//.test(im[2]) ? im[2] : CL_ASSET_BASE + im[2].replace(/^\/+/, ''),
        w: +(im[3] || im[5] || 0),
        h: +(im[4] || im[6] || 0)
      });
      return;
    }
    if ((m = reSection.exec(line))) { sec = { name: clean(m[1]), items: [] }; cur.sections.push(sec); return; }
    if ((m = reBullet.exec(line))) { (sec ? sec.items : cur.items).push(clean(m[1])); return; }
    var list = sec ? sec.items : cur.items;
    if (list.length) list[list.length - 1] += ' ' + clean(line);
  });

  entries.forEach(function (e) {
    if (!e.tags.length) e.tags = e.sections.map(function (s) { return s.name; });
  });
  return entries;
}

var clEntries = [];

function clIsGif(src) { return /\.gif($|[?#])/i.test(src); }

function clIsVideo(src) { return /\.(mp4|webm)($|[?#])/i.test(src); }

// plays thumbnails only while they're actually on screen (closed entries count as off screen)
var clSeen = 'IntersectionObserver' in window ? new IntersectionObserver(function (items) {
  items.forEach(function (it) {
    if (it.isIntersecting) clPlay(it.target); else it.target.pause();
  });
}) : null;

function clPlay(v) {
  v.muted = true;
  var p = v.play();
  if (p) p.catch(function () {});
}

function clFreeze(img) {
  var btn = img.closest('.cl-thumb');
  if (!btn || !btn.classList.contains('is-gif') || btn.querySelector('canvas')) return;
  function snap() {
    try {
      var c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      btn.insertBefore(c, img);
      btn.classList.add('frozen');
    } catch (e) {}
  }
  if (img.complete && img.naturalWidth) snap(); else img.addEventListener('load', snap, { once: true });
}

function renderChangelog(entries) {
  var list = document.getElementById('changelog-list');
  if (!list) return;
  clEntries = entries;

  var li = function (t) { return '<li>' + vtEsc(t) + '</li>'; };

  list.innerHTML = entries.map(function (e, idx) {
    var date = e.date === '{date}' ? 'draft' : e.date;
    var peek = e.title || (e.items[0] || '');
    var chips = e.tags.length
      ? '<span class="cl-tags">' + e.tags.map(function (t) { return '<span class="cl-tag">' + vtEsc(t) + '</span>'; }).join('') + '</span>'
      : '<span class="cl-peek">' + vtEsc(peek) + '</span>';
    var body = '';
    if (e.title) body += '<div class="cl-title">' + vtEsc(e.title) + '</div>';
    if (e.items.length) body += '<ul class="cl-items">' + e.items.map(li).join('') + '</ul>';
    e.sections.forEach(function (s) {
      body += '<div class="cl-sec">' + vtEsc(s.name) + '</div><ul class="cl-items">' + s.items.map(li).join('') + '</ul>';
    });
    var photos = e.media.length
      ? '<span class="cl-photos" title="' + e.media.length + (e.media.length === 1 ? ' image' : ' images') + '"><i class="ti ti-photo" aria-hidden="true"></i>' + e.media.length + '</span>'
      : '';
    if (e.media.length) {
      body += '<div class="cl-media">' + e.media.map(function (m, mi) {
        var size = (m.w ? 'width:' + m.w + 'px;' : '') + (m.h ? 'height:' + m.h + 'px;' : '');
        var auto = m.w && !m.h ? ' auto-h' : m.h && !m.w ? ' auto-w' : '';
        var tag = clIsVideo(m.src)
          ? '<video data-src="' + vtEsc(m.src) + '" muted loop playsinline preload="auto"></video>'
          : '<img data-src="' + vtEsc(m.src) + '" alt="' + vtEsc(m.alt) + '" decoding="async">';
        return '<button type="button" class="cl-thumb' + (clIsGif(m.src) ? ' is-gif' : '') + auto + '"' + (size ? ' style="' + size + '"' : '') + '" data-m="' + mi + '" aria-label="' + vtEsc(m.alt || 'Open image ' + (mi + 1)) + '">' + tag + '</button>';
      }).join('') + '</div>';
    }
    return '<li class="cl-entry' + (idx === 0 ? ' latest' : '') + '" data-i="' + idx + '">' +
      '<button type="button" class="cl-head" aria-expanded="false"><i class="ti ti-chevron-right cl-chev" aria-hidden="true"></i>' +
      '<span class="cl-date">' + vtEsc(date) + '</span>' + chips + photos + '</button>' +
      '<div class="cl-body"><div>' + body + '</div></div></li>';
  }).join('');
}

var clViewer = null;

function clViewerOpen(entryIdx, at) {
  var media = (clEntries[entryIdx] || {}).media || [];
  if (!media.length) return;
  var idx = at || 0;

  if (!clViewer) {
    var el = document.createElement('div');
    el.className = 'cl-viewer';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML =
      '<button type="button" class="cl-viewer-btn cl-viewer-close" aria-label="Close"><i class="ti ti-x"></i></button>' +
      '<button type="button" class="cl-viewer-btn cl-viewer-prev" aria-label="Previous image"><i class="ti ti-chevron-left"></i></button>' +
      '<button type="button" class="cl-viewer-btn cl-viewer-next" aria-label="Next image"><i class="ti ti-chevron-right"></i></button>' +
      '<img class="cl-viewer-img" alt="">' +
      '<video class="cl-viewer-img cl-viewer-vid" muted loop autoplay playsinline></video>' +
      '<div class="cl-viewer-cap"><span class="cl-viewer-n"></span><span class="cl-viewer-alt"></span></div>' +
      '<div class="cl-viewer-strip"></div>';
    document.body.appendChild(el);
    clViewer = el;

    var st = { media: [], idx: 0, entry: 0 };
    el._st = st;

    el.addEventListener('click', function (e) {
      if (e.target.closest('.cl-viewer-close') || e.target === el) clViewerClose();
      else if (e.target.closest('.cl-viewer-prev')) clViewerStep(-1);
      else if (e.target.closest('.cl-viewer-next')) clViewerStep(1);
      else {
        var th = e.target.closest('.cl-viewer-th');
        if (th) clViewerGo(+th.dataset.m);
      }
    });
    document.addEventListener('keydown', function (e) {
      if (!el.classList.contains('open')) return;
      if (e.key === 'Escape') clViewerClose();
      else if (e.key === 'ArrowLeft') clViewerStep(-1);
      else if (e.key === 'ArrowRight') clViewerStep(1);
    });
    var x0 = null;
    el.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (x0 === null) return;
      var dx = e.changedTouches[0].clientX - x0;
      x0 = null;
      if (Math.abs(dx) > 50) clViewerStep(dx < 0 ? 1 : -1);
    });
  }

  clViewer._st.media = media;
  clViewer._st.idx = idx;
  clViewer._st.entry = entryIdx;
  clViewer.querySelector('.cl-viewer-strip').innerHTML = media.length > 1 ? media.map(function (m, i) {
    return '<button type="button" class="cl-viewer-th" data-m="' + i + '" aria-label="' + vtEsc(m.alt || 'Image ' + (i + 1)) + '">' + (clIsVideo(m.src)
      ? '<video src="' + vtEsc(m.src) + '" muted loop autoplay playsinline></video>'
      : '<img src="' + vtEsc(m.src) + '" alt="" decoding="async">') + '</button>';
  }).join('') : '';
  clViewer.classList.add('open');
  clViewer.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  clViewerShow();
}

function clViewerShow() {
  var st = clViewer._st, m = st.media[st.idx], multi = st.media.length > 1;
  var img = clViewer.querySelector('.cl-viewer-img');
  var vid = clViewer.querySelector('.cl-viewer-vid'), isVid = clIsVideo(m.src);
  img.style.display = isVid ? 'none' : '';
  vid.style.display = isVid ? '' : 'none';
  if (isVid) {
    img.removeAttribute('src');
    vid.src = m.src;
    vid.setAttribute('aria-label', m.alt);
    clPlay(vid);
  } else {
    clStop(vid);
    img.src = m.src;
    img.alt = m.alt;
  }
  clViewer.querySelector('.cl-viewer-n').textContent = multi ? (st.idx + 1) + ' / ' + st.media.length : '';
  clViewer.querySelector('.cl-viewer-alt').textContent = m.alt;
  clViewer.querySelector('.cl-viewer-prev').style.display = multi ? '' : 'none';
  clViewer.querySelector('.cl-viewer-next').style.display = multi ? '' : 'none';
  clViewer.querySelectorAll('.cl-viewer-th').forEach(function (b, i) {
    var on = i === st.idx;
    b.classList.toggle('active', on);
    if (on) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  });
  if (multi) [1, -1].forEach(function (d) {
    var next = st.media[(st.idx + d + st.media.length) % st.media.length].src;
    if (!clIsVideo(next)) new Image().src = next;
  });
}

function clStop(v) {
  v.pause();
  v.removeAttribute('src');
  v.load();
}

function clViewerGo(i) {
  var st = clViewer._st;
  if (i === st.idx || i < 0 || i >= st.media.length) return;
  st.idx = i;
  clViewerShow();
  vtLog('changelog-image-nav/volume_tree/' + st.entry + '/' + i);
}

function clViewerStep(d) {
  var st = clViewer._st;
  if (st.media.length < 2) return;
  clViewerGo((st.idx + d + st.media.length) % st.media.length);
}

function clViewerClose() {
  if (clViewer.classList.contains('open')) vtLog('changelog-image-close/volume_tree/' + clViewer._st.entry);
  clViewer.classList.remove('open');
  clViewer.setAttribute('aria-hidden', 'true');
  clViewer.querySelector('.cl-viewer-img').removeAttribute('src');
  clStop(clViewer.querySelector('.cl-viewer-vid'));
  clViewer.querySelector('.cl-viewer-strip').innerHTML = '';
  document.body.style.overflow = '';
}

(function changelog() {
  var list = document.getElementById('changelog-list');
  if (!list) return;
  var MODES = ['tags', 'latest', 'all'];
  var mode = 'latest';
  try { var saved = localStorage.getItem('changelog-mode'); if (MODES.indexOf(saved) >= 0) mode = saved; } catch (e) {}

  var btns = document.querySelectorAll('.graph-view-btn[data-cl-mode]');
  function setOpen(entry, open) {
    entry.classList.toggle('open', open);
    if (open) entry.querySelectorAll('.cl-thumb img[data-src]').forEach(function (img) {
      img.src = img.dataset.src; img.removeAttribute('data-src'); clFreeze(img);
    });
    if (open) entry.querySelectorAll('.cl-thumb video[data-src]').forEach(function (v) {
      v.muted = true; v.src = v.dataset.src; v.removeAttribute('data-src');
      if (clSeen) clSeen.observe(v); else clPlay(v);
    });
    entry.querySelector('.cl-head').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function apply() {
    btns.forEach(function (b) { b.classList.toggle('active', b.dataset.clMode === mode); });
    list.querySelectorAll('.cl-entry').forEach(function (el, i) {
      setOpen(el, mode === 'all' || (mode === 'latest' && i === 0));
    });
  }

  btns.forEach(function (b) {
    b.addEventListener('click', function () {
      mode = b.dataset.clMode;
      try { localStorage.setItem('changelog-mode', mode); } catch (e) {}
      apply();
      vtLog('changelog-mode/volume_tree/' + mode);
    });
  });

  list.addEventListener('click', function (e) {
    var thumb = e.target.closest('.cl-thumb');
    if (thumb) {
      var te = thumb.closest('.cl-entry');
      clViewerOpen(+te.dataset.i, +thumb.dataset.m);
      vtLog('changelog-image/volume_tree/' + te.dataset.i + '/' + thumb.dataset.m);
      return;
    }
    var head = e.target.closest('.cl-head');
    if (!head) return;
    var entry = head.parentElement;
    var open = !entry.classList.contains('open');
    setOpen(entry, open);
    vtLog('changelog-entry/volume_tree/' + entry.dataset.i + '/' + (open ? 'open' : 'closed'));
  });

  fetch('changelog.txt', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error('changelog.txt ' + r.status); return r.text(); })
    .then(function (text) { renderChangelog(parseChangelog(text)); apply(); })
    .catch(function (e) { console.error(e); list.innerHTML = '<li class="vt-empty">changelog unavailable</li>'; });
})();

vtInitGraphs();

if (typeof module !== 'undefined') module.exports = { parseChangelog: parseChangelog };