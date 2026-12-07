// Rotação — integração com o Spotify (Web Playback SDK + login PKCE no navegador)
// O Spotify não aceita "localhost" como endereço de retorno do login; usamos sempre 127.0.0.1.
if (location.hostname === 'localhost') location.replace(location.href.replace('//localhost', '//127.0.0.1'));

const SP = {
  clientId: null, token: null, player: null, deviceId: null, status: 'off', error: null,
  state: null, stateAt: 0, map: {}, nowDeezer: null,
};
const SP_SCOPES = 'streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state user-read-recently-played';
const spRedirect = () => location.origin + '/spotify-callback';
const spKey = () => 'rotacao_spotify_' + (state.me?.username || '_');
const spReady = () => !!(SP.token && SP.deviceId);
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function spLoadToken() { try { SP.token = JSON.parse(localStorage.getItem(spKey())); } catch { SP.token = null; } }
function spSaveToken(t) { SP.token = t; if (t) localStorage.setItem(spKey(), JSON.stringify(t)); else localStorage.removeItem(spKey()); }

// ---------- login ----------
async function spConnect() {
  if (!SP.clientId) { location.hash = '#/spotify'; return; }
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const st = b64url(crypto.getRandomValues(new Uint8Array(16)));
  sessionStorage.setItem('sp_pkce', JSON.stringify({ verifier, st, back: location.hash || '#/spotify' }));
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: SP.clientId, response_type: 'code', redirect_uri: spRedirect(),
    code_challenge_method: 'S256', code_challenge: challenge, state: st, scope: SP_SCOPES,
  });
}
async function spTokenRequest(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: SP.clientId, ...params }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || 'Falha no login do Spotify');
  return { access: j.access_token, refresh: j.refresh_token || SP.token?.refresh, exp: Date.now() + (j.expires_in - 60) * 1000 };
}
// volta do login do Spotify: troca o código pelo token
async function spHandleCallback() {
  if (location.pathname !== '/spotify-callback') return;
  const p = new URLSearchParams(location.search);
  const saved = JSON.parse(sessionStorage.getItem('sp_pkce') || 'null');
  sessionStorage.removeItem('sp_pkce');
  history.replaceState(null, '', '/' + (saved?.back || '#/spotify'));
  try {
    if (p.get('error')) throw new Error(p.get('error') === 'access_denied' ? 'Você cancelou a conexão com o Spotify' : 'Spotify: ' + p.get('error'));
    if (!saved || p.get('state') !== saved.st || !p.get('code')) throw new Error('Login do Spotify inválido, tente de novo');
    spSaveToken(await spTokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: spRedirect(), code_verifier: saved.verifier }));
    setTimeout(() => toast('Spotify conectado!'), 300);
  } catch (err) { setTimeout(() => toast(err.message), 300); }
}
async function spAccess() {
  if (!SP.token) throw new Error('Conecte seu Spotify primeiro');
  if (Date.now() > SP.token.exp) {
    try { spSaveToken(await spTokenRequest({ grant_type: 'refresh_token', refresh_token: SP.token.refresh })); }
    catch (err) { spSaveToken(null); throw new Error('Sua conexão com o Spotify expirou. Conecte de novo.'); }
  }
  return SP.token.access;
}
async function sp(method, path, body) {
  const r = await fetch('https://api.spotify.com/v1' + path, {
    method, headers: { Authorization: 'Bearer ' + await spAccess(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    if (r.status === 401) spSaveToken(null);
    if (r.status === 403) throw new Error('O Spotify recusou: sua conta precisa estar na lista de usuários do app (até 5 pessoas) e ter Premium.');
    throw new Error('Spotify: ' + (j?.error?.message || 'erro ' + r.status));
  }
  return j;
}
function spDisconnect() {
  SP.player?.disconnect();
  Object.assign(SP, { player: null, deviceId: null, status: 'off', state: null, error: null });
  spSaveToken(null); drawSpPlayer();
}

// ---------- player ----------
function spInitPlayer() {
  if (SP.player || !SP.token) return;
  SP.status = 'loading';
  const create = () => {
    const pl = new Spotify.Player({ name: 'Rotação', getOAuthToken: cb => spAccess().then(cb).catch(err => toast(err.message)), volume: 0.8 });
    pl.addListener('ready', ({ device_id }) => { SP.deviceId = device_id; SP.status = 'ready'; SP.error = null; spRefreshUi(); });
    pl.addListener('not_ready', () => { SP.deviceId = null; SP.status = 'loading'; });
    pl.addListener('player_state_changed', s => { SP.state = s; SP.stateAt = Date.now(); drawSpPlayer(); histOnState(s); });
    const err = msg => { SP.status = 'error'; SP.error = msg; spRefreshUi(); };
    pl.addListener('initialization_error', ({ message }) => err('Este navegador não consegue tocar o Spotify (' + message + '). Tente o Chrome, Edge ou Firefox.'));
    pl.addListener('authentication_error', () => { spSaveToken(null); err('A conexão com o Spotify expirou. Conecte de novo.'); });
    pl.addListener('account_error', () => err('O player do Spotify só funciona com conta Premium.'));
    pl.addListener('playback_error', ({ message }) => toast('Spotify: ' + message));
    pl.connect();
    SP.player = pl;
  };
  if (window.Spotify) return create();
  window.onSpotifyWebPlaybackSDKReady = create;
  const s = document.createElement('script');
  s.src = 'https://sdk.scdn.co/spotify-player.js';
  document.head.appendChild(s);
}
// re-renderiza a página atual quando o player fica pronto (para mostrar os botões de tocar)
function spRefreshUi() {
  renderAccount();
  if (!$('#modal').hidden || /\/(edit|new)$|entrar/.test(location.hash)) return;   // não apaga formulários abertos
  router(true);
}
// chamado quando a pessoa entra ou sai da conta do Rotação: cada conta tem sua conexão Spotify
function spOnUserChange() {
  if (!SP.clientId) return;
  spLoadToken();
  if (!SP.token && SP.player) { SP.player.disconnect(); Object.assign(SP, { player: null, deviceId: null, status: 'off', state: null }); drawSpPlayer(); }
  else if (SP.token && !SP.player) spInitPlayer();
  spAutoPhoto();
}

const firstItem = arr => (arr || []).filter(Boolean)[0];
async function spFindTrack(deezerId) {
  const t = await dz('/track/' + deezerId);
  if (t.isrc) {
    const r = await sp('GET', '/search?type=track&limit=1&q=' + encodeURIComponent('isrc:' + t.isrc));
    const hit = firstItem(r.tracks?.items); if (hit) return hit.uri;
  }
  const r = await sp('GET', '/search?type=track&limit=1&q=' + encodeURIComponent(`track:${t.title_short || t.title} artist:${t.artist.name}`));
  return firstItem(r.tracks?.items)?.uri;
}
async function spFindAlbum(deezerId) {
  const a = await dz('/album/' + deezerId);
  if (a.upc) {
    const r = await sp('GET', '/search?type=album&limit=1&q=' + encodeURIComponent('upc:' + a.upc));
    const hit = firstItem(r.albums?.items); if (hit) return hit.uri;
  }
  const r = await sp('GET', '/search?type=album&limit=1&q=' + encodeURIComponent(`album:${a.title} artist:${a.artist.name}`));
  return firstItem(r.albums?.items)?.uri;
}
// toca uma faixa ou álbum (IDs do Deezer) pelo Spotify, dentro do Rotação
async function spPlay(type, deezerId) {
  SP.player?.activateElement?.();
  if (!spReady()) throw new Error(SP.error || 'O player do Spotify ainda está carregando…');
  const k = type + deezerId;
  if (!SP.map[k]) SP.map[k] = type === 'track' ? await spFindTrack(deezerId) : await spFindAlbum(deezerId);
  if (!SP.map[k]) throw new Error('Não encontrei isso no Spotify');
  ytPause(); audio.pause(); $('#player').hidden = true;
  await sp('PUT', '/me/player/play?device_id=' + SP.deviceId, type === 'track' ? { uris: [SP.map[k]] } : { context_uri: SP.map[k] });
}
// toca várias faixas em sequência (playlist)
async function spPlayMany(deezerIds) {
  SP.player?.activateElement?.();
  if (!spReady()) throw new Error(SP.error || 'O player do Spotify ainda está carregando…');
  const ids = deezerIds.slice(0, 100);
  let done = 0;
  const uris = new Array(ids.length);
  const work = ids.map((id, i) => async () => {
    const k = 'track' + id;
    if (SP.map[k] === undefined) SP.map[k] = await spFindTrack(id).catch(() => null);
    uris[i] = SP.map[k];
    if (++done % 5 === 0 || done === ids.length) toast(`Preparando a playlist… ${done}/${ids.length}`);
  });
  for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map(f => f()));
  const ok = uris.filter(Boolean);
  if (!ok.length) throw new Error('Não encontrei essas músicas no Spotify');
  ytPause(); audio.pause(); $('#player').hidden = true;
  await sp('PUT', '/me/player/play?device_id=' + SP.deviceId, { uris: ok });
  if (ok.length < ids.length) toast(`${ids.length - ok.length} faixa(s) não estão no Spotify e foram puladas`);
}
// acha a faixa equivalente no Deezer (pelo ISRC) e abre o registro
async function spRateIsrc(isrc, name, artist) {
  let t = isrc ? await dz('/track/isrc:' + isrc).catch(() => null) : null;
  if (!t?.id) t = (await dz('/search/track?limit=1&q=' + encodeURIComponent(`${name} ${artist}`))).data[0];
  if (!t) throw new Error('Não encontrei essa faixa no catálogo');
  remember('track', String(t.id), trackItem(t));
  openLog('track', String(t.id));
}
async function spRateCurrent() {
  const cur = SP.state?.track_window?.current_track;
  if (!cur) return;
  const full = await sp('GET', '/tracks/' + cur.id);
  await spRateIsrc(full?.external_ids?.isrc, cur.name, cur.artists[0]?.name);
}

// ---------- barra do player ----------
const fmtMs = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function drawSpPlayer() {
  const bar = $('#spPlayer'), s = SP.state;
  const cur = s?.track_window?.current_track;
  if (!cur) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.innerHTML = `
    <img src="${esc(cur.album.images[0]?.url)}" alt="">
    <div class="sp-info"><strong>${esc(cur.name)}</strong><span>${esc(cur.artists.map(a => a.name).join(', '))}</span></div>
    <div class="sp-ctrl">
      <button class="sp-b" data-action="spprev" title="Anterior">⏮</button>
      <button class="sp-b big" data-action="sptoggle" title="Tocar/pausar">${s.paused ? '▶' : '❚❚'}</button>
      <button class="sp-b" data-action="spnext" title="Próxima">⏭</button>
    </div>
    <div class="sp-prog"><span id="spPos">0:00</span><div class="sp-track" id="spSeek"><div class="sp-fill" id="spFill"></div></div><span>${fmtMs(s.duration)}</span></div>
    <button class="btn sm" data-action="sprate">★ Avaliar</button>
    <span class="sp-via">via Spotify</span>`;
  $('#spSeek').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); SP.player.seek(Math.round((e.clientX - r.left) / r.width * s.duration)); };
  tickSp();
}
function tickSp() {
  const s = SP.state; if (!s || !$('#spFill')) return;
  const pos = Math.min(s.duration, s.position + (s.paused ? 0 : Date.now() - SP.stateAt));
  $('#spFill').style.width = (pos / s.duration * 100) + '%';
  $('#spPos').textContent = fmtMs(pos);
}
setInterval(tickSp, 500);

// ---------- página de conexão ----------
async function spotifyPage() {
  if (!state.me) { requireLogin(); return ''; }
  if (!SP.clientId) {
    return {
      html: `
      <section class="hero"><div class="kind">Spotify</div><h1>Ouvir músicas inteiras no Rotação</h1>
        <p>Para isso, o Rotação precisa de um "app" registrado no Spotify. ${state.me.isAdmin ? 'Faça uma vez só:' : 'Peça para quem administra o Rotação (a primeira conta criada) configurar.'}</p></section>
      ${state.me.isAdmin ? `
      <ol class="steps">
        <li>Abra <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener"><b>developer.spotify.com/dashboard</b></a> e entre com sua conta Spotify (a Premium).</li>
        <li>Clique em <b>Create app</b>. Preencha nome (ex.: Rotação) e uma descrição qualquer.</li>
        <li>Em <b>Redirect URIs</b>, cole exatamente: <code class="copy" data-copy="${esc(spRedirect())}">${esc(spRedirect())}</code> e clique em <b>Add</b>.</li>
        <li>Em <b>Which API/SDKs are you planning to use?</b>, marque <b>Web API</b> e <b>Web Playback SDK</b>. Aceite os termos e salve.</li>
        <li>Na página do app, copie o <b>Client ID</b> e cole aqui embaixo.</li>
      </ol>
      <form class="panel" id="clientForm" style="max-width:560px">
        <label>Client ID<input name="id" placeholder="32 letras e números" required pattern="[0-9a-fA-F]{32}"></label>
        <button class="btn">Salvar</button>
      </form>
      <p class="muted">Não é preciso o "Client secret", só o Client ID.</p>` : ''}`,
      after() {
        $('#clientForm')?.addEventListener('submit', async e => {
          e.preventDefault();
          try { const r = await api('PUT', '/api/config', { spotifyClientId: e.target.id.value }); SP.clientId = r.spotifyClientId; toast('Client ID salvo'); router(); }
          catch (err) { toast(err.message); }
        });
      },
    };
  }
  let profile = null, profileErr = null;
  if (SP.token) { try { profile = await sp('GET', '/me'); } catch (err) { profileErr = err.message; } }
  const statusTxt = { ready: '🟢 Player pronto: o ▶ das faixas toca a música inteira aqui.', loading: '🟡 Carregando o player…', error: '🔴 ' + (SP.error || 'Erro no player'), off: '' }[SP.status];
  return `
    <section class="hero"><div class="kind">Spotify</div><h1>${SP.token ? 'Spotify conectado' : 'Conecte seu Spotify'}</h1>
      <p>${SP.token ? 'As faixas e álbuns tocam inteiros no player do rodapé, e o botão ★ Avaliar registra o que está tocando.'
        : 'Conecte sua conta Premium para ouvir as músicas inteiras sem sair do Rotação.'}</p></section>
    <div class="panel" style="max-width:560px;margin-top:20px">
      ${SP.token ? `
        ${profile ? `<div><b>${esc(profile.display_name || profile.id)}</b> <span class="muted">· conta Spotify</span></div>` : ''}
        ${profileErr ? `<div class="error" style="padding:0;text-align:left">${esc(profileErr)}</div>` : ''}
        <div>${statusTxt}</div>
        <button class="btn ghost" data-action="spdisconnect">Desconectar Spotify</button>`
      : `<button class="btn sp" data-action="spconnect">Conectar Spotify</button>`}
    </div>
    <p class="muted" style="margin-top:16px">Regras do Spotify: precisa de Premium, e enquanto o app estiver em modo de desenvolvimento só funcionam até 5 contas cadastradas em <b>User Management</b> no painel do app.
    ${state.me.isAdmin ? ' <button class="linkbtn" data-action="spresetid">trocar Client ID</button>' : ''}</p>
    ${state.me.isAdmin ? `<p class="muted">Redirect URI deste endereço (precisa estar no painel do app Spotify, igualzinho): <code class="copy" data-copy="${esc(spRedirect())}">${esc(spRedirect())}</code></p>` : ''}
  `;
}

async function spRecentSection() {
  if (!SP.token) return '';
  try {
    const r = await sp('GET', '/me/player/recently-played?limit=10');
    const seen = new Set();
    const items = r.items.filter(i => i.track && !seen.has(i.track.id) && seen.add(i.track.id)).slice(0, 8);
    if (!items.length) return '';
    return section('Você ouviu no Spotify', `<div class="tracks">${items.map(i => `<div class="trow sp-row">
      <span></span><span></span><img class="tcov" src="${esc(i.track.album.images.at(-1)?.url)}" alt="">
      <span class="tt">${esc(i.track.name)}</span><span class="ta">${esc(i.track.artists[0]?.name)}</span>
      <button class="btn sm ghost" data-action="spratei" data-isrc="${esc(i.track.external_ids?.isrc || '')}" data-name="${esc(i.track.name)}" data-artist="${esc(i.track.artists[0]?.name)}">★ Avaliar</button><span></span>
    </div>`).join('')}</div>`);
  } catch { return ''; }
}

// foto de perfil: puxa a do Spotify (sozinho, a não ser que a pessoa tenha tirado a foto de propósito)
async function spSyncPhoto(force = false) {
  if (!SP.token || !state.me || (!force && state.me.photoOff)) return false;
  const me = await sp('GET', '/me');
  const img = (me.images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  if (!img?.url) return false;
  if (img.url !== state.me.photo || force) {
    await api('PUT', '/api/me', { photo: img.url });
    state.me.photo = img.url; state.me.photoOff = false;
    renderAccount();
  }
  return true;
}
const spAutoPhoto = () => spSyncPhoto().catch(() => {});

async function spInit() {
  try { SP.clientId = (await api('GET', '/api/config')).spotifyClientId; } catch {}
  if (!SP.clientId) return;
  await spHandleCallback();
  spLoadToken();
  spInitPlayer();
  spAutoPhoto();
}

// clicar num código marcado como .copy copia o texto
document.addEventListener('click', e => {
  const c = e.target.closest('.copy');
  if (c) { navigator.clipboard.writeText(c.dataset.copy); toast('Copiado'); }
});
