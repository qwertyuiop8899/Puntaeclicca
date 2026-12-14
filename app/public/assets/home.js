'use strict';
(async () => {
  const grid = document.getElementById('grid');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17);
  const playTime = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${(s / 3600).toFixed(1).replace('.0', '')} h`);
  const ago = (t) => {
    const d = (Date.now() - t) / 1000;
    if (d < 120) return 'poco fa';
    if (d < 3600) return `${Math.round(d / 60)} min fa`;
    if (d < 86400) return `${Math.round(d / 3600)} h fa`;
    return `${Math.round(d / 86400)} g fa`;
  };

  const $ = (x) => document.getElementById(x);
  const mb = (b) => (b / 1048576).toLocaleString('it-IT', { maximumFractionDigits: b < 10485760 ? 1 : 0 });
  const kb = (b) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${mb(b)} MB`);
  let toastTimer = 0;
  const toast = (t) => { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 3500); };

  function showUsage({ used, quota }) {
    const pct = Math.min(100, (used / quota) * 100);
    const level = pct >= 100 ? 'full' : pct >= 90 ? 'warn' : '';
    $('qtext').textContent = `☁ ${mb(used)} / ${mb(quota)} MB`;
    for (const b of [$('qbar'), $('savesBar')]) { b.style.width = `${Math.max(2, pct)}%`; b.className = level; }
    $('quota').className = `btn ghost small quota ${level}`;
    $('savesUse').textContent = `${mb(used)} di ${mb(quota)} MB usati`;
    const banner = $('quotaBanner');
    banner.hidden = !level;
    banner.textContent = level === 'full'
      ? '⚠ Spazio salvataggi esaurito: i nuovi salvataggi non vengono più copiati sul server. Cancellane qualcuno.'
      : `⚠ Spazio salvataggi quasi pieno: ${mb(used)} di ${mb(quota)} MB.`;
  }

  // Modals: focus trap for TV/gamepad, Back closes.
  let openDlg = null;
  function openModal(el) {
    openDlg = el; el.hidden = false;
    PCNav.setScope(el);
    PCNav.first();
  }
  function closeModal() {
    if (!openDlg) return;
    openDlg.hidden = true; openDlg = null;
    PCNav.setScope(document);
    $('grid').querySelector('.card')?.focus();
  }
  for (const el of document.querySelectorAll('.modal')) {
    el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) closeModal(); });
  }
  addEventListener('keydown', (e) => {
    if (openDlg && (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack' || e.keyCode === 461 || e.keyCode === 10009)) { e.preventDefault(); closeModal(); }
  });
  if (window.PCPadNav) PCPadNav.onBack(closeModal);

  async function loadSaves() {
    const r = await fetch('/api/saves');
    if (r.status === 401) return location.replace('/login');
    const d = await r.json();
    showUsage(d);
    const when = (t) => new Date(t).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    $('savesList').innerHTML = d.games.length ? d.games.map((g) => `
      <div class="sg"><div class="sgt">${esc(g.title)} <small>${kb(g.files.reduce((a, f) => a + f.size, 0))}</small>
        <a class="btn ghost small" href="/api/saves/${encodeURIComponent(g.id)}?zip=1" download>⬇ Esporta</a></div>
      ${g.files.map((f) => `<div class="sv"><span>${esc(f.name)}<small>${when(f.mtime)} · ${kb(f.size)}</small></span>
        <button class="btn ghost small" type="button" data-dup="${esc(g.id)}/${esc(f.name)}">⧉ Duplica</button>
        <button class="btn ghost small danger" type="button" data-del="${esc(g.id)}/${esc(f.name)}">Elimina</button></div>`).join('')}
      </div>`).join('') : '<p class="mut">Nessun salvataggio per ora. Si creano dal menu del gioco (☰ → Salva / Carica).</p>';
  }
  $('savesList').addEventListener('click', async (e) => {
    const d = e.target.closest('[data-dup]');
    if (d) {
      const [g, n] = d.dataset.dup.split('/');
      const r = await fetch(`/api/saves/${encodeURIComponent(g)}/${encodeURIComponent(n)}?copy=1`, { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      toast(r.ok ? `⧉ Copiato in ${j.name}` : j.error === 'quota' ? '⚠ Spazio insufficiente (max 50 MB)' : `⚠ ${j.error || 'Errore'}`);
      if (r.ok) await loadSaves();
      return;
    }
    const b = e.target.closest('[data-del]');
    if (!b) return;
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Sicuro?'; return; }
    const [g, n] = b.dataset.del.split('/');
    const r = await fetch(`/api/saves/${encodeURIComponent(g)}/${encodeURIComponent(n)}`, { method: 'DELETE' });
    if (r.ok) { toast('🗑 Salvataggio eliminato'); await loadSaves(); PCNav.first(); }
  });
  $('impFile').addEventListener('change', async (e) => {
    const gid = $('impGame').value;
    let n = 0;
    for (const f of e.target.files) {
      const r = await fetch(`/api/saves/${encodeURIComponent(gid)}?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      const d = await r.json().catch(() => ({}));
      if (r.ok) n += d.imported.length;
      else { toast(d.error === 'quota' ? '⚠ Spazio insufficiente (max 50 MB)' : `⚠ ${f.name}: ${d.error || 'errore'}`); e.target.value = ''; await loadSaves(); return; }
    }
    e.target.value = '';
    toast(`⬆ ${n} salvataggi importati`);
    await loadSaves();
  });
  $('quota').addEventListener('click', async () => { await loadSaves(); openModal($('savesDlg')); });
  $('me').addEventListener('click', () => { $('pwErr').textContent = ''; openModal($('meDlg')); });
  $('pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await fetch('/api/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ old: $('oldPw').value, password: $('newPw').value }) });
    if (r.ok) { $('pwForm').reset(); closeModal(); toast('🔑 Password cambiata'); return; }
    $('pwErr').textContent = (await r.json().catch(() => ({}))).error || 'Errore';
  });
  $('logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.replace('/login');
  });

  let data;
  try {
    const r = await fetch('/api/games');
    if (r.status === 401) return location.replace('/login');
    data = await r.json();
  } catch {
    grid.textContent = 'Server non raggiungibile.';
    return;
  }

  $('uname').textContent = data.user; $('meName').textContent = data.user;
  if (data.admin) { $('adminBtn').hidden = false; $('emptyAdmin').hidden = false; $('emptyUser').hidden = true; }
  showUsage(data);
  const games = data.games || [];
  $('impGame').innerHTML = games.map((g) => `<option value="${esc(g.id)}">${esc(g.title)}</option>`).join('');
  if (!games.length) { document.getElementById('empty').hidden = false; return; }

  const bgOf = (g, img) => {
    const h = hue(g.id);
    return img ? `background-image:url('${img}')` : `background:linear-gradient(135deg,hsl(${h} 55% 28%),hsl(${(h + 50) % 360} 60% 14%))`;
  };
  const hero = (g) => {
    const img = g.shot || g.cover;
    const extra = `Giocato ${ago(g.lastPlayed)}${g.playTime ? ` · ${playTime(g.playTime)}` : ''}`;
    return `<a class="card hero" href="/play?g=${encodeURIComponent(g.id)}" style="${bgOf(g, img)}">
      ${img ? '' : `<div class="art">${esc(g.title)}</div>`}
      <span class="badge">▶ Continua</span>
      <div class="meta"><div class="t">${esc(g.title)}</div><div class="s">${esc(extra)}</div></div>
    </a>`;
  };
  // Box-art card: 3:4 cover on top, title underneath.
  const box = (g) => {
    const img = g.cover || g.shot;
    const sub = [g.year, g.subtitle].filter(Boolean).join(' · ');
    return `<a class="card box" href="/play?g=${encodeURIComponent(g.id)}">
      <div class="cov${g.cover ? '' : ' nocov'}" style="${bgOf(g, img)}">${img ? '' : `<div class="art">${esc(g.title)}</div>`}</div>
      <div class="meta"><div class="t">${esc(g.title)}</div><div class="s">${esc(sub)}</div></div>
    </a>`;
  };
  const byId = new Map(games.map((g) => [g.id, g]));
  const cats = (data.categories || []).map((c) => ({ name: c.name, list: c.games.map((id) => byId.get(id)).filter(Boolean) })).filter((c) => c.list.length);
  const inCat = new Set(cats.flatMap((c) => c.list.map((g) => g.id)));
  const rest = games.filter((g) => !inCat.has(g.id)).sort((a, b) => (a.year || 9999) - (b.year || 9999) || a.title.localeCompare(b.title, 'it'));
  if (rest.length) cats.push({ name: cats.length ? 'Altri giochi' : 'Tutti i giochi', list: rest });
  const recent = games.filter((g) => g.lastPlayed).sort((a, b) => b.lastPlayed - a.lastPlayed)[0];
  grid.className = 'rows';
  const contBox = (g) => box(g).replace('class="card box"', 'class="card box cont"').replace('<div class="meta">', '<span class="badge">▶ Continua</span><div class="meta">').replace(/<div class="s">[^<]*<\/div>/, `<div class="s">Giocato ${esc(ago(g.lastPlayed))}</div>`);
  grid.innerHTML = (recent ? `<section class="crow controw"><div class="chead"><h2>Continua</h2></div><div class="row">${contBox(recent)}</div></section>` : '')
    + cats.map((c) => `<section class="crow">
        <div class="chead"><h2>${esc(c.name)} <small>${c.list.length}</small></h2>
          <span class="scr"><button class="sbtn" type="button" data-s="-1" tabindex="-1" aria-label="Indietro">◀</button><button class="sbtn" type="button" data-s="1" tabindex="-1" aria-label="Avanti">▶</button></span></div>
        <div class="row">${c.list.map(box).join('')}</div>
      </section>`).join('');
  const updArrows = (row) => {
    const sec = row.closest('.crow');
    if (!sec.querySelector(".scr")) return;
    const [l, r] = sec.querySelectorAll('.sbtn');
    l.disabled = row.scrollLeft < 4;
    r.disabled = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4;
    sec.querySelector('.scr').hidden = row.scrollWidth <= row.clientWidth + 4;
  };
  for (const row of grid.querySelectorAll('.row')) {
    row.addEventListener('scroll', () => updArrows(row), { passive: true });
    updArrows(row);
  }
  addEventListener('resize', () => grid.querySelectorAll('.row').forEach(updArrows));
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.sbtn'); if (!b) return;
    const row = b.closest('.crow').querySelector('.row');
    row.scrollBy({ left: Number(b.dataset.s) * row.clientWidth * 0.85, behavior: 'smooth' });
  });

  grid.addEventListener('click', async (e) => {
    const c = e.target.closest('a.card'); if (!c) return;
    const gid = new URL(c.href, location.href).searchParams.get('g'); if (!gid) return;
    e.preventDefault();
    const base = `/play?g=${encodeURIComponent(gid)}`;
    const r = await fetch('/api/saves', { cache: 'no-store' }).then((x) => x.json()).catch(() => ({ games: [] }));
    const sg = r.games.find((g) => g.id === gid) || {};
    const files = sg.files || [];
    if (!files.length) { location.href = base; return; }
    const when = (t) => new Date(t).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    const items = files.map((f) => ({ f, n: (f.name.match(/\.s?(\d{1,3})$/i) || [])[1] })).filter((x) => x.n !== undefined)
      .sort((a, b) => b.f.mtime - a.f.mtime);
    $('contList').innerHTML = items.map(({ f, n }) => `<a class="btn ghost" href="${base}&slot=${Number(n)}">${Number(n) === 0 ? '⟳ Autosalvataggio' : `💾 Slot ${Number(n)}`}<small>${when(f.mtime)}</small></a>`).join('')
      + `<a class="btn" href="${base}&fresh=1">▶ Nuova partita (senza salvataggio)</a>`;
    $('contTitle').textContent = sg.title || c.querySelector('.t,.title')?.textContent || '';
    openModal($('contDlg'));
    PCNav.first && PCNav.first();
  });
  const cc = grid.querySelector('.card.cont .cov');
  if (cc && recent && (recent.cover || recent.shot)) pixelRebuild(cc, recent.cover || recent.shot);
  const first = grid.querySelector('.card');
  if (first && !matchMedia('(hover: none)').matches) first.focus({ preventScroll: true });
  // TV/gamepad users land with focus ready on the first card.
  addEventListener('keydown', () => { if (document.activeElement === document.body) first.focus(); }, { once: true });
})();

// Static "still assembling" cover: top solid, bottom made of scattered, falling pixel blocks.
function pixelRebuild(el, src) {
  const img = new Image();
  img.onload = () => {
    const W = 300, H = 400, B = 15, cols = W / B, rows = H / B;
    const cv = document.createElement('canvas'); cv.className = 'px'; cv.width = W; cv.height = H; el.appendChild(cv);
    const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
    const off = document.createElement('canvas'); off.width = W; off.height = H;
    const r = Math.max(W / img.width, H / img.height);
    off.getContext('2d').drawImage(img, (W - img.width * r) / 2, (H - img.height * r) / 2, img.width * r, img.height * r);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    ctx.fillStyle = '#0d0b16'; ctx.fillRect(0, 0, W, H);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const p = 1 - (y + 1) / rows;          // 1 top .. 0 bottom
      const placed = p > .55 || rnd() < Math.pow(p / .55, 2.2);
      if (placed) { ctx.drawImage(off, x * B, y * B, B, B, x * B, y * B, B, B); continue; }
      if (rnd() < .35) {                        // block still falling into place
        const dy = -(B * (1 + rnd() * 4)), dx = Math.round((rnd() - .5) * B);
        ctx.globalAlpha = .55 + rnd() * .45;
        ctx.drawImage(off, x * B, y * B, B, B, x * B + dx, y * B + dy, B, B);
        ctx.globalAlpha = 1;
      }
    }
  };
  img.src = src;
}
