'use strict';
/* Painel do despachante: mapa, entregas, importação de planilha e frota. */
const $ = s => document.querySelector(s);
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
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) { /* sem corpo */ }
  if (r.status === 401) location.replace('/login?expirou');
  if (!r.ok) throw new Error(j.error || 'Erro ' + r.status);
  return j;
}
const fmtInt = n => Math.round(n).toLocaleString('pt-BR');
const fmtKm = km => km.toFixed(1).replace('.', ',') + ' km';
const fmtMin = m => (m < 60 ? Math.round(m) + ' min' : Math.floor(m / 60) + ' h ' + String(Math.round(m % 60)).padStart(2, '0'));
const fmtHour = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
let toastT = null;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 4200); }

let S = { vehicles: [], deliveries: [], depot: null, depots: [], loadDepots: {}, settings: { suffix: '' }, summary: null, geoPending: 0, today: '', stateFrom: '', failReasons: [] };
let routes = {};
let gotState = false;

/* ---------------- dia em operação e situação das entregas ---------------- */
/* Datas em AAAA-MM-DD (dia planejado da entrega). O painel mostra e roteiriza um dia por vez. */
let opDay = '';
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const fmtDay = s => s.slice(8, 10) + '/' + s.slice(5, 7);
const wdName = s => WEEKDAYS[new Date(s + 'T12:00:00Z').getUTCDay()];
const dayLabel = s => wdName(s) + ' ' + fmtDay(s) + (s === S.today ? ' (hoje)' : '');
const isOpen = d => d.status === 'pendente' || d.status === 'em_andamento';
const dayDels = () => S.deliveries.filter(d => d.date === opDay);
const STATUS_TXT = { pendente: 'Pendente', em_andamento: 'Em andamento', entregue: 'Entregue', nao_entregue: 'Não entregue' };
function statusChip(d) {
  if (d.status === 'entregue') return h('span', { class: 'chip ok' }, '✓ Entregue' + (d.deliveredAt ? ' às ' + fmtHour(d.deliveredAt) : ''));
  if (d.status === 'nao_entregue') return h('span', { class: 'chip warn', title: d.failNote || '' }, '✕ Não entregue' + (d.failReason ? ': ' + d.failReason : ''));
  if (d.status === 'em_andamento') return h('span', { class: 'chip next' }, '▶ Em andamento');
  return null;
}
/* Cor própria de cada veículo. Vermelho, verde e amarelo ficam de fora: são reservados para a situação. */
const COLORS = ['#1456d6', '#d9570b', '#8a3fd1', '#0b8aa6', '#c04fa8', '#7a4a2a', '#3a4a9c', '#455a64'];
const colorOf = id => { const i = S.vehicles.findIndex(v => v.id === id); return i < 0 ? '#7b8a96' : COLORS[i % COLORS.length]; };
const STALE_MS = 120000, TRK_STALE_MS = 600000;
/* Situação do sinal do veículo: { txt, cls, stale }. Estacionado, o rastreador quase não envia posição: isso não é falta de sinal. */
function signalOf(v) {
  if (!v.updatedAt) return { txt: 'Ainda sem sinal de GPS', cls: '', stale: true };
  const age = Date.now() - v.updatedAt, t = v.posSource === 'rastreador' ? v.tracker : null;
  if (!t) { const stale = age > STALE_MS; return { txt: 'Celular: ' + (stale ? 'sem sinal ' : 'sinal ') + ago(v.updatedAt), cls: stale ? 'warn' : 'ok', stale }; }
  const off = t.speed === 0 && t.ignition !== true;
  if (Date.now() - t.seen > 15 * 60000 || age > (off ? 24 * 3600000 : TRK_STALE_MS)) return { txt: 'Rastreador sem sinal ' + ago(v.updatedAt), cls: 'warn', stale: true };
  const st = t.speed > 0 ? 'andando' : t.ignition === false ? 'desligado' : 'parado';
  return { txt: { andando: 'Andando a ' + t.speed + ' km/h', desligado: 'Desligado', parado: t.ignition ? 'Parado, ligado' : 'Parado' }[st] + ' · posição de ' + (age < 60000 ? 'agora' : ago(v.updatedAt)), cls: { andando: 'next', desligado: 'alta', parado: 'warn' }[st], stale: false, st };
}
/* Cor do marcador: andando = cor do veículo, parado ligado = amarelo, desligado = vermelho, sem sinal = cinza. */
const ST_COLORS = { parado: '#f2c200', desligado: '#d92d20' }, NO_SIGNAL = '#7b8a96';
const markColor = (v, sig) => (sig.stale ? NO_SIGNAL : ST_COLORS[sig.st] || colorOf(v.id));
const KIND_SVG = {
  van: '<path d="M2 7.5A1.5 1.5 0 0 1 3.5 6H15c1.2 0 2.2.5 2.9 1.5l2.6 3.7 1.4.8c.7.4 1.1 1 1.1 1.8V17h-2.1a2.6 2.6 0 0 0-5.2 0H9.3a2.6 2.6 0 0 0-5.2 0H2zM14 8v3.5h4.3l-1.9-2.8A1.6 1.6 0 0 0 15 8zM8.5 8v3.5h4V8zM4 8v3.5h3V8z" fill-rule="evenodd"/><circle cx="6.7" cy="17.2" r="1.8"/><circle cx="18.3" cy="17.2" r="1.8"/>',
  caminhao: '<path d="M1 5.5A1 1 0 0 1 2 4.500h11.500a1 1 0 0 1 1 1V17H8.800a2.600 2.600 0 0 0-5.200 0H1zM15.700 8h3.400c.5 0 1 .25 1.300.7l2.200 3.300c.25.35.4.8.4 1.200V17h-1.900a2.600 2.600 0 0 0-5.100-.6h-.3zM17.200 9.500v3h4.100l-1.900-3z" fill-rule="evenodd"/><circle cx="6.200" cy="17.200" r="1.800"/><circle cx="18.600" cy="17.200" r="1.800"/>'
};
const kindIcon = v => KIND_SVG[v.kind] || KIND_SVG.van;

/* ---------------- depósitos ---------------- */
/* O primeiro é o principal. A carga de um veículo num dia sai do depósito escolhido para o dia, senão do padrão do veículo. */
const depotById = id => (id && S.depots.find(x => x.id === id)) || null;
const defaultDepot = v => depotById(v && v.depotId) || S.depots[0] || null;
const depotOfLoad = (vid, day) => depotById(S.loadDepots[vid + '@' + day]) || defaultDepot(S.vehicles.find(v => v.id === vid));
const manyDepots = () => S.depots.length > 1;
const depotPinTxt = dp => (manyDepots() ? 'D' + (S.depots.indexOf(dp) + 1) : 'D');

/* ---------------- mapa ---------------- */
const map = L.map('map').setView([-15.78, -47.93], 4);
const streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'origin' }).addTo(map);
/* Satélite: imagem + só os nomes por cima, sem o desenho das ruas. O botão só aparece se o servidor tiver a chave. */
/* Em telas de alta densidade (celulares), pede um nível de zoom a mais e mostra na metade do tamanho: a foto fica bem mais nítida. */
const satSharp = L.Browser.retina ? { tileSize: 128, zoomOffset: 1, maxNativeZoom: 18 } : {};
const satLayer = L.tileLayer('/tiles/sat/{z}/{x}/{y}', { maxZoom: 19, attribution: 'Imagens © TomTom', className: 'sat-img', ...satSharp }), namesLayer = L.tileLayer('/tiles/rotulos/{z}/{x}/{y}', { maxZoom: 19, className: 'sat-names' });
let satShown = false, satFailed = 0, satLoaded = 0, satSrc = '';
function showSatellite(on, keep = true) {
  if (on !== satShown) {
    satShown = on; satFailed = 0; satLoaded = 0;
    if (on) { map.removeLayer(streetLayer); satLayer.addTo(map); namesLayer.addTo(map); } else { map.removeLayer(satLayer); map.removeLayer(namesLayer); streetLayer.addTo(map); }
  }
  if (keep) try { localStorage.setItem('satelite', on ? '1' : ''); } catch (e) { /* sem armazenamento: só não lembra */ }
  baseCtl.refresh();
}
satLayer.on('tileload', () => { satLoaded++; });
/* Nenhuma imagem carregou (chave recusada, limite do dia...): explica e volta para o mapa. */
satLayer.on('tileerror', async e => {
  if (++satFailed !== 3 || satLoaded) return;
  let msg = 'Satélite indisponível agora.';
  try { const r = await fetch(e.tile.src); if (r.ok) return; msg = (await r.json()).error || msg; } catch (x) { /* sem conexão */ }
  if (satShown && !satLoaded) { showSatellite(false, false); toast(msg); }
});
const baseCtl = L.control({ position: 'topright' });
baseCtl.onAdd = () => {
  const btn = (txt, on) => h('button', { type: 'button', onclick: () => showSatellite(on) }, txt);
  baseCtl.box = h('div', { class: 'basectl', role: 'group', 'aria-label': 'Tipo de mapa', hidden: true }, btn('Mapa', false), btn('Satélite', true));
  L.DomEvent.disableClickPropagation(baseCtl.box);
  return baseCtl.box;
};
baseCtl.refresh = () => {
  const box = baseCtl.box, on = !!(S && S.satellite);
  /* A Esri tem foto até o zoom 18 nas cidades menores: no 19, amplia a do 18 (senão o servidor cai na TomTom, mais antiga).
     Confere a cada atualização, não só na primeira: se a fonte mudar com o painel aberto (chave nova no servidor), troca na hora. */
  if (on && S.satellite !== satSrc) {
    satSrc = S.satellite;
    satLayer.options.attribution = { esri: 'Imagens © Esri, Vantor, Earthstar Geographics' }[satSrc] || (satSrc === 'tomtom' ? 'Imagens © TomTom' : '');
    satLayer.options.maxNativeZoom = satSrc === 'esri' ? (L.Browser.retina ? 17 : 18) : satSharp.maxNativeZoom;
    satLayer.setUrl('/tiles/sat/{z}/{x}/{y}?f=' + satSrc, !satShown); /* trocou de fonte: não reaproveita as imagens antigas */
  }
  if (on && box.hidden) { box.hidden = false; let was = ''; try { was = localStorage.getItem('satelite'); } catch (e) { /* sem armazenamento */ } if (was) return showSatellite(true, false); }
  [...box.children].forEach((b, i) => b.setAttribute('aria-pressed', String(satShown === !!i)));
};
baseCtl.addTo(map);
const gRoutes = L.layerGroup().addTo(map), gDel = L.layerGroup().addTo(map), gPrev = L.layerGroup().addTo(map), gVeh = L.layerGroup().addTo(map);
const depotMarkers = new Map(); let fitted = false, lastDelKey = '', lastVehIds = '';
const delMarkers = new Map(), vehMarkers = new Map();
const pinIcon = (txt, color, cls) => L.divIcon({ className: '', html: '<div class="pin ' + (cls || '') + '" style="--c:' + esc(color) + '">' + esc(txt) + '</div>', iconSize: [26, 26], iconAnchor: [13, 13] });

/* Legenda das cores dos veículos */
const legend = L.control({ position: 'bottomleft' });
legend.onAdd = () => h('div', { class: 'vleg' }, h('span', {}, h('i', { class: 'own' }), 'Andando (cor do veículo)'), ...[['Parado', ST_COLORS.parado], ['Desligado', ST_COLORS.desligado], ['Sem sinal', NO_SIGNAL]].map(([t, c]) => h('span', {}, h('i', { style: 'background:' + c }), t)));
legend.addTo(map);

/* Enquadra depósitos, entregas do dia e veículos. Veículo a mais de 80 km de todos os depósitos
   (ex.: rastreador mostrando outra cidade) só entra com "Ver todos", para o mapa não abrir com meio estado. */
const kmBetween = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
function fitAll(all) {
  const pts = [];
  S.depots.forEach(dp => pts.push([dp.lat, dp.lng]));
  dayDels().forEach(d => { if (d.geoStatus === 'ok') pts.push([d.lat, d.lng]); });
  S.vehicles.forEach(v => {
    if (v.lat == null || v.posSource !== 'rastreador' || signalOf(v).stale) return;
    if (!all && S.depots.length && !S.depots.some(dp => kmBetween(dp.lat, dp.lng, v.lat, v.lng) < 80)) return;
    pts.push([v.lat, v.lng]);
  });
  if (pts.length) { map.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 15 }); fitted = true; }
}
function drawRoutes() {
  gRoutes.clearLayers();
  for (const [vid, r] of Object.entries(routes)) {
    if (!S.vehicles.some(v => v.id === vid)) continue;
    L.polyline(r.geometry, { color: colorOf(vid), weight: 5, opacity: 0.8, dashArray: r.straight ? '6 8' : null }).addTo(gRoutes);
  }
}
async function loadRoutes() {
  const day = opDay;
  if (!day) return;
  try { const r = await api('GET', '/api/routes?date=' + day); if (day !== opDay) return; routes = r; drawRoutes(); renderKpis(); renderFleet(); renderList(); } catch (e) { /* tenta de novo no próximo evento */ }
}

function renderMap() {
  const seenDep = new Set();
  for (const dp of S.depots) {
    seenDep.add(dp.id);
    let m = depotMarkers.get(dp.id);
    if (!m) { m = L.marker([dp.lat, dp.lng], { zIndexOffset: 500 }).addTo(map); depotMarkers.set(dp.id, m); }
    m.setLatLng([dp.lat, dp.lng]).setIcon(pinIcon(depotPinTxt(dp), '#12202b', 'deposito'));
    m.bindTooltip(dp.name + (manyDepots() && dp === S.depots[0] ? ' (principal)' : ''));
  }
  for (const [id, m] of depotMarkers) if (!seenDep.has(id)) { map.removeLayer(m); depotMarkers.delete(id); }
  const ids = S.vehicles.map(v => v.id).join(',');
  if (ids !== lastVehIds) { lastVehIds = ids; drawRoutes(); }
  const dels = dayDels();
  const key = opDay + '#' + dels.map(d => [d.id, d.order, d.status, d.vehicleId, d.lat, d.lng, d.priority, d.geoStatus].join()).join('|') + '#' + ids;
  if (key !== lastDelKey) {
    lastDelKey = key; gDel.clearLayers(); delMarkers.clear();
    for (const d of dels) {
      if (d.geoStatus !== 'ok') continue;
      const done = d.status === 'entregue', failed = d.status === 'nao_entregue', closed = done || failed;
      const cls = (d.priority === 'alta' && !closed ? 'alta ' : '') + (done ? 'done' : failed ? 'fail' : d.status === 'em_andamento' ? 'now' : '');
      const m = L.marker([d.lat, d.lng], { icon: pinIcon(done ? '✓' : failed ? '✕' : (d.order || '·'), closed ? '#7b8a96' : colorOf(d.vehicleId), cls) }).addTo(gDel);
      const veh = S.vehicles.find(v => v.id === d.vehicleId);
      m.bindPopup(h('div', {}, h('b', {}, d.client), h('br'), d.address, d.notes ? h('div', {}, d.notes) : null,
        closed || d.status === 'em_andamento' ? h('div', {}, STATUS_TXT[d.status] + (d.failReason ? ': ' + d.failReason : '') + (d.failNote ? ' (' + d.failNote + ')' : '')) : null,
        h('div', { class: 'hint' }, veh ? veh.name + (d.etaMin != null && !closed ? ' · chegada em ' + fmtMin(d.etaMin) : '') : 'Sem rota')));
      delMarkers.set(d.id, m);
    }
  }
  updateVehicleMarkers();
  if (!fitted && (S.depots.length || dels.some(d => d.geoStatus === 'ok'))) fitAll();
}
function updateVehicleMarkers() {
  const present = new Set();
  for (const v of S.vehicles) {
    if (v.lat == null || v.lng == null) continue;
    present.add(v.id);
    const sig = signalOf(v), stale = sig.stale, speed = !stale && v.posSource === 'rastreador' && v.tracker.speed > 0 ? ' · ' + v.tracker.speed + ' km/h' : '';
    /* O nome embaixo tem sempre a cor do veículo: com dois vermelhos, ainda dá para saber quem é quem. */
    const icon = L.divIcon({ className: '', iconSize: [40, 52], iconAnchor: [20, 50], tooltipAnchor: [16, -30], html: '<div class="vpin' + (stale ? ' stale' : '') + '">' +
      '<svg viewBox="0 0 40 52" aria-hidden="true"><path class="vpin-b" style="fill:' + esc(markColor(v, sig)) + '" d="M20 50.500C16 40 2 32 2 19a18 18 0 0 1 36 0c0 13-14 21-18 31.500z"/><circle cx="20" cy="19" r="13.500" fill="#fff"/><g transform="translate(9.200 8) scale(.9)" fill="#111">' + kindIcon(v) + '</g></svg>' +
      '<span class="vpin-n" style="--c:' + esc(colorOf(v.id)) + '">' + esc(v.name + speed) + '</span></div>' });
    let m = vehMarkers.get(v.id);
    if (!m) { m = L.marker([v.lat, v.lng], { icon, zIndexOffset: 1000 }).addTo(gVeh); vehMarkers.set(v.id, m); }
    else { m.setLatLng([v.lat, v.lng]); m.setIcon(icon); }
    const tip = h('div', {}, h('b', {}, v.name + (v.driver ? ' · ' + v.driver : '') + (v.plate ? ' · ' + v.plate : '')), h('div', {}, sig.txt), v.posSource === 'rastreador' && v.tracker.address ? h('div', {}, v.tracker.address) : null, shiftTip(v));
    if (m.getTooltip()) m.setTooltipContent(tip); else m.bindTooltip(tip);
  }
  for (const [id, m] of vehMarkers) if (!present.has(id)) { gVeh.removeLayer(m); vehMarkers.delete(id); }
}

/* ---------------- indicadores ---------------- */
function pendingOf(v) { return dayDels().filter(d => d.vehicleId === v.id && isOpen(d)); }
function renderKpis() {
  const dels = dayDels(), total = dels.length, done = dels.filter(d => d.status === 'entregue').length;
  const onRoad = S.vehicles.filter(v => v.active && v.status === 'em_rota').length;
  let km = 0; for (const v of S.vehicles) if (routes[v.id] && pendingOf(v).length) km += routes[v.id].distanceM / 1000;
  let eco = '–', ecoS = '';
  if (S.summary && S.summary.date === opDay && S.summary.baselineKm > 0) { const p = Math.round((1 - S.summary.optimizedKm / S.summary.baselineKm) * 100); eco = (p > 0 ? '−' : '+') + Math.abs(p) + '%'; ecoS = 'estimado'; }
  /* No celular aparece o rótulo curto (data-s) e some o texto pequeno "long". */
  const item = (t, short, v, s, long) => h('div', {}, h('dt', { 'data-s': short }, t), h('dd', {}, v, s ? h('small', { class: long ? 'long' : null }, s) : null));
  $('#kpis').replaceChildren(item('Entregas do dia', 'Entregas', done + '/' + total, 'entregues', true), item('Veículos em rota', 'Em rota', String(onRoad), 'de ' + S.vehicles.filter(v => v.active).length),
    item('Km nas ruas', 'Km ruas', fmtKm(km)), item('Economia', 'Economia', eco, ecoS, true));
}
function renderSummary() {
  const s = $('#summary'), m = S.summary;
  if (!m || m.date !== opDay) { s.hidden = true; return; }
  s.hidden = false;
  const p = Math.round((1 - m.optimizedKm / m.baselineKm) * 100);
  s.replaceChildren('Última otimização às ' + fmtHour(m.at) + ': ', h('b', {}, m.stops + ' paradas em ' + m.vehicles + ' veículos'), '. ',
    m.roadKm != null ? h('b', {}, fmtKm(m.roadKm) + ' pelas ruas') : h('b', {}, 'rota pelas ruas indisponível (usando linha reta)'),
    '. Estimativa de ' + fmtKm(m.optimizedKm) + ' contra ' + fmtKm(m.baselineKm) + ' sem roteirização (' + (p > 0 ? '−' : '+') + Math.abs(p) + '%).',
    m.engine === 'ors' ? ' Divisão e ordem calculadas pelas ruas (OpenRouteService).' : m.engineError ? ' OpenRouteService indisponível (' + m.engineError + '); usado o cálculo local.' : '');
}

/* ---------------- lista de entregas ---------------- */
let selected = null, editingDelivery = null, chosen = null, pickDelivery = false;
const PICK_TXT = 'Não achou? Marcar o ponto no mapa';
function setPickDelivery(on) {
  pickDelivery = on;
  const b = $('#btn-addr-pick'); if (b) b.textContent = on ? 'Clique no mapa no local da entrega… (cancelar)' : PICK_TXT;
  if (on) toast('Clique no mapa, no local da entrega. Use o zoom para ficar preciso.');
}
function deliveryRow(d, vc) {
  const open = isOpen(d), failed = d.geoStatus === 'falhou', locating = d.geoStatus === 'pendente';
  const delMsg = open ? 'Remover a entrega de ' + d.client + '?' : 'Esta entrega já foi concluída e faz parte do histórico do Planejado x Realizado. Remover mesmo assim a entrega de ' + d.client + '?';
  return h('div', { class: 'row' + (d.status === 'entregue' ? ' done' : d.status === 'nao_entregue' ? ' failed' : ''), style: '--vc:' + (vc || '#7b8a96'), onclick: () => focusDelivery(d) },
    h('span', { class: 'num' }, d.status === 'entregue' ? '✓' : d.status === 'nao_entregue' ? '✕' : (d.order || '·')),
    h('div', {}, h('div', { class: 'who' }, d.code ? h('span', { class: 'code' }, d.code) : null, d.client), h('div', { class: 'addr' }, d.address),
      h('div', { class: 'chips' },
        statusChip(d),
        d.boxes ? h('span', { class: 'chip', title: 'Pedido ' + (d.orders || []).join(', ') }, d.boxes + ' cx') : null,
        d.priority === 'alta' && open ? h('span', { class: 'chip alta' }, 'Prioridade alta') : null,
        locating ? h('span', { class: 'chip' }, 'Localizando…') : null,
        failed ? h('span', { class: 'chip warn' }, d.geoError || 'Não encontrado') : null,
        d.approx ? h('span', { class: 'chip warn', title: 'O número não foi encontrado; o ponto é da rua.' }, 'Posição aproximada') : null,
        d.rescheduledTo ? h('span', { class: 'chip' }, 'Enviada para outro dia') : null,
        d.rescheduledFrom ? h('span', { class: 'chip' }, 'Reagendada de outro dia') : null,
        d.addedByDriver ? h('span', { class: 'chip' }, 'Incluída pelo motorista') : null),
      d.failNote || d.doneNote ? h('div', { class: 'hint' }, 'Motorista: ' + (d.failNote || d.doneNote)) : null),
    h('div', { class: 'right' },
      open && d.etaMin != null ? 'em ' + fmtMin(d.etaMin) : null,
      h('div', { class: 'mini edit' },
        failed ? h('button', { type: 'button', title: 'Tentar localizar de novo', 'aria-label': 'Tentar localizar de novo', onclick: e => { e.stopPropagation(); api('PATCH', '/api/deliveries/' + d.id, { retry: true }).catch(x => toast(x.message)); } }, '↻') : null,
        open ? h('button', { type: 'button', title: 'Editar', 'aria-label': 'Editar entrega de ' + d.client, onclick: e => { e.stopPropagation(); startEdit(d); } }, '✎') : null,
        h('button', { type: 'button', title: 'Remover', 'aria-label': 'Remover entrega de ' + d.client, onclick: e => { e.stopPropagation(); if (confirm(delMsg)) api('DELETE', '/api/deliveries/' + d.id).catch(x => toast(x.message)); } }, '×'))));
}
/* Entregas de um veículo; com cargas planejadas, separadas por viagem. */
function tripRows(ds, v) {
  const trips = [...new Set(ds.map(d => d.trip || 1))].sort((a, b) => a - b);
  if (!ds.some(d => d.trip)) return ds.map(d => deliveryRow(d, colorOf(v.id)));
  return trips.flatMap(t => {
    const list = ds.filter(d => (d.trip || 1) === t);
    return [h('div', { class: 'tripsep' }, h('b', {}, 'Viagem ' + t), ' · ' + list.length + ' clientes · ' + fmtInt(list.reduce((s, d) => s + (d.boxes || 0), 0)) + ' caixas'), ...list.map(d => deliveryRow(d, colorOf(v.id)))];
  });
}
function focusDelivery(d) {
  selected = d.id;
  const m = delMarkers.get(d.id);
  if (m) { map.flyTo(m.getLatLng(), Math.max(map.getZoom(), 15), { duration: 0.6 }); m.openPopup(); }
}
function renderList() {
  const box = $('#dlist'); box.replaceChildren();
  const all = dayDels();
  $('#dayend').hidden = !all.length;
  if (!all.length) { box.append(h('div', { class: 'empty' }, 'Nenhuma entrega planejada para ' + dayLabel(opDay) + '.' + (S.readOnly ? '' : ' Adicione uma entrega acima, distribua entregas na aba Semana ou importe a planilha na aba Clientes.'))); return; }
  for (const v of S.vehicles) {
    const ds = all.filter(d => d.vehicleId === v.id).sort((a, b) => a.order - b.order);
    if (!ds.length) continue;
    const r = routes[v.id], pend = ds.filter(isOpen).length, own = ds.some(d => d.byDriver && isOpen(d));
    const ok = ds.filter(d => d.status === 'entregue').length, nok = ds.filter(d => d.status === 'nao_entregue').length;
    box.append(h('div', { class: 'grp', style: '--c:' + colorOf(v.id) },
      h('div', { class: 'grp-h' }, h('h2', {}, v.name + (v.driver ? ' · ' + v.driver : '')),
        h('span', { class: 'meta' }, ok + '/' + ds.length + ' entregues' + (nok ? ' · ' + nok + ' não entregue' + (nok > 1 ? 's' : '') : '') + (r && pend ? ' · ' + fmtKm(r.distanceM / 1000) + ' · ' + fmtMin(r.durationS / 60) : '')),
        manyDepots() && depotOfLoad(v.id, opDay) ? h('span', { class: 'chip' }, 'Sai de ' + depotOfLoad(v.id, opDay).name) : null,
        own ? h('span', { class: 'chip next', title: '"Otimizar rotas" não mexe nesta rota enquanto houver paradas pendentes montadas pelo motorista.' }, 'Rota montada pelo motorista') : null),
      tripRows(ds, v)));
  }
  const noVeh = d => !S.vehicles.some(v => v.id === d.vehicleId);
  const loose = all.filter(d => d.geoStatus === 'ok' && isOpen(d) && noVeh(d));
  if (loose.length) box.append(h('div', { class: 'grp' }, h('div', { class: 'grp-h' }, h('h2', {}, 'Sem rota'), h('span', { class: 'meta' }, loose.length + ' aguardando otimização')), loose.map(d => deliveryRow(d))));
  const closedNoVeh = all.filter(d => !isOpen(d) && noVeh(d));
  if (closedNoVeh.length) box.append(h('div', { class: 'grp' }, h('div', { class: 'grp-h' }, h('h2', {}, 'Concluídas sem veículo'), h('span', { class: 'meta' }, closedNoVeh.length + ' (veículo removido ou reagendadas)')), closedNoVeh.map(d => deliveryRow(d))));
  const geo = all.filter(d => d.geoStatus !== 'ok' && isOpen(d));
  if (geo.length) box.append(h('div', { class: 'grp' }, h('div', { class: 'grp-h' }, h('h2', {}, 'Endereço não localizado'), h('span', { class: 'meta' }, geo.length + ' para conferir')), geo.map(d => deliveryRow(d))));
}

/* ---------------- formulário de entrega com busca ---------------- */
async function doSearch() {
  const q = $('#f-addr').value.trim();
  if (q.length < 4) return toast('Digite o endereço completo para buscar.');
  const b = $('#btn-search'); b.disabled = true; b.textContent = 'Buscando…';
  try {
    const { results } = await api('GET', '/api/geocode?q=' + encodeURIComponent(q));
    renderResults(results);
  } catch (e) { toast(e.message); } finally { b.disabled = false; b.textContent = 'Buscar'; }
}
function renderResults(results) {
  const box = $('#results'); box.replaceChildren();
  if (!results.length) { box.append(h('p', { class: 'hint warn' }, 'Nenhum resultado. Confira o nome da rua e inclua a cidade (ex.: "Rua Sete de Setembro, 300, Palmital SP") ou o CEP. Se a rua não aparece no mapa, use "Marcar o ponto no mapa" logo acima.')); return; }
  results.forEach(r => {
    const b = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => selectResult(r, b) }, r.label + (r.approx ? ' (posição aproximada da rua)' : ''),
      r.check ? h('span', { class: 'hint warn' }, ' — confira a cidade: não achei na cidade digitada') : null);
    box.append(b);
  });
  if (results.length === 1 && !results[0].check) box.firstChild.click();
}
async function selectResult(r, btn) {
  chosen = r;
  $('#results').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === btn)));
  gPrev.clearLayers();
  L.marker([r.lat, r.lng], { icon: pinIcon('?', '#1456d6') }).addTo(gPrev);
  const pv = $('#preview'); pv.hidden = false; pv.textContent = 'Calculando rota a partir do depósito…';
  /* Com um veículo escolhido, a prévia sai do depósito da carga dele no dia da entrega. */
  const vid = $('#f-veh').value, dp = vid ? depotOfLoad(vid, $('#f-date').value || opDay) : S.depots[0];
  if (!dp) { pv.textContent = 'Cadastre o depósito na aba Frota para ver a rota.'; map.flyTo([r.lat, r.lng], 16); return; }
  try {
    const rt = await api('GET', '/api/route?from=' + dp.lat + ',' + dp.lng + '&to=' + r.lat + ',' + r.lng);
    if (chosen !== r) return;
    L.polyline(rt.geometry, { color: '#1456d6', weight: 5, opacity: 0.85, dashArray: '8 8' }).addTo(gPrev);
    pv.textContent = 'Do depósito' + (manyDepots() ? ' ' + dp.name : '') + ': ' + fmtKm(rt.distanceM / 1000) + ' · ' + fmtMin(rt.durationS / 60) + ' de carro';
    map.fitBounds(L.latLngBounds(rt.geometry).pad(0.2));
  } catch (e) { pv.textContent = 'Não foi possível calcular a rota agora. ' + e.message; map.flyTo([r.lat, r.lng], 16); }
}
/* Lista de veículos do campo "Veículo" do formulário de entrega. */
function renderVehSelect() {
  const sel = $('#f-veh'), cur = sel.value;
  const own = new Set(dayDels().filter(d => d.byDriver && isOpen(d) && d.vehicleId).map(d => d.vehicleId));
  const opts = S.vehicles.map(v => [v.id, v.name + (v.driver ? ' · ' + v.driver : '') + (own.has(v.id) ? ' (rota do motorista)' : '') + (v.active ? '' : ' (inativo)')]);
  const key = JSON.stringify(opts);
  if (sel.dataset.k === key) return; // não fecha a lista aberta à toa
  sel.dataset.k = key;
  sel.replaceChildren(h('option', { value: '' }, 'Definir no "Otimizar rotas"'), ...opts.map(([id, t]) => h('option', { value: id }, t)));
  sel.value = S.vehicles.some(v => v.id === cur) ? cur : '';
}
function resetDeliveryForm() {
  editingDelivery = null; chosen = null; pickedClient = null; if (typeof closeSugg === 'function') closeSugg();
  if (pickDelivery) setPickDelivery(false);
  $('#dform').reset(); $('#f-date').value = opDay; $('#results').replaceChildren(); $('#preview').hidden = true; gPrev.clearLayers();
  $('#addsum').textContent = 'Nova entrega'; $('#btn-add').textContent = 'Adicionar entrega'; $('#btn-cancel').hidden = true;
}
function startEdit(d) {
  editingDelivery = d; chosen = null;
  $('#addbox').open = true; $('#f-client').value = d.client; $('#f-addr').value = d.address; $('#f-prio').value = d.priority; $('#f-notes').value = d.notes || '';
  $('#f-veh').value = S.vehicles.some(v => v.id === d.vehicleId) ? d.vehicleId : '';
  $('#f-date').value = d.date;
  $('#results').replaceChildren(); $('#preview').hidden = true; gPrev.clearLayers();
  $('#addsum').textContent = 'Corrigir entrega'; $('#btn-add').textContent = 'Salvar correção'; $('#btn-cancel').hidden = false;
  $('#f-addr').focus(); $('#addbox').scrollIntoView({ block: 'nearest' });
}
$('#btn-search').addEventListener('click', doSearch);
$('#f-addr').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
$('#f-addr').addEventListener('input', () => { chosen = null; $('#results').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', 'false')); });
$('#btn-cancel').addEventListener('click', resetDeliveryForm);
$('#dform').addEventListener('submit', async e => {
  e.preventDefault();
  const client = $('#f-client').value.trim(), address = $('#f-addr').value.trim();
  if (!address) return toast('Informe o endereço da entrega.');
  const body = { client, address, priority: $('#f-prio').value, notes: $('#f-notes').value.trim() };
  if (chosen) Object.assign(body, { lat: chosen.lat, lng: chosen.lng, label: chosen.label });
  if (pickedClient && !editingDelivery) body.clientId = pickedClient.id;
  const vid = $('#f-veh').value, vname = vid ? $('#f-veh').selectedOptions[0].textContent : '';
  const curVid = editingDelivery && S.vehicles.some(v => v.id === editingDelivery.vehicleId) ? editingDelivery.vehicleId : '';
  const date = $('#f-date').value || opDay, newDay = editingDelivery && date !== editingDelivery.date;
  if (editingDelivery ? vid !== curVid || (newDay && vid) : vid) body.vehicleId = vid;
  if (!editingDelivery || newDay) body.date = date;
  const otherDay = date !== opDay ? ' Ela está em ' + dayLabel(date) + '.' : '';
  const b = $('#btn-add'); b.disabled = true;
  try {
    if (editingDelivery) {
      const d = editingDelivery;
      if (address === d.address && !chosen && d.geoStatus === 'ok') delete body.address;
      await api('PATCH', '/api/deliveries/' + d.id, body);
      toast((body.vehicleId ? 'Entrega movida para a rota de ' + vname + '.' : body.vehicleId === '' || newDay ? 'Entrega atualizada e fora de rota. Use "Otimizar rotas" para incluí-la.' : 'Entrega atualizada.') + (newDay ? otherDay : ''));
    } else {
      await api('POST', '/api/deliveries', body);
      toast((vid ? 'Entrega incluída no fim da rota de ' + vname + '.' : chosen ? 'Entrega adicionada. Use "Otimizar rotas" para incluí-la.' : 'Entrega adicionada. O sistema está localizando o endereço.') + otherDay);
    }
    resetDeliveryForm();
  } catch (err) { toast(err.message); } finally { b.disabled = false; }
});
$('#btn-carry').addEventListener('click', async () => {
  const day = opDay, n = dayDels().filter(d => isOpen(d) || (d.status === 'nao_entregue' && !d.rescheduledTo)).length;
  if (day > S.today) return toast('Este dia ainda não chegou. Para mudar entregas de dia, use a aba Semana.');
  if (!n) return toast('Nenhuma entrega não entregue para enviar em ' + dayLabel(day) + '.');
  const to = addDays(day, 1) < S.today ? S.today : addDays(day, 1);
  if (!confirm('Enviar ' + n + ' entrega(s) não entregue(s) de ' + dayLabel(day) + ' para ' + dayLabel(to) + '?\n\nAs pendentes ficam registradas como "não entregue (Reagendada)" neste dia, e uma cópia de cada uma vai para ' + fmtDay(to) + ', no mesmo veículo.')) return;
  try { const r = await api('POST', '/api/day/carry-over', { date: day }); toast(r.sent + ' entrega(s) enviada(s) para ' + dayLabel(r.next) + '.'); } catch (e) { toast(e.message); }
});
$('#btn-delopen').addEventListener('click', async () => {
  const day = opDay, n = dayDels().filter(isOpen).length;
  if (!n) return toast('Não há entregas pendentes em ' + dayLabel(day) + '.');
  if (!confirm('Excluir as ' + n + ' entrega(s) pendente(s) de ' + dayLabel(day) + '? As entregues e as não entregues continuam no histórico.')) return;
  try { const r = await api('POST', '/api/day/delete-open', { date: day }); routes = {}; drawRoutes(); toast(r.deleted + ' entrega(s) pendente(s) excluída(s).'); } catch (e) { toast(e.message); }
});
$('#btn-opt').addEventListener('click', async () => {
  const b = $('#btn-opt'); b.disabled = true; b.textContent = 'Calculando rotas…';
  try {
    const s = await api('POST', '/api/optimize', { date: opDay });
    await loadRoutes(); fitAll();
    toast('Rotas geradas para ' + s.stops + ' entregas em ' + s.vehicles + ' veículos.');
  } catch (e) { toast(e.message); } finally { b.disabled = false; b.textContent = 'Otimizar rotas'; }
});

/* ---------------- frota e depósito ---------------- */
let editingVehicle = null, settingsInit = false;
function ago(t) { if (!t) return null; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'agora' : m < 120 ? 'há ' + m + ' min' : m < 2880 ? 'há ' + Math.round(m / 60) + ' h' : 'há ' + Math.round(m / 1440) + ' dias'; }
function renderFleet() {
  const box = $('#vlist'); box.replaceChildren();
  const k = S.tracker;
  if (k && k.on) box.append(h('p', { class: 'hint' + (k.error ? ' warn' : '') }, 'Rastreador A3: ' + (k.error ? k.error + (k.at ? ' Última leitura às ' + fmtHour(k.at) + '.' : '') + ' Nova tentativa automática.' : k.ok ? 'conectado · última leitura às ' + fmtHour(k.at) + ' · ' + S.vehicles.filter(v => v.tracker).length + ' de ' + S.vehicles.length + ' veículos encontrados pela placa' : 'conectando…')));
  if (!S.vehicles.length) box.append(h('div', { class: 'empty' }, 'Nenhum veículo cadastrado. Use o formulário abaixo.'));
  for (const v of S.vehicles) {
    const all = dayDels().filter(d => d.vehicleId === v.id), pend = all.filter(isOpen).length, r = routes[v.id];
    const sig = signalOf(v);
    const link = location.origin + '/m/' + v.token;
    const input = h('input', { readonly: true, value: link, 'aria-label': 'Link do motorista de ' + v.name, onfocus: e => e.target.select() });
    box.append(h('div', { class: 'vcard' + (v.active ? '' : ' off'), style: '--c:' + colorOf(v.id) },
      h('div', { class: 'vhead' }, h('h2', {}, v.name), v.plate ? h('span', { class: 'plate' }, v.plate) : null, h('span', { class: 'hint' }, v.driver || 'Sem motorista')),
      h('div', { class: 'chips', style: 'margin:0' },
        h('span', { class: 'chip' + (v.status === 'em_rota' ? ' next' : '') }, v.active ? (v.status === 'em_rota' ? 'Em rota' : 'Disponível') : 'Fora de serviço'),
        h('span', { class: 'chip ' + sig.cls }, sig.txt),
        k && k.ok && !v.tracker ? h('span', { class: 'chip warn' }, v.plate ? 'Placa não encontrada no rastreador' : 'Sem placa: não dá para ligar ao rastreador') : null),
      v.posSource === 'rastreador' && v.tracker.address ? h('p', { class: 'hint' }, 'Posição: ' + v.tracker.address) : null,
      manyDepots() ? h('p', { class: 'hint' }, 'Depósito padrão: ' + (defaultDepot(v) ? defaultDepot(v).name : '–') + (depotOfLoad(v.id, opDay) !== defaultDepot(v) && depotOfLoad(v.id, opDay) ? ' · em ' + dayLabel(opDay) + ' sai de ' + depotOfLoad(v.id, opDay).name : '')) : null,
      h('p', { class: 'hint' }, (all.length ? all.filter(d => d.status === 'entregue').length + '/' + all.length + ' entregues em ' + dayLabel(opDay) + (r && pend ? ' · ' + fmtKm(r.distanceM / 1000) + ' · ' + fmtMin(r.durationS / 60) : '') : 'Sem entregas em ' + dayLabel(opDay))),
      S.readOnly ? null : h('div', { class: 'field' }, h('label', {}, 'Página do motorista (ele entra com o próprio login)'),
        h('div', { class: 'linkbox' }, input, h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(link); toast('Link copiado.'); } catch (e) { input.select(); toast('Selecionei o link. Use copiar do celular.'); } } }, 'Copiar'))),
      h('div', { class: 'inline wrap' },
        v.lat != null ? h('button', { class: 'btn small', type: 'button', onclick: () => { map.flyTo([v.lat, v.lng], 16, { duration: 0.6 }); $('#map').scrollIntoView({ block: 'nearest' }); } }, 'Ver no mapa') : null,
        h('button', { class: 'btn small edit', type: 'button', onclick: () => startEditVehicle(v) }, 'Editar'),
        h('button', { class: 'btn small edit', type: 'button', onclick: () => api('PATCH', '/api/vehicles/' + v.id, { active: !v.active }).catch(e => toast(e.message)) }, v.active ? 'Tirar de serviço' : 'Colocar em serviço'),
        h('button', { class: 'btn small edit', type: 'button', onclick: () => { if (confirm('Remover o veículo ' + v.name + '? As entregas pendentes dele ficam sem rota.')) api('DELETE', '/api/vehicles/' + v.id).catch(e => toast(e.message)); } }, 'Remover'))));
  }
}
function startEditVehicle(v) {
  editingVehicle = v; $('#v-name').value = v.name; $('#v-plate').value = v.plate || ''; $('#v-driver').value = v.driver || ''; $('#v-kind').value = v.kind || 'van';
  renderVehDepotSelect(); $('#v-depot').value = depotById(v.depotId) ? v.depotId : '';
  $('#vtitle').textContent = 'Editar veículo'; $('#btn-vsave').textContent = 'Salvar alterações'; $('#btn-vcancel').hidden = false; $('#v-name').focus();
  $('#vform').scrollIntoView({ block: 'nearest' });
}
function resetVehicleForm() { editingVehicle = null; $('#vform').reset(); $('#v-depot').value = ''; $('#vtitle').textContent = 'Novo veículo'; $('#btn-vsave').textContent = 'Cadastrar veículo'; $('#btn-vcancel').hidden = true; }
$('#btn-vcancel').addEventListener('click', resetVehicleForm);
$('#vform').addEventListener('submit', async e => {
  e.preventDefault();
  const body = { name: $('#v-name').value.trim(), plate: $('#v-plate').value.trim(), driver: $('#v-driver').value.trim(), kind: $('#v-kind').value, depotId: $('#v-depot').value };
  if (!body.name) return toast('Informe o nome do veículo.');
  try {
    if (editingVehicle) await api('PATCH', '/api/vehicles/' + editingVehicle.id, body); else await api('POST', '/api/vehicles', body);
    toast(editingVehicle ? 'Veículo atualizado.' : 'Veículo cadastrado. Copie o link do motorista abaixo.');
    resetVehicleForm();
  } catch (err) { toast(err.message); }
});
let editingDepot = null;
$('#sform').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#s-dname').value.trim(), addr = $('#s-depot').value.trim();
  const ed = editingDepot, moved = !ed || depotPt || addr !== ed.address;
  if (moved && !addr && !depotPt) return toast('Informe o endereço do depósito ou marque o ponto no mapa.');
  const body = { name };
  if (moved) Object.assign(body, { address: addr || 'Ponto marcado no mapa' }, depotPt ? { lat: depotPt.lat, lng: depotPt.lng, label: addr || 'Ponto marcado no mapa' } : {});
  const b = $('#btn-settings'); b.disabled = true; b.textContent = 'Localizando…';
  try {
    if (ed) await api('PATCH', '/api/depots/' + ed.id, body); else await api('POST', '/api/depots', body);
    toast(ed ? 'Depósito atualizado.' + (moved ? ' As rotas abertas que saem dele foram refeitas.' : '') : 'Depósito cadastrado.'); fitted = false;
    resetDepotForm();
  } catch (err) { toast(err.message); } finally { b.disabled = false; b.textContent = 'Salvar e localizar'; }
});
function resetDepotForm() {
  editingDepot = null; depotPt = null; pickDepot = false; gPrev.clearLayers(); $('#sform').reset();
  $('#btn-depot-pick').textContent = 'Marcar no mapa'; $('#btn-dcancel').hidden = true;
  $('#deptitle').textContent = S.depots.length ? 'Novo depósito' : 'Depósito (ponto de saída e chegada)';
  $('#s-status').textContent = S.depots.length ? '' : 'Depósito ainda não definido. Informe o endereço e salve.';
}
function startEditDepot(dp) {
  resetDepotForm(); editingDepot = dp;
  $('#s-dname').value = dp.name; $('#s-depot').value = dp.address;
  $('#deptitle').textContent = 'Editar depósito'; $('#btn-dcancel').hidden = false; $('#s-status').textContent = 'Localizado: ' + dp.label;
  $('#s-dname').focus(); $('#sform').scrollIntoView({ block: 'nearest' });
}
$('#btn-dcancel').addEventListener('click', resetDepotForm);
$('#xform').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api('PUT', '/api/settings', { suffix: $('#s-suffix').value.trim() }); toast('Cidade e estado padrão salvos.'); } catch (err) { toast(err.message); }
});
function renderSettings() {
  if (!settingsInit && gotState) {
    settingsInit = true;
    $('#s-suffix').value = (S.settings && S.settings.suffix) || '';
    resetDepotForm();
    if (!S.depots.length && !S.readOnly) { document.querySelector('#t-veh').click(); }
  }
  if (editingDepot && !depotById(editingDepot.id)) resetDepotForm();
  renderDepots(); renderVehDepotSelect(); renderLoads();
}
function renderDepots() {
  const box = $('#deplist'); box.replaceChildren();
  if (!S.depots.length) { box.append(h('div', { class: 'empty' }, 'Nenhum depósito cadastrado. Use o formulário abaixo.')); return; }
  S.depots.forEach((dp, i) => {
    const users = S.vehicles.filter(v => defaultDepot(v) === dp).map(v => v.name);
    box.append(h('div', { class: 'dep' },
      h('div', { class: 'vhead' }, h('h2', {}, (manyDepots() ? depotPinTxt(dp) + ' · ' : '') + dp.name), i === 0 && manyDepots() ? h('span', { class: 'chip next' }, 'Principal') : null),
      h('div', { class: 'addr' }, dp.label || dp.address),
      manyDepots() ? h('div', { class: 'hint' }, users.length ? 'Padrão de: ' + users.join(', ') : 'Nenhum veículo tem este como padrão.') : null,
      h('div', { class: 'inline edit' },
        h('button', { class: 'btn small', type: 'button', onclick: () => startEditDepot(dp) }, 'Editar'),
        i > 0 ? h('button', { class: 'btn small', type: 'button', onclick: () => api('PATCH', '/api/depots/' + dp.id, { main: true }).then(() => toast(dp.name + ' agora é o depósito principal.')).catch(x => toast(x.message)) }, 'Tornar principal') : null,
        h('button', { class: 'btn small', type: 'button', onclick: () => {
          const msg = S.depots.length === 1 ? 'Remover o único depósito? Sem depósito não dá para otimizar as rotas.' : 'Remover o depósito ' + dp.name + '? Os veículos e as cargas que saíam dele passam a sair do ' + (i === 0 ? S.depots[1].name : S.depots[0].name) + ' (ou do depósito padrão do veículo).';
          if (confirm(msg)) api('DELETE', '/api/depots/' + dp.id).catch(x => toast(x.message));
        } }, 'Remover'))));
  });
}
/* Campo "Depósito padrão" do cadastro de veículo. */
function renderVehDepotSelect() {
  const sel = $('#v-depot'), cur = sel.value;
  $('#v-depot-f').hidden = !manyDepots() && !(editingVehicle && depotById(editingVehicle.depotId));
  const opts = [['', 'Principal' + (S.depots[0] ? ' (' + S.depots[0].name + ')' : '')], ...S.depots.slice(1).map(dp => [dp.id, dp.name])];
  const key = JSON.stringify(opts);
  if (sel.dataset.k === key) return;
  sel.dataset.k = key;
  sel.replaceChildren(...opts.map(([id, t]) => h('option', { value: id }, t)));
  sel.value = opts.some(o => o[0] === cur) ? cur : '';
}
/* "Saída das cargas": depósito de cada veículo no dia em operação. */
function renderLoads() {
  const box = $('#loadbox'), vs = S.vehicles.filter(v => v.active || dayDels().some(d => d.vehicleId === v.id));
  box.hidden = !manyDepots() || !vs.length;
  if (box.hidden) return;
  const past = opDay < S.today;
  const key = JSON.stringify([opDay, past, S.depots.map(d => [d.id, d.name]), vs.map(v => [v.id, v.name, v.driver, (depotOfLoad(v.id, opDay) || {}).id, !!S.loadDepots[v.id + '@' + opDay], v.depotId])]);
  if (box.dataset.k === key || box.contains(document.activeElement)) return; // não troca a lista enquanto alguém escolhe
  box.dataset.k = key;
  $('#loadhint').hidden = past;
  $('#loadlist').replaceChildren(...vs.map(v => {
    const cur = depotOfLoad(v.id, opDay), def = defaultDepot(v), chosenDay = !!S.loadDepots[v.id + '@' + opDay];
    const sel = h('select', { 'aria-label': 'Depósito de saída de ' + v.name + ' em ' + dayLabel(opDay), disabled: past,
      onchange: async e => {
        const id = e.target.value; e.target.disabled = true;
        try { await api('PUT', '/api/loads', { vehicleId: v.id, date: opDay, depotId: id }); toast('A carga de ' + v.name + ' em ' + dayLabel(opDay) + ' sai de ' + depotById(id).name + '.'); }
        catch (x) { toast(x.message); e.target.value = cur ? cur.id : ''; }
        finally { e.target.disabled = past; e.target.blur(); }
      } }, ...S.depots.map(dp => h('option', { value: dp.id }, dp.name + (dp === def ? ' (padrão)' : ''))));
    sel.value = cur ? cur.id : '';
    return h('div', { class: 'load', style: '--c:' + colorOf(v.id) },
      h('div', {}, h('div', { class: 'who' }, v.name + (v.driver ? ' · ' + v.driver : '')), chosenDay ? h('div', { class: 'hint' }, 'Escolhido para este dia') : null), sel);
  }));
}

let pickDepot = false, depotPt = null;
$('#btn-depot-pick').addEventListener('click', () => {
  pickDepot = !pickDepot;
  $('#btn-depot-pick').textContent = pickDepot ? 'Clique no mapa…' : (depotPt ? 'Mudar ponto' : 'Marcar no mapa');
  if (pickDepot) toast('Clique no mapa, no local do depósito. Use o zoom para ficar preciso.');
});
$('#btn-addr-pick').addEventListener('click', () => setPickDelivery(!pickDelivery));
map.on('click', e => {
  if (fenceDraw) { fenceAddPoint(e.latlng); return; }
  if (pickDelivery) {
    setPickDelivery(false);
    const r = { lat: Math.round(e.latlng.lat * 1e6) / 1e6, lng: Math.round(e.latlng.lng * 1e6) / 1e6, label: 'Ponto marcado no mapa', approx: false };
    const box = $('#results'); box.replaceChildren();
    const b = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => selectResult(r, b) }, r.label);
    box.append(b); selectResult(r, b);
    if (!$('#f-addr').value.trim()) toast('Ponto marcado. Escreva também o endereço (ou uma referência) no campo Endereço.');
    return;
  }
  if (pickForm) {
    pickForm = false; formPt = { lat: Math.round(e.latlng.lat * 1e6) / 1e6, lng: Math.round(e.latlng.lng * 1e6) / 1e6 };
    showFormPoint(); return;
  }
  if (pickClientId) {
    const id = pickClientId; pickClientId = null;
    api('PATCH', '/api/clients/' + id, { lat: Math.round(e.latlng.lat * 1e6) / 1e6, lng: Math.round(e.latlng.lng * 1e6) / 1e6 }).then(() => { toast('Ponto salvo no cadastro do cliente.'); if (map.hasLayer(gClients)) loadClientMap(); }).catch(x => toast(x.message));
    return;
  }
  if (!pickDepot) return;
  pickDepot = false; depotPt = { lat: Math.round(e.latlng.lat * 1e6) / 1e6, lng: Math.round(e.latlng.lng * 1e6) / 1e6 };
  gPrev.clearLayers(); L.marker([depotPt.lat, depotPt.lng], { icon: pinIcon('D', '#12202b', 'deposito') }).addTo(gPrev);
  $('#btn-depot-pick').textContent = 'Mudar ponto';
  toast('Ponto marcado. Aperte "Salvar e localizar" para confirmar.');
});

/* ---------------- importação de clientes ---------------- */
let sheet = null, importTotal = 0, pickClientId = null;
const RX = {
  code: /(c[oó]d|\bid\b|matr[ií]cula)/i, client: /(cliente|nome|raz[aã]o|fantasia|destinat)/i, street: /(endere[cç]o|logradouro|\brua\b)/i,
  bairro: /bairro/i, cep: /\bcep\b/i, city: /(cidade|munic)/i, uf: /^(uf|estado)$/i, notes: /(obs|observa)/i, phone: /(fone|telefone|celular|whats|contato)/i
};
$('#f-file').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  if (typeof XLSX === 'undefined') return toast('A biblioteca de planilhas não carregou. Verifique a internet e recarregue a página.');
  try {
    const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    let aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false });
    aoa = aoa.map(r => r.map(c => String(c).trim())).filter(r => r.some(c => c));
    if (aoa.length < 2) throw new Error('A planilha precisa ter uma linha de títulos e ao menos uma linha de dados.');
    const width = Math.max(...aoa.map(r => r.length));
    const cols = []; for (let i = 0; i < width; i++) if (aoa.some(r => r[i])) cols.push(i);
    sheet = { headers: Array.from({ length: width }, (_, i) => aoa[0][i] || 'Coluna ' + (i + 1) + ' (sem título)'), cols, rows: aoa.slice(1) };
    buildMapping();
  } catch (err) { sheet = null; $('#mapping').hidden = true; toast(err.message || 'Não consegui ler este arquivo.'); }
});
function buildMapping() {
  const opts = blank => [blank ? h('option', { value: '' }, '(nenhuma)') : null, ...sheet.cols.map(i => h('option', { value: i }, sheet.headers[i]))];
  const find = (rx, skip = []) => { const i = sheet.cols.find(k => !skip.includes(k) && rx.test(sheet.headers[k])); return i === undefined ? '' : String(i); };
  const code = find(RX.code), skipCode = code === '' ? [] : [+code], client = find(RX.client, skipCode);
  const set = (id, blank, val) => { $(id).replaceChildren(...opts(blank)); $(id).value = val; $(id).onchange = updatePreview; };
  set('#m-code', true, code); set('#m-client', false, client || String(sheet.cols[0]));
  set('#m-street', false, find(RX.street, skipCode) || String(sheet.cols[Math.min(1, sheet.cols.length - 1)]));
  set('#m-bairro', true, find(RX.bairro)); set('#m-cep', true, find(RX.cep)); set('#m-city', true, find(RX.city)); set('#m-uf', true, find(RX.uf)); set('#m-notes', true, find(RX.notes)); set('#m-phone', true, find(RX.phone, skipCode));
  $('#mapping').hidden = false; updatePreview();
}
function composeRows() {
  const v = (r, id) => ($(id).value === '' ? '' : (r[+$(id).value] || ''));
  return sheet.rows.map(r => ({ code: v(r, '#m-code'), client: v(r, '#m-client'), street: v(r, '#m-street'), bairro: v(r, '#m-bairro'), cep: v(r, '#m-cep'), city: v(r, '#m-city'), uf: v(r, '#m-uf'), notes: v(r, '#m-notes'), phone: v(r, '#m-phone') }));
}
function updatePreview() {
  const rows = composeRows(), tb = $('#m-preview'); tb.replaceChildren();
  let usable = 0, noNum = 0, cepFull = 0, cepPart = 0, cepNone = 0; const skipped = [], shown = [];
  rows.forEach(r => {
    const sp = Clean.cleanStreet(r.street), cep = Clean.cleanCep(r.cep);
    if (!sp.street && cep.length !== 8) { skipped.push(Clean.cleanName(r.client) || '(sem nome)'); return; }
    usable++; if (!sp.number) noNum++;
    if (cep.length === 8) cepFull++; else if (cep) cepPart++; else cepNone++;
    if (shown.length < 4) shown.push([(r.code ? r.code + ' · ' : '') + (Clean.cleanName(r.client) || '(sem nome)'), Clean.fmtAddress({ street: sp.street, number: sp.number, bairro: Clean.titleCase(r.bairro), cep, uf: r.uf.toUpperCase() || Clean.ufFromCep(cep), city: Clean.titleCase(r.city) })]);
  });
  shown.forEach(s => tb.append(h('tr', {}, h('td', {}, s[0]), h('td', {}, s[1]))));
  const hasCity = $('#m-city').value !== '';
  const lines = [usable + ' clientes serão importados' + (skipped.length ? '. ' + skipped.length + ' sem endereço e sem CEP serão ignorados (' + skipped.slice(0, 4).join(', ') + (skipped.length > 4 ? '…' : '') + ').' : '.')];
  lines.push('CEP completo: ' + cepFull + ' · CEP incompleto: ' + cepPart + ' · sem CEP: ' + cepNone + '.');
  if (cepPart) lines.push('Com CEP incompleto, o estado é deduzido pelo CEP e a cidade é procurada pelo nome da rua e do bairro.');
  if (noNum) lines.push(noNum + ' sem número: ficam com a posição aproximada da rua.');
  if (cepNone && !hasCity) lines.push('Atenção: ' + cepNone + ' sem CEP e a planilha não tem cidade. Para esses, o sistema usa a cidade padrão da aba Frota.');
  $('#m-hint').replaceChildren(...lines.flatMap((t, i) => (i ? [h('br'), t] : [t])));
  $('#btn-import').disabled = !usable;
}
$('#btn-import').addEventListener('click', async () => {
  const rows = composeRows().filter(r => r.street || r.cep);
  if (!rows.length) return;
  const b = $('#btn-import'); b.disabled = true; b.textContent = 'Enviando…';
  try {
    const r = await api('POST', '/api/clients/import', { rows, alsoDeliver: $('#m-also').checked, date: opDay });
    importTotal = r.created + r.updated;
    toast(r.created + ' clientes novos, ' + r.updated + ' atualizados' + (r.delivered ? ', ' + r.delivered + ' incluídos nas entregas de ' + dayLabel(opDay) : '') + '. Localizando os endereços…' + (r.truncated ? ' (limite de 20.000 linhas)' : ''));
    $('#mapping').hidden = true; $('#f-file').value = ''; sheet = null; $('#m-also').checked = false;
  } catch (e) { toast(e.message); } finally { b.disabled = false; b.textContent = 'Importar clientes'; }
});
$('#btn-reg-clear').addEventListener('click', async () => {
  if (!confirm('Apagar todo o cadastro de clientes? As entregas já criadas continuam.')) return;
  try { await api('POST', '/api/clients/clear'); importTotal = 0; toast('Cadastro de clientes apagado.'); } catch (e) { toast(e.message); }
});
function renderRegistry() {
  $('#reg-count').textContent = S.clientCount ? S.clientCount + ' clientes cadastrados' + (S.clientFailed ? ', ' + S.clientFailed + ' sem localização no mapa.' : '.') : 'Nenhum cliente cadastrado ainda.';
  $('#client-hint').textContent = S.clientCount ? S.clientCount + ' clientes cadastrados. Digite o código ou o nome para buscar.' : 'Cadastre ou importe seus clientes na aba Clientes para ter sugestões ao digitar.';
}
/* ---------------- cadastro de clientes à mão ---------------- */
let clientList = { total: 0, clients: [] }, clLimit = 50, clSeq = 0, clSig = '', clTimer = null, editingClient = null, pickForm = false, formPt = null;
async function loadClients() {
  const seq = ++clSeq;
  try { const r = await api('GET', '/api/clients/list?limit=' + clLimit + '&q=' + encodeURIComponent($('#c-q').value.trim())); if (seq === clSeq) { clientList = r; renderClients(); } } catch (e) { toast(e.message); }
}
/* Atualiza a lista quando o cadastro muda (importação, localização terminada, outro usuário). */
function watchClients() {
  const sig = [S.clientCount, S.clientFailed, S.geoPending].join();
  if (selectedTab !== 'p-imp' || S.readOnly || sig === clSig) return;
  clSig = sig; clearTimeout(clTimer); clTimer = setTimeout(loadClients, 300);
}
function geoChip(c) {
  if (c.geoStatus === 'pendente') return h('span', { class: 'chip' }, 'Localizando…');
  if (c.geoStatus !== 'ok') return h('span', { class: 'chip warn' }, c.geoError || 'Não localizado');
  return c.approx ? h('span', { class: 'chip warn' }, 'Posição aproximada') : h('span', { class: 'chip ok' }, c.geoSource === 'manual' ? 'Ponto marcado no mapa' : c.geoSource === 'entrega' ? 'Confirmado nas entregas' : 'Localizado');
}
function renderClients() {
  const q = $('#c-q').value.trim();
  $('#clist').replaceChildren(...(clientList.clients.length ? clientList.clients.map(c => h('div', { class: 'crow' },
    h('div', {}, h('div', { class: 'who' }, c.code ? h('span', { class: 'code' }, c.code) : null, c.name), h('div', { class: 'addr' }, c.address), c.phone ? h('div', { class: 'hint' }, c.phone) : null, h('div', { class: 'chips' }, geoChip(c))),
    h('div', { class: 'cacts' },
      h('button', { class: 'btn small', type: 'button', 'aria-label': 'Editar ' + c.name, onclick: () => openClientForm(c) }, 'Editar'),
      c.geoStatus === 'ok' ? h('button', { class: 'btn small', type: 'button', 'aria-label': 'Ver ' + c.name + ' no mapa', onclick: () => showOnMap(c) }, 'Ver no mapa') : null,
      h('button', { class: 'btn small', type: 'button', 'aria-label': 'Remover ' + c.name, onclick: () => removeClient(c) }, 'Remover'))))
    : [h('div', { class: 'empty' }, q ? 'Nenhum cliente com "' + q + '".' : 'Nenhum cliente cadastrado. Use "Novo cliente" ou importe a planilha abaixo.')]));
  const more = clientList.total - clientList.clients.length;
  $('#c-more').hidden = more <= 0; $('#c-more').textContent = 'Mostrar mais (' + more + ')';
}
function showOnMap(c) { gPrev.clearLayers(); L.marker([c.lat, c.lng], { icon: pinIcon('●', '#1456d6') }).addTo(gPrev).bindTooltip(c.name); map.flyTo([c.lat, c.lng], 17, { duration: 0.6 }); $('#map').scrollIntoView({ block: 'nearest' }); }
function removeClient(c) {
  const n = S.deliveries.filter(d => d.clientId === c.id && isOpen(d)).length;
  if (!confirm('Remover ' + c.name + ' do cadastro?' + (n ? ' Ele tem ' + n + ' entrega(s) aberta(s), que continuam no painel.' : ''))) return;
  api('DELETE', '/api/clients/' + c.id).then(() => { toast('Cliente removido.'); if (editingClient && editingClient.id === c.id) closeClientForm(); loadClients(); }).catch(e => toast(e.message));
}
/* c: cliente para editar, ou { code, name } para um cadastro novo já começado. */
function openClientForm(c = {}) {
  editingClient = c.id ? c : null; formPt = null; pickForm = false; gPrev.clearLayers();
  for (const k of ['code', 'phone', 'name', 'bairro', 'street', 'city', 'uf', 'notes']) $('#c-' + k).value = c[k] || '';
  $('#c-cep').value = c.cep ? Clean.fmtCep(c.cep) : '';
  const fixed = c.id && c.geoStatus === 'ok' && ['manual', 'entrega'].includes(c.geoSource);
  $('#c-keep-f').hidden = !(c.id && c.geoStatus === 'ok'); $('#c-keep').checked = !!fixed;
  $('#ctitle').textContent = c.id ? 'Editar ' + c.name : 'Novo cliente'; $('#c-save').textContent = c.id ? 'Salvar alterações' : 'Cadastrar cliente';
  $('#c-pick').textContent = 'Marcar o ponto no mapa'; $('#c-pickhint').textContent = c.id ? '' : 'Opcional: sem marcar, o painel localiza pelo endereço.';
  $('#cform').hidden = false;
  if (c.id && c.geoStatus === 'ok') showOnMap(c);
  $('#cform').scrollIntoView({ block: 'nearest' }); $(c.id || c.name ? '#c-street' : '#c-code').focus({ preventScroll: true });
}
function closeClientForm() { editingClient = null; formPt = null; pickForm = false; gPrev.clearLayers(); $('#cform').hidden = true; }
async function editClientById(id) { selectTab('p-imp'); try { openClientForm(await api('GET', '/api/clients/' + id)); } catch (e) { toast(e.message); } }
function showFormPoint() {
  gPrev.clearLayers(); L.marker([formPt.lat, formPt.lng], { icon: pinIcon('●', '#1456d6') }).addTo(gPrev);
  $('#c-pick').textContent = 'Mudar o ponto'; $('#c-pickhint').textContent = 'Ponto marcado. Salve para confirmar.';
}
$('#c-new').addEventListener('click', () => openClientForm());
$('#c-cancel').addEventListener('click', closeClientForm);
$('#c-more').addEventListener('click', () => { clLimit += 100; loadClients(); });
$('#c-q').addEventListener('input', () => { clLimit = 50; clearTimeout(clTimer); clTimer = setTimeout(loadClients, 200); });
$('#c-pick').addEventListener('click', () => {
  pickForm = !pickForm;
  $('#c-pick').textContent = pickForm ? 'Cancelar marcação' : formPt ? 'Mudar o ponto' : 'Marcar o ponto no mapa';
  $('#c-pickhint').textContent = pickForm ? 'Clique no mapa, no local do cliente.' : '';
  if (pickForm) $('#map').scrollIntoView({ block: 'nearest' });
});
/* CEP completo: preenche só o que está vazio. */
$('#c-cep').addEventListener('input', async e => {
  const cep = e.target.value.replace(/\D/g, ''); if (cep.length !== 8) return;
  try {
    const r = await api('GET', '/api/cep/' + cep);
    if ($('#c-cep').value.replace(/\D/g, '') !== cep) return;
    for (const [k, v] of [['street', r.street], ['bairro', r.bairro], ['city', r.city], ['uf', r.uf]]) if (v && !$('#c-' + k).value.trim()) $('#c-' + k).value = v;
  } catch (x) { toast(x.message + ' Preencha o endereço à mão.'); }
});
$('#cform').addEventListener('submit', async e => {
  e.preventDefault();
  const body = { keepPoint: $('#c-keep').checked && !$('#c-keep-f').hidden, ...(formPt || {}) }, b = $('#c-save');
  for (const k of ['code', 'phone', 'name', 'bairro', 'street', 'city', 'uf', 'notes', 'cep']) body[k] = $('#c-' + k).value.trim();
  b.disabled = true;
  try {
    const was = editingClient, c = was ? await api('PUT', '/api/clients/' + was.id, body) : await api('POST', '/api/clients', body);
    toast((was ? 'Cliente atualizado.' : 'Cliente cadastrado.') + (c.geoStatus === 'pendente' ? ' Localizando o endereço…' : '') + (plan ? ' Na aba Planejar, gere a proposta de novo.' : ''));
    closeClientForm(); if (!was) $('#c-q').value = c.code || c.name;
    loadClients();
  } catch (x) { toast(x.message); } finally { b.disabled = false; }
});
/* Relocalizar com o TomTom: só aparece com a chave cadastrada e quando há clientes para melhorar (ou uma rodada em andamento). */
function renderReloc() {
  const card = $('#reloccard'), r = S.reloc || {}, left = S.relocLeft || 0;
  card.hidden = !S.tomtom || (!r.running && !left && !r.finishedAt);
  if (card.hidden) return;
  const prog = $('#relocprog'), btn = $('#btn-reloc');
  prog.hidden = !r.running && !r.finishedAt;
  if (r.total) $('#relocbar').style.width = Math.min(100, Math.round(r.done / r.total * 100)) + '%';
  btn.disabled = !!r.running || !left;
  if (r.running) {
    $('#reloctitle').textContent = 'Relocalizando com o TomTom';
    $('#relocnote').textContent = r.done + ' de ' + r.total + ' clientes conferidos · ' + r.improved + ' com posição melhor (' + r.exact + ' no número exato). Você pode continuar usando o painel.';
  } else if (r.finishedAt) {
    $('#reloctitle').textContent = r.stopped ? 'Relocalização pausada' : 'Relocalização concluída';
    $('#relocnote').textContent = r.done + ' clientes conferidos · ' + r.improved + ' com posição melhor (' + r.exact + ' no número exato).' +
      (r.stopped ? ' ' + r.stopped : '') + (left ? ' Faltam ' + left + ' clientes.' : '') +
      ' Os que continuarem aproximados aparecem em amarelo no Mapa de clientes.';
  } else {
    $('#reloctitle').textContent = 'Melhorar a localização com o TomTom';
    $('#relocnote').textContent = left + ' clientes foram localizados pelo OpenStreetMap ou não foram achados. O TomTom busca de novo e só troca a posição quando encontra algo melhor. Pontos marcados à mão e confirmados nas entregas não mudam.';
  }
}
$('#btn-reloc').addEventListener('click', async () => {
  try {
    const r = await api('POST', '/api/clients/relocate');
    toast(r.total ? 'Relocalizando ' + r.total + ' clientes com o TomTom…' : 'Nenhum cliente para relocalizar.');
  } catch (e) { toast(e.message); }
});
function renderGeoProgress() {
  const card = $('#geoprog');
  if (!importTotal) { card.hidden = true; return; }
  card.hidden = false;
  const pend = S.geoPending, failed = S.clientFailed || 0;
  $('#geobar').style.width = Math.min(100, Math.round(Math.max(0, importTotal - pend) / importTotal * 100)) + '%';
  if (pend > 0) {
    $('#geotitle').textContent = 'Localizando endereços';
    $('#geonote').textContent = pend + ' restantes, cerca de ' + Math.max(1, Math.round(pend * 2.5 / 60)) + ' min. Você pode continuar usando o painel.';
  } else {
    $('#geotitle').textContent = 'Endereços localizados';
    $('#geonote').textContent = failed ? failed + ' clientes não foram encontrados no mapa. Corrija-os na lista abaixo.' : 'Tudo localizado.';
  }
}

/* ---------------- clientes não localizados ---------------- */
let failSig = null, failTimer = null;
async function loadFailed() {
  try { renderFailed(await api('GET', '/api/clients/failed')); } catch (e) { /* tenta no próximo evento */ }
}
function renderFailed(data) {
  const card = $('#failcard'), box = $('#faillist');
  const open = new Set([...box.querySelectorAll('details[open]')].map(d => d.dataset.id));
  if (!data.total) { card.hidden = true; box.replaceChildren(); return; }
  card.hidden = false; $('#failtitle').textContent = data.total + ' clientes não localizados';
  box.replaceChildren(...data.clients.map(c => {
    const st = h('input', { value: c.street, maxlength: 200, 'aria-label': 'Rua e número' }), bo = h('input', { value: c.bairro, maxlength: 80, 'aria-label': 'Bairro' }), ce = h('input', { value: c.cep, maxlength: 9, inputmode: 'numeric', 'aria-label': 'CEP' });
    const det = h('details', { 'data-id': c.id, open: open.has(c.id) }, h('summary', { class: 'hint' }, 'Corrigir endereço'),
      h('div', { class: 'form', style: 'padding:8px 0 0' }, h('div', { class: 'field' }, h('label', {}, 'Rua e número'), st), h('div', { class: 'two' }, h('div', { class: 'field' }, h('label', {}, 'Bairro'), bo), h('div', { class: 'field' }, h('label', {}, 'CEP'), ce)),
        h('button', { class: 'btn small primary', type: 'button', onclick: async () => { try { await api('PATCH', '/api/clients/' + c.id, { street: st.value, bairro: bo.value, cep: ce.value }); toast('Buscando de novo…'); } catch (e) { toast(e.message); } } }, 'Salvar e buscar de novo')));
    return h('div', { class: 'vcard', style: '--c:var(--warn)' },
      h('div', {}, h('div', { class: 'who' }, c.code ? h('span', { class: 'code' }, c.code) : null, c.name), h('div', { class: 'addr' }, c.address), h('div', { class: 'chips' }, h('span', { class: 'chip warn' }, c.error || 'Não encontrado'))),
      h('div', { class: 'inline' },
        h('button', { class: 'btn small', type: 'button', onclick: () => { pickClientId = c.id; toast('Clique no mapa, no local do cliente. Use o zoom para ficar preciso.'); } }, 'Marcar no mapa'),
        h('button', { class: 'btn small', type: 'button', onclick: () => api('PATCH', '/api/clients/' + c.id, { retry: true }).then(() => toast('Buscando de novo…')).catch(e => toast(e.message)) }, 'Tentar de novo')),
      det);
  }));
}
function checkFailed() { if (S.readOnly) return; if (S.clientFailed !== failSig) { failSig = S.clientFailed; clearTimeout(failTimer); failTimer = setTimeout(loadFailed, 600); } }

/* ---------------- sugestões de clientes ---------------- */
let pickedClient = null, suggItems = [], suggIdx = -1, suggTimer = null, suggSeq = 0;
const clientInput = $('#f-client'), suggBox = $('#sugg');
function closeSugg() { suggBox.hidden = true; clientInput.setAttribute('aria-expanded', 'false'); clientInput.removeAttribute('aria-activedescendant'); suggIdx = -1; }
function setActiveSugg(i) {
  suggIdx = i;
  [...suggBox.querySelectorAll('.opt')].forEach((o, k) => { o.setAttribute('aria-selected', String(k === i)); o.classList.toggle('active', k === i); if (k === i) { o.scrollIntoView({ block: 'nearest' }); clientInput.setAttribute('aria-activedescendant', o.id); } });
}
function renderSugg(items, q) {
  suggItems = items; suggBox.replaceChildren();
  if (!items.length) suggBox.append(h('div', { class: 'sugg-empty' }, 'Nenhum cliente cadastrado com "' + q + '". Você pode seguir digitando o nome e o endereço.'));
  items.forEach((c, i) => suggBox.append(h('div', { class: 'opt', role: 'option', id: 'sg' + i, 'aria-selected': 'false', onmousedown: e => { e.preventDefault(); pickClient(c); } },
    h('div', { class: 'opt-t' }, c.code ? h('span', { class: 'code' }, c.code) : null, c.name),
    h('div', { class: 'opt-a' }, c.address),
    (c.inRoute || c.geoStatus !== 'ok') ? h('div', { class: 'chips' },
      c.inRoute ? h('span', { class: 'chip warn' }, 'Já nas entregas de ' + fmtDay($('#f-date').value || opDay)) : null,
      c.geoStatus === 'falhou' ? h('span', { class: 'chip warn' }, 'Endereço não localizado') : null,
      c.geoStatus === 'pendente' ? h('span', { class: 'chip' }, 'Localizando…') : null) : null)));
  suggBox.hidden = false; clientInput.setAttribute('aria-expanded', 'true');
  setActiveSugg(items.length ? 0 : -1);
}
function pickClient(c) {
  pickedClient = c; clientInput.value = c.name; $('#f-addr').value = c.address;
  if (c.notes && !$('#f-notes').value) $('#f-notes').value = c.notes;
  closeSugg(); $('#results').replaceChildren(); chosen = null; gPrev.clearLayers();
  if (c.geoStatus === 'ok') selectResult({ lat: c.lat, lng: c.lng, label: c.label || c.address, approx: c.approx }, null);
  else { const pv = $('#preview'); pv.hidden = false; pv.textContent = c.geoStatus === 'pendente' ? 'O endereço deste cliente ainda está sendo localizado. Você pode adicionar a entrega mesmo assim.' : 'O endereço deste cliente não foi localizado. Corrija o endereço e use Buscar.'; }
  $('#btn-add').focus();
}
clientInput.addEventListener('input', () => {
  pickedClient = null; clearTimeout(suggTimer);
  const q = clientInput.value.trim();
  if (!q || !S.clientCount) { closeSugg(); return; }
  suggTimer = setTimeout(async () => {
    const seq = ++suggSeq;
    try { const r = await api('GET', '/api/clients/search?q=' + encodeURIComponent(q) + '&date=' + ($('#f-date').value || opDay)); if (seq === suggSeq && document.activeElement === clientInput) renderSugg(r.results, q); } catch (e) { /* sem sugestões */ }
  }, 150);
});
clientInput.addEventListener('keydown', e => {
  if (suggBox.hidden) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); if (suggItems.length) setActiveSugg((suggIdx + 1) % suggItems.length); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (suggItems.length) setActiveSugg((suggIdx - 1 + suggItems.length) % suggItems.length); }
  else if (e.key === 'Enter' && suggIdx >= 0) { e.preventDefault(); pickClient(suggItems[suggIdx]); }
  else if (e.key === 'Escape') { closeSugg(); }
});
clientInput.addEventListener('blur', () => setTimeout(closeSugg, 150));

/* ---------------- dia em operação ---------------- */
/* Dia escrito por extenso no celular ("ter, 22 de dez"); o "Hoje" some quando já é hoje. */
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'], MO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function renderDayTxt() {
  if (!opDay) return;
  const d = new Date(opDay + 'T12:00:00Z');
  $('#opday-txt b').textContent = WD[d.getUTCDay()] + ', ' + d.getUTCDate() + ' de ' + MO[d.getUTCMonth()] + (opDay.slice(0, 4) !== (S.today || opDay).slice(0, 4) ? ' de ' + opDay.slice(0, 4) : '');
  $('.daynav').classList.toggle('is-today', opDay === S.today);
}
function setOpDay(day) {
  if (!day || day === opDay) return;
  opDay = day; $('#opday').value = day;
  if (!editingDelivery) $('#f-date').value = day;
  routes = {}; drawRoutes(); fitted = false; lastDelKey = '';
  if (selectedTab === 'p-week') wkStart = monday(day);
  render(); loadRoutes();
  if (selectedTab === 'p-cmap') loadClientMap();
}
$('#opday').addEventListener('change', e => { if (e.target.value) setOpDay(e.target.value); });
$('#day-prev').addEventListener('click', () => setOpDay(addDays(opDay, -1)));
$('#day-next').addEventListener('click', () => setOpDay(addDays(opDay, 1)));
$('#day-today').addEventListener('click', () => setOpDay(S.today));
/* Aviso de entregas abertas de dias que já passaram (esquecidas sem fechar o dia). */
function renderLate() {
  const late = S.deliveries.filter(d => isOpen(d) && d.date < S.today), b = $('#late');
  b.hidden = !late.length;
  if (!late.length) return;
  const first = late.reduce((m, d) => (d.date < m ? d.date : m), late[0].date);
  b.textContent = late.length + ' entrega(s) ainda aberta(s) de dias anteriores · ver ' + dayLabel(first);
  b.onclick = () => setOpDay(first);
}

/* ---------------- semana: distribuir as entregas pelos dias ---------------- */
const monday = s => addDays(s, -((new Date(s + 'T12:00:00Z').getUTCDay() + 6) % 7));
let wkStart = '', wkSel = new Set(), wkCache = { key: '', list: null }, wkOpen = new Map();
async function weekDeliveries() {
  const end = addDays(wkStart, 6);
  if (wkStart >= S.stateFrom) return S.deliveries.filter(d => d.date >= wkStart && d.date <= end);
  /* Semanas antigas não vêm em tempo real: busca uma vez no servidor. */
  const key = wkStart;
  if (wkCache.key !== key) { wkCache = { key, list: null }; try { wkCache.list = (await api('GET', '/api/deliveries?from=' + wkStart + '&to=' + end)).deliveries; } catch (e) { toast(e.message); wkCache.list = []; } }
  return wkCache.list || [];
}
function weekRow(d) {
  const open = isOpen(d), v = S.vehicles.find(x => x.id === d.vehicleId);
  const date = h('input', { type: 'date', value: d.date, 'aria-label': 'Dia da entrega de ' + d.client, disabled: !open || S.readOnly, title: S.readOnly ? '' : open ? 'Mudar o dia da entrega' : 'Entrega concluída: o dia não muda',
    onchange: async e => { const to = e.target.value; if (!to) return; try { await api('PATCH', '/api/deliveries/' + d.id, { date: to }); toast(d.client + ' passou para ' + dayLabel(to) + '.'); } catch (x) { e.target.value = d.date; toast(x.message); } } });
  return h('div', { class: 'wrow' + (open ? '' : ' closed') },
    open && !S.readOnly ? h('input', { type: 'checkbox', 'aria-label': 'Selecionar ' + d.client, checked: wkSel.has(d.id), onchange: e => { if (e.target.checked) wkSel.add(d.id); else wkSel.delete(d.id); renderMoveBar(); } }) : h('span'),
    h('div', {}, h('div', { class: 'who' }, d.code ? h('span', { class: 'code' }, d.code) : null, d.client),
      h('div', { class: 'chips' }, h('span', { class: 'chip', style: v ? 'color:' + colorOf(v.id) + ';border-color:currentColor' : '' }, (v ? v.name : 'Sem veículo') + (d.trip ? ' · viagem ' + d.trip : '')), d.boxes ? h('span', { class: 'chip' }, d.boxes + ' cx') : null, statusChip(d), d.priority === 'alta' && open ? h('span', { class: 'chip alta' }, 'Alta') : null)),
    date);
}
async function renderWeek() {
  if (selectedTab !== 'p-week' || !wkStart) return;
  const start = wkStart, list = await weekDeliveries();
  if (start !== wkStart) return;
  const end = addDays(start, 6);
  $('#wk-title').textContent = 'Semana de ' + fmtDay(start) + ' a ' + fmtDay(end);
  const box = $('#wk-days'), parts = [];
  const openIds = new Set(); // seleção só de entregas abertas e visíveis
  if (S.today >= start && S.today <= end) {
    const late = S.deliveries.filter(d => isOpen(d) && d.date < S.today);
    if (late.length) parts.push(dayBlock('late', 'Abertas de dias anteriores', late, openIds));
  }
  for (let i = 0; i < 7; i++) { const day = addDays(start, i); parts.push(dayBlock(day, dayLabel(day), list.filter(d => d.date === day), openIds)); }
  for (const id of [...wkSel]) if (!openIds.has(id)) wkSel.delete(id);
  box.replaceChildren(...parts);
  renderMoveBar();
}
function dayBlock(day, title, ds, openIds) {
  ds = ds.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || String(a.vehicleId || '~').localeCompare(String(b.vehicleId || '~')) || a.order - b.order);
  ds.filter(isOpen).forEach(d => openIds.add(d.id));
  const ok = ds.filter(d => d.status === 'entregue').length, nok = ds.filter(d => d.status === 'nao_entregue').length, pend = ds.length - ok - nok;
  const isOpenNow = wkOpen.has(day) ? wkOpen.get(day) : ds.length > 0 && ds.length <= 40;
  const det = h('details', { class: 'wday' + (day === S.today ? ' today' : ''), open: isOpenNow, ontoggle: e => wkOpen.set(day, e.target.open) },
    h('summary', {}, h('span', { class: 'wtitle' }, title),
      h('span', { class: 'meta' }, ds.length ? ds.length + ' planejada' + (ds.length > 1 ? 's' : '') + (ok ? ' · ' + ok + ' entregue' + (ok > 1 ? 's' : '') : '') + (nok ? ' · ' + nok + ' não entregue' + (nok > 1 ? 's' : '') : '') + (pend && (ok || nok) ? ' · ' + pend + ' pendente' + (pend > 1 ? 's' : '') : '') : 'nenhuma entrega')),
    day !== 'late' ? h('div', { class: 'inline' }, h('button', { class: 'btn small', type: 'button', onclick: () => { setOpDay(day); selectTab('p-del'); } }, 'Abrir este dia no mapa'),
      ds.some(isOpen) ? h('button', { class: 'btn small edit', type: 'button', onclick: () => { ds.filter(isOpen).forEach(d => wkSel.add(d.id)); renderWeek(); } }, 'Selecionar pendentes') : null) : null,
    ds.map(weekRow));
  return det;
}
function renderMoveBar() {
  const n = wkSel.size;
  $('#wk-movebar').hidden = !n;
  $('#wk-selcount').textContent = n + ' entrega(s) selecionada(s). Mover para:';
  if (n && !$('#wk-to').value) $('#wk-to').value = opDay;
}
$('#wk-prev').addEventListener('click', () => { wkStart = addDays(wkStart, -7); renderWeek(); });
$('#wk-next').addEventListener('click', () => { wkStart = addDays(wkStart, 7); renderWeek(); });
$('#wk-clearsel').addEventListener('click', () => { wkSel.clear(); renderWeek(); });
$('#wk-move').addEventListener('click', async () => {
  const to = $('#wk-to').value;
  if (!to) return toast('Escolha o dia.');
  try {
    const r = await api('POST', '/api/deliveries/move', { ids: [...wkSel], date: to });
    wkSel.clear(); wkCache.key = '';
    toast(r.moved + ' entrega(s) movida(s) para ' + dayLabel(to) + '.' + (r.skipped.length ? ' Não movidas: ' + r.skipped.slice(0, 3).join(', ') + (r.skipped.length > 3 ? '…' : '') : ''));
  } catch (e) { toast(e.message); }
});

/* ---------------- planejar a semana pelo relatório de pedidos (PDF) ---------------- */
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/';
let plOrders = [], plan = null, plBusy = false;
async function readPdf(file) {
  let lib;
  try { lib = await import(PDFJS + 'pdf.min.mjs'); } catch (e) { throw new Error('O leitor de PDF não carregou. Verifique a internet e tente de novo.'); }
  lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise, pages = [];
  for (let i = 1; i <= doc.numPages; i++) pages.push((await (await doc.getPage(i)).getTextContent()).items.filter(t => t.str).map(t => ({ s: t.str, x: t.transform[4], y: t.transform[5] })));
  return Pedidos.parse(pages);
}
$('#pl-file').addEventListener('change', async e => {
  const files = [...e.target.files], note = $('#pl-read');
  if (!files.length) return;
  note.className = 'hint'; note.textContent = 'Lendo o relatório…'; plan = null; plOrders = []; renderPlan();
  const by = new Map(), msgs = []; let warn = false;
  for (const f of files) {
    try {
      const r = await readPdf(f);
      if (!r.orders.length) { msgs.push(f.name + ': nenhum pedido encontrado. Use o relatório "Pedidos de Venda Não faturados", exportado em PDF (não escaneado).'); warn = true; continue; }
      r.orders.forEach(o => by.set(o.number, o));
      const same = r.reported.orders === r.orders.length && r.reported.boxes !== null && Math.abs(r.reported.boxes - r.boxes) < 1;
      msgs.push((files.length > 1 ? f.name + ': ' : '') + r.orders.length + ' pedidos, ' + fmtInt(r.boxes) + ' caixas' + (same ? '. Confere com o total do relatório.' : r.reported.orders === null ? '. O total do relatório não foi encontrado para conferir.' : '. ATENÇÃO: o relatório informa ' + r.reported.orders + ' pedidos e ' + fmtInt(r.reported.boxes || 0) + ' caixas.'));
      if (!same) warn = true;
    } catch (x) { msgs.push(f.name + ': ' + x.message); warn = true; }
  }
  plOrders = [...by.values()];
  note.className = 'hint' + (warn ? ' warn' : ''); note.textContent = msgs.join(' ');
  const billed = plOrders.filter(o => o.billed).length;
  $('#pl-billed').hidden = !billed; $('#pl-open').checked = true;
  $('#pl-opent').textContent = 'Planejar só os não faturados (' + (plOrders.length - billed) + ' de ' + plOrders.length + ' pedidos)';
  $('#pl-form').hidden = !plOrders.length; renderPlanForm();
});
const planOrders = () => ($('#pl-open').checked ? plOrders.filter(o => !o.billed) : plOrders);

/* Custos da viagem: guardados no servidor, só para o administrador. */
let plCosts = null, plCostT = null, plCostSeq = 0;
const COST_ROWS = [['fuel', 'Combustível', 'R$ por litro'], ['wear', 'Desgaste', 'R$ por km: pneu, óleo, manutenção'], ['toll', 'Pedágio', 'R$ por viagem'], ['tax', 'Impostos e comissão', '% da venda, se não estiver no CMV'], ['meta', 'Lucro mínimo', '% da venda para ser viável. Vazio: 10%']];
const brl = (x, c = 0) => (Math.round(x * 10 ** c) < 0 ? '−' : '') + 'R$ ' + Math.abs(x).toLocaleString('pt-BR', { minimumFractionDigits: c, maximumFractionDigits: c });
/* "6,50", "6.50" e "1.250,00" viram número; vazio vira null; texto inválido, undefined. */
function readNum(s) { let t = String(s).trim(); if (!t) return null; if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : undefined; }
const showNum = x => (x === null || x === undefined ? '' : String(x).replace('.', ','));
async function loadCosts() {
  if (S.readOnly || !S.vehicles.length) return;
  try { if (!plCosts) plCosts = await api('GET', '/api/plan/costs'); renderCosts(); renderPlan(); } catch (e) { toast(e.message); }
}
function renderCosts() {
  const box = $('#pl-costf'), key = S.vehicles.map(v => v.id + v.name).join();
  if (box.dataset.k !== key) {
    box.dataset.k = key;
    const row = (id, name, tip, value, set) => h('label', { class: 'plcrow', for: id }, h('span', {}, h('b', {}, name), h('small', {}, tip)),
      h('input', { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', value: showNum(value), oninput: e => { const x = readNum(e.target.value); e.target.setAttribute('aria-invalid', String(x === undefined)); if (x === undefined) return; set(x); costSummary(); clearTimeout(plCostT); plCostT = setTimeout(saveCosts, 600); } }));
    box.replaceChildren(...S.vehicles.map(v => row('pc-k-' + v.id, 'Consumo: ' + v.name, 'km por litro', plCosts.kml[v.id], x => { plCosts.kml[v.id] = x; })),
      ...COST_ROWS.map(([k, name, tip]) => row('pc-' + k, name, tip, plCosts[k], x => { plCosts[k] = x; })));
  }
  renderStaff(); costSummary();
}
/* Funcionários: cada campo é salvo ao mudar. */
function renderStaff() {
  const box = $('#pl-staff'), key = JSON.stringify([plCosts.staff.map(s => s.id), S.vehicles.map(v => v.id + v.name)]);
  if (box.dataset.k === key) return;
  box.dataset.k = key;
  const pick = (s, k, label, opts) => h('div', { class: 'field' }, h('label', { for: 'ps-' + k + s.id }, label), h('select', { id: 'ps-' + k + s.id, onchange: e => saveStaff(s, { [k]: e.target.value }) }, opts.map(([v, t]) => h('option', { value: v, selected: v === s[k] }, t))));
  const money = (s, k, label) => h('div', { class: 'field' }, h('label', { for: 'ps-' + k + s.id }, label), h('input', { id: 'ps-' + k + s.id, type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'R$ por dia', value: showNum(s[k]),
    onchange: e => { const x = readNum(e.target.value); e.target.setAttribute('aria-invalid', String(x === undefined)); if (x === undefined) return toast('Digite só o valor, por exemplo 80 ou 80,50.'); saveStaff(s, { [k]: x }); } }));
  box.replaceChildren(...plCosts.staff.map(s => h('div', { class: 'staffrow' },
    h('div', { class: 'staffh' }, h('input', { type: 'text', value: s.name, maxlength: 60, 'aria-label': 'Nome', onchange: e => { if (!e.target.value.trim()) { e.target.value = s.name; return; } saveStaff(s, { name: e.target.value }); } }),
      h('button', { class: 'linkbtn', type: 'button', 'aria-label': 'Excluir ' + s.name, onclick: () => removeStaff(s) }, 'Excluir')),
    h('div', { class: 'two' }, pick(s, 'role', 'Função', [['motorista', 'Motorista'], ['auxiliar', 'Auxiliar']]), pick(s, 'vehicleId', 'Vai em', [['', 'Nenhum veículo'], ...S.vehicles.map(v => [v.id, v.name])]),
      money(s, 'daily', 'Diária'), money(s, 'wage', 'Salário')))),
    plCosts.staff.length ? '' : h('p', { class: 'hint' }, 'Nenhum funcionário cadastrado.'));
}
const staffDone = r => { plCosts.staff = r.staff; renderStaff(); costSummary(); renderPlan(); };
async function saveStaff(s, change) {
  try { const r = await api('PUT', '/api/plan/staff/' + s.id, change); Object.assign(s, r.staff.find(x => x.id === s.id)); costSummary(); renderPlan(); }
  catch (e) { toast('Não salvo: ' + e.message); }
}
async function removeStaff(s) {
  if (!confirm('Excluir ' + s.name + ' do cadastro de funcionários?')) return;
  try { staffDone(await api('DELETE', '/api/plan/staff/' + s.id)); } catch (e) { toast(e.message); }
}
$('#pl-staffnew').addEventListener('submit', async e => {
  e.preventDefault(); const f = $('#pl-staffname');
  try { staffDone(await api('POST', '/api/plan/staff', { name: f.value, role: 'auxiliar' })); f.value = ''; toast('Funcionário cadastrado. Escolha a função, o veículo e os valores.'); } catch (x) { toast(x.message); }
});
function costSummary() {
  const c = plCosts, empty = COST_ROWS.filter(([k]) => ['wear', 'toll'].includes(k) && c[k] === null).map(r => r[1].toLowerCase());
  if (!c.staff.length || c.staff.some(s => s.vehicleId && (s.daily === null || s.wage === null))) empty.push('diária ou salário');
  $('#pl-costsum').textContent = c.fuel ? 'Litro a ' + brl(c.fuel, 2) + '. ' + (empty.length ? 'Ainda vazio: ' + empty.join(', ') + '.' : 'Toque para mudar.') : 'Preencha para ver se cada saída compensa.';
}
async function saveCosts() {
  const seq = ++plCostSeq;
  try { await api('PUT', '/api/plan/costs', { ...plCosts, staff: undefined }); if (seq === plCostSeq) renderPlan(); } catch (e) { toast('Custos não salvos: ' + e.message); }
}
function renderPlanForm() {
  const vb = $('#pl-vans'), key = S.vehicles.map(v => v.id + v.name + v.kind + v.active).join();
  if (vb.dataset.k !== key) {
    const had = vb.dataset.k ? new Set(checked('#pl-vans')) : null; vb.dataset.k = key;
    vb.replaceChildren(...S.vehicles.map(v => h('label', {}, h('input', { type: 'checkbox', value: v.id, checked: had ? had.has(v.id) : v.active && v.kind !== 'caminhao' }), v.name)));
  }
  const db = $('#pl-days');
  if (db.dataset.k !== S.today && S.today) {
    db.dataset.k = S.today;
    db.replaceChildren(...Array.from({ length: 8 }, (_, i) => addDays(S.today, i)).map((d, i) => h('label', {}, h('input', { type: 'checkbox', value: d, checked: i > 0 && !['Sáb', 'Dom'].includes(wdName(d)) }), wdName(d) + ' ' + fmtDay(d) + (i ? '' : ' (hoje)'))));
  }
}
const checked = sel => [...document.querySelectorAll(sel + ' input:checked')].map(x => x.value);
const planBody = () => ({ orders: planOrders().map(({ number, date, code, client, boxes, sale, cmv }) => ({ number, date, code, client, boxes, sale, cmv })), vans: checked('#pl-vans'), days: checked('#pl-days'), cap: +$('#pl-cap').value, tripsPerDay: +$('#pl-trips').value, workH: +$('#pl-work').value, stopMin: +$('#pl-stop').value, maxKm: +$('#pl-max').value, replan: $('#pl-replan').checked });
let plSent = null;
async function runPlan(body) {
  if (plBusy) return; plBusy = true;
  const b = $('#pl-go'); b.disabled = true; b.textContent = 'Calculando as cargas…';
  try { plan = await api('POST', '/api/plan', body); plSent = { ...body, loads: undefined }; renderPlan(); }
  catch (e) { toast(e.message); } finally { plBusy = false; b.disabled = false; b.textContent = 'Gerar proposta'; }
}
$('#pl-form').addEventListener('submit', e => { e.preventDefault(); if (!planOrders().length) return toast('Todos os pedidos deste relatório já foram faturados. Desmarque a opção do passo 1 para planejar mesmo assim.'); runPlan(planBody()); });
/* Move um cliente para outra carga, para uma viagem nova ou para fora da semana, e refaz as contas. */
function movePlan(key, to) {
  const loads = plan.loads.map(l => ({ vehicleId: l.vehicleId, date: l.date, trip: l.trip, keys: l.items.map(i => i.key).filter(k => k !== key) }));
  if (to.startsWith('new:')) { const [, vehicleId, date] = to.split(':'); loads.push({ vehicleId, date, trip: 99, keys: [key] }); }
  else if (to !== 'out') loads[+to].keys.push(key);
  runPlan({ ...plSent, loads: loads.filter(l => l.keys.length) });
}
const vName = id => (S.vehicles.find(v => v.id === id) || { name: 'Veículo removido' }).name;
const pctTxt = p => p.toFixed(1).replace('.', ',') + '%';
const LEVEL = { ok: ['✓ Boa ocupação', 'ok'], warn: ['! Ocupação ou jornada', 'warn'], bad: ['✕ Ajustar carga', 'alta'] };
const MARK = { ok: '✓ Viável', warn: '! Atenção', bad: '✕ Inviável', none: 'Sem cálculo' };
const loadName = l => vName(l.vehicleId) + ', ' + wdName(l.date) + ' ' + fmtDay(l.date) + ', viagem ' + l.trip;
const plOpen = new Set(); // contas abertas ("Ver a conta")
const noneText = r => (r.reason === 'custos' ? 'Falta preencher: ' + r.missing.join(' e ') + ', em Custos da viagem.' : 'O relatório não traz a venda ou o CMV de: ' + r.noData.slice(0, 3).join(', ') + (r.noData.length > 3 ? '…' : '') + '.');
/* A van deve sair? Veredito, lucro, mínimo de caixas e a conta da viagem. */
function viabBox(l, r, tip) {
  if (r.level === 'none') return h('p', { class: 'hint warn' }, 'Viabilidade: ' + noneText(r));
  const title = r.over ? '✕ Passa da capacidade da van' : { ok: '✓ Viável: pode sair', warn: '! Atenção: sobra pouco', bad: '✕ Inviável: não compensa sair' }[r.level];
  const text = r.over ? 'Tire ' + (r.boxes - plan.cap) + ' caixas desta viagem.' : r.min === null ? 'Esta carga não deixa margem.' : r.profit < 0 ? 'Leva ' + fmtInt(r.boxes) + ' caixas e precisa de ' + fmtInt(r.min) + '. Faltam ' + fmtInt(Math.max(1, r.min - r.boxes)) + '.' : 'Se paga com ' + fmtInt(r.min) + ' caixas e leva ' + fmtInt(r.boxes) + '.';
  const gaps = Viab.blanks(plCosts, l.vehicleId), team = Viab.crew(plCosts, l.vehicleId).map(s => s.name).join(', ');
  const key = l.vehicleId + l.date + l.trip, line = (name, v, b) => h('div', { class: b ? 'b' : '' }, h('span', {}, name), h('span', {}, brl(v, 2)));
  return h('div', { class: 'viab' },
    h('div', { class: 'verdict ' + r.level }, h('b', {}, title), h('span', {}, text)),
    h('div', { class: 'vprofit' }, h('span', { class: 'hint' }, 'Lucro operacional da viagem'), h('b', { class: 'tx-' + (r.profit < 0 ? 'bad' : r.level) }, brl(r.profit))),
    gaps.length ? h('p', { class: 'hint warn' }, 'Conta incompleta, o lucro real é menor. Falta: ' + gaps.join(', ') + '.') : null,
    tip ? h('button', { class: 'btn primary vtip', type: 'button', onclick: () => joinLoads(plan.loads.indexOf(l), tip.to) }, 'Juntar com ' + loadName(plan.loads[tip.to]) + ': ' + brl(tip.gain) + ' a mais de lucro') : null,
    h('details', { open: plOpen.has(key), ontoggle: e => { if (e.target.open) plOpen.add(key); else plOpen.delete(key); } }, h('summary', {}, 'Ver a conta'),
      h('div', { class: 'vsum' }, line('Margem das caixas', r.margin, true), line('Combustível, ' + fmtKm(l.kmx), -r.fuel), line('Desgaste', -r.wear), line('Equipe' + (team ? ': ' + team : ''), -r.team), line('Pedágio', -r.toll), line('Lucro operacional', r.profit, true))));
}
/* Junta duas cargas numa só e refaz as contas. */
function joinLoads(from, to) {
  const keys = l => l.items.map(i => i.key), out = plan.loads.map(l => ({ vehicleId: l.vehicleId, date: l.date, trip: l.trip, keys: keys(l) }));
  out[to].keys.push(...out[from].keys); out.splice(from, 1);
  runPlan({ ...plSent, loads: out });
}
/* Resumo da proposta: cada saída e quantos pedidos compensam. */
function viabSummary(rs) {
  const calc = rs.filter(r => r.level !== 'none'), n = { ok: 0, warn: 0, bad: 0 };
  if (!calc.length) return h('div', { class: 'card plissue' }, h('h3', {}, 'Viabilidade ainda não calculada'), h('p', { class: 'hint' }, noneText(rs[0])), rs[0].reason === 'custos' ? h('button', { class: 'btn small', type: 'button', onclick: () => { const d = $('#pl-costs'); d.open = true; d.scrollIntoView({ block: 'start' }); } }, 'Preencher os custos') : null);
  calc.forEach(r => r.items.forEach(i => n[i.level]++));
  const sum = Viab.total(calc);
  return h('section', { class: 'vsummary' },
    h('span', { class: 'hint' }, 'Lucro operacional da proposta' + (calc.length < rs.length ? ' (' + calc.length + ' de ' + rs.length + ' viagens calculadas)' : '')), h('b', { class: 'vtotal tx-' + (sum < 0 ? 'bad' : 'ok') }, brl(sum)),
    h('h3', {}, 'A van deve sair?'),
    plan.loads.map((l, i) => h('div', { class: 'vline' }, h('span', {}, loadName(l)), h('b', { class: 'tx-' + rs[i].level }, rs[i].over ? '✕ Tirar carga' : { ok: '✓ Pode sair', warn: '! Sobra pouco', bad: '✕ Não compensa', none: 'Sem cálculo' }[rs[i].level]))),
    h('h3', {}, 'Pedidos dos clientes'),
    h('div', { class: 'vcount' }, [['ok', 'Viáveis'], ['warn', 'Atenção'], ['bad', 'Inviáveis']].map(([k, t]) => h('div', { class: k }, h('b', {}, n[k]), h('span', { class: 'tx-' + k }, t)))));
}
function planMoveSelect(it, cur) {
  const slots = plSent.days.flatMap(d => plSent.vans.map(v => [v, d])).filter(([v, d]) => plan.loads.filter(l => l.vehicleId === v && l.date === d).length < plSent.tripsPerDay);
  return h('select', { class: 'plmove', 'aria-label': 'Mudar a carga de ' + it.client, onchange: e => movePlan(it.key, e.target.value) }, h('option', { value: '' }, cur === null ? 'Incluir em…' : 'Mover…'),
    ...plan.loads.map((l, i) => (i === cur ? null : h('option', { value: String(i) }, wdName(l.date) + ' ' + fmtDay(l.date) + ' · ' + vName(l.vehicleId) + ' · viagem ' + l.trip + ' (livre ' + l.free + ')'))),
    ...slots.map(([v, d]) => h('option', { value: 'new:' + v + ':' + d }, 'Viagem nova: ' + wdName(d) + ' ' + fmtDay(d) + ' · ' + vName(v))),
    cur === null ? null : h('option', { value: 'out' }, 'Deixar fora desta semana'));
}
const planName = it => [h('div', { class: 'who' }, h('span', { class: 'code' }, it.code), it.client), h('div', { class: 'addr' }, [it.bairro, it.city].filter(Boolean).join(' · ') + ' · pedido ' + it.orders.join(', ') + (it.approx ? ' · posição aproximada' : ''))];
function renderPlan() {
  const box = $('#pl-out'); box.replaceChildren();
  if (!plan) return;
  const t = plan.totals, issue = (title, rows) => h('div', { class: 'card plissue' }, h('h3', {}, title), h('ul', {}, rows.map(r => h('li', {}, r))));
  if (plan.already.length) box.append(issue(plan.already.length + ' pedidos já estão no painel e ficaram de fora', plan.already.slice(0, 30).map(a => a.number + ' · ' + a.client + ' · ' + a.boxes + ' cx · ' + (a.state === 'entregue' ? 'entregue' : 'planejado') + ' em ' + fmtDay(a.date))));
  if (plan.pending.length) box.append(issue('Fora do plano: ' + plan.pending.length + ' clientes, ' + fmtInt(t.pendingBoxes) + ' caixas', plan.pending.map(p => [h('b', {}, p.code + ' · ' + p.client), ' · ' + p.boxes + ' cx. ' + p.reason + (p.address ? ' (' + p.address + ')' : ''), ' ', p.missing ? h('button', { class: 'linkbtn', type: 'button', onclick: () => { selectTab('p-imp'); openClientForm({ code: p.code, name: p.client }); } }, 'Cadastrar este cliente') : p.clientId ? h('button', { class: 'linkbtn', type: 'button', onclick: () => editClientById(p.clientId) }, 'Corrigir o cadastro') : null])));
  if (plan.warnings.length) box.append(issue('Confira', plan.warnings));
  if (plan.left.length) box.append(h('div', { class: 'card plissue' }, h('h3', {}, 'Sem carga nesta semana: ' + fmtInt(plan.left.reduce((s, i) => s + i.boxes, 0)) + ' caixas'), plan.left.map(it => h('div', { class: 'plrow' }, h('div', {}, planName(it), planMoveSelect(it, null)), h('b', {}, it.boxes + ' cx')))));
  if (!plan.loads.length) { box.append(h('div', { class: 'empty' }, 'Nenhuma carga para planejar com estes pedidos.')); return; }
  const card = (label, value, sub) => h('div', { class: 'stat' }, h('span', { class: 'lbl' }, label), h('b', {}, value), h('small', {}, sub));
  box.append(h('div', { class: 'stats' }, card('Caixas planejadas', fmtInt(t.boxes), 'de ' + t.orders + ' pedidos lidos'), card('Viagens', String(t.loads), 'em ' + t.days + ' dia' + (t.days > 1 ? 's' : '')), card('Ocupação média', pctTxt(t.pct), 'de ' + plan.cap + ' caixas'), card('Saída', plan.depot, plan.estimated ? 'tempos estimados em linha reta' : 'tempos pelas ruas')));
  const rs = plCosts ? Viab.all(plan.loads, plCosts, plan.cap) : null, tips = rs ? Viab.suggest(plan.loads, plan.joins, plCosts, plan.cap) : [];
  if (rs) box.append(viabSummary(rs));
  let day = '';
  plan.loads.forEach((l, i) => {
    const r = rs && rs[i], calc = r && r.level !== 'none';
    if (l.date !== day) { day = l.date; const ds = plan.loads.filter(x => x.date === day); box.append(h('h2', { class: 'plday' }, dayLabel(day), h('span', { class: 'hint' }, ds.length + ' viage' + (ds.length > 1 ? 'ns' : 'm') + ' · ' + fmtInt(ds.reduce((s, x) => s + x.boxes, 0)) + ' caixas'))); }
    box.append(h('section', { class: 'vcard plload', style: '--c:' + colorOf(l.vehicleId) },
      h('div', { class: 'vhead' }, h('h2', {}, vName(l.vehicleId) + ' · Viagem ' + l.trip), h('span', { class: 'chip ' + LEVEL[l.level][1] }, LEVEL[l.level][0])),
      r ? viabBox(l, r, tips[i]) : null,
      h('div', { class: 'plsum' }, h('b', {}, l.boxes + ' / ' + plan.cap + ' caixas'), h('span', {}, pctTxt(l.pct) + ' ocupada'), h('span', {}, l.free >= 0 ? 'restam ' + l.free : 'excesso de ' + -l.free)),
      h('div', { class: 'progress' }, h('i', { style: 'width:' + Math.min(100, l.pct) + '%;background:var(' + ({ ok: '--good', warn: '--warn', bad: '--alta' })[l.level] + ')' })),
      h('p', { class: 'hint' }, l.items.length + (l.items.length > 1 ? ' clientes' : ' cliente') + ' · cerca de ' + l.km + ' km e ' + fmtMin(l.minutes) + (plan.loads.filter(x => x.vehicleId === l.vehicleId && x.date === l.date).length > 1 ? ' · dia da van: ' + fmtMin(l.dayMinutes) : '')),
      l.why.length ? h('p', { class: 'hint warn' }, 'Atenção: ' + l.why.join('; ') + '.') : null,
      l.items.map((it, n) => h('div', { class: 'plrow' }, h('span', { class: 'plnum' }, n + 1), h('div', {}, planName(it), calc && r.items[n].why ? h('div', { class: 'vwhy' }, r.items[n].why) : null, planMoveSelect(it, i)),
        h('div', { class: 'plval' }, h('b', {}, it.boxes + ' cx'), calc ? [h('span', { class: 'vmark ' + r.items[n].level }, MARK[r.items[n].level]), h('span', { class: 'plnum' }, brl(r.items[n].profit))] : null)))));
  });
  box.append(h('div', { class: 'card plapply' }, h('p', { class: 'hint' }, 'Ao enviar, cada cliente vira uma entrega no dia, na van e na viagem acima, com a rota traçada e a lista no celular do motorista.'), h('button', { class: 'btn primary', type: 'button', onclick: applyPlan }, 'Enviar ' + t.loads + ' viagens para o painel')));
}
async function applyPlan(e) {
  const b = e.currentTarget;
  if (!confirm('Criar as entregas de ' + plan.totals.loads + ' viagens no painel?')) return;
  b.disabled = true;
  try {
    const r = await api('POST', '/api/plan/apply', { replan: plSent.replan, loads: plan.loads.map(l => ({ vehicleId: l.vehicleId, date: l.date, trip: l.trip, items: l.items.map(i => ({ clientId: i.clientId, boxes: i.boxes, orders: i.orders })) })) });
    plan = null; plOrders = []; renderPlan(); $('#pl-file').value = ''; $('#pl-form').hidden = true; $('#pl-read').textContent = '';
    toast(r.created + ' entregas criadas no painel.'); setOpDay(r.first); selectTab('p-del');
  } catch (x) { toast(x.message); b.disabled = false; }
}

/* ---------------- planejado x realizado ---------------- */
let resRange = null, resTimer = null, resSeq = 0;
function setRange(kind) {
  const t = opDay || S.today;
  if (kind === 'day') resRange = { from: t, to: t };
  else if (kind === 'week') resRange = { from: monday(t), to: addDays(monday(t), 6) };
  else resRange = { from: addDays(S.today, -29), to: S.today };
  $('#r-from').value = resRange.from; $('#r-to').value = resRange.to;
  loadReport();
}
document.querySelectorAll('[data-range]').forEach(b => b.addEventListener('click', () => setRange(b.dataset.range)));
['#r-from', '#r-to'].forEach(id => $(id).addEventListener('change', () => {
  const f = $('#r-from').value, t = $('#r-to').value;
  if (f && t && f <= t) { resRange = { from: f, to: t }; loadReport(); }
}));
async function loadReport() {
  if (!resRange) return;
  const seq = ++resSeq;
  try { const r = await api('GET', '/api/report?from=' + resRange.from + '&to=' + resRange.to); if (seq === resSeq) renderReport(r); }
  catch (e) { toast(e.message); }
}
const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
function renderReport(r) {
  const t = r.total;
  const card = (label, value, sub, cls) => h('div', { class: 'stat' + (cls ? ' ' + cls : '') }, h('span', { class: 'lbl' }, label), h('b', {}, value), sub ? h('small', {}, sub) : null);
  $('#r-cards').replaceChildren(
    card('Planejadas', String(t.planned), r.from === r.to ? dayLabel(r.from) : fmtDay(r.from) + ' a ' + fmtDay(r.to)),
    card('Entregues', String(t.delivered), pct(t.delivered, t.planned) + '% do planejado', 'ok'),
    card('Não entregues', String(t.failed), pct(t.failed, t.planned) + '% do planejado', 'warn'),
    card('Pendentes', String(t.open), 'ainda abertas'),
    card('Realizado', t.planned ? pct(t.delivered, t.planned) + '%' : '–', 'entregues ÷ planejadas', 'hero'));
  /* Barras por dia: entregue | pendente | não entregue (verde e âmbar nunca lado a lado; não entregue com listras). */
  const seg = [['delivered', 'Entregues', 'ok'], ['open', 'Pendentes', 'pend'], ['failed', 'Não entregues', 'fail']];
  $('#r-legend').replaceChildren(...seg.map(([, label, cls]) => h('span', {}, h('i', { class: 'sw ' + cls }), label)));
  const max = Math.max(1, ...r.days.map(d => d.planned));
  const days = r.days.length > 31 ? r.days.filter(d => d.planned) : r.days;
  $('#r-chart').replaceChildren(...(days.length ? days.map(d => h('div', { class: 'pvrow', title: dayLabel(d.date) + ': ' + d.planned + ' planejadas, ' + d.delivered + ' entregues, ' + d.failed + ' não entregues, ' + d.open + ' pendentes' },
    h('span', { class: 'pvday' }, wdName(d.date) + ' ' + fmtDay(d.date)),
    h('div', { class: 'pvbar' }, h('div', { class: 'pvfill', style: 'width:' + (d.planned / max * 100) + '%' },
      ...seg.filter(([k]) => d[k]).map(([k, label, cls]) => h('i', { class: cls, style: 'flex:' + d[k], title: label + ': ' + d[k] })))),
    h('span', { class: 'pvval' }, d.planned ? d.delivered + '/' + d.planned + ' · ' + pct(d.delivered, d.planned) + '%' : '–'))) : [h('p', { class: 'hint' }, 'Nenhuma entrega no período.')]));
  const row = (cells, head) => h('tr', {}, ...cells.map((c, i) => h(head ? 'th' : 'td', { class: i ? 'n' : '' }, c)));
  const cols = ['Plan.', 'Entreg.', 'Não entr.', 'Pend.', '%'];
  const vals = x => [x.planned, x.delivered, x.failed, x.open, x.planned ? pct(x.delivered, x.planned) + '%' : '–'];
  $('#r-daytable').replaceChildren(row(['Dia', ...cols], true), ...r.days.filter(d => d.planned).map(d => row([dayLabel(d.date), ...vals(d)])), row(['Total', ...vals(t)]));
  $('#r-vehtable').replaceChildren(row(['Veículo', ...cols], true), ...(r.vehicles.length ? r.vehicles.map(v => row([v.name, ...vals(v)])) : [h('tr', {}, h('td', { colspan: 6, class: 'hint' }, 'Nenhuma entrega no período.'))]));
  $('#r-reasoncard').hidden = !r.reasons.length;
  $('#r-reasons').replaceChildren(row(['Motivo', 'Entregas'], true), ...r.reasons.map(x => row([x.reason, x.count])));
}

/* ---------------- mapa de clientes ---------------- */
const gClients = L.layerGroup(), clientCanvas = L.canvas({ padding: 0.5 });
let cmData = null, cmMarkers = new Map(), cmSeq = 0, cmTimer = null;
async function loadClientMap() {
  const seq = ++cmSeq;
  $('#cm-count').textContent = 'Carregando clientes…';
  try { const r = await api('GET', '/api/clients/map?date=' + opDay); if (seq !== cmSeq) return; cmData = r; fillCmFilters(); drawClients(true); }
  catch (e) { $('#cm-count').textContent = e.message; }
}
const uniq = a => [...new Set(a.filter(Boolean))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
function setOpts(sel, values, all) {
  const cur = sel.value;
  sel.replaceChildren(h('option', { value: '' }, all), ...values.map(v => h('option', { value: v }, v)));
  sel.value = values.includes(cur) ? cur : '';
}
function fillCmFilters() {
  const cs = cmData.clients, uf = $('#cm-uf').value;
  setOpts($('#cm-uf'), uniq(cs.map(c => c.uf)), 'Todos');
  const byUf = cs.filter(c => !$('#cm-uf').value || c.uf === $('#cm-uf').value);
  setOpts($('#cm-city'), uniq(byUf.map(c => c.city)), 'Todas');
  const byCity = byUf.filter(c => !$('#cm-city').value || c.city === $('#cm-city').value);
  setOpts($('#cm-bairro'), uniq(byCity.map(c => c.bairro)), 'Todos');
  return uf;
}
const normTxt = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function cmFiltered() {
  const q = normTxt($('#cm-q').value.trim()), uf = $('#cm-uf').value, city = $('#cm-city').value, bairro = $('#cm-bairro').value, onlyDay = $('#cm-day').checked, onlyApprox = $('#cm-approx').checked;
  return cmData.clients.filter(c => (!uf || c.uf === uf) && (!city || c.city === city) && (!bairro || c.bairro === bairro) && (!onlyDay || c.inDay) && (!onlyApprox || c.approx) &&
    (!q || normTxt(c.code + ' ' + c.name + ' ' + c.address).includes(q)));
}
function clientPopup(c) {
  const add = !c.inDay ? h('button', { class: 'btn small primary', type: 'button', onclick: async e => {
    e.target.disabled = true;
    try {
      await api('POST', '/api/deliveries', { clientId: c.id, client: c.name, address: c.address, notes: c.notes, date: opDay });
      c.inDay = true; toast(c.name + ' incluído nas entregas de ' + dayLabel(opDay) + '. Use "Otimizar rotas" ou escolha o veículo na aba Entregas.');
      drawClients(false); map.closePopup();
    } catch (x) { toast(x.message); e.target.disabled = false; }
  } }, 'Incluir nas entregas de ' + fmtDay(opDay)) : h('span', { class: 'chip next' }, 'Já nas entregas de ' + fmtDay(opDay));
  return h('div', { class: 'cpop' },
    h('b', {}, c.code ? h('span', { class: 'code' }, c.code) : null, c.name), h('div', {}, c.address),
    c.phone ? h('div', {}, 'Telefone: ', ...c.phone.split(/[\/,;]/).map(p => p.trim()).filter(Boolean).flatMap((p, i) => [i ? ' · ' : '', h('a', { href: 'tel:' + p.replace(/[^\d+]/g, '') }, p)])) : null,
    c.notes ? h('div', { class: 'hint' }, 'Obs.: ' + c.notes) : null,
    c.approx ? h('div', { class: 'hint warn' }, 'Posição aproximada (número não encontrado no mapa). Confira e corrija se precisar.') : null,
    c.geoSource === 'entrega' ? h('div', { class: 'hint' }, '✓ Posição confirmada pelo GPS do motorista nas entregas.') : c.geoSource === 'manual' ? h('div', { class: 'hint' }, '✓ Ponto marcado no mapa.') : null,
    h('div', { class: 'inline edit' }, add, h('button', { class: 'btn small', type: 'button', onclick: () => { pickClientId = c.id; map.closePopup(); toast('Clique no mapa, no local exato de ' + c.name + '. Use o zoom para ficar preciso.'); } }, 'Corrigir posição'), h('button', { class: 'btn small', type: 'button', onclick: () => { map.closePopup(); editClientById(c.id); } }, 'Editar cadastro')));
}
function drawClients(fit) {
  if (!cmData) return;
  const list = cmFiltered();
  gClients.clearLayers(); cmMarkers.clear();
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#1456d6';
  const warnColor = getComputedStyle(document.documentElement).getPropertyValue('--warn').trim() || '#d98a00';
  for (const c of list) {
    const m = L.circleMarker([c.lat, c.lng], { renderer: clientCanvas, radius: c.inDay ? 8 : 6, color: '#fff', weight: 2, fillColor: c.inDay ? accent : c.approx ? warnColor : '#455a64', fillOpacity: 0.95 })
      .bindTooltip(c.name).bindPopup(() => clientPopup(c));
    m.addTo(gClients); cmMarkers.set(c.id, m);
  }
  if (fit && list.length) map.fitBounds(L.latLngBounds(list.map(c => [c.lat, c.lng])).pad(0.1), { maxZoom: 15 });
  const inDay = list.filter(c => c.inDay).length, approxN = cmData.clients.filter(c => c.approx).length;
  $('#cm-count').textContent = list.length + ' de ' + cmData.clients.length + ' clientes localizados no mapa' + (inDay ? ' · ' + inDay + ' nas entregas de ' + fmtDay(opDay) + ' (pontos maiores, em azul)' : '') +
    (cmData.unlocated ? ' · ' + cmData.unlocated + ' sem localização (corrija na aba Clientes)' : '') + (approxN ? ' · ' + approxN + ' com posição aproximada (pontos amarelos)' : '') + '.';
  const box = $('#cm-list'), shown = list.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).slice(0, 200);
  box.replaceChildren(...shown.map(c => h('div', { class: 'row', style: '--vc:' + (c.inDay ? accent : '#455a64'), onclick: () => { const m = cmMarkers.get(c.id); if (m) { map.flyTo(m.getLatLng(), Math.max(map.getZoom(), 16), { duration: 0.6 }); m.openPopup(); } } },
    h('span', { class: 'num' }, c.inDay ? '★' : '·'),
    h('div', {}, h('div', { class: 'who' }, c.code ? h('span', { class: 'code' }, c.code) : null, c.name), h('div', { class: 'addr' }, c.address),
      c.phone ? h('div', { class: 'hint' }, c.phone) : null), h('span'))),
    list.length > shown.length ? h('p', { class: 'hint' }, 'Mostrando 200 de ' + list.length + '. Use os filtros para achar um cliente.') : null);
}
$('#cm-q').addEventListener('input', () => { clearTimeout(cmTimer); cmTimer = setTimeout(() => drawClients(false), 200); });
['#cm-uf', '#cm-city', '#cm-bairro'].forEach(id => $(id).addEventListener('change', () => { fillCmFilters(); drawClients(true); }));
$('#cm-day').addEventListener('change', () => drawClients(true));
$('#cm-approx').addEventListener('change', () => drawClients(true));
$('#cm-veh').addEventListener('change', e => { if (e.target.checked) gVeh.addTo(map); else map.removeLayer(gVeh); });
/* Mapa de clientes e mapa de entregas usam o mesmo mapa: troca as camadas. */
function showClientLayer(on) {
  for (const g of [gRoutes, gDel]) { if (on) map.removeLayer(g); else if (!map.hasLayer(g)) g.addTo(map); }
  /* Os veículos aparecem nos dois mapas; no de clientes, dá para esconder. */
  if (on && !$('#cm-veh').checked) map.removeLayer(gVeh); else gVeh.addTo(map);
  if (on) gClients.addTo(map); else { map.removeLayer(gClients); fitted = false; fitAll(); }
}

/* ---------------- usuários ---------------- */
let usersData = null, editingUser = null;
const ROLE_TXT = { admin: 'Administrador', motorista: 'Motorista', consulta: 'Só consulta' };
api('GET', '/api/me').then(me => { $('#who').textContent = me.login; $('#m-who').textContent = me.login; $('#m-av').textContent = (me.login || '?').slice(0, 1).toUpperCase(); $('#m-role').textContent = { admin: 'Administrador', consulta: 'Só consulta', motorista: 'Motorista' }[me.role] || ''; $('#who').title = 'Acesso até ' + new Date(me.exp).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); }).catch(() => {});
$('#btn-logout').addEventListener('click', async () => { try { await api('POST', '/api/logout'); } catch (e) { /* sai mesmo assim */ } location.replace('/login'); });
async function loadUsers() { try { usersData = await api('GET', '/api/users'); renderUsers(); } catch (e) { toast(e.message); } }
const patchUser = (u, body, msg) => api('PATCH', '/api/users/' + u.id, body).then(() => { toast(msg); loadUsers(); }).catch(e => toast(e.message));
function renderUsers() {
  $('#ulist').replaceChildren(...usersData.users.map(u => {
    const v = S.vehicles.find(x => x.id === u.vehicleId), me = u.id === usersData.me;
    return h('div', { class: 'vcard' + (u.active ? '' : ' off'), style: '--c:' + (v ? colorOf(v.id) : 'var(--ink)') },
      h('div', { class: 'vhead' }, h('h2', {}, u.login), h('span', { class: 'hint' }, ROLE_TXT[u.role] + (u.role === 'motorista' ? ' · ' + (v ? v.name + (v.plate ? ' · ' + v.plate : '') : 'sem veículo') : '') + (me ? ' · você' : ''))),
      h('p', { class: 'hint' + (u.role === 'motorista' && !v ? ' warn' : '') }, (u.role === 'motorista' && !v ? 'Escolha um veículo para ele conseguir entrar. ' : '') + (!u.active ? 'Bloqueado. ' : '') + (u.lastLogin ? 'Último login: ' + new Date(u.lastLogin).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : 'Ainda não entrou') + ' · ' + u.sessions + ' aparelho' + (u.sessions === 1 ? '' : 's') + ' com acesso'),
      h('div', { class: 'inline wrap' },
        h('button', { class: 'btn small', type: 'button', onclick: () => startEditUser(u) }, 'Trocar senha ou editar'),
        u.sessions > (me ? 1 : 0) ? h('button', { class: 'btn small', type: 'button', onclick: () => patchUser(u, { logout: true }, me ? 'Os outros aparelhos saíram.' : u.login + ' vai precisar entrar de novo.') }, me ? 'Sair dos outros aparelhos' : 'Encerrar acessos') : null,
        me ? null : h('button', { class: 'btn small', type: 'button', onclick: () => patchUser(u, { active: !u.active }, u.login + (u.active ? ' bloqueado.' : ' liberado.')) }, u.active ? 'Bloquear' : 'Liberar'),
        me ? null : h('button', { class: 'btn small', type: 'button', onclick: () => { if (confirm('Remover o usuário ' + u.login + '?')) api('DELETE', '/api/users/' + u.id).then(() => { toast('Usuário removido.'); if (editingUser && editingUser.id === u.id) resetUserForm(); loadUsers(); }).catch(e => toast(e.message)); } }, 'Remover')));
  }));
  if (!editingUser) fillUserVehicles('');
}
function fillUserVehicles(cur) {
  const sel = $('#u-veh'), keep = cur || sel.value;
  sel.replaceChildren(h('option', { value: '' }, 'Escolha…'), ...S.vehicles.map(v => h('option', { value: v.id }, v.name + (v.plate ? ' · ' + v.plate : ''))));
  sel.value = S.vehicles.some(v => v.id === keep) ? keep : '';
  $('#u-veh-f').hidden = $('#u-role').value !== 'motorista';
}
$('#u-role').addEventListener('change', () => fillUserVehicles(''));
function startEditUser(u) {
  editingUser = u; $('#u-login').value = u.login; $('#u-login').disabled = true; $('#u-role').value = u.role; $('#u-role').disabled = u.id === usersData.me; fillUserVehicles(u.vehicleId);
  $('#u-pass').value = ''; $('#u-pass').required = false; $('#u-passhint').textContent = 'Deixe em branco para manter a senha atual. Ao trocar, os aparelhos dele saem e pedem a senha nova.';
  $('#utitle').textContent = 'Editar ' + u.login; $('#btn-usave').textContent = 'Salvar'; $('#btn-ucancel').hidden = false; $('#u-pass').focus(); $('#uform').scrollIntoView({ block: 'nearest' });
}
function resetUserForm() {
  editingUser = null; $('#uform').reset(); $('#u-login').disabled = false; $('#u-role').disabled = false; $('#u-pass').required = true; $('#u-passhint').textContent = 'Pelo menos 8 caracteres.';
  $('#utitle').textContent = 'Novo usuário'; $('#btn-usave').textContent = 'Criar usuário'; $('#btn-ucancel').hidden = true; fillUserVehicles('');
}
$('#btn-ucancel').addEventListener('click', resetUserForm);
$('#uform').addEventListener('submit', async e => {
  e.preventDefault();
  const role = $('#u-role').value, vehicleId = role === 'motorista' ? $('#u-veh').value : '', password = $('#u-pass').value, b = $('#btn-usave');
  if (role === 'motorista' && !vehicleId) return toast('Escolha o veículo do motorista.');
  b.disabled = true;
  try {
    if (editingUser) { const body = { vehicleId }; if (role !== editingUser.role) body.role = role; if (password) body.password = password; await api('PATCH', '/api/users/' + editingUser.id, body); toast('Usuário atualizado.'); }
    else { await api('POST', '/api/users', { login: $('#u-login').value.trim(), password, role, vehicleId }); toast('Usuário criado.'); }
    resetUserForm(); loadUsers();
  } catch (x) { toast(x.message); } finally { b.disabled = false; }
});

/* ---------------- abas, atualização e conexão ---------------- */
const TABS = [['t-del', 'p-del'], ['t-plan', 'p-plan'], ['t-week', 'p-week'], ['t-res', 'p-res'], ['t-imp', 'p-imp'], ['t-cmap', 'p-cmap'], ['t-veh', 'p-veh'], ['t-fen', 'p-fen'], ['t-users', 'p-users']];
let selectedTab = 'p-del';
function selectTab(p) {
  const prev = selectedTab;
  { const t = TABS.find(x => x[1] === p); if (t && $('#' + t[0]).parentElement.scrollWidth > $('#' + t[0]).parentElement.clientWidth) $('#' + t[0]).scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); }
  selectedTab = p;
  TABS.forEach(([t2, p2]) => { $('#' + t2).setAttribute('aria-selected', String(p2 === p)); $('#' + p2).hidden = p2 !== p; });
  if (p === 'p-plan') loadCosts();
  if (p === 'p-cmap' && prev !== 'p-cmap') { showClientLayer(true); loadClientMap(); }
  if (prev === 'p-cmap' && p !== 'p-cmap') showClientLayer(false);
  if (p === 'p-plan') renderPlanForm();
  if (p === 'p-users') loadUsers();
  if (p === 'p-imp' && prev !== 'p-imp') { clSig = ''; watchClients(); }
  if (prev === 'p-imp' && p !== 'p-imp') closeClientForm();
  if (p === 'p-week') { if (!wkStart) wkStart = monday(opDay); renderWeek(); }
  if (p === 'p-res') { if (!resRange) setRange('week'); else loadReport(); }
}
TABS.forEach(([t, p]) => $('#' + t).addEventListener('click', () => selectTab(p)));
/* Jornada do motorista hoje: iniciou / encerrou. */
const shiftTip = v => { const x = (S.shifts || {})[v.id + '@' + S.today], f = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); return h('div', {}, !x ? 'Motorista ainda não iniciou o dia' : 'Iniciou às ' + f(x.startAt) + ' · KM ' + x.kmStart.toLocaleString('pt-BR') + (x.endAt ? ' · encerrou às ' + f(x.endAt) + ' · KM ' + x.kmEnd.toLocaleString('pt-BR') : '')); };
const shiftTxt = v => { const x = (S.shifts || {})[v.id + '@' + S.today]; return !x ? '' : x.endAt ? ' · encerrou' : ' · iniciou ' + new Date(x.startAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
/* Cartões dos veículos embaixo do mapa (celular): toque para o mapa ir até ele. */
let chipSel = '';
function renderVChips() {
  const box = $('#vchips');
  if (getComputedStyle(box).display === 'none') return;
  const list = S.vehicles.filter(v => v.active);
  box.replaceChildren(...list.map(v => {
    const sig = signalOf(v), mine = dayDels().filter(d => d.vehicleId === v.id), done = mine.filter(d => d.status === 'entregue').length;
    const t = v.posSource === 'rastreador' ? v.tracker : null;
    const st = v.lat == null ? 'Sem posição' : sig.stale ? 'Sem sinal' : sig.st === 'andando' && t ? t.speed + ' km/h' : sig.st === 'desligado' ? 'Desligado' : sig.st === 'parado' ? 'Parado' : 'Celular';
    return h('button', { type: 'button', class: 'vc' + (chipSel === v.id ? ' on' : ''), 'aria-pressed': String(chipSel === v.id), disabled: v.lat == null ? true : null,
      onclick: () => { chipSel = v.id; renderVChips(); map.setView([v.lat, v.lng], Math.max(map.getZoom(), 15)); const m = vehMarkers.get(v.id); if (m && m.getTooltip()) m.openTooltip(); } },
      h('i', { style: 'background:' + (sig.stale ? NO_SIGNAL : colorOf(v.id)) }),
      h('span', {}, h('b', {}, v.name), h('small', {}, st + (mine.length ? ' · ' + done + '/' + mine.length : '') + shiftTxt(v))));
  }));
}
function render() {
  renderDayTxt(); renderVChips(); renderFences();
  renderKpis(); renderSummary(); renderMap(); renderList(); renderFleet(); renderSettings(); renderRegistry(); watchClients(); renderReloc(); renderGeoProgress(); checkFailed(); renderVehSelect(); renderLate();
  renderWeek();
  if (selectedTab === 'p-res') { clearTimeout(resTimer); resTimer = setTimeout(loadReport, 800); }
}
function setConn(s, t) { $('#conn').dataset.s = s; $('#connt').textContent = t; }
const es = new EventSource('/api/events');
es.addEventListener('state', e => {
  const prevToday = S.today;
  S = JSON.parse(e.data); gotState = true;
  document.body.classList.toggle('readonly', !!S.readOnly); $('#rochip').hidden = !S.readOnly; baseCtl.refresh();
  /* Primeiro estado, ou virou o dia e o painel estava em "hoje": acompanha a data de hoje. */
  if (!opDay || (prevToday && prevToday !== S.today && opDay === prevToday)) { const first = !opDay; setOpDay(S.today); if (first) { resetDeliveryForm(); loadRoutes(); } }
  const w = $('#storewarn'); w.textContent = S.storageWarning || ''; w.hidden = !S.storageWarning;
  render();
});
/* Posições novas do rastreador (a cada 30 s), sem redesenhar o resto do painel. */
es.addEventListener('vehicles', e => {
  if (!gotState) return;
  const d = JSON.parse(e.data), by = new Map(d.vehicles.map(v => [v.id, v]));
  S.tracker = d.tracker;
  for (const v of S.vehicles) if (by.has(v.id)) Object.assign(v, by.get(v.id));
  updateVehicleMarkers(); renderFleet();
});
es.addEventListener('routes', e => { let d = {}; try { d = JSON.parse(e.data); } catch (x) { /* sem dados */ } if (!d.date || d.date === opDay) loadRoutes(); });
es.onopen = () => setConn('live', 'Ao vivo');
es.onerror = () => { setConn('err', 'Reconectando…'); api('GET', '/api/me').catch(() => {}); /* acesso terminou: vai para o login */ };
setInterval(() => { if (gotState) { updateVehicleMarkers(); renderFleet(); } }, 30000);

/* ---------------- celular: menu de baixo e botões do mapa ---------------- */
function openMenu(on) {
  $('#msheet').hidden = !on; $('#msheet-bg').hidden = !on; $('#btn-menu').setAttribute('aria-expanded', String(on));
  if (on) $('#msheet a, #msheet button').focus(); else $('#btn-menu').focus();
}
$('#btn-menu').addEventListener('click', () => openMenu(true));
$('#msheet-bg').addEventListener('click', () => openMenu(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#msheet').hidden) openMenu(false); });
$('#m-logout').addEventListener('click', () => $('#btn-logout').click());
{
  const ctl = L.control({ position: 'bottomright' });
  ctl.onAdd = () => {
    const full = h('button', { type: 'button', class: 'dark', onclick: () => {
      const on = !$('#map').classList.contains('full');
      $('#map').classList.toggle('full', on); full.textContent = on ? 'Fechar' : 'Tela cheia'; document.body.style.overflow = on ? 'hidden' : '';
      setTimeout(() => map.invalidateSize(), 50);
    } }, 'Tela cheia');
    const box = h('div', { class: 'mapbtns leaflet-bar-none' }, full, h('button', { type: 'button', onclick: () => fitAll(true) }, 'Ver todos'));
    L.DomEvent.disableClickPropagation(box);
    return box;
  };
  ctl.addTo(map);
}
addEventListener('resize', () => renderVChips());
/* No celular o formulário de nova entrega começa fechado: o "Nova entrega" abre quando precisar. */
if (matchMedia('(max-width:700px)').matches) $('#addbox').open = false;

/* ---------------- cercas virtuais ---------------- */
const FEN_COLORS = ['#0b7685', '#d4351c', '#8a3fd1', '#d9570b', '#12834f'];
const gFence = L.layerGroup(), gFenceDraft = L.layerGroup().addTo(map);
let fenceDraw = false, fenceDraft = [], fenceEdit = null, fenceForm = null, fenceKey = '', fenceDel = '';
try { if (localStorage.getItem('cercas') === '0') $('#fen-show').checked = false; } catch (e) { /* sem armazenamento */ }
if ($('#fen-show').checked) gFence.addTo(map);
$('#fen-show').addEventListener('change', e => { if (e.target.checked) gFence.addTo(map); else map.removeLayer(gFence); try { localStorage.setItem('cercas', e.target.checked ? '1' : '0'); } catch (x) { /* sem armazenamento */ } });
const fenceVehLabel = f => (!f.vehicles || !f.vehicles.length ? 'todos os veículos' : f.vehicles.map(x => x === '@caminhao' ? 'só caminhões' : x === '@van' ? 'só vans' : (S.vehicles.find(v => v.id === x) || {}).name || '?').join(', '));
function fenceDesc(f) {
  const r = f.rules || {}, w = [r.in && 'entrar', r.out && 'sair'].filter(Boolean);
  let t = w.length ? 'Avisa ao ' + w.join(' e ') : 'Sem aviso de entrada/saída';
  if (r.hours && w.length) t += ' fora de ' + f.h1 + '–' + f.h2;
  if (r.stay) t += ' · mais de ' + f.stay + ' min dentro';
  return t + ' · ' + fenceVehLabel(f);
}
function renderFences() {
  const list = S.fences || [];
  const key = JSON.stringify(list) + '|' + (fenceEdit && fenceEdit.id) + '|' + fenceDel;
  if (key === fenceKey) return;
  fenceKey = key;
  gFence.clearLayers();
  for (const f of list) {
    if (fenceEdit && fenceEdit.id === f.id) continue;
    L.polygon(f.pts, { color: f.color, weight: 3, dashArray: '8 6', fillOpacity: f.on === false ? 0.03 : 0.1, opacity: f.on === false ? 0.4 : 0.9, interactive: false }).addTo(gFence);
    L.marker(f.pts[0], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="fname" style="color:' + esc(f.color) + '">' + esc(f.name) + '</div>' }) }).addTo(gFence);
  }
  const box = $('#fen-list');
  if (!list.length) { box.replaceChildren(h('p', { class: 'hint' }, S.readOnly ? 'Nenhuma cerca cadastrada.' : 'Nenhuma cerca ainda. Toque em "+ Nova cerca" e desenhe no mapa.')); return; }
  box.replaceChildren(...list.map(f => h('div', { class: 'fen' + (f.on === false ? ' off' : '') },
    h('i', { style: 'background:' + f.color }),
    h('div', {}, h('b', {}, f.name + (f.on === false ? ' (desligada)' : '')), h('small', {}, fenceDesc(f))),
    h('div', { class: 'acts' },
      h('button', { class: 'btn small', type: 'button', onclick: () => { map.fitBounds(L.latLngBounds(f.pts).pad(0.2)); if (!$('#fen-show').checked) $('#fen-show').click(); } }, 'Ver'),
      h('button', { class: 'btn small edit', type: 'button', onclick: () => fenceSave(f, { on: f.on === false }) }, f.on === false ? 'Ligar' : 'Desligar'),
      h('button', { class: 'btn small edit', type: 'button', onclick: () => fenceOpen(f) }, 'Editar'),
      h('button', { class: 'btn small edit', type: 'button', onclick: () => fenceRemove(f) }, fenceDel === f.id ? 'Confirmar' : 'Excluir')))));
}
async function fenceSave(f, patch) { try { await api('PUT', '/api/fences/' + f.id, patch); } catch (e) { toast(e.message); } }
async function fenceRemove(f) {
  if (fenceDel !== f.id) { fenceDel = f.id; fenceKey = ''; renderFences(); setTimeout(() => { if (fenceDel === f.id) { fenceDel = ''; fenceKey = ''; renderFences(); } }, 5000); return; }
  fenceDel = '';
  try { await api('DELETE', '/api/fences/' + f.id); toast('Cerca "' + f.name + '" excluída.'); } catch (e) { toast(e.message); }
}
/* Barra sobre o mapa enquanto desenha. */
const fenceBar = L.control({ position: 'bottomleft' });
fenceBar.onAdd = () => { const d = h('div', { class: 'fdraw' }); L.DomEvent.disableClickPropagation(d); return d; };
function fenceDrawBar() {
  const d = fenceBar.getContainer && fenceBar.getContainer();
  if (!d) return;
  const n = fenceDraft.length;
  d.replaceChildren(
    h('span', {}, n < 3 ? 'Toque no mapa para marcar os cantos da cerca. ' : 'Continue marcando ou toque no ', n < 3 ? h('b', {}, n + (n === 1 ? ' ponto' : ' pontos') + ' (mínimo 3)') : h('b', {}, 'primeiro ponto'), n < 3 ? '' : ' para fechar.'),
    h('div', { class: 'inline' },
      h('button', { type: 'button', disabled: !n || null, onclick: () => { fenceDraft.pop(); fenceDrawDraft(); } }, 'Desfazer ponto'),
      h('button', { type: 'button', class: 'go', disabled: n < 3 || null, onclick: fenceFinish }, 'Concluir'),
      h('button', { type: 'button', onclick: fenceCancel }, 'Cancelar')));
}
function fenceDrawDraft() {
  gFenceDraft.clearLayers();
  const c = (fenceForm && fenceForm.color) || FEN_COLORS[0];
  if (fenceDraft.length) {
    (fenceDraw ? L.polyline(fenceDraft, { color: c, weight: 3, interactive: false }) : L.polygon(fenceDraft, { color: c, weight: 3, fillOpacity: 0.18, interactive: false })).addTo(gFenceDraft);
    fenceDraft.forEach((p, i) => {
      const first = i === 0 && fenceDraw && fenceDraft.length > 2;
      const m = L.marker(p, { interactive: first, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="fvtx' + (first ? ' first' : '') + '" style="--c:' + esc(c) + '"></div>' }) }).addTo(gFenceDraft);
      if (first) m.on('click', fenceFinish);
    });
  }
  fenceDrawBar();
}
function fenceStart() {
  fenceDraw = true; fenceDraft = [];
  $('#fen-form').hidden = true;
  map.doubleClickZoom.disable(); map.getContainer().classList.add('fdrawing');
  if (!fenceBar._map) fenceBar.addTo(map);
  fenceDrawDraft();
  $('#map').scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function fenceAddPoint(ll) { fenceDraft.push([Math.round(ll.lat * 1e6) / 1e6, Math.round(ll.lng * 1e6) / 1e6]); fenceDrawDraft(); }
function fenceStopDraw() { fenceDraw = false; map.doubleClickZoom.enable(); map.getContainer().classList.remove('fdrawing'); if (fenceBar._map) fenceBar.remove(); }
function fenceFinish() { if (fenceDraft.length < 3) return; fenceStopDraw(); fenceDrawDraft(); fenceShowForm(); }
function fenceCancel() { fenceStopDraw(); fenceDraft = []; fenceEdit = null; fenceForm = null; gFenceDraft.clearLayers(); $('#fen-form').hidden = true; fenceKey = ''; renderFences(); }
function fenceOpen(f) {
  fenceEdit = f; fenceForm = JSON.parse(JSON.stringify(f)); fenceDraft = f.pts.map(p => [...p]);
  fenceStopDraw(); fenceKey = ''; renderFences(); fenceDrawDraft(); fenceShowForm();
  map.fitBounds(L.latLngBounds(f.pts).pad(0.2));
}
function fenceShowForm() {
  if (!fenceForm) fenceForm = { name: '', color: FEN_COLORS[(S.fences || []).length % FEN_COLORS.length], vehicles: [], rules: { in: false, out: true, hours: false, stay: false }, h1: '07:00', h2: '18:00', stay: 30 };
  const F = fenceForm;
  $('#fen-title').textContent = fenceEdit ? 'Editar cerca' : 'Nova cerca';
  $('#fen-pts').textContent = 'Área com ' + fenceDraft.length + ' pontos. Para mudar o desenho, toque em Redesenhar.';
  $('#fen-name').value = F.name; $('#fen-h1').value = F.h1; $('#fen-h2').value = F.h2; $('#fen-stay-min').value = F.stay;
  $('#fen-in').checked = !!F.rules.in; $('#fen-out').checked = !!F.rules.out; $('#fen-hours').checked = !!F.rules.hours; $('#fen-stay').checked = !!F.rules.stay;
  fenceFormExtras();
  $('#fen-msg').textContent = '';
  $('#fen-form').hidden = false;
  if (selectedTab !== 'p-fen') selectTab('p-fen');
  setTimeout(() => { $('#fen-form').scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 60);
}
function fenceFormExtras() {
  const F = fenceForm;
  $('#fen-colors').replaceChildren(...FEN_COLORS.map(c => h('button', { type: 'button', style: 'background:' + c, 'aria-label': 'Cor', 'aria-pressed': String(F.color === c), onclick: () => { F.color = c; fenceFormExtras(); fenceDrawDraft(); } })));
  const opts = [['', 'Todos'], ['@caminhao', 'Só caminhões'], ['@van', 'Só vans'], ...S.vehicles.filter(v => v.active).map(v => [v.id, v.name])];
  $('#fen-vehs').replaceChildren(...opts.map(([id, label]) => {
    const on = id === '' ? !F.vehicles.length : F.vehicles.includes(id);
    return h('button', { type: 'button', 'aria-pressed': String(on), onclick: () => {
      if (id === '') F.vehicles = [];
      else if (id[0] === '@') F.vehicles = on ? [] : [id];
      else { F.vehicles = F.vehicles.filter(x => x[0] !== '@'); F.vehicles = on ? F.vehicles.filter(x => x !== id) : [...F.vehicles, id]; }
      fenceFormExtras();
    } }, label);
  }));
  $('#fen-hours-x').hidden = !$('#fen-hours').checked; $('#fen-stay-x').hidden = !$('#fen-stay').checked;
}
['#fen-hours', '#fen-stay'].forEach(x => $(x).addEventListener('change', fenceFormExtras));
$('#fen-new').addEventListener('click', () => { fenceEdit = null; fenceForm = null; fenceKey = ''; renderFences(); fenceStart(); });
$('#fen-redraw').addEventListener('click', () => { fenceForm.name = $('#fen-name').value; fenceStart(); });
$('#fen-cancel').addEventListener('click', fenceCancel);
$('#fen-form').addEventListener('submit', async e => {
  e.preventDefault();
  const F = fenceForm;
  const body = { name: $('#fen-name').value.trim(), color: F.color, pts: fenceDraft, vehicles: F.vehicles, h1: $('#fen-h1').value, h2: $('#fen-h2').value, stay: Number($('#fen-stay-min').value),
    rules: { in: $('#fen-in').checked, out: $('#fen-out').checked, hours: $('#fen-hours').checked, stay: $('#fen-stay').checked } };
  try {
    if (fenceEdit) await api('PUT', '/api/fences/' + fenceEdit.id, body); else await api('POST', '/api/fences', body);
    toast(fenceEdit ? 'Cerca salva.' : 'Cerca criada.');
    fenceCancel();
  } catch (x) { $('#fen-msg').textContent = x.message; }
});
