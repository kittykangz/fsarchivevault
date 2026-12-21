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
    GlitchFX.morph(el, text, opts)    swaps the element's text for `text`, character k of the old text becoming
                                      character k of the new one (extras appear / scramble away at the end). Starts in the
                                      exact old layout, ends in the new one, never reflows, and the box height follows
                                      smoothly. opts.reverse sweeps last-to-first. Returns a Promise with .cancel() (snaps
                                      to the new text). Element must be text-only and visible.
    GlitchFX.hold(el, opts)           flickers a few characters while you wait; returns {stop(), active}. stop() restores
                                      the text exactly; follow it with morph() in the same tick.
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

  /* ============================================================================================
     morph / hold — swap one text for another, in place, character by character.
     Character k of the old text becomes character k of the new text. Extra characters of a longer new
     text appear at the end; extra characters of a longer old text scramble away at the end.
     `reverse: true` runs the sweep from the last character back to the first.

     The element holds the NEW text as its real text from the first frame (made transparent) and what you
     see are absolutely positioned characters laid over it, so nothing in the page ever reflows. Both
     layouts are measured up front: every character starts exactly where it is in the OLD layout and, when
     the sweep reaches it, scrambles at its place in the NEW layout and locks. The box follows the lowest
     visible character (CSS transition), so it grows and shrinks smoothly and never clips anything shown.
     Added later than the effects above; shares only their helpers (R, wpick, merge, scr, lockGlow)
     and the `busy` guard. Nothing above was changed.
     ============================================================================================ */
  DEFAULTS.morph = {
    reverse: false,             // true: start at the last character and sweep back to the first
    scramble: [220, 420],       // ms each changing character spends scrambling before it locks
    base: 400, perChar: 4,      // the sweep takes base + perChar * (changed characters) ms ...
    min: 500, max: 1200,        // ... clamped to this range, so long texts don't drag
    jitter: [0, 160],           // extra random delay per character: the sweep front is ragged
    step: [60, 120],            // ms between glyph/look changes of one character
    looks: {                    // by how much of its scramble time is left (same looks as decode)
      early: { off: 3, ghost: 3, outline: 3, dim: 3, bright: 1 },
      mid:   { ghost: 1, outline: 2, dim: 4, bright: 3 },
      late:  { dim: 1, bright: 4, block: 3 }
    },
    flash: 420,                 // afterglow once a character locks (0 = none)
    glow: 'var(--gold)',
    height: 240                 // ms: how smoothly the box follows the text height (0 = off)
  };
  DEFAULTS.hold = {             // a light flicker while waiting (e.g. for a translation to arrive)
    max: 4,                     // characters flickering at once
    rate: 0.6,                  // chance per tick that another one starts
    length: [100, 380],
    step: 60,
    every: 40,
    looks: { off: 1, outline: 2, bright: 3, block: 2 }
  };

  var LIVE_M = /[A-Za-z0-9\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;   // letters/digits incl. kana, kanji, hangul
  var WS = /\s/;
  var running = new WeakMap();      // element -> the morph or hold currently on it

  /* like scr(), but kana and kanji scramble too (scr() only knows Latin, digits and Hangul) */
  function scrM(ch) {
    var c = ch.codePointAt(0);
    if (c >= 0x3041 && c <= 0x30FF) return String.fromCharCode((c <= 0x309F ? 0x3041 : 0x30A1) + Math.floor(Math.random() * 86));
    if ((c >= 0x4E00 && c <= 0x9FFF) || (c >= 0x3400 && c <= 0x4DBF)) return String.fromCharCode(0x4E00 + Math.floor(Math.random() * 0x1500));
    return scr(ch);
  }

  /* Put `text` into `el` as its real text and return, per code point, its box in the element's scrollable
     area ({x, y, w, h}), or null where nothing is drawn (collapsed spaces, nothing to measure). */
  function boxesOf(el, text, cps) {
    el.textContent = text;
    var node = el.firstChild, out = [], off = 0, i;
    if (!node) return cps.map(function () { return null; });
    var r = document.createRange(), eb = el.getBoundingClientRect();
    var ox = eb.left + el.clientLeft - el.scrollLeft, oy = eb.top + el.clientTop - el.scrollTop;
    for (i = 0; i < cps.length; i++) {
      r.setStart(node, off); r.setEnd(node, off + cps[i].length); off += cps[i].length;
      var b = r.getBoundingClientRect();
      out.push(b.height > 0 ? { x: b.left - ox, y: b.top - oy, w: b.width, h: b.height } : null);
    }
    return out;
  }

  function place(sp, bx) {
    sp.style.left = bx.x + 'px'; sp.style.top = bx.y + 'px';
    sp.style.width = bx.w + 'px'; sp.style.height = bx.h + 'px'; sp.style.lineHeight = bx.h + 'px';
  }
  function newSpan(bx, text) {
    var sp = document.createElement('span');
    sp.className = 'gfx-ch';
    sp.style.cssText = 'position:absolute;white-space:pre;text-align:left';
    if (bx) place(sp, bx);
    sp.textContent = text;
    return sp;
  }
  /* Make the element's own text invisible (it stays as the real text and keeps the layout) and return an
     empty absolutely positioned layer for the visible characters. */
  function startLayer(el, color) {
    var pos = getComputedStyle(el).position;
    if (pos !== 'absolute' && pos !== 'fixed' && pos !== 'sticky' && pos !== 'relative') el.style.position = 'relative';
    el.style.color = 'transparent';
    el.style.overflow = 'hidden';
    var layer = document.createElement('span');
    layer.className = 'gfx-run gfx-morph';
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;color:' + color;
    el.appendChild(layer);
    return layer;
  }

  function usable(el) {
    return !!(el && el.isConnected && !busy.has(el) && !el.children.length && el.getClientRects().length);
  }

  /* GlitchFX.morph(el, newText, opts) -> Promise (resolves when done) with .cancel() that snaps to newText. */
  function morph(el, toText, opts) {
    var o = merge(DEFAULTS.morph, opts);
    toText = String(toText == null ? '' : toText);
    var prevRun = el ? running.get(el) : null;
    if (prevRun) prevRun.cancel();
    var snap = function () {
      if (el) el.textContent = toText;
      var p = Promise.resolve(); p.cancel = function () {}; return p;
    };
    if (!usable(el)) return snap();
    var from = el.textContent;
    if (from === toText) return snap();

    var a = Array.from(from), b = Array.from(toText), n = Math.max(a.length, b.length), k, slots = [];
    var cs = getComputedStyle(el), color = cs.color, prevStyle = el.getAttribute('style'), st = el.scrollTop;
    var padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
    var off = cs.boxSizing === 'border-box' ? (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0) : -(padT + padB);
    var h0 = parseFloat(cs.height);
    var boxOld = boxesOf(el, from, a), pbOld = el.scrollHeight;     // the old layout, as it is right now
    var boxNew = boxesOf(el, toText, b), pbNew = el.scrollHeight;   // the new one; its text stays in the element
    function lastY(bx) { var y = -1; bx.forEach(function (q) { if (q && q.y > y) y = q.y; }); return y; }
    var yo = lastY(boxOld), yn = lastY(boxNew);
    var DO = yo >= 0 ? pbOld - padB - yo : 0, DN = yn >= 0 ? pbNew - padB - yn : 0;   // line box bottom below a glyph box's top

    var layer = startLayer(el, color);
    for (k = 0; k < n; k++) {
      var f = k < a.length ? a[k] : null, t = k < b.length ? b[k] : null;
      var bo = f != null ? boxOld[k] : null, bn = t != null ? boxNew[k] : null;
      var s = { f: f, t: t, bo: bo, bn: bn, tv: bn ? t : null, sp: null };
      s.blank = (f == null || WS.test(f)) && (t == null || WS.test(t));
      s.stay = f === t && ((!bo && !bn) || (bo && bn && Math.abs(bo.x - bn.x) < 0.5 && Math.abs(bo.y - bn.y) < 0.5));
      s.state = s.stay ? 2 : 0;
      if (!s.blank && (bo || bn)) {
        s.sp = newSpan(bo || bn, s.stay ? t : (f != null && bo ? f : ''));
        layer.appendChild(s.sp);
      }
      slots.push(s);
    }
    var changing = slots.filter(function (s) { return !s.stay; });
    busy.add(el);
    var heightOn = o.height > 0 && isFinite(h0), lastH = h0;
    if (heightOn) {
      el.style.height = h0 + 'px';                      // exactly the old height; follows the text from here on
      void el.offsetHeight;
      el.style.transition = 'height ' + o.height + 'ms ease';
    }
    el.scrollTop = st;

    var t0 = performance.now(), m = changing.length, end = 0;
    var total = Math.min(o.max, Math.max(o.min, o.base + o.perChar * m));
    changing.forEach(function (s, i) {
      var pos = o.reverse ? m - 1 - i : i;              // sweep order: first to last, or last to first
      s.D = R(o.scramble);
      s.startAt = t0 + (pos / m) * total + R(o.jitter);
      s.lockAt = s.startAt + s.D;
      s.glow = false; s.nextAt = 0; s.color = color;
      s.scrFrom = s.tv != null && LIVE_M.test(s.tv) ? s.tv : (s.f != null && LIVE_M.test(s.f) ? s.f : null);
      end = Math.max(end, s.lockAt);
    });
    function bottomOf(s) {                              // where the line holding this character currently ends
      if (s.state === 0) return s.bo ? s.bo.y + DO : 0;
      if (s.state === 1) return s.bn ? s.bn.y + DN : (s.bo ? s.bo.y + DO : 0);
      return s.bn ? s.bn.y + DN : 0;
    }
    function followHeight() {
      if (!heightOn) return;
      var mb = 0;
      slots.forEach(function (s) { var q = bottomOf(s); if (q > mb) mb = q; });
      var P = Math.min(Math.max(mb + padB, padT + padB, Math.min(pbOld, pbNew)), Math.max(pbOld, pbNew));   // never below the smaller or above the larger of the two
      var hh = P + off;
      if (Math.abs(hh - lastH) >= 1) { el.style.height = hh + 'px'; lastH = hh; }
    }

    var finished = false, resolveFn, iv = null, handle = { cancel: function () { finish(); } };
    var p = new Promise(function (res) { resolveFn = res; });
    p.cancel = handle.cancel;
    function finish() {
      if (finished) return;
      finished = true;
      clearInterval(iv);
      if (layer.parentNode === el) {                    // someone else replaced the text meanwhile: leave it alone
        el.textContent = toText;
        if (prevStyle == null) el.removeAttribute('style'); else el.setAttribute('style', prevStyle);
      }
      busy.delete(el);
      if (running.get(el) === handle) running.delete(el);
      resolveFn();
    }
    running.set(el, handle);
    if (!m) { finish(); return p; }
    iv = setInterval(function () {
      var now = performance.now(), active = false;
      changing.forEach(function (s) {
        if (s.state === 0 && now >= s.startAt) {
          s.state = 1;
          if (s.sp && s.bn) place(s.sp, s.bn);          // from here on it lives at its place in the new layout
        }
        if (s.state === 1) {
          if (now >= s.lockAt) {
            if (s.sp) { s.sp.textContent = s.tv != null ? s.tv : ''; s.sp.className = 'gfx-ch'; }
            s.state = 2;
            s.glow = !!s.sp && s.tv != null && o.flash > 0;
          } else if (s.sp && s.scrFrom && now >= s.nextAt) {
            var left = (s.lockAt - now) / s.D;
            s.sp.textContent = scrM(s.scrFrom);
            s.sp.className = 'gfx-ch lk-' + wpick(o.looks[left > 0.6 ? 'early' : left > 0.3 ? 'mid' : 'late']);
            s.nextAt = now + R(o.step);
          }
        }
        if (s.state === 2 && s.glow) s.glow = lockGlow(s, now - s.lockAt, o.flash, o.glow);
        if (s.state < 2 || s.glow) active = true;
      });
      followHeight();
      if (!active || now > end + o.flash + 1500) finish();
    }, 30);
    return p;
  }

  /* GlitchFX.hold(el, opts) -> { stop(), active }. Flickers a few characters of the current text until stop()
     (which puts the text back exactly as it was). Call stop() and then morph() in the same tick: no visible gap. */
  function hold(el, opts) {
    var o = merge(DEFAULTS.hold, opts), none = { stop: function () {}, active: false };
    var prevRun = el ? running.get(el) : null;
    if (prevRun) prevRun.cancel();
    if (!usable(el)) return none;
    var text = el.textContent, cps = Array.from(text);
    var slots = cps.map(function (c) { return { f: c, t: c, anim: false }; });
    var color = getComputedStyle(el).color, prevStyle = el.getAttribute('style'), st = el.scrollTop;
    var boxes = boxesOf(el, text, cps);
    var layer = startLayer(el, color);
    slots.forEach(function (s, k) {
      if (boxes[k] && !WS.test(s.f)) { s.sp = newSpan(boxes[k], s.f); layer.appendChild(s.sp); }
    });
    el.scrollTop = st;
    var pool = slots.filter(function (s) { return s.sp && LIVE_M.test(s.f); });
    if (!pool.length) { el.textContent = text; if (prevStyle == null) el.removeAttribute('style'); else el.setAttribute('style', prevStyle); return none; }
    busy.add(el);
    var act = [], iv = null, stopped = false;
    var handle = { active: true, stop: function () {
      if (stopped) return;
      stopped = true;
      clearInterval(iv);
      if (layer.parentNode === el) {
        el.textContent = text;
        if (prevStyle == null) el.removeAttribute('style'); else el.setAttribute('style', prevStyle);
      }
      busy.delete(el);
      if (running.get(el) === handle) running.delete(el);
    } };
    handle.cancel = handle.stop;
    running.set(el, handle);
    iv = setInterval(function () {
      var now = performance.now(), i, s;
      for (i = act.length - 1; i >= 0; i--) {
        s = act[i];
        if (now >= s.until) { s.sp.textContent = s.f; s.sp.className = 'gfx-ch'; act.splice(i, 1); }
        else if (now >= s.nextAt) {
          s.sp.textContent = scrM(s.f);
          s.sp.className = 'gfx-ch lk-' + wpick(o.looks);
          s.nextAt = now + o.step;
        }
      }
      if (act.length < o.max && Math.random() < o.rate) {
        s = pool[Math.floor(Math.random() * pool.length)];
        if (act.indexOf(s) === -1) { s.until = now + R(o.length); s.nextAt = 0; act.push(s); }
      }
    }, o.every);
    return handle;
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

  window.GlitchFX = { decode: decode, burst: burst, roll: roll, rollGlitch: rollGlitch, every: every, defaults: DEFAULTS, scramble: scr, morph: morph, hold: hold };
})();