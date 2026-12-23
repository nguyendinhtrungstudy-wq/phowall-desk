(function () {
  const paths = {
    activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
    moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    'chevron-right': '<path d="m10 6 6 6-6 6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    volume: '<path d="M3 9v6h4l5 4V5L7 9Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    pause: '<path d="M9 5v14M15 5v14"/>',
    play: '<path d="m8 5 11 7-11 7Z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    bookmark: '<path d="M6 20V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v15l-6-4Z"/>',
    bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
    grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
    news: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 9h8m-8 3h8m-8 3h5"/>',
    chart: '<path d="M4 4v16h16M8 15l4-5 3 2 5-6"/>'
  };
  const icon = (name) => '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[name] + '</svg>';
  const groups = [
    {title: 'Tin tức', links: [['Tin tức Mỹ','/news.html'], ['Tin nóng','/squawk.html']]},
    {title: 'Thị trường', links: [['Bàn phân tích thị trường','/research.html'], ['Tổng quan thị trường','/market.html'], ['Watchlist & Vị thế','/watchlist.html'], ['Bản đồ nhiệt','/heatmap.html'], ['Dòng tiền cổ phiếu','/stock-flow.html'], ['Bộ lọc cổ phiếu','/screener.html'], ['Đa biểu đồ','/charts.html'], ['Market Internal','/internals.html'], ['Liquidity Gauge','/liquidity.html']]},
    {title: 'Lịch', links: [['Lịch kinh tế','/calendar.html'], ['Lịch báo cáo tài chính','/er.html'], ['Phân tích ER','/er-analysis.html']]},
    {title: 'Nghiên cứu', links: [['Options Flow','/flow.html'], ['GEX & Dynamic Hedging','/gex.html'], ['Dầu & Hormuz','/energy.html'], ['Dòng Tiền Cá Mập (13F)','/13f.html'], ['Giao dịch Quốc hội','/congress.html'], ['RRG – Vòng Quay Ngành','/rrg.html'], ['Dữ liệu tài chính 20 năm','/financials.html'], ['Phòng Quant (12 công cụ)','/quant.html']]}
  ];
  const defaultWatch = ['NVDA','AAPL','MSFT','GOOGL','AMZN','META','TSLA','AVGO','MU','AMD'];
  const stockLink = (symbol) => '/stock.html?symbol=' + encodeURIComponent(symbol);
  const get = (key, fallback) => {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  };
  const put = (key, value) => {
    try { localStorage.setItem(key, value); } catch {}
  };
  const watch = () => {
    try {
      const list = JSON.parse(get('pw.watchlist', 'null'));
      return Array.isArray(list) ? list.filter(item => typeof item === 'string') : defaultWatch;
    } catch { return defaultWatch; }
  };
  const tr = (text) => window.I18N ? window.I18N.t(text) : text;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const normal = (str) => str.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replaceAll('đ','d');
  const showStatus = (container, message) => { container.innerHTML = '<p class="region-message">' + esc(message) + '</p>'; };

  const setTheme = (theme) => {
    const dark = theme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.classList.toggle('dark', dark);
    document.querySelectorAll('[data-desk-theme]').forEach(button => {
      button.innerHTML = icon(dark ? 'sun' : 'moon');
      button.setAttribute('aria-pressed', String(dark));
    });
  };
  setTheme(get('pw.theme', 'light'));
  function switchTheme() {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    put('pw.theme', theme);
    setTheme(theme);
    document.dispatchEvent(new CustomEvent('pw:theme', {detail: theme}));
    window.PW?.rerender?.();
  }

  const isCurrent = href => location.pathname === href;
  const navLink = ([title, href]) => '<a href="' + href + '"' + (isCurrent(href) ? ' aria-current="page"' : '') + '>' + esc(title) + '</a>';
  const brand = '<a class="desk-brand" href="/" aria-label="ElevateGears · Phố Wall Desk, trang chủ"><img class="desk-brand-mark" src="/assets/elevategears-avatar.webp" alt="" width="192" height="192"><span class="desk-wordmark"><small>ElevateGears</small><span>Phố Wall Desk</span></span></a>';
  function mount() {
    if (document.querySelector('.desk-top')) return;
    const main = document.querySelector('main');
    if (main && !main.id) main.id = 'main-content';
    document.body.insertAdjacentHTML('afterbegin', `
      <a class="desk-skip" href="#${main?.id || 'main-content'}">Chuyển đến nội dung</a>
      <header class="desk-top"><div class="desk-wrap desk-header-inner">
        ${brand}
        <nav class="desk-nav" aria-label="Điều hướng chính">
          ${navLink(['Trang chủ','/'])}
          ${groups.map(group => `<details class="desk-dropdown"><summary class="${group.links.some(([, href]) => isCurrent(href)) ? 'section-current' : ''}">${group.title} ${icon('chevron-down')}</summary><div>${group.links.map(navLink).join('')}</div></details>`).join('')}
          ${navLink(['Quant','/quant.html'])}
        </nav>
        <div class="desk-actions">
          <button class="desk-search" type="button" id="desk-search-open">${icon('search')} <span>Tìm kiếm</span><kbd>${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd></button>
          <div class="desk-lang" role="group" aria-label="Ngôn ngữ / Language" translate="no"><button type="button" data-desk-lang="vi" lang="vi" aria-pressed="true" title="Tiếng Việt">VI</button><button type="button" data-desk-lang="en" lang="en" aria-pressed="false" title="English">EN</button></div>
          <button class="desk-icon-btn" type="button" data-desk-theme aria-label="Chế độ tối"></button>
          <button class="desk-icon-btn desk-menu-open" type="button" id="desk-menu-open" aria-label="Mở menu" aria-controls="desk-mobile-nav" aria-expanded="false">${icon('menu')}</button>
        </div>
      </div></header>
      <dialog class="desk-mobile-nav" id="desk-mobile-nav" aria-labelledby="desk-menu-title">
        <div class="dialog-title"><h2 id="desk-menu-title">Điều hướng</h2><button class="desk-icon-btn" type="button" data-close aria-label="Đóng menu">${icon('close')}</button></div>
        <nav aria-label="Điều hướng di động">${navLink(['Trang chủ','/'])}${navLink(['Quant','/quant.html'])}${groups.map(group => `<div class="mobile-group"><p>${group.title}</p>${group.links.map(navLink).join('')}</div>`).join('')}</nav>
      </dialog>
      <dialog class="desk-search-dialog" id="desk-search-dialog" aria-labelledby="desk-search-title">
        <div class="dialog-title"><h2 id="desk-search-title">Tìm kiếm</h2><button class="desk-icon-btn" type="button" data-close aria-label="Đóng tìm kiếm">${icon('close')}</button></div>
        <label class="desk-search-field">${icon('search')} <input id="desk-query" type="search" autocomplete="off" aria-label="Từ khóa tìm kiếm" placeholder="Nhập mã, tên công ty hoặc công cụ…"></label>
        <div id="desk-results" class="desk-results" aria-live="polite"></div>
      </dialog>
    `);
    document.body.insertAdjacentHTML('beforeend', `<footer class="desk-footer"><div class="desk-wrap">
      <div class="footer-top">${brand}<div class="footer-links">${navLink(['Tin tức Mỹ','/news.html'])}${navLink(['Lịch kinh tế','/calendar.html'])}${navLink(['Watchlist','/watchlist.html'])}${navLink(['Nguồn dữ liệu','/data-sources.html'])}</div></div>
    </div></footer>`);
    document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
    setTheme(get('pw.theme','light'));

    const dropdowns = [...document.querySelectorAll('.desk-dropdown')];
    const closeDropdowns = (except) => dropdowns.forEach(item => { if (item !== except) item.open = false; });
    dropdowns.forEach(item => item.addEventListener('toggle', () => { if (item.open) closeDropdowns(item); }));
    document.addEventListener('click', event => { if (!event.target.closest('.desk-dropdown')) closeDropdowns(); });
    document.querySelector('[data-desk-theme]').addEventListener('click', switchTheme);
    document.querySelectorAll('[data-desk-lang]').forEach(button => button.addEventListener('click', () => window.I18N?.setLang(button.dataset.deskLang)));
    window.I18N?.syncButtons();
    const menu = document.querySelector('#desk-mobile-nav');
    const menuButton = document.querySelector('#desk-menu-open');
    menuButton.addEventListener('click', () => {
      closeDropdowns();
      menu.showModal();
      menuButton.setAttribute('aria-expanded','true');
    });
    menu.addEventListener('close', () => menuButton.setAttribute('aria-expanded','false'));
    document.querySelectorAll('.desk-search-dialog, .desk-mobile-nav').forEach(dialog => {
      dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
      dialog.addEventListener('click', event => {
        if (event.target === dialog) {
          const rect = dialog.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
        }
      });
    });
    document.querySelector('#desk-search-open').addEventListener('click', () => openSearch());
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') closeDropdowns();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (menu.open) menu.close();
        openSearch();
      }
    });
    bindSearch();
  }

  const popular = [
    ['NVDA','NVIDIA'],['AAPL','Apple'],['MSFT','Microsoft'],['TSLA','Tesla'],['SPY','SPDR S&P 500 ETF'],['QQQ','Invesco QQQ Trust'],
    ['GOOGL','Alphabet'],['AMZN','Amazon'],['META','Meta Platforms'],['AMD','Advanced Micro Devices']
  ];
  const indexLinks = [['Trang chủ','/'], ...groups.flatMap(group => group.links)];
  let onPick, timer, controller, searchVersion = 0;
  function resultsHtml(stocks, links) {
    return stocks.map(({symbol, name}) => `<a class="search-row" href="${stockLink(symbol)}" data-symbol="${esc(symbol)}">${icon('chart')}<b>${esc(symbol)}</b><span>${esc(name)}</span>${icon('chevron-right')}</a>`).join('') +
      links.map(([name, href]) => `<a class="search-row tool-result" href="${href}">${icon('grid')}<b>${esc(name)}</b>${icon('chevron-right')}</a>`).join('');
  }
  function resetSearch() {
    const input = document.querySelector('#desk-query');
    input.value = '';
    input.placeholder = onPick ? 'Nhập mã hoặc tên công ty…' : 'Nhập mã, tên công ty hoặc công cụ…';
    document.querySelector('#desk-results').innerHTML = resultsHtml(
      popular.slice(0, 4).map(([symbol, name]) => ({symbol, name})),
      onPick ? [] : [['Tin nóng','/squawk.html'], ['Watchlist','/watchlist.html'], ['Lịch kinh tế','/calendar.html']]
    );
  }
  function openSearch(pick) {
    const dialog = document.querySelector('#desk-search-dialog');
    if (dialog.open) return;
    onPick = typeof pick === 'function' ? pick : null;
    resetSearch();
    dialog.showModal();
    document.querySelector('#desk-query').focus();
  }
  function bindSearch() {
    const dialog = document.querySelector('#desk-search-dialog');
    const input = document.querySelector('#desk-query');
    const results = document.querySelector('#desk-results');
    dialog.addEventListener('close', () => {
      clearTimeout(timer);
      controller?.abort();
      searchVersion++;
    });
    results.addEventListener('click', event => {
      const link = event.target.closest('[data-symbol]');
      if (!link || !onPick) return;
      event.preventDefault();
      dialog.close();
      onPick(link.dataset.symbol);
    });
    input.addEventListener('input', () => {
      clearTimeout(timer);
      controller?.abort();
      const version = ++searchVersion;
      const query = input.value.trim();
      if (!query) { resetSearch(); return; }
      const term = normal(query);
      const local = popular.filter(([symbol, name]) => normal(symbol + ' ' + name).includes(term)).map(([symbol, name]) => ({symbol, name}));
      const links = onPick ? [] : indexLinks.filter(([name]) => normal(name).includes(term) || normal(tr(name)).includes(term)).slice(0, 5);
      results.innerHTML = resultsHtml(local, links) || '<p class="region-message">Đang tìm…</p>';
      timer = setTimeout(async () => {
        const active = new AbortController();
        controller = active;
        try {
          const response = await fetch('/api/search?q=' + encodeURIComponent(query), {signal: active.signal});
          if (!response.ok) throw Error('search');
          const matches = await response.json();
          if (version !== searchVersion) return;
          const symbols = Array.isArray(matches) ? matches.filter(item => item?.symbol).slice(0, 8) : [];
          const combined = [...new Map([...symbols, ...local].map(item => [item.symbol, item])).values()];
          const focused = results.contains(document.activeElement) ? document.activeElement.closest('a')?.href : null;
          results.innerHTML = resultsHtml(combined.slice(0, 8), links) || '<p class="region-message">Không tìm thấy kết quả.</p>';
          if (focused) (Array.from(results.querySelectorAll('a')).find(row => row.href === focused) || input).focus({preventScroll:true});
        } catch {
          if (version !== searchVersion) return;
          if (!local.length && !links.length) showStatus(results, 'Không tải được kết quả. Thử lại.');
        }
      }, 170);
    });
    dialog.addEventListener('keydown', event => {
      if (!['ArrowDown','ArrowUp','Enter'].includes(event.key)) return;
      const items = [...results.querySelectorAll('a')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      if (event.key === 'Enter' && document.activeElement === input) {
        event.preventDefault();
        items[0].click();
      } else if (event.key !== 'Enter') {
        event.preventDefault();
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        items[index === -1 && offset === -1 ? items.length - 1 : (index + offset + items.length) % items.length].focus();
      }
    });
  }

  window.Desk = {mount, openSearch, groups, watch, stockLink, showStatus, esc, icon};
})();
