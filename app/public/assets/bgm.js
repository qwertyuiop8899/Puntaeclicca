(() => {
  const btn = document.getElementById('bgmBtn'); if (!btn) return;
  const a = new Audio('/assets/bgm.mp3'); a.loop = true; a.volume = 0.15; a.preload = 'auto';
  let muted = localStorage.getItem('bgmMuted') === '1';
  const ui = () => { btn.textContent = muted ? '🔇' : '🔊'; btn.title = muted ? 'Attiva musica' : 'Disattiva musica'; };
  const play = () => { if (!muted) a.play().catch(() => {}); };
  a.addEventListener('canplay', () => { btn.hidden = false; ui(); play(); }, { once: true });
  const kick = () => { play(); removeEventListener('pointerdown', kick, true); removeEventListener('keydown', kick, true); };
  addEventListener('pointerdown', kick, true); addEventListener('keydown', kick, true);
  btn.addEventListener('click', (e) => { e.stopPropagation(); muted = !muted; localStorage.setItem('bgmMuted', muted ? '1' : '0'); ui(); muted ? a.pause() : a.play().catch(() => {}); });
  document.addEventListener('visibilitychange', () => { document.hidden ? a.pause() : play(); });
  addEventListener('pagehide', () => a.pause());
})();
