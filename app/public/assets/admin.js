'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const size = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);
  const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  let toastT = 0;
  const toast = (msg) => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3500); };
  const api = async (url, opts = {}) => {
    const r = await fetch(url, opts);
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) location.href = '/login';
    if (!r.ok) throw Object.assign(new Error(body.error || `Errore ${r.status}`), { status: r.status, body });
    return body;
  };
  let limits = { maxChunk: 64 << 20 };

  // ---------- picked files ----------
  let picked = []; // { file, path }
  function renderPicked() {
    const total = picked.reduce((n, p) => n + p.file.size, 0);
    $('picked').innerHTML = picked.length
      ? `${picked.slice(0, 6).map((p) => `<span>${esc(p.path)} <small>${size(p.file.size)}</small></span>`).join('')}${picked.length > 6 ? `<span>… e altri ${picked.length - 6}</span>` : ''}
         <span class="tot">${picked.length} file · ${size(total)} <button type="button" class="btn ghost small" id="clear">Svuota</button></span>`
      : '';
    if (picked.length) $('clear').onclick = () => { picked = []; renderPicked(); };
  }
  function guessFromName(name) {
    if ($('title').value) return;
    const base = name.replace(/\.[^.]+$/, '');
    const year = base.match(/\((19[7-9]\d|20[0-4]\d)\)/);
    const title = base.split(/[([]/)[0].replace(/[_]+/g, ' ').trim();
    if (title) { $('title').value = title; $('title').dispatchEvent(new Event('input')); }
    if (year && !$('year').value) $('year').value = year[1];
    if (/\(IT\)|ital/i.test(base) && !$('subtitle').value) $('subtitle').value = 'Italiano';
    if (/\(IT\)|ital/i.test(base) && !$('language').value) $('language').value = 'it';
  }
  function addFiles(list) {
    for (const { file, path } of list) {
      if (/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(path)) continue;
      picked = picked.filter((p) => p.path !== path);
      picked.push({ file, path });
    }
    if (picked.length) guessFromName(picked[0].path.split('/')[0]);
    renderPicked();
  }
  $('pickFiles').addEventListener('change', (e) => { addFiles([...e.target.files].map((f) => ({ file: f, path: f.name }))); e.target.value = ''; });
  $('pickDir').addEventListener('change', (e) => { addFiles([...e.target.files].map((f) => ({ file: f, path: f.webkitRelativePath || f.name }))); e.target.value = ''; });

  // Drag & drop, including folders.
  const readEntry = (entry, prefix = '') => new Promise((ok) => {
    if (entry.isFile) entry.file((f) => ok([{ file: f, path: prefix + f.name }]), () => ok([]));
    else if (entry.isDirectory) {
      const reader = entry.createReader(); const all = [];
      const more = () => reader.readEntries(async (ents) => {
        if (!ents.length) { const nested = await Promise.all(all.map((x) => readEntry(x, `${prefix}${entry.name}/`))); ok(nested.flat()); return; }
        all.push(...ents); more();
      }, () => ok([]));
      more();
    } else ok([]);
  });
  const drop = $('drop');
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    addFiles(entries.length ? (await Promise.all(entries.map((x) => readEntry(x)))).flat() : [...e.dataTransfer.files].map((f) => ({ file: f, path: f.name })));
  });

  let idTouched = false;
  $('gid').addEventListener('input', () => { idTouched = true; });
  $('title').addEventListener('input', () => { if (!idTouched) $('gid').value = slug($('title').value); });

  // ---------- upload ----------
  function putChunk(url, blob, onProgress) {
    return new Promise((ok, ko) => {
      const x = new XMLHttpRequest();
      x.open('PUT', url);
      x.upload.onprogress = (e) => onProgress(e.loaded);
      x.onload = () => {
        let b = {}; try { b = JSON.parse(x.responseText); } catch { /* empty */ }
        if (x.status >= 200 && x.status < 300) ok(b);
        else ko(Object.assign(new Error(b.error || `Errore ${x.status}`), { status: x.status, body: b }));
      };
      x.onerror = () => ko(Object.assign(new Error('Connessione interrotta'), { retry: true }));
      x.send(blob);
    });
  }
  async function uploadFile(id, p, done, total) {
    const chunk = Math.min(limits.maxChunk, 32 << 20);
    let off = 0; let tries = 0;
    do {
      const blob = p.file.slice(off, off + chunk);
      const url = `/api/admin/upload/${id}?path=${encodeURIComponent(p.path)}&offset=${off}&total=${p.file.size}`;
      try {
        await putChunk(url, blob, (n) => progress(done + off + n, total, `Caricamento ${p.path}`));
        off += blob.size; tries = 0;
      } catch (e) {
        if (e.status === 409 && e.body && e.body.error === 'offset') { off = e.body.size; continue; }
        if (!e.retry || ++tries > 5) throw e;
        await new Promise((r) => setTimeout(r, 1500 * tries));
      }
    } while (off < p.file.size);
  }
  function progress(n, total, text) {
    const pct = total ? Math.min(100, (n / total) * 100) : 100;
    $('pbar').style.width = `${pct}%`;
    $('ptext').textContent = `${text} · ${size(n)} / ${size(total)} (${Math.floor(pct)}%)`;
  }

  async function coverBlob(file) {
    // Normalize any image to a ≤ 600 px wide JPEG.
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 600 / img.width);
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  }
  const uploadCover = async (id, file) => api(`/api/admin/games/${id}/cover`, { method: 'PUT', body: await coverBlob(file) });

  let busy = false;
  window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  $('addForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    $('err').textContent = '';
    const id = $('gid').value.trim().toLowerCase();
    if (!picked.length) { $('err').textContent = 'Scegli prima i file del gioco'; return; }
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) { $('err').textContent = 'ID: solo lettere minuscole, numeri, punto, - e _'; return; }
    busy = true; $('go').disabled = true; $('prog').hidden = false;
    const total = picked.reduce((n, p) => n + p.file.size, 0);
    try {
      await api(`/api/admin/upload/${id}`, { method: 'DELETE' });
      let done = 0;
      for (const p of picked) { await uploadFile(id, p, done, total); done += p.file.size; }
      progress(total, total, 'Installazione');
      const meta = { title: $('title').value, subtitle: $('subtitle').value, year: $('year').value, developer: $('developer').value, language: $('language').value, category: $('category').value };
      await api(`/api/admin/install/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: picked.map((p) => p.path), meta, replace: $('replace').checked }) });
      let job;
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        job = await api(`/api/admin/install/${id}`);
        $('ptext').textContent = job.msg;
        if (job.state !== 'running') break;
      }
      if (job.state !== 'done') throw new Error(job.msg);
      if ($('cover').files[0]) await uploadCover(id, $('cover').files[0]).catch(() => toast('Copertina non caricata'));
      toast(`✓ ${$('title').value || id} installato (${job.result.files} file)`);
      picked = []; renderPicked(); $('addForm').reset(); idTouched = false; $('prog').hidden = true;
      await load(id);
    } catch (err) {
      $('err').textContent = err.message;
    } finally {
      busy = false; $('go').disabled = false;
    }
  });

  // ---------- installed games ----------
  let games = []; let cats = []; const openCats = new Set();
  const gTitle = (id) => games.find((g) => g.id === id)?.title || id;
  async function load(highlight) {
    const data = await api('/api/admin/games');
    limits = data; games = data.games.sort((x, y) => x.title.localeCompare(y.title, 'it'));
    const ids = new Set(games.map((g) => g.id));
    cats = (data.categories || []).map((c) => ({ name: c.name, games: c.games.filter((id) => ids.has(id)) }));
    renderCats();
    $('count').textContent = games.length ? `${games.length} · ${size(games.reduce((n, g) => n + g.size, 0))}` : '';
    $('list').innerHTML = games.length ? games.map((g) => {
      const in_ = cats.filter((c) => c.games.includes(g.id)).map((c) => `<span class="chip">${esc(c.name)}</span>`).join('');
      return `
      <div class="aitem${g.id === highlight ? ' new' : ''}" data-id="${esc(g.id)}">
        <div class="thumb"${g.meta.color ? ` style="background:${esc(g.meta.color)}"` : ''}>${g.cover ? `<img src="${esc(g.cover)}" alt="">` : '🎮'}</div>
        <div class="info"><b>${esc(g.title)}</b><small>${esc([g.meta.subtitle, g.meta.year, g.meta.developer, g.meta.language && `lingua: ${g.meta.language.toUpperCase()}`].filter(Boolean).join(' · '))}</small>
          <small class="mut">${esc(g.id)} · ${g.files} file · ${size(g.size)}</small>${in_ ? `<div class="chips">${in_}</div>` : ''}</div>
        <div class="acts">
          <a class="btn ghost small" href="/play?g=${encodeURIComponent(g.id)}">▶ Prova</a>
          <button class="btn ghost small" type="button" data-edit>Modifica</button>
          <button class="btn ghost small danger" type="button" data-del>Elimina</button>
        </div>
      </div>`;
    }).join('') : '<p class="mut">Ancora nessun gioco: caricane uno qui sopra.</p>';
  }

  // ---------- categories (shared library rows) ----------
  function renderCats() {
    $('catList').innerHTML = cats.map((c) => `<option value="${esc(c.name)}">`).join('');
    $('cats').innerHTML = cats.length ? cats.map((c, ci) => {
      const open = openCats.has(c.name);
      const others = games.filter((g) => !c.games.includes(g.id));
      return `<div class="acat${open ? ' open' : ''}" data-ci="${ci}">
        <div class="acathead">
          <button class="lnk2" type="button" data-c="toggle">${open ? '▾' : '▸'} <b>${esc(c.name)}</b> <small class="mut">${c.games.length} giochi</small></button>
          <span class="mv">
            <button class="btn ghost small" type="button" data-c="up" ${ci === 0 ? 'disabled' : ''} title="Riga più in alto">▲</button>
            <button class="btn ghost small" type="button" data-c="down" ${ci === cats.length - 1 ? 'disabled' : ''} title="Riga più in basso">▼</button>
            <button class="btn ghost small" type="button" data-c="rename">Rinomina</button>
            <button class="btn ghost small danger" type="button" data-c="del">Elimina</button>
          </span>
        </div>
        ${open ? `<div class="catbody">
          ${c.games.length ? c.games.map((id, i) => `<div class="cg">
            <label class="check"><input type="checkbox" checked data-g="${esc(id)}"> ${esc(gTitle(id))}</label>
            <span class="mv"><button class="btn ghost small" type="button" data-m="-1" data-g="${esc(id)}" ${i === 0 ? 'disabled' : ''} title="Sposta a sinistra">◀</button><button class="btn ghost small" type="button" data-m="1" data-g="${esc(id)}" ${i === c.games.length - 1 ? 'disabled' : ''} title="Sposta a destra">▶</button></span>
          </div>`).join('') : '<p class="mut small">Nessun gioco: spunta quelli da aggiungere qui sotto.</p>'}
          ${others.length ? `<div class="cadd"><small class="mut">Aggiungi:</small>${others.map((g) => `<label class="check"><input type="checkbox" data-g="${esc(g.id)}"> ${esc(g.title)}</label>`).join('')}</div>` : ''}
        </div>` : ''}
      </div>`;
    }).join('') : '<p class="mut">Nessuna categoria: i giochi appaiono tutti in un\'unica riga. Creane una qui sopra.</p>';
  }
  async function saveCats(msg) {
    try {
      const r = await api('/api/admin/categories', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ categories: cats }) });
      cats = r.categories; if (msg) toast(msg);
    } catch (err) { toast(err.message); }
    await load();
  }
  $('newCat').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('catName').value.trim();
    if (!name) return;
    if (cats.some((c) => c.name.toLowerCase() === name.toLowerCase())) { toast('Esiste già'); return; }
    cats.push({ name, games: [] }); openCats.add(name); $('catName').value = '';
    saveCats(`Categoria «${name}» creata: spunta i giochi da aggiungere`);
  });
  $('cats').addEventListener('click', (e) => {
    const el = e.target.closest('[data-c],[data-m]'); if (!el) return;
    const ci = Number(el.closest('.acat').dataset.ci); const c = cats[ci];
    if (el.dataset.m) {
      const i = c.games.indexOf(el.dataset.g); const j = i + Number(el.dataset.m);
      [c.games[i], c.games[j]] = [c.games[j], c.games[i]]; saveCats(); return;
    }
    const act = el.dataset.c;
    if (act === 'toggle') { if (openCats.has(c.name)) openCats.delete(c.name); else openCats.add(c.name); renderCats(); return; }
    if (act === 'up' || act === 'down') { const j = ci + (act === 'up' ? -1 : 1); [cats[ci], cats[j]] = [cats[j], cats[ci]]; saveCats(); return; }
    if (act === 'rename') {
      const n = prompt('Nuovo nome della categoria', c.name); if (!n || !n.trim() || n.trim() === c.name) return;
      if (openCats.delete(c.name)) openCats.add(n.trim());
      c.name = n.trim(); saveCats('Rinominata'); return;
    }
    if (act === 'del') {
      if (!el.dataset.armed) { el.dataset.armed = '1'; el.textContent = 'Sicuro?'; setTimeout(() => { delete el.dataset.armed; el.textContent = 'Elimina'; }, 4000); return; }
      cats.splice(ci, 1); saveCats(`Categoria «${c.name}» eliminata (i giochi restano)`);
    }
  });
  $('cats').addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-g]'); if (!cb) return;
    const c = cats[Number(cb.closest('.acat').dataset.ci)];
    if (cb.checked) { if (!c.games.includes(cb.dataset.g)) c.games.push(cb.dataset.g); } else c.games = c.games.filter((x) => x !== cb.dataset.g);
    saveCats();
  });
  $('list').addEventListener('click', async (e) => {
    const item = e.target.closest('.aitem'); if (!item) return;
    const g = games.find((x) => x.id === item.dataset.id);
    if (e.target.closest('[data-edit]')) openEdit(g);
    const del = e.target.closest('[data-del]');
    if (del) {
      if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = 'Sicuro? Elimina'; setTimeout(() => { delete del.dataset.armed; del.textContent = 'Elimina'; }, 4000); return; }
      try { await api(`/api/admin/games/${g.id}`, { method: 'DELETE' }); toast(`${g.title} eliminato`); load(); } catch (err) { toast(err.message); }
    }
  });

  let editing = null;
  function openEdit(g) {
    editing = g;
    $('editId').textContent = g.id;
    $('eTitle').value = g.meta.title || g.title; $('eSubtitle').value = g.meta.subtitle || '';
    $('eYear').value = g.meta.year || ''; $('eDeveloper').value = g.meta.developer || ''; $('eLanguage').value = g.meta.language || ''; $('eCover').value = ''; $('eErr').textContent = '';
    $('editDlg').hidden = false; $('eTitle').focus();
  }
  const closeEdit = () => { $('editDlg').hidden = true; editing = null; };
  $('editDlg').addEventListener('click', (e) => { if (e.target === $('editDlg') || e.target.closest('[data-close]')) closeEdit(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && editing) closeEdit(); });
  $('editForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/admin/games/${editing.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: $('eTitle').value, subtitle: $('eSubtitle').value, year: $('eYear').value, developer: $('eDeveloper').value, language: $('eLanguage').value }) });
      if ($('eCover').files[0]) await uploadCover(editing.id, $('eCover').files[0]);
      const id = editing.id; closeEdit(); toast('Salvato'); load(id);
    } catch (err) { $('eErr').textContent = err.message; }
  });

  load().catch((e) => { $('list').textContent = e.message; });
})();
