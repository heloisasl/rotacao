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

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const secs = iso => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };
const VERSIONS = ['karaoke', 'cover', 'instrumental', 'remix', 'ao vivo', 'live', 'slowed', 'sped up', 'nightcore', 'reaction', 'tutorial', '8d'];

// dá pontos para cada vídeo: título, canal do artista e duração parecida
function score(v, track) {
  const title = ` ${norm(v.snippet.title)} `, channel = norm(v.snippet.channelTitle);
  const name = norm(track.title_short || track.title), full = ` ${norm(track.title)} `, artist = norm(track.artist?.name);
  let p = 0;
  if (name && title.includes(` ${name} `)) p += 4;
  if (artist && channel.includes(artist)) p += 3;
  else if (artist && title.includes(` ${artist} `)) p += 2;
  const diff = Math.abs(secs(v.contentDetails?.duration) - (track.duration || 0));
  if (track.duration) p += diff <= 5 ? 4 : diff <= 20 ? 2 : diff <= 60 ? 0 : -3;
  for (const w of VERSIONS) if (title.includes(` ${w} `) && !full.includes(` ${w} `)) p -= 4;
  return p;
}
// acha o melhor vídeo para uma faixa do Deezer (ou null)
async function findVideo(track, key) {
  const q = `${track.artist?.name || ''} ${track.title}`.trim();
  const found = await call('search', { part: 'id', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: '8', regionCode: 'BR', q }, key);
  const ids = (found.items || []).map(i => i.id?.videoId).filter(i => ID_OK.test(i || ''));
  if (!ids.length) return null;
  const full = await call('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') }, key);
  const ranked = (full.items || []).filter(v => v.status?.embeddable !== false && v.snippet.liveBroadcastContent !== 'live')
    .map(v => ({ v, p: score(v, track) })).filter(x => x.p >= 3).sort((a, b) => b.p - a.p);
  // os reservas entram se o principal não puder tocar fora do YouTube
  return ranked.length ? { videoId: ranked[0].v.id, title: ranked[0].v.snippet.title, alts: ranked.slice(1, 4).map(x => x.v.id) } : null;
}

// confere um link colado (não precisa de chave): existe? pode tocar fora do YouTube?
async function checkVideo(videoId) {
  const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId), { signal: AbortSignal.timeout(10000) });
  if (r.status === 401 || r.status === 403) throw new YtError('O dono desse vídeo não deixa tocar fora do YouTube. Tente outro link.', 'blocked');
  if (r.status === 400 || r.status === 404) throw new YtError('Não achei esse vídeo no YouTube. Confira o link.', 'missing');
  if (!r.ok) throw new YtError('O YouTube não respondeu. Tente de novo daqui a pouco.', 'down');
  return { videoId, title: String((await r.json()).title || '').slice(0, 300) };
}

module.exports = { videoIdFrom, findVideo, checkVideo, testKey, score, YtError };
