'use strict';
/*
 * Rastreador A3: lê a última posição de cada veículo na API da A3 Rastreadores.
 * Só conversão de dados e a consulta; quem decide o que fazer com a posição é o server.js.
 * Cada registro traz DataGps ("17-12-2026 09:07:50", horário de Brasília), Placa, ignicao,
 * latitude, longitude, localizacao (endereço) e velocidade ("46 km/h"), tudo como texto.
 */
const plain = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const plateKey = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/* O token costuma ser colado com aspas, espaços ou a palavra "Bearer" junto. */
const cleanToken = s => String(s || '').trim().replace(/^bearer\s+/i, '').replace(/["'“”‘’\s]/g, '');
const toNum = v => { const m = String(v == null ? '' : v).replace(',', '.').match(/-?\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };

function parseDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})[ T]+(\d{2}):(\d{2})(?::(\d{2}))?/), y, mo, d;
  if (m) [, d, mo, y] = m;
  else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T]+(\d{2}):(\d{2})(?::(\d{2}))?/))) [, y, mo, d] = m;
  else return null;
  const t = Date.parse(y + '-' + mo + '-' + d + 'T' + m[4] + ':' + m[5] + ':' + (m[6] || '00') + '-03:00');
  return Number.isFinite(t) ? t : null;
}
/* true = ligada, false = desligada, null = não informado */
function parseIgnition(v) {
  const s = plain(v);
  if (/^(1|true|on|sim|s|ligad[ao])$/.test(s)) return true;
  if (/^(0|false|off|nao|n|desligad[ao])$/.test(s)) return false;
  return null;
}
/* A lista pode vir direta ou dentro de um objeto ({ dados: [...] }). */
function findList(j, depth = 0) {
  if (Array.isArray(j)) return j;
  if (j && typeof j === 'object' && depth < 3) for (const v of Object.values(j)) { const l = findList(v, depth + 1); if (l) return l; }
  return null;
}
/* Resposta da API -> Map(placa -> { lat, lng, at, speed, ignition, address }), descartando registros sem posição válida. */
function parseResponse(j, now = Date.now()) {
  const list = findList(j);
  if (!list) throw new Error('resposta em formato inesperado');
  const out = new Map();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const r = {}; for (const [k, v] of Object.entries(row)) r[plain(k).replace(/[^a-z]/g, '')] = v;
    const plate = plateKey(r.placa), lat = toNum(r.latitude), lng = toNum(r.longitude), at = parseDate(r.datagps);
    if (!plate || lat === null || lng === null || at === null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) continue;
    const rec = { lat, lng, at: Math.min(at, now), speed: Math.max(0, Math.round(toNum(r.velocidade) || 0)), ignition: parseIgnition(r.ignicao), address: String(r.localizacao || '').trim().slice(0, 200) };
    const cur = out.get(plate);
    if (!cur || rec.at > cur.at) out.set(plate, rec);
  }
  return out;
}
async function fetchPositions(url, token) {
  /* redirect: 'error' para o token nunca ir parar em outro endereço. */
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!r.ok) { const e = new Error('http ' + r.status); e.status = r.status; throw e; }
  return parseResponse(await r.json());
}
module.exports = { plateKey, cleanToken, parseDate, parseIgnition, parseResponse, fetchPositions };
