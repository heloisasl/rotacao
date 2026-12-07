// Rotação — diário de músicas.
// Serve a interface, faz proxy da API pública do Deezer, cuida de contas/sessões e guarda os dados
// num arquivo (no seu computador) ou num PostgreSQL (na hospedagem), conforme a variável DATABASE_URL.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./store');
const youtube = require('./youtube');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const SESSION_DAYS = 30;

// ---------- banco de dados ----------
const store = createStore({ databaseUrl: process.env.DATABASE_URL, dataDir: DATA });
let db = null;          // carregado na inicialização (lá embaixo)
let config = null;      // db.config: Client ID do Spotify etc.
const saveDb = () => store.save();
const saveConfig = () => { db.config = config; saveDb(); };
let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  try { await store.flush(); } catch (err) { console.error('Erro ao salvar antes de sair:', err.message); }
  process.exit(0);
});

// ---------- proxy Deezer com cache ----------
const cache = new Map();
const TTL = 10 * 60 * 1000;
async function deezer(p) {
  const hit = cache.get(p);
  if (hit && Date.now() - hit.t < TTL) return hit.body;
  const r = await fetch('https://api.deezer.com' + p);
  const body = await r.text();
  if (r.ok && !body.startsWith('{"error"')) cache.set(p, { t: Date.now(), body });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return body;
}

// ---------- utilidades HTTP ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
function send(res, status, data, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
}
function readBody(req, limit = 5e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Corpo muito grande')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new HttpError(400, 'JSON inválido')); } });
  });
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, v.join('=')]));
}

// ---------- contas ----------
const hashPass = (pass, salt) => crypto.scryptSync(pass, salt, 64).toString('hex');
const pub = u => u && { id: u.id, username: u.username, name: u.name, bio: u.bio || '', photo: u.photo || '', createdAt: u.createdAt, listening: u.listening || 'followers' };
// fotos de perfil: só endereços de imagem do Spotify (e do Facebook, para contas Spotify ligadas a ele)
const PHOTO_OK = /^https:\/\/([\w-]+\.)*(scdn\.co|spotifycdn\.com|fbcdn\.net|fbsbx\.com)\/[^\s"'<>]{1,400}$/;
const follows = (a, b) => db.follows.some(f => f.follower === a && f.following === b);
// quem pode ver a escuta (gráficos e histórico) de u
const canSeeListening = (viewer, u) => !!viewer && (viewer.id === u.id || (u.listening !== 'private' && follows(viewer.id, u.id)));
const userById = id => db.users.find(u => u.id === id);
const userByName = n => db.users.find(u => u.username === String(n).toLowerCase());
function currentUser(req) {
  const sid = cookies(req).sid;
  const s = sid && db.sessions[sid];
  if (!s) return null;
  if (s.exp < Date.now()) { delete db.sessions[sid]; saveDb(); return null; }
  return userById(s.userId) || null;
}
// na hospedagem o site é HTTPS: o cookie só viaja criptografado
const secure = req => req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
function startSession(req, user) {
  const sid = crypto.randomBytes(32).toString('hex');
  db.sessions[sid] = { userId: user.id, exp: Date.now() + SESSION_DAYS * 864e5 };
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < Date.now()) delete db.sessions[k];
  saveDb();
  return { 'Set-Cookie': `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure(req)}` };
}

// ---------- validação ----------
const TYPES = ['track', 'album'];
const str = (v, n = 300) => (v == null ? null : String(v).slice(0, n));
function cleanItem(i = {}) {
  return { title: str(i.title), artist: str(i.artist), artistId: str(i.artistId, 30), cover: str(i.cover, 500), albumId: str(i.albumId, 30), albumTitle: str(i.albumTitle) };
}
function cleanRef(b) {
  if (!TYPES.includes(b.type)) fail(400, 'Tipo inválido');
  if (!/^\d+$/.test(String(b.itemId))) fail(400, 'ID inválido');
  const r = { type: b.type, itemId: String(b.itemId), item: cleanItem(b.item) };
  if (b.addedBy && userById(b.addedBy)) r.addedBy = b.addedBy;
  return r;
}
const RATING_OK = r => r == null || (r >= 0.5 && r <= 5 && r * 2 === Math.round(r * 2));
function cleanPlay(b) {
  const playedAt = new Date(b.playedAt);
  if (isNaN(playedAt) || playedAt > Date.now() + 6e4) return null;
  const name = str(b.name, 300)?.trim(), artist = str(b.artist, 300)?.trim();
  if (!name || !artist) return null;
  return {
    source: ['player', 'recent', 'file', 'youtube'].includes(b.source) ? b.source : 'player',
    name, artist, cover: str(b.cover, 500),
    isrc: /^[A-Z0-9]{12}$/i.test(b.isrc || '') ? b.isrc.toUpperCase() : null,
    spotifyId: /^[A-Za-z0-9]{22}$/.test(b.spotifyId || '') ? b.spotifyId : null,
    itemId: /^\d+$/.test(String(b.itemId || '')) ? String(b.itemId) : null,
    ms: Math.round(Math.max(0, Math.min(Number(b.ms) || 0, 3 * 3600e3))),
    playedAt: playedAt.toISOString(),
  };
}
function cleanEntry(b) {
  const rating = b.rating == null ? null : Number(b.rating);
  if (rating != null && !(rating >= 0.5 && rating <= 5 && rating * 2 === Math.round(rating * 2))) fail(400, 'Nota inválida');
  const date = String(b.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Data inválida');
  return { ...cleanRef(b), rating, liked: !!b.liked, relisten: !!b.relisten, review: String(b.review || '').slice(0, 10000), date };
}
function cleanList(b) {
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) fail(400, 'Dê um nome para a playlist');
  const items = Array.isArray(b.items) ? b.items.slice(0, 500).map(cleanRef) : [];
  const seen = new Set();
  return {
    name, description: String(b.description || '').slice(0, 5000), ranked: !!b.ranked,
    items: items.filter(i => { const k = i.type + i.itemId; if (seen.has(k)) return false; seen.add(k); return true; }),
  };
}

// ---------- formatos de resposta ----------
const withUser = e => ({ ...e, user: pub(userById(e.userId)) });
const byDateDesc = (a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt);
const collabs = l => (l.collaborators || []).map(id => pub(userById(id))).filter(Boolean);
function listSummary(l) {
  return { id: l.id, name: l.name, description: l.description, ranked: l.ranked, count: l.items.length,
    covers: l.items.slice(0, 5).map(i => i.item.cover), user: pub(userById(l.userId)), collaborators: collabs(l), updatedAt: l.updatedAt };
}
const listsSorted = arr => arr.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(listSummary);
const listsOf = uid => db.lists.filter(l => l.userId === uid || (l.collaborators || []).includes(uid));
// dono e colaboradores podem editar; só o dono exclui e gerencia colaboradores
function getList(id, user, ownerOnly = false) {
  const l = db.lists.find(x => x.id === id);
  if (!l) fail(404, 'Playlist não encontrada');
  const owner = l.userId === user.id;
  if (ownerOnly ? !owner : !(owner || (l.collaborators || []).includes(user.id))) fail(403, ownerOnly ? 'Só quem criou a playlist pode fazer isso' : 'Você não participa dessa playlist');
  return l;
}

// ---------- gêneros das escutas (descobertos pelo Deezer, em segundo plano) ----------
const trackInfo = new Map();
const enrichQueue = [];
let enriching = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let genreNameCache = null;
async function genreNames() {
  if (!genreNameCache) genreNameCache = Object.fromEntries(JSON.parse(await deezer('/genre')).data.map(g => [g.id, g.name]));
  return genreNameCache;
}
const playKey = p => p.itemId || p.isrc || (p.name + '|' + p.artist).toLowerCase();
async function lookupTrack(p) {
  const k = playKey(p);
  if (trackInfo.has(k)) return { info: trackInfo.get(k), cached: true };
  let info = null;
  try {
    let t = null;
    if (p.itemId) t = JSON.parse(await deezer('/track/' + p.itemId));
    else if (p.isrc) t = JSON.parse(await deezer('/track/isrc:' + p.isrc));
    if (!t || t.error) {
      const r = JSON.parse(await deezer('/search/track?limit=1&q=' + encodeURIComponent(`artist:"${p.artist}" track:"${p.name}"`)));
      t = r.data?.[0] || null;
    }
    if (!t || t.error) {   // busca simples, menos exigente
      const r = JSON.parse(await deezer('/search/track?limit=1&q=' + encodeURIComponent(`${p.name} ${p.artist}`)));
      t = r.data?.[0] || null;
    }
    if (t?.error) t = null;
    let genre = null;
    if (t?.album?.id) {
      const a = JSON.parse(await deezer('/album/' + t.album.id));
      const g = a.genres?.data?.[0];
      if (g) genre = { id: g.id, name: g.name };
    }
    if (!genre && t?.artist?.id) {   // álbum sem gênero: usa o gênero dos outros álbuns do artista
      const al = JSON.parse(await deezer(`/artist/${t.artist.id}/albums?limit=15`));
      const gid = al.data?.map(x => x.genre_id).find(id => id > 0);
      if (gid) genre = { id: gid, name: (await genreNames())[gid] || 'Outros' };
    }
    info = t ? { itemId: String(t.id), albumId: String(t.album?.id || ''), artistId: String(t.artist?.id || ''), cover: t.album?.cover_medium || null, genre } : { genre: null };
  } catch { return { info: null, cached: false }; }   // erro de rede: tenta de novo depois
  trackInfo.set(k, info);
  return { info, cached: false };
}
async function runEnrich() {
  if (enriching) return;
  enriching = true;
  while (enrichQueue.length) {
    const p = enrichQueue.shift();
    const { info, cached } = await lookupTrack(p);
    if (p.gone) continue;   // escuta apagada enquanto procurava o gênero
    if (info) {
      Object.assign(p, { itemId: p.itemId || info.itemId || null, albumId: info.albumId || null, artistId: info.artistId || null, genre: info.genre });
      store.markPlay(p);
      if (!p.cover) p.cover = info.cover;
      saveDb();
    } else { enrichQueue.push(p); await sleep(5000); }
    if (!cached) await sleep(350);   // respeita o limite de requisições do Deezer
  }
  enriching = false;
}
// apaga escutas (do banco e da fila de gêneros)
function dropPlays(test) {
  const gone = db.plays.filter(test);
  gone.forEach(p => { p.gone = true; store.dropPlay(p); });
  for (let i = enrichQueue.length - 1; i >= 0; i--) if (enrichQueue[i].gone) enrichQueue.splice(i, 1);
  db.plays = db.plays.filter(p => !p.gone);
  return gone.length;
}
function queueEnrich(p) { if (p.genre === undefined) { enrichQueue.push(p); runEnrich(); } }

// ---------- rotas ----------
const routes = [];
const route = (method, pattern, fn, auth = false, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern + '$'), fn, auth, ...opts });

// contas
route('POST', '/api/auth/register', async ({ body, req }) => {
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!/^[a-z0-9_]{3,20}$/.test(username)) fail(400, 'O usuário deve ter 3 a 20 letras, números ou _');
  if (password.length < 6) fail(400, 'A senha precisa de pelo menos 6 caracteres');
  // o nome da administradora fica reservado: ninguém vira dona criando uma conta com ele
  if (userByName(username) || (db.users.length && username === ADMIN_USERNAME)) fail(409, 'Esse usuário já existe');
  const salt = crypto.randomBytes(16).toString('hex');
  const user = { id: crypto.randomUUID(), username, name: str(body.name, 60)?.trim() || username, bio: '', salt, passHash: hashPass(password, salt), createdAt: new Date().toISOString() };
  db.users.push(user);
  // registros da versão antiga (sem dono) passam para a primeira conta criada
  if (db.users.length === 1) for (const arr of [db.entries, db.watchlist]) arr.forEach(x => { if (!x.userId) x.userId = user.id; });
  saveDb();
  return [201, pub(user), startSession(req, user)];
});
route('POST', '/api/auth/login', async ({ body, req }) => {
  const u = userByName(body.username || '');
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPass(String(body.password || ''), u.salt), 'hex'), Buffer.from(u.passHash, 'hex'));
  if (!ok) fail(401, 'Usuário ou senha incorretos');
  return [200, pub(u), startSession(req, u)];
});
route('POST', '/api/auth/logout', async ({ req }) => {
  delete db.sessions[cookies(req).sid]; saveDb();
  return [200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }];
});
// quem administra: a conta em ADMIN_USERNAME (hospedagem) ou, sem isso, a primeira conta criada
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
const adminUser = () => (ADMIN_USERNAME && userByName(ADMIN_USERNAME)) || db.users[0];
const isAdmin = u => !!u && adminUser()?.id === u.id;
const unreadOf = u => db.shares.filter(s => s.unread.includes(u.id)).length;
route('GET', '/api/me', async ({ user }) => [200, user && { ...pub(user), isAdmin: isAdmin(user), unread: unreadOf(user), photoOff: !!user.photoOff }]);
route('GET', '/api/config', async () => [200, { spotifyClientId: config.spotifyClientId || null }]);

// administração: backup e restauração (só a administradora)
const requireAdmin = u => { if (!isAdmin(u)) fail(403, 'Só a administradora pode fazer isso'); };
route('GET', '/api/admin/status', async ({ user }) => {
  requireAdmin(user);
  return [200, { storage: store.mode, youtubeKey: !!ytKey(), youtubeEnv: !!process.env.YOUTUBE_API_KEY, videos: Object.values(db.videos).filter(v => v.videoId).length, users: db.users.length, entries: db.entries.length, plays: db.plays.length, lists: db.lists.length, shares: db.shares.length, pendingGenres: enrichQueue.length }];
}, true);
route('GET', '/api/admin/backup', async ({ user }) => {
  requireAdmin(user);
  await store.flush();
  const { sessions, ...data } = db;   // sessões abertas não vão para o backup
  const name = `rotacao-backup-${new Date().toISOString().slice(0, 10)}.json`;
  return [200, JSON.stringify({ app: 'rotacao', version: 1, exportedAt: new Date().toISOString(), data }), { 'Content-Disposition': `attachment; filename="${name}"` }];
}, true);
route('GET', '/api/admin/users', async ({ user }) => {
  requireAdmin(user);
  return [200, db.users.map(u => ({ ...pub(u), isAdmin: isAdmin(u),
    entries: db.entries.filter(e => e.userId === u.id).length,
    plays: db.plays.filter(p => p.userId === u.id).length,
    lists: db.lists.filter(l => l.userId === u.id).length,
    lastSeen: Object.keys(db.usage[u.id] || {}).sort().at(-1) || null }))];
}, true);
// a dona exclui uma conta e tudo o que é só dela
route('DELETE', '/api/admin/users/([a-z0-9_]+)', async ({ user, params: [name] }) => {
  requireAdmin(user);
  const u = userByName(name);
  if (!u) fail(404, 'Usuário não encontrado');
  if (u.id === user.id) fail(400, 'Você não pode excluir a sua própria conta');
  const id = u.id;
  db.users = db.users.filter(x => x.id !== id);
  for (const [k, s] of Object.entries(db.sessions)) if (s.userId === id) delete db.sessions[k];
  db.entries = db.entries.filter(e => e.userId !== id);
  db.watchlist = db.watchlist.filter(w => w.userId !== id);
  db.follows = db.follows.filter(f => f.follower !== id && f.following !== id);
  db.shares = db.shares.filter(s => s.from !== id && s.to !== id);
  const lists = db.lists.filter(l => l.userId === id).length;
  db.lists = db.lists.filter(l => l.userId !== id);
  for (const l of db.lists) if ((l.collaborators || []).includes(id)) {
    l.collaborators = l.collaborators.filter(x => x !== id);
    logList(l, user, 'uninvite', { target: id, targetName: u.username });
  }
  const plays = dropPlays(p => p.userId === id);
  delete db.usage[id];
  saveDb();
  return [200, { ok: true, lists, plays }];
}, true);
route('POST', '/api/admin/restore', async ({ user, body }) => {
  requireAdmin(user);
  const d = body?.data;
  if (body?.app !== 'rotacao' || !d || !Array.isArray(d.users) || !d.users.length) fail(400, 'Esse arquivo não é um backup do Rotação');
  for (const k of ['entries', 'watchlist', 'lists', 'follows', 'plays', 'shares']) if (d[k] != null && !Array.isArray(d[k])) fail(400, 'Backup corrompido: ' + k);
  enrichQueue.length = 0;
  await store.restore(d);
  config = db.config ||= {};
  if (process.env.SPOTIFY_CLIENT_ID) config.spotifyClientId = process.env.SPOTIFY_CLIENT_ID;
  db.plays.forEach(queueEnrich);
  return [200, { ok: true, users: db.users.length }];
}, true, { bodyLimit: 200e6 });
route('PUT', '/api/config', async ({ user, body }) => {
  if (!isAdmin(user)) fail(403, 'Só a administradora pode mudar isso');
  const id = String(body.spotifyClientId || '').trim();
  if (id && !/^[0-9a-f]{32}$/i.test(id)) fail(400, 'Client ID inválido: são 32 letras e números, copiados do painel do Spotify');
  config.spotifyClientId = id || null; saveConfig();
  return [200, { spotifyClientId: config.spotifyClientId }];
}, true);
// ---------- YouTube ----------
// A chave fica só no servidor. Cada música é buscada uma vez e o vídeo vale para todo mundo.
const ytKey = () => process.env.YOUTUBE_API_KEY || config.youtubeKey || null;
const YT_DAYS = { found: 30, missing: 7 };   // o YouTube pede para renovar resultados de busca a cada 30 dias
const YT_RULES = 2;   // muda quando a escolha melhora: os vídeos automáticos antigos são buscados de novo
const ytRunning = new Map();
let ytPausedUntil = 0;
const ytOut = v => ({ videoId: v.videoId, title: v.title || '', channel: v.channel || '', alts: v.alts || [], manual: !!v.manual, reason: v.videoId ? null : 'notfound' });
async function ytLookup(id) {
  if (!ytKey()) return { videoId: null, reason: 'nokey' };
  if (Date.now() < ytPausedUntil) return { videoId: null, reason: 'quota' };
  try {
    const track = JSON.parse(await deezer('/track/' + id));
    if (!track.id) return { videoId: null, reason: 'error' };
    const hit = await youtube.findVideo(track, ytKey());
    if (!db.videos[id]?.manual) { db.videos[id] = { ...(hit || { videoId: null }), rules: YT_RULES, at: new Date().toISOString() }; saveDb(); }
    return ytOut(db.videos[id]);
  } catch (err) {
    if (err.reason === 'quota') { ytPausedUntil = Date.now() + 30 * 60e3; return { videoId: null, reason: 'quota' }; }
    console.error('YouTube:', err.message);
    return { videoId: null, reason: 'error' };
  }
}
route('GET', '/api/youtube/(\\d{1,15})', async ({ params: [id] }) => {
  const v = db.videos[id];
  const fresh = v && (v.manual || v.rules === YT_RULES && Date.now() - Date.parse(v.at) < (v.videoId ? YT_DAYS.found : YT_DAYS.missing) * 864e5);
  if (fresh) return [200, ytOut(v)];
  if (!ytRunning.has(id)) ytRunning.set(id, ytLookup(id).finally(() => ytRunning.delete(id)));
  return [200, await ytRunning.get(id)];
}, true);
route('PUT', '/api/youtube/(\\d{1,15})', async ({ user, params: [id], body }) => {
  const videoId = youtube.videoIdFrom(body.url);
  if (!videoId) fail(400, 'Cole um link de vídeo do YouTube');
  let v;
  try { v = await youtube.checkVideo(videoId); }
  catch (err) { fail(400, err instanceof youtube.YtError ? err.message : 'Não consegui falar com o YouTube'); }
  db.videos[id] = { ...v, manual: true, by: user.id, at: new Date().toISOString() }; saveDb();
  return [200, ytOut(db.videos[id])];
}, true);
// shows ao vivo de uma música. Sem ?buscar=1 só devolve o que já está guardado (não gasta o limite diário)
async function ytLive(id) {
  if (!ytKey()) return { list: null, reason: 'nokey' };
  if (Date.now() < ytPausedUntil) return { list: null, reason: 'quota' };
  try {
    const track = JSON.parse(await deezer('/track/' + id));
    if (!track.id) return { list: null, reason: 'error' };
    const list = await youtube.findLive(track, ytKey());
    db.videos['live:' + id] = { list, at: new Date().toISOString() }; saveDb();
    return { list };
  } catch (err) {
    if (err.reason === 'quota') { ytPausedUntil = Date.now() + 30 * 60e3; return { list: null, reason: 'quota' }; }
    console.error('YouTube:', err.message);
    return { list: null, reason: 'error' };
  }
}
route('GET', '/api/youtube/(\\d{1,15})/live', async ({ user, url, params: [id] }) => {
  const k = 'live:' + id, v = db.videos[k];
  if (v && Date.now() - Date.parse(v.at) < (v.list.length ? YT_DAYS.found : YT_DAYS.missing) * 864e5) return [200, { list: v.list }];
  if (!url.searchParams.get('buscar')) return [200, { list: null }];
  if (!user) fail(401, 'Entre na sua conta para fazer isso');
  if (!ytRunning.has(k)) ytRunning.set(k, ytLive(id).finally(() => ytRunning.delete(k)));
  return [200, await ytRunning.get(k)];
});
// volta para o vídeo automático
route('DELETE', '/api/youtube/(\\d{1,15})', async ({ params: [id] }) => {
  if (db.videos[id]?.manual) { delete db.videos[id]; saveDb(); }
  return [200, { ok: true }];
}, true);
route('PUT', '/api/admin/youtube', async ({ user, body }) => {
  requireAdmin(user);
  const key = String(body.key || '').trim();
  if (key) {
    if (!/^[\w.-]{20,200}$/.test(key)) fail(400, 'Essa chave não parece certa. Copie de novo no painel do Google.');
    try { await youtube.testKey(key); }
    catch (err) { if (err.reason !== 'quota') fail(400, err instanceof youtube.YtError ? 'O Google recusou a chave: ' + err.message : 'Não consegui falar com o Google'); }
  }
  config.youtubeKey = key || null; ytPausedUntil = 0; saveConfig();
  return [200, { ok: true }];
}, true);
route('PUT', '/api/me', async ({ user, body }) => {
  if (body.name != null) user.name = String(body.name).trim().slice(0, 60) || user.username;
  if (body.bio != null) user.bio = String(body.bio).slice(0, 1000);
  if (body.listening != null) user.listening = body.listening === 'private' ? 'private' : 'followers';
  if (body.photo != null) {
    const p = String(body.photo);
    if (p && !PHOTO_OK.test(p)) fail(400, 'Foto inválida');
    user.photo = p || undefined;
    user.photoOff = !p || undefined;   // tirou a foto de propósito: não colocar de novo sozinho
  }
  saveDb(); return [200, pub(user)];
}, true);

// tempo de uso do site: o navegador avisa a cada minuto com a aba aberta e visível
const lastPing = new Map();
route('POST', '/api/usage/ping', async ({ user, body }) => {
  const date = String(body.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Data inválida');
  if (Date.now() - (lastPing.get(user.id) || 0) >= 50000) {
    lastPing.set(user.id, Date.now());
    const u = (db.usage[user.id] ||= {});
    u[date] = (u[date] || 0) + 1;
    saveDb();
  }
  return [200, { unread: unreadOf(user) }];
}, true);
route('GET', '/api/me/usage', async ({ user }) => [200, db.usage[user.id] || {}], true);

// escutas (histórico)
route('POST', '/api/plays', async ({ user, body }) => {
  const incoming = (Array.isArray(body.plays) ? body.plays : [body]).slice(0, 5000).map(cleanPlay).filter(Boolean);
  // evita duplicar a mesma escuta vinda de fontes diferentes (player, "tocadas recentemente", arquivo)
  const idx = new Map();
  const k = p => p.spotifyId || (p.name + '|' + p.artist).toLowerCase();
  for (const p of db.plays) if (p.userId === user.id) { const key = k(p); (idx.get(key) || idx.set(key, []).get(key)).push(Date.parse(p.playedAt)); }
  let added = 0;
  for (const p of incoming) {
    const key = k(p), t = Date.parse(p.playedAt), times = idx.get(key) || [];
    if (times.some(x => Math.abs(x - t) < 10 * 60e3)) continue;
    times.push(t); idx.set(key, times);
    const play = { id: crypto.randomUUID(), userId: user.id, ...p };
    db.plays.push(play); store.markPlay(play); queueEnrich(play); added++;
  }
  if (added) saveDb();
  return [200, { added, skipped: incoming.length - added }];
}, true);
const playOut = p => ({ id: p.id, name: p.name, artist: p.artist, cover: p.cover, itemId: p.itemId, artistId: p.artistId, albumId: p.albumId, genre: p.genre, ms: p.ms, playedAt: p.playedAt, source: p.source });
route('GET', '/api/users/([a-z0-9_]+)/listening', async ({ params, user, url }) => {
  const u = userByName(params[0]);
  if (!u) fail(404, 'Membro não encontrado');
  if (!canSeeListening(user, u)) return [200, { allowed: false, reason: !user ? 'login' : u.listening === 'private' ? 'private' : 'follow' }];
  const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 400);
  const since = Date.now() - days * 864e5;
  const mine = db.plays.filter(p => p.userId === u.id);
  return [200, {
    allowed: true,
    plays: mine.filter(p => Date.parse(p.playedAt) >= since).map(playOut),
    total: { count: mine.length, ms: mine.reduce((s, p) => s + p.ms, 0) },
    pending: enrichQueue.filter(p => p.userId === u.id).length,
  }];
});
route('GET', '/api/users/([a-z0-9_]+)/history', async ({ params, user, url }) => {
  const u = userByName(params[0]);
  if (!u) fail(404, 'Membro não encontrado');
  if (!canSeeListening(user, u)) fail(403, 'Você não pode ver o histórico dessa pessoa');
  const before = url.searchParams.get('before') || '9999';
  const list = db.plays.filter(p => p.userId === u.id && p.playedAt < before).sort((a, b) => b.playedAt.localeCompare(a.playedAt));
  return [200, { plays: list.slice(0, 50).map(playOut), more: list.length > 50 }];
});
route('DELETE', '/api/plays', async ({ user }) => {
  dropPlays(p => p.userId === user.id); saveDb();
  return [200, { ok: true }];
}, true);

// compartilhar músicas com amigos
const shareOut = s => ({ ...s, unread: s.unread, from: pub(userById(s.from)), to: pub(userById(s.to)),
  replies: s.replies.map(r => ({ ...r, user: pub(userById(r.userId)) })) });
route('POST', '/api/shares', async ({ user, body }) => {
  const ref = cleanRef(body);
  const rating = body.rating == null ? null : Number(body.rating);
  if (!RATING_OK(rating)) fail(400, 'Nota inválida');
  const to = [...new Set((Array.isArray(body.to) ? body.to : []).slice(0, 20))].map(n => userByName(n)).filter(u => u && u.id !== user.id);
  if (!to.length) fail(400, 'Escolha pelo menos uma pessoa');
  const now = new Date().toISOString();
  for (const u of to) db.shares.push({ id: crypto.randomUUID(), from: user.id, to: u.id, ...ref, rating, message: String(body.message || '').slice(0, 2000), createdAt: now, unread: [u.id], replies: [] });
  saveDb();
  return [201, { sent: to.length }];
}, true);
route('GET', '/api/shares', async ({ user }) => {
  const sorted = db.shares.slice().sort((a, b) => (b.replies.at(-1)?.createdAt || b.createdAt).localeCompare(a.replies.at(-1)?.createdAt || a.createdAt));
  return [200, { inbox: sorted.filter(s => s.to === user.id).slice(0, 200).map(shareOut), sent: sorted.filter(s => s.from === user.id).slice(0, 200).map(shareOut) }];
}, true);
function getShare(id, user) {
  const s = db.shares.find(x => x.id === id);
  if (!s || (s.from !== user.id && s.to !== user.id)) fail(404, 'Mensagem não encontrada');
  return s;
}
route('POST', '/api/shares/([\\w-]+)/read', async ({ user, params }) => {
  const s = getShare(params[0], user);
  s.unread = s.unread.filter(id => id !== user.id); saveDb();
  return [200, { ok: true }];
}, true);
route('POST', '/api/shares/([\\w-]+)/replies', async ({ user, params, body }) => {
  const s = getShare(params[0], user);
  const text = String(body.text || '').trim().slice(0, 2000);
  if (!text) fail(400, 'Escreva uma resposta');
  s.replies.push({ userId: user.id, text, createdAt: new Date().toISOString() });
  s.unread = [s.from === user.id ? s.to : s.from];
  saveDb(); return [200, shareOut(s)];
}, true);

// membros
route('GET', '/api/users', async () => [200, db.users.map(u => ({
  ...pub(u), entries: db.entries.filter(e => e.userId === u.id).length,
  lists: listsOf(u.id).length, followers: db.follows.filter(f => f.following === u.id).length,
})).sort((a, b) => b.entries - a.entries)]);
route('GET', '/api/users/([a-z0-9_]+)', async ({ params, user }) => {
  const u = userByName(params[0]);
  if (!u) fail(404, 'Membro não encontrado');
  return [200, {
    user: pub(u),
    entries: db.entries.filter(e => e.userId === u.id),
    watchlist: db.watchlist.filter(w => w.userId === u.id),
    lists: listsSorted(listsOf(u.id)),
    followers: db.follows.filter(f => f.following === u.id).map(f => pub(userById(f.follower))),
    following: db.follows.filter(f => f.follower === u.id).map(f => pub(userById(f.following))),
    isFollowing: !!user && db.follows.some(f => f.follower === user.id && f.following === u.id),
  }];
});
route('POST', '/api/users/([a-z0-9_]+)/follow', async ({ params, user }) => {
  const u = userByName(params[0]);
  if (!u) fail(404, 'Membro não encontrado');
  if (u.id === user.id) fail(400, 'Você não pode seguir a si mesmo');
  if (!db.follows.some(f => f.follower === user.id && f.following === u.id)) { db.follows.push({ follower: user.id, following: u.id }); saveDb(); }
  return [200, { ok: true }];
}, true);
route('DELETE', '/api/users/([a-z0-9_]+)/follow', async ({ params, user }) => {
  const u = userByName(params[0]);
  db.follows = db.follows.filter(f => !(f.follower === user.id && f.following === u?.id)); saveDb();
  return [200, { ok: true }];
}, true);

// atividade de quem você segue
route('GET', '/api/feed', async ({ user }) => {
  const ids = new Set([user.id, ...db.follows.filter(f => f.follower === user.id).map(f => f.following)]);
  return [200, db.entries.filter(e => ids.has(e.userId)).sort(byDateDesc).slice(0, 40).map(withUser)];
}, true);
route('GET', '/api/recent', async () => [200, db.entries.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 24).map(withUser)]);

// comunidade de um item
route('GET', '/api/items/(track|album)/(\\d+)', async ({ params: [type, id] }) => {
  const es = db.entries.filter(e => e.type === type && e.itemId === id);
  // nota mais recente de cada pessoa
  const latest = new Map();
  es.slice().sort(byDateDesc).forEach(e => { if (e.rating != null && !latest.has(e.userId)) latest.set(e.userId, e.rating); });
  const ratings = [...latest.values()];
  return [200, {
    entries: es.sort(byDateDesc).map(withUser),
    average: ratings.length ? ratings.reduce((s, r) => s + r, 0) / ratings.length : null,
    raters: ratings.length,
    hist: Array.from({ length: 10 }, (_, i) => ratings.filter(r => r === (i + 1) / 2).length),
    listeners: new Set(es.map(e => e.userId)).size,
    likes: new Set(es.filter(e => e.liked).map(e => e.userId)).size,
    lists: listsSorted(db.lists.filter(l => l.items.some(i => i.type === type && i.itemId === id))),
  }];
});

// registros (diário)
route('POST', '/api/entries', async ({ user, body }) => {
  const e = { id: crypto.randomUUID(), userId: user.id, ...cleanEntry(body), createdAt: new Date().toISOString() };
  db.entries.push(e);
  db.watchlist = db.watchlist.filter(w => !(w.userId === user.id && w.type === e.type && w.itemId === e.itemId));
  saveDb(); return [201, e];
}, true);
route('PUT', '/api/entries/([\\w-]+)', async ({ user, body, params }) => {
  const e = db.entries.find(x => x.id === params[0]);
  if (!e) fail(404, 'Registro não encontrado');
  if (e.userId !== user.id) fail(403, 'Esse registro não é seu');
  Object.assign(e, cleanEntry(body), { updatedAt: new Date().toISOString() });
  saveDb(); return [200, e];
}, true);
route('DELETE', '/api/entries/([\\w-]+)', async ({ user, params }) => {
  const e = db.entries.find(x => x.id === params[0]);
  if (!e) fail(404, 'Registro não encontrado');
  if (e.userId !== user.id) fail(403, 'Esse registro não é seu');
  db.entries = db.entries.filter(x => x !== e); saveDb();
  return [200, { ok: true }];
}, true);

// quero ouvir
route('POST', '/api/watchlist', async ({ user, body }) => {
  const r = cleanRef(body);
  if (!db.watchlist.some(w => w.userId === user.id && w.type === r.type && w.itemId === r.itemId)) {
    db.watchlist.push({ ...r, userId: user.id, addedAt: new Date().toISOString() }); saveDb();
  }
  return [201, { ok: true }];
}, true);
route('DELETE', '/api/watchlist/(track|album)/(\\d+)', async ({ user, params: [type, id] }) => {
  db.watchlist = db.watchlist.filter(w => !(w.userId === user.id && w.type === type && w.itemId === id)); saveDb();
  return [200, { ok: true }];
}, true);

// listas
route('GET', '/api/lists', async ({ url }) => {
  const u = url.searchParams.get('user');
  const owner = u && userByName(u);
  return [200, listsSorted(owner ? listsOf(owner.id) : db.lists)];
});
// histórico de alterações de cada playlist (quem fez o quê e quando)
const refBrief = i => ({ type: i.type, itemId: i.itemId, item: i.item });
function logList(l, user, action, detail = {}) {
  l.history ||= [];
  l.history.push({ at: new Date().toISOString(), userId: user.id, action, ...detail });
  if (l.history.length > 300) l.history.splice(0, l.history.length - 300);
}
const listOut = l => ({ ...l, user: pub(userById(l.userId)), collaborators: collabs(l),
  items: l.items.map(i => i.addedBy ? { ...i, addedByUser: pub(userById(i.addedBy)) } : i),
  history: (l.history || []).slice(-100).reverse().map(h => ({ ...h, user: pub(userById(h.userId)), targetUser: h.target ? pub(userById(h.target)) : undefined })) });
route('GET', '/api/lists/([\\w-]+)', async ({ params }) => {
  const l = db.lists.find(x => x.id === params[0]);
  if (!l) fail(404, 'Playlist não encontrada');
  return [200, listOut(l)];
});
route('POST', '/api/lists', async ({ user, body }) => {
  const now = new Date().toISOString();
  const l = { id: crypto.randomUUID(), userId: user.id, collaborators: [], ...cleanList(body), createdAt: now, updatedAt: now };
  l.items.forEach(i => { i.addedBy ||= user.id; });
  logList(l, user, 'create', { name: l.name });
  if (l.items.length) logList(l, user, 'add', { items: l.items.map(refBrief) });
  db.lists.push(l); saveDb(); return [201, l];
}, true);
route('PUT', '/api/lists/([\\w-]+)', async ({ user, body, params }) => {
  const l = getList(params[0], user);
  const c = cleanList(body);
  c.items.forEach(i => { i.addedBy ||= user.id; });
  const key = i => i.type + ':' + i.itemId;
  const before = new Map(l.items.map(i => [key(i), i])), after = new Set(c.items.map(key));
  if (c.name !== l.name) logList(l, user, 'rename', { from: l.name, to: c.name });
  if (c.description !== (l.description || '')) logList(l, user, 'describe');
  if (c.ranked !== !!l.ranked) logList(l, user, 'ranked', { on: c.ranked });
  const added = c.items.filter(i => !before.has(key(i)));
  const removed = l.items.filter(i => !after.has(key(i)));
  if (added.length) logList(l, user, 'add', { items: added.map(refBrief) });
  if (removed.length) logList(l, user, 'remove', { items: removed.map(refBrief) });
  const kept = l.items.filter(i => after.has(key(i))).map(key), keptNew = c.items.filter(i => before.has(key(i))).map(key);
  if (kept.join() !== keptNew.join()) logList(l, user, 'reorder');
  Object.assign(l, c, { updatedAt: new Date().toISOString() });
  saveDb(); return [200, listOut(l)];
}, true);
route('DELETE', '/api/lists/([\\w-]+)', async ({ user, params }) => {
  const l = getList(params[0], user, true);
  db.lists = db.lists.filter(x => x !== l); saveDb();
  return [200, { ok: true }];
}, true);
// adiciona um item ou vários (ex.: todas as faixas de um álbum)
route('POST', '/api/lists/([\\w-]+)/items', async ({ user, body, params }) => {
  const l = getList(params[0], user);
  const refs = (Array.isArray(body.items) ? body.items : [body]).slice(0, 500).map(cleanRef);
  const fresh = [];
  for (const r of refs) {
    if (l.items.some(i => i.type === r.type && i.itemId === r.itemId)) continue;
    if (l.items.length >= 500) { if (fresh.length) break; fail(400, 'A playlist chegou ao limite de 500 faixas'); }
    l.items.push({ ...r, addedBy: user.id }); fresh.push(r);
  }
  const added = fresh.length;
  if (added) { logList(l, user, 'add', { items: fresh.map(refBrief) }); l.updatedAt = new Date().toISOString(); saveDb(); }
  return [200, { ...l, added }];
}, true);
route('POST', '/api/lists/([\\w-]+)/collaborators', async ({ user, body, params }) => {
  const l = getList(params[0], user, true);
  const u = userByName(String(body.username || '').replace(/^@/, '').trim());
  if (!u) fail(404, 'Não existe ninguém com esse usuário');
  if (u.id === l.userId) fail(400, 'Essa pessoa já é a dona da playlist');
  l.collaborators ||= [];
  if (!l.collaborators.includes(u.id)) { l.collaborators.push(u.id); logList(l, user, 'invite', { target: u.id }); saveDb(); }
  return [200, listOut(l)];
}, true);
// o dono remove alguém, ou a própria pessoa sai da playlist
route('DELETE', '/api/lists/([\\w-]+)/collaborators/([a-z0-9_]+)', async ({ user, params: [id, name] }) => {
  const l = db.lists.find(x => x.id === id);
  const u = userByName(name);
  if (!l || !u) fail(404, 'Não encontrado');
  if (user.id !== l.userId && user.id !== u.id) fail(403, 'Só quem criou a playlist pode remover pessoas');
  if ((l.collaborators || []).includes(u.id)) logList(l, user, user.id === u.id ? 'leave' : 'uninvite', { target: u.id });
  l.collaborators = (l.collaborators || []).filter(x => x !== u.id); saveDb();
  return [200, { ok: true }];
}, true);
route('DELETE', '/api/lists/([\\w-]+)/items/(track|album)/(\\d+)', async ({ user, params: [id, type, itemId] }) => {
  const l = getList(id, user);
  const gone = l.items.filter(i => i.type === type && i.itemId === itemId);
  if (gone.length) logList(l, user, 'remove', { items: gone.map(refBrief) });
  l.items = l.items.filter(i => !(i.type === type && i.itemId === itemId)); l.updatedAt = new Date().toISOString(); saveDb();
  return [200, l];
}, true);

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p.startsWith('/api/deezer/') && req.method === 'GET') {
    const sub = p.slice('/api/deezer'.length);
    if (!/^[\/\w:-]+$/.test(sub)) return send(res, 400, { error: { message: 'Caminho inválido' } });
    try { return send(res, 200, await deezer(sub + url.search)); }
    catch { return send(res, 502, { error: { message: 'Não foi possível falar com o Deezer' } }); }
  }
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = p.match(r.re);
    if (!m) continue;
    // proteção simples contra CSRF: escritas exigem um cabeçalho que só o app envia
    if (req.method !== 'GET' && req.headers['x-rotacao'] !== '1') fail(403, 'Requisição recusada');
    const user = currentUser(req);
    if (r.auth && !user) fail(401, 'Entre na sua conta para fazer isso');
    const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req, r.bodyLimit) : {};
    const [status, data, headers] = await r.fn({ req, res, url, user, body, params: m.slice(1) });
    return send(res, status, data, undefined, headers);
  }
  fail(404, 'Rota não encontrada');
}

// ---------- arquivos estáticos ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(res, url) {
  let file = path.normalize(path.join(PUB, decodeURIComponent(url.pathname)));
  if (!file.startsWith(PUB)) return send(res, 403, 'Proibido', 'text/plain');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUB, 'index.html');
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(res, url);
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    send(res, err.status || 500, { error: err instanceof HttpError ? err.message : 'Erro interno' });
  }
});

// carrega os dados e só então começa a atender
(async () => {
  db = await store.load();
  config = db.config ||= {};
  if (process.env.SPOTIFY_CLIENT_ID) config.spotifyClientId = process.env.SPOTIFY_CLIENT_ID;
  db.plays.forEach(queueEnrich);   // termina de identificar gêneros que ficaram pendentes
  server.listen(PORT, () => console.log(`Rotação rodando em http://127.0.0.1:${PORT} (dados: ${store.mode})`));
})().catch(err => { console.error('Não foi possível iniciar:', err.message); process.exit(1); });
