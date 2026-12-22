'use strict';
/* Tela de TV: lê o resumo do dia a cada 15 s pelo código do link (/tv/CÓDIGO) e desenha tudo. Sem login. */
const KEY = location.pathname.split('/').pop();
const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, '0');
const hm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#1456d6', '#d9570b', '#8a3fd1', '#0b8aa6', '#c04fa8', '#7a4a2a', '#3a4a9c', '#455a64'];
/* Na TV escura as cores do painel ficam apagadas: versões mais claras, na mesma ordem. */
const TV_COLORS = ['#5b8dff', '#ff8a3d', '#b07cf0', '#36d6e7', '#f07cd0', '#d19a6a', '#8f9cff', '#9fb3bf'];
const colorOf = i => (i < 0 ? '#7b8a96' : TV_COLORS[i % TV_COLORS.length]);
const EVERY = 15000;

/* ---------------- palco que cabe na TV ---------------- */
const stage = $('#stage');
function fit() { stage.style.transform = 'translate(-50%,-50%) scale(' + Math.min(innerWidth / 1920, innerHeight / 1080) + ')'; }
addEventListener('resize', fit); fit();

/* ---------------- relógio ---------------- */
const DAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
let lastOk = 0;
function tick() {
  const d = new Date();
  $('#clock').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
  $('#today').textContent = DAYS[d.getDay()] + ', ' + d.getDate() + ' de ' + MONTHS[d.getMonth()];
  if (lastOk) { const s = Math.round((Date.now() - lastOk) / 1000); $('#livetxt').textContent = 'Ao vivo · atualizado há ' + (s < 60 ? s + ' s' : Math.round(s / 60) + ' min'); }
}
tick(); setInterval(tick, 1000);

/* ---------------- mapa ---------------- */
const map = L.map('map', { zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, zoomSnap: 0.25 }).setView([-22.79, -50.21], 12);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap', referrerPolicy: 'origin' }).addTo(map);
const gDel = L.layerGroup().addTo(map), gDep = L.layerGroup().addTo(map), gVeh = L.layerGroup().addTo(map);
const DEL_COLOR = { entregue: '#3ecf8e', nao_entregue: '#ff6b57' };
let lastFit = 0;
function drawMap(d) {
  gDel.clearLayers(); gDep.clearLayers(); gVeh.clearLayers();
  const pts = [];
  for (const x of d.deliveries) {
    L.circleMarker([x.lat, x.lng], { radius: 7, weight: 2, color: '#08182a', fillColor: DEL_COLOR[x.status] || '#f2c200', fillOpacity: 1 }).addTo(gDel);
    pts.push([x.lat, x.lng]);
  }
  d.depots.forEach((x, i) => { L.marker([x.lat, x.lng], { icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="dpin" title="' + esc(x.name) + '">' + (i ? 'D' + (i + 1) : 'D') + '</div>' }), interactive: false }).addTo(gDep); pts.push([x.lat, x.lng]); });
  for (const v of d.vehicles) {
    if (v.lat == null || v.lng == null) continue;
    const off = v.state === 'sem_sinal' || v.state === 'desligado';
    L.marker([v.lat, v.lng], { zIndexOffset: 1000, interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="vpin' + (off ? ' off' : '') + '" style="--c:' + colorOf(v.index) + '"><b>' + esc(v.name) + '</b><i></i></div>' }) }).addTo(gVeh);
    pts.push([v.lat, v.lng]);
  }
  /* Reenquadra no começo e a cada 5 min, ou se alguém sair da tela. */
  const out = d.vehicles.some(v => v.lat != null && !map.getBounds().pad(-0.05).contains([v.lat, v.lng]));
  if (pts.length && (!lastFit || out || Date.now() - lastFit > 5 * 60000)) { map.fitBounds(L.latLngBounds(pts).pad(0.12), { maxZoom: 15, animate: !!lastFit }); lastFit = Date.now(); }
}

/* ---------------- indicadores ---------------- */
function kpis(k) {
  $('#k-done').textContent = k.done; $('#k-total').textContent = 'de ' + k.total;
  const pct = k.total ? Math.round(k.done / k.total * 100) : 0;
  $('#k-bar').style.width = pct + '%';
  $('#k-dsub').textContent = !k.total ? 'Nenhuma entrega para hoje' : pct + '% concluído' + (k.failed ? ' · ' + k.failed + ' não entregue' + (k.failed > 1 ? 's' : '') : '');
  $('#k-road').textContent = k.onRoad; $('#k-act').textContent = 'de ' + k.active;
  $('#k-rsub').textContent = k.atDepot ? k.atDepot + ' no depósito' : 'nenhum no depósito';
  $('#k-km').textContent = k.km.toLocaleString('pt-BR');
  $('#k-ksub').textContent = k.plannedKm ? 'projetado: ' + k.plannedKm.toLocaleString('pt-BR') + ' km' : 'sem rota projetada';
  const dep = $('#k-dep');
  dep.textContent = k.firstDepart ? hm(k.firstDepart) : '--:--';
  dep.classList.toggle('late', !!(k.firstDepart && k.departGoal && hm(k.firstDepart) > k.departGoal));
  $('#k-psub').textContent = (k.firstDepart ? 'primeiro veículo' : 'ninguém saiu ainda') + (k.departGoal ? ' · meta ' + k.departGoal : '');
  $('#k-al').textContent = k.alerts;
  $('#k-alert').classList.toggle('alert', k.alerts > 0);
  const parts = [k.alertsSpeed && k.alertsSpeed + ' velocidade', k.alertsStop && k.alertsStop + ' parada' + (k.alertsStop > 1 ? 's' : ''), k.alertsDepart && k.alertsDepart + ' saída'].filter(Boolean);
  $('#k-asub').textContent = parts.length ? parts.join(' · ') : 'nenhum alerta';
}

/* ---------------- veículos ---------------- */
const STATE = {
  andando: ['Andando', '#3ecf8e'], parado: ['Parado ligado', '#f2c200'], desligado: ['Desligado', '#ff6b57'],
  deposito: ['No depósito', '#8fa9bb'], sem_sinal: ['Sem sinal', '#ff6b57'], celular: ['Pelo celular', '#8fa9bb']
};
function vehicles(list) {
  const box = $('#vehs');
  if (!list.length) { box.innerHTML = '<div class="empty">Nenhum veículo ativo.</div>'; return; }
  /* Quem tem entrega hoje primeiro; com muitos veículos, as linhas ficam mais baixas. */
  const sorted = [...list].sort((a, b) => (b.total > 0) - (a.total > 0) || a.index - b.index).slice(0, 7);
  const compact = sorted.length > 4;
  box.innerHTML = sorted.map(v => {
    const [label, color] = STATE[v.state] || STATE.sem_sinal;
    const where = v.state === 'andando' && v.next ? 'indo para ' + v.next : v.state === 'deposito' ? (v.total && v.done + v.failed === v.total ? 'rota concluída' : v.total ? (v.total - v.done - v.failed) + ' a entregar' : 'sem rota hoje') : v.address || (v.next ? 'próxima: ' + v.next : '');
    const done = v.total ? v.done / v.total * 100 : 0, fail = v.total ? v.failed / v.total * 100 : 0;
    const speed = v.state === 'andando' && v.speed != null ? v.speed : v.state === 'sem_sinal' || v.speed == null ? '—' : 0;
    return '<div class="veh' + (compact ? ' compact' : '') + '"><span class="dot" style="background:' + colorOf(v.index) + '"></span>' +
      '<div style="min-width:0"><div class="nm">' + esc(v.name) + '</div><div class="st"><b style="color:' + color + '">' + label + '</b>' + (where ? ' · ' + esc(where) : '') + '</div></div>' +
      '<div class="prog"><div class="n">' + v.done + ' <span>de ' + v.total + ' entregas</span></div><div class="pbar"><i style="width:' + done + '%;background:#3ecf8e"></i><i style="width:' + fail + '%;background:#ff6b57"></i></div></div>' +
      '<div class="num">' + Math.round(v.km).toLocaleString('pt-BR') + '<small>km hoje</small></div>' +
      '<div class="num' + (typeof speed === 'number' && speed > 80 ? ' hi' : '') + '">' + speed + '<small>km/h agora</small></div></div>';
  }).join('');
}

/* ---------------- ritmo do dia ---------------- */
function pace(byHour, nVeh) {
  /* Com muitos veículos a lista ocupa o espaço: o gráfico sai. */
  $('#pace').classList.toggle('hide', nVeh > 4 || !byHour);
  if (!byHour) return;
  const max = Math.max(1, ...byHour), hrNow = new Date().getHours();
  $('#bars').innerHTML = byHour.map((n, i) => '<div><b>' + (n || '') + '</b><p><i class="' + (i + 6 === hrNow ? 'now' : n ? '' : 'zero') + '" style="height:' + Math.max(2, n / max * 100) + '%"></i></p><span>' + (i + 6) + 'h</span></div>').join('');
}

/* ---------------- faixa de eventos ---------------- */
let lastTicker = '';
function ticker(events) {
  const html = events.length ? events.map(e => '<span><em>' + hm(e.at) + '</em><span class="' + e.tone + '">●</span> ' + esc(e.text) + '</span>').join('') : '<span>Nenhum evento ainda hoje.</span>';
  if (html === lastTicker) return;
  lastTicker = html;
  const tk = $('#tk');
  /* Passa sempre, em loop. Se os eventos forem poucos, repete até encher a faixa; depois duplica para emendar sem pulo. */
  tk.className = ''; tk.innerHTML = html;
  const w = tk.parentElement.clientWidth || 1600;
  let unit = html;
  for (let i = 0; i < 8 && tk.scrollWidth < w; i++) { unit += html; tk.innerHTML = unit; }
  tk.innerHTML = unit + unit;
  tk.style.setProperty('--dur', Math.max(35, tk.scrollWidth / 2 / 60) + 's'); /* 60 px por segundo */
  tk.className = 'roll';
}

/* ---------------- leitura ---------------- */
async function load() {
  try {
    const r = await fetch('/api/tv/' + KEY, { cache: 'no-store' });
    if (r.status === 404) { location.reload(); return; }
    if (!r.ok) throw new Error('http ' + r.status);
    const d = await r.json();
    lastOk = Date.now();
    $('#offline').hidden = true; $('#live').classList.remove('off');
    kpis(d.kpis); vehicles(d.vehicles); pace(d.kpis.byHour, d.vehicles.length); drawMap(d); ticker(d.events); tick();
  } catch (e) {
    if (!lastOk || Date.now() - lastOk > 60000) { $('#offline').hidden = false; $('#live').classList.add('off'); $('#livetxt').textContent = 'Sem conexão'; }
  }
}
load(); setInterval(load, EVERY);
/* A cada 6 h recarrega a página inteira (pega versões novas do Rastro sem ninguém mexer na TV). */
setTimeout(() => location.reload(), 6 * 3600000);
