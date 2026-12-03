// Rotação — escutas: gravação pelo player, importação do Spotify, gráficos e tempo no site

const localDate = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const fmtMin = ms => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}min` : `${m} min`; };
const DIAS_SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

// ---------- gravação das escutas feitas no player do Rotação ----------
// Uma música conta como ouvida depois de 30 segundos tocando.
const H = { cur: null };
function histOnState(s) {
  const t = s?.track_window?.current_track, now = Date.now();
  if (H.cur?.playing) H.cur.acc += now - H.cur.lastTs;
  if (!t || !H.cur || H.cur.id !== t.id) {
    if (H.cur) histFlush(H.cur);
    H.cur = t ? { id: t.id, name: t.name, artist: t.artists[0]?.name, cover: t.album?.images?.at(-1)?.url, start: new Date().toISOString(), acc: 0 } : null;
  }
  if (H.cur) { H.cur.playing = !s.paused; H.cur.lastTs = now; }
}
async function histFlush(c, leaving = false) {
  if (!state.me || c.acc < 30000) return;
  let isrc = null;
  if (!leaving) { try { isrc = (await sp('GET', '/tracks/' + c.id))?.external_ids?.isrc; } catch {} }
  fetch('/api/plays', {
    method: 'POST', keepalive: leaving, headers: { 'Content-Type': 'application/json', 'X-Rotacao': '1' },
    body: JSON.stringify({ source: 'player', spotifyId: c.id, isrc, name: c.name, artist: c.artist, cover: c.cover, ms: c.acc, playedAt: c.start }),
  }).catch(() => {});
}
window.addEventListener('pagehide', () => {
  if (!H.cur) return;
  if (H.cur.playing) H.cur.acc += Date.now() - H.cur.lastTs;
  histFlush(H.cur, true); H.cur = null;
});

// ---------- importação ----------
// "Tocadas recentemente" do Spotify (a API só entrega as últimas 50)
async function importRecent() {
  const r = await sp('GET', '/me/player/recently-played?limit=50');
  const plays = r.items.filter(i => i.track).map(i => ({
    source: 'recent', spotifyId: i.track.id, isrc: i.track.external_ids?.isrc, name: i.track.name,
    artist: i.track.artists[0]?.name, cover: i.track.album?.images?.at(-1)?.url, ms: i.track.duration_ms, playedAt: i.played_at,
  }));
  const res = await api('POST', '/api/plays', { plays });
  localStorage.setItem('rotacao_recent_' + state.me.username, Date.now());
  return res;
}
// importa sozinho a cada 30 minutos quando o Spotify está conectado
async function autoImportRecent() {
  if (!state.me || !SP.token) return;
  const last = +localStorage.getItem('rotacao_recent_' + state.me.username) || 0;
  if (Date.now() - last > 30 * 60e3) { try { await importRecent(); } catch {} }
}
// arquivos do "Baixar seus dados" do Spotify (histórico de anos)
async function importFiles(files, onProgress) {
  const all = [];
  for (const f of files) {
    let data;
    try { data = JSON.parse(await f.text()); } catch { throw new Error(`"${f.name}" não é um arquivo JSON válido`); }
    if (!Array.isArray(data)) continue;
    for (const r of data) {
      if ('master_metadata_track_name' in r) {          // histórico estendido
        if (!r.master_metadata_track_name || r.ms_played < 30000) continue;
        all.push({ source: 'file', name: r.master_metadata_track_name, artist: r.master_metadata_album_artist_name, ms: r.ms_played,
          spotifyId: (r.spotify_track_uri || '').split(':')[2], playedAt: new Date(Date.parse(r.ts) - r.ms_played).toISOString() });
      } else if ('trackName' in r) {                      // histórico do último ano
        if (r.msPlayed < 30000) continue;
        all.push({ source: 'file', name: r.trackName, artist: r.artistName, ms: r.msPlayed,
          playedAt: new Date(Date.parse(r.endTime.replace(' ', 'T') + ':00Z') - r.msPlayed).toISOString() });
      }
    }
  }
  if (!all.length) throw new Error('Não achei músicas nesses arquivos. Use os arquivos "StreamingHistory_music" ou "Streaming_History_Audio".');
  let added = 0;
  for (let i = 0; i < all.length; i += 2000) {
    added += (await api('POST', '/api/plays', { plays: all.slice(i, i + 2000) })).added;
    onProgress(Math.min(i + 2000, all.length), all.length);
  }
  return { added, total: all.length };
}

// ---------- tempo no site ----------
setInterval(async () => {
  if (!state.me || document.visibilityState !== 'visible') return;
  try {
    const r = await api('POST', '/api/usage/ping', { date: today() });
    if (r.unread !== state.me.unread) { state.me.unread = r.unread; renderAccount(); }
  } catch {}
}, 60000);

// ---------- gráficos ----------
// Uma série por gráfico, uma cor; a dica aparece ao passar o mouse.
function barChart(vals, labels, tip, maxLabel) {
  const max = Math.max(...vals, 1);
  const step = Math.ceil(vals.length / 10);
  return `<div class="vchart" role="img" aria-label="${esc(vals.map((v, i) => tip(v, i)).join('; '))}">
    <div class="vmax">${esc(maxLabel(max))}</div>
    <div class="vbars">${vals.map((v, i) => `<div class="vcol" data-tip="${esc(tip(v, i))}"><div class="vbar ${v ? '' : 'zero'}" style="height:${v / max * 100}%"></div></div>`).join('')}</div>
    <div class="vlabels">${labels.map((l, i) => `<span>${i % step === 0 || i === labels.length - 1 ? esc(l) : ''}</span>`).join('')}</div>
  </div>`;
}
function hbars(rows) {   // [[rótulo, valor, textoDoValor, link?]]
  const max = Math.max(...rows.map(r => r[1]), 1);
  return `<div class="hbars">${rows.map(([l, v, t, href]) => `<div class="hrow">
    <span class="hl">${href ? `<a href="${href}">${esc(l)}</a>` : esc(l)}</span>
    <span class="htrack"><span class="hfill" style="width:${v / max * 100}%"></span></span><span class="hv">${esc(t)}</span></div>`).join('')}</div>`;
}
function countBy(arr, keyFn) {
  const m = new Map();
  for (const x of arr) { const k = keyFn(x); if (k == null) continue; const e = m.get(k.key) || { ...k, n: 0, ms: 0 }; e.n++; e.ms += x.ms || 0; m.set(k.key, e); }
  return [...m.values()].sort((a, b) => b.n - a.n);
}
const topGenres = plays => countBy(plays, p => p.genre ? { key: p.genre.id, id: p.genre.id, name: p.genre.name } : null);

// ---------- aba "Escuta" do perfil ----------
async function listeningTab(u, own) {
  const days = +sessionStorage.getItem('escuta_dias') || 30;
  const [d, usage] = await Promise.all([api('GET', `/api/users/${u.username}/listening?days=${days}`), own ? api('GET', '/api/me/usage') : null]);
  const first = esc(u.name.split(' ')[0]);
  if (!d.allowed) return { html: `<div class="empty">${
    d.reason === 'private' ? `${first} deixou a escuta privada.`
    : d.reason === 'login' ? `<a href="#/entrar"><b>Entre</b></a> e siga ${first} para ver quanto tempo e quantas músicas ela ouve por dia.`
    : `Siga ${first} para ver quanto tempo e quantas músicas ela ouve por dia.<br><br>${followBtn(u)}`}</div>` };

  // agrupa por dia no fuso de quem está vendo
  const keys = [], now = new Date();
  for (let i = days - 1; i >= 0; i--) keys.push(localDate(new Date(now - i * 864e5)));
  const byDay = Object.fromEntries(keys.map(k => [k, { ms: 0, n: 0 }]));
  for (const p of d.plays) { const k = localDate(new Date(p.playedAt)); if (byDay[k]) { byDay[k].ms += p.ms; byDay[k].n++; } }
  const label = k => days <= 7 ? DIAS_SEM[new Date(k + 'T12:00').getDay()] : `${+k.slice(8)}/${+k.slice(5, 7)}`;
  const tipDate = k => `${DIAS_SEM[new Date(k + 'T12:00').getDay()]}, ${+k.slice(8)}/${+k.slice(5, 7)}`;
  const totalMs = d.plays.reduce((s, p) => s + p.ms, 0);
  const best = keys.reduce((a, k) => byDay[k].ms > byDay[a].ms ? k : a, keys[0]);
  const genres = topGenres(d.plays).slice(0, 6);
  const artists = countBy(d.plays, p => ({ key: p.artist, name: p.artist, id: p.artistId })).slice(0, 6);
  const tracks = countBy(d.plays, p => ({ key: p.name + '|' + p.artist, name: p.name, artist: p.artist, id: p.itemId })).slice(0, 6);

  let usageHtml = '';
  if (own && usage) {
    const uk = keys.slice(-14);
    const totalUse = Object.values(usage).reduce((s, m) => s + m, 0);
    usageHtml = section('Seu tempo no Rotação', `
      <div class="stats sm"><div class="stat"><b>${fmtMin((usage[today()] || 0) * 60000)}</b><span>hoje</span></div>
        <div class="stat"><b>${fmtMin(uk.reduce((s, k) => s + (usage[k] || 0), 0) * 60000)}</b><span>últimos 14 dias</span></div>
        <div class="stat"><b>${fmtMin(totalUse * 60000)}</b><span>no total</span></div></div>
      <h3 class="ctitle">Minutos no site por dia <small class="muted">(só você vê)</small></h3>
      ${barChart(uk.map(k => usage[k] || 0), uk.map(label), (v, i) => `${tipDate(uk[i])}: ${v} min no site`, m => `${m} min`)}`);
  }

  const ownTools = own ? `
    <div class="panel tools">
      <div class="row">
        ${SP.token ? '<button class="btn sm sp" id="btnRecent">↻ Puxar as últimas 50 do Spotify</button>' : '<a class="btn sm ghost" href="#/spotify">Conectar Spotify</a>'}
        <label class="btn sm ghost filebtn">📁 Importar histórico completo<input type="file" id="histFiles" accept=".json,application/json" multiple hidden></label>
        <button class="linkbtn" id="btnHowTo">como pegar o histórico completo?</button>
      </div>
      <div id="howTo" class="muted" hidden>
        No Spotify, vá em <a href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener"><b>Conta → Privacidade → Baixar seus dados</b></a>.
        Marque <b>Histórico de streaming estendido</b> (tem todos os anos) ou o pacote básico (último ano) e peça. O Spotify manda um e-mail em alguns dias com um ZIP.
        Descompacte e selecione aqui os arquivos <code>Streaming_History_Audio_*.json</code> (ou <code>StreamingHistory_music_*.json</code>).
      </div>
      <div id="importMsg" class="muted"></div>
      <label class="inline muted"><input type="checkbox" id="privChk" ${state.me.listening === 'private' ? 'checked' : ''}> Deixar minha escuta privada (por padrão, quem te segue vê)</label>
    </div>` : '';

  const html = `
    ${ownTools}
    <div class="row period">
      ${[7, 30, 90].map(n => `<button class="chip ${n === days ? 'on' : ''}" data-days="${n}">${n} dias</button>`).join('')}
      ${d.pending ? `<span class="muted">identificando gêneros de ${d.pending} músicas…</span>` : ''}
    </div>
    ${!d.total.count ? `<div class="empty">${own ? 'Nenhuma escuta ainda. Ouça pelo player do Rotação (com Spotify conectado) ou importe seu histórico.' : `${first} ainda não tem escutas registradas.`}</div>` : `
    <div class="stats">
      <div class="stat"><b>${fmtMin(totalMs)}</b><span>ouvindo em ${days} dias</span></div>
      <div class="stat"><b>${d.plays.length}</b><span>músicas em ${days} dias</span></div>
      <div class="stat"><b>${fmtMin(totalMs / days)}</b><span>média por dia</span></div>
      <div class="stat"><b>${byDay[best].ms ? fmtMin(byDay[best].ms) : '–'}</b><span>${byDay[best].ms ? 'recorde: ' + tipDate(best) : 'recorde do período'}</span></div>
      <div class="stat"><b>${d.total.count.toLocaleString('pt-BR')}</b><span>músicas no histórico todo</span></div>
    </div>
    <div class="two">
      <div><h3 class="ctitle">Tempo ouvindo por dia</h3>
        ${barChart(keys.map(k => Math.round(byDay[k].ms / 60000)), keys.map(label), (v, i) => `${tipDate(keys[i])}: ${fmtMin(v * 60000)}`, m => fmtMin(m * 60000))}</div>
      <div><h3 class="ctitle">Músicas ouvidas por dia</h3>
        ${barChart(keys.map(k => byDay[k].n), keys.map(label), (v, i) => `${tipDate(keys[i])}: ${plural(v, 'música', 'músicas')}`, m => plural(m, 'música', 'músicas'))}</div>
    </div>
    <div class="three">
      <div>${section('Gêneros', genres.length ? hbars(genres.map(g => [g.name, g.n, plural(g.n, 'escuta', 'escutas'), `#/genre/${g.id}`])) : '<p class="muted">Ainda identificando…</p>')}</div>
      <div>${section('Artistas', hbars(artists.map(a => [a.name, a.n, String(a.n), a.id ? `#/artist/${a.id}` : null])))}</div>
      <div>${section('Músicas', hbars(tracks.map(t => [t.name, t.n, String(t.n), t.id ? `#/track/${t.id}` : null])))}</div>
    </div>
    ${!own && genres.length ? await friendSuggestions(u, d.plays, genres) : ''}
    ${section('Histórico', '<div id="histList" class="tracks"></div><p><button class="btn sm ghost" id="histMore" hidden>Carregar mais</button></p>')}`}
    ${usageHtml}`;

  return {
    html,
    async after() {
      document.querySelectorAll('[data-days]').forEach(b => b.onclick = () => { sessionStorage.setItem('escuta_dias', b.dataset.days); router(true); });
      if (own) {
        $('#btnHowTo').onclick = () => { $('#howTo').hidden = !$('#howTo').hidden; };
        $('#privChk').onchange = async e => {
          await api('PUT', '/api/me', { listening: e.target.checked ? 'private' : 'followers' });
          await refresh(); toast(e.target.checked ? 'Sua escuta agora é privada' : 'Quem te segue pode ver sua escuta');
        };
        $('#btnRecent')?.addEventListener('click', async () => {
          try { const r = await importRecent(); toast(r.added ? `${plural(r.added, 'música nova', 'músicas novas')} no histórico` : 'Nada novo: já estava tudo no histórico'); router(true); }
          catch (err) { toast(err.message); }
        });
        $('#histFiles').onchange = async e => {
          const msg = $('#importMsg');
          try {
            const r = await importFiles([...e.target.files], (a, b) => { msg.textContent = `Enviando… ${a.toLocaleString('pt-BR')} de ${b.toLocaleString('pt-BR')}`; });
            msg.textContent = `Pronto: ${r.added.toLocaleString('pt-BR')} escutas novas (de ${r.total.toLocaleString('pt-BR')} no arquivo). Os gêneros são identificados aos poucos, em segundo plano.`;
            setTimeout(() => router(true), 1500);
          } catch (err) { msg.textContent = err.message; }
        };
      }
      // histórico paginado
      const list = $('#histList'), more = $('#histMore');
      if (!list) return;
      let before = '';
      const load = async () => {
        const r = await api('GET', `/api/users/${u.username}/history?before=${encodeURIComponent(before)}`);
        list.insertAdjacentHTML('beforeend', r.plays.map(p => `<div class="trow hrow-p">
          <span></span><span></span><img class="tcov" src="${esc(p.cover || '')}" alt="">
          ${p.itemId ? `<a class="tt" href="#/track/${p.itemId}">${esc(p.name)}</a>` : `<span class="tt">${esc(p.name)}</span>`}
          <span class="ta">${esc(p.artist)}${p.genre ? ` · ${esc(p.genre.name)}` : ''}</span>
          <span class="td" title="${new Date(p.playedAt).toLocaleString('pt-BR')}">${new Date(p.playedAt).toLocaleString('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
          <span class="td">${fmtMin(p.ms)}</span></div>`).join(''));
        if (r.plays.length) before = r.plays.at(-1).playedAt;
        more.hidden = !r.more;
      };
      more.onclick = load;
      await load();
    },
  };
}
