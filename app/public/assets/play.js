'use strict';
// Game page: boots ScummVM (WebAssembly), syncs saves/settings with the server and translates
// every input device (mouse, touch, TV remote, gamepad, keyboard) into what the engine expects.
(() => {
  const V = document.documentElement.dataset.engine;
  const qs = new URLSearchParams(location.search);
  const id = qs.get('g') || '';
  const slot = /^\d{1,3}$/.test(qs.get('slot') || '') ? Number(qs.get('slot')) : null;
  const $ = (s) => document.getElementById(s);
  const canvas = $('canvas'); const splash = $('splash'); const statusEl = $('status'); const bar = $('bar');
  const menu = $('menu'); const fab = $('fab'); const toastEl = $('toast'); const kbd = $('kbd'); const playBtn = $('play');
  const pxload = $('pxload'); const pxbar = $('pxbar'); const pxfile = $('pxfile'); const pxmini = $('pxmini'); const pxminitxt = $('pxminitxt');
  const SAVE_DIR = `/saves/${id}`; const CONF_DIR = '/pc'; const CONF = `${CONF_DIR}/scummvm.ini`;
  const SAVE_RE = /^[\w\-()+ ][\w.\-()+ ]{0,127}$/;
  const touchUI = matchMedia('(hover: none) and (pointer: coarse)').matches;

  let game = null; let FS = null;
  let ready = false; let wantStart = false; let running = false; let leaving = false; let goingHome = false;
  let menuOpen = false; let arrowsMode = 'cursor';
  let touchMode = localStorage.getItem('pc-touchmode') || 'pad'; // direct = tap where you touch, pad = trackpad
  let joyOn = localStorage.getItem('pc-joy') === '1';
  const vj = { x: 0, y: 0 };
  const initial = new Map(); // autosave-slot file -> base64 at boot, restored on "exit without saving"
  let discard = false;
  const AUTOSAVE_RE = /\.(s0?0|000)$/i;
  const known = new Map(); // save file -> "mtime:size" already stored on the server
  const rejected = new Map(); // save file -> stamp refused because the user's quota is full
  const quota = { used: 0, quota: 0, warned: false };
  let confText = '';

  // ---------- helpers ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let toastTimer = 0;
  function toast(t, ms = 2400, warn = false) {
    toastEl.textContent = t; toastEl.classList.add('on'); toastEl.classList.toggle('warn', warn);
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('on'), ms);
  }
  function status(t, pct) { statusEl.textContent = t; if (pct != null) bar.style.width = `${pct}%`; }
  async function api(url, opt) {
    const r = await fetch(url, opt);
    if (r.status === 401) { location.replace('/login'); throw new Error('login'); }
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r;
  }
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const stamp = (st) => `${+st.mtime}:${st.size}`;
  const hhmm = () => new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  function fatal(msg) {
    running = false;
    if (pxload) pxload.hidden = true;
    if (pxmini) pxmini.hidden = true;
    splash.classList.remove('gone');
    status(msg);
    playBtn.textContent = '↻ Ricarica';
    playBtn.onclick = () => location.reload();
    playBtn.focus();
  }

  // ---------- boot ----------
  // Avoid Mali GPU TBDR tile cache thrashing by omitting global preserveDrawingBuffer.
  // Screenshots are captured on-demand during active draw calls via an off-screen capture hook.
  const getCtx = canvas.getContext.bind(canvas);
  let captureHook = null;
  let firstFrame = false;
  let netActive = 0;
  let netBytes = 0;
  let lastProbe = 0;
  let miniTimer = 0;
  let darkFallback = 0;
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = 24;
  probeCanvas.height = 18;
  const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });

  const BOOT_KEY = `pc-boot-bytes-${id}`;
  const bootExpected = Number(localStorage.getItem(BOOT_KEY)) || (15 * 1048576);
  let curFileName = 'Avvio del motore';
  let curChunkLoaded = 0;
  let curChunkTotal = 0;

  function renderLoader() {
    if (!firstFrame && pxload && !pxload.hidden) {
      const pct = Math.min(98, Math.max(4, Math.round((netBytes / bootExpected) * 100)));
      if (pxbar) {
        if (pxbar.parentElement) pxbar.parentElement.classList.remove('indet');
        pxbar.style.width = `${pct}%`;
      }
      if (pxfile) {
        const mb = (netBytes / 1048576).toFixed(1);
        const maxMb = (bootExpected / 1048576).toFixed(1);
        pxfile.textContent = netBytes <= bootExpected
          ? `${mb} / ${maxMb} MB (${pct}%) · ${curFileName}`
          : `${mb} MB · ${curFileName}`;
      }
    } else if (firstFrame && pxmini && !pxmini.hidden && pxminitxt) {
      pxminitxt.textContent = curChunkTotal > 0
        ? `${curFileName} · ${Math.round(curChunkLoaded / 1024)} / ${Math.round(curChunkTotal / 1024)} KB`
        : curFileName;
    }
  }

  function hideLoader() {
    if (firstFrame) return;
    firstFrame = true;
    clearTimeout(darkFallback);
    if (netBytes > 512 * 1024) {
      try { localStorage.setItem(BOOT_KEY, String(Math.round(netBytes))); } catch {}
    }
    if (pxbar) {
      if (pxbar.parentElement) pxbar.parentElement.classList.remove('indet');
      pxbar.style.width = '100%';
    }
    if (pxfile && netBytes > 0) {
      const mb = (netBytes / 1048576).toFixed(1);
      pxfile.textContent = `${mb} / ${mb} MB (100%) · Pronto!`;
    }
    if (pxload && !pxload.hidden) {
      setTimeout(() => {
        pxload.classList.add('fade');
        setTimeout(() => { pxload.hidden = true; pxload.classList.remove('fade'); }, 260);
      }, 150);
    }
  }

  let drawSeenAt = 0;
  function probeFirstFrame(ctx, isWebGl) {
    if (firstFrame || !running || !canvas.width || !canvas.height) return;
    try {
      if (isWebGl && ctx.getParameter(ctx.FRAMEBUFFER_BINDING) !== null) return;
    } catch { /* ignore */ }
    const now = performance.now();
    if (!drawSeenAt) {
      drawSeenAt = now;
      clearTimeout(darkFallback);
      darkFallback = setTimeout(hideLoader, 2000);
    }
    if (now - lastProbe < 120) return;
    lastProbe = now;
    try {
      let sw = canvas.width; let sh = canvas.height;
      if (sw / sh > 4 / 3) sw = Math.round(sh * 4 / 3); else sh = Math.round(sw * 3 / 4);
      probeCtx.drawImage(canvas, (canvas.width - sw) / 2, (canvas.height - sh) / 2, sw, sh, 0, 0, 24, 18);
      const px = probeCtx.getImageData(0, 0, 24, 18).data;
      let lit = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 15) lit++;
      if (lit >= 2) hideLoader();
    } catch { /* ignore */ }
  }

  // Real-time byte-level tracking for ScummVM /data/ requests
  const rawFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    let pathname = urlStr;
    try { pathname = new URL(urlStr, location.href).pathname; } catch {}
    if (!pathname.startsWith('/data/') || pathname.endsWith('/index.json')) {
      return rawFetch(input, init);
    }
    const rawName = pathname.split('/').pop() || 'dati';
    const name = rawName.length > 22 ? rawName.slice(0, 19) + '…' : rawName;
    netActive++;
    if (!drawSeenAt) { clearTimeout(darkFallback); darkFallback = 0; }
    curFileName = name;
    curChunkLoaded = 0;
    curChunkTotal = 0;
    renderLoader();
    if (firstFrame && pxmini && !miniTimer) {
      miniTimer = setTimeout(() => {
        miniTimer = 0;
        if (netActive > 0 && pxmini) { pxmini.hidden = false; renderLoader(); }
      }, 150);
    }
    try {
      const res = await rawFetch(input, init);
      const cl = Number(res.headers.get('content-length')) || 0;
      curChunkTotal = cl;
      if (!res.body || typeof res.body.getReader !== 'function' || typeof ReadableStream === 'undefined') {
        netBytes += cl;
        renderLoader();
        return res;
      }
      const reader = res.body.getReader();
      let lastUi = 0;
      const stream = new ReadableStream({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            netActive = Math.max(0, netActive - 1);
            if (netActive === 0) {
              clearTimeout(miniTimer); miniTimer = 0;
              if (pxmini) pxmini.hidden = true;
            }
            renderLoader();
            return;
          }
          if (value && value.byteLength) {
            netBytes += value.byteLength;
            curChunkLoaded += value.byteLength;
            const now = performance.now();
            if (now - lastUi > 60) { lastUi = now; renderLoader(); }
          }
          controller.enqueue(value);
        },
        cancel(reason) {
          netActive = Math.max(0, netActive - 1);
          if (netActive === 0) {
            clearTimeout(miniTimer); miniTimer = 0;
            if (pxmini) pxmini.hidden = true;
          }
          return reader.cancel(reason);
        }
      });
      return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (err) {
      netActive = Math.max(0, netActive - 1);
      if (netActive === 0) {
        clearTimeout(miniTimer); miniTimer = 0;
        if (pxmini) pxmini.hidden = true;
      }
      throw err;
    }
  };

  function onHttpActivity() {}

  canvas.getContext = (type, attrs) => {
    const isWebGl = /^webgl/.test(type);
    const ctx = getCtx(type, isWebGl ? { ...attrs, preserveDrawingBuffer: false } : attrs);
    if (ctx && !ctx.__hooked) {
      ctx.__hooked = true;
      const onDraw = () => {
        if (!firstFrame) probeFirstFrame(ctx, isWebGl);
        if (captureHook) {
          const cb = captureHook;
          captureHook = null;
          cb();
        }
      };
      if (isWebGl) {
        const origDrawArrays = ctx.drawArrays.bind(ctx);
        ctx.drawArrays = function (...args) { origDrawArrays(...args); onDraw(); };
        const origDrawElements = ctx.drawElements.bind(ctx);
        ctx.drawElements = function (...args) { origDrawElements(...args); onDraw(); };
      } else if (typeof ctx.putImageData === 'function') {
        const origPut = ctx.putImageData.bind(ctx);
        ctx.putImageData = function (...args) { origPut(...args); onDraw(); };
      }
    }
    return ctx;
  };
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  async function boot() {
    let saves; let conf;
    try {
      [game, saves, conf] = await Promise.all([
        api(`/api/games/${encodeURIComponent(id)}`).then((r) => r.json()),
        api(`/api/saves/${encodeURIComponent(id)}?data=1`).then((r) => r.json()),
        api('/api/config').then((r) => r.text()),
      ]);
    } catch (e) { if (e.message !== 'login') fatal('Gioco non trovato o server non raggiungibile.'); return; }
    confText = conf;
    quota.used = saves.used; quota.quota = saves.quota;
    arrowsMode = game.arrows === 'keys' ? 'keys' : 'cursor';
    updateArrowsLabel();
    document.title = `${game.title} · punta&clicca`;
    $('title').textContent = game.title;
    $('mtitle').textContent = game.title;
    const GUIDES = {'beneath-a-steel-sky':'https://www.adventuresplanet.it/scheda_soluzione.php?game=bass','broken-sword-2-5-the-return-of-the-templ':'https://www.adventuresplanet.it/scheda_soluzione.php?game=bs25','broken-sword-ii-the-smoking-mirror':'https://www.adventuresplanet.it/scheda_soluzione.php?game=bs2','broken-sword-the-shadow-of-the-templars':'https://www.adventuresplanet.it/scheda_soluzione.php?game=bs1','full-throttle':'https://www.adventuresplanet.it/scheda_soluzione.php?game=fthrottle','indiana-jones-and-the-fate-of-atlantis':'https://www.adventuresplanet.it/scheda_soluzione.php?game=ijatlantide','indiana-jones-and-the-last-crusade-the-g':'https://www.adventuresplanet.it/scheda_soluzione.php?game=INDY3','loom':'https://www.adventuresplanet.it/scheda_soluzione.php?game=loom','maniac-mansion':'https://www.adventuresplanet.it/scheda_soluzione.php?game=MANIACMANS','maniac-mansion-day-of-the-tentacle':'https://www.adventuresplanet.it/scheda_soluzione.php?game=dott','maniac-mansion-deluxe':'https://www.adventuresplanet.it/scheda_soluzione.php?game=mmd','monkey-island-2-lechuck-s-revenge':'https://www.adventuresplanet.it/scheda_soluzione.php?game=monkey2','monkey1':'https://www.adventuresplanet.it/scheda_soluzione.php?game=SOMI_SpecialEd','sam-max-hit-the-road':'https://www.adventuresplanet.it/scheda_soluzione.php?game=sammax','the-curse-of-monkey-island':'https://www.adventuresplanet.it/scheda_soluzione.php?game=monkey3','the-dig':'https://www.adventuresplanet.it/scheda_soluzione.php?game=dig','the-secret-of-monkey-island':'https://www.adventuresplanet.it/scheda_soluzione.php?game=SOMI_SpecialEd','myst':'https://www.apocanow.it/soluzioni/pc/77/myst','flight-of-the-amazon-queen':'https://www.oldgamesitalia.net/content/flight-amazon-queen-0'};
    $('guideBtn').href = GUIDES[id] || 'https://www.google.com/search?hl=it&q=' + encodeURIComponent(`soluzione ${game.title} italiano`);
    $('sub').textContent = [game.subtitle, game.year, game.developer].filter(Boolean).join(' · ')
      + (saves.files.length ? ` — ${saves.files.length} salvataggi nel cloud` : '');
    if (game.shot || game.cover) splash.style.backgroundImage = `url('${game.shot || game.cover}')`;
    status('Caricamento del motore…', 35);

    const args = [`--config=${CONF}`, `--path=/data/games/${id}`, `--savepath=${SAVE_DIR}`, ...(game.language ? [`--language=${game.language}`] : []), ...(game.args || []), ...(slot !== null ? [`--save-slot=${slot}`] : []), game.target || '--auto-detect'];
    window.Module = window.Module || {};
    window.Module["ENV"] = window.Module["ENV"] || {};
    window.Module["ENV"]["SDL_AUDIO_DEVICE_SAMPLE_FRAMES"] = "4096";
    Object.assign(window.Module, {
      canvas,
      arguments: args,
      locateFile: (p) => `/engine/${p}?v=${V}`,
      onHttpActivity,
      print: (t) => console.log(t),
      printErr: (t) => console.warn(t),
      setStatus: () => {},
      preRun: [() => {
        if (typeof ENV !== 'undefined' && window.Module && window.Module['ENV']) {
          Object.assign(ENV, window.Module['ENV']);
        }
        FS = Module.FS || window.FS;
        FS.mkdirTree(SAVE_DIR);
        FS.mkdirTree(CONF_DIR);
        for (const f of saves.files) {
          const p = `${SAVE_DIR}/${f.name}`;
          FS.writeFile(p, b64(f.data));
          if (AUTOSAVE_RE.test(f.name)) initial.set(f.name, f.data);
          try { FS.utime(p, f.mtime, f.mtime); } catch { /* keep current time */ }
          known.set(f.name, stamp(FS.stat(p)));
        }
        FS.writeFile(CONF, confText);
        // Hold main() until the user presses Play (unlocks audio and fullscreen).
        Module.addRunDependency('pc-start');
        setTimeout(() => {
          ready = true;
          status(touchUI ? 'Pronto · tocca Gioca' : 'Pronto', 100);
          if (wantStart) start();
        }, 0);
      }],
      onAbort: (what) => fatal(`Il motore si è fermato (${what || 'errore'}). Riprova.`),
      onExit: () => leave(),
    });
    const s = document.createElement('script');
    s.src = `/engine/scummvm.js?v=${V}`;
    s.onerror = () => fatal('Impossibile caricare il motore.');
    document.body.appendChild(s);
  }

  let wl = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !wl) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => { wl = null; }); } } catch { /* denied */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && running) keepAwake(); });
  async function start() {
    if (running || leaving) return;
    if (!ready) { wantStart = true; status('Ancora un attimo, sto caricando il motore…'); return; }
    running = true;
    if (touchUI && !document.fullscreenElement) {
      try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* not allowed */ }
    }
    splash.classList.add('gone');
    if (pxload && !firstFrame) {
      pxload.hidden = false;
      renderLoader();
    }
    fab.hidden = false; $('skip').hidden = false; $('pauseB').hidden = false; keepAwake();
    PCNav.enable(false); PCPadNav.enable(false);
    canvas.focus();
    history.pushState({ pc: 1 }, '');
    const r = canvas.getBoundingClientRect();
    cur.x = r.left + r.width / 2; cur.y = r.top + r.height / 2;
    Module.removeRunDependency('pc-start');
    // Work around the port drawing with the wrong aspect ratio until the first resize.
    for (const t of [250, 1000, 2500]) setTimeout(() => dispatchEvent(new Event('resize')), t);
    setInterval(syncSaves, 3000);
    setInterval(() => { if (running && !document.hidden && !menuOpen) playedSec++; }, 1000);
    setInterval(flushPlayed, 60000);
    setTimeout(shot, 60000); setInterval(shot, 300000);
    api(`/api/played/${encodeURIComponent(id)}`, { method: 'POST', body: '{"seconds":0}' }).catch(() => {});
    requestAnimationFrame(loop);
    updateTouchUI();
    if (touchUI && !localStorage.getItem('pc-touchhint')) {
      localStorage.setItem('pc-touchhint', '1');
      setTimeout(() => toast('Tocca = clic · doppio tocco o due dita = clic destro · tre dita = pausa · ☰ per altro', 7000), 1500);
    }
    if (quota.used >= quota.quota) setTimeout(() => quotaFull(), 5000);
    else checkQuota();
    toast(touchUI ? 'Tocca = clic · tieni premuto = clic destro · ☰ menu' : 'Mouse, tastiera, telecomando o gamepad · Indietro/☰ = menu', 4500);
  }

  // ---------- cloud saves + settings ----------
  const MB = (b) => (b / 1048576).toLocaleString('it-IT', { maximumFractionDigits: 1 });
  function quotaFull() {
    const t = `⚠ Spazio cloud pieno (${MB(quota.quota)} MB): questo salvataggio NON è nel cloud e si perde uscendo. Elimina qualche salvataggio vecchio (Carica → Elimina, o dalla home) e salva di nuovo.`;
    $('msync').textContent = '⚠ spazio cloud esaurito';
    toast(t, 9000, true);
  }
  function checkQuota() {
    if (quota.quota && quota.used >= quota.quota * 0.9 && !quota.warned) {
      quota.warned = true;
      setTimeout(() => toast(`⚠ Spazio salvataggi quasi pieno: ${MB(quota.used)} di ${MB(quota.quota)} MB`, 6000, true), 2600);
    }
  }
  let syncing = false;
  async function syncSaves(final = false) {
    if (!FS || syncing || discard) return;
    syncing = true;
    let uploaded = 0;
    try {
      const names = FS.readdir(SAVE_DIR).filter((n) => n !== '.' && n !== '..' && SAVE_RE.test(n));
      for (const n of names) {
        const p = `${SAVE_DIR}/${n}`;
        const st = FS.stat(p);
        if (!FS.isFile(st.mode) || known.get(n) === stamp(st) || rejected.get(n) === stamp(st)) continue;
        const data = FS.readFile(p);
        const r = await fetch(`/api/saves/${encodeURIComponent(id)}/${encodeURIComponent(n)}`, {
          method: 'PUT', body: data, headers: { 'x-mtime': String(+st.mtime) }, keepalive: final && data.length < 60000,
        });
        if (r.status === 401) { location.replace('/login'); return; }
        const res = await r.json().catch(() => ({}));
        if (r.status === 413) {
          rejected.set(n, stamp(st));
          Object.assign(quota, { used: res.used ?? quota.used, quota: res.quota ?? quota.quota });
          if (!final) quotaFull();
          continue;
        }
        if (!r.ok) throw new Error(`PUT ${n}: ${r.status}`);
        known.set(n, stamp(st));
        rejected.delete(n);
        Object.assign(quota, { used: res.used, quota: res.quota });
        uploaded++;
      }
      for (const n of [...known.keys()]) {
        if (names.includes(n)) continue;
        const r = await (await api(`/api/saves/${encodeURIComponent(id)}/${encodeURIComponent(n)}`, { method: 'DELETE', keepalive: final })).json();
        known.delete(n);
        Object.assign(quota, { used: r.used, quota: r.quota });
        if (quota.used < quota.quota * 0.9) quota.warned = false;
        rejected.clear(); // space freed: retry what was refused
      }
      if (FS.analyzePath(CONF).exists) {
        const t = FS.readFile(CONF, { encoding: 'utf8' });
        if (t !== confText) { await api('/api/config', { method: 'PUT', body: t, keepalive: final }); confText = t; }
      }
      if (uploaded) {
        $('msync').textContent = `☁ sincronizzato alle ${hhmm()}`;
        if (!final) toast('☁ Salvataggio al sicuro sul server');
        checkQuota();
      }
    } catch (e) {
      console.warn('sync', e);
      $('msync').textContent = '⚠ sincronizzazione non riuscita, riprovo…';
    } finally { syncing = false; }
  }

  let playedSec = 0;
  function flushPlayed(beacon = false) {
    const s = Math.floor(playedSec);
    if (s < 1) return;
    playedSec -= s;
    const url = `/api/played/${encodeURIComponent(id)}`; const body = JSON.stringify({ seconds: s });
    if (beacon && navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
    else api(url, { method: 'POST', body }).catch(() => {});
  }

  // Library screenshot: the 4:3 game area, centered in the canvas.
  async function shot() {
    if (!running || !canvas.width) return;
    let sw = canvas.width; let sh = canvas.height;
    if (sw / sh > 4 / 3) sw = Math.round(sh * 4 / 3); else sh = Math.round(sw * 3 / 4);
    const out = document.createElement('canvas'); out.width = 480; out.height = 360;
    const ctx = out.getContext('2d');

    // Wait for the next active WebGL draw call to capture the frame before the compositor clears it
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try {
          ctx.drawImage(canvas, (canvas.width - sw) / 2, (canvas.height - sh) / 2, sw, sh, 0, 0, 480, 360);
        } catch { /* capture fallback */ }
        resolve();
      };
      captureHook = finish;
      setTimeout(finish, 200); // Fallback timeout if no draw call occurs
    });

    const px = ctx.getImageData(0, 0, 480, 360).data;
    let lit = 0;
    for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 40) lit++;
    if (lit < 40) return; // black/empty frame
    const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', 0.82));
    if (blob) await api(`/api/shot/${encodeURIComponent(id)}`, { method: 'PUT', body: blob }).catch(() => {});
  }

  async function leave() {
    if (leaving) return;
    leaving = true;
    menu.hidden = true;
    splash.classList.remove('gone');
    playBtn.hidden = true;
    status('Salvo la partita…', 100);
    try { await shot(); } catch { /* ignore */ }
    const saved = await forceSave();
    if (!saved) { status('⚠ Il gioco non permette di salvare in questo momento (ultimo salvataggio conservato)', 100); await new Promise((r) => setTimeout(r, 2200)); }
    else status('Salvo sul server…', 100);
    await syncSaves();
    flushPlayed();
    goHome();
  }
  // Make ScummVM write its autosave slot right now: its autosave timer reads performance.now(),
  // so jumping the clock forward makes the next event poll trigger saveAutosaveIfEnabled().
  async function forceSave() {
    if (!FS || !running) return false;
    const snap = () => {
      const m = new Map();
      try { for (const n of FS.readdir(SAVE_DIR)) if (n !== '.' && n !== '..') m.set(n, stamp(FS.stat(`${SAVE_DIR}/${n}`))); } catch { /* none yet */ }
      return m;
    };
    const before = snap();
    const realP = performance.now.bind(performance); const realD = Date.now;
    performance.now = () => realP() + 400e3;
    Date.now = () => realD() + 400e3;
    const t0 = realD();
    try {
      while (realD() - t0 < 6000) {
        await new Promise((r) => setTimeout(r, 200));
        for (const [n, s] of snap()) if (before.get(n) !== s) {
          await new Promise((r) => setTimeout(r, 500));
          try { FS.utime(`${SAVE_DIR}/${n}`, realD(), realD()); } catch { /* keep engine time */ }
          return true;
        }
      }
      return false;
    } finally { performance.now = realP; Date.now = realD; }
  }
  // Leave without uploading anything new and roll the autosave slot back to how it was at start.
  async function quitNoSave() {
    if (leaving) return;
    leaving = true; discard = true;
    menu.hidden = true;
    splash.classList.remove('gone');
    playBtn.hidden = true;
    status('Esco senza salvare…', 100);
    while (syncing) await new Promise((r) => setTimeout(r, 100));
    try {
      for (const n of [...known.keys()]) {
        if (!AUTOSAVE_RE.test(n)) continue;
        const u = `/api/saves/${encodeURIComponent(id)}/${encodeURIComponent(n)}`;
        if (initial.has(n)) await fetch(u, { method: 'PUT', body: b64(initial.get(n)) });
        else await fetch(u, { method: 'DELETE' });
      }
    } catch { /* ignore */ }
    flushPlayed();
    goHome();
  }
  function goHome() {
    goingHome = true;
    if (history.state && history.state.pc) { history.back(); setTimeout(() => location.replace('/'), 500); } else location.replace('/');
  }
  addEventListener('popstate', () => {
    if (goingHome) { location.replace('/'); return; }
    if (!running) return;
    // TV remote / phone "Back": open or close our menu instead of leaving the game.
    history.pushState({ pc: 1 }, '');
    if (menuOpen) closeMenu(); else openMenu();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && running) { syncSaves(true); flushPlayed(true); shot().catch(() => {}); }
  });
  addEventListener('pagehide', () => { if (running) { syncSaves(true); flushPlayed(true); } });

  // ---------- synthetic input for the engine ----------
  const cur = { x: innerWidth / 2, y: innerHeight / 2 };
  let buttons = 0;
  const POINTER_TYPE_MAP = {
    mousedown: 'pointerdown',
    mouseup: 'pointerup',
    mousemove: 'pointermove',
  };

  function mouse(type, button = 0) {
    if (type === 'mousedown') buttons |= button === 2 ? 2 : 1;
    if (type === 'mouseup') buttons &= ~(button === 2 ? 2 : 1);

    const commonInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: cur.x,
      clientY: cur.y,
      screenX: cur.x,
      screenY: cur.y,
      button,
      buttons,
    };

    const pType = POINTER_TYPE_MAP[type];
    if (pType && typeof PointerEvent !== 'undefined') {
      try {
        canvas.dispatchEvent(new PointerEvent(pType, {
          ...commonInit,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          width: 1,
          height: 1,
          pressure: (type === 'mousedown' || buttons !== 0) ? 0.5 : 0,
        }));
      } catch {
        // Fallback for older browsers (e.g. legacy WebOS/Tizen) without full PointerEvent support
      }
    }

    canvas.dispatchEvent(new MouseEvent(type, commonInit));
  }
  function gameRect() {
    const r = canvas.getBoundingClientRect();
    let w = r.width; let h = r.height;
    if (w / h > 4 / 3) w = h * 4 / 3; else h = w * 3 / 4;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
  }
  function moveTo(x, y) {
    const r = canvas.getBoundingClientRect();
    cur.x = Math.min(r.right - 1, Math.max(r.left, x));
    cur.y = Math.min(r.bottom - 1, Math.max(r.top, y));
    mouse('mousemove');
  }
  function moveBy(dx, dy) {
    const g = gameRect();
    // Keep the virtual cursor inside the game picture (not the black borders).
    const x = Math.min(g.left + g.width - 1, Math.max(g.left, cur.x + dx));
    const y = Math.min(g.top + g.height - 1, Math.max(g.top, cur.y + dy));
    moveTo(x, y);
  }
  async function click(button = 0) { mouse('mousedown', button); await sleep(70); mouse('mouseup', button); }
  function onNativePointer(e) {
    if (!e.isTrusted) return;
    // Disregard touch pointer events so trackpad mode on touchscreens is not disrupted
    if (e.pointerType && e.pointerType === 'touch') return;

    cur.x = e.clientX;
    cur.y = e.clientY;
    showFab();

    // The engine hides the OS cursor on the whole canvas; show it again over the black side bars.
    const g = gameRect();
    const out = e.clientX < g.left || e.clientX >= g.left + g.width || e.clientY < g.top || e.clientY >= g.top + g.height;
    if (out) canvas.style.setProperty('cursor', 'default', 'important');
    else if (canvas.style.cursor === 'default') canvas.style.cursor = 'none';
  }

  canvas.addEventListener('mousemove', onNativePointer);
  if (typeof PointerEvent !== 'undefined') {
    canvas.addEventListener('pointermove', onNativePointer);
    canvas.addEventListener('pointerdown', onNativePointer);
  } else {
    canvas.addEventListener('mousedown', onNativePointer);
  }

  function key(type, code, name, kc, init = {}) {
    const ev = new KeyboardEvent(type, { bubbles: true, cancelable: true, code, key: name, ...init });
    const cc = type === 'keypress' ? kc : 0;
    Object.defineProperty(ev, 'keyCode', { get: () => kc });
    Object.defineProperty(ev, 'which', { get: () => kc });
    Object.defineProperty(ev, 'charCode', { get: () => cc });
    window.dispatchEvent(ev);
  }
  const K = {
    esc: ['Escape', 'Escape', 27], space: ['Space', ' ', 32], f5: ['F5', 'F5', 116], enter: ['Enter', 'Enter', 13],
    back: ['Backspace', 'Backspace', 8], period: ['Period', '.', 190],
  };
  async function press([code, name, kc], ctrl = false) {
    if (ctrl) key('keydown', 'ControlLeft', 'Control', 17, { ctrlKey: true });
    key('keydown', code, name, kc, { ctrlKey: ctrl });
    await sleep(70);
    key('keyup', code, name, kc, { ctrlKey: ctrl });
    if (ctrl) key('keyup', 'ControlLeft', 'Control', 17);
  }
  function typeChar(ch) {
    const up = ch.toUpperCase();
    const code = /^[a-z]$/i.test(ch) ? `Key${up}` : /^\d$/.test(ch) ? `Digit${ch}` : ch === ' ' ? 'Space' : '';
    key('keydown', code, ch, up.charCodeAt(0));
    key('keypress', code, ch, ch.codePointAt(0));
    key('keyup', code, ch, up.charCodeAt(0));
  }
  const gmm = () => press(K.f5, true); // ScummVM global menu: save, load, options, quit

  // ---------- virtual cursor (arrows / d-pad / analog stick) ----------
  const held = {}; // "src:dir" -> pressed since
  const pad = { x: 0, y: 0 };
  let lastT = 0;
  function nudge(dir) {
    const s = gameRect().width * 0.012;
    moveBy(dir === 'left' ? -s : dir === 'right' ? s : 0, dir === 'up' ? -s : dir === 'down' ? s : 0);
  }
  function loop(t) {
    const dt = Math.min(0.05, (t - (lastT || t)) / 1000); lastT = t;
    if (running && !menuOpen) {
      const unit = gameRect().width;
      let vx = 0; let vy = 0;
      const now = performance.now();
      for (const [k, since] of Object.entries(held)) {
        const held4 = (now - since) / 1000;
        if (held4 < 0.13) continue;
        const v = unit * Math.min(1.15, 0.2 + held4 * 0.85);
        const dir = k.split(':')[1];
        if (dir === 'left') vx = Math.min(vx, -v); else if (dir === 'right') vx = Math.max(vx, v);
        else if (dir === 'up') vy = Math.min(vy, -v); else if (dir === 'down') vy = Math.max(vy, v);
      }
      vx += (pad.x + vj.x) * unit * 1.1; vy += (pad.y + vj.y) * unit * 1.1;
      if (vx || vy) moveBy(vx * dt, vy * dt);
    }
    requestAnimationFrame(loop);
  }
  function hold(src, dir, down) {
    const k = `${src}:${dir}`;
    if (down) { if (!held[k]) { held[k] = performance.now(); nudge(dir); } } else delete held[k];
  }
  addEventListener('blur', () => { for (const k in held) delete held[k]; });

  // ---------- keyboard / TV remote ----------
  const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
  function action(e) {
    const k = e.key; const c = e.keyCode;
    if (ARROWS[k]) return 'arrow';
    if (k === 'Enter' || k === 'Select' || k === 'Accept' || c === 13) return 'ok';
    if (k === 'GoBack' || k === 'BrowserBack' || k === 'Back' || c === 461 || c === 10009) return 'back';
    if (k === 'ColorF0Red' || c === 403) return 'red';
    if (k === 'ColorF1Green' || c === 404) return 'green';
    if (k === 'ColorF2Yellow' || c === 405) return 'yellow';
    if (k === 'ColorF3Blue' || c === 406) return 'blue';
    if (k === 'ContextMenu' || k === 'Menu' || k === 'Info' || c === 457) return 'menu';
    if (k === 'MediaPlayPause' || k === 'MediaPlay' || k === 'MediaPause' || c === 179 || c === 415 || c === 19) return 'pause';
    if (k === 'Escape') return 'escape';
    return null;
  }
  const block = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  let okDown = 0; let okTimer = 0; let okLong = false; let escTimer = 0;
  // After typing (e.g. a save name) Enter must reach the engine instead of acting as a click.
  let lastTyped = 0; let enterPass = false;
  const typing = () => performance.now() - lastTyped < 20000;

  addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    if (e.target === kbd) { onKbdKey(e); return; }
    if (!running || leaving) return; // splash: normal page navigation
    if (e.key && (e.key.length === 1 || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) lastTyped = performance.now();
    const a = action(e);
    if (a === 'ok' && !menuOpen && (enterPass || typing())) { enterPass = true; lastTyped = 0; return; }
    if (menuOpen) {
      e.stopImmediatePropagation(); // nothing reaches the engine while the menu is open
      if (a === 'arrow') { e.preventDefault(); const d = ARROWS[e.key]; PCNav.move(d === 'left' ? -1 : d === 'right' ? 1 : 0, d === 'up' ? -1 : d === 'down' ? 1 : 0); }
      else if (['back', 'escape', 'blue', 'menu'].includes(a)) { e.preventDefault(); closeMenu(); }
      return; // Enter activates the focused button natively
    }
    switch (a) {
      case 'arrow': if (arrowsMode !== 'cursor') return; block(e); hold('k', ARROWS[e.key], true); return;
      case 'ok':
        if (arrowsMode !== 'cursor') return;
        block(e);
        if (e.repeat || okDown) return;
        okDown = performance.now(); okLong = false;
        okTimer = setTimeout(() => { okLong = true; click(2); }, 450); // long OK = right click
        return;
      case 'back': case 'menu': case 'blue': block(e); if (!e.repeat) openMenu(); return;
      case 'red': block(e); if (!e.repeat) click(2); return;
      case 'green': block(e); if (!e.repeat) press(K.esc); return;
      case 'yellow': block(e); if (!e.repeat) gmm(); return;
      case 'pause': block(e); if (!e.repeat) press(K.space); return;
      case 'escape':
        // Esc goes to the game (skip scene); holding it opens our menu.
        if (e.repeat) { block(e); return; }
        clearTimeout(escTimer); escTimer = setTimeout(openMenu, 800);
        return;
      default:
    }
  }, true);

  addEventListener('keyup', (e) => {
    if (!e.isTrusted || e.target === kbd) return;
    const a = action(e);
    if (a === 'ok' && enterPass) { enterPass = false; return; }
    if (a === 'escape') clearTimeout(escTimer);
    if (!running || leaving) return;
    if (menuOpen) { if (a !== 'ok') e.stopImmediatePropagation(); return; }
    if (a === 'arrow' && arrowsMode === 'cursor') { block(e); hold('k', ARROWS[e.key], false); }
    else if (a === 'ok' && arrowsMode === 'cursor') {
      block(e); clearTimeout(okTimer);
      if (okDown && !okLong) click(0);
      okDown = 0;
    } else if (a && a !== 'escape' && a !== 'arrow' && a !== 'ok') block(e);
  }, true);

  // ---------- gamepad ----------
  const PAD_DIRS = { 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
  PCPad.on((type, name, gp) => {
    if (!running || leaving) return;
    if (type === 'frame') {
      if (menuOpen) { pad.x = pad.y = 0; return; }
      const dz = 0.18;
      const curve = (v) => (Math.abs(v) < dz ? 0 : Math.sign(v) * ((Math.abs(v) - dz) / (1 - dz)) ** 2);
      pad.x = curve(gp.axes[0] || 0); pad.y = curve(gp.axes[1] || 0);
      for (const [i, dir] of Object.entries(PAD_DIRS)) hold('p', dir, !!(gp.buttons[i] && gp.buttons[i].pressed));
      return;
    }
    if (name === 'start' && type === 'down') { if (menuOpen) closeMenu(); else openMenu(); return; }
    if (menuOpen) { if (name === 'b' && type === 'down') closeMenu(); return; }
    if (name === 'a') mouse(type === 'down' ? 'mousedown' : 'mouseup', 0);
    else if (name === 'b') mouse(type === 'down' ? 'mousedown' : 'mouseup', 2);
    else if (type !== 'down') return;
    else if (name === 'x') press(K.esc);
    else if (name === 'y') gmm();
    else if (name === 'select') press(K.space);
    else if (name === 'lb') press(K.period);
    else if (name === 'rb') click(2);
  });

  // ---------- touch: tap = click, drag = aim and release, long press / two fingers = right click ----------
  // Gestures are resolved when all fingers lift: 1 tap = left, 2 taps = right, 2 fingers = right,
  // 3 fingers = pause, 3 fingers twice = skip, long press = right, drag = move only (direct mode: click on release).
  let tch = null; let pend = null;
  const topt = { capture: true, passive: false };
  const TAP_GAP = 260;
  function tapGesture(kind) {
    if (pend && pend.kind === kind) {
      clearTimeout(pend.t); pend = null;
      if (kind === 1) click(2); else if (kind === 3) { press(K.esc); toast('⏭ Scena saltata', 1000); }
      return;
    }
    if (pend) { clearTimeout(pend.t); pend.fire(); }
    const fire = () => { if (kind === 1) click(0); else if (kind === 3) { press(K.space); toast('⏸ Pausa', 1000); } };
    pend = { kind, fire, t: setTimeout(() => { pend = null; fire(); }, TAP_GAP) };
  }
  addEventListener('touchstart', (e) => {
    if (e.target !== canvas || !running || menuOpen) return;
    block(e);
    showFab();
    if (tch) { tch.max = Math.max(tch.max, e.touches.length); clearTimeout(tch.timer); return; }
    const t = e.changedTouches[0];
    tch = { id: t.identifier, x: t.clientX, y: t.clientY, lx: t.clientX, ly: t.clientY, moved: false, long: false, max: e.touches.length };
    if (touchMode === 'direct') moveTo(t.clientX, t.clientY);
    tch.timer = setTimeout(() => {
      if (tch && !tch.moved && tch.max === 1) { tch.long = true; click(2); if (navigator.vibrate) navigator.vibrate(20); }
    }, 480);
  }, topt);
  addEventListener('touchmove', (e) => {
    if (e.target !== canvas || !tch) return;
    block(e);
    if (tch.max > 1) return;
    const t = [...e.changedTouches].find((x) => x.identifier === tch.id);
    if (!t) return;
    if (!tch.moved && Math.hypot(t.clientX - tch.x, t.clientY - tch.y) > 12) { tch.moved = true; clearTimeout(tch.timer); }
    if (tch.moved) {
      if (touchMode === 'direct') moveTo(t.clientX, t.clientY);
      else moveBy((t.clientX - tch.lx) * 1.6, (t.clientY - tch.ly) * 1.6);
    }
    tch.lx = t.clientX; tch.ly = t.clientY;
  }, topt);
  const touchEnd = (e) => {
    if (e.target !== canvas || !tch) return;
    block(e);
    if (e.touches.length) return;
    clearTimeout(tch.timer);
    const g = tch; tch = null;
    if (e.type !== 'touchend' || g.long) return;
    if (g.max >= 3) tapGesture(3);
    else if (g.max === 2) click(2);
    else if (!g.moved) tapGesture(1);
    else if (touchMode === 'direct') click(0);
  };
  addEventListener('touchend', touchEnd, topt);
  addEventListener('touchcancel', touchEnd, topt);

  // ---------- rotation: the SDL port only re-layouts on resize, so nudge it a few times after the viewport settles ----------
  let rzTimers = [];
  function relayout(e) {
    if (e && !e.isTrusted) return;
    rzTimers.forEach(clearTimeout);
    rzTimers = [100, 350, 800, 1600].map((t) => setTimeout(() => {
      dispatchEvent(new Event('resize'));
      if (!running) return;
      const g = gameRect();
      moveTo(Math.min(g.left + g.width - 1, Math.max(g.left, cur.x)), Math.min(g.top + g.height - 1, Math.max(g.top, cur.y)));
    }, t));
  }
  addEventListener('resize', relayout);
  addEventListener('orientationchange', relayout);
  if (window.visualViewport) visualViewport.addEventListener('resize', relayout);
  if (screen.orientation) screen.orientation.addEventListener('change', relayout);

  // ---------- optional virtual joystick + left/right buttons (touch) ----------
  const joy = document.createElement('div');
  joy.id = 'vjoy';
  joy.innerHTML = '<div class="stick"><i></i></div><div class="vbtns"><button type="button" data-b="2">D</button><button type="button" data-b="0">S</button></div>';
  document.body.appendChild(joy);
  const knob = joy.querySelector('.stick i'); const stick = joy.querySelector('.stick');
  let jid = null;
  function joyMove(e) {
    const r = stick.getBoundingClientRect(); const R = r.width / 2;
    let dx = e.clientX - (r.left + R); let dy = e.clientY - (r.top + R);
    const d = Math.hypot(dx, dy); if (d > R) { dx = dx / d * R; dy = dy / d * R; }
    knob.style.transform = `translate(${dx}px,${dy}px)`;
    const m = Math.min(1, d / R); const k = m < 0.12 ? 0 : (m - 0.12) / 0.88;
    vj.x = d ? (dx / Math.min(d, R)) * k * k : 0; vj.y = d ? (dy / Math.min(d, R)) * k * k : 0;
  }
  stick.addEventListener('pointerdown', (e) => { e.preventDefault(); jid = e.pointerId; stick.setPointerCapture(jid); joyMove(e); });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === jid) joyMove(e); });
  const joyEnd = (e) => { if (e.pointerId !== jid) return; jid = null; vj.x = vj.y = 0; knob.style.transform = ''; };
  stick.addEventListener('pointerup', joyEnd); stick.addEventListener('pointercancel', joyEnd);
  for (const b of joy.querySelectorAll('[data-b]')) {
    const btn = Number(b.dataset.b);
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add('on'); mouse('mousedown', btn); if (navigator.vibrate) navigator.vibrate(10); });
    const up = () => { if (!b.classList.contains('on')) return; b.classList.remove('on'); mouse('mouseup', btn); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  }
  function updateTouchUI() {
    joy.classList.toggle('on', joyOn && running && !menuOpen);
    if ($('touchBtn')) $('touchBtn').textContent = touchMode === 'pad' ? '👆 Touch: trackpad' : '👆 Touch: diretto';
    if ($('joyBtn')) $('joyBtn').textContent = joyOn ? '🕹 Joystick: sì' : '🕹 Joystick: no';
  }

  // ---------- on-screen keyboard (for save names on phones/TVs) ----------
  const SENTINEL = '  ';
  function openKeyboard() { kbd.value = SENTINEL; kbd.focus(); kbd.setSelectionRange(2, 2); toast('Scrivi: Invio per confermare', 3000); }
  function onKbdKey(e) {
    e.stopImmediatePropagation(); // the engine only gets what we forward
    if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); press(K.enter); kbd.blur(); canvas.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); kbd.blur(); canvas.focus(); }
  }
  kbd.addEventListener('keyup', (e) => e.stopImmediatePropagation());
  kbd.addEventListener('input', (e) => {
    if (e.inputType && e.inputType.startsWith('delete')) press(K.back);
    else if (e.data) for (const ch of e.data) typeChar(ch);
    kbd.value = SENTINEL; kbd.setSelectionRange(2, 2);
  });

  // ---------- overlay menu ----------
  let fabTimer = 0;
  function showFab() { fab.classList.add('show'); clearTimeout(fabTimer); fabTimer = setTimeout(() => fab.classList.remove('show'), 2500); }
  function updateArrowsLabel() { $('arrowsBtn').textContent = arrowsMode === 'cursor' ? '✥ Frecce: cursore' : '⌨ Frecce: tasti'; }
  function openMenu() {
    if (!running || menuOpen || leaving) return;
    const q = menu.querySelector('[data-a=quit]'); q.dataset.c = ''; q.textContent = '✖ Esci senza salvare';
    menuOpen = true;
    for (const k in held) delete held[k];
    menu.hidden = false;
    updateTouchUI();
    PCNav.setScope(menu); PCNav.enable(true); PCPadNav.enable(true);
    menu.querySelector('.btn').focus();
    syncSaves();
  }
  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    menu.hidden = true;
    PCNav.enable(false); PCPadNav.enable(false);
    updateTouchUI();
    canvas.focus();
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch { toast('Schermo intero non disponibile qui'); }
  }
  const actions = {
    resume: closeMenu,
    gmm: () => { closeMenu(); setTimeout(gmm, 80); },
    esc: () => { closeMenu(); setTimeout(() => press(K.esc), 80); },
    pause: () => { closeMenu(); setTimeout(() => press(K.space), 80); },
    rclick: () => { closeMenu(); setTimeout(() => click(2), 120); },
    kbd: () => { closeMenu(); openKeyboard(); },
    arrows: () => {
      arrowsMode = arrowsMode === 'cursor' ? 'keys' : 'cursor';
      updateArrowsLabel();
      toast(arrowsMode === 'cursor' ? 'Le frecce muovono il cursore' : 'Le frecce vanno al gioco');
    },
    full: toggleFullscreen,
    touch: () => {
      touchMode = touchMode === 'pad' ? 'direct' : 'pad'; localStorage.setItem('pc-touchmode', touchMode); updateTouchUI();
      toast(touchMode === 'pad' ? 'Trackpad: trascina per spostare il puntatore, tocca per cliccare' : 'Diretto: tocca il punto dove vuoi cliccare');
    },
    joy: () => { joyOn = !joyOn; localStorage.setItem('pc-joy', joyOn ? '1' : '0'); updateTouchUI(); },
    exit: leave,
    quit: () => { const b = menu.querySelector('[data-a=quit]'); if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Sicuro? Perdi i progressi non salvati'; return; } quitNoSave(); },
  };
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (b) actions[b.dataset.a]();
    else if (e.target === menu) closeMenu();
  });
  $('pauseB').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  $('pauseB').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); press(K.space); canvas.focus(); });
  const skipB = $('skip');
  skipB.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  skipB.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); press(K.esc); skipB.classList.add('show'); setTimeout(() => skipB.classList.remove('show'), 600); canvas.focus(); });
  fab.addEventListener('click', () => (menuOpen ? closeMenu() : openMenu()));
  PCPadNav.onBack(() => (menuOpen ? closeMenu() : history.back()));

  $('help').innerHTML = touchUI
    ? '<b>Diretto</b>: tocca = clic dove tocchi · trascina per mirare e rilascia<br><b>Trackpad</b>: trascina per spostare il puntatore · tocca = clic dove sta il puntatore<br>Doppio tocco, tieni premuto o due dita = clic destro · tre dita = pausa · tre dita due volte = salta scena · <b>Joystick</b>: levetta = puntatore, S = clic sinistro, D = clic destro'
    : '<b>Telecomando</b>: frecce = cursore · OK = clic · OK lungo/rosso = clic destro · verde = salta · giallo = salva/carica · Indietro = menu<br>'
      + '<b>Gamepad</b>: stick/croce = cursore · A = clic · B = clic destro · X = salta · Y = salva/carica · Start = menu<br>'
      + '<b>PC</b>: mouse e tastiera come sempre · Esc tenuto premuto = menu';
  $('keys').innerHTML = touchUI
    ? 'Tocca per cliccare · tieni premuto per il clic destro'
    : '<kbd>← ↑ → ↓</kbd> cursore · <kbd>OK</kbd> clic · <kbd>OK</kbd> lungo clic destro · <kbd>Indietro</kbd> menu';

  playBtn.addEventListener('click', start);
  PCPadNav.onBack(() => (menuOpen ? closeMenu() : running ? openMenu() : location.replace('/')));
  playBtn.focus();
  boot();
})();
