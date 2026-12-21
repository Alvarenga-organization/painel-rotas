'use strict';
/*
 * Histórico do rastreador: cada posição nova que a A3 manda (DataGps diferente) vira um ponto gravado,
 * e o plano de cada veículo no dia é guardado na hora em que ele sai do depósito (o "projetado").
 * - Com Postgres: tabelas painel_posicoes e painel_planos, fora do estado do painel (que é gravado inteiro a cada mudança).
 * - Sem banco: arquivos .jsonl na pasta DATA_DIR/historico (uso local).
 * Pontos e planos mais velhos que HISTORICO_DIAS (padrão 90) são apagados.
 */
const fs = require('fs');
const path = require('path');

const DAY_MS = 86400000;
/* Dia de Brasília (UTC-3, sem horário de verão) de um instante. */
const dayOf = t => new Date(t - 3 * 3600000).toISOString().slice(0, 10);
const dayStart = day => Date.parse(day + 'T00:00:00-03:00');

function pgHistory(pool, keepDays) {
  let ready = null;
  const setup = () => ready || (ready = (async () => {
    await pool.query('create table if not exists painel_posicoes (placa text not null, em timestamptz not null, lat double precision not null, lng double precision not null, vel smallint not null default 0, ign smallint, primary key (placa, em))');
    await pool.query('create table if not exists painel_planos (chave text primary key, criado_em timestamptz not null default now(), dados jsonb not null)');
  })().catch(e => { ready = null; throw e; }));
  return {
    kind: 'banco',
    async add(points) {
      if (!points.length) return;
      await setup();
      await pool.query(
        'insert into painel_posicoes (placa, em, lat, lng, vel, ign) select * from unnest($1::text[], $2::timestamptz[], $3::float8[], $4::float8[], $5::int2[], $6::int2[]) on conflict do nothing',
        [points.map(p => p.plate), points.map(p => new Date(p.at).toISOString()), points.map(p => p.lat), points.map(p => p.lng), points.map(p => p.speed), points.map(p => p.ignition == null ? null : p.ignition ? 1 : 0)]);
    },
    async day(plate, day) {
      await setup();
      const from = dayStart(day);
      const r = await pool.query('select (extract(epoch from em) * 1000)::bigint as t, lat, lng, vel, ign from painel_posicoes where placa = $1 and em >= $2 and em < $3 order by em', [plate, new Date(from).toISOString(), new Date(from + DAY_MS).toISOString()]);
      return r.rows.map(x => [Number(x.t), x.lat, x.lng, x.vel, x.ign]);
    },
    async since() {
      await setup();
      const r = await pool.query('select min(em) as m from painel_posicoes');
      return r.rows[0].m ? dayOf(new Date(r.rows[0].m).getTime()) : null;
    },
    async savePlan(key, plan) {
      await setup();
      await pool.query('insert into painel_planos (chave, dados) values ($1, $2::jsonb) on conflict (chave) do nothing', [key, JSON.stringify(plan)]);
    },
    async getPlan(key) {
      await setup();
      const r = await pool.query('select dados from painel_planos where chave = $1', [key]);
      return r.rows.length ? r.rows[0].dados : null;
    },
    async prune() {
      await setup();
      const limit = new Date(Date.now() - keepDays * DAY_MS).toISOString();
      await pool.query('delete from painel_posicoes where em < $1', [limit]);
      await pool.query('delete from painel_planos where criado_em < $1', [limit]);
    }
  };
}

function fileHistory(dir, keepDays) {
  const safe = s => String(s).replace(/[^A-Za-z0-9@_-]/g, '');
  const posFile = (plate, day) => path.join(dir, 'pos-' + safe(plate) + '-' + day + '.jsonl');
  const planFile = key => path.join(dir, 'plano-' + safe(key) + '.json');
  const mk = () => fs.mkdirSync(dir, { recursive: true });
  return {
    kind: 'arquivo',
    async add(points) {
      if (!points.length) return;
      mk();
      for (const p of points) fs.appendFileSync(posFile(p.plate, dayOf(p.at)), JSON.stringify([p.at, p.lat, p.lng, p.speed, p.ignition == null ? null : p.ignition ? 1 : 0]) + '\n');
    },
    async day(plate, day) {
      let text = '';
      try { text = fs.readFileSync(posFile(plate, day), 'utf8'); } catch (e) { return []; }
      const seen = new Set(), out = [];
      for (const line of text.split('\n')) {
        if (!line) continue;
        try { const p = JSON.parse(line), k = p[0] + '|' + p[1] + '|' + p[2]; if (!seen.has(k)) { seen.add(k); out.push(p); } } catch (e) { /* linha cortada */ }
      }
      return out.sort((a, b) => a[0] - b[0]);
    },
    async since() {
      let days = [];
      try { days = fs.readdirSync(dir).map(f => (f.match(/^pos-.+-(\d{4}-\d{2}-\d{2})\.jsonl$/) || [])[1]).filter(Boolean); } catch (e) { /* sem pasta */ }
      return days.length ? days.sort()[0] : null;
    },
    async savePlan(key, plan) {
      mk();
      const f = planFile(key);
      if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ ...plan, savedAt: Date.now() }));
    },
    async getPlan(key) {
      try { return JSON.parse(fs.readFileSync(planFile(key), 'utf8')); } catch (e) { return null; }
    },
    async prune() {
      const limit = dayOf(Date.now() - keepDays * DAY_MS);
      let files = [];
      try { files = fs.readdirSync(dir); } catch (e) { return; }
      for (const f of files) {
        const d = (f.match(/(\d{4}-\d{2}-\d{2})\.jsonl?$/) || f.match(/@(\d{4}-\d{2}-\d{2})\.json$/) || [])[1];
        if (d && d < limit) fs.rmSync(path.join(dir, f), { force: true });
      }
    }
  };
}

function createHistory({ pool, dataDir, keepDays }) {
  const keep = Math.max(1, Number(keepDays) || 90);
  return pool ? pgHistory(pool, keep) : fileHistory(path.join(dataDir, 'historico'), keep);
}

module.exports = { createHistory, dayOf, dayStart };
