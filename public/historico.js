'use strict';
/* Histórico dos veículos: trajeto gravado do rastreador, reprodução animada, velocidades e projetado x realizado. */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) { if (c == null || c === false) continue; n.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return n;
}
async function api(path) {
  const r = await fetch(path);
  let j = {}; try { j = await r.json(); } catch (e) { /* sem corpo */ }
  if (r.status === 401) location.replace('/login?expirou');
  if (!r.ok) throw new Error(j.error || 'Erro ' + r.status);
  return j;
}
const TZ = 'America/Sao_Paulo';
const COLORS = ['#1456d6', '#d9570b', '#8a3fd1', '#0b8aa6', '#c04fa8', '#7a4a2a', '#3a4a9c', '#455a64'];
const BANDS = ['#7fb2e0', '#1456d6', '#0b2a66', '#c04fa8'];
const MIN = 60000;
const hm = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dur = m => (m < 60 ? Math.round(m) + ' min' : Math.floor(m / 60) + 'h' + String(Math.round(m % 60)).padStart(2, '0'));
const kmTxt = k => k.toFixed(1).replace('.', ',');
const todayBR = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
const dayStart = d => Date.parse(d + 'T00:00:00-03:00');
const fmtDay = d => d.split('-').reverse().join('/');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* sem armazenamento */ } } };

/* Hora de Brasília (UTC-3, sem horário de verão) como texto "2026-12-22T08:00", e de volta. */
const HOUR = 3600000, DAY = 86400000, MAX_RANGE = 3 * DAY;
const brt = t => new Date(t - 3 * HOUR).toISOString().slice(0, 16);
const fromBrt = s => Date.parse(s + ':00-03:00');
const dayOfT = t => brt(t).slice(0, 10);
const ddmm = d => d.slice(8, 10) + '/' + d.slice(5, 7);
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const weekday = d => WEEK[new Date(d + 'T12:00:00Z').getUTCDay()];

const params = new URLSearchParams(location.search);
const S = {
  vid: params.get('v') || '', from: 0, to: 0, cmpDay: '', data: null, A: null, C: {},
  lo: 0, hi: 0, t: 0, playing: false, rate: 300, timer: null,
  limit: Math.min(150, Math.max(20, Number(store.get('hist.limite')) || 80)), runs: []
};
/* Período da URL: ?de=...&ate=..., ou o antigo ?d=dia (dia inteiro). Sem nada: hoje até agora. */
{
  const de = fromBrt(params.get('de') || ''), ate = fromBrt(params.get('ate') || ''), d = params.get('d');
  if (de && ate && ate > de && ate - de <= MAX_RANGE) { S.from = de; S.to = ate; }
  else if (/^\d{4}-\d{2}-\d{2}$/.test(d || '')) { S.from = dayStart(d); S.to = Math.min(Date.now(), S.from + DAY - MIN); }
  else { S.from = dayStart(todayBR()); S.to = Date.now(); }
}
const multi = () => dayOfT(S.from) !== dayOfT(S.to);
/* Com mais de um dia no período, os horários levam a data junto. */
const tm = t => (multi() ? ddmm(dayOfT(t)) + ' ' : '') + hm(t);

/* ---------------- mapa ---------------- */
const map = L.map('hmap', { zoomControl: true }).setView([-22.79, -50.2], 11);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'origin' }).addTo(map);
const gPlan = L.layerGroup().addTo(map), gStops = L.layerGroup().addTo(map), gFix = L.layerGroup().addTo(map);
const trail = BANDS.map((c, i) => L.polyline([], { color: c, weight: i === 3 ? 6 : 5, opacity: 0.95, lineCap: 'round', lineJoin: 'round' }).addTo(map));
const car = L.circleMarker([0, 0], { radius: 8, weight: 3, color: '#fff', fillOpacity: 1 });
const carTip = L.tooltip({ permanent: true, direction: 'right', offset: [10, 0], className: 'vtag' });

/* ---------------- dados ---------------- */
async function load() {
  stop();
  renderRange();
  $('#since').textContent = 'Carregando...';
  try {
    S.data = await api('/api/history?vehicle=' + encodeURIComponent(S.vid) + '&from=' + brt(S.from) + '&to=' + brt(S.to));
  } catch (e) { $('#since').textContent = e.message; return; }
  S.vid = S.data.vehicle.id;
  history.replaceState(null, '', '?v=' + encodeURIComponent(S.vid) + '&de=' + brt(S.from) + '&ate=' + brt(S.to));
  analyzeAll();
  renderChips();
  $('#since').textContent = S.data.since ? 'Gravando o trajeto desde ' + fmtDay(S.data.since) : 'O trajeto começa a ser gravado com o rastreador ligado';
  setRange();
  drawStatic();
  const pts = S.A.pts;
  if (pts.length) map.fitBounds(L.latLngBounds(pts.map(p => [p.lat, p.lng])).pad(0.1), { maxZoom: 15 });
  else if (S.data.plan && S.data.plan.stops.length) map.fitBounds(L.latLngBounds(S.data.plan.stops.map(p => [p.lat, p.lng])).pad(0.2), { maxZoom: 15 });
}
const colorOf = v => (v ? COLORS[v.index % COLORS.length] : '#7b8a96');
function renderChips() {
  const list = S.data.vehicles.filter(v => v.active || v.id === S.vid);
  $('#vchips').replaceChildren(...list.map(v => h('button', { type: 'button', class: 'vchip', 'aria-pressed': String(v.id === S.vid), onclick: () => { if (v.id !== S.vid) { S.vid = v.id; load(); } } },
    h('i', { style: 'background:' + colorOf(v) }), v.name, v.plate ? h('small', {}, v.plate) : null)));
}

/* ---------------- análise ---------------- */
/* O trajeto inteiro do período (paradas, velocidades, números) e, para cada dia, o projetado x realizado daquele dia. */
function analyzeAll() {
  const d = S.data, plans = d.plans || [{ day: d.day, plan: d.plan, planSaved: d.planSaved, deliveries: d.deliveries }];
  S.A = Trajeto.analyze({ points: d.points, depots: d.depots, deliveries: plans.flatMap(p => p.deliveries), plan: null });
  S.C = {};
  for (const p of plans) {
    const a = dayStart(p.day), b = a + DAY;
    S.C[p.day] = Object.assign(Trajeto.analyze({ points: d.points.filter(x => x[0] >= a && x[0] < b), depots: d.depots, deliveries: p.deliveries, plan: p.plan }), { info: p });
  }
  /* Cada parada recebe o "previsto" do plano do seu dia. */
  for (const s of S.A.stops) {
    const c = S.C[dayOfT(s.t)], m = c && c.stops.find(x => x.t === s.t);
    s.planned = !!(m && m.planned); s.planAt = m ? m.planAt : null;
  }
  S.A.missed = plans.flatMap(p => S.C[p.day].missed);
  const days = plans.map(p => p.day);
  if (!days.includes(S.cmpDay)) S.cmpDay = [...days].reverse().find(x => S.C[x].pts.length || (S.C[x].info.plan)) || days[days.length - 1];
}
const cmp = () => S.C[S.cmpDay];

/* ---------------- período e trilha ---------------- */
function setRange() {
  const pts = S.A.pts;
  let lo = pts.length ? pts[0].t : S.from, hi = pts.length ? pts[pts.length - 1].t : S.to;
  if (hi <= lo) hi = lo + MIN;
  S.lo = lo; S.hi = hi;
  S.t = S.to >= Date.now() - 10 * MIN ? hi : lo + (hi - lo) * 0.5;
  if (!pts.length) S.t = lo;
  const seek = $('#seek'); seek.min = lo; seek.max = hi; seek.step = 1000;
  $('#rangetxt').textContent = 'Linha do tempo · ' + tm(lo) + ' a ' + tm(hi);
  buildRuns(); drawSpark(); drawStopsTable(); drawCmpDays(); drawCompare(); drawStatic(); drawFenceVisits(); update();
}
const band = v => (v <= 40 ? 0 : v <= 70 ? 1 : v <= S.limit ? 2 : 3);
/* Trechos seguidos da mesma faixa de velocidade, com o horário de cada ponto. */
function buildRuns() {
  const pts = S.A.pts, runs = [];
  let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (b.t < S.lo || a.t > S.hi || (a.v === 0 && b.v === 0) || b.t - a.t > 10 * MIN) { cur = null; continue; }
    const bd = band(b.v);
    if (!cur || cur.band !== bd) { cur = { band: bd, ll: [[a.lat, a.lng]], ts: [a.t] }; runs.push(cur); }
    if (b.path) {
      /* Pelo caminho da rua: cada vértice ganha um horário proporcional à distância percorrida. */
      const total = Trajeto.pathKm(b.path) || 1; let d = 0;
      b.path.forEach((c, k) => { if (k) d += Trajeto.km(b.path[k - 1], c); cur.ll.push([c.lat, c.lng]); cur.ts.push(a.t + (b.t - a.t) * Math.min(1, d / total)); });
    }
    cur.ll.push([b.lat, b.lng]); cur.ts.push(b.t);
  }
  S.runs = runs;
}
function drawStatic() {
  gPlan.clearLayers(); gFix.clearLayers();
  const plan = cmp() && cmp().info.plan;
  if (plan && $('#show-plan').checked) {
    if (plan.geometry && plan.geometry.length > 1) L.polyline(plan.geometry, { color: '#3d4b57', weight: 3, opacity: 0.8, dashArray: '8 8' }).addTo(gPlan);
    plan.stops.forEach((p, i) => L.circleMarker([p.lat, p.lng], { radius: 7, weight: 2, color: '#3d4b57', fillColor: '#fff', fillOpacity: 1 }).bindTooltip((i + 1) + '. ' + p.client).addTo(gPlan));
  }
  for (const f of S.data.fences || []) L.polygon(f.pts, { color: f.color, weight: 2, dashArray: '8 6', fillOpacity: 0.08, interactive: false }).addTo(gFix);
  for (const d of S.data.depots) L.marker([d.lat, d.lng], { icon: L.divIcon({ className: '', html: '<span style="display:flex;width:22px;height:22px;border-radius:5px;background:#12202b;color:#fff;font:700 11px var(--f-display);align-items:center;justify-content:center;border:2px solid #fff">D</span>', iconSize: [22, 22] }) }).bindTooltip(d.name || 'Depósito').addTo(gFix);
}

/* ---------------- cercas: quando entrou e saiu ---------------- */
function insidePoly(p, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ai, bi] = poly[i], [aj, bj] = poly[j];
    if ((ai > p.lat) !== (aj > p.lat) && p.lng < (bj - bi) * (p.lat - ai) / (aj - ai) + bi) c = !c;
  }
  return c;
}
function drawFenceVisits() {
  const fs = S.data.fences || [], pts = S.A.pts, rows = [];
  for (const f of fs) {
    let cur = null;
    pts.forEach((p, i) => {
      const ins = insidePoly(p, f.pts);
      if (ins && !cur) cur = { f, a: i === 0 ? null : p.t, b: null };
      if (!ins && cur) { cur.b = p.t; rows.push(cur); cur = null; }
    });
    if (cur) rows.push(cur);
  }
  rows.sort((x, y) => (x.a || S.lo) - (y.a || S.lo));
  $('#fbox').hidden = !fs.length;
  const cell = (t, edge) => h('td', { class: 'nm' }, t ? h('button', { type: 'button', class: 'tbtn', onclick: () => { stop(); S.t = t + 1000; update(); } }, tm(t)) : edge);
  $('#fences').replaceChildren(...(rows.length ? rows.map(r => h('tr', {},
    h('td', {}, h('span', { style: 'display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;background:' + r.f.color }), r.f.name),
    cell(r.a, 'já estava'), cell(r.b, 'ainda dentro'),
    h('td', { class: 'nm' }, dur(Math.round(((r.b || S.hi) - (r.a || S.lo)) / MIN))))) :
    [h('tr', {}, h('td', { colspan: 4, class: 'empty' }, pts.length ? 'Não passou por nenhuma cerca no período.' : 'Sem posições gravadas neste período.'))]));
}

/* ---------------- quadro a quadro ---------------- */
function update() {
  const t = S.t, pts = S.A.pts;
  $('#seek').value = t;
  $('#clock').textContent = pts.length ? tm(t) : '--:--';
  // trilha até t
  const parts = BANDS.map(() => []);
  for (const r of S.runs) {
    if (r.ts[0] > t) break;
    if (r.ts[r.ts.length - 1] <= t) { parts[r.band].push(r.ll); continue; }
    let k = 1; while (k < r.ts.length && r.ts[k] <= t) k++;
    const p = Trajeto.at(pts, t), seg = r.ll.slice(0, k);
    if (p) seg.push([p.lat, p.lng]);
    if (seg.length > 1) parts[r.band].push(seg);
  }
  trail.forEach((pl, i) => pl.setLatLngs(parts[i]));
  // veículo
  const p = Trajeto.at(pts, t), v = S.data.vehicles.find(x => x.id === S.vid);
  if (p) {
    car.setLatLng([p.lat, p.lng]).setStyle({ fillColor: colorOf(v) });
    if (!map.hasLayer(car)) car.addTo(map).bindTooltip(carTip);
    car.setTooltipContent((S.data.vehicle.plate || S.data.vehicle.name) + ' · ' + p.v + ' km/h');
  } else if (map.hasLayer(car)) car.remove();
  const stEl = $('#status');
  if (!p) { stEl.className = 'st sem'; stEl.textContent = 'Sem posições'; }
  else if (p.v > 0) { stEl.className = 'st andando'; stEl.textContent = 'Andando'; }
  else if (p.ign) { stEl.className = 'st parado'; stEl.textContent = 'Parado ligado'; }
  else { stEl.className = 'st desligado'; stEl.textContent = 'Desligado'; }
  // paradas até t
  gStops.clearLayers();
  if ($('#show-stops').checked) for (const s of S.A.stops) {
    if (s.t < S.lo || s.t > S.hi || s.kind === 'deposito') continue;
    const on = s.ignMin > 5, past = s.t <= t;
    L.circleMarker([s.lat, s.lng], { radius: 7, weight: 2, color: on ? '#8a6d00' : '#fff', fillColor: on ? '#f2c200' : '#d92d20', fillOpacity: past ? 1 : 0.35, opacity: past ? 1 : 0.35 })
      .bindTooltip(s.name + ' · ' + tm(s.t) + ' · ' + dur(s.min)).addTo(gStops);
  }
  // cursor do gráfico e números
  const cx = ((t - S.lo) / (S.hi - S.lo) * 1000).toFixed(1);
  const cur = $('#spark-cur'); if (cur) { cur.setAttribute('x1', cx); cur.setAttribute('x2', cx); }
  const st = Trajeto.stats(pts, S.lo, t, S.limit);
  $('#sum-h').textContent = S.data.vehicle.name + (pts.length ? ' · até ' + tm(t) : '');
  $('#k-km').replaceChildren(kmTxt(st.km), h('small', {}, 'km'));
  $('#k-vmax').replaceChildren(String(st.vmax), h('small', {}, 'km/h'));
  $('#k-avg').replaceChildren(String(Math.round(st.avg)), h('small', {}, 'km/h'));
  $('#k-alerts').replaceChildren(String(st.alerts), h('small', {}, st.alerts === 1 ? 'vez' : 'vezes'));
  $('#k-moving').textContent = dur(st.moving);
  $('#k-idle').textContent = dur(st.idle);
  const C = cmp(), em = multi() ? ' em ' + ddmm(S.cmpDay) : '';
  $('#k-trip').textContent = C && C.departAt ? 'Saiu do depósito' + em + ' às ' + hm(C.departAt) + (C.backAt ? ' · voltou às ' + hm(C.backAt) : ' · ainda não voltou') : (pts.length ? 'Não saiu do depósito' + (em || ' neste dia') + '.' : 'Sem posições gravadas neste período.');
  const sh = C && C.info && C.info.shift;
  if (sh && sh.kmStart) $('#k-trip').textContent += ' · Motorista iniciou às ' + hm(sh.startAt) + ' com KM ' + sh.kmStart.toLocaleString('pt-BR') + (sh.kmEnd ? ' e encerrou às ' + hm(sh.endAt) + ' com KM ' + sh.kmEnd.toLocaleString('pt-BR') + ' (' + (sh.kmEnd - sh.kmStart).toLocaleString('pt-BR') + ' km pelo painel)' : '') + '.';
  $$('#stops tr[data-t]').forEach(tr => { const a = Number(tr.dataset.t), b = Number(tr.dataset.e); tr.classList.toggle('now', t >= a && t <= b); });
  $('#btn-play').textContent = S.playing ? 'Pausar' : (t >= S.hi && pts.length ? 'Repetir' : 'Reproduzir');
  $('#btn-play').disabled = !pts.length;
}

function drawSpark() {
  const svg = $('#spark'), pts = S.A.pts, NS = 'http://www.w3.org/2000/svg';
  const el = (n, a) => { const e = document.createElementNS(NS, n); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  const y = v => (86 - Math.min(v, 120) / 120 * 82).toFixed(1);
  let d = '';
  for (const p of pts) { if (p.t < S.lo || p.t > S.hi) continue; d += (d ? 'L' : 'M') + ((p.t - S.lo) / (S.hi - S.lo) * 1000).toFixed(1) + ',' + y(p.v); }
  svg.replaceChildren(
    el('line', { x1: 0, x2: 1000, y1: y(S.limit), y2: y(S.limit), stroke: '#c04fa8', 'stroke-dasharray': '6 6', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }),
    el('path', { d: d || 'M0,86', fill: 'none', stroke: '#1456d6', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }),
    el('line', { id: 'spark-cur', x1: 0, x2: 0, y1: 0, y2: 90, stroke: 'currentColor', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }));
  $$('.lim').forEach(x => { x.textContent = S.limit; });
}

function diffCell(real, plan, tolMin = 10) {
  if (real == null || plan == null) return h('td', { class: 'nm even' }, '—');
  const m = Math.round((real - plan) / MIN);
  return h('td', { class: 'nm ' + (m > tolMin ? 'late' : m < -5 ? 'early' : 'even') }, m === 0 ? '0' : (m > 0 ? '+' : '−') + dur(Math.abs(m)));
}
function drawStopsTable() {
  const A = S.A, rows = [];
  const shown = A.stops.filter(s => s.t >= S.lo && s.t <= S.hi);
  for (const s of shown) {
    const info = dur(s.min) + ' parado · motor ligado ' + s.ignMin + ' min';
    const color = s.kind === 'deposito' ? '#12202b' : s.ignMin > 5 ? '#f2c200' : '#d92d20';
    rows.push(h('tr', { 'data-t': s.t, 'data-e': s.end },
      h('td', {}, h('button', { type: 'button', class: 'tbtn', onclick: () => { stop(); S.t = s.t + 1000; update(); } }, tm(s.t))),
      h('td', {}, h('span', {}, h('i', { class: 'dot', style: 'background:' + color }), s.name), h('span', { class: 'sub' }, info)),
      h('td', { class: 'nm' }, s.kind === 'cliente' && s.planned ? (s.planAt ? hm(s.planAt) : '—') : s.kind === 'deposito' ? '—' : 'fora do plano'),
      s.kind === 'cliente' && s.planned ? diffCell(s.t, s.planAt) : h('td', { class: 'nm even' }, '—')));
  }
  for (const p of A.missed) {
    rows.push(h('tr', {}, h('td', { class: 'nm even' }, '—'),
      h('td', {}, h('span', {}, h('i', { class: 'dot', style: 'background:#fff;border:2px solid #3d4b57' }), p.client + (p.code ? ' (' + p.code + ')' : '')), h('span', { class: 'sub' }, p.status === 'nao_entregue' ? 'Não entregue' : 'Ainda não passou neste cliente')),
      h('td', { class: 'nm' }, p.planAt ? tm(p.planAt) : '—'), h('td', { class: 'nm even' }, '—')));
  }
  $('#stops-h').textContent = 'Paradas (' + shown.filter(s => s.kind !== 'deposito').length + ')';
  $('#stops').replaceChildren(...(rows.length ? rows : [h('tr', {}, h('td', { colspan: 4, class: 'empty' }, S.A.pts.length ? 'Nenhuma parada de 3 min ou mais neste período.' : 'Sem posições gravadas neste período.'))]));
}
/* Período com mais de um dia: um botão por dia para o projetado x realizado. */
function drawCmpDays() {
  const box = $('#cmpdays'), days = Object.keys(S.C);
  box.hidden = days.length < 2;
  box.replaceChildren(...(days.length < 2 ? [] : days.map(d => h('button', { type: 'button', 'aria-pressed': String(d === S.cmpDay), onclick: () => { S.cmpDay = d; drawCmpDays(); drawCompare(); drawStatic(); update(); } }, weekday(d) + ' ' + ddmm(d)))));
}
function drawCompare() {
  const A = cmp(), plan = A.info.plan, rows = [];
  const row = (label, p, r, d) => rows.push(h('tr', {}, h('th', { scope: 'row', style: 'font-weight:500' }, label), h('td', { class: 'nm', style: 'color:var(--muted)' }, p), h('td', { class: 'nm' }, r), d));
  const kmDiff = A.realKm != null && A.plannedKm != null ? A.realKm - A.plannedKm : null;
  row('Distância', A.plannedKm != null ? kmTxt(A.plannedKm) + ' km' : '—', A.realKm != null ? kmTxt(A.realKm) + ' km' : '—',
    h('td', { class: 'nm ' + (kmDiff == null ? 'even' : kmDiff > 8 ? 'late' : kmDiff < -8 ? 'early' : 'even') }, kmDiff == null ? '—' : (kmDiff >= 0 ? '+' : '−') + kmTxt(Math.abs(kmDiff)) + ' km'));
  row('Saída do depósito', plan && plan.start ? hm(plan.start) : '—', A.departAt ? hm(A.departAt) : '—', diffCell(A.departAt, plan && plan.start));
  row('Volta ao depósito', A.plannedBack ? hm(A.plannedBack) : '—', A.backAt ? hm(A.backAt) : (A.departAt ? 'em rota' : '—'), diffCell(A.backAt, A.plannedBack));
  const pDur = plan && plan.durationS != null ? plan.durationS / 60 : null, rDur = A.backAt && A.departAt ? (A.backAt - A.departAt) / MIN : null;
  row('Duração da rota', pDur != null ? dur(pDur) : '—', rDur != null ? dur(rDur) : '—', rDur != null && pDur != null ? diffCell(rDur * MIN, pDur * MIN) : h('td', { class: 'nm even' }, '—'));
  const visited = A.planned.filter(p => p.stop || p.status === 'entregue').length;
  row('Clientes visitados', plan ? String(plan.stops.length) : '—', String(visited), h('td', { class: 'nm ' + (plan && visited < plan.stops.length ? 'late' : 'even') }, plan ? String(visited - plan.stops.length).replace('-', '−') : '—'));
  row('Paradas fora do plano', '0', String(A.extra), h('td', { class: 'nm ' + (A.extra ? 'late' : 'even') }, A.extra ? '+' + A.extra : '0'));
  $('#cmp').replaceChildren(...rows);
  $('#plan-note').textContent = !plan ? 'Sem rota planejada para este veículo neste dia.'
    : A.info.planSaved ? 'Projetado: a rota do painel como estava quando o veículo saiu do depósito.'
    : 'Projetado: a rota atual do painel (ela fica guardada quando o veículo sai do depósito).';
}

/* ---------------- reprodução ---------------- */
function stop() { clearInterval(S.timer); S.timer = null; S.playing = false; if (S.A) update(); }
function play() {
  if (!S.A || !S.A.pts.length) return;
  if (S.t >= S.hi) S.t = S.lo;
  clearInterval(S.timer); S.playing = true;
  if (reduceMotion.matches) { S.t = S.hi; stop(); return; }   // sem animação: mostra o trajeto completo
  S.timer = setInterval(() => { S.t = Math.min(S.hi, S.t + S.rate * 100); if (S.t >= S.hi) stop(); else update(); }, 100);
  update();
}
reduceMotion.addEventListener('change', () => { if (reduceMotion.matches && S.playing) { S.t = S.hi; stop(); } });

/* ---------------- controles ---------------- */
$('#btn-play').addEventListener('click', () => (S.playing ? stop() : play()));
$('#seek').addEventListener('input', e => { S.t = Number(e.target.value); update(); });
$$('#rates button').forEach(b => b.addEventListener('click', () => { S.rate = Number(b.dataset.r); $$('#rates button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); }));
/* ---------------- escolha do período ---------------- */
function renderRange() {
  $('#r-de').textContent = ddmm(dayOfT(S.from)) + ' ' + hm(S.from);
  $('#r-ate').textContent = ddmm(dayOfT(S.to)) + ' ' + hm(S.to);
}
function openRange(on) {
  $('#rpanel').hidden = !on; $('#rangebtn').setAttribute('aria-expanded', String(on));
  if (on) { const a = brt(S.from), b = brt(S.to); $('#f-dde').value = a.slice(0, 10); $('#f-hde').value = a.slice(11); $('#f-date').value = b.slice(0, 10); $('#f-hate').value = b.slice(11); checkRange(); }
}
function readRange() {
  const a = $('#f-dde').value, b = $('#f-date').value;
  return [a ? fromBrt(a + 'T' + ($('#f-hde').value || '00:00')) : NaN, b ? fromBrt(b + 'T' + ($('#f-hate').value || '23:59')) : NaN];
}
function checkRange() {
  const [a, b] = readRange(), m = $('#rmsg');
  let ok = true, txt;
  if (!a || !b || isNaN(a) || isNaN(b)) { txt = 'Preencha as duas datas.'; ok = false; }
  else if (b <= a) { txt = 'O "Até" precisa ser depois do "De".'; ok = false; }
  else if (b - a > MAX_RANGE) { txt = 'O período pode ter no máximo 3 dias. Esse tem ' + ((b - a) / DAY).toFixed(1).replace('.', ',') + ' dias.'; ok = false; }
  else if (b > Date.now()) txt = 'O "Até" está no futuro: mostra até agora.';
  else { const hrs = (b - a) / HOUR; txt = 'Período de ' + (hrs < 48 ? Math.round(hrs) + ' h' : (hrs / 24).toFixed(1).replace('.', ',') + ' dias') + '.'; }
  m.textContent = txt; m.classList.toggle('err', !ok); $('#rapply').disabled = !ok;
  return ok;
}
function applyRange() {
  if (!checkRange()) return;
  const [a, b] = readRange();
  S.from = a; S.to = Math.min(b, Date.now());
  if (S.to <= S.from) S.to = S.from + MIN;
  openRange(false); load();
}
const PRESETS = {
  hoje: () => { const d = dayStart(todayBR()); return [d, Date.now()]; },
  ontem: () => { const d = dayStart(todayBR()) - DAY; return [d, d + DAY - MIN]; },
  exp: () => { const d = dayStart(todayBR()); return [d + 8 * HOUR, Math.min(Date.now(), d + 17.5 * HOUR)]; },
  manha: () => { const d = dayStart(todayBR()); return [d + 6 * HOUR, Math.min(Date.now(), d + 12 * HOUR)]; },
  tarde: () => { const d = dayStart(todayBR()); return [d + 12 * HOUR, Math.min(Date.now(), d + 18 * HOUR)]; },
  h24: () => [Date.now() - DAY, Date.now()],
  d3: () => [Date.now() - MAX_RANGE + MIN, Date.now()]
};
$$('#rpresets button').forEach(b => b.addEventListener('click', () => {
  const [a, z] = PRESETS[b.dataset.p]();
  if (z <= a) { $('#rmsg').textContent = 'Esse horário ainda não começou hoje.'; return; }
  S.from = Math.floor(a / MIN) * MIN; S.to = Math.floor(z / MIN) * MIN; openRange(false); load();
}));
$('#rangebtn').addEventListener('click', () => openRange($('#rpanel').hidden));
$('#rclose').addEventListener('click', () => openRange(false));
$('#rapply').addEventListener('click', applyRange);
['#f-dde', '#f-hde', '#f-date', '#f-hate'].forEach(s => $(s).addEventListener('input', checkRange));
$('#show-stops').addEventListener('change', update);
$('#show-plan').addEventListener('change', drawStatic);
$('#limit').value = S.limit;
$('#limit').addEventListener('change', e => {
  const v = Math.round(Number(e.target.value));
  if (!(v >= 20 && v <= 150)) { e.target.value = S.limit; return; }
  S.limit = v; store.set('hist.limite', String(v));
  if (S.A) { buildRuns(); drawSpark(); update(); }
});
load();
