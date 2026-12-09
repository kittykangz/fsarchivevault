/*  glitch-fx.js — the archive's text glitch effects, shared.
    ============================================================================================
    Same look as the member page header: characters cycle through random glyphs in weighted
    "looks" (off / ghost / dim / bright / outline / block) and lock in one by one with a short
    gold flash. Uses the classes .gfx-ch and .gfx-ch.lk-<look> (style them per page).

    GlitchFX.decode(elements, opts)   startup: every live character scrambles, then locks.
                                      Returns a Promise that resolves when all are back to normal.
    GlitchFX.burst(elements, opts)    periodic: a few random characters flicker, then restore.
    GlitchFX.roll(digits, opts)       odometer startup: digit spans roll and lock left to right.
    GlitchFX.rollGlitch(digits, opts) odometer periodic: one or two digits reroll briefly.
    GlitchFX.every(fn, first, every)  calls fn after `first` ms, then every `every` ms ([min,max]),
                                      skipping while the tab is hidden.
    GlitchFX.defaults                 the default options of each effect (change them here).

    Elements must be text-only (no child elements) — except a single i18n.js Korean wrapper,
    which is handled: the Korean text is animated and the English original is put back at the
    end so i18n.js re-translates and re-wraps it. Anything else is skipped silently.
    An element is never animated by two effects at once.
    ============================================================================================ */
(function () {
  'use strict';
  if (window.GlitchFX) return;

  var DEFAULTS = {
    decode: {
      lock: [200, 1100],          // ms until each character locks, from the start
      step: [80, 180],            // ms between glyph/look changes of one character
      looks: {                    // by time left before that character locks
        early: { off: 3, ghost: 3, outline: 3, dim: 3, bright: 1 },   // > 520ms
        mid:   { ghost: 1, outline: 2, dim: 4, bright: 3 },            // > 220ms
        late:  { dim: 1, bright: 4, block: 3 }                         // last 220ms
      },
      flash: 420,                 // ms of the afterglow once a character locks (0 = none)
      glow: 'var(--gold)'         // afterglow colour (any CSS colour, var() works)
    },
    burst: {
      count: [2, 6],              // characters hit per burst, across all elements
      spread: [0, 600],           // when each one starts, within the burst
      length: [100, 500],         // how long each one flickers
      step: 60,
      looks: { off: 1, outline: 2, bright: 3, block: 2 }
    },
    roll: { first: 650, per: 110, tick: 45 },          // first digit locks at `first`, then one every `per`
    rollGlitch: { count: [1, 1], length: [180, 180], spread: [0, 0], tick: 60 }
  };

  var R = function (r) { return r[0] + Math.random() * (r[1] - r[0]); };
  var RI = function (r) { return Math.floor(r[0] + Math.random() * (r[1] - r[0] + 1)); };
  var pick = function (s) { return s[Math.floor(Math.random() * s.length)]; };
  function wpick(w) {
    var tot = 0, k;
    for (k in w) tot += w[k];
    var x = Math.random() * tot, last = 'dim';
    for (k in w) { last = k; x -= w[k]; if (x < 0) return k; }
    return last;
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function merge(base, o) {
    var out = {}, k;
    for (k in base) out[k] = base[k];
    for (k in (o || {})) if (o[k] !== undefined) out[k] = o[k];
    return out;
  }

  var UP = 'ABCDEFGHJKLNOPQRSTUVXYZ', LO = 'abcdeghknopqsuvxyz', DG = '0123456789';
  var NAR = 'ijltfrI', WID = 'mwMW';
  var LIVE = /[A-Za-z0-9가-힣]/;
  function scr(ch) {
    if (/[가-힣]/.test(ch)) return String.fromCharCode(0xAC00 + Math.floor(Math.random() * 11172));
    if (/[0-9]/.test(ch)) return pick(DG);
    if (!/[A-Za-z]/.test(ch)) return ch;
    if (NAR.indexOf(ch) !== -1) return pick(NAR);
    if (WID.indexOf(ch) !== -1) return pick(WID);
    return ch === ch.toUpperCase() ? pick(UP) : pick(LO);
  }

  var busy = new WeakSet();

  /* Text-only check; returns the text to animate and what to put back at the end. */
  function textOf(el) {
    if (!el || !el.isConnected || busy.has(el)) return null;
    var onlyWrap = el.children.length === 1 && el.childNodes.length === 1 && el.firstElementChild.classList.contains('i18n-ko');
    if (el.children.length && !onlyWrap) return null;
    var text = el.textContent;
    if (!text.trim() || /[\uD800-\uDFFF]/.test(text)) return null;
    if (!el.getClientRects().length) return null;                // not rendered
    var orig = text;
    var I = window.I18n;
    if (onlyWrap && I && I.original) orig = I.original(el) || text;
    else if (I && I.lang === 'ko' && I.tr) {
      // Not translated yet (e.g. just inserted, i18n.js runs a moment later): animate the Korean
      // text now and put the English back at the end, so i18n.js translates and wraps it as usual.
      var ko = I.tr(text);
      if (ko && ko !== text) text = ko;
    }
    return { text: text, orig: orig, hangul: /[가-힣]/.test(text) };
  }

  /* The characters live in one inline run inside the element, so a flex/grid parent sees a single
     item (its gap doesn't spread the letters). Korean text gets i18n.js's wrapper class, so it
     uses the same font, size and line height as when it is translated normally. */
  function makeRun(hangul) {
    var run = document.createElement('span');
    run.className = 'gfx-run' + (hangul ? ' i18n-ko' : '');
    run.style.whiteSpace = 'pre';
    if (hangul) run.setAttribute('lang', 'ko');
    return run;
  }

  /* Per-character widths, so swapping glyphs never reflows the line. */
  function measure(el, text, hangul) {
    var probe = el.cloneNode(false);
    probe.removeAttribute('id');
    var run = makeRun(hangul);
    run.textContent = text;
    probe.appendChild(run);
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;white-space:pre;width:auto;height:auto';
    el.parentNode.insertBefore(probe, el);
    var node = run.firstChild, r = document.createRange(), L = [], Rt = [];
    for (var i = 0; i < text.length; i++) {
      r.setStart(node, i); r.setEnd(node, i + 1);
      var b = r.getBoundingClientRect();
      L.push(b.left); Rt.push(b.right);
    }
    var box = probe.getBoundingClientRect();
    probe.remove();
    var out = L.map(function (l, i) { return (i + 1 < L.length ? L[i + 1] : Rt[i]) - l; });
    out.total = box.width; out.height = box.height;
    return out;
  }

  /* Split an element into one span per character. Returns its chars + a restore function. */
  function explode(el) {
    var t = textOf(el);
    if (!t) return null;
    var text = t.text, w = measure(el, text, t.hangul), prevStyle = el.getAttribute('style');
    busy.add(el);
    var color = getComputedStyle(el).color;
    var run = makeRun(t.hangul);
    el.textContent = '';
    el.appendChild(run);
    var chars = [];
    for (var i = 0; i < text.length; i++) {
      var sp = document.createElement('span');
      sp.className = 'gfx-ch';
      if (w[i] > 0) sp.style.width = w[i] + 'px';
      sp.textContent = text[i];
      run.appendChild(sp);
      chars.push({ sp: sp, final: text[i], live: LIVE.test(text[i]), color: color, nextAt: 0 });
    }
    return {
      chars: chars,
      restore: function () {
        el.textContent = t.orig;
        if (prevStyle == null) el.removeAttribute('style'); else el.setAttribute('style', prevStyle);
        busy.delete(el);
      }
    };
  }

  function lockGlow(c, age, flash, glow) {
    var s = c.sp.style;
    if (age >= flash) { s.removeProperty('opacity'); s.removeProperty('text-shadow'); s.removeProperty('color'); return false; }
    var f = 1 - age / flash;
    s.opacity = age < 105 ? 0.35 + (age / 105) * 0.65 : age < 180 ? 1 - ((age - 105) / 75) * 0.3 : age < 300 ? 0.7 + ((age - 180) / 120) * 0.3 : 1;
    s.textShadow = '0 0 ' + (6 * f).toFixed(1) + 'px color-mix(in srgb, ' + glow + ' ' + Math.round(70 * f) + '%, transparent)';
    s.color = 'color-mix(in srgb, ' + glow + ' ' + Math.round(100 * f) + '%, ' + c.color + ')';
    return true;
  }

  function list(els) {
    if (!els) return [];
    if (typeof els === 'string') return Array.prototype.slice.call(document.querySelectorAll(els));
    if (els.length === undefined) return [els];
    return Array.prototype.slice.call(els);
  }

  function decode(els, opts) {
    var o = merge(DEFAULTS.decode, opts);
    var parts = [], chars = [];
    list(els).forEach(function (el) {
      var p = explode(el);
      if (!p) return;
      parts.push(p);
      p.chars.forEach(function (c) { if (c.live) chars.push(c); });
    });
    if (!parts.length) return Promise.resolve();
    var t0 = performance.now(), end = 0;
    chars.forEach(function (c) { c.lockAt = t0 + R(o.lock); c.done = false; c.glow = false; end = Math.max(end, c.lockAt); });
    return new Promise(function (resolve) {
      var finish = function () { clearInterval(iv); parts.forEach(function (p) { p.restore(); }); resolve(); };
      var iv = setInterval(function () {
        var now = performance.now(), active = false;
        chars.forEach(function (c) {
          if (!c.done) {
            if (now >= c.lockAt) {
              c.sp.textContent = c.final;
              c.sp.className = 'gfx-ch';
              c.done = true;
              c.glow = o.flash > 0;
            } else if (now >= c.nextAt) {
              var left = c.lockAt - now;
              c.sp.textContent = scr(c.final);
              c.sp.className = 'gfx-ch lk-' + wpick(o.looks[left > 520 ? 'early' : left > 220 ? 'mid' : 'late']);
              c.nextAt = now + R(o.step);
            }
            active = true;
          } else if (c.glow) {
            c.glow = lockGlow(c, now - c.lockAt, o.flash, o.glow);
            active = active || c.glow;
          }
        });
        if (!active || now > end + o.flash + 1000) finish();
      }, 30);
    });
  }

  function burst(els, opts) {
    var o = merge(DEFAULTS.burst, opts);
    var pool = [];
    list(els).forEach(function (el) {
      var t = textOf(el);
      if (!t) return;
      Array.from(t.text).forEach(function (ch, i) { if (LIVE.test(ch)) pool.push({ el: el, i: i }); });
    });
    var n = Math.min(pool.length, RI(o.count));
    if (n <= 0) return Promise.resolve();
    var hit = shuffle(pool).slice(0, n);
    var parts = new Map();
    hit.forEach(function (h) { if (!parts.has(h.el)) { var p = explode(h.el); if (p) parts.set(h.el, p); } });
    hit = hit.filter(function (h) { return parts.has(h.el); });
    var t0 = performance.now(), end = 0;
    hit.forEach(function (h) {
      h.c = parts.get(h.el).chars[h.i];
      h.gs = t0 + R(o.spread); h.ge = h.gs + R(o.length); h.done = false;
      end = Math.max(end, h.ge);
    });
    return new Promise(function (resolve) {
      var iv = setInterval(function () {
        var now = performance.now();
        hit.forEach(function (h) {
          if (now >= h.gs && now < h.ge) {
            if (now >= h.c.nextAt) {
              h.c.sp.textContent = scr(h.c.final);
              h.c.sp.className = 'gfx-ch lk-' + wpick(o.looks);
              h.c.nextAt = now + o.step;
            }
          } else if (now >= h.ge && !h.done) {
            h.c.sp.textContent = h.c.final; h.c.sp.className = 'gfx-ch'; h.done = true;
          }
        });
        if (now > end + 30) { clearInterval(iv); parts.forEach(function (p) { p.restore(); }); resolve(); }
      }, 30);
    });
  }

  /* Odometer digits: each element holds one digit. Its final value is kept in data-f. */
  function finalOf(d) { if (d.dataset.f == null) d.dataset.f = d.textContent; return d.dataset.f; }
  function lockDigit(d) {
    d.textContent = finalOf(d);
    d.classList.remove('gfx-scr', 'gfx-lock');
    void d.offsetWidth;
    d.classList.add('gfx-lock');
    busy.delete(d);
  }
  function roll(digits, opts) {
    var o = merge(DEFAULTS.roll, opts);
    var ds = list(digits).filter(function (d) { return !busy.has(d); });
    if (!ds.length) return Promise.resolve();
    ds.forEach(function (d) { finalOf(d); busy.add(d); d.classList.add('gfx-scr'); d.textContent = pick(DG); });
    var t0 = performance.now();
    return new Promise(function (resolve) {
      var done = ds.map(function () { return false; });
      var iv = setInterval(function () {
        var t = performance.now() - t0, all = true;
        ds.forEach(function (d, i) {
          if (done[i]) return;
          if (t >= o.first + i * o.per) { lockDigit(d); done[i] = true; }
          else { d.textContent = pick(DG); all = false; }
        });
        if (all) { clearInterval(iv); resolve(); }
      }, o.tick);
    });
  }
  function rollGlitch(digits, opts) {
    var o = merge(DEFAULTS.rollGlitch, opts);
    var ds = shuffle(list(digits).filter(function (d) { return !busy.has(d) && d.getClientRects().length; })).slice(0, RI(o.count));
    return Promise.all(ds.map(function (d) {
      finalOf(d); busy.add(d);
      return new Promise(function (resolve) {
        setTimeout(function () {
          var ticks = Math.max(1, Math.round(R(o.length) / o.tick)), k = 0;
          var iv = setInterval(function () {
            if (k < ticks) { d.textContent = pick(DG); d.classList.add('gfx-scr'); }
            else { d.textContent = finalOf(d); d.classList.remove('gfx-scr'); busy.delete(d); clearInterval(iv); resolve(); }
            k++;
          }, o.tick);
        }, R(o.spread));
      });
    }));
  }

  function every(fn, first, period) {
    var stopped = false;
    (function next(isFirst) {
      setTimeout(function () {
        if (stopped) return;
        if (!document.hidden) { try { fn(); } catch (e) {} }
        next(false);
      }, R(isFirst ? first : period));
    })(true);
    return { stop: function () { stopped = true; } };
  }

  window.GlitchFX = { decode: decode, burst: burst, roll: roll, rollGlitch: rollGlitch, every: every, defaults: DEFAULTS, scramble: scr };
})();
