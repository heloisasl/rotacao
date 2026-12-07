// Rotação — armazenamento.
// Sem DATABASE_URL: tudo num arquivo (data/db.json), bom para rodar no próprio computador.
// Com DATABASE_URL: PostgreSQL (Neon, Supabase…). Cada registro vira uma linha da tabela "docs",
// e só o que mudou é gravado. Os dados ficam também em memória para o site responder rápido.
const fs = require('fs');
const path = require('path');

// como identificar cada item de cada coleção
const KEYS = {
  users: u => u.id,
  entries: e => e.id,
  watchlist: w => `${w.userId}:${w.type}:${w.itemId}`,
  lists: l => l.id,
  follows: f => `${f.follower}:${f.following}`,
  shares: s => s.id,
};
const empty = () => ({ users: [], sessions: {}, entries: [], watchlist: [], lists: [], follows: [], plays: [], shares: [], usage: {}, videos: {}, config: {} });

function createStore({ databaseUrl, dataDir }) {
  const file = path.join(dataDir, 'db.json');
  let db = null, timer = null, running = null;
  let pool = null;
  const saved = new Map();          // coleção -> Map(id -> JSON gravado)
  let dirtyPlays = new Set();       // escutas novas ou alteradas (são muitas: não comparamos todas)
  let deletedPlays = new Set();
  const snap = c => saved.get(c) || saved.set(c, new Map()).get(c);

  // ---------- leitura ----------
  async function load() {
    if (!databaseUrl) {
      let d = {};
      try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      db = { ...empty(), ...d };
      if (!d.config) { try { db.config = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')); } catch {} }
      return db;
    }
    const { Pool } = require('pg');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(databaseUrl);
    pool = new Pool({ connectionString: databaseUrl, ssl: local ? false : { rejectUnauthorized: false }, max: Number(process.env.PG_POOL_MAX) || 3 });
    pool.on('error', err => console.error('PostgreSQL:', err.message));
    await pool.query('create table if not exists docs (coll text not null, id text not null, data jsonb not null, primary key (coll, id))');
    const { rows } = await pool.query('select coll, id, data from docs');
    db = empty();
    for (const r of rows) {
      if (r.coll === 'plays') { db.plays.push(r.data); continue; }
      if (r.coll === 'sessions') db.sessions[r.id] = r.data;
      else if (r.coll === 'usage') db.usage[r.id] = r.data;
      else if (r.coll === 'videos') db.videos[r.id] = r.data;
      else if (r.coll === 'config') db.config = r.data;
      else if (KEYS[r.coll]) db[r.coll].push(r.data);
      else continue;
      snap(r.coll).set(r.id, JSON.stringify(r.data));
    }
    // a primeira conta criada é a administradora: a ordem importa
    db.users.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    db.plays.sort((a, b) => a.playedAt.localeCompare(b.playedAt));
    console.log(`PostgreSQL: ${rows.length} registros carregados`);
    return db;
  }

  // ---------- gravação ----------
  function writeFile() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(db));
    fs.renameSync(file + '.tmp', file);
  }
  function currentDocs() {
    const out = new Map();
    for (const [c, k] of Object.entries(KEYS)) out.set(c, new Map(db[c].map(x => [k(x), JSON.stringify(x)])));
    out.set('sessions', new Map(Object.entries(db.sessions).map(([k, v]) => [k, JSON.stringify(v)])));
    out.set('usage', new Map(Object.entries(db.usage).map(([k, v]) => [k, JSON.stringify(v)])));
    out.set('videos', new Map(Object.entries(db.videos).map(([k, v]) => [k, JSON.stringify(v)])));
    out.set('config', new Map([['app', JSON.stringify(db.config || {})]]));
    return out;
  }
  async function writePg() {
    const ups = [], dels = [];
    for (const [c, cur] of currentDocs()) {
      const old = snap(c);
      for (const [id, j] of cur) if (old.get(id) !== j) ups.push([c, id, j]);
      for (const id of old.keys()) if (!cur.has(id)) dels.push([c, id]);
    }
    const plays = dirtyPlays, gone = deletedPlays;
    dirtyPlays = new Set(); deletedPlays = new Set();
    for (const p of plays) ups.push(['plays', p.id, JSON.stringify(p)]);
    for (const id of gone) dels.push(['plays', id]);
    if (!ups.length && !dels.length) return;
    const client = await pool.connect();
    try {
      await client.query('begin');
      for (let i = 0; i < ups.length; i += 1000) {
        const part = ups.slice(i, i + 1000);
        await client.query(
          'insert into docs (coll, id, data) select * from unnest($1::text[], $2::text[], $3::jsonb[]) on conflict (coll, id) do update set data = excluded.data',
          [part.map(u => u[0]), part.map(u => u[1]), part.map(u => u[2])]);
      }
      for (let i = 0; i < dels.length; i += 1000) {
        const part = dels.slice(i, i + 1000);
        await client.query('delete from docs where (coll, id) in (select * from unnest($1::text[], $2::text[]))', [part.map(d => d[0]), part.map(d => d[1])]);
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => {});
      plays.forEach(p => dirtyPlays.add(p)); gone.forEach(id => deletedPlays.add(id));   // tenta de novo depois
      throw err;
    } finally { client.release(); }
    for (const [c, id, j] of ups) if (c !== 'plays') snap(c).set(id, j);
    for (const [c, id] of dels) if (c !== 'plays') snap(c).delete(id);
  }
  async function run() {
    timer = null;
    if (running) { save(); return; }
    running = (async () => {
      try { databaseUrl ? await writePg() : writeFile(); }
      catch (err) { console.error('Erro ao salvar (vou tentar de novo em 10s):', err.message); clearTimeout(timer); timer = setTimeout(run, 10000); }
    })();
    await running;
    running = null;
  }
  // agenda uma gravação (junta várias mudanças seguidas numa só)
  function save() { if (!timer) timer = setTimeout(run, databaseUrl ? 500 : 300); }
  async function flush() {
    clearTimeout(timer); timer = null;
    if (running) await running;
    databaseUrl ? await writePg() : writeFile();
  }

  // ---------- restauração de backup ----------
  async function restore(data) {
    await flush();
    const fresh = { ...empty(), ...data, sessions: {} };
    for (const k of Object.keys(db)) delete db[k];
    Object.assign(db, fresh);
    if (databaseUrl) {
      await pool.query('delete from docs');
      saved.clear();
      dirtyPlays = new Set(db.plays); deletedPlays = new Set();
    }
    await flush();
  }

  return {
    load, save, flush, restore,
    markPlay: p => { if (databaseUrl) dirtyPlays.add(p); },
    dropPlay: p => { if (databaseUrl) { dirtyPlays.delete(p); deletedPlays.add(p.id); } },
    mode: databaseUrl ? 'postgres' : 'arquivo',
  };
}

module.exports = { createStore };
