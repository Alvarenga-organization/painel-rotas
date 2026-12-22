'use strict';
/* Página de alertas no WhatsApp: conexão do número (QR code), lista de quem recebe, regras e registro. */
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
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) { /* sem corpo */ }
  if (r.status === 401) location.replace('/login?expirou');
  if (!r.ok) throw new Error(j.error || 'Erro ' + r.status);
  return j;
}
const TZ = 'America/Sao_Paulo';
const when = t => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: TZ }).replace(',', '');
const phoneTxt = d => { const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d || ''); return m ? '(' + m[1] + ') ' + m[2] + '-' + m[3] : '+' + d; };
const say = (sel, text, ok) => { const e = $(sel); e.textContent = text; e.className = 'msg ' + (ok ? 'ok' : 'err'); if (ok) setTimeout(() => { if (e.textContent === text) e.textContent = ''; }, 4000); };
const KIND = { velocidade: 'Velocidade acima do limite', parada: 'Parada fora do plano', nao_saiu: 'Veículo não saiu', cerca: 'Cerca' };
const STATUS = { enviado: 'Enviado', silencio: 'Horário de silêncio', sem_destino: 'Ninguém na lista', simulacao: 'Simulação enviada' };

let S = null, statusKey = '';

async function load() {
  try { S = await api('GET', '/api/whatsapp'); }
  catch (e) { $('#fatal').hidden = false; $('#fatal').textContent = e.message; return; }
  const key = S.status + '|' + S.qr + '|' + S.me + '|' + S.error;
  if (key !== statusKey) { statusKey = key; renderConn(); }
  renderLog();
  if (!document.querySelector('#rules .rule')) { renderRecips(); renderRules(); }
}

function renderConn() {
  const pill = $('#pill'), box = $('#conn');
  const map = { conectado: ['on', 'Conectado'], aguardando_qr: ['qr', 'Esperando o código'], conectando: ['qr', 'Conectando'], desligado: ['off', 'Desconectado'], erro: ['off', 'Com erro'] };
  const [cls, txt] = map[S.status] || map.desligado;
  pill.className = 'pill ' + cls; pill.textContent = txt;
  const kids = [];
  if (S.status === 'conectado') {
    kids.push(h('dl', { class: 'kp' },
      h('div', {}, h('dt', {}, 'Número'), h('dd', { class: 'mono', style: 'font-size:16px' }, S.me ? phoneTxt(S.me) : '—')),
      h('div', {}, h('dt', {}, 'Conectado desde'), h('dd', {}, S.since ? when(S.since) : '—')),
      h('div', {}, h('dt', {}, 'Na fila'), h('dd', {}, String(S.pending || 0)))));
    kids.push(h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => { try { const r = await api('POST', '/api/whatsapp/test'); say('#conn-msg', 'Teste na fila para ' + r.count + (r.count === 1 ? ' pessoa.' : ' pessoas.'), true); } catch (e) { say('#conn-msg', e.message); } } }, 'Enviar mensagem de teste'),
      h('button', { class: 'btn', type: 'button', onclick: async () => { try { const r = await api('POST', '/api/whatsapp/simulate'); say('#conn-msg', r.alerts + ' alertas de simulação na fila para ' + r.recipients + (r.recipients === 1 ? ' pessoa' : ' pessoas') + '. Chegam em até 1 minuto.', true); setTimeout(load, 2000); } catch (e) { say('#conn-msg', e.message); } } }, 'Simular alertas'),
      h('button', { class: 'btn', type: 'button', onclick: async () => { if (!confirmOff()) return; await api('POST', '/api/whatsapp/logout').catch(e => say('#conn-msg', e.message)); load(); } }, 'Desconectar')));
  } else if (S.status === 'aguardando_qr' && S.qr) {
    kids.push(h('div', { class: 'qrwrap' }, h('img', { src: S.qr, alt: 'Código para conectar o WhatsApp do número de alertas' }),
      h('ol', {}, h('li', {}, 'Abra o WhatsApp no celular do número de alertas.'), h('li', {}, 'Toque em Aparelhos conectados e depois em Conectar aparelho.'), h('li', {}, 'Aponte a câmera para este código. Ele muda sozinho a cada 20 segundos.'))));
  } else if (S.status === 'conectando') {
    kids.push(h('p', { style: 'margin:0;font-size:14px' }, 'Conectando ao WhatsApp…'));
  } else {
    kids.push(h('p', { style: 'margin:0;font-size:14px;line-height:1.5' }, 'Nenhum número conectado. A conexão é feita como no WhatsApp Web, lendo um código com o celular do número de alertas.'));
    kids.push(h('button', { class: 'btn primary', type: 'button', style: 'justify-self:start', onclick: async () => { await api('POST', '/api/whatsapp/connect').catch(e => say('#conn-msg', e.message)); setTimeout(load, 1500); } }, 'Conectar número'));
  }
  if (S.error) kids.push(h('p', { class: 'msg err', style: 'margin:0' }, S.error));
  box.replaceChildren(...kids);
}
/* Sem diálogo do navegador: o botão pede um segundo toque. */
let offArmed = 0;
function confirmOff() {
  if (Date.now() - offArmed < 5000) return true;
  offArmed = Date.now(); say('#conn-msg', 'Toque em Desconectar de novo para confirmar. Depois será preciso ler o código outra vez.');
  return false;
}

async function saveRecips(list, okText) {
  try { const c = await api('PUT', '/api/whatsapp/config', { recipients: list }); S.config = c; renderRecips(); say('#rec-msg', okText, true); return true; }
  catch (e) { say('#rec-msg', e.message); return false; }
}
function renderRecips() {
  const list = S.config.recipients;
  $('#recips').replaceChildren(...(list.length ? list.map((r, i) => h('tr', {},
    h('td', { style: 'font-weight:500' }, r.name || '—'), h('td', { class: 'mono' }, phoneTxt(r.phone)),
    h('td', {}, h('button', { class: 'btn small', type: 'button', 'aria-label': 'Remover ' + (r.name || phoneTxt(r.phone)), onclick: () => saveRecips(list.filter((_, k) => k !== i), 'Removido.') }, 'Remover')))) :
    [h('tr', {}, h('td', { colspan: 3, class: 'empty' }, 'Ninguém na lista ainda.'))]));
}
$('#add').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#add-name').value.trim(), phone = $('#add-phone').value.trim();
  if (await saveRecips([...S.config.recipients, { name, phone }], 'Adicionado.')) { $('#add-name').value = ''; $('#add-phone').value = ''; }
});

const RULES = [
  { k: 'speed', title: 'Velocidade acima do limite', desc: 'Um limite para van e outro para caminhão (o tipo vem da Frota). Uma mensagem por veículo a cada 15 min, mesmo que continue acima.', label: 'Acima de', f: 'limit', type: 'number', unit: 'km/h', min: 30, max: 150 },
  { k: 'stop', title: 'Parada fora do plano', desc: 'Parado longe do depósito e dos clientes do dia. Paradas nos clientes não avisam.', label: 'Por mais de', f: 'min', type: 'number', unit: 'min', min: 5, max: 240 },
  { k: 'depart', title: 'Veículo não saiu do depósito', desc: 'De segunda a sábado, só para veículos com entregas no dia.', label: 'Até as', f: 'time', type: 'time' },
  { k: 'quiet', title: 'Horário de silêncio', desc: 'Fora desse horário nada é enviado; o alerta fica registrado abaixo.', label: 'Enviar das', f: 'from', type: 'time', f2: 'to' }
];
async function saveRule(k, patch) {
  try { S.config = await api('PUT', '/api/whatsapp/config', { [k]: patch }); renderRules(); say('#rule-msg', 'Salvo.', true); }
  catch (e) { say('#rule-msg', e.message); renderRules(); }
}
/* Velocidade: um limite por tipo (van, caminhão) e, se precisar, um limite próprio por veículo. */
const KIND_LABEL = { van: 'Van', caminhao: 'Caminhão' };
let ownOpen = null;
function speedExtra(c) {
  const num = (val, label, on, extra) => h('input', { type: 'number', min: 30, max: 150, value: val == null ? '' : val, 'aria-label': label, ...extra, onchange: on });
  const kinds = h('div', { class: 'lims' },
    h('label', { class: 'val' }, 'Van acima de', num(c.limit, 'Limite para van', e => saveRule('speed', { limit: Number(e.target.value) })), h('span', {}, 'km/h')),
    h('label', { class: 'val' }, 'Caminhão acima de', num((c.byKind || {}).caminhao || c.limit, 'Limite para caminhão', e => saveRule('speed', { byKind: { caminhao: Number(e.target.value) } })), h('span', {}, 'km/h')));
  const vs = S.vehicles || [];
  if (ownOpen === null) ownOpen = Object.keys(c.byVehicle || {}).some(id => vs.some(v => v.id === id));
  const own = h('details', { class: 'own', open: ownOpen ? true : null, ontoggle: e => { ownOpen = e.target.open; } },
    h('summary', {}, 'Limite próprio por veículo (opcional)'),
    h('p', { class: 'hint' }, 'Deixe em branco para usar o limite do tipo.'),
    ...vs.map(v => {
      const kindLim = v.kind === 'caminhao' ? ((c.byKind || {}).caminhao || c.limit) : c.limit;
      return h('label', { class: 'val vrow' }, h('b', {}, v.name), h('small', {}, (KIND_LABEL[v.kind] || 'Van') + (v.plate ? ' · ' + v.plate : '')),
        num((c.byVehicle || {})[v.id], 'Limite próprio de ' + v.name, e => saveRule('speed', { byVehicle: { [v.id]: e.target.value === '' ? null : Number(e.target.value) } }), { placeholder: String(kindLim) }), h('span', {}, 'km/h'));
    }));
  return h('div', { class: 'sx' }, kinds, vs.length ? own : null);
}
function renderRules() {
  $('#rules').replaceChildren(...RULES.map(r => {
    const c = S.config[r.k];
    if (r.k === 'speed') return h('div', { class: 'rule rule-speed' },
      h('button', { class: 'sw', type: 'button', role: 'switch', 'aria-checked': String(!!c.on), 'aria-label': r.title, onclick: () => saveRule(r.k, { on: !c.on }) }, h('i', { 'aria-hidden': 'true' })),
      h('div', { class: 'txt' }, h('b', {}, r.title), h('span', {}, r.desc)),
      speedExtra(c));
    const inp = (f, extra) => h('input', { type: r.type, value: c[f], min: r.min, max: r.max, 'aria-label': r.title + ': ' + (f === 'to' ? 'até' : r.label), ...extra, onchange: e => saveRule(r.k, { [f]: r.type === 'number' ? Number(e.target.value) : e.target.value }) });
    return h('div', { class: 'rule' },
      h('button', { class: 'sw', type: 'button', role: 'switch', 'aria-checked': String(!!c.on), 'aria-label': r.title, onclick: () => saveRule(r.k, { on: !c.on }) }, h('i', { 'aria-hidden': 'true' })),
      h('div', { class: 'txt' }, h('b', {}, r.title), h('span', {}, r.desc)),
      h('label', { class: 'val' }, r.label, inp(r.f), r.f2 ? 'às' : null, r.f2 ? inp(r.f2) : null, r.unit ? h('span', {}, r.unit) : null));
  }));
}
function renderLog() {
  const log = S.log || [];
  $('#log').replaceChildren(...(log.length ? log.map(a => h('tr', {},
    h('td', { class: 'mono' }, when(a.at)), h('td', {}, KIND[a.kind] || a.kind), h('td', {}, a.vehicle || '—'), h('td', {}, a.detail || ''),
    h('td', { class: 'st-' + a.status }, STATUS[a.status] || a.status))) :
    [h('tr', {}, h('td', { colspan: 5, class: 'empty' }, 'Nenhum alerta ainda.'))]));
}

load();
/* Atualiza a cada 3 s enquanto espera o código ou conecta; depois a cada 20 s. */
(function tick() { setTimeout(async () => { await load(); tick(); }, S && (S.status === 'aguardando_qr' || S.status === 'conectando') ? 3000 : 20000); })();
