// Rotação — busca de vídeos no YouTube (API oficial, com chave gratuita do Google).
const API = 'https://www.googleapis.com/youtube/v3/';
const ID_OK = /^[\w-]{11}$/;

// tira o código do vídeo de um link (youtube.com, youtu.be, music.youtube.com, shorts…)
function videoIdFrom(text) {
  const s = String(text || '').trim();
  if (ID_OK.test(s)) return s;
  let u;
  try { u = new URL(/^https?:/i.test(s) ? s : 'https://' + s); } catch { return null; }
  const host = u.hostname.toLowerCase();
  let id = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') id = u.pathname.split('/')[1];
  else if (/^((www|m|music)\.)?youtube(-nocookie)?\.com$/.test(host)) {
    const [, kind, rest] = u.pathname.split('/');
    id = kind === 'watch' ? u.searchParams.get('v') : ['shorts', 'embed', 'live', 'v'].includes(kind) ? rest : null;
  }
  return id && ID_OK.test(id) ? id : null;
}

class YtError extends Error { constructor(msg, reason) { super(msg); this.reason = reason; } }
async function call(path, params, key) {
  const r = await fetch(API + path + '?' + new URLSearchParams(params), { headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = j.error?.errors?.[0]?.reason || j.error?.status || 'erro ' + r.status;
    throw new YtError(j.error?.message || 'O YouTube não respondeu', /quota|rateLimit|RESOURCE_EXHAUSTED/i.test(reason) ? 'quota' : reason);
  }
  return j;
}
// confere se a chave funciona (gasta 1 ponto dos 10 mil diários)
const testKey = key => call('videos', { part: 'id', id: 'jNQXAC9IVRw' }, key);

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const tight = s => norm(s).replace(/ /g, '');
const secs = iso => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };
const VERSIONS = ['karaoke', 'cover', 'instrumental', 'remix', 'ao vivo', 'live', 'slowed', 'sped up', 'nightcore', 'reaction', 'react', 'tutorial', '8d', 'teaser', 'trailer', 'shorts'];

// o canal é do próprio artista? (nome igual, "Fulano - Topic", "FulanoVEVO", "Fulano Oficial"…)
function isOfficial(channelTitle, track) {
  const names = [track.artist?.name, ...(track.contributors || []).map(c => c.name)].map(tight).filter(Boolean);
  const full = tight(channelTitle);
  const base = full.replace(/(canaloficial|officialchannel|officialartistchannel|vevo|topic|topico|oficial|official|music|musica|tv|channel)$/, '');
  return names.some(n => n === full || n === base);
}
const titleMatches = (v, track) => { const n = norm(track.title_short || track.title); return !!n && (' ' + norm(v.snippet.title) + ' ').includes(' ' + n + ' '); };
const otherVersion = (v, track) => VERSIONS.some(w => (' ' + norm(v.snippet.title) + ' ').includes(' ' + w + ' ') && !(' ' + norm(track.title) + ' ').includes(' ' + w + ' '));
const isRight = (v, track) => isOfficial(v.snippet.channelTitle, track) && titleMatches(v, track) && !otherVersion(v, track);

// Primeiro vem o canal do artista; depois, vídeos licenciados (gravadoras); por último, os outros.
function score(v, track) {
  const title = ' ' + norm(v.snippet.title) + ' ', artist = norm(track.artist?.name);
  let p = isRight(v, track) ? 20 : 0;
  if (titleMatches(v, track)) p += 4;
  if (artist && title.includes(' ' + artist + ' ')) p += 2;
  if (v.contentDetails?.licensedContent) p += 4;
  if (/ (oficial|official) /.test(title)) p += 1;
  if (/ (lyrics?|letra|legendado|traducao) /.test(title)) p -= 2;
  if (otherVersion(v, track)) p -= 8;
  const diff = Math.abs(secs(v.contentDetails?.duration) - (track.duration || 0));
  if (track.duration) p += diff <= 5 ? 3 : diff <= 20 ? 2 : diff <= 90 ? 0 : -3;
  return p;
}
async function searchVideos(q, key) {
  const found = await call('search', { part: 'id', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: '25', regionCode: 'BR', q }, key);
  const ids = (found.items || []).map(i => i.id?.videoId).filter(i => ID_OK.test(i || ''));
  if (!ids.length) return [];
  const full = await call('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') }, key);
  return (full.items || []).filter(v => v.status?.embeddable !== false && v.snippet.liveBroadcastContent !== 'live');
}
// acha o melhor vídeo para uma faixa do Deezer (ou null)
async function findVideo(track, key) {
  const artist = track.artist?.name || '';
  let list = await searchVideos((artist + ' ' + track.title).trim(), key);
  // nenhum do canal do artista: procura no canal "Topic", que o YouTube cria para as músicas oficiais
  if (artist && !list.some(v => isRight(v, track))) {
    try { list = list.concat(await searchVideos('"' + artist + ' - Topic" ' + (track.title_short || track.title), key)); }
    catch (err) { if (!list.length) throw err; }
  }
  const seen = new Set();
  const ranked = list.filter(v => titleMatches(v, track) && !seen.has(v.id) && seen.add(v.id)).map(v => ({ v, p: score(v, track) }))
    .filter(x => x.p >= 6).sort((x, y) => y.p - x.p);
  if (!ranked.length) return null;
  // os reservas entram se o principal não puder tocar fora do YouTube
  const { v } = ranked[0];
  return { videoId: v.id, title: v.snippet.title, channel: v.snippet.channelTitle, alts: ranked.slice(1, 5).map(x => x.v.id) };
}

// ---------- shows e apresentações ao vivo ----------
const LIVE = / (ao vivo|en vivo|live|show|shows|concert|concerto|tour|turne|festival|unplugged|acustico|acoustic|session|sessions|tiny desk|performance|performs|performing|rock in rio|lollapalooza|the town|glastonbury|coachella|dvd) /;
const NOT_LIVE = / (karaoke|cover|react|reaction|reacts|reacao|reagindo|tutorial|aula|playback|instrumental|lyrics?|letra|nightcore|slowed|sped up|8d|teaser|trailer|shorts|parodia|como tocar|drum cam|piano version) /;
function isLive(v, track) {
  const name = norm(track.title_short || track.title), artist = norm(track.artist?.name);
  const title = ' ' + norm(v.snippet.title) + ' ';
  if (!titleMatches(v, track) || / topic$/.test(norm(v.snippet.channelTitle))) return false;   // "Topic" é só o áudio
  if (!isOfficial(v.snippet.channelTitle, track) && !(artist && title.includes(' ' + artist + ' '))) return false;
  // tira o nome da música e do artista antes de procurar "live" e afins (ex.: a música "Live Forever")
  let rest = title.replace(' ' + name + ' ', '  ');
  if (artist) rest = rest.split(' ' + artist + ' ').join('  ');
  return LIVE.test(rest) && !NOT_LIVE.test(rest) && secs(v.contentDetails?.duration) >= 60;
}
async function findLive(track, key) {
  const q = (track.artist?.name || '') + ' ' + (track.title_short || track.title) + ' ao vivo live show';
  const points = v => (isOfficial(v.snippet.channelTitle, track) ? 10 : 0) + (v.contentDetails?.licensedContent ? 4 : 0) + (v.contentDetails?.definition === 'hd' ? 1 : 0);
  return (await searchVideos(q.trim(), key)).filter(v => isLive(v, track))
    .map((v, i) => ({ v, p: points(v) - i / 10 })).sort((a, b) => b.p - a.p).slice(0, 8)   // empate: a ordem do YouTube
    .map(({ v }) => ({ videoId: v.id, title: v.snippet.title, channel: v.snippet.channelTitle, secs: secs(v.contentDetails?.duration), official: isOfficial(v.snippet.channelTitle, track) }));
}

// confere um link colado (não precisa de chave): existe? pode tocar fora do YouTube?
async function checkVideo(videoId) {
  const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId), { signal: AbortSignal.timeout(10000) });
  if (r.status === 401 || r.status === 403) throw new YtError('O dono desse vídeo não deixa tocar fora do YouTube. Tente outro link.', 'blocked');
  if (r.status === 400 || r.status === 404) throw new YtError('Não achei esse vídeo no YouTube. Confira o link.', 'missing');
  if (!r.ok) throw new YtError('O YouTube não respondeu. Tente de novo daqui a pouco.', 'down');
  const j = await r.json();
  return { videoId, title: String(j.title || '').slice(0, 300), channel: String(j.author_name || '').slice(0, 200) };
}

module.exports = { videoIdFrom, findVideo, findLive, checkVideo, testKey, isOfficial, YtError };
