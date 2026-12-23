'use strict';
/*
 * Regras dos alertas (velocidade, parada fora do plano, veículo que não saiu) e o texto das mensagens.
 * Não envia nada: devolve os alertas para o servidor colocar na fila do WhatsApp.
 */
const R = Math.PI / 180;
const km = (a, b) => { const dLat = (b.lat - a.lat) * R, dLng = (b.lng - a.lng) * R; const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin(dLng / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(s)); };
const MIN = 60000;
const SPEED_EVERY_MIN = 15;     // no máximo um alerta de velocidade por veículo a cada 15 min
const STOP_RADIUS_KM = 0.15;    // parado = não saiu de um raio de 150 m
const DEPOT_KM = 0.3, CLIENT_KM = 0.25;
const FRESH_MIN = 5;            // posição mais velha que isso não gera alerta

function defaults() {
  return {
    recipients: [],
    /* limit = van (e qualquer tipo sem valor próprio); byKind = por tipo; byVehicle = limite próprio de um veículo. */
    speed: { on: true, limit: 80, byKind: { caminhao: 80 }, byVehicle: {} },
    stop: { on: true, min: 15 },
    depart: { on: true, time: '08:30' },
    quiet: { on: true, from: '06:00', to: '21:00' }
  };
}
const hhmm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m && +m[1] < 24 && +m[2] < 60 ? String(+m[1]).padStart(2, '0') + ':' + m[2] : null; };
const clampInt = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
/* Junta o que veio da página com o que já existe, validando cada campo. */
function cleanConfig(b, old) {
  const d = { ...defaults(), ...(old || {}) }, o = b || {};
  const pick = (k, f) => ({ ...d[k], ...(o[k] ? f(o[k], d[k]) : {}) });
  return {
    recipients: Array.isArray(o.recipients) ? o.recipients : d.recipients,
    speed: pick('speed', (x, p) => {
      const byKind = { ...(p.byKind || {}) }, byVehicle = { ...(p.byVehicle || {}) };
      if (x.byKind && typeof x.byKind === 'object') for (const k of ['caminhao']) if (x.byKind[k] !== undefined) byKind[k] = clampInt(x.byKind[k], 30, 150, byKind[k] || 80);
      if (x.byVehicle && typeof x.byVehicle === 'object') for (const [id, val] of Object.entries(x.byVehicle).slice(0, 100)) {
        if (!/^[a-z0-9]{1,40}$/i.test(id)) continue;
        if (val === null || val === '') delete byVehicle[id]; else byVehicle[id] = clampInt(val, 30, 150, 80);
      }
      return { on: x.on !== undefined ? !!x.on : p.on, limit: clampInt(x.limit, 30, 150, p.limit), byKind, byVehicle };
    }),
    stop: pick('stop', (x, p) => ({ on: x.on !== undefined ? !!x.on : p.on, min: clampInt(x.min, 5, 240, p.min) })),
    depart: pick('depart', (x, p) => ({ on: x.on !== undefined ? !!x.on : p.on, time: hhmm(x.time) || p.time })),
    quiet: pick('quiet', (x, p) => ({ on: x.on !== undefined ? !!x.on : p.on, from: hhmm(x.from) || p.from, to: hhmm(x.to) || p.to }))
  };
}
/* Hora de Brasília "HH:MM" e dia da semana (0 = domingo) de um instante. */
function local(t) { const d = new Date(t - 3 * 3600000); return { hm: d.toISOString().slice(11, 16), wd: d.getUTCDay(), day: d.toISOString().slice(0, 10) }; }
function inQuiet(cfg, t) {
  if (!cfg.quiet || !cfg.quiet.on) return false;
  const h = local(t).hm, a = cfg.quiet.from, b = cfg.quiet.to;
  return a <= b ? !(h >= a && h < b) : !(h >= a || h < b);
}
const mapLink = p => 'https://maps.google.com/?q=' + p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
const vname = v => v.name + (v.plate ? ' (' + v.plate + ')' : '');
const KIND_NAME = { van: 'van', caminhao: 'caminhão' };
/* Limite de velocidade do veículo: o próprio, senão o do tipo, senão o da van. */
function speedLimit(cfg, v) {
  const s = cfg.speed || {}, own = s.byVehicle && s.byVehicle[v.id];
  if (own) return { limit: own, why: 'limite deste veículo' };
  const k = v.kind || 'van', byK = k !== 'van' && s.byKind && s.byKind[k];
  return { limit: byK || s.limit, why: 'limite para ' + (KIND_NAME[k] || k) };
}

/* ---------------- cercas virtuais ---------------- */
/* Ponto dentro do polígono [[lat, lng], ...] (raio cruzando as bordas). */
function insidePoly(p, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ai, bi] = poly[i], [aj, bj] = poly[j];
    if ((ai > p.lat) !== (aj > p.lat) && p.lng < (bj - bi) * (p.lat - ai) / (aj - ai) + bi) c = !c;
  }
  return c;
}
/* A cerca vale para o veículo? vehicles vazio = todos; '@caminhao' = todos os caminhões. */
const fenceFor = (f, v) => !f.vehicles || !f.vehicles.length || f.vehicles.includes(v.id) || f.vehicles.includes('@' + (v.kind || 'van'));
/* Dentro do expediente da cerca ("Só fora do horário"): entra/sai não avisa. */
function inHours(f, t) {
  const h = local(t).hm, a = f.h1 || '07:00', b = f.h2 || '18:00';
  return a <= b ? h >= a && h < b : h >= a || h < b;
}

function createAlerts() {
  const state = new Map();   // veículo -> { speedAt, stop: { lat, lng, t, ign, sent } }
  const departSent = new Set();
  const get = id => { if (!state.has(id)) state.set(id, {}); return state.get(id); };

  /* Chamado a cada posição nova do rastreador. ctx: { depots, deliveries (do veículo, no dia) } */
  /* quiet = horário de silêncio agora: o alerta só fica registrado e NÃO conta para o intervalo de 15 min,
     para sair assim que o silêncio acabar (ou for desligado). */
  function onPosition(cfg, v, rec, ctx, now, quiet) {
    const out = [];
    if (!rec || now - rec.at > FRESH_MIN * MIN) return out;
    const s = get(v.id), p = { lat: rec.lat, lng: rec.lng };
    const hm = new Date(rec.at - 3 * 3600000).toISOString().slice(11, 16);
    const due = t => !t || rec.at - t >= SPEED_EVERY_MIN * MIN;
    const lim = speedLimit(cfg, v);
    if (cfg.speed.on && rec.speed > lim.limit && (quiet ? due(s.speedLogAt) && due(s.speedAt) : due(s.speedAt))) {
      s.speedLogAt = rec.at;
      if (!quiet) s.speedAt = rec.at;
      out.push({ kind: 'velocidade', vehicleId: v.id, at: rec.at, detail: rec.speed + ' km/h (limite ' + lim.limit + ')',
        text: '*Velocidade acima do limite*\n' + vname(v) + '\n' + rec.speed + ' km/h às ' + hm + ', ' + lim.why + ': ' + lim.limit + ' km/h' + (rec.address ? '\n' + rec.address : '') + '\nVer no mapa: ' + mapLink(p) });
    }
    /* Cercas: compara com a posição anterior. A primeira posição só marca onde está, sem avisar. */
    s.fences = s.fences || {};
    for (const f of ctx.fences || []) {
      if (f.on === false || !Array.isArray(f.pts) || f.pts.length < 3 || !fenceFor(f, v)) continue;
      const ins = insidePoly(p, f.pts), st = s.fences[f.id];
      if (!st) { s.fences[f.id] = { ins, since: rec.at, staySent: false }; continue; }
      const r = f.rules || {}, off = r.hours && !inHours(f, rec.at);
      if (ins !== st.ins) {
        st.ins = ins; st.since = rec.at; st.staySent = false;
        if ((ins ? r.in : r.out) && (!r.hours || off)) {
          const verb = ins ? 'Entrou em ' : 'Saiu de ';
          out.push({ kind: 'cerca', vehicleId: v.id, at: rec.at, detail: (ins ? 'entrou em ' : 'saiu de ') + f.name + (off ? ' (fora do horário)' : ''), urgent: !!r.hours,
            text: '*Cerca: ' + (ins ? 'entrou' : 'saiu') + (off ? ' fora do horário' : '') + '*\n' + vname(v) + '\n' + verb + f.name + ' às ' + hm + (off ? '\nExpediente da cerca: ' + f.h1 + ' às ' + f.h2 : '') + (rec.address ? '\n' + rec.address : '') + '\nVer no mapa: ' + mapLink(p) });
        }
      } else if (ins && r.stay && !st.staySent && rec.at - st.since >= (f.stay || 30) * MIN) {
        st.staySent = true;
        const mins = Math.round((rec.at - st.since) / MIN), since = new Date(st.since - 3 * 3600000).toISOString().slice(11, 16);
        out.push({ kind: 'cerca', vehicleId: v.id, at: rec.at, detail: 'há ' + mins + ' min em ' + f.name,
          text: '*Cerca: muito tempo dentro*\n' + vname(v) + '\nEm ' + f.name + ' há ' + mins + ' min, desde ' + since + (rec.address ? '\n' + rec.address : '') + '\nVer no mapa: ' + mapLink(p) });
      }
    }
    /* Parada: mesma área, velocidade zero. Recomeça quando anda ou sai do raio. */
    if (rec.speed > 3 || !s.stop || km(s.stop, p) > STOP_RADIUS_KM) s.stop = rec.speed > 3 ? null : { ...p, t: rec.at, sent: false };
    if (s.stop) s.stop.ign = rec.ignition;
    if (cfg.stop.on && s.stop && !s.stop.sent && !(quiet && s.stop.logged) && rec.at - s.stop.t >= cfg.stop.min * MIN) {
      const nearDepot = (ctx.depots || []).some(d => km(d, s.stop) <= DEPOT_KM);
      const nearClient = (ctx.deliveries || []).some(d => Number.isFinite(d.lat) && km(d, s.stop) <= CLIENT_KM);
      if (quiet) s.stop.logged = true; else s.stop.sent = true;
      if (!nearDepot && !nearClient) {
        const since = new Date(s.stop.t - 3 * 3600000).toISOString().slice(11, 16), mins = Math.round((rec.at - s.stop.t) / MIN);
        out.push({ kind: 'parada', vehicleId: v.id, at: rec.at, detail: 'Parado há ' + mins + ' min',
          text: '*Parada fora do plano*\n' + vname(v) + '\nParado há ' + mins + ' min, desde ' + since + '\nLonge do depósito e dos clientes do dia\nMotor ' + (rec.ignition ? 'ligado' : 'desligado') + (rec.address ? '\n' + rec.address : '') + '\nVer no mapa: ' + mapLink(s.stop) });
      }
    }
    return out;
  }
  /* Chamado a cada minuto. list: [{ vehicle, departed, deliveries }] dos veículos com entregas hoje. */
  function onMinute(cfg, list, now) {
    const out = [], L = local(now);
    if (!cfg.depart.on || L.wd === 0 || L.hm < cfg.depart.time) return out;
    for (const x of list) {
      const key = x.vehicle.id + '@' + L.day;
      if (departSent.has(key) || x.departed || !x.deliveries) continue;
      departSent.add(key);
      out.push({ kind: 'nao_saiu', vehicleId: x.vehicle.id, at: now, detail: x.deliveries + ' entregas',
        text: '*Veículo não saiu*\n' + vname(x.vehicle) + '\nAinda no depósito às ' + cfg.depart.time + '\n' + x.deliveries + (x.deliveries === 1 ? ' entrega programada' : ' entregas programadas') + ' para hoje' +
          (x.shift === undefined ? '' : x.shift && x.shift.startAt ? '\nMotorista iniciou o dia às ' + local(x.shift.startAt).hm : '\nMotorista ainda não iniciou o dia') });
    }
    if (departSent.size > 500) departSent.clear();
    return out;
  }
  return { onPosition, onMinute };
}

/* Simulação: um alerta de cada tipo com os veículos de verdade e a posição atual deles, marcado como simulação. */
function simulate(cfg, list, now) {
  const tag = '*[SIMULAÇÃO - TESTE]*\n';
  const hm = t => new Date(t - 3 * 3600000).toISOString().slice(11, 16);
  const withPos = list.filter(x => x.rec && Number.isFinite(x.rec.lat));
  if (!withPos.length) return [];
  const pick = i => withPos[i % withPos.length];
  const fast = [...withPos].sort((a, b) => (b.rec.speed || 0) - (a.rec.speed || 0))[0];
  const others = withPos.filter(x => x !== fast), stopV = others[0] || fast, departV = others[1] || pick(2);
  const fl = speedLimit(cfg, fast.vehicle), speed = Math.max(fast.rec.speed || 0, fl.limit + 12);
  const out = [];
  out.push({ kind: 'velocidade', vehicleId: fast.vehicle.id, at: now, detail: speed + ' km/h (simulação)',
    text: tag + '*Velocidade acima do limite*\n' + vname(fast.vehicle) + '\n' + speed + ' km/h às ' + hm(now) + ', ' + fl.why + ': ' + fl.limit + ' km/h' + (fast.rec.address ? '\n' + fast.rec.address : '') + '\nVer no mapa: ' + mapLink(fast.rec) });
  out.push({ kind: 'parada', vehicleId: stopV.vehicle.id, at: now, detail: 'Parado há ' + cfg.stop.min + ' min (simulação)',
    text: tag + '*Parada fora do plano*\n' + vname(stopV.vehicle) + '\nParado há ' + cfg.stop.min + ' min, desde ' + hm(now - cfg.stop.min * MIN) + '\nLonge do depósito e dos clientes do dia\nMotor ' + (stopV.rec.ignition ? 'ligado' : 'desligado') + (stopV.rec.address ? '\n' + stopV.rec.address : '') + '\nVer no mapa: ' + mapLink(stopV.rec) });
  out.push({ kind: 'nao_saiu', vehicleId: departV.vehicle.id, at: now, detail: (departV.deliveries || 0) + ' entregas (simulação)',
    text: tag + '*Veículo não saiu*\n' + vname(departV.vehicle) + '\nAinda no depósito às ' + cfg.depart.time + '\n' + (departV.deliveries || 0) + ((departV.deliveries || 0) === 1 ? ' entrega programada' : ' entregas programadas') + ' para hoje' });
  return out;
}

module.exports = { createAlerts, cleanConfig, defaults, inQuiet, local, simulate, speedLimit, insidePoly, fenceFor };
