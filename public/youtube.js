// Rotação — player do YouTube (gratuito). O vídeo fica sempre visível enquanto toca, como o YouTube exige.
const YT_ = { queue: [], i: 0, run: 0, player: null, loading: null, track: null, video: null, hist: null, fails: 0 };
const ytBtn = id => `<button class="yt" data-action="ytplay" data-ids="${esc(id)}" title="Ouvir no YouTube" aria-label="Ouvir no YouTube">▶ YT</button>`;
const ytBigBtn = (ids, label) => ids.length ? `<button class="btn ytb" data-action="ytplay" data-ids="${esc(ids.join(','))}">▶ ${esc(label)}</button>` : '';
const ytSearchUrl = t => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(t ? `${t.artist?.name || ''} ${t.title}` : '');

function ytLoadApi() {
  if (window.YT?.Player) return Promise.resolve();
  return YT_.loading ||= new Promise((ok, no) => {
    const fail = () => { YT_.loading = null; no(new Error('Não consegui abrir o player do YouTube. Um bloqueador pode estar impedindo.')); };
    const timer = setTimeout(fail, 15000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); ok(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { clearTimeout(timer); fail(); };
    document.head.appendChild(s);
  });
}

// ---------- fila ----------
// fixed: um vídeo escolhido (show ao vivo), em vez do vídeo principal da música
async function ytPlay(ids, fixed = null) {
  YT_.fixed = fixed;
  YT_.queue = ids.slice(); YT_.fails = 0;
  audio.pause(); $('#player').hidden = true;
  try { SP.player?.pause()?.catch?.(() => {}); } catch {}
  await ytGo(0);
}
async function ytGo(i) {
  const run = ++YT_.run, id = YT_.queue[i];
  if (!id) return;
  ytHistEnd();
  YT_.i = i; YT_.track = YT_.video = null;
  try { YT_.player?.stopVideo?.(); } catch {}
  ytDraw(); ytMessage('Procurando o vídeo…');
  try {
    const [track, video] = await Promise.all([dz('/track/' + id), YT_.fixed ? { ...YT_.fixed } : api('GET', '/api/youtube/' + id)]);
    if (run !== YT_.run) return;
    YT_.track = track; YT_.video = video;
    ytDraw();
    if (!video.videoId) return ytMissing();
    await ytLoadApi();
    if (run !== YT_.run) return;
    ytStart(video.videoId);
  } catch (err) { if (run === YT_.run) { ytDraw(); ytMessage(esc(err.message)); } }
}
// sem vídeo: numa fila, pula para a próxima; sozinha, oferece colar o link
function ytMissing() {
  const v = YT_.video, last = YT_.i >= YT_.queue.length - 1;
  if (!last && v.reason === 'notfound' && YT_.fails++ < 10) { toast(`Sem vídeo para “${YT_.track.title}”, pulando`); return ytGo(YT_.i + 1); }
  const why = { nokey: 'A busca automática ainda não foi ligada.', quota: 'O limite de buscas de hoje acabou.', notfound: 'Não achei um vídeo para esta música.', error: 'A busca do YouTube não respondeu.' }[v.reason] || 'Sem vídeo.';
  ytMessage(`${why} Cole um link abaixo ou <a href="${esc(ytSearchUrl(YT_.track))}" target="_blank" rel="noopener"><b>procure no YouTube ↗</b></a>`);
  $('#ytEdit').hidden = false;
}
function ytStart(videoId) {
  ytMessage('');
  const t = YT_.track;
  YT_.hist = { itemId: String(t.id), name: t.title, artist: t.artist?.name, cover: t.album?.cover_medium, isrc: t.isrc, acc: 0, since: 0, start: null };
  if (YT_.player?.loadVideoById) return YT_.player.loadVideoById(videoId);
  $('#ytFrame').innerHTML = '<div id="ytTarget"></div>';
  YT_.player = new YT.Player('ytTarget', {
    videoId, width: '100%', height: '100%',
    playerVars: { autoplay: 1, playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onReady: e => e.target.playVideo(),
      onStateChange: e => ytOnState(e.data),
      onError: e => ytOnError(e.data),
    },
  });
}
function ytOnState(s) {
  const h = YT_.hist;
  if (h?.since) { h.acc += Date.now() - h.since; h.since = 0; }
  if (s === 1) {
    YT_.fails = 0;
    audio.pause();
    try { SP.player?.pause()?.catch?.(() => {}); } catch {}
    if (h) { h.since = Date.now(); h.start ||= new Date().toISOString(); }
  }
  if (s === 0) {                       // acabou
    ytHistEnd();
    if (YT_.i < YT_.queue.length - 1) ytGo(YT_.i + 1);
    else if (YT_.track) YT_.hist = { itemId: String(YT_.track.id), name: YT_.track.title, artist: YT_.track.artist?.name, cover: YT_.track.album?.cover_medium, isrc: YT_.track.isrc, acc: 0, since: 0, start: null };
  }
}
function ytOnError() {
  if (!YT_.video?.videoId) return;
  const alt = YT_.video.alts?.shift();
  if (alt) { YT_.video.videoId = alt; YT_.video.channel = ''; ytDraw(); return ytStart(alt); }   // tenta o vídeo reserva
  if (YT_.i < YT_.queue.length - 1 && YT_.fails++ < 10) { toast('Esse vídeo não toca aqui, pulando'); ytGo(YT_.i + 1); return; }
  ytMessage(`Esse vídeo não pode tocar fora do YouTube. <a href="https://www.youtube.com/watch?v=${esc(YT_.video.videoId)}" target="_blank" rel="noopener"><b>Abrir no YouTube ↗</b></a>${YT_.fixed ? '' : ' ou cole outro link abaixo.'}`);
  $('#ytEdit').hidden = !!YT_.fixed;
}

// ---------- histórico: conta depois de 30 segundos tocando ----------
function ytHistEnd(leaving = false) {
  const h = YT_.hist; YT_.hist = null;
  if (!h) return;
  if (h.since) h.acc += Date.now() - h.since;
  if (!state.me || h.acc < 30000) return;
  fetch('/api/plays', {
    method: 'POST', keepalive: leaving, headers: { 'Content-Type': 'application/json', 'X-Rotacao': '1' },
    body: JSON.stringify({ source: 'youtube', itemId: h.itemId, isrc: h.isrc, name: h.name, artist: h.artist, cover: h.cover, ms: h.acc, playedAt: h.start }),
  }).catch(() => {});
}
window.addEventListener('pagehide', () => ytHistEnd(true));

// ---------- janela do player ----------
function ytClose() {
  YT_.run++;
  ytHistEnd();
  try { YT_.player?.destroy?.(); } catch {}
  Object.assign(YT_, { player: null, track: null, video: null, queue: [] });
  $('#ytFrame').innerHTML = '';
  $('#ytBox').hidden = true;
  document.body.classList.remove('yt-open');
}
function ytPause() { try { YT_.player?.pauseVideo?.(); } catch {} }
function ytMessage(html) { const m = $('#ytMsg'); m.innerHTML = html; m.hidden = !html; }
function ytDraw() {
  const t = YT_.track, n = YT_.queue.length;
  $('#ytBox').hidden = false;
  document.body.classList.add('yt-open');
  $('#ytTitle').innerHTML = t ? `<a href="#/track/${t.id}"><strong>${esc(t.title)}</strong></a><span>${esc(t.artist?.name)}${n > 1 ? ` · ${YT_.i + 1} de ${n}` : ''}${YT_.video?.channel ? ` · canal: ${esc(YT_.video.channel)}` : ''}</span>` : '<strong>YouTube</strong>';
  $('#ytPrev').hidden = $('#ytNext').hidden = n < 2;
  $('#ytPrev').disabled = YT_.i === 0;
  $('#ytNext').disabled = YT_.i >= n - 1;
  $('#ytEdit').hidden = true;
  $('#ytSwap').hidden = !!YT_.fixed;
  $('#ytForm').reset();
  $('#ytAuto').hidden = !YT_.video?.manual;
}
document.getElementById('ytPrev').onclick = () => ytGo(YT_.i - 1);
document.getElementById('ytNext').onclick = () => ytGo(YT_.i + 1);
document.getElementById('ytClose').onclick = ytClose;
document.getElementById('ytSwap').onclick = () => { if (YT_.track) $('#ytEdit').hidden = !$('#ytEdit').hidden; };
document.getElementById('ytRate').onclick = () => {
  if (!YT_.track || !requireLogin()) return;
  remember('track', String(YT_.track.id), trackItem(YT_.track));
  openLog('track', String(YT_.track.id));
};
document.getElementById('ytForm').onsubmit = async e => {
  e.preventDefault();
  const i = YT_.i, id = YT_.queue[i];
  try {
    await api('PUT', '/api/youtube/' + id, { url: e.target.url.value });
    toast('Vídeo salvo para todo mundo');
    if (YT_.queue[i] === id) ytGo(i);
  } catch (err) { toast(err.message); }
};
document.getElementById('ytAuto').onclick = async () => {
  const i = YT_.i, id = YT_.queue[i];
  try { await api('DELETE', '/api/youtube/' + id); if (YT_.queue[i] === id) ytGo(i); } catch (err) { toast(err.message); }
};

// ---------- shows ao vivo ----------
const liveSection = (t, title) => section(title, `<div class="live" data-live="${t.id}" data-q="${esc(`${t.artist?.name || ''} ${t.title_short || t.title} ao vivo`)}"></div>`);
const liveLists = {};
function liveDraw(el, r) {
  const more = `<a class="muted" href="https://www.youtube.com/results?search_query=${encodeURIComponent(el.dataset.q)}" target="_blank" rel="noopener">procurar no YouTube ↗</a>`;
  const id = el.dataset.live;
  if (r.list?.length) {
    liveLists[id] = r.list;
    el.innerHTML = `<div class="live-grid">${r.list.map((v, i) => `<button class="lv" data-action="ytliveplay" data-id="${id}" data-n="${i}">
      <span class="lv-img"><img loading="lazy" src="https://i.ytimg.com/vi/${esc(v.videoId)}/mqdefault.jpg" alt=""><i>▶</i><em>${fmtMs(v.secs * 1000)}</em></span>
      <b>${esc(v.title)}</b><small>${esc(v.channel)}${v.official ? ' <span class="badge">oficial</span>' : ''}</small></button>`).join('')}</div>`;
  } else if (r.list) el.innerHTML = `<p class="muted">Não achei apresentações ao vivo desta música. ${more}</p>`;
  else if (r.reason) el.innerHTML = `<p class="muted">${{ nokey: 'A busca do YouTube ainda não foi ligada.', quota: 'O limite de buscas de hoje acabou. Tente amanhã.' }[r.reason] || 'O YouTube não respondeu.'} ${more}</p>`;
  else el.innerHTML = `<button class="btn ghost" data-action="ytlive" data-id="${id}">🎤 Ver shows ao vivo</button>`;
}
// ao abrir a página: mostra os shows já encontrados, ou o botão para procurar
function liveInit() {
  document.querySelectorAll('[data-live]').forEach(async el => {
    try { liveDraw(el, await api('GET', `/api/youtube/${el.dataset.live}/live`)); } catch { liveDraw(el, { list: null }); }
  });
}
async function liveSearch(btn) {
  const el = btn.closest('[data-live]');
  btn.disabled = true; btn.textContent = 'Procurando shows…';
  try { liveDraw(el, await api('GET', `/api/youtube/${el.dataset.live}/live?buscar=1`)); }
  catch (err) { liveDraw(el, { list: null }); toast(err.message); }
}
