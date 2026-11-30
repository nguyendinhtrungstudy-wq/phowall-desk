/* Instant local ticker autocomplete. Loads /api/symbols once, filters in-memory. */
(function () {
  const PW = (window.PW = window.PW || {});
  if (PW.ac && PW.ac.load) return;
  const $ = (s, r = document) => (r || document).querySelector(s);
  const esc = PW.esc || ((s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));

  if (!document.querySelector('link[href*="autocomplete.css"]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/css/autocomplete.css'; document.head.appendChild(l);
  }

  const LS_KEY = 'pw.symbols.v1';
  const LS_TTL = 20 * 3600 * 1000;
  const ac = PW.ac = { list: [], loaded: false };

  function fromCache() {
    try {
      const raw = localStorage.getItem(LS_KEY); if (!raw) return null;
      const j = JSON.parse(raw);
      if (!j || !Array.isArray(j.list) || !j.list.length) return null;
      if (Date.now() - (j.ts || 0) > LS_TTL) return null;
      return j.list;
    } catch { return null; }
  }
  function toCache(list) {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ ts: Date.now(), list })); } catch {}
  }

  ac.load = async function () {
    if (ac._p) return ac._p;
    ac._p = (async () => {
      const cached = fromCache();
      if (cached) { ac.list = cached; ac.loaded = true; }
      try {
        const r = await fetch('/api/symbols');
        const j = await r.json();
        const list = Array.isArray(j) ? j : (j.symbols || j.data || []);
        if (list.length) { ac.list = list; ac.loaded = true; toCache(list); }
      } catch (e) {
        if (!ac.list.length) ac.list = [];
      }
      return ac.list;
    })();
    return ac._p;
  };

  ac.filter = function (q, limit) {
    q = String(q || '').trim();
    if (!q) return [];
    const n = limit || 10;
    const u = q.toUpperCase();
    const lq = q.toLowerCase();
    const exact = [], pre = [], nameStart = [], nameHas = [];
    const seen = new Set();
    for (let i = 0; i < ac.list.length; i++) {
      const it = ac.list[i];
      const sym = String(it.symbol || it.s || '').toUpperCase();
      if (!sym || seen.has(sym)) continue;
      const name = String(it.name || it.n || '');
      const ln = name.toLowerCase();
      let bucket = null;
      if (sym === u) bucket = exact;
      else if (sym.startsWith(u)) bucket = pre;
      else if (ln.startsWith(lq)) bucket = nameStart;
      else if (ln.includes(lq)) bucket = nameHas;
      if (!bucket) continue;
      seen.add(sym);
      bucket.push({
        symbol: sym,
        name: name,
        exchange: it.exchange || it.ex || '',
        rank: it.rank != null ? it.rank : 99999,
      });
      if (exact.length + pre.length >= n * 3) break;
    }
    const byRank = (a, b) => (a.rank - b.rank) || (a.symbol.length - b.symbol.length) || a.symbol.localeCompare(b.symbol);
    exact.sort(byRank); pre.sort(byRank); nameStart.sort(byRank); nameHas.sort(byRank);
    return exact.concat(pre, nameStart, nameHas).slice(0, n);
  };

  function itemHtml(x, i) {
    return `<div class="pw-ac-item${i === 0 ? ' is-on' : ''}" data-s="${esc(x.symbol)}" role="option">
      <b class="pw-ac-sym">${esc(x.symbol)}</b><span class="pw-ac-name">${esc(x.name)}</span><em class="pw-ac-ex">${esc(x.exchange || '')}</em></div>`;
  }

  function wrapInput(input) {
    if (input.parentElement && input.parentElement.classList.contains('pw-ac-wrap')) return input.parentElement;
    const w = document.createElement('div');
    w.className = 'pw-ac-wrap' + (input.classList.contains('pw-in') && input.style && input.style.maxWidth === '' && input.size > 20 ? ' pw-ac-block' : '');
    input.parentNode.insertBefore(w, input);
    w.appendChild(input);
    return w;
  }

  function lastToken(val, multi) {
    if (!multi) return { q: val, prefix: '', raw: val };
    const m = String(val).match(/^(.*?)([^,]*)$/);
    return { prefix: m[1], q: m[2].trim(), raw: val };
  }
  function applyToken(prefix, symbol, multi) {
    if (!multi) return symbol;
    return prefix + symbol;
  }

  ac.bind = function (input, opts) {
    if (!input || input.dataset.pwAc === '1' || input.type === 'date' || input.type === 'number' || input.type === 'checkbox') return;
    if (input.classList.contains('pos-sh') || input.classList.contains('pos-co')) return;
    input.dataset.pwAc = '1';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    const o = opts || {};
    const wrap = wrapInput(input);
    const box = document.createElement('div');
    box.className = 'pw-ac-list';
    box.hidden = true;
    box.setAttribute('role', 'listbox');
    wrap.appendChild(box);
    let t = 0, items = [], on = -1;

    const hide = () => { box.hidden = true; items = []; on = -1; };
    const paint = () => {
      [...box.querySelectorAll('.pw-ac-item')].forEach((el, i) => el.classList.toggle('is-on', i === on));
      const cur = box.querySelector('.pw-ac-item.is-on');
      if (cur) cur.scrollIntoView({ block: 'nearest' });
    };
    const show = (q) => {
      items = ac.filter(q, o.limit || 10);
      if (!items.length) { box.innerHTML = '<div class="pw-ac-empty">Không tìm thấy</div>'; box.hidden = false; on = -1; return; }
      box.innerHTML = items.map(itemHtml).join('');
      box.hidden = false; on = 0;
    };
    const pick = (sym) => {
      if (!sym) return;
      const cur = lastToken(input.value, o.multi);
      input.value = applyToken(cur.prefix, sym, o.multi);
      hide();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (o.onSelect) o.onSelect(sym, input);
    };

    input.addEventListener('input', () => {
      clearTimeout(t);
      const cur = lastToken(input.value, o.multi);
      if (!cur.q.trim()) { hide(); return; }
      t = setTimeout(() => show(cur.q.trim()), 100);
    });
    input.addEventListener('keydown', (e) => {
      if (box.hidden && (e.key === 'ArrowDown') && lastToken(input.value, o.multi).q.trim()) {
        show(lastToken(input.value, o.multi).q.trim()); e.preventDefault(); return;
      }
      if (box.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); if (!items.length) return; on = (on + 1) % items.length; paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (!items.length) return; on = on <= 0 ? items.length - 1 : on - 1; paint(); }
      else if (e.key === 'Enter') {
        if (on >= 0 && items[on]) { e.preventDefault(); pick(items[on].symbol); }
      } else if (e.key === 'Escape') { e.preventDefault(); hide(); }
    });
    box.addEventListener('mousedown', (e) => {
      const it = e.target.closest('.pw-ac-item'); if (!it) return;
      e.preventDefault(); pick(it.dataset.s);
    });
    input.addEventListener('blur', () => setTimeout(hide, 150));
    input.addEventListener('focus', () => {
      const cur = lastToken(input.value, o.multi);
      if (cur.q.trim()) show(cur.q.trim());
    });
  };

  /* Header modal: local filter + arrow keys. Patches after PW.openSearch creates the modal. */
  function enhanceModal() {
    const input = $('#pw-search-input'); const res = $('#pw-search-res');
    if (!input || !res || input.dataset.pwAcModal === '1') return;
    input.dataset.pwAcModal = '1';
    let t = 0, items = [], on = -1;
    const paint = () => {
      [...res.querySelectorAll('a')].forEach((a, i) => a.classList.toggle('is-on', i === on));
      const cur = res.querySelector('a.is-on'); if (cur) cur.scrollIntoView({ block: 'nearest' });
    };
    const render = (rows) => {
      items = rows; on = rows.length ? 0 : -1;
      res.innerHTML = rows.map((x, i) => `<a href="#" data-s="${esc(x.symbol)}" class="${i === 0 ? 'is-on' : ''}"><b>${esc(x.symbol)}</b><span>${esc(x.name)}</span><em>${esc(x.exchange || '')}</em></a>`).join('') || '<div class="pw-empty">Không tìm thấy</div>';
    };
    const run = async (q) => {
      if (ac.loaded && ac.list.length) { render(ac.filter(q)); return; }
      await ac.load();
      if (ac.list.length) { render(ac.filter(q)); return; }
      try {
        const r = await (PW.api ? PW.api('/api/search?q=' + encodeURIComponent(q)) : fetch('/api/search?q=' + encodeURIComponent(q)).then((x) => x.json()));
        render(r);
      } catch { res.innerHTML = '<div class="pw-empty">Lỗi tìm kiếm</div>'; }
    };
    input.addEventListener('input', (e) => {
      clearTimeout(t);
      const q = e.target.value.trim();
      if (!q) { res.innerHTML = ''; return; }
      t = setTimeout(() => run(q), 100);
    }, true);
    input.addEventListener('keydown', (e) => {
      const links = [...res.querySelectorAll('a')];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!links.length) return;
        const cur = links.findIndex((a) => a.classList.contains('is-on'));
        on = e.key === 'ArrowDown' ? (cur + 1) % links.length : (cur <= 0 ? links.length - 1 : cur - 1);
        paint();
      }
    });
  }

  const origOpen = PW.openSearch;
  if (typeof origOpen === 'function') {
    PW.openSearch = function (onPick) {
      origOpen(onPick);
      enhanceModal();
    };
  }

  const BIND = [
    { sel: '#eran-sym' },
    { sel: '#fi-sym' },
    { sel: '#g-sym' },
    { sel: '#c-filter' },
    { sel: '#er-filter' },
    { sel: '#r-bench' },
    { sel: '#r-syms', multi: true },
    { sel: '#f-syms', multi: true },
    { sel: '#flow-symbols', multi: true },
    { sel: '#contract-input' },
    { sel: '#sc-form input[data-k="q"]' },
    { sel: 'input.pw-ac' },
    { sel: 'input[data-ac]' },
  ];

  function bindKnown(root) {
    BIND.forEach((b) => {
      (root || document).querySelectorAll(b.sel).forEach((el) => ac.bind(el, { multi: !!b.multi }));
    });
  }

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches && (n.matches('#sc-form input[data-k="q"], #eran-sym, #fi-sym, #g-sym, input.pw-ac, input[data-ac]'))) ac.bind(n, {});
        if (n.querySelectorAll) bindKnown(n);
      }
    }
  });

  function start() {
    ac.load();
    bindKnown(document);
    try { mo.observe(document.body, { childList: true, subtree: true }); } catch {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
