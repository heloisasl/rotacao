// Rotação — interface (SPA sem framework)
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const state = { me: null, mine: { entries: [], watchlist: [], lists: [], following: new Set() } };
const itemCache = {};               // "tipo:id" -> dados resumidos do item
const key = (type, id) => type + ':' + id;
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

// ---------- API ----------
async function dz(path) {
  const r = await fetch('/api/deezer' + path);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'Erro na API de música');
  return j;
}
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Rotacao': '1' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Erro ao salvar');
  return j;
}
async function refresh() {
  state.me = await api('GET', '/api/me');
  if (state.me) {
    const p = await api('GET', '/api/users/' + state.me.username);
    state.mine = { entries: p.entries, watchlist: p.watchlist, lists: p.lists, following: new Set(p.following.map(u => u.username)), followers: new Set(p.followers.map(u => u.username)) };
  } else state.mine = { entries: [], watchlist: [], lists: [], following: new Set(), followers: new Set() };
  spOnUserChange();
  renderAccount();
}
function requireLogin() {
  if (state.me) return true;
  sessionStorage.setItem('next', location.hash);
  toast('Entre na sua conta para continuar');
  location.hash = '#/entrar';
  return false;
}

// ---------- helpers ----------
const byDateDesc = (a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt);
const entriesFor = (type, id, list = state.mine.entries) => list.filter(e => e.type === type && e.itemId === String(id)).sort(byDateDesc);
const latestRating = (type, id, list) => entriesFor(type, id, list).find(e => e.rating != null)?.rating ?? null;
const isLiked = (type, id, list) => entriesFor(type, id, list).some(e => e.liked);
const inWatch = (type, id) => state.mine.watchlist.some(w => w.type === type && w.itemId === String(id));
const isMe = u => state.me && u && u.username === state.me.username;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const fmtN = v => String(v).replace('.', ',');
const dur = s => s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
const durLong = s => s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}min` : `${Math.round(s / 60)} min`;
const fmtDate = d => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${+dd} de ${MESES[+m - 1]} de ${y}`; };
const year = d => (d || '').slice(0, 4);
const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;

function trackItem(t) {
  return { title: t.title, artist: t.artist?.name, artistId: t.artist?.id, cover: t.album?.cover_medium, albumId: t.album?.id, albumTitle: t.album?.title };
}
function albumItem(a, artist) {
  const ar = a.artist || artist;
  return { title: a.title, artist: ar?.name, artistId: ar?.id, cover: a.cover_medium };
}
function remember(type, id, item) { itemCache[key(type, id)] = item; return item; }

// ---------- componentes ----------
function avatar(u, size = 24) {
  if (!u || !size) return '';
  let h = 0; for (const c of u.username) h = (h * 31 + c.charCodeAt(0)) % 360;
  const letter = `<span class="av" style="width:${size}px;height:${size}px;font-size:${size * .45}px;background:hsl(${h},50%,58%)">${esc((u.name || u.username)[0].toUpperCase())}</span>`;
  // foto do Spotify; se ela não carregar (link expirado), volta para a inicial
  if (u.photo) return `<img class="av" src="${esc(u.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" style="width:${size}px;height:${size}px" data-fallback="${esc(letter)}" onerror="this.outerHTML=this.dataset.fallback">`;
  return letter;
}
function userLink(u, size = 20) {
  return u ? `<a class="ulink" href="#/u/${u.username}">${avatar(u, size)}<span>${esc(u.name)}</span></a>` : '';
}
function starsHTML(v, cls = '') {
  if (v == null) return '';
  return `<span class="stars ${cls}" title="${fmtN(v)} de 5"><span class="stars-fill" style="width:${v / 5 * 100}%"></span></span>`;
}
// ov: {rating, liked} para mostrar a nota de outra pessoa; senão mostra a sua
function card(type, id, item, ov, badge) {
  remember(type, id, item);
  const r = ov ? ov.rating : latestRating(type, id), liked = ov ? ov.liked : isLiked(type, id);
  return `<a class="card" href="#/${type}/${id}">
    <div class="cover">${badge != null ? `<span class="rank-n">${badge}</span>` : ''}${spReady() ? `<button class="cplay" data-action="spplay" data-type="${type}" data-id="${id}" title="Ouvir completo">▶</button>` : ''}<img loading="lazy" src="${esc(item.cover)}" alt=""></div>
    <div class="card-t" title="${esc(item.title)}">${esc(item.title)}</div>
    <div class="card-s">${esc(item.artist)}${type === 'track' ? ' · faixa' : ''}</div>
    ${r != null || liked ? `<div class="card-r">${starsHTML(r, 'sm')}${liked ? '<span class="heart on">♥</span>' : ''}</div>` : ''}
  </a>`;
}
// card de atividade: capa + quem registrou
function activityCard(e) {
  remember(e.type, e.itemId, e.item);
  return `<div class="card">
    <a class="cover" href="#/${e.type}/${e.itemId}"><img loading="lazy" src="${esc(e.item.cover)}" alt=""></a>
    <a class="card-t" href="#/${e.type}/${e.itemId}" title="${esc(e.item.title)}">${esc(e.item.title)}</a>
    <div class="card-u">${userLink(e.user, 18)}</div>
    <div class="card-r">${starsHTML(e.rating, 'sm')}${e.liked ? '<span class="heart on">♥</span>' : ''}${e.review ? '<span class="muted" title="Tem resenha">≡</span>' : ''}</div>
  </div>`;
}
function artistCard(a) {
  return `<a class="card round" href="#/artist/${a.id}">
    <div class="cover"><img loading="lazy" src="${esc(a.picture_medium)}" alt=""></div>
    <div class="card-t">${esc(a.name)}</div>
    ${a.nb_fan ? `<div class="card-s">${a.nb_fan.toLocaleString('pt-BR')} fãs</div>` : ''}
  </a>`;
}
function listCard(l) {
  const covers = l.covers.length ? l.covers : [null];
  return `<a class="lcard" href="#/list/${l.id}">
    <div class="stack">${covers.map((c, i) => `<img src="${esc(c || '')}" style="z-index:${10 - i}" alt="">`).join('')}</div>
    <div class="l-t">${esc(l.name)}</div>
    <div class="l-s">${avatar(l.user, 16)}${(l.collaborators || []).map(u => avatar(u, 16)).join('')} ${esc(l.user?.name)}${l.collaborators?.length ? ` + ${l.collaborators.length}` : ''} · ${plural(l.count, 'faixa', 'faixas')}${l.ranked ? ' · ranking' : ''}</div>
  </a>`;
}
function trackRow(t, i, opts = {}) {
  const item = remember('track', t.id, trackItem(t));
  const r = latestRating('track', t.id);
  return `<div class="trow">
    <span class="tn">${i != null ? i + 1 : ''}</span>
    ${t.preview || spReady() ? `<button class="play" data-action="play" data-id="${t.id}" data-preview="${esc(t.preview || '')}" data-title="${esc(t.title)}" data-artist="${esc(item.artist)}" data-cover="${esc(item.cover)}" title="${spReady() ? 'Ouvir completa (Spotify)' : 'Ouvir prévia'}">▶</button>` : '<span class="play off"></span>'}
    ${opts.cover ? `<img class="tcov" src="${esc(t.album?.cover_small)}" alt="">` : '<span></span>'}
    <a class="tt" href="#/track/${t.id}">${esc(t.title)}</a>
    ${opts.artist ? `<a class="ta" href="#/artist/${t.artist?.id}">${esc(t.artist?.name)}</a>` : '<span></span>'}
    <span class="tr">${starsHTML(r, 'sm')}${isLiked('track', t.id) ? ' <span class="heart on">♥</span>' : ''}${ytBtn(t.id)}</span>
    <span class="td">${dur(t.duration)}</span>
  </div>`;
}
// opts: day (mostra só o dia), user (mostra autor), noItem (esconde capa/título)
function entryHTML(e, opts = {}) {
  const it = e.item || {};
  const own = state.me && e.userId === state.me.id;
  return `<div class="entry ${opts.noItem ? 'noitem' : ''}">
    ${opts.noItem ? avatar(e.user, 40) : `<a href="#/${e.type}/${e.itemId}"><img src="${esc(it.cover)}" alt=""></a>`}
    <div>
      ${opts.noItem ? `<div class="e-t">${userLink(e.user, 0)}</div>` : `<a class="e-t" href="#/${e.type}/${e.itemId}">${esc(it.title)}</a>
      <div class="e-s">${e.type === 'album' ? 'Álbum' : 'Faixa'} · ${esc(it.artist)}${opts.user ? ` · por ${userLink(e.user, 16)}` : ''}</div>`}
      <div class="e-r">
        ${opts.day ? `<span class="day">${+e.date.slice(8)}</span>` : `<span>${fmtDate(e.date)}</span>`}
        ${starsHTML(e.rating, 'sm')}
        ${e.liked ? '<span class="heart on">♥</span>' : ''}
        ${e.relisten ? '<span title="Ouviu de novo">↻ de novo</span>' : ''}
      </div>
      ${e.review ? `<div class="review">${esc(e.review)}</div>` : ''}
    </div>
    <div class="acts">${own ? `
      <button class="linkbtn" data-action="edit" data-id="${e.id}">editar</button>
      <button class="linkbtn" data-action="delete" data-id="${e.id}">excluir</button>` : ''}
    </div>
  </div>`;
}
function actionPanel(type, id) {
  const r = latestRating(type, id), es = entriesFor(type, id), w = inWatch(type, id);
  return `<div class="panel">
    <div class="mine">
      ${!state.me ? '<span class="muted">Entre para avaliar</span>' : r != null ? starsHTML(r) : '<span class="muted">Você ainda não avaliou</span>'}
      ${isLiked(type, id) ? ' <span class="heart on" style="font-size:22px">♥</span>' : ''}
      ${es.length ? `<small>${plural(es.length, 'registro seu', 'registros seus')} · último em ${fmtDate(es[0].date)}</small>` : ''}
    </div>
    <button class="btn" data-action="log" data-type="${type}" data-id="${id}">＋ ${es.length ? 'Registrar de novo' : 'Avaliar / registrar'}</button>
    <button class="btn ghost ${w ? 'on' : ''}" data-action="watch" data-type="${type}" data-id="${id}">${w ? '✓ Na sua lista "Quero ouvir"' : '⏱ Quero ouvir'}</button>
    <button class="btn ghost" data-action="addlist" data-type="${type}" data-id="${id}">☰ Adicionar a uma playlist</button>
    <button class="btn ghost" data-action="share" data-type="${type}" data-id="${id}">✉ Enviar para amigo</button>
  </div>`;
}
function community(c) {
  if (!c.entries.length && !c.lists.length) return section('Comunidade', '<p class="muted">Ninguém registrou isto ainda. Seja a primeira pessoa!</p>');
  const max = Math.max(...c.hist, 1);
  const withText = c.entries.filter(e => e.review);
  const others = c.entries.filter(e => !e.review).slice(0, 30);
  return `
    ${section('Comunidade', `<div class="comm">
      <div class="comm-avg"><b>${c.average != null ? fmtN(c.average.toFixed(1)) : '–'}</b>${starsHTML(c.average != null ? Math.round(c.average * 2) / 2 : null)}
        <span>${plural(c.raters, 'nota', 'notas')} · ${plural(c.listeners, 'ouvinte', 'ouvintes')} · ${c.likes} ♥</span></div>
      <div class="hist mini">${c.hist.map((n, i) => `<div class="bar" style="height:${n / max * 100}%" title="${plural(n, 'pessoa', 'pessoas')} com ${fmtN((i + 1) / 2)} ★"></div>`).join('')}</div>
    </div>`)}
    ${withText.length ? section('Resenhas', `<div class="entries">${withText.map(e => entryHTML(e, { noItem: true })).join('')}</div>`) : ''}
    ${others.length ? section('Também ouviram', `<div class="entries compact">${others.map(e => entryHTML(e, { noItem: true })).join('')}</div>`) : ''}
    ${c.lists.length ? section('Aparece nas playlists', `<div class="lgrid">${c.lists.map(listCard).join('')}</div>`) : ''}
  `;
}
function spHint() {
  if (!state.me || SP.status === 'loading') return '';
  if (SP.status === 'error') return `<a class="muted sp-hint" href="#/spotify">Spotify: ${esc(SP.error)}</a>`;
  return `<a class="muted sp-hint" href="#/spotify">🎧 Conecte seu Spotify para ouvir completo aqui</a>`;
}
function section(title, body, link) {
  return `<h2 class="sec"><span>${title}</span>${link || ''}</h2>${body}`;
}

// ---------- páginas: música ----------
async function home() {
  const [albums, tracks, genres, lists, feed] = await Promise.all([
    dz('/chart/0/albums?limit=12'), dz('/chart/0/tracks?limit=10'), dz('/genre'), api('GET', '/api/lists'),
    state.me ? api('GET', '/api/feed') : api('GET', '/api/recent'),
  ]);
  const hero = state.me
    ? `<section class="hero"><h1>Oi, ${esc(state.me.name)}!</h1><p>O que você anda ouvindo? Busque um álbum ou faixa para registrar.</p></section>`
    : `<section class="hero"><h1>Seu diário de músicas.</h1><p>Registre o que você ouve, dê notas de meia a cinco estrelas, escreva resenhas, monte playlists com amigos e acompanhe o que seus amigos estão ouvindo.</p>
       <p style="margin-top:16px"><a class="btn" href="#/entrar">Criar conta grátis</a></p></section>`;
  const onlyMe = state.me && state.mine.following.size === 0;
  return `
    ${hero}
    ${await spRecentSection()}
    ${await forYouTeaser()}
    ${feed.length ? section(state.me ? 'Atividade sua e de quem você segue' : 'Atividade recente da comunidade',
      `<div class="grid">${feed.slice(0, 12).map(activityCard).join('')}</div>${onlyMe ? '<p class="muted">Siga outras pessoas em <a href="#/members"><b>Membros</b></a> para ver o que elas ouvem aqui.</p>' : ''}`) : ''}
    ${section('Álbuns em alta', `<div class="grid">${albums.data.map(a => card('album', a.id, albumItem(a))).join('')}</div>`)}
    ${lists.length ? section('Playlists recentes', `<div class="lgrid">${lists.slice(0, 3).map(listCard).join('')}</div>`, '<a href="#/lists">todas →</a>') : ''}
    ${section('Faixas em alta', `<div class="tracks">${tracks.data.map((t, i) => trackRow(t, i, { cover: true, artist: true })).join('')}</div>`)}
    ${section('Explore por gênero', `<div class="chips">${genres.data.filter(g => g.id).map(g => `<a class="chip" href="#/genre/${g.id}">${esc(g.name)}</a>`).join('')}</div>`, '<a href="#/genres">todos →</a>')}
  `;
}

async function search(q) {
  $('#searchInput').value = q;
  const e = encodeURIComponent(q);
  const [al, tr, ar] = await Promise.all([dz(`/search/album?q=${e}&limit=12`), dz(`/search/track?q=${e}&limit=15`), dz(`/search/artist?q=${e}&limit=6`)]);
  if (!al.data.length && !tr.data.length && !ar.data.length) return `<div class="empty">Nada encontrado para “${esc(q)}”.</div>`;
  const top = tr.data[0];
  return { after: liveInit, html: `
    <section class="hero"><h1>Resultados para “${esc(q)}”</h1></section>
    ${ar.data.length ? section('Artistas', `<div class="grid">${ar.data.map(artistCard).join('')}</div>`) : ''}
    ${al.data.length ? section('Álbuns', `<div class="grid">${al.data.map(a => card('album', a.id, albumItem(a))).join('')}</div>`) : ''}
    ${tr.data.length ? section('Faixas', `<div class="tracks">${tr.data.map(t => trackRow(t, null, { cover: true, artist: true })).join('')}</div>`) : ''}
    ${top ? liveSection(top, `Ao vivo: ${esc(top.title_short || top.title)} · ${esc(top.artist?.name)}`) : ''}
  ` };
}

async function albumPage(id) {
  const [a, c] = await Promise.all([dz('/album/' + id), api('GET', `/api/items/album/${id}`)]);
  remember('album', id, albumItem(a));
  const tracks = a.tracks?.data || [];
  const rated = tracks.map(t => latestRating('track', t.id)).filter(r => r != null);
  const avgTracks = rated.length ? (rated.reduce((s, r) => s + r, 0) / rated.length) : null;
  return `
    <div class="item-head">
      <img class="art" src="${esc(a.cover_xl || a.cover_big)}" alt="">
      <div>
        <div class="kind">${a.record_type === 'single' ? 'Single' : a.record_type === 'ep' ? 'EP' : 'Álbum'}</div>
        <h1>${esc(a.title)}</h1>
        <div class="by">de <a href="#/artist/${a.artist.id}">${esc(a.artist.name)}</a></div>
        <div class="meta">
          ${a.release_date ? `<span>${year(a.release_date)}</span>` : ''}
          <span>${plural(a.nb_tracks, 'faixa', 'faixas')}</span>
          ${a.duration ? `<span>${durLong(a.duration)}</span>` : ''}
          ${a.label ? `<span>${esc(a.label)}</span>` : ''}
        </div>
        ${a.genres?.data?.length ? `<div class="chips">${a.genres.data.map(g => `<a class="chip" href="#/genre/${g.id}">${esc(g.name)}</a>`).join('')}</div>` : ''}
        <p style="margin-top:14px">${spReady() ? `<button class="btn sp" data-action="spplay" data-type="album" data-id="${id}">▶ Ouvir o álbum completo</button>` : spHint()}</p>
        <p>${ytBigBtn(tracks.map(t => t.id), 'Ouvir o álbum no YouTube')}</p>
        ${avgTracks != null ? `<p class="muted" style="margin-top:14px">Média das suas notas nas faixas: ${starsHTML(Math.round(avgTracks * 2) / 2, 'sm')} ${fmtN(avgTracks.toFixed(1))} (${rated.length}/${tracks.length} avaliadas)</p>` : ''}
      </div>
      ${actionPanel('album', id)}
    </div>
    ${section('Faixas', `<div class="tracks">${tracks.map((t, i) => { t.album = t.album || a; return trackRow(t, i, { artist: t.artist?.id !== a.artist.id }); }).join('')}</div>`)}
    ${community(c)}
  `;
}

async function trackPage(id) {
  const [t, c] = await Promise.all([dz('/track/' + id), api('GET', `/api/items/track/${id}`)]);
  const item = remember('track', id, trackItem(t));
  return { after: liveInit, html: `
    <div class="item-head">
      <img class="art" src="${esc(t.album?.cover_xl || t.album?.cover_big)}" alt="">
      <div>
        <div class="kind">Faixa</div>
        <h1>${esc(t.title)}</h1>
        <div class="by">de <a href="#/artist/${t.artist.id}">${esc(t.artist.name)}</a></div>
        <div class="meta">
          ${t.album ? `<span>do álbum <a href="#/album/${t.album.id}"><b>${esc(t.album.title)}</b></a></span>` : ''}
          ${t.release_date ? `<span>${year(t.release_date)}</span>` : ''}
          <span>${dur(t.duration)}</span>
          ${t.bpm ? `<span>${Math.round(t.bpm)} BPM</span>` : ''}
          ${t.explicit_lyrics ? '<span>Explícita</span>' : ''}
        </div>
        ${spReady() ? `<button class="btn sp" data-action="spplay" data-type="track" data-id="${id}">▶ Ouvir completa</button>` : ''}
        ${t.preview && !spReady() ? `<button class="btn ghost" data-action="play" data-preview="${esc(t.preview)}" data-title="${esc(t.title)}" data-artist="${esc(item.artist)}" data-cover="${esc(item.cover)}">▶ Ouvir prévia (30s)</button>` : ''}
        ${ytBigBtn([id], 'Ouvir no YouTube')}
        ${spHint()}
      </div>
      ${actionPanel('track', id)}
    </div>
    ${liveSection(t, 'Ao vivo')}
    ${community(c)}
  ` };
}

async function artistPage(id) {
  const [a, top, albums] = await Promise.all([dz('/artist/' + id), dz(`/artist/${id}/top?limit=10`), dz(`/artist/${id}/albums?limit=60`)]);
  const ids = new Set(albums.data.map(x => String(x.id)));
  const logged = state.mine.entries.filter(e => e.item?.artistId === String(id) || (e.type === 'album' && ids.has(e.itemId)));
  const rated = logged.filter(e => e.rating != null);
  const avg = rated.length ? rated.reduce((s, e) => s + e.rating, 0) / rated.length : null;
  const groups = { album: 'Álbuns', ep: 'EPs', single: 'Singles', compile: 'Coletâneas' };
  const byType = {};
  albums.data.forEach(x => (byType[x.record_type] ||= []).push(x));
  return `
    <div class="item-head" style="grid-template-columns:220px 1fr">
      <img class="art round" src="${esc(a.picture_xl || a.picture_big)}" alt="">
      <div>
        <div class="kind">Artista</div>
        <h1>${esc(a.name)}</h1>
        <div class="meta">
          <span>${(a.nb_fan || 0).toLocaleString('pt-BR')} fãs</span>
          <span>${plural(a.nb_album || 0, 'lançamento', 'lançamentos')}</span>
          ${logged.length ? `<span>você registrou ${plural(logged.length, 'vez', 'vezes')}</span>` : ''}
          ${avg != null ? `<span>sua média: ${fmtN(avg.toFixed(1))} ★</span>` : ''}
        </div>
      </div>
    </div>
    ${section('Mais ouvidas', `<div class="tracks">${top.data.map((t, i) => trackRow(t, i, { cover: true })).join('')}</div>`)}
    ${Object.entries(groups).filter(([k]) => byType[k]).map(([k, label]) =>
      section(label, `<div class="grid">${byType[k].map(x => card('album', x.id, albumItem(x, a))).join('')}</div>`)).join('')}
  `;
}

async function genresPage() {
  const g = await dz('/genre');
  return `
    <section class="hero"><h1>Gêneros</h1><p>Escolha um gênero para ver os álbuns, faixas e artistas em alta.</p></section>
    <div class="genres" style="margin-top:24px">${g.data.filter(x => x.id).map(x =>
      `<a class="genre" href="#/genre/${x.id}"><img loading="lazy" src="${esc(x.picture_medium)}" alt=""><span>${esc(x.name)}</span></a>`).join('')}</div>
  `;
}

async function genrePage(id) {
  const [g, albums, tracks, artists] = await Promise.all([
    dz('/genre/' + id), dz(`/chart/${id}/albums?limit=18`).catch(() => ({ data: [] })),
    dz(`/chart/${id}/tracks?limit=15`).catch(() => ({ data: [] })), dz(`/genre/${id}/artists?limit=12`).catch(() => ({ data: [] })),
  ]);
  return `
    <section class="hero"><div class="kind">Gênero</div><h1>${esc(g.name)}</h1></section>
    ${albums.data.length ? section('Álbuns em alta', `<div class="grid">${albums.data.map(a => card('album', a.id, albumItem(a))).join('')}</div>`) : ''}
    ${tracks.data.length ? section('Faixas em alta', `<div class="tracks">${tracks.data.map((t, i) => trackRow(t, i, { cover: true, artist: true })).join('')}</div>`) : ''}
    ${artists.data.length ? section('Artistas', `<div class="grid">${artists.data.map(artistCard).join('')}</div>`) : ''}
  `;
}

// ---------- páginas: pessoas ----------
async function loginPage() {
  if (state.me) { location.hash = '#/'; return ''; }
  return {
    html: `
    <section class="hero"><h1>Entrar no Rotação</h1></section>
    <div class="two auth">
      <form class="panel" id="loginForm">
        <h3>Já tenho conta</h3>
        <label>Usuário<input name="username" autocomplete="username" required></label>
        <label>Senha<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn">Entrar</button>
      </form>
      <form class="panel" id="registerForm">
        <h3>Criar conta</h3>
        <label>Seu nome<input name="name" maxlength="60" required></label>
        <label>Usuário <small class="muted">(3 a 20 letras, números ou _)</small><input name="username" pattern="[A-Za-z0-9_]{3,20}" autocomplete="username" required></label>
        <label>Senha <small class="muted">(mínimo 6 caracteres)</small><input name="password" type="password" minlength="6" autocomplete="new-password" required></label>
        <button class="btn">Criar conta</button>
      </form>
    </div>`,
    after() {
      const go = async (url, f) => {
        try {
          await api('POST', url, Object.fromEntries(new FormData(f)));
          await refresh();
          toast(`Bem-vindo(a), ${state.me.name}!`);
          location.hash = sessionStorage.getItem('next') || '#/';
          sessionStorage.removeItem('next');
        } catch (err) { toast(err.message); }
      };
      $('#loginForm').onsubmit = e => { e.preventDefault(); go('/api/auth/login', e.target); };
      $('#registerForm').onsubmit = e => { e.preventDefault(); go('/api/auth/register', e.target); };
    },
  };
}

async function membersPage() {
  const users = await api('GET', '/api/users');
  return {
    html: `
    <section class="hero"><h1>Membros</h1><p>${plural(users.length, 'pessoa', 'pessoas')} no Rotação.</p></section>
    ${state.me ? `<form class="panel addfriend" id="addFriend">
      <label>Adicionar pessoa pelo usuário<div class="row"><input name="u" placeholder="@usuario" autocomplete="off" required style="flex:1"><button class="btn">Seguir</button></div></label>
      <small class="muted">Quando vocês dois se seguem, aparecem como <b>amigos</b>.</small>
    </form>` : ''}
    <input id="memberFilter" class="filter" type="search" placeholder="Filtrar por nome ou usuário…">
    <div class="members" id="memberList">${users.map(u => `
      <div class="member" data-q="${esc((u.name + ' ' + u.username).toLowerCase())}">
        <a href="#/u/${u.username}">${avatar(u, 48)}</a>
        <div><a class="e-t" href="#/u/${u.username}">${esc(u.name)}</a> <span class="muted">@${esc(u.username)}</span> ${friendBadge(u)}
          <div class="muted" style="font-size:13px">${plural(u.entries, 'registro', 'registros')} · ${plural(u.lists, 'playlist', 'playlists')} · ${plural(u.followers, 'seguidor', 'seguidores')}</div></div>
        ${followBtn(u)}
      </div>`).join('')}</div>`,
    after() {
      $('#memberFilter').oninput = e => {
        const q = e.target.value.trim().toLowerCase().replace(/^@/, '');
        document.querySelectorAll('#memberList .member').forEach(m => { m.hidden = q && !m.dataset.q.includes(q); });
      };
      $('#addFriend')?.addEventListener('submit', async e => {
        e.preventDefault();
        const n = e.target.u.value.trim().replace(/^@/, '').toLowerCase();
        if (n === state.me.username) return toast('Esse é você!');
        try {
          await api('POST', `/api/users/${encodeURIComponent(n)}/follow`);
          toast(`Agora você segue @${n}`); e.target.reset(); await rerender();
        } catch (err) { toast(/não encontrado|Rota/i.test(err.message) ? `Não existe ninguém com o usuário @${n}` : err.message); }
      });
    },
  };
}
const isFriend = u => state.mine.following.has(u.username) && state.mine.followers.has(u.username);
function friendBadge(u) {
  if (!state.me || isMe(u)) return '';
  if (isFriend(u)) return '<span class="badge friend">amigos</span>';
  if (state.mine.followers.has(u.username)) return '<span class="badge">segue você</span>';
  return '';
}
function followBtn(u) {
  if (!state.me || isMe(u)) return '<span></span>';
  const on = state.mine.following.has(u.username);
  return `<button class="btn sm ghost ${on ? 'on' : ''}" data-action="follow" data-user="${u.username}">${on ? '✓ Seguindo' : state.mine.followers.has(u.username) ? 'Seguir de volta' : 'Seguir'}</button>`;
}

const TABS = [['', 'Perfil'], ['diario', 'Diário'], ['escuta', 'Escuta'], ['listas', 'Playlists'], ['quero-ouvir', 'Quero ouvir'], ['rede', 'Rede']];
async function userPage(name, tab = '') {
  const d = await api('GET', '/api/users/' + name);
  const u = d.user, own = isMe(u);
  let body, after;
  if (tab === 'diario') body = diary(d.entries);
  else if (tab === 'escuta') ({ html: body, after } = await listeningTab(u, own));
  else if (tab === 'listas') body = `${own ? '<p><a class="btn" href="#/lists/new">＋ Nova playlist</a></p>' : ''}
    ${d.lists.length ? `<div class="lgrid">${d.lists.map(listCard).join('')}</div>` : '<div class="empty">Nenhuma playlist ainda.</div>'}`;
  else if (tab === 'quero-ouvir') {
    const ws = d.watchlist.slice().reverse();
    body = ws.length ? `<div class="grid">${ws.map(w => card(w.type, w.itemId, w.item)).join('')}</div>` : `<div class="empty">${own ? 'Use o botão “Quero ouvir” em qualquer álbum ou faixa.' : 'Nada salvo por aqui.'}</div>`;
  } else if (tab === 'rede') {
    const row = x => `<div class="member">${avatar(x, 36)}<div>${userLink(x, 0)} ${friendBadge(x)}</div>${followBtn(x)}</div>`;
    body = `<div class="two">
      <div>${section(`Seguindo (${d.following.length})`, `<div class="members">${d.following.map(row).join('') || '<p class="muted">Ninguém ainda.</p>'}</div>`)}</div>
      <div>${section(`Seguidores (${d.followers.length})`, `<div class="members">${d.followers.map(row).join('') || '<p class="muted">Ninguém ainda.</p>'}</div>`)}</div>
    </div>`;
  } else body = stats(d.entries, own);
  return {
    html: `
    <div class="uhead">
      ${avatar(u, 84)}
      <div>
        <h1>${esc(u.name)} ${friendBadge(u)}</h1>
        <div class="muted">@${esc(u.username)} · desde ${MESES[+u.createdAt.slice(5, 7) - 1]} de ${year(u.createdAt)}</div>
        ${u.bio ? `<p class="bio">${esc(u.bio)}</p>` : ''}
      </div>
      <div class="ucounts">
        <a href="#/u/${u.username}/diario"><b>${d.entries.length}</b>registros</a>
        <a href="#/u/${u.username}/listas"><b>${d.lists.length}</b>playlists</a>
        <a href="#/u/${u.username}/rede"><b>${d.followers.length}</b>seguidores</a>
        <a href="#/u/${u.username}/rede"><b>${d.following.length}</b>seguindo</a>
      </div>
      <div>${own ? '<button class="btn sm ghost" data-action="editprofile">Editar perfil</button>' : followBtn(u)}</div>
    </div>
    <nav class="tabs">${TABS.map(([k, l]) => `<a class="${k === tab ? 'on' : ''}" href="#/u/${u.username}${k ? '/' + k : ''}">${l}</a>`).join('')}</nav>
    ${body}`,
    after,
  };
}

function diary(entries) {
  const es = entries.slice().sort(byDateDesc);
  if (!es.length) return '<div class="empty">Diário vazio. Busque um álbum ou faixa e clique em “Avaliar / registrar”.</div>';
  let html = '', cur = '';
  for (const e of es) {
    const m = e.date.slice(0, 7);
    if (m !== cur) { if (cur) html += '</div>'; cur = m; html += `<div class="month">${MESES[+m.slice(5) - 1]} ${m.slice(0, 4)}</div><div class="entries">`; }
    html += entryHTML(e, { day: true });
  }
  return html + '</div>';
}

function stats(es, own) {
  if (!es.length) return `<div class="empty">${own ? 'Suas estatísticas aparecem aqui depois do primeiro registro.' : 'Ainda sem registros.'}</div>`;
  const sorted = es.slice().sort(byDateDesc);
  const latest = new Map(), ratingOf = new Map();
  sorted.forEach(e => { const k = key(e.type, e.itemId); if (!latest.has(k)) latest.set(k, e); if (e.rating != null && !ratingOf.has(k)) ratingOf.set(k, e.rating); });
  const ratings = [...ratingOf.values()];
  const avg = ratings.length ? ratings.reduce((s, r) => s + r, 0) / ratings.length : null;
  const albums = [...latest.keys()].filter(k => k.startsWith('album:')).length;
  const thisYear = es.filter(e => year(e.date) === String(new Date().getFullYear())).length;
  const ov = e => ({ rating: latestRating(e.type, e.itemId, es), liked: isLiked(e.type, e.itemId, es) });
  const liked = [...latest.values()].filter(e => isLiked(e.type, e.itemId, es));
  const hist = Array.from({ length: 10 }, (_, i) => ratings.filter(r => r === (i + 1) / 2).length);
  const max = Math.max(...hist, 1);
  const artists = {};
  es.forEach(e => { const n = e.item?.artist; if (n) (artists[n] ||= { n: 0, id: e.item.artistId }).n++; });
  const topArtists = Object.entries(artists).sort((a, b) => b[1].n - a[1].n).slice(0, 8);
  const best = [...ratingOf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => latest.get(k));
  return `
    <div class="stats">
      <div class="stat"><b>${albums}</b><span>álbuns ouvidos</span></div>
      <div class="stat"><b>${latest.size - albums}</b><span>faixas ouvidas</span></div>
      <div class="stat"><b>${thisYear}</b><span>registros em ${new Date().getFullYear()}</span></div>
      <div class="stat"><b>${avg != null ? fmtN(avg.toFixed(2)) : '–'}</b><span>nota média</span></div>
      <div class="stat"><b>${liked.length}</b><span>curtidas ♥</span></div>
    </div>
    <div class="two">
      <div>${section('Distribuição das notas', `
        <div class="hist">${hist.map((n, i) => `<div class="bar" style="height:${n / max * 100}%" title="${plural(n, 'item', 'itens')} com ${fmtN((i + 1) / 2)} ★"></div>`).join('')}</div>
        <div class="hist-l">${hist.map((_, i) => `<span>${fmtN((i + 1) / 2)}</span>`).join('')}</div>`)}</div>
      <div>${section('Artistas mais registrados', `<div class="rank">${topArtists.map(([n, v]) => `<a href="#/artist/${v.id}">${esc(n)}</a><span class="n">${v.n}</span>`).join('')}</div>`)}</div>
    </div>
    ${section('Atividade recente', `<div class="grid">${sorted.slice(0, 6).map(e => card(e.type, e.itemId, e.item, { rating: e.rating, liked: e.liked })).join('')}</div>`)}
    ${best.length ? section('Notas mais altas', `<div class="grid">${best.map(e => card(e.type, e.itemId, e.item, ov(e))).join('')}</div>`) : ''}
    ${liked.length ? section('Favoritos ♥', `<div class="grid">${liked.map(e => card(e.type, e.itemId, e.item, ov(e))).join('')}</div>`) : ''}
  `;
}

// ---------- páginas: playlists ----------
const canEditList = l => !!state.me && (isMe(l.user) || (l.collaborators || []).some(isMe));
async function listsPage() {
  const lists = await api('GET', '/api/lists');
  return `
    <section class="hero"><h1>Playlists</h1><p>Playlists da comunidade. Crie as suas e convide amigos para montar junto.</p>
      <p style="margin-top:16px"><a class="btn" href="#/lists/new">＋ Nova playlist</a></p></section>
    ${lists.length ? `<div class="lgrid" style="margin-top:24px">${lists.map(listCard).join('')}</div>` : '<div class="empty">Ninguém criou uma playlist ainda.</div>'}
  `;
}

// faixas de um álbum do Deezer no formato de item de playlist
async function albumTrackRefs(albumId) {
  const a = await dz('/album/' + albumId);
  return (a.tracks?.data || []).map(t => { t.album = t.album || a; return { type: 'track', itemId: String(t.id), item: remember('track', t.id, trackItem(t)) }; });
}

// histórico de alterações da playlist
function histLine(h, l, edit) {
  const who = h.user ? userLink(h.user, 18) : 'alguém';
  const tgt = h.targetUser ? '@' + esc(h.targetUser.username) : h.targetName ? '@' + esc(h.targetName) + ' (conta excluída)' : 'alguém';
  const inList = new Set(l.items.map(i => i.type + ':' + i.itemId));
  const names = (items, back) => items.slice(0, 8).map(i => {
    const t = `<a href="#/${i.type}/${i.itemId}">${esc(i.item?.title || '?')}</a> <span class="muted">· ${esc(i.item?.artist || '')}</span>`;
    return back && edit && !inList.has(i.type + ':' + i.itemId)
      ? `<li>${t} <button class="linkbtn" data-restore="${i.type}:${i.itemId}">↩ colocar de volta</button></li>` : `<li>${t}</li>`;
  }).join('') + (items.length > 8 ? `<li class="muted">e mais ${items.length - 8}</li>` : '');
  const what = {
    create: () => `criou a playlist “${esc(h.name || '')}”`,
    rename: () => `mudou o nome de “${esc(h.from)}” para “${esc(h.to)}”`,
    describe: () => 'mudou a descrição',
    ranked: () => h.on ? 'transformou em ranking numerado' : 'tirou a numeração de ranking',
    add: () => `adicionou ${plural(h.items.length, 'item', 'itens')}<ul>${names(h.items)}</ul>`,
    remove: () => `removeu ${plural(h.items.length, 'item', 'itens')}<ul>${names(h.items, true)}</ul>`,
    reorder: () => 'mudou a ordem das faixas',
    invite: () => `convidou ${tgt}`,
    uninvite: () => `tirou ${tgt} da playlist`,
    leave: () => 'saiu da playlist',
  }[h.action];
  const when = new Date(h.at);
  return `<div class="hline"><span class="muted hwhen" title="${when.toLocaleString('pt-BR')}">${when.toLocaleString('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span><div>${who} ${what ? what() : esc(h.action)}</div></div>`;
}

async function listPage(id) {
  const l = await api('GET', '/api/lists/' + id);
  const own = isMe(l.user), edit = canEditList(l);
  const collab = (l.collaborators || []).some(isMe);
  const trackIds = l.items.filter(i => i.type === 'track').map(i => i.itemId);
  const team = [l.user, ...(l.collaborators || [])];
  return {
    html: `
    <section class="hero">
      <div class="kind">${team.length > 1 ? 'Playlist colaborativa' : 'Playlist'}${l.ranked ? ' · ranking' : ''} · ${plural(l.items.length, 'faixa', 'faixas')}</div>
      <h1>${esc(l.name)}</h1>
      <div class="by">${team.length > 1 ? 'feita por ' + team.map(u => userLink(u, 22)).join(', ') : 'por ' + userLink(l.user, 22)} · atualizada em ${fmtDate(l.updatedAt.slice(0, 10))}</div>
      ${l.description ? `<p class="bio">${esc(l.description)}</p>` : ''}
      <p class="row" style="margin-top:14px">
        ${spReady() && trackIds.length ? '<button class="btn sp" id="playAll">▶ Tocar playlist</button>' : trackIds.length && state.me ? spHint() : ''}
        ${ytBigBtn(trackIds, 'Tocar no YouTube')}
        ${edit ? `<a class="btn sm ghost" href="#/list/${l.id}/edit">Editar playlist</a>` : ''}
        ${collab ? '<button class="btn sm ghost" id="leaveList">Sair da playlist</button>' : ''}
      </p>
    </section>
    ${own ? `<div class="panel collab">
      <b>Montar junto</b>
      <div class="muted" style="font-size:13px">Quem você convidar pode adicionar, remover e reordenar faixas.</div>
      <div class="chips">${(l.collaborators || []).map(u => `<span class="chip">${avatar(u, 18)} @${esc(u.username)} <button class="linkbtn" data-rmcollab="${u.username}" title="Remover">✕</button></span>`).join('') || '<span class="muted">Ninguém convidado ainda.</span>'}</div>
      <form class="row" id="inviteForm"><input name="u" placeholder="@usuario do amigo" required style="flex:1"><button class="btn sm">Convidar</button></form>
    </div>` : ''}
    ${l.items.length ? `<div class="tracks plist">${l.items.map((i, n) => {
      remember(i.type, i.itemId, i.item);
      const by = team.length > 1 && i.addedByUser ? `<span class="added" title="adicionada por ${esc(i.addedByUser.name)}">${avatar(i.addedByUser, 18)}</span>` : '<span></span>';
      return `<div class="trow">
        <span class="tn">${n + 1}</span>
        ${spReady() ? `<button class="play" data-action="spplay" data-type="${i.type}" data-id="${i.itemId}" title="Ouvir">▶</button>` : '<span></span>'}
        <img class="tcov" src="${esc(i.item.cover)}" alt="">
        <a class="tt" href="#/${i.type}/${i.itemId}">${esc(i.item.title)}${i.type === 'album' ? ' <small class="muted">(álbum)</small>' : ''}</a>
        <a class="ta" href="#/artist/${i.item.artistId}">${esc(i.item.artist)}</a>
        <span class="tr">${starsHTML(latestRating(i.type, i.itemId), 'sm')}${i.type === 'track' ? ytBtn(i.itemId) : ''}</span>
        ${by}
      </div>`;
    }).join('')}</div>`
      : `<div class="empty">Playlist vazia.${edit ? ' Clique em “Editar playlist” ou use “Adicionar a uma playlist” em qualquer faixa ou álbum.' : ''}</div>`}
    ${(l.history || []).length ? `<details class="panel lhist"><summary><b>Histórico de alterações</b> <span class="muted">(${l.history.length}${l.history.length >= 100 ? '+' : ''})</span></summary>
      ${l.history.map(h => histLine(h, l, edit)).join('')}</details>` : ''}`,
    after() {
      $('#playAll')?.addEventListener('click', async () => { try { await spPlayMany(trackIds); } catch (err) { toast(err.message); } });
      $('#leaveList')?.addEventListener('click', async () => {
        if (!confirm('Sair desta playlist? Você não poderá mais editá-la.')) return;
        await api('DELETE', `/api/lists/${id}/collaborators/${state.me.username}`); await refresh(); toast('Você saiu da playlist'); router(true);
      });
      $('#inviteForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        try { await api('POST', `/api/lists/${id}/collaborators`, { username: e.target.u.value }); toast('Convidado!'); router(true); }
        catch (err) { toast(err.message); }
      });
      document.querySelectorAll('[data-restore]').forEach(b => b.onclick = async () => {
        const [type, itemId] = b.dataset.restore.split(':');
        const h = l.history.find(x => x.items?.some(i => i.type === type && i.itemId === itemId));
        const ref = h.items.find(i => i.type === type && i.itemId === itemId);
        try { await api('POST', `/api/lists/${id}/items`, { items: [ref] }); toast('Voltou para a playlist'); router(true); }
        catch (err) { toast(err.message); }
      });
      document.querySelectorAll('[data-rmcollab]').forEach(b => b.onclick = async () => {
        await api('DELETE', `/api/lists/${id}/collaborators/${b.dataset.rmcollab}`); toast('Removido'); router(true);
      });
    },
  };
}

async function listEditor(id) {
  if (!requireLogin()) return '';
  const l = id ? await api('GET', '/api/lists/' + id) : { name: '', description: '', ranked: false, items: [], user: state.me, collaborators: [] };
  if (id && !canEditList(l)) return '<div class="error">Você não participa desta playlist.</div>';
  const own = isMe(l.user);
  const items = l.items.slice();
  return {
    html: `
    <section class="hero"><h1>${id ? 'Editar playlist' : 'Nova playlist'}</h1>${!own ? `<p>Playlist de ${userLink(l.user, 20)}: você está editando como colaborador(a).</p>` : ''}</section>
    <form id="listForm" class="editor">
      <div class="panel">
        <label>Nome<input name="name" value="${esc(l.name)}" maxlength="120" required placeholder="Ex.: Pra ouvir na estrada"></label>
        <label>Descrição<textarea name="description" placeholder="Qual é a vibe desta playlist?">${esc(l.description)}</textarea></label>
        <label class="inline"><input type="checkbox" name="ranked" ${l.ranked ? 'checked' : ''}> Numerada como ranking</label>
        ${!id ? '<small class="muted">Depois de salvar, você pode convidar amigos para montar junto.</small>' : ''}
      </div>
      <div class="panel">
        <label>Adicionar músicas<input id="addSearch" type="search" placeholder="Busque uma música ou um álbum (o álbum entra com todas as faixas)…" autocomplete="off"></label>
        <div id="addResults" class="addres"></div>
      </div>
      <h2 class="sec"><span>Faixas (<span id="itemCount">0</span>)</span></h2>
      <div id="items" class="eitems"></div>
      <div class="foot">
        ${id && own ? '<button type="button" class="btn danger" id="delList">Excluir playlist</button>' : ''}
        <a class="btn ghost" href="${id ? '#/list/' + id : '#/lists'}">Cancelar</a>
        <button class="btn">Salvar playlist</button>
      </div>
    </form>`,
    after() {
      const box = $('#items'), form = $('#listForm');
      const draw = () => {
        $('#itemCount').textContent = items.length;
        box.innerHTML = items.length ? items.map((i, n) => `<div class="eitem">
          <span class="tn">${n + 1}</span><img src="${esc(i.item.cover)}" alt="">
          <div><b>${esc(i.item.title)}</b><div class="muted">${i.type === 'album' ? 'Álbum · ' : ''}${esc(i.item.artist)}</div></div>
          <span class="eacts"><button type="button" class="linkbtn" data-mv="${n}" data-d="-1" ${n === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="linkbtn" data-mv="${n}" data-d="1" ${n === items.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="linkbtn" data-rm="${n}">remover</button></span></div>`).join('') : '<p class="muted">Busque acima para adicionar músicas.</p>';
      };
      box.onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.rm != null) items.splice(+b.dataset.rm, 1);
        if (b.dataset.mv != null) { const n = +b.dataset.mv, m = n + +b.dataset.d; [items[n], items[m]] = [items[m], items[n]]; }
        draw();
      };
      let results = [], timer;
      $('#addSearch').oninput = e => {
        clearTimeout(timer);
        const q = e.target.value.trim();
        if (q.length < 2) { $('#addResults').innerHTML = ''; return; }
        timer = setTimeout(async () => {
          const qq = encodeURIComponent(q);
          const [tr, al] = await Promise.all([dz(`/search/track?q=${qq}&limit=6`), dz(`/search/album?q=${qq}&limit=3`)]);
          results = [...tr.data.map(t => ({ type: 'track', itemId: String(t.id), item: trackItem(t) })), ...al.data.map(a => ({ type: 'album', itemId: String(a.id), item: albumItem(a), n: a.nb_tracks }))];
          $('#addResults').innerHTML = results.map((r, n) => `<button type="button" class="eitem add" data-add="${n}">
            <img src="${esc(r.item.cover)}" alt=""><div><b>${esc(r.item.title)}</b><div class="muted">${r.type === 'album' ? `Álbum inteiro${r.n ? ` (${r.n} faixas)` : ''}` : 'Faixa'} · ${esc(r.item.artist)}</div></div><span>＋</span></button>`).join('') || '<p class="muted">Nada encontrado.</p>';
        }, 300);
      };
      $('#addResults').onclick = async e => {
        const b = e.target.closest('[data-add]'); if (!b) return;
        const r = results[+b.dataset.add];
        const add = r.type === 'album' ? await albumTrackRefs(r.itemId) : [r];
        const fresh = add.filter(x => !items.some(i => i.type === x.type && i.itemId === x.itemId));
        if (!fresh.length) return toast('Já está na playlist');
        items.push(...fresh); draw(); b.classList.add('done');
        if (r.type === 'album') toast(`${plural(fresh.length, 'faixa adicionada', 'faixas adicionadas')}`);
      };
      form.onsubmit = async e => {
        e.preventDefault();
        const body = { name: form.name.value, description: form.description.value, ranked: form.ranked.checked, items };
        try {
          const saved = id ? await api('PUT', '/api/lists/' + id, body) : await api('POST', '/api/lists', body);
          await refresh(); toast('Playlist salva'); location.hash = '#/list/' + saved.id;
        } catch (err) { toast(err.message); }
      };
      $('#delList')?.addEventListener('click', async () => {
        if (!confirm('Excluir esta playlist? Isso não pode ser desfeito.')) return;
        await api('DELETE', '/api/lists/' + id); await refresh(); toast('Playlist excluída'); location.hash = '#/u/' + state.me.username + '/listas';
      });
      draw();
    },
  };
}

// ---------- modais ----------
function showModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="modal" role="dialog">${html}</div>`;
  m.hidden = false;
  m.onclick = e => { if (e.target === m || e.target.closest('[data-close]')) closeModal(); };
  return m;
}
function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }

function starInput(value, onChange) {
  const el = document.createElement('div');
  el.className = 'star-input';
  el.innerHTML = `<span class="stars big"><span class="stars-fill"></span></span><span class="val"></span><button type="button" class="linkbtn">limpar</button>`;
  const s = el.querySelector('.stars'), f = el.querySelector('.stars-fill'), lab = el.querySelector('.val');
  let cur = value;
  const paint = v => { f.style.width = (v || 0) / 5 * 100 + '%'; lab.textContent = v ? fmtN(v) + ' de 5' : 'sem nota'; };
  const at = e => { const r = s.getBoundingClientRect(); return Math.min(5, Math.max(0.5, Math.ceil((e.clientX - r.left) / r.width * 10) / 2)); };
  s.onmousemove = e => paint(at(e));
  s.onmouseleave = () => paint(cur);
  s.onclick = e => { cur = at(e); paint(cur); onChange(cur); };
  el.querySelector('button').onclick = () => { cur = null; paint(cur); onChange(null); };
  paint(cur);
  return el;
}

function openLog(type, id, entry) {
  const item = entry?.item || itemCache[key(type, id)];
  if (!item) return;
  let rating = entry?.rating ?? null, liked = entry?.liked ?? isLiked(type, id);
  const hadBefore = entriesFor(type, id).length > 0;
  const m = showModal(`
    <img class="art" src="${esc(item.cover)}" alt="">
    <form>
      <div>
        <div class="kind">${entry ? 'Editar registro' : 'Novo registro'} · ${type === 'album' ? 'Álbum' : 'Faixa'}</div>
        <h3>${esc(item.title)}</h3><div class="muted">${esc(item.artist)}</div>
      </div>
      <div class="row">
        <label>Ouvido em <input type="date" name="date" value="${entry?.date || today()}" max="${today()}" required></label>
        <label class="inline"><input type="checkbox" name="relisten" ${(entry ? entry.relisten : hadBefore) ? 'checked' : ''}> Já tinha ouvido antes</label>
      </div>
      <div class="row"><div id="starSlot"></div><button type="button" class="heart-t ${liked ? 'on' : ''}" title="Curtir">♥</button></div>
      <label>Resenha (opcional)<textarea name="review" placeholder="O que você achou?">${esc(entry?.review || '')}</textarea></label>
      <div class="foot">
        <button type="button" class="btn ghost" data-close>Cancelar</button>
        <button type="submit" class="btn">Salvar</button>
      </div>
    </form>`);
  $('#starSlot', m).replaceWith(starInput(rating, v => rating = v));
  const hb = $('.heart-t', m);
  hb.onclick = () => { liked = !liked; hb.classList.toggle('on', liked); };
  $('form', m).onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const body = { type, itemId: id, item, rating, liked, relisten: f.relisten.checked, review: f.review.value.trim(), date: f.date.value };
    try {
      if (entry) await api('PUT', '/api/entries/' + entry.id, body); else await api('POST', '/api/entries', body);
      closeModal(); toast('Registro salvo'); await rerender();
    } catch (err) { toast(err.message); }
  };
  $('textarea', m).focus();
}

async function openListPicker(type, id) {
  const item = itemCache[key(type, id)];
  const full = await Promise.all(state.mine.lists.map(l => api('GET', '/api/lists/' + l.id)));
  const isAlbum = type === 'album';
  let refs = isAlbum ? null : [{ type, itemId: String(id), item }];
  const getRefs = async () => refs ||= await albumTrackRefs(id);
  const has = l => !isAlbum && l.items.some(i => i.type === type && i.itemId === String(id));
  const m = showModal(`
    <img class="art" src="${esc(item.cover)}" alt="">
    <div class="picker">
      <div><div class="kind">Adicionar a uma playlist${isAlbum ? ' · todas as faixas do álbum' : ''}</div><h3>${esc(item.title)}</h3><div class="muted">${esc(item.artist)}</div></div>
      <div class="plists">${full.map(l => `<div class="prow"><div><b>${esc(l.name)}</b> <span class="muted">${plural(l.items.length, 'faixa', 'faixas')}${(l.collaborators || []).length ? ' · colaborativa' : ''}</span></div>
        <button class="btn sm ${has(l) ? 'ghost on' : 'ghost'}" data-list="${l.id}" data-has="${has(l) ? 1 : 0}">${has(l) ? '✓ Na playlist' : '＋ Adicionar'}</button></div>`).join('') || '<p class="muted">Você ainda não tem playlists.</p>'}</div>
      <form class="row" id="newListForm"><input name="name" placeholder="Nome de uma nova playlist" maxlength="120" required style="flex:1"><button class="btn sm">Criar com ${isAlbum ? 'o álbum' : 'esta faixa'}</button></form>
      <div class="foot"><button type="button" class="btn ghost" data-close>Fechar</button></div>
    </div>`);
  $('.plists', m).onclick = async e => {
    const b = e.target.closest('[data-list]'); if (!b) return;
    try {
      if (b.dataset.has === '1') { await api('DELETE', `/api/lists/${b.dataset.list}/items/${type}/${id}`); b.dataset.has = '0'; b.classList.remove('on'); b.textContent = '＋ Adicionar'; toast('Removida da playlist'); }
      else {
        const r = await api('POST', `/api/lists/${b.dataset.list}/items`, { items: await getRefs() });
        b.dataset.has = isAlbum ? '0' : '1'; if (!isAlbum) { b.classList.add('on'); b.textContent = '✓ Na playlist'; }
        toast(r.added ? (isAlbum ? `${plural(r.added, 'faixa adicionada', 'faixas adicionadas')}` : 'Adicionada à playlist') : 'Já estava na playlist');
      }
      await refresh();
    } catch (err) { toast(err.message); }
  };
  $('#newListForm', m).onsubmit = async e => {
    e.preventDefault();
    try {
      const l = await api('POST', '/api/lists', { name: e.target.name.value, items: await getRefs() });
      await refresh(); closeModal(); toast('Playlist criada'); location.hash = '#/list/' + l.id;
    } catch (err) { toast(err.message); }
  };
}

function openProfileEditor() {
  const m = showModal(`
    <div style="grid-column:1/-1"><form>
      <div class="kind">Editar perfil</div>
      <div class="row photo-row">${avatar(state.me, 56)}
        ${SP.token ? '<button type="button" class="btn sm ghost" id="spPhoto">Usar foto do Spotify</button>' : '<span class="muted" style="font-size:13px">Conecte o Spotify para usar a foto de lá.</span>'}
        ${state.me.photo ? '<button type="button" class="linkbtn" id="rmPhoto">remover foto</button>' : ''}</div>
      <label>Nome<input name="name" value="${esc(state.me.name)}" maxlength="60" required></label>
      <label>Sobre você<textarea name="bio" maxlength="1000" placeholder="Seus gêneros favoritos, o que está ouvindo…">${esc(state.me.bio)}</textarea></label>
      <div class="foot"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn">Salvar</button></div>
    </form></div>`);
  $('form', m).onsubmit = async e => {
    e.preventDefault();
    try { await api('PUT', '/api/me', { name: e.target.name.value, bio: e.target.bio.value }); closeModal(); toast('Perfil atualizado'); await rerender(); }
    catch (err) { toast(err.message); }
  };
  const photoDone = async msg => { closeModal(); toast(msg); await refresh(); await rerender(); };
  $('#spPhoto', m)?.addEventListener('click', async () => {
    try { if (await spSyncPhoto(true)) await photoDone('Foto do Spotify aplicada'); else toast('Sua conta Spotify não tem foto de perfil'); }
    catch (err) { toast(err.message); }
  });
  $('#rmPhoto', m)?.addEventListener('click', async () => {
    try { await api('PUT', '/api/me', { photo: '' }); await photoDone('Foto removida'); } catch (err) { toast(err.message); }
  });
}

// ---------- ações (delegação) ----------
const audio = new Audio();
let playingBtn = null;
function setPlaying(btn) {
  document.querySelectorAll('[data-action=play].on').forEach(b => b.classList.remove('on'));
  if (btn) btn.classList.add('on');
  $('#playerToggle').textContent = audio.paused ? '▶' : '❚❚';
}
audio.onended = audio.onpause = audio.onplay = () => setPlaying(audio.paused ? null : playingBtn);
$('#playerToggle').onclick = () => audio.paused ? audio.play() : audio.pause();

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-action]');
  if (!b) return;
  const { action, type, id } = b.dataset;
  try {
    if (action === 'ytlive') { if (requireLogin()) await liveSearch(b); return; }
    if (action === 'ytliveplay') { if (requireLogin()) await ytPlay([id], liveLists[id][b.dataset.n]); return; }
    if (action === 'ytplay') { e.preventDefault(); if (requireLogin()) await ytPlay(b.dataset.ids.split(',')); return; }
    if (action === 'spplay') { e.preventDefault(); await spPlay(type, id); return; }
    if (action === 'spprev') return SP.player?.previousTrack();
    if (action === 'spnext') return SP.player?.nextTrack();
    if (action === 'sptoggle') return SP.player?.togglePlay();
    if (action === 'sprate') { if (requireLogin()) await spRateCurrent(); return; }
    if (action === 'spratei') { if (requireLogin()) await spRateIsrc(b.dataset.isrc, b.dataset.name, b.dataset.artist); return; }
    if (action === 'spconnect') { if (requireLogin()) await spConnect(); return; }
    if (action === 'spdisconnect') { spDisconnect(); toast('Spotify desconectado'); router(); return; }
    if (action === 'spresetid') { if (!confirm('Trocar o Client ID do Spotify? Todo mundo vai precisar conectar de novo.')) return; await api('PUT', '/api/config', { spotifyClientId: '' }); spDisconnect(); SP.clientId = null; router(); return; }
    if (action === 'play' && spReady() && b.dataset.id) { await spPlay('track', b.dataset.id); return; }
    if (action === 'play') {
      if (audio.src === b.dataset.preview && !audio.paused) { audio.pause(); return; }
      ytPause();
      audio.src = b.dataset.preview; playingBtn = b; await audio.play();
      $('#player').hidden = false;
      $('#playerCover').src = b.dataset.cover; $('#playerTitle').textContent = b.dataset.title; $('#playerArtist').textContent = b.dataset.artist;
      return;
    }
    if (action === 'logout') { ytClose(); await api('POST', '/api/auth/logout'); await refresh(); toast('Você saiu'); location.hash = '#/'; await router(); return; }
    if (!requireLogin()) return;
    if (action === 'log') openLog(type, id);
    if (action === 'addlist') await openListPicker(type, id);
    if (action === 'share') { e.preventDefault(); openShare(type, id, { to: b.dataset.to }); }
    if (action === 'editprofile') openProfileEditor();
    if (action === 'edit') { const en = state.mine.entries.find(x => x.id === id); if (en) openLog(en.type, en.itemId, en); }
    if (action === 'delete') {
      if (!confirm('Excluir este registro?')) return;
      await api('DELETE', '/api/entries/' + id); toast('Registro excluído'); await rerender();
    }
    if (action === 'watch') {
      if (inWatch(type, id)) { await api('DELETE', `/api/watchlist/${type}/${id}`); toast('Removido de "Quero ouvir"'); }
      else { await api('POST', '/api/watchlist', { type, itemId: id, item: itemCache[key(type, id)] }); toast('Adicionado a "Quero ouvir"'); }
      await rerender();
    }
    if (action === 'follow') {
      const u = b.dataset.user, on = state.mine.following.has(u);
      await api(on ? 'DELETE' : 'POST', `/api/users/${u}/follow`);
      toast(on ? `Você deixou de seguir @${u}` : `Seguindo @${u}`);
      await rerender();
    }
  } catch (err) { toast(err.message); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

$('#searchForm').onsubmit = e => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  if (q) location.hash = '#/search?q=' + encodeURIComponent(q);
};

// ---------- administração: backup e restauração ----------
async function adminPage() {
  if (!requireLogin()) return '';
  if (!state.me.isAdmin) return '<div class="empty">Só a administradora vê esta página.</div>';
  const [st, users] = await Promise.all([api('GET', '/api/admin/status'), api('GET', '/api/admin/users')]);
  const n = v => v.toLocaleString('pt-BR');
  return {
    html: `
    <section class="hero"><h1>Administração</h1>
      <p>Os dados ficam guardados ${st.storage === 'postgres' ? 'no <b>banco de dados PostgreSQL</b> (cada mudança é gravada na hora)' : 'no arquivo <code>data/db.json</code> deste computador'}.</p></section>
    <div class="stats" style="margin-top:20px">
      <div class="stat"><b>${n(st.users)}</b><span>contas</span></div>
      <div class="stat"><b>${n(st.entries)}</b><span>avaliações</span></div>
      <div class="stat"><b>${n(st.plays)}</b><span>escutas</span></div>
      <div class="stat"><b>${n(st.lists)}</b><span>playlists</span></div>
      <div class="stat"><b>${n(st.shares)}</b><span>mensagens</span></div>
    </div>
    ${st.pendingGenres ? `<p class="muted">Identificando gêneros de ${n(st.pendingGenres)} escutas em segundo plano.</p>` : ''}
    <div class="panel" style="max-width:680px;margin-top:24px">
      <h3>Contas (${users.length})</h3>
      <div class="urows">${users.map(u => `<div class="urow">
        ${userLink(u, 30)}
        <span class="muted">@${esc(u.username)} · ${plural(u.entries, 'avaliação', 'avaliações')} · ${plural(u.plays, 'escuta', 'escutas')} · ${plural(u.lists, 'playlist', 'playlists')}${u.lastSeen ? ' · usou em ' + fmtDate(u.lastSeen) : ''}</span>
        ${u.isAdmin ? '<span class="badge">dona</span>' : `<button class="btn sm danger" data-deluser="${esc(u.username)}" data-n="${esc(u.name)}">Excluir</button>`}
      </div>`).join('')}</div>
    </div>
    <div class="panel" style="max-width:680px;margin-top:20px" id="ytAdmin">
      <h3>YouTube</h3>
      <p class="muted">${st.youtubeKey ? `🟢 Busca automática ligada. ${plural(st.videos, 'música já tem vídeo', 'músicas já têm vídeo')}.` : '⚪ Busca automática desligada. Por enquanto dá para ouvir colando o link do vídeo em cada música.'}</p>
      ${st.youtubeEnv ? '<p class="muted">A chave está configurada na hospedagem.</p>' : st.youtubeKey ? '<button class="btn sm ghost" id="ytKeyOff">Remover a chave</button>' : `
      <ol class="steps" style="margin:0">
        <li>Abra <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener"><b>o painel do Google</b></a>, entre na sua conta e crie um projeto chamado <b>Rotacao</b>.</li>
        <li>Abra <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noopener"><b>YouTube Data API v3</b></a> e clique em <b>Ativar</b>.</li>
        <li>Abra <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener"><b>Credenciais</b></a> → <b>Criar credenciais</b> → <b>Chave de API</b>. Em restrições de API, escolha só <b>YouTube Data API v3</b>.</li>
        <li>Copie a chave e cole aqui:</li>
      </ol>
      <form class="row" id="ytKeyForm"><input name="key" type="password" placeholder="Chave de API" autocomplete="off" required style="flex:1"><button class="btn">Salvar</button></form>`}
    </div>
    <div class="panel" style="max-width:680px;margin-top:20px">
      <h3>Baixar backup</h3>
      <p class="muted">Um arquivo com tudo: contas, avaliações, escutas, playlists (com o histórico de alterações), mensagens e configurações.
        Guarde em lugar seguro: ele tem os dados de login de todo mundo (as senhas estão protegidas por hash, mas mesmo assim não compartilhe).</p>
      <a class="btn" href="/api/admin/backup" download>⬇ Baixar backup</a>
    </div>
    <div class="panel" style="max-width:680px;margin-top:20px">
      <h3>Restaurar um backup</h3>
      <p class="muted">Substitui <b>todos</b> os dados deste site pelos do arquivo. Serve para levar os dados do seu computador para o site hospedado, ou para voltar no tempo.
        Depois disso todo mundo precisa entrar de novo, com as contas e senhas que estão no backup.</p>
      <form id="restoreForm" class="row"><input type="file" name="f" accept=".json,application/json" required><button class="btn ghost">Restaurar</button></form>
      <p class="muted" id="restoreMsg"></p>
    </div>
    <p style="margin-top:20px"><a href="#/spotify">Configuração do Spotify →</a></p>`,
    after() {
      $('#ytKeyForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        try { await api('PUT', '/api/admin/youtube', { key: e.target.key.value }); toast('Busca do YouTube ligada!'); router(true); } catch (err) { toast(err.message); }
      });
      $('#ytKeyOff')?.addEventListener('click', async () => {
        if (!confirm('Desligar a busca automática do YouTube? Os vídeos já encontrados continuam.')) return;
        try { await api('PUT', '/api/admin/youtube', { key: '' }); router(true); } catch (err) { toast(err.message); }
      });
      document.querySelectorAll('[data-deluser]').forEach(b => b.onclick = async () => {
        const u = b.dataset.deluser;
        if (!confirm(`Excluir a conta de ${b.dataset.n} (@${u})?

Somem junto: avaliações, escutas, playlists criadas por essa pessoa, mensagens trocadas com ela e quem ela segue.
Nas playlists de outras pessoas, ela deixa de ser colaboradora.

Não dá para desfazer (só restaurando um backup antigo).`)) return;
        try { await api('DELETE', '/api/admin/users/' + u); toast(`@${u} foi excluída`); router(true); }
        catch (err) { toast(err.message); }
      });
      $('#restoreForm').addEventListener('submit', async e => {
        e.preventDefault();
        const file = e.target.f.files[0], msg = $('#restoreMsg');
        if (!file) return;
        let b;
        try { b = JSON.parse(await file.text()); } catch { msg.textContent = 'Esse arquivo não é um JSON válido.'; return; }
        if (b.app !== 'rotacao' || !b.data) { msg.textContent = 'Esse arquivo não é um backup do Rotação.'; return; }
        const d = b.data;
        if (!confirm(`Substituir TODOS os dados deste site pelo backup de ${new Date(b.exportedAt).toLocaleString('pt-BR')}?

${(d.users || []).length} contas, ${(d.entries || []).length} avaliações, ${(d.plays || []).length} escutas, ${(d.lists || []).length} playlists.

O que existe aqui agora será apagado.`)) return;
        msg.textContent = 'Restaurando…';
        try {
          const r = await api('POST', '/api/admin/restore', b);
          alert(`Pronto: ${r.users} contas restauradas. Entre de novo com uma conta do backup.`);
          location.hash = '#/entrar'; location.reload();
        } catch (err) { msg.textContent = err.message; }
      });
    },
  };
}

function renderAccount() {
  const me = state.me;
  $('#account').innerHTML = me
    ? `<a href="#/spotify" class="nav-l sp-link ${SP.token ? (SP.status === 'error' ? 'err' : 'on') : ''}" title="Spotify">●<span class="lbl"> Spotify</span></a><a href="#/mensagens" class="nav-l inbox" title="Mensagens">✉${me.unread ? `<span class="dot">${me.unread}</span>` : ''}</a>${me.isAdmin ? '<a href="#/admin" class="nav-l" title="Administração e backup">⚙</a>' : ''}<a href="#/u/${me.username}" class="me" title="Seu perfil">${avatar(me, 30)}</a><button class="linkbtn" data-action="logout">sair</button>`
    : `<a class="btn sm" href="#/entrar">Entrar</a>`;
}

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2400); }

// ---------- roteador ----------
const routes = [
  [/^#\/?$/, home, 'home'], [/^#\/search\?q=(.+)$/, search], [/^#\/album\/(\d+)$/, albumPage], [/^#\/track\/(\d+)$/, trackPage],
  [/^#\/artist\/(\d+)$/, artistPage], [/^#\/genres$/, genresPage, 'genres'], [/^#\/genre\/(\d+)$/, genrePage, 'genres'],
  [/^#\/lists$/, listsPage, 'lists'], [/^#\/lists\/new$/, () => listEditor(), 'lists'], [/^#\/list\/([\w-]+)\/edit$/, listEditor, 'lists'],
  [/^#\/list\/([\w-]+)$/, listPage, 'lists'], [/^#\/members$/, membersPage, 'members'], [/^#\/entrar$/, loginPage], [/^#\/spotify$/, spotifyPage], [/^#\/admin$/, adminPage],
  [/^#\/para-voce$/, forYouPage, 'foryou'], [/^#\/mensagens(?:\/(enviadas))?$/, inboxPage],
  [/^#\/u\/([a-z0-9_]+)(?:\/([a-z-]+))?$/, userPage],
];
let navId = 0;
async function router(keepScroll = false) {
  const my = ++navId, h = location.hash || '#/';
  const y = window.scrollY;
  if (!keepScroll) view.innerHTML = '<div class="loading">Carregando…</div>';
  const r = routes.find(([re]) => re.test(h));
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', !!r && a.dataset.nav === r[2]));
  let out;
  if (!r) out = '<div class="error">Página não encontrada.</div>';
  else {
    try { out = await r[1](...h.match(r[0]).slice(1).map(x => x && decodeURIComponent(x))); }
    catch (err) { out = `<div class="error">Algo deu errado: ${esc(err.message)}</div>`; }
  }
  if (my !== navId) return;
  if (typeof out === 'string') out = { html: out };
  view.innerHTML = out.html;
  out.after?.();
  if (!audio.paused) {
    const again = [...document.querySelectorAll('[data-action=play]')].find(b => b.dataset.preview === audio.src);
    if (again) playingBtn = again;
    setPlaying(again || null);
  }
  window.scrollTo(0, keepScroll ? y : 0);
}
async function rerender() { await refresh(); await router(true); }

window.addEventListener('hashchange', () => { closeModal(); router(); });
refresh().then(spInit).then(() => { router(); autoImportRecent(); }).catch(err => view.innerHTML = `<div class="error">Não foi possível iniciar: ${esc(err.message)}</div>`);
