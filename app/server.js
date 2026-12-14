'use strict';
// Punta & Clicca — tiny zero-dependency server: user accounts, static files, ScummVM HTTP-FS, per-user cloud saves.
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');

const PORT = Number(process.env.PORT) || 8080;
const DATA = path.resolve(process.env.DATA_DIR || '/data');
const ENGINE = path.resolve(process.env.ENGINE_DIR || path.join(__dirname, 'engine'));
const PUBLIC = path.join(__dirname, 'public');
const GAMES = path.join(DATA, 'games');
const USERS_DIR = path.join(DATA, 'users');
const CACHE = path.join(DATA, 'cache');
const CONFIG = path.join(DATA, 'config');
const USERS_FILE = path.join(CONFIG, 'users.json');
const INVITE = process.env.INVITE_CODE || '';
const MAX_USERS = Number(process.env.MAX_USERS) || 10;
const QUOTA = Math.round((Number(process.env.QUOTA_MB) || 50) * 1024 * 1024);
const USER_RE = /^[a-z0-9][a-z0-9._-]{1,23}$/;
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 365;
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
const HISTORY_KEEP = 3;
const TRASH_DAYS = 30;

for (const d of [GAMES, USERS_DIR, CACHE, CONFIG]) fs.mkdirSync(d, { recursive: true });

const SECRET = (() => {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(CONFIG, 'secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { /* create below */ }
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
})();

const ENGINE_VERSION = (() => {
  try {
    const h = crypto.createHash('sha1');
    h.update(fs.readFileSync(path.join(ENGINE, 'scummvm.wasm')));
    h.update(fs.readFileSync(path.join(ENGINE, 'scummvm.js')));
    return h.digest('hex').slice(0, 12);
  } catch { return 'dev'; }
})();

// Changes whenever the frontend changes: used to version /assets URLs so they can be cached forever.
const APP_VERSION = (() => {
  const h = crypto.createHash('sha1');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f); else { h.update(e.name); h.update(fs.readFileSync(f)); }
    }
  };
  try { walk(PUBLIC); } catch { /* no frontend */ }
  return h.digest('hex').slice(0, 12);
})();
const versioned = (s) => s.replaceAll('__ENGINE_V__', ENGINE_VERSION).replaceAll('__V__', APP_VERSION);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const NO_COMPRESS = new Set(['.zip', '.7z', '.rar', '.gz', '.br', '.ogg', '.oga', '.mp3', '.flac', '.png', '.jpg',
  '.jpeg', '.webp', '.gif', '.mp4', '.ogv', '.webm', '.m4a', '.aac', '.opus', '.sog', '.so3', '.sou_ogg']);
const HIDDEN_IN_GAME_DIR = /^(game\.json|cover\.(jpe?g|png|webp)|\..*)$/i;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAVE_RE = /^[\w\-()+ ][\w.\-()+ ]{0,127}$/;

// ---------- helpers ----------
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())
  || req.socket.remoteAddress || '?';
const isHttps = (req) => req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https');

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const type = headers['Content-Type'] || (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8');
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...headers });
  res.end(buf);
}
const json = (res, obj, status = 200) => send(res, status, obj, { 'Content-Type': 'application/json; charset=utf-8' });
const fail = (res, status, msg) => json(res, { error: msg }, status);

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Payload too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Resolve a path below `root`, refusing traversal.
function safeJoin(root, rel) {
  const p = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  return p === root || p.startsWith(root + path.sep) ? p : null;
}

async function statOrNull(p) { try { return await fsp.stat(p); } catch { return null; } }

function acceptedEncoding(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return null;
}

function parseByteRange(rangeHeader, totalSize) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start; let end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? totalSize - 1 : Math.min(Number(m[2]), totalSize - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || start > end) return null;
  return { start, end };
}

// Serve a file with ETag/304, HTTP Range (206), precompressed siblings (.br/.gz) and compression cache.
async function serveFile(req, res, file, { cache = 'no-cache', dynamicCompress = false, transform = null, allowRange = false } = {}) {
  const st = await statOrNull(file);
  if (!st || !st.isFile()) return fail(res, 404, 'Not found');
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const rawRangeFile = !transform && allowRange;
  const etag = `${rawRangeFile ? '' : 'W/'}"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}${transform ? '-' + ENGINE_VERSION + APP_VERSION : ''}"`;
  const headers = { 'Content-Type': type, 'Cache-Control': cache, ETag: etag };
  if (rawRangeFile) headers['Accept-Ranges'] = 'bytes';
  else headers.Vary = 'Accept-Encoding';
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }

  if (transform) {
    let body = Buffer.from(transform(await fsp.readFile(file, 'utf8')));
    const enc = acceptedEncoding(req);
    if (enc === 'br') { body = zlib.brotliCompressSync(body); headers['Content-Encoding'] = 'br'; }
    else if (enc === 'gzip') { body = zlib.gzipSync(body); headers['Content-Encoding'] = 'gzip'; }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : body);
  }

  const ifRange = req.headers['if-range'];
  if (allowRange && req.headers.range && (!ifRange || ifRange === etag)) {
    const r = parseByteRange(req.headers.range, st.size);
    if (!r) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': cache });
      return res.end();
    }
    headers['Content-Range'] = `bytes ${r.start}-${r.end}/${st.size}`;
    headers['Content-Length'] = r.end - r.start + 1;
    res.writeHead(206, headers);
    if (req.method === 'HEAD') return res.end();
    try { await pipeline(fs.createReadStream(file, { start: r.start, end: r.end }), res); } catch { /* client went away */ }
    return;
  }

  let sendPath = file; let size = st.size;
  const enc = acceptedEncoding(req);
  // Keep large range-streamed game files (>1 MiB) uncompressed so HTTP/Cloudflare byte-range slicing works reliably.
  const canCompress = enc && !NO_COMPRESS.has(ext) && st.size > 1024 && !(allowRange && st.size > 1048576);
  if (canCompress) {
    headers.Vary = 'Accept-Encoding';
    const suffix = enc === 'br' ? '.br' : '.gz';
    const pre = await statOrNull(file + suffix);
    if (pre && pre.mtimeMs >= st.mtimeMs - 1000) {
      sendPath = file + suffix; size = pre.size; headers['Content-Encoding'] = enc;
    } else if (dynamicCompress) {
      const key = crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex');
      const cached = path.join(CACHE, key + suffix);
      const cst = await statOrNull(cached);
      if (cst) { sendPath = cached; size = cst.size; headers['Content-Encoding'] = enc; }
      else compressInBackground(file, cached, enc);
    }
  }
  headers['Content-Length'] = size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  try { await pipeline(fs.createReadStream(sendPath), res); } catch { /* client went away */ }
}

const compressing = new Set();
async function compressInBackground(src, dst, enc) {
  if (compressing.has(dst)) return;
  compressing.add(dst);
  const tmp = `${dst}.${process.pid}.tmp`;
  try {
    const z = enc === 'br'
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } })
      : zlib.createGzip({ level: 9 });
    await pipeline(fs.createReadStream(src), z, fs.createWriteStream(tmp));
    await fsp.rename(tmp, dst);
  } catch (e) {
    console.warn('compress failed', src, e.message);
    fsp.rm(tmp, { force: true });
  } finally { compressing.delete(dst); }
}

// ---------- users & sessions ----------
const readUsers = () => { try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch { return {}; } };
let users = readUsers();
// Pick up changes made with the CLI (`node server.js user ...`) while the server runs.
fs.watchFile(USERS_FILE, { interval: 2000 }, () => { users = readUsers(); });
let usersWrite = Promise.resolve();
function saveUsers() {
  const snapshot = JSON.stringify(users, null, 1);
  usersWrite = usersWrite.then(() => writeAtomic(USERS_FILE, snapshot)).catch((e) => console.error('users.json', e));
  return usersWrite;
}
const hasUser = (u) => typeof u === 'string' && Object.hasOwn(users, u);
const scrypt = (pw, salt) => new Promise((ok, ko) => crypto.scrypt(String(pw), salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? ko(e) : ok(k))));
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `s1$${salt.toString('base64url')}$${(await scrypt(pw, salt)).toString('base64url')}`;
}
async function checkPassword(pw, stored) {
  const [, salt, hash] = String(stored || '').split('$');
  if (!salt || !hash) { await scrypt(pw, 'no-such-user'); return false; } // same timing as a real check
  const a = await scrypt(pw, Buffer.from(salt, 'base64url')); const b = Buffer.from(hash, 'base64url');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const safeEqual = (x, y) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(x)).digest(), crypto.createHash('sha256').update(String(y)).digest());
const validPassword = (p) => typeof p === 'string' && p.length >= 6 && p.length <= 200;

// Session cookie: user~expiry~hmac. The hmac covers the password hash, so changing password logs out other devices.
const userTag = (u) => crypto.createHash('sha256').update(users[u].hash).digest('hex').slice(0, 16);
const sign = (u, exp) => crypto.createHmac('sha256', SECRET).update(`v2.${u}.${exp}.${userTag(u)}`).digest('base64url');
function setSession(req, res, u) {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  res.setHeader('Set-Cookie', `pc_session=${u}~${exp}~${sign(u, exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
}
function getCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; } }
  }
  return null;
}
function sessionUser(req) {
  const [u, exp, sig] = String(getCookie(req, 'pc_session') || '').split('~');
  if (!hasUser(u) || !exp || !sig || Number(exp) < Date.now()) return null;
  const a = Buffer.from(sig); const b = Buffer.from(sign(u, exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? u : null;
}

// Per-user storage: data/users/<user>/{saves/<game>/, meta/, scummvm.ini, .history/, .trash/}
const udir = (u, ...rest) => path.join(USERS_DIR, u, ...rest);
async function dirSize(dir) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  let total = 0;
  for (const e of entries) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(f);
    else if (e.isFile()) total += (await statOrNull(f))?.size || 0;
  }
  return total;
}
const usage = async (u) => ({ used: await dirSize(udir(u, 'saves')), quota: QUOTA });

const attempts = new Map();
function rateLimited(ip) {
  const now = Date.now(); const a = attempts.get(ip);
  if (!a || a.reset < now) return false;
  return a.count >= 10;
}
function noteFailure(ip) {
  const now = Date.now(); const a = attempts.get(ip);
  if (!a || a.reset < now) attempts.set(ip, { count: 1, reset: now + 15 * 60e3 });
  else a.count++;
}

// ---------- games ----------
async function readJson(file, fallback) { try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; } }

async function listSaves(u, id) {
  const dir = udir(u, 'saves', id);
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (name.startsWith('.') || !SAVE_RE.test(name)) continue;
    const st = await statOrNull(path.join(dir, name));
    if (st && st.isFile()) out.push({ name, size: st.size, mtime: Math.floor(st.mtimeMs) });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

async function gameInfo(u, id) {
  const dir = path.join(GAMES, id);
  const meta = await readJson(path.join(dir, 'game.json'), {});
  const state = await readJson(udir(u, 'meta', `${id}.json`), {});
  const saves = await listSaves(u, id);
  let cover = null;
  for (const c of ['cover.webp', 'cover.jpg', 'cover.jpeg', 'cover.png']) {
    const st = await statOrNull(path.join(dir, c));
    if (st) { cover = `/api/cover/${id}?v=${Math.floor(st.mtimeMs).toString(36)}`; break; }
  }
  const shotSt = await statOrNull(udir(u, 'meta', `${id}.jpg`));
  return {
    id,
    title: meta.title || id.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    subtitle: meta.subtitle || '',
    year: meta.year || null,
    developer: meta.developer || '',
    color: meta.color || null,
    target: meta.target || null,
    arrows: meta.arrows || 'cursor',
    args: Array.isArray(meta.args) ? meta.args : [],
    language: meta.language || null,
    category: meta.category || '',
    order: Number.isFinite(meta.order) ? meta.order : null,
    cover,
    shot: shotSt ? `/api/shot/${id}?v=${Math.floor(shotSt.mtimeMs).toString(36)}` : null,
    lastPlayed: state.lastPlayed || null,
    playTime: state.playTime || 0,
    saves,
  };
}

async function listGames(u) {
  let dirs = [];
  try { dirs = await fsp.readdir(GAMES, { withFileTypes: true }); } catch { return []; }
  const ids = dirs.filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => d.name);
  const games = await Promise.all(ids.map((id) => gameInfo(u, id)));
  return games.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || a.title.localeCompare(b.title));
}

// ScummVM HTTP filesystem: directory listings as index.json ({name: size} for files, {name: {}} for dirs)
async function dirIndex(dir, hide) {
  const out = {};
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (e.name === 'index.json' || e.name.startsWith('.') || (hide && hide.test(e.name))) continue;
    if (/\.(br|gz)$/.test(e.name) && dir.startsWith(ENGINE)) continue;
    if (e.isDirectory()) out[e.name] = {};
    else if (e.isFile()) out[e.name] = (await fsp.stat(path.join(dir, e.name))).size;
  }
  return out;
}

async function handleDataFs(req, res, rel) {
  // rel is the path after /data/
  const parts = rel.split('/').filter(Boolean);
  const isIndex = parts[parts.length - 1] === 'index.json';
  if (parts[0] === 'games') {
    const sub = parts.slice(1, isIndex ? -1 : undefined).join('/');
    const target = safeJoin(GAMES, sub);
    if (!target) return fail(res, 400, 'Bad path');
    if (isIndex) {
      const listing = await dirIndex(target, parts.length === 3 ? HIDDEN_IN_GAME_DIR : (parts.length === 2 ? /^(?![a-z0-9][a-z0-9._-]*$)/i : null));
      if (!listing) return fail(res, 404, 'Not found');
      return send(res, 200, JSON.stringify(listing), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    if (parts.length === 3 && HIDDEN_IN_GAME_DIR.test(parts[2])) return fail(res, 404, 'Not found');
    return serveFile(req, res, target, { cache: 'public, max-age=604800', dynamicCompress: true, allowRange: true });
  }
  const engineData = path.join(ENGINE, 'data');
  if (isIndex) {
    const target = safeJoin(engineData, parts.slice(0, -1).join('/'));
    const listing = target && await dirIndex(target);
    if (!listing) return fail(res, 404, 'Not found');
    if (parts.length === 1) listing.games = {};
    return send(res, 200, JSON.stringify(listing), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
  }
  const target = safeJoin(engineData, rel);
  if (!target) return fail(res, 400, 'Bad path');
  return serveFile(req, res, target, { cache: 'public, max-age=86400' });
}

// ---------- saves ----------
async function writeAtomic(file, buf, mtime) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, buf);
  if (mtime) { const t = new Date(mtime); await fsp.utimes(tmp, t, t); }
  await fsp.rename(tmp, file);
}

async function keepHistory(u, id, name, file) {
  const st = await statOrNull(file);
  if (!st) return;
  const hdir = udir(u, '.history', id);
  await fsp.mkdir(hdir, { recursive: true });
  await fsp.copyFile(file, path.join(hdir, `${name}.${Math.floor(st.mtimeMs)}`));
  const old = (await fsp.readdir(hdir)).filter((n) => n.startsWith(name + '.')).sort().reverse().slice(HISTORY_KEEP);
  await Promise.all(old.map((n) => fsp.rm(path.join(hdir, n), { force: true })));
}

async function purgeTrash(u) {
  const root = udir(u, '.trash');
  const limit = Date.now() - TRASH_DAYS * 864e5;
  let games = [];
  try { games = await fsp.readdir(root); } catch { return; }
  for (const g of games) {
    for (const n of await fsp.readdir(path.join(root, g)).catch(() => [])) {
      const ts = Number(n.slice(n.lastIndexOf('.') + 1));
      if (ts && ts < limit) await fsp.rm(path.join(root, g, n), { force: true });
    }
  }
}

// One lock per user so concurrent uploads can't overshoot the quota.
const userLocks = new Map();
function withUserLock(u, fn) {
  const next = (userLocks.get(u) || Promise.resolve()).then(fn, fn);
  userLocks.set(u, next.catch(() => {}));
  return next;
}

async function exportSaves(res, u, id) {
  const src = id ? udir(u, 'saves', id) : udir(u, 'saves');
  if (!(await dirSize(src))) return fail(res, 404, 'Nessun salvataggio');
  const tmp = path.join(CACHE, `export-${u}-${Date.now()}.zip`);
  await fsp.mkdir(CACHE, { recursive: true });
  try {
    await run('7z', ['a', '-tzip', '-bd', '-xr!.*', tmp, `${src}/*`]);
    const buf = await fsp.readFile(tmp);
    const fname = `salvataggi-${u}${id ? `-${id}` : ''}-${new Date().toISOString().slice(0, 10)}.zip`;
    return send(res, 200, buf, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${fname}"`, 'Cache-Control': 'no-store' });
  } finally { fsp.rm(tmp, { force: true }).catch(() => {}); }
}

// Import a single save file (?name=) or a .zip of saves into one game's folder, within quota.
async function importSaves(req, res, u, id, dir) {
  const url = new URL(req.url, 'http://x');
  const body = await readBody(req, Math.min(QUOTA, 32 * 1024 * 1024) + 1024 * 1024);
  const tmp = path.join(CACHE, `import-${u}-${Date.now()}`);
  await fsp.mkdir(tmp, { recursive: true });
  try {
    const name = url.searchParams.get('name') || '';
    if (body.subarray(0, 4).toString('latin1') === 'PK\x03\x04') {
      await fsp.writeFile(path.join(tmp, 'in.zip'), body);
      await run('7z', ['e', '-y', '-bd', '-snld', `-o${tmp}/x`, path.join(tmp, 'in.zip')]);
    } else {
      if (!SAVE_RE.test(name)) return fail(res, 400, 'Nome file non valido');
      await fsp.mkdir(path.join(tmp, 'x'));
      await fsp.writeFile(path.join(tmp, 'x', name), body);
    }
    const files = [];
    for (const e of await fsp.readdir(path.join(tmp, 'x'), { withFileTypes: true }).catch(() => [])) {
      if (e.isFile() && SAVE_RE.test(e.name) && !e.name.startsWith('.')) files.push({ name: e.name, size: (await fsp.stat(path.join(tmp, 'x', e.name))).size });
    }
    if (!files.length) return fail(res, 400, 'Nessun salvataggio valido trovato');
    // Saves named for another target (e.g. monkeyvga.s01) are renamed to the prefix this game already uses.
    const pre = new Set();
    for (const d of [dir, ...(await fsp.readdir(USERS_DIR).catch(() => [])).map((x) => udir(x, 'saves', id))]) {
      for (const n of await fsp.readdir(d).catch(() => [])) { const m = /^(.+)\.s\d{2,3}$/i.exec(n); if (m) pre.add(m[1]); }
    }
    const known = pre.size === 1 ? [...pre][0] : null;
    for (const f of files) {
      const m = /^(.+)\.(s\d{2,3})$/i.exec(f.name);
      f.src = f.name;
      if (known && m && m[1] !== known && !pre.has(m[1])) f.name = `${known}.${m[2].toLowerCase()}`;
    }
    return await withUserLock(u, async () => {
      const { used } = await usage(u);
      let after = used;
      for (const f of files) after += f.size - ((await statOrNull(path.join(dir, f.name)))?.size || 0);
      if (after > QUOTA) return json(res, { error: 'quota', used, quota: QUOTA }, 413);
      await fsp.mkdir(dir, { recursive: true });
      for (const f of files) {
        const dst = path.join(dir, f.name);
        await keepHistory(u, id, f.name, dst);
        await writeAtomic(dst, await fsp.readFile(path.join(tmp, 'x', f.src)), Date.now());
      }
      return json(res, { ok: true, imported: files.map((f) => f.name), used: after, quota: QUOTA });
    });
  } finally { fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

async function handleSaves(req, res, u, id, name, url) {
  if (!id) {
    if (req.method === 'GET' && url.searchParams.get('zip') === '1') return exportSaves(res, u, null);
    if (req.method !== 'GET') return fail(res, 405, 'Method not allowed');
    const games = [];
    for (const g of await listGames(u)) if (g.saves.length) games.push({ id: g.id, title: g.title, files: g.saves });
    return json(res, { ...(await usage(u)), games });
  }
  if (!ID_RE.test(id)) return fail(res, 400, 'Bad game id');
  const dir = udir(u, 'saves', id);
  if (!name && req.method === 'POST') return importSaves(req, res, u, id, dir);
  if (!name) {
    if (req.method !== 'GET') return fail(res, 405, 'Method not allowed');
    if (url.searchParams.get('zip') === '1') return exportSaves(res, u, id);
    const files = await listSaves(u, id);
    if (url.searchParams.get('data') === '1') {
      for (const f of files) f.data = (await fsp.readFile(path.join(dir, f.name))).toString('base64');
    }
    return json(res, { ...(await usage(u)), files });
  }
  if (!SAVE_RE.test(name)) return fail(res, 400, 'Bad file name');
  const file = path.join(dir, name);
  if (req.method === 'POST' && url.searchParams.get('copy') === '1') {
    // Duplicate into the next free slot with the same naming scheme (monkey.s03 -> monkey.s04).
    return withUserLock(u, async () => {
      const st = await statOrNull(file);
      if (!st) return fail(res, 404, 'Salvataggio non trovato');
      const { used } = await usage(u);
      if (used + st.size > QUOTA) return json(res, { error: 'quota', used, quota: QUOTA }, 413);
      const m = name.match(/^(.*?)(\d+)$/);
      let dst = null;
      for (let i = m ? Number(m[2]) + 1 : 1; i < 1000 && !dst; i++) {
        const cand = m ? `${m[1]}${String(i).padStart(m[2].length, '0')}` : `${name}.copia${i}`;
        if (!(await statOrNull(path.join(dir, cand)))) dst = cand;
      }
      if (!dst) return fail(res, 409, 'Nessuno slot libero');
      await writeAtomic(path.join(dir, dst), await fsp.readFile(file), Date.now());
      return json(res, { ok: true, name: dst, ...(await usage(u)) });
    });
  }
  if (req.method === 'GET') return serveFile(req, res, file, { cache: 'no-cache' });
  if (req.method === 'PUT') {
    const body = await readBody(req, Math.min(QUOTA, 32 * 1024 * 1024));
    return withUserLock(u, async () => {
      const { used } = await usage(u);
      const after = used - ((await statOrNull(file))?.size || 0) + body.length;
      if (after > QUOTA) return json(res, { error: 'quota', used, quota: QUOTA }, 413);
      await keepHistory(u, id, name, file);
      await writeAtomic(file, body, Number(req.headers['x-mtime']) || Date.now());
      return json(res, { ok: true, size: body.length, used: after, quota: QUOTA });
    });
  }
  if (req.method === 'DELETE') {
    return withUserLock(u, async () => {
      if (await statOrNull(file)) {
        const tdir = udir(u, '.trash', id);
        await fsp.mkdir(tdir, { recursive: true });
        await fsp.rename(file, path.join(tdir, `${name}.${Date.now()}`));
        purgeTrash(u).catch(() => {});
      }
      return json(res, { ok: true, ...(await usage(u)) });
    });
  }
  return fail(res, 405, 'Method not allowed');
}

const DEFAULT_INI = `[scummvm]
gui_language=it_IT
gui_theme=scummremastered
gui_scale=125
subtitles=true
speech_mute=false
talkspeed=100
aspect_ratio=true
filtering=false
stretch_mode=fit
joystick_num=-1
autosave_period=300
confirm_exit=false
gui_browser_native=false
output_rate=48000
`;

// ---------- admin: game management ----------
const UPLOADS = path.join(CACHE, 'uploads');
const MAX_UPLOAD = Math.round((Number(process.env.MAX_UPLOAD_GB) || 8) * 1024 ** 3);
const MAX_CHUNK = 96 * 1024 * 1024; // below Cloudflare's 100 MB request limit
const ARCHIVE_RE = /\.(zip|7z|rar|tar|tgz|gz|bz2|xz|lha|lzh|img|ima|iso)$/i;
const JUNK_RE = /^(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const isAdmin = (u) => hasUser(u) && !!users[u].admin;
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const run = (cmd, args) => new Promise((ok, ko) => execFile(cmd, args, { timeout: 30 * 60000, maxBuffer: 32 << 20 },
  (e, out, err) => (e ? ko(httpError(422, `${cmd}: ${String(err || e.message).trim().split('\n').slice(-2).join(' ')}`)) : ok(out))));

function relPath(rel) {
  const parts = String(rel || '').replaceAll('\\', '/').split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..' || x.length > 200 || /[\0<>:"|?*]/.test(x))) return null;
  return parts.join('/');
}

// Recursively list regular files, dropping symlinks, devices and OS junk.
async function walk(dir, out = []) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (JUNK_RE.test(e.name) || e.isSymbolicLink() || !(e.isDirectory() || e.isFile())) await fsp.rm(f, { recursive: true, force: true });
    else if (e.isDirectory()) await walk(f, out);
    else out.push(f);
  }
  return out;
}

// 7-Zip from Alpine has no RAR codec: bsdtar (libarchive) handles those.
const extract = (file, dest) => (/\.rar$/i.test(file) ? run('bsdtar', ['-xf', file, '-C', dest])
  : run('7z', ['x', '-y', '-bd', '-snld', `-o${dest}`, file]));

async function adminGames() {
  let dirs = [];
  try { dirs = await fsp.readdir(GAMES, { withFileTypes: true }); } catch { /* none */ }
  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory() || !ID_RE.test(d.name)) continue;
    const dir = path.join(GAMES, d.name);
    const meta = await readJson(path.join(dir, 'game.json'), {});
    const info = await gameInfo('', d.name);
    out.push({ id: d.name, title: info.title, cover: info.cover, meta, size: await dirSize(dir), files: (await walk(dir)).length });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

function cleanMeta(b, old = {}) {
  const m = { ...old };
  for (const k of ['title', 'subtitle', 'developer', 'color', 'target', 'category']) {
    if (b[k] === undefined) continue;
    const v = String(b[k] || '').trim().slice(0, 120);
    if (v) m[k] = v; else delete m[k];
  }
  if (b.year !== undefined) { const y = Number(b.year); if (y >= 1970 && y <= 2100) m.year = Math.floor(y); else delete m.year; }
  if (m.category) m.category = m.category.slice(0, 40);
  if (b.order !== undefined) { const o = Number(b.order); if (Number.isFinite(o)) m.order = Math.round(o); else delete m.order; }
  if (m.color && !/^#[0-9a-f]{6}$/i.test(m.color)) delete m.color;
  if (m.target && !/^[a-z0-9_-]{1,40}$/i.test(m.target)) delete m.target;
  if (b.language !== undefined) { if (LANGS.includes(b.language)) m.language = b.language; else delete m.language; }
  return m;
}

const CATS = path.join(GAMES, '.categories.json');
// Library categories, shared by everyone: [{name, games: [id, ...]}] in display order; a game may be in several.
function cleanCats(list) {
  const seen = new Set(); const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    const name = String(c?.name ?? '').trim().slice(0, 40);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, games: [...new Set((Array.isArray(c.games) ? c.games : []).filter((x) => typeof x === 'string' && ID_RE.test(x)))] });
  }
  return out.slice(0, 100);
}
async function loadCats() {
  const raw = await readJson(CATS, []);
  if (raw.every((x) => x && typeof x === 'object')) return cleanCats(raw);
  // Legacy format: list of names + per-game "category"/"order" in game.json.
  const games = (await listGames('')).filter((g) => g.category);
  const names = [...new Set([...raw.filter((x) => typeof x === 'string'), ...games.map((g) => g.category)])];
  const cats = cleanCats(names.map((name) => ({ name, games: games.filter((g) => g.category === name).sort((a, b) => (a.order ?? 1e6) - (b.order ?? 1e6) || (a.year || 0) - (b.year || 0)).map((g) => g.id) })));
  await writeAtomic(CATS, JSON.stringify(cats, null, 1));
  return cats;
}
async function catsFor(existing) {
  const ids = new Set(existing);
  return (await loadCats()).map((c) => ({ ...c, games: c.games.filter((id) => ids.has(id)) }));
}
const LANGS = ['it', 'en', 'gb', 'de', 'fr', 'es', 'pt', 'br', 'nl', 'se', 'da', 'nb', 'fi', 'pl', 'cz', 'hu', 'ru', 'gr', 'he', 'jp', 'kr', 'zh'];

// Install runs in the background (big ISOs can take minutes); the client polls the job.
const jobs = new Map();
async function installGame(id, files, meta, replace) {
  const src = path.join(UPLOADS, id);
  const stage = path.join(UPLOADS, `.stage-${id}`);
  await fsp.rm(stage, { recursive: true, force: true });
  await fsp.mkdir(stage, { recursive: true });
  try {
    for (const rel of files) {
      const r = relPath(rel); const f = r && safeJoin(src, r);
      if (!f || !(await statOrNull(f))) throw httpError(400, `File mancante: ${rel}`);
      if (ARCHIVE_RE.test(f)) { jobs.get(id).msg = `Estrazione di ${path.basename(f)}…`; await extract(f, stage); }
      else { const d = safeJoin(stage, r); await fsp.mkdir(path.dirname(d), { recursive: true }); await fsp.rename(f, d); }
    }
    // Archives inside archives (e.g. floppy images inside a .7z): extract up to 3 levels.
    for (let pass = 0; pass < 3; pass++) {
      const nested = (await walk(stage)).filter((f) => ARCHIVE_RE.test(f));
      let any = false;
      for (const f of nested) {
        jobs.get(id).msg = `Estrazione di ${path.basename(f)}…`;
        try { await extract(f, path.dirname(f)); await fsp.rm(f); any = true; } catch { /* not an archive: keep it */ }
      }
      if (!any) break;
    }
    // Strip wrapper folders ("Monkey Island/…").
    let root = stage;
    for (;;) {
      const ents = await fsp.readdir(root, { withFileTypes: true });
      if (ents.length === 1 && ents[0].isDirectory()) root = path.join(root, ents[0].name); else break;
    }
    const all = await walk(root);
    if (!all.length) throw httpError(422, 'Nessun file trovato dopo l\'estrazione');
    const dest = path.join(GAMES, id);
    const old = await readJson(path.join(dest, 'game.json'), {});
    if (await statOrNull(dest)) {
      if (!replace) throw httpError(409, `Esiste già un gioco con ID "${id}"`);
      for (const c of await fsp.readdir(dest)) {
        if (/^cover\./i.test(c) && !(await statOrNull(path.join(root, c)))) await fsp.rename(path.join(dest, c), path.join(root, c));
      }
      await fsp.rm(dest, { recursive: true, force: true });
    }
    await fsp.mkdir(GAMES, { recursive: true });
    await fsp.rename(root, dest);
    const gmeta = cleanMeta(meta, old);
    const catName = gmeta.category; delete gmeta.category;
    await writeAtomic(path.join(dest, 'game.json'), JSON.stringify(gmeta, null, 2));
    if (catName) {
      const cats = await loadCats();
      let c = cats.find((x) => x.name.toLowerCase() === catName.toLowerCase());
      if (!c) { c = { name: catName, games: [] }; cats.push(c); }
      if (!c.games.includes(id)) c.games.push(id);
      await writeAtomic(CATS, JSON.stringify(cleanCats(cats), null, 1));
    }
    return { id, files: all.length, size: await dirSize(dest) };
  } finally {
    await fsp.rm(stage, { recursive: true, force: true });
    await fsp.rm(src, { recursive: true, force: true });
  }
}

async function handleAdmin(req, res, url, p) {
  let m;
  if (p === '/api/admin/games' && req.method === 'GET') return json(res, { games: await adminGames(), categories: await loadCats(), maxUpload: MAX_UPLOAD, maxChunk: MAX_CHUNK });
  if (p === '/api/admin/categories' && req.method === 'PUT') {
    const b = JSON.parse((await readBody(req, 256 * 1024)).toString() || '{}');
    const cats = cleanCats(b.categories);
    await writeAtomic(CATS, JSON.stringify(cats, null, 1));
    return json(res, { ok: true, categories: cats });
  }

  if ((m = p.match(/^\/api\/admin\/upload\/([^/]+)$/)) && ID_RE.test(m[1])) {
    const dir = path.join(UPLOADS, m[1]);
    if (req.method === 'DELETE') { await fsp.rm(dir, { recursive: true, force: true }); return json(res, { ok: true }); }
    if (req.method !== 'PUT') return fail(res, 405, 'Method not allowed');
    if (jobs.get(m[1])?.state === 'running') return fail(res, 409, 'Installazione in corso');
    const r = relPath(url.searchParams.get('path'));
    const offset = Number(url.searchParams.get('offset')); const total = Number(url.searchParams.get('total'));
    const len = Number(req.headers['content-length']);
    if (!r || !(offset >= 0) || !(total >= 0) || !(len >= 0) || len > MAX_CHUNK || offset + len > total) return fail(res, 400, 'Richiesta non valida');
    if (total > MAX_UPLOAD) return fail(res, 413, `File troppo grande (max ${MAX_UPLOAD / 1024 ** 3} GB)`);
    const f = safeJoin(dir, r);
    await fsp.mkdir(path.dirname(f), { recursive: true });
    const cur = (await statOrNull(f))?.size || 0;
    if (offset > 0 && cur !== offset) return json(res, { error: 'offset', size: cur }, 409);
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > len) req.destroy(); });
    await pipeline(req, fs.createWriteStream(f, { flags: offset ? 'r+' : 'w', start: offset }));
    return json(res, { ok: true, size: offset + n });
  }

  if ((m = p.match(/^\/api\/admin\/install\/([^/]+)$/)) && ID_RE.test(m[1])) {
    const id = m[1].toLowerCase();
    if (req.method === 'GET') return json(res, jobs.get(id) || { state: 'none' });
    if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
    if (jobs.get(id)?.state === 'running') return fail(res, 409, 'Installazione già in corso');
    let b = {};
    try { b = JSON.parse((await readBody(req, 1 << 20)).toString()) || {}; } catch { return fail(res, 400, 'JSON non valido'); }
    if (!Array.isArray(b.files) || !b.files.length) return fail(res, 400, 'Nessun file');
    if (!b.replace && (await statOrNull(path.join(GAMES, id)))) return fail(res, 409, `Esiste già un gioco con ID "${id}"`);
    const job = { state: 'running', msg: 'Preparazione…', started: Date.now() };
    jobs.set(id, job);
    installGame(id, b.files, b.meta || {}, !!b.replace).then(
      (r) => Object.assign(job, { state: 'done', msg: 'Installato', result: r }),
      (e) => { console.error('install', id, e); Object.assign(job, { state: 'error', msg: e.status ? e.message : 'Errore interno' }); });
    return json(res, job, 202);
  }

  if ((m = p.match(/^\/api\/admin\/games\/([^/]+)(\/cover)?$/)) && ID_RE.test(m[1])) {
    const dir = path.join(GAMES, m[1]);
    if (!(await statOrNull(dir))) return fail(res, 404, 'Gioco non trovato');
    if (m[2]) {
      if (req.method !== 'PUT') return fail(res, 405, 'Method not allowed');
      const body = await readBody(req, 8 * 1024 * 1024);
      const ext = body[0] === 0xff && body[1] === 0xd8 ? 'jpg' : body.slice(0, 4).toString('hex') === '89504e47' ? 'png'
        : body.slice(8, 12).toString() === 'WEBP' ? 'webp' : null;
      if (!ext) return fail(res, 400, 'Immagine JPG, PNG o WebP');
      for (const c of ['cover.webp', 'cover.jpg', 'cover.jpeg', 'cover.png']) await fsp.rm(path.join(dir, c), { force: true });
      await writeAtomic(path.join(dir, `cover.${ext}`), body);
      return json(res, { ok: true });
    }
    if (req.method === 'PUT') {
      let b = {};
      try { b = JSON.parse((await readBody(req, 16384)).toString()) || {}; } catch { return fail(res, 400, 'JSON non valido'); }
      const meta = cleanMeta(b, await readJson(path.join(dir, 'game.json'), {}));
      await writeAtomic(path.join(dir, 'game.json'), JSON.stringify(meta, null, 2));
      return json(res, { ok: true, meta });
    }
    if (req.method === 'DELETE') { await fsp.rm(dir, { recursive: true, force: true }); return json(res, { ok: true }); }
  }
  return fail(res, 404, 'Not found');
}

// ---------- router ----------
async function router(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');

  // public
  if (p === '/login') return serveFile(req, res, path.join(PUBLIC, 'login.html'), { transform: versioned });
  if (p.startsWith('/assets/')) {
    const f = safeJoin(path.join(PUBLIC, 'assets'), p.slice(8));
    return f ? serveFile(req, res, f, { cache: url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache' }) : fail(res, 400, 'Bad path');
  }
  if (p === '/manifest.webmanifest') { return serveFile(req, res, path.join(PUBLIC, 'manifest.webmanifest'), { cache: 'no-cache' }); }
  if (p === '/favicon.ico' || p === '/icon.svg' || p === '/icon-192.png' || p === '/icon-512.png') return serveFile(req, res, path.join(PUBLIC, p.slice(1)), { cache: 'public, max-age=86400' });
  if ((p === '/api/login' || p === '/api/register') && req.method === 'POST') {
    const ip = clientIp(req);
    if (rateLimited(ip)) return fail(res, 429, 'Troppi tentativi, riprova tra qualche minuto');
    let b = {};
    try { b = JSON.parse((await readBody(req, 4096)).toString()) || {}; } catch { /* empty */ }
    const u = String(b.username || '').trim().toLowerCase();
    if (p === '/api/login') {
      const ok = await checkPassword(b.password || '', hasUser(u) ? users[u].hash : null);
      if (!ok) { noteFailure(ip); return fail(res, 401, 'Nome utente o password errati'); }
      attempts.delete(ip);
      setSession(req, res, u);
      return json(res, { ok: true, user: u });
    }
    if (!INVITE) return fail(res, 403, 'Registrazione chiusa: chiedi a chi gestisce il server');
    if (!safeEqual(b.invite || '', INVITE)) { noteFailure(ip); return fail(res, 403, 'Codice invito errato'); }
    if (!USER_RE.test(u)) return fail(res, 400, 'Nome utente: 2-24 caratteri, solo lettere, numeri, punto, - e _');
    if (!validPassword(b.password)) return fail(res, 400, 'La password deve avere almeno 6 caratteri');
    if (hasUser(u)) return fail(res, 409, 'Nome utente già in uso');
    if (Object.keys(users).length >= MAX_USERS) return fail(res, 403, 'Posti esauriti: numero massimo di utenti raggiunto');
    const hash = await hashPassword(b.password);
    if (hasUser(u)) return fail(res, 409, 'Nome utente già in uso');
    users[u] = { hash, created: Date.now(), ...(Object.values(users).some((x) => x.admin) ? {} : { admin: true }) };
    await saveUsers();
    setSession(req, res, u);
    return json(res, { ok: true, user: u });
  }
  if (p === '/api/logout') {
    res.setHeader('Set-Cookie', 'pc_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return json(res, { ok: true });
  }
  if (p === '/api/signup-open') return json(res, { open: !!INVITE && Object.keys(users).length < MAX_USERS });

  // everything below requires a session
  const user = sessionUser(req);
  if (!user) {
    if (p.startsWith('/api/') || p.startsWith('/data/') || p.startsWith('/engine/')) return fail(res, 401, 'Login richiesto');
    res.writeHead(302, { Location: '/login', 'Cache-Control': 'no-store' });
    return res.end();
  }

  if (p === '/api/me' && req.method === 'GET') return json(res, { user, admin: isAdmin(user), ...(await usage(user)) });
  if (p === '/admin' || p.startsWith('/api/admin/')) {
    if (!isAdmin(user)) { if (p === '/admin') { res.writeHead(302, { Location: '/' }); return res.end(); } return fail(res, 403, 'Solo per admin'); }
    if (p === '/admin') return serveFile(req, res, path.join(PUBLIC, 'admin.html'), { transform: versioned });
    return handleAdmin(req, res, url, p);
  }
  if (p === '/api/password' && req.method === 'POST') {
    let b = {};
    try { b = JSON.parse((await readBody(req, 4096)).toString()) || {}; } catch { /* empty */ }
    if (!(await checkPassword(b.old || '', users[user].hash))) return fail(res, 401, 'Password attuale errata');
    if (!validPassword(b.password)) return fail(res, 400, 'La nuova password deve avere almeno 6 caratteri');
    users[user] = { ...users[user], hash: await hashPassword(b.password) };
    await saveUsers();
    setSession(req, res, user);
    return json(res, { ok: true });
  }

  if (p === '/' || p === '/index.html') return serveFile(req, res, path.join(PUBLIC, 'index.html'), { transform: versioned });
  if (p === '/play' || p === '/play.html') {
    if (!ID_RE.test(url.searchParams.get('g') || '')) { res.writeHead(302, { Location: '/' }); return res.end(); }
    return serveFile(req, res, path.join(PUBLIC, 'play.html'), { transform: versioned });
  }
  if (p.startsWith('/engine/')) {
    const f = safeJoin(ENGINE, p.slice(8));
    if (!f || f.startsWith(path.join(ENGINE, 'data'))) return fail(res, 404, 'Not found');
    return serveFile(req, res, f, { cache: url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache' });
  }
  if (p.startsWith('/data/')) return handleDataFs(req, res, p.slice(6));

  if (p === '/api/games' && req.method === 'GET') return json(res, { engine: ENGINE_VERSION, user, admin: isAdmin(user), ...(await usage(user)), ...(await (async () => { const games = await listGames(user); return { games, categories: await catsFor(games.map((g) => g.id)) }; })()) });
  let m;
  if ((m = p.match(/^\/api\/games\/([^/]+)$/)) && req.method === 'GET') {
    if (!ID_RE.test(m[1]) || !(await statOrNull(path.join(GAMES, m[1])))) return fail(res, 404, 'Gioco non trovato');
    return json(res, await gameInfo(user, m[1]));
  }
  if ((m = p.match(/^\/api\/saves(?:\/([^/]+))?(?:\/([^/]+))?$/))) return handleSaves(req, res, user, m[1], m[2], url);
  if ((m = p.match(/^\/api\/cover\/([^/]+)$/)) && ID_RE.test(m[1])) {
    for (const c of ['cover.webp', 'cover.jpg', 'cover.jpeg', 'cover.png']) {
      const f = path.join(GAMES, m[1], c);
      if (await statOrNull(f)) return serveFile(req, res, f, { cache: 'private, max-age=604800' });
    }
    return fail(res, 404, 'Not found');
  }
  if ((m = p.match(/^\/api\/shot\/([^/]+)$/)) && ID_RE.test(m[1])) {
    const f = udir(user, 'meta', `${m[1]}.jpg`);
    if (req.method === 'PUT') {
      const body = await readBody(req, 4 * 1024 * 1024);
      if (body[0] !== 0xff || body[1] !== 0xd8) return fail(res, 400, 'JPEG expected');
      await writeAtomic(f, body);
      return json(res, { ok: true });
    }
    return serveFile(req, res, f, { cache: 'private, max-age=604800' });
  }
  if ((m = p.match(/^\/api\/played\/([^/]+)$/)) && ID_RE.test(m[1]) && req.method === 'POST') {
    const f = udir(user, 'meta', `${m[1]}.json`);
    const state = await readJson(f, {});
    let add = 0;
    try { add = Math.max(0, Math.min(86400, Number(JSON.parse((await readBody(req, 1024)).toString() || '{}').seconds) || 0)); } catch { /* ignore */ }
    state.lastPlayed = Date.now();
    state.playTime = (state.playTime || 0) + add;
    await writeAtomic(f, JSON.stringify(state));
    return json(res, state);
  }
  if (p === '/api/config') {
    const f = udir(user, 'scummvm.ini');
    if (req.method === 'GET') {
      let ini = DEFAULT_INI;
      try { ini = await fsp.readFile(f, 'utf8'); } catch { /* default */ }
      return send(res, 200, ini, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (req.method === 'PUT') {
      const body = await readBody(req, 512 * 1024);
      await keepHistory(user, '_config', 'scummvm.ini', f);
      await writeAtomic(f, body);
      return json(res, { ok: true });
    }
  }
  return fail(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  router(req, res).catch((e) => {
    console.error(req.method, req.url, e);
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Errore interno');
    else res.destroy();
  });
});
server.keepAliveTimeout = 65e3;

// Admin CLI: docker compose exec puntaeclicca node server.js user <list|add|passwd|del|admin> [name] [password|off]
async function cli([cmd, name, pw]) {
  const u = String(name || '').toLowerCase();
  if (cmd === 'list') {
    for (const [n, x] of Object.entries(users)) {
      const { used } = await usage(n);
      console.log(`${(n + (x.admin ? ' (admin)' : '')).padEnd(24)} ${(used / 1048576).toFixed(1).padStart(6)} / ${QUOTA / 1048576} MB   creato ${new Date(x.created || 0).toISOString().slice(0, 10)}`);
    }
    console.log(`${Object.keys(users).length}/${MAX_USERS} utenti`);
    return;
  }
  if (!['add', 'passwd', 'del', 'admin'].includes(cmd) || !USER_RE.test(u)) throw new Error('uso: user list | user add <nome> <password> | user passwd <nome> <password> | user del <nome> | user admin <nome> [off]');
  if (cmd === 'admin') {
    if (!hasUser(u)) throw new Error(`utente ${u} inesistente`);
    users[u] = { ...users[u], admin: pw !== 'off' };
    console.log(`${u}: admin ${users[u].admin ? 'sì' : 'no'}`);
  } else
  if (cmd === 'del') {
    if (!hasUser(u)) throw new Error(`utente ${u} inesistente`);
    delete users[u];
    console.log(`utente ${u} rimosso (i suoi salvataggi restano in ${udir(u)})`);
  } else {
    if (!validPassword(pw)) throw new Error('password di almeno 6 caratteri');
    if (cmd === 'add' && hasUser(u)) throw new Error(`utente ${u} già esistente`);
    const first = cmd === 'add' && !Object.values(users).some((x) => x.admin);
    if (cmd === 'passwd' && !hasUser(u)) throw new Error(`utente ${u} inesistente`);
    users[u] = { ...(users[u] || { created: Date.now(), ...(first ? { admin: true } : {}) }), hash: await hashPassword(pw) };
    console.log(cmd === 'add' ? `utente ${u} creato` : `password di ${u} cambiata`);
  }
  await saveUsers();
  if (process.getuid && process.getuid() === 0) {
    const id = [Number(process.env.PUID) || 1000, Number(process.env.PGID) || 1000];
    for (const f of [USERS_FILE, path.join(CONFIG, 'secret')]) { try { fs.chownSync(f, ...id); } catch { /* ignore */ } }
  }
}

if (process.argv[2] === 'user') {
  fs.unwatchFile(USERS_FILE);
  cli(process.argv.slice(3)).then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
} else {
  server.listen(PORT, () => console.log(`Punta & Clicca on :${PORT} (engine ${ENGINE_VERSION}, ${Object.keys(users).length} utenti, quota ${QUOTA / 1048576} MB)`));
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
}
