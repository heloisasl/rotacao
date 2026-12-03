// Rotação — compartilhar com amigos, mensagens e sugestões por gênero

// ---------- enviar uma música/álbum para amigos ----------
function openShare(type, id, opts = {}) {
  const item = itemCache[key(type, id)];
  if (!item) return;
  const mine = entriesFor(type, id);
  let rating = mine.find(e => e.rating != null)?.rating ?? null;
  const people = [...new Set([...state.mine.following, ...state.mine.followers])].sort();
  const chosen = new Set(opts.to ? [opts.to] : []);
  const m = showModal(`
    <img class="art" src="${esc(item.cover)}" alt="">
    <form>
      <div><div class="kind">Enviar para amigos · ${type === 'album' ? 'Álbum' : 'Faixa'}</div>
        <h3>${esc(item.title)}</h3><div class="muted">${esc(item.artist)}</div></div>
      <label>Para quem?
        <div class="pick" id="pick">${people.map(n => `<button type="button" class="chip ${chosen.has(n) ? 'on' : ''}" data-u="${n}">@${esc(n)}</button>`).join('') || '<span class="muted">Você ainda não segue ninguém. Digite o usuário abaixo.</span>'}</div>
      </label>
      <div class="row"><input id="extraUser" placeholder="ou digite um @usuario" style="flex:1"><button type="button" class="btn sm ghost" id="addUser">Adicionar</button></div>
      <div><div class="muted" style="font-size:13px;margin-bottom:5px">Sua avaliação</div><div id="starSlot"></div></div>
      <label>Por que você está mandando?<textarea name="message" placeholder="Ex.: o refrão dessa me lembrou você…">${esc(mine.find(e => e.review)?.review || '')}</textarea></label>
      <div class="foot"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn">✉ Enviar</button></div>
    </form>`);
  $('#starSlot', m).replaceWith(starInput(rating, v => rating = v));
  const pick = $('#pick', m);
  pick.onclick = e => { const b = e.target.closest('[data-u]'); if (!b) return; chosen.has(b.dataset.u) ? chosen.delete(b.dataset.u) : chosen.add(b.dataset.u); b.classList.toggle('on'); };
  $('#addUser', m).onclick = async () => {
    const n = $('#extraUser', m).value.trim().replace(/^@/, '').toLowerCase();
    if (!n) return;
    try {
      await api('GET', '/api/users/' + encodeURIComponent(n));
      if (!chosen.has(n)) { chosen.add(n); pick.insertAdjacentHTML('beforeend', `<button type="button" class="chip on" data-u="${esc(n)}">@${esc(n)}</button>`); }
      $('#extraUser', m).value = '';
    } catch { toast('Não existe ninguém com esse usuário'); }
  };
  $('form', m).onsubmit = async e => {
    e.preventDefault();
    if (!chosen.size) return toast('Escolha pelo menos uma pessoa');
    try {
      const r = await api('POST', '/api/shares', { type, itemId: id, item, rating, message: e.target.message.value.trim(), to: [...chosen] });
      closeModal(); toast(`Enviado para ${plural(r.sent, 'pessoa', 'pessoas')}`);
    } catch (err) { toast(err.message); }
  };
}

// ---------- mensagens ----------
async function inboxPage(tab) {
  if (!requireLogin()) return '';
  const d = await api('GET', '/api/shares');
  const sent = tab === 'enviadas', list = sent ? d.sent : d.inbox;
  return {
    html: `
    <section class="hero"><h1>Mensagens</h1><p>Músicas que seus amigos mandaram para você, com a nota e o porquê.</p></section>
    <nav class="tabs"><a class="${sent ? '' : 'on'}" href="#/mensagens">Recebidas</a><a class="${sent ? 'on' : ''}" href="#/mensagens/enviadas">Enviadas</a></nav>
    ${list.length ? `<div class="shares">${list.map(s => shareHTML(s, sent)).join('')}</div>`
      : `<div class="empty">${sent ? 'Você ainda não mandou nada. Use “✉ Enviar para amigo” em qualquer faixa ou álbum.' : 'Nada por aqui ainda.'}</div>`}`,
    async after() {
      document.querySelectorAll('.reply-form').forEach(f => f.onsubmit = async e => {
        e.preventDefault();
        try { await api('POST', `/api/shares/${f.dataset.id}/replies`, { text: f.text.value }); router(true); } catch (err) { toast(err.message); }
      });
      const unread = list.filter(s => s.unread.includes(state.me.id));
      if (unread.length) {
        await Promise.all(unread.map(s => api('POST', `/api/shares/${s.id}/read`)));
        state.me.unread = Math.max(0, (state.me.unread || 0) - (sent ? 0 : unread.length));
        renderAccount();
      }
    },
  };
}
function shareHTML(s, sent) {
  remember(s.type, s.itemId, s.item);
  const isNew = s.unread.includes(state.me.id);
  return `<div class="share ${isNew ? 'new' : ''}">
    <a href="#/${s.type}/${s.itemId}" class="sh-cover"><img src="${esc(s.item.cover)}" alt="">${spReady() ? `<button class="cplay" data-action="spplay" data-type="${s.type}" data-id="${s.itemId}" title="Ouvir">▶</button>` : ''}</a>
    <div class="sh-body">
      <div class="sh-head">${sent ? `Você enviou para ${userLink(s.to, 18)}` : `${userLink(s.from, 18)} te enviou`} · <span class="muted">${new Date(s.createdAt).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}</span>${isNew ? ' <span class="badge">nova</span>' : ''}</div>
      <a class="e-t" href="#/${s.type}/${s.itemId}">${esc(s.item.title)}</a> <span class="muted">${s.type === 'album' ? 'álbum' : 'faixa'} · ${esc(s.item.artist)}</span>
      ${s.rating != null ? `<div class="sh-rate">${starsHTML(s.rating)} <span class="muted">nota de ${esc((sent ? state.me : s.from).name.split(' ')[0])}</span></div>` : ''}
      ${s.message ? `<blockquote>${esc(s.message)}</blockquote>` : ''}
      ${s.replies.map(r => `<div class="reply">${avatar(r.user, 20)}<div><b>${esc(r.user.name)}</b> ${esc(r.text)}</div></div>`).join('')}
      <form class="reply-form row" data-id="${s.id}"><input name="text" placeholder="Responder…" maxlength="2000" required style="flex:1"><button class="btn sm ghost">Enviar</button></form>
      ${!sent ? `<div class="row" style="margin-top:8px"><button class="btn sm" data-action="log" data-type="${s.type}" data-id="${s.itemId}">★ Avaliar também</button></div>` : ''}
    </div>
  </div>`;
}

// ---------- sugestões ----------
// Álbuns em alta de um gênero que a pessoa ainda não ouviu
async function genrePicks(genreId, heard, n = 6) {
  const r = await dz(`/chart/${genreId}/albums?limit=40`).catch(() => ({ data: [] }));
  return r.data.filter(a => !heard.has(String(a.id))).slice(0, n);
}
function heardSet(plays, entries) {
  const s = new Set();
  plays.forEach(p => { if (p.albumId) s.add(String(p.albumId)); });
  entries.forEach(e => { if (e.type === 'album') s.add(e.itemId); else if (e.item?.albumId) s.add(String(e.item.albumId)); });
  return s;
}
function sugCard(type, id, item, to) {
  return `<div class="sug">${card(type, id, item)}<button class="linkbtn" data-action="share" data-type="${type}" data-id="${id}" ${to ? `data-to="${to}"` : ''}>✉ ${to ? 'sugerir' : 'enviar para amigo'}</button></div>`;
}

async function forYouPage() {
  if (!requireLogin()) return '';
  const [d, feed] = await Promise.all([api('GET', `/api/users/${state.me.username}/listening?days=120`), api('GET', '/api/feed')]);
  const plays = d.plays || [];
  const heard = heardSet(plays, state.mine.entries);
  const genres = topGenres(plays).slice(0, 3);
  const total = genres.reduce((s, g) => s + g.n, 0) || 1;
  const picks = await Promise.all(genres.map(g => genrePicks(g.id, heard)));
  const topArtist = countBy(plays.filter(p => p.artistId), p => ({ key: p.artistId, id: p.artistId, name: p.artist }))[0];
  const related = topArtist ? (await dz(`/artist/${topArtist.id}/related?limit=8`).catch(() => ({ data: [] }))).data : [];
  const seen = new Set();
  const friendsLove = feed.filter(e => e.userId !== state.me.id && e.rating >= 4 && !heard.has(e.type === 'album' ? e.itemId : String(e.item?.albumId))
    && !seen.has(e.type + e.itemId) && seen.add(e.type + e.itemId)).slice(0, 6);
  return `
    <section class="hero"><h1>Para você</h1><p>Sugestões a partir dos gêneros e artistas que você mais ouve.</p></section>
    ${!genres.length ? `<div class="panel" style="margin-top:20px">Ainda não sei o que você gosta de ouvir. ${SP.token ? 'Ouça algumas músicas pelo player ou' : '<a href="#/spotify"><b>Conecte o Spotify</b></a> ou'} importe seu histórico na aba <a href="#/u/${state.me.username}/escuta"><b>Escuta</b></a> do seu perfil.${d.pending ? ` (Identificando gêneros de ${d.pending} músicas…)` : ''}</div>` : ''}
    ${genres.map((g, i) => picks[i].length ? section(`Porque você ouve ${esc(g.name)} <small class="muted">· ${Math.round(g.n / total * 100)}% das suas escutas</small>`,
      `<div class="grid">${picks[i].map(a => sugCard('album', a.id, albumItem(a))).join('')}</div>`, `<a href="#/genre/${g.id}">mais ${esc(g.name)} →</a>`) : '').join('')}
    ${related.length ? section(`Parecidos com ${esc(topArtist.name)}`, `<div class="grid">${related.map(artistCard).join('')}</div>`) : ''}
    ${friendsLove.length ? section('Seus amigos estão amando', `<div class="grid">${friendsLove.map(activityCard).join('')}</div>`) : ''}
  `;
}
// faixa curta para a página inicial
async function forYouTeaser() {
  if (!state.me) return '';
  try {
    const d = await api('GET', `/api/users/${state.me.username}/listening?days=60`);
    const g = topGenres(d.plays || [])[0];
    if (!g) return '';
    const picks = await genrePicks(g.id, heardSet(d.plays, state.mine.entries));
    return picks.length ? section(`Para você: mais ${esc(g.name)}`, `<div class="grid">${picks.map(a => sugCard('album', a.id, albumItem(a))).join('')}</div>`, '<a href="#/para-voce">mais sugestões →</a>') : '';
  } catch { return ''; }
}
// no perfil de um amigo: o que sugerir para ele
async function friendSuggestions(u, plays, genres) {
  const picks = await genrePicks(genres[0].id, heardSet(plays, []), 6);
  if (!picks.length || !state.me) return '';
  return section(`Sugira para ${esc(u.name.split(' ')[0])} <small class="muted">· ouve muito ${esc(genres[0].name)}</small>`,
    `<div class="grid">${picks.map(a => sugCard('album', a.id, albumItem(a), u.username)).join('')}</div>`);
}
