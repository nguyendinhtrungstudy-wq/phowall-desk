PW.init('squawk');
const $ = PW.$, esc = PW.esc;
let seen = null, src = '', items = [];
const SRCS = ['Tất cả', 'Seeking Alpha', 'MarketWatch', 'CNBC'];
function chips() {
  $('#sq-chips').innerHTML = SRCS.map((s, i) => `<button class="pw-tab ${(!src && i === 0) || src === s ? 'active' : ''}" data-s="${i ? s : ''}">${s}</button>`).join(' ');
  PW.$$('#sq-chips button').forEach((b) => b.onclick = () => { src = b.dataset.s; chips(); render(); });
}
function beep() { try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain(); o.connect(g); g.connect(a.destination); o.frequency.value = 880; g.gain.value = .05; o.start(); o.stop(a.currentTime + .12); } catch (e) {} }
function render() {
  const rows = items.filter((i) => !src || (i.source || '').includes(src));
  $('#sq-list').innerHTML = rows.map((i) => `<li class="${seen && !seen.has(i.link) ? 'new' : ''}"><time>${new Date(i.published).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} ${new Date(i.published).toLocaleDateString('vi-VN')} · ${PW.ago(i.published)} · ${esc(i.source)}</time><a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a></li>`).join('') || '<li class="pw-note">Không có tin</li>';
}
async function load() {
  try {
    const next = await PW.api('/api/news?feed=squawk&limit=120');
    const fresh = seen ? next.filter((i) => !seen.has(i.link)) : [];
    items = next; render();
    if (fresh.length && $('#sq-sound').checked) beep();
    seen = new Set(next.map((i) => i.link));
    $('#sq-status').textContent = `· ${next.length} tin · làm mới lúc ${new Date().toLocaleTimeString('vi-VN')}` + (fresh.length ? ` · +${fresh.length} tin mới` : '');
  } catch (e) { $('#sq-list').innerHTML = `<li class="pw-err">Không tải được tin: ${esc(e.message)}</li>`; }
}
chips(); load(); setInterval(load, 20000);
