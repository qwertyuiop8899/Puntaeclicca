'use strict';
// Spatial navigation (arrow keys / TV remote) + gamepad polling, shared by all pages.
window.PCNav = (() => {
  const DIRS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  let scope = document;
  let enabled = true;
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const items = () => [...scope.querySelectorAll('a[href],button:not([disabled]),input:not(#kbd)')].filter(visible);

  function move(dx, dy) {
    document.body.classList.add('nav');
    const els = items();
    if (!els.length) return;
    const cur = document.activeElement;
    if (!els.includes(cur)) { els[0].focus(); return; }
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2; const ay = a.top + a.height / 2;
    let best = null; let bestScore = Infinity;
    for (const el of els) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const px = b.left + b.width / 2 - ax; const py = b.top + b.height / 2 - ay;
      const along = px * dx + py * dy;
      if (along <= 4) continue;
      const score = along + Math.abs(px * dy - py * dx) * 2.2;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) { best.focus(); best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }
  }

  addEventListener('keydown', (e) => {
    if (!enabled || e.defaultPrevented) return;
    const d = DIRS[e.key];
    if (!d) return;
    if (e.target.tagName === 'INPUT' && d[1] === 0) return;
    e.preventDefault();
    move(d[0], d[1]);
  });
  addEventListener('pointerdown', () => document.body.classList.remove('nav'));

  return {
    move,
    setScope(el) { scope = el || document; },
    enable(v) { enabled = v; },
    first() { const els = items(); if (els[0]) els[0].focus(); },
  };
})();

// Gamepad: emits ('down'|'up', button) for a, b, x, y, lb, rb, select, start, up, down, left, right
// and ('frame', null, gamepad) on every animation frame while a pad is connected.
window.PCPad = (() => {
  const handlers = new Set();
  const prev = {};
  let raf = 0;
  const emit = (type, name, gp) => handlers.forEach((fn) => fn(type, name, gp));
  function poll() {
    raf = 0;
    let any = false;
    for (const gp of (navigator.getGamepads ? navigator.getGamepads() : [])) {
      if (!gp || !gp.connected) continue;
      any = true;
      const st = prev[gp.index] || (prev[gp.index] = {});
      const b = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
      const ax = gp.axes[0] || 0; const ay = gp.axes[1] || 0;
      const now = {
        a: b(0), b: b(1), x: b(2), y: b(3), lb: b(4), rb: b(5), select: b(8), start: b(9),
        up: b(12) || ay < -0.7, down: b(13) || ay > 0.7, left: b(14) || ax < -0.7, right: b(15) || ax > 0.7,
      };
      for (const k in now) if (now[k] !== !!st[k]) { st[k] = now[k]; emit(now[k] ? 'down' : 'up', k, gp); }
      emit('frame', null, gp);
    }
    if (any && !raf) raf = requestAnimationFrame(poll);
  }
  addEventListener('gamepadconnected', () => { if (!raf) raf = requestAnimationFrame(poll); });
  if (navigator.getGamepads && [...navigator.getGamepads()].some(Boolean)) raf = requestAnimationFrame(poll);
  return { on(fn) { handlers.add(fn); }, off(fn) { handlers.delete(fn); } };
})();

// Default gamepad behaviour for menus/pages: d-pad moves focus (with repeat), A activates, B goes back.
window.PCPadNav = (() => {
  let timer = 0; let active = true; let back = null;
  const dirs = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  PCPad.on((type, name) => {
    if (!active) return;
    if (dirs[name]) {
      clearTimeout(timer);
      if (type === 'down') {
        const step = (delay) => { PCNav.move(...dirs[name]); timer = setTimeout(() => step(110), delay); };
        step(380);
      }
    } else if (type === 'down' && name === 'a') {
      document.body.classList.add('nav');
      const el = document.activeElement;
      if (el && el !== document.body) el.click(); else PCNav.first();
    } else if (type === 'down' && name === 'b' && back) back();
  });
  return { enable(v) { active = v; clearTimeout(timer); }, onBack(fn) { back = fn; } };
})();
