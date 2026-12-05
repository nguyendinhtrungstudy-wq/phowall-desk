/* Phố Wall Desk - shared i18n (Vietnamese is the source language, English is a dictionary overlay).
 *
 *   I18N.lang            'vi' | 'en'   (persisted in localStorage "pw.lang", default 'vi')
 *   I18N.t(key, params)  translate a Vietnamese string (or an id) for JS-rendered text; {0}/{name} placeholders
 *   I18N.add(dict)       register English entries: { 'Vietnamese text': 'English text' }.
 *                        A key containing {0}..{9} is a pattern: it matches rendered text such as "5 phút trước".
 *   I18N.setLang(l)      switch language without reload (DOM is translated in place, widgets re-render)
 *   I18N.onChange(fn)    callback(lang) after a switch (for charts and locale-formatted numbers)
 *   I18N.loc()           'vi-VN' | 'en-US'  -> use for toLocale*String / Intl
 *   I18N.nf(opts) / I18N.df(opts)   lazy Intl.NumberFormat / DateTimeFormat that follow the language
 *
 * Markup: text is translated automatically when it equals a dictionary key (text nodes, title, placeholder,
 * aria-label, alt, <title>). For mixed-content blocks use data-i18n="id" (textContent), data-i18n-html="id"
 * (innerHTML) and data-i18n-attr="title:id;placeholder:id2". Use translate="no" or data-i18n-skip to opt out
 * (news headlines and other third-party text are never in the dictionary and are left untouched).
 * Vietnamese mode is the default and costs nothing: no observer runs and nothing is rewritten.
 */
(function () {
  'use strict';
  if (window.I18N) return;
  var KEY = 'pw.lang';
  var root = document.documentElement;
  function read() { try { return localStorage.getItem(KEY) === 'en' ? 'en' : 'vi'; } catch (e) { return 'vi'; } }
  var lang = read();
  root.lang = lang;
  root.setAttribute('data-lang', lang);
  // No flash of Vietnamese for English visitors: the body stays hidden until the first translation pass.
  var hideStyle = null;
  function hide() {
    if (hideStyle || lang !== 'en') return;
    hideStyle = document.createElement('style');
    hideStyle.textContent = 'html[data-i18n-pending] body{visibility:hidden}';
    (document.head || root).appendChild(hideStyle);
    root.setAttribute('data-i18n-pending', '');
    setTimeout(reveal, 2500);
  }
  function reveal() { root.removeAttribute('data-i18n-pending'); }
  if (lang === 'en') hide();

  var EN = Object.create(null);        // exact key -> English
  var PATS = [];                       // pattern entries
  var cache = new Map();
  var DIAC = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđĐ]/i;
  var ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'aria-description', 'data-title'];
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 0 };
  var listeners = [];
  var records = new Set();             // {k:'t'|'a'|'e'|'h', n, vi, en, a}
  var recOf = new WeakMap();
  var dOf = new WeakMap();
  var missing = new Set();
  var obs = null;

  function norm(s) { return s.replace(/\s+/g, ' ').trim(); }
  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function fill(tpl, args) {
    return tpl.replace(/\{(\w+)\}/g, function (m, k) { var v = args && args[k]; return v == null ? m : v; });
  }
  function add(dict) {
    for (var k in dict) {
      if (!Object.prototype.hasOwnProperty.call(dict, k)) continue;
      if (/\{\d+\}/.test(k)) {
        var parts = k.split(/\{\d+\}/);
        var anchor = parts.reduce(function (a, b) { return b.length > a.length ? b : a; }, '');
        var order = [];
        var src = '^' + k.split(/(\{\d+\})/).map(function (p) {
          var m = /^\{(\d+)\}$/.exec(p);
          if (m) { order.push(m[1]); return '([\\s\\S]+?)'; }
          return esc(p).replace(/ /g, '\\s+');
        }).join('') + '$';
        PATS.push({ re: new RegExp(src), order: order, to: dict[k], anchor: anchor.trim() });
      } else EN[norm(k)] = dict[k];
    }
    cache.clear(); fragDirty = true;
    if (lang === 'en' && ready) apply(document.documentElement);
  }
  function lookup(core) {
    var hit = EN[core];
    if (hit !== undefined) return hit;
    for (var i = 0; i < PATS.length; i++) {
      var p = PATS[i];
      if (p.anchor && core.indexOf(p.anchor) < 0) continue;
      var m = p.re.exec(core);
      if (!m) continue;
      var args = {};
      for (var j = 0; j < p.order.length; j++) {
        var g = m[j + 1], tg = lookup(g);
        if (tg == null && DIAC.test(g)) tg = viaFragments(g);
        args[p.order[j]] = tg == null ? g : tg;
      }
      return fill(p.to, args);
    }
    return null;
  }
  // Fallback for text assembled from several literals (e.g. "0 hợp đồng · 10:30"): replace known Vietnamese phrases
  // inside the text, longest first, on word boundaries.
  var fragRe = null, fragDirty = true;
  function fragments() {
    if (!fragDirty) return fragRe;
    var keys = Object.keys(EN).filter(function (k) { return k.length > 1 && DIAC.test(k); });
    keys.sort(function (a, b) { return b.length - a.length; });
    fragRe = keys.length ? new RegExp('(?<![\\p{L}\\p{N}_])(?:' + keys.map(function (k) { return esc(k).replace(/ /g, '\\s+'); }).join('|') + ')(?![\\p{L}\\p{N}_])', 'gu') : null;
    fragDirty = false;
    return fragRe;
  }
  function viaFragments(core) {
    var re = fragments();
    if (!re) return null;
    var hit = false;
    var out = core.replace(re, function (m) { var v = EN[norm(m)]; if (v == null) return m; hit = true; return v; });
    return hit ? out : null;
  }
  function translateText(raw) {
    var core = norm(raw);
    if (!core) return null;
    var c = cache.get(core);
    if (c !== undefined) return c;
    var out = lookup(core);
    if (out === null && DIAC.test(core)) {
      out = viaFragments(core);
      // Long text that is still mostly Vietnamese after phrase substitution is third-party / free text (e.g. a news
      // headline): leave it untouched instead of showing a half-translated mix.
      if (out !== null && core.length > 50) {
        var letters = out.match(/\p{L}/gu) || [], dia = out.match(/[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/gi) || [];
        if (letters.length && dia.length / letters.length > 0.06) out = null;
      }
    }
    if (out !== null && DIAC.test(out) && missing.size < 800) missing.add(core);
    if (out === null && DIAC.test(core) && missing.size < 800) missing.add(core);
    if (cache.size > 6000) cache.clear();
    cache.set(core, out);
    return out;
  }
  function rewrap(raw, en) {
    var lead = /^\s*/.exec(raw)[0], trail = /\s*$/.exec(raw)[0];
    return lead + en + trail;
  }
  function t(key, params) {
    var out = key;
    if (lang === 'en') {
      var hit = translateText(String(key));
      if (hit != null) out = hit;
    }
    return params ? fill(out, params) : out;
  }

  /* ---- DOM pass ---- */
  function inSkipped(el) {
    for (; el && el.nodeType === 1; el = el.parentNode) {
      if (SKIP[el.tagName] === 1) return true;
      if (el.getAttribute && (el.getAttribute('translate') === 'no' || el.hasAttribute('data-i18n-skip'))) return true;
    }
    return false;
  }
  function doText(node) {
    var rec = recOf.get(node);
    var cur = node.nodeValue;
    if (rec && rec.en === cur) return;          // our own write
    var out = translateText(cur);
    if (out == null) { if (rec) { recOf.delete(node); records.delete(rec); } return; }
    var en = rewrap(cur, out);
    if (en === cur) return;
    if (!rec) { rec = { k: 't', n: node }; records.add(rec); recOf.set(node, rec); }
    rec.vi = cur; rec.en = en;
    node.nodeValue = en;
  }
  function doAttrs(el) {
    if (!el.getAttribute) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      var v = el.getAttribute(a);
      if (!v) continue;
      var rs = recOf.get(el);
      var r = rs && rs[a];
      if (r && r.en === v) continue;
      var out = translateText(v);
      if (out == null) { if (r) { delete rs[a]; records.delete(r); } continue; }
      if (out === v) continue;
      if (!rs) { rs = {}; recOf.set(el, rs); }
      if (!r) { r = { k: 'a', n: el, a: a }; rs[a] = r; records.add(r); }
      r.vi = v; r.en = out;
      el.setAttribute(a, out);
    }
  }
  function doDataI18n(el) {
    var key = el.getAttribute('data-i18n'), html = el.getAttribute('data-i18n-html'), at = el.getAttribute('data-i18n-attr');
    var en;
    if (key != null) {
      en = EN[key];
      if (en != null && !dOf.get(el)) { var r = { k: 'e', n: el, vi: el.textContent }; dOf.set(el, r); records.add(r); el.textContent = en; }
    }
    if (html != null) {
      en = EN[html];
      if (en != null && !dOf.get(el)) { var r2 = { k: 'h', n: el, vi: el.innerHTML }; dOf.set(el, r2); records.add(r2); el.innerHTML = en; }
    }
    if (at) at.split(';').forEach(function (pair) {
      var p = pair.split(':'), name = (p[0] || '').trim(), id = (p[1] || '').trim();
      if (!name || EN[id] == null) return;
      var key2 = name, store = recOf.get(el) || {};
      if (store[key2]) return;
      var r3 = { k: 'a', n: el, a: name, vi: el.getAttribute(name), en: EN[id] };
      store[key2] = r3; records.add(r3);
      if (!recOf.get(el)) recOf.set(el, store);
      el.setAttribute(name, EN[id]);
    });
  }
  function apply(scope) {
    if (!scope) return;
    if (scope.nodeType === 3) { if (!inSkipped(scope.parentNode)) doText(scope); return; }
    if (scope.nodeType !== 1 && scope.nodeType !== 9) return;
    var base = scope.nodeType === 9 ? scope.documentElement : scope;
    if (!base || inSkipped(base)) return;
    if (base.hasAttribute && (base.hasAttribute('data-i18n') || base.hasAttribute('data-i18n-html') || base.hasAttribute('data-i18n-attr'))) doDataI18n(base);
    var els = base.querySelectorAll ? base.querySelectorAll('[data-i18n],[data-i18n-html],[data-i18n-attr]') : [];
    for (var i = 0; i < els.length; i++) doDataI18n(els[i]);
    var tw = document.createTreeWalker(base, 4, null);
    var n;
    while ((n = tw.nextNode())) { if (!inSkipped(n.parentNode)) doText(n); }
    doAttrs(base);
    var attrEls = base.querySelectorAll ? base.querySelectorAll('[title],[placeholder],[aria-label],[alt],[aria-description],[data-title]') : [];
    for (var j = 0; j < attrEls.length; j++) if (!inSkipped(attrEls[j])) doAttrs(attrEls[j]);
    if (obs) obs.takeRecords();
  }
  function restore() {
    records.forEach(function (r) {
      try {
        if (r.k === 't') { if (r.n.nodeValue === r.en) r.n.nodeValue = r.vi; }
        else if (r.k === 'a') { if (r.n.getAttribute(r.a) === r.en) r.n.setAttribute(r.a, r.vi); }
        else if (r.k === 'e') r.n.textContent = r.vi;
        else if (r.k === 'h') r.n.innerHTML = r.vi;
      } catch (e) {}
    });
    records.clear(); recOf = new WeakMap(); dOf = new WeakMap();
  }
  function prune() {
    if (records.size < 8000) return;
    records.forEach(function (r) { if (!r.n.isConnected) records.delete(r); });
  }
  var ready = false, queue = [];
  function flush() {
    var batch = queue; queue = [];
    for (var i = 0; i < batch.length; i++) {
      var m = batch[i];
      if (m.type === 'characterData') { if (m.target.parentNode && !inSkipped(m.target.parentNode)) doText(m.target); }
      else if (m.type === 'attributes') { if (!inSkipped(m.target)) doAttrs(m.target); }
      else for (var j = 0; j < m.addedNodes.length; j++) apply(m.addedNodes[j]);
    }
    prune();
    if (obs) obs.takeRecords();
    if (root.hasAttribute('data-i18n-pending') && (document.querySelector('.desk-top') || document.readyState === 'complete')) reveal();
  }
  function observe() {
    if (obs || typeof MutationObserver === 'undefined') return;
    obs = new MutationObserver(function (list) { queue.push.apply(queue, list); flush(); });
    obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  function start() {
    ready = true;
    if (lang !== 'en') return;
    observe();
    apply(document.documentElement);
    if (document.querySelector('.desk-top') || document.readyState === 'complete') reveal();
  }
  if (lang === 'en') observe();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.addEventListener('load', function () { if (lang === 'en') { apply(document.documentElement); reveal(); } });

  function syncButtons() {
    var btns = document.querySelectorAll('[data-desk-lang]');
    for (var i = 0; i < btns.length; i++) btns[i].setAttribute('aria-pressed', String(btns[i].getAttribute('data-desk-lang') === lang));
  }
  function setLang(next) {
    next = next === 'en' ? 'en' : 'vi';
    if (next === lang) return;
    lang = next;
    try { localStorage.setItem(KEY, lang); } catch (e) {}
    root.lang = lang;
    root.setAttribute('data-lang', lang);
    cache.clear();
    if (lang === 'en') { observe(); apply(document.documentElement); }
    else { if (obs) { obs.disconnect(); obs = null; } restore(); }
    syncButtons();
    listeners.slice().forEach(function (fn) { try { fn(lang); } catch (e) { console.error(e); } });
    document.dispatchEvent(new CustomEvent('pw:lang', { detail: lang }));
    try { if (window.PW && typeof window.PW.rerender === 'function') window.PW.rerender(); } catch (e) { console.error(e); }
    if (lang === 'en') apply(document.documentElement);
  }
  // other tabs
  window.addEventListener('storage', function (e) { if (e.key === KEY) setLang(e.newValue === 'en' ? 'en' : 'vi'); });

  /* ---- locale helpers ---- */
  var fmtCache = {};
  function loc() { return lang === 'en' ? 'en-US' : 'vi-VN'; }
  function lazy(kind, opts) {
    function get() {
      var key = kind + loc() + JSON.stringify(opts || {});
      return fmtCache[key] || (fmtCache[key] = new Intl[kind](loc(), opts));
    }
    return {
      format: function (v) { return get().format(v); },
      formatToParts: function (v) { return get().formatToParts(v); },
      resolvedOptions: function () { return get().resolvedOptions(); }
    };
  }
  // Add lang=en to the few server endpoints that return localized text (news / articles).
  var nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      if (lang === 'en' && typeof input === 'string' && /^\/api\/(news|article\/)/.test(input) && !/[?&]lang=/.test(input)) {
        input += (input.indexOf('?') < 0 ? '?' : '&') + 'lang=en';
      }
      return nativeFetch.call(this, input, init);
    };
  }

  // Canvas charts draw their own text (axis titles, legends, labels): translate it at draw time in EN mode.
  try {
    var C2D = window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype;
    if (C2D && !C2D.__i18n) {
      ['fillText', 'strokeText'].forEach(function (m) {
        var native = C2D[m];
        C2D[m] = function (text) {
          if (lang === 'en' && typeof text === 'string' && text.length > 2 && /[A-Za-zÀ-ỹ]{2}/.test(text)) {
            var hit = translateText(text);
            if (hit != null) arguments[0] = hit;
          }
          return native.apply(this, arguments);
        };
      });
      C2D.__i18n = true;
    }
  } catch (e) {}

  window.I18N = {
    get lang() { return lang; },
    t: t, add: add, setLang: setLang, loc: loc, syncButtons: syncButtons,
    onChange: function (fn) { listeners.push(fn); },
    nf: function (opts) { return lazy('NumberFormat', opts); },
    df: function (opts) { return lazy('DateTimeFormat', opts); },
    has: function (vi) { return lookup(norm(String(vi))) != null; },
    missing: function () { return Array.from(missing); },
    refresh: function () { if (lang === 'en') apply(document.documentElement); },
    // list of untranslated Vietnamese strings seen so far (EN mode only) - handy while developing
    _dict: EN
  };
})();
