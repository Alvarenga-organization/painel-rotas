'use strict';
/*
 * Painel de Rotas: servidor sem dependências externas (somente Node.js 18+).
 * Guarda os dados em um arquivo JSON, busca endereços (Nominatim/OpenStreetMap),
 * calcula rotas pelas ruas (OSRM), roteiriza as entregas e envia atualizações em tempo real (SSE).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Clean = require('./public/clean.js');
const { createStore } = require('./storage.js');
const A3 = require('./rastreador.js');
const Plan = require('./planejamento.js');
const Users = require('./usuarios.js');
const History = require('./historico.js');
const WhatsApp = require('./whatsapp.js');
const Alerts = require('./alertas.js');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
/* Usuários criados na primeira vez que o app sobe: "Master:senha; Joao:senha:PLACA" (sem placa = administrador). */
const FIRST_USERS = Users.parseList(process.env.USUARIOS_INICIAIS);
/* Esqueceu a senha: "Master:senhanova" redefine ao iniciar. Apague a variável depois. */
const RESET_USERS = Users.parseList(process.env.REDEFINIR_SENHA);
const NOMINATIM_URL = (process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
const OSRM_URL = (process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
const CEP_URL = (process.env.CEP_URL || 'https://brasilapi.com.br/api/cep/v2').replace(/\/$/, '');
const VIACEP_URL = (process.env.VIACEP_URL || 'https://viacep.com.br/ws').replace(/\/$/, '');
const PHOTON_URL = (process.env.PHOTON_URL === undefined ? 'https://photon.komoot.io' : process.env.PHOTON_URL).replace(/\/$/, '');
const GOOGLE_KEY = process.env.GOOGLE_MAPS_KEY || '';
const GOOGLE_URL = process.env.GOOGLE_GEOCODE_URL || 'https://maps.googleapis.com/maps/api/geocode/json';
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || '';
const COUNTRY_CODES = process.env.COUNTRY_CODES === undefined ? 'br' : process.env.COUNTRY_CODES;
const GEO_GAP_MS = process.env.GEO_GAP_MS === undefined ? 1100 : Number(process.env.GEO_GAP_MS);
const envNum = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : Number(process.env[k]));
const GEO_RETRIES = envNum('GEO_RETRIES', 2);              // novas tentativas imediatas por consulta
const GEO_RETRY_MS = envNum('GEO_RETRY_MS', 5000);         // espera base entre elas (x3 em caso de 429)
const GEO_REQUEUE_TRIES = envNum('GEO_REQUEUE_TRIES', 3);  // rodadas por cliente antes de marcar "indisponível"
const GEO_REQUEUE_MS = envNum('GEO_REQUEUE_MS', 120000);   // espera antes de cada nova rodada (2, 4 min...)
/* TomTom (opcional, gratuito sem cartão): localiza clientes com mais precisão que o OpenStreetMap. */
const TOMTOM_KEY = process.env.TOMTOM_API_KEY || '';
const TOMTOM_URL = (process.env.TOMTOM_URL || 'https://api.tomtom.com').replace(/\/$/, '');
const TOMTOM_DAILY = envNum('TOMTOM_DAILY_LIMIT', 2000);   // abaixo da cota gratuita diária; passou disso, usa o OpenStreetMap
const TOMTOM_GAP_MS = envNum('TOMTOM_GAP_MS', 250);        // no máximo 4 consultas por segundo
/* OpenRouteService (opcional, gratuito sem cartão): divide e ordena as entregas pelas ruas de verdade. */
const ORS_KEY = process.env.ORS_API_KEY || '';
const ORS_URL = (process.env.ORS_URL || 'https://api.openrouteservice.org').replace(/\/$/, '');
const ORS_DAILY = envNum('ORS_DAILY_LIMIT', 400);          // otimizações por dia (a cota gratuita é maior)
/* Rastreador A3 (opcional): posição dos veículos pela placa, sem depender do celular do motorista. */
const A3_TOKEN = A3.cleanToken(process.env.A3_TOKEN);
const A3_URL = process.env.A3_URL || 'http://listener.a3rastreadores.com.br:5006/docesPalmital';
const A3_EVERY_MS = envNum('A3_EVERY_MS', 30000);
const TRK_MOVING_MS = 15 * 60000;       // andando: sem posição nova há mais que isso, o rastreador está sem sinal
const TRK_PARKED_MS = 24 * 3600000;     // estacionado: a última posição continua valendo
/* Posição do cliente aprendida no "Entreguei" do motorista */
const FIX_MAX_AGE_MS = 3 * 60000;  // GPS enviado há no máximo 3 minutos
const FIX_MAX_ACC_M = 60;          // precisão do GPS do celular de até 60 m
const FIX_AGREE_KM = 0.04;         // duas entregas em dias diferentes a menos de 40 m uma da outra
const FIX_DEPOT_KM = 0.15;         // "Entreguei" tocado no depósito não conta
const FIX_MAX_JUMP_KM = 3;         // nem a mais de 3 km da posição atual do cliente
const SERVICE_MIN = 4;
const LOAD_MIN = 30;               // carregar a van de novo no depósito, entre uma viagem e outra
const SPEED_KMH = 30;
const DETOUR = 1.3;
const PRIO_PEN = 1.5;
const PRIO_BONUS = 5;
const TIMEZONE = process.env.TIMEZONE || 'America/Sao_Paulo';
const STATE_DAYS = 14; // o painel recebe em tempo real as entregas dos últimos 14 dias em diante (e todas as abertas)
const UA = 'PainelDeRotas/1.0' + (CONTACT_EMAIL ? ' (' + CONTACT_EMAIL + ')' : '');
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ---------------- armazenamento ---------------- */
const store = createStore(DATA_DIR);
/* Pontos do rastreador e plano de cada dia, fora do estado do painel. */
const hist = History.createHistory({ pool: store.pool || null, dataDir: DATA_DIR, keepDays: process.env.HISTORICO_DIAS });
/* Alertas pelo WhatsApp (número próprio, conexão não oficial). Configuração em db.whatsapp, fora do estado enviado às páginas. */
const wpp = WhatsApp.createWhatsApp({ pool: store.pool || null, dataDir: DATA_DIR });
const alerts = Alerts.createAlerts();
const emptyDb = () => ({ vehicles: [], deliveries: [], clients: [], cepcache: {}, depots: [], loadDepots: {}, settings: { suffix: '' }, routes: {}, summary: null, geocache: {}, users: [], sessions: {} });
let db = emptyDb();
/* Grava no máximo uma vez a cada store.delayMs; alterações feitas durante a gravação geram outra em seguida. */
let saveTimer = null, saving = null, dirty = false, saveProblem = '';
function setSaveProblem(msg) {
  if (msg === saveProblem) return;
  saveProblem = msg;
  sendState();
}
/* Outra cópia do app gravou no banco depois de nós: em vez de sobrescrever, adota o que está no banco. */
async function reloadFromStore() {
  console.error('Outra cópia do app gravou no banco. Recarregando os dados do banco em vez de sobrescrever.');
  const fresh = await store.reload();
  db = { ...emptyDb(), ...(fresh || {}) };
  migrate();
  clientQ.length = 0;
  resumePending();
  sendState(); broadcast('routes', { at: Date.now() });
}
async function flush() {
  if (saving) { dirty = true; return saving; }
  dirty = false;
  saving = store.save(JSON.stringify(db))
    .then(() => setSaveProblem(''))
    .catch(async e => {
      if (e.code === 'CONFLITO') {
        try { await reloadFromStore(); setSaveProblem(''); } catch (e2) { console.error('Falha ao recarregar:', e2.message); setSaveProblem('Não foi possível ler o banco de dados. As alterações podem não estar sendo salvas.'); dirty = true; }
        return;
      }
      console.error('Falha ao salvar:', e.message); dirty = true;
      setSaveProblem('Não foi possível salvar no banco de dados. Tentando de novo…');
    })
    .finally(() => { saving = null; if (dirty) persist(); });
  return saving;
}
function persist() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, store.delayMs);
}
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (stopping) return; stopping = true;
  clearTimeout(saveTimer);
  try { if (saving) await saving; if (store.saveSync) store.saveSync(JSON.stringify(db)); else await store.save(JSON.stringify(db)); }
  catch (e) { console.error(e.code === 'CONFLITO' ? 'Ao encerrar: outra cópia do app já gravou no banco; nada foi sobrescrito.' : 'Falha ao salvar: ' + e.message); }
  process.exit(0);
});

/* ---------------- tempo real (SSE) ---------------- */
const clients = new Set();
let bcastTimer = null;
function publicState() {
  const t = today(), from = addDays(t, -STATE_DAYS);
  return {
    today: t, stateFrom: from, failReasons: FAIL_REASONS,
    vehicles: db.vehicles, deliveries: db.deliveries.filter(d => d.date >= from || isOpen(d)), settings: db.settings, summary: db.summary,
    depot: mainDepot(), depots: db.depots, fences: db.fences,
    shifts: Object.fromEntries(Object.entries(db.shifts || {}).filter(([k]) => k.split('@')[1] >= from)), loadDepots: Object.fromEntries(Object.entries(db.loadDepots).filter(([k]) => k.split('@')[1] >= from)),
    geoPending: db.deliveries.filter(d => d.geoStatus === 'pendente' && !d.clientId).length + db.clients.filter(c => c.geoStatus === 'pendente').length,
    clientCount: db.clients.length, clientFailed: db.clients.filter(c => c.geoStatus === 'falhou').length,
    tomtom: !!TOMTOM_KEY, reloc, relocLeft: TOMTOM_KEY ? db.clients.filter(relocEligible).length : 0,
    tracker: trk, satellite: satOn(),
    storageWarning: store.temporary ? 'Os dados estão num arquivo temporário e serão APAGADOS quando o servidor reiniciar. Configure a variável DATABASE_URL (veja o README).' : saveProblem
  };
}
/* Quem só consulta não recebe o endereço da página dos motoristas. */
function viewState() { const s = publicState(); return { ...s, readOnly: true, vehicles: s.vehicles.map(({ token, ...v }) => v) }; }
const stateMsg = s => 'event: state\ndata: ' + JSON.stringify(s) + '\n\n';
function sendState() {
  let full = null, view = null;
  for (const res of clients) res.write(res.readOnly ? (view = view || stateMsg(viewState())) : (full = full || stateMsg(publicState())));
}
function broadcast(type, data) {
  const msg = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of clients) res.write(msg);
}
function changed() {
  persist();
  if (bcastTimer) return;
  bcastTimer = setTimeout(() => { bcastTimer = null; sendState(); }, 120);
}
setInterval(() => {
  for (const res of clients) {
    /* Acesso terminou ou foi encerrado: fecha a conexão; a página pede o login. */
    const s = db.sessions[res.sessionKey];
    if (!s || s.exp <= Date.now()) res.end(); else res.write(': ping\n\n');
  }
}, 25000).unref();

/* ---------------- utilidades ---------------- */
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const validLat = v => v !== null && v >= -90 && v <= 90;
const validLng = v => v !== null && v >= -180 && v <= 180;
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const uid = () => crypto.randomBytes(6).toString('hex');
/* Valida o que vem da tela de cercas; old = cerca já salva (o que não veio fica como estava). */
const FENCE_COLORS = ['#0b7685', '#d4351c', '#8a3fd1', '#d9570b', '#12834f'];
function fenceBody(b, old) {
  const o = old || { name: '', color: FENCE_COLORS[0], pts: [], vehicles: [], rules: { in: false, out: true, hours: false, stay: false }, h1: '07:00', h2: '18:00', stay: 30, on: true };
  const hhmm = x => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(x || '')) ? String(x) : null);
  const f = {
    name: b.name !== undefined ? str(b.name, 40) : o.name,
    color: FENCE_COLORS.includes(b.color) ? b.color : o.color,
    pts: o.pts, vehicles: o.vehicles, rules: { ...o.rules }, h1: hhmm(b.h1) || o.h1, h2: hhmm(b.h2) || o.h2,
    stay: b.stay !== undefined ? Math.min(600, Math.max(5, Math.round(Number(b.stay)) || 30)) : o.stay,
    on: typeof b.on === 'boolean' ? b.on : o.on
  };
  if (b.pts !== undefined) {
    if (!Array.isArray(b.pts) || b.pts.length < 3 || b.pts.length > 100) throw new HttpError(400, 'A cerca precisa de 3 a 100 pontos.');
    const r6 = x => (num(x) === null ? null : Math.round(num(x) * 1e6) / 1e6);
    f.pts = b.pts.map(q => [r6(q && q[0]), r6(q && q[1])]);
    if (f.pts.some(([a, c]) => !validLat(a) || !validLng(c))) throw new HttpError(400, 'Ponto da cerca fora do mapa.');
  }
  if (b.vehicles !== undefined) {
    if (!Array.isArray(b.vehicles)) throw new HttpError(400, 'Veículos inválidos.');
    f.vehicles = [...new Set(b.vehicles.map(String))].filter(x => x === '@caminhao' || x === '@van' || db.vehicles.some(v => v.id === x)).slice(0, 50);
  }
  if (b.rules && typeof b.rules === 'object') for (const k of ['in', 'out', 'hours', 'stay']) if (typeof b.rules[k] === 'boolean') f.rules[k] = b.rules[k];
  if (!f.name) f.name = 'Cerca ' + (db.fences.length + (old ? 0 : 1));
  if (!f.pts.length) throw new HttpError(400, 'Desenhe a cerca no mapa.');
  return f;
}
const cleanSuffix = x => x.replace(/\s+[-–]\s+/g, ', ');
const withSuffix = q => (db.settings.suffix ? q + ', ' + cleanSuffix(db.settings.suffix) : q);

/* ---------------- dia planejado e situação da entrega ---------------- */
/* Cada entrega tem a data real em que deve ser feita (AAAA-MM-DD, no fuso da empresa).
   Situação: pendente → em_andamento → entregue | nao_entregue (com motivo). */
let dayFmt;
try { dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }); }
catch (e) { console.error('Fuso horário inválido em TIMEZONE: ' + TIMEZONE); dayFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }); }
const dayOf = t => dayFmt.format(new Date(t));
const today = () => dayOf(Date.now());
const validDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayParam = v => (validDay(v) ? v : today());
const fmtDay = s => s.slice(8, 10) + '/' + s.slice(5, 7);
const isOpen = d => d.status === 'pendente' || d.status === 'em_andamento';
const STATUSES = ['pendente', 'em_andamento', 'entregue', 'nao_entregue'];
const FAIL_REASONS = ['Cliente ausente', 'Estabelecimento fechado', 'Endereço não encontrado', 'Recusado pelo cliente', 'Sem tempo / fora do horário', 'Problema com o veículo', 'Outro'];
const RESCHEDULED = 'Reagendada';
const routeKey = (vid, day) => vid + '@' + day;
/* Jornada do dia do veículo: KM e hora de início e de encerramento, informados pelo motorista. */
const shiftOf = (vid, day) => (db.shifts && db.shifts[routeKey(vid, day)]) || null;
/* Último KM conhecido do veículo antes de um dia (final, senão inicial), para conferir o que o motorista digita. */
function lastKmBefore(vid, day) {
  let best = null;
  for (const [k, x] of Object.entries(db.shifts || {})) {
    const [id, d] = k.split('@');
    if (id !== vid || d >= day) continue;
    const km = x.kmEnd || x.kmStart;
    if (km && (!best || d > best.day)) best = { day: d, km };
  }
  return best;
}
const SHIFT_CHECKS = ['Carga conferida', 'Documentos e notas no veículo', 'Pneus, luzes e combustível ok'];

/* ---------------- viagens (cargas) ---------------- */
/* Um veículo pode fazer mais de uma viagem no dia, voltando ao depósito para carregar. d.trip = 1, 2...; 0 ou vazio conta como 1. */
const tripOf = d => d.trip || 1;
const lastTrip = (vid, day) => db.deliveries.reduce((t, d) => (d.vehicleId === vid && d.date === day ? Math.max(t, d.trip || 0) : t), 0);

/* ---------------- depósitos ---------------- */
/* Pode haver vários depósitos. O primeiro da lista é o principal.
   Cada veículo pode ter um depósito padrão (v.depotId), e cada carga (veículo num dia) pode sair de outro,
   escolhido pelo painel ou pelo motorista (db.loadDepots['veiculo@dia'] = id do depósito). */
const mainDepot = () => db.depots[0] || null;
const depotById = id => (id && db.depots.find(x => x.id === id)) || null;
function depotFor(vid, day) {
  const v = db.vehicles.find(x => x.id === vid);
  return depotById(db.loadDepots[routeKey(vid, day)]) || depotById(v && v.depotId) || mainDepot();
}
const nearDepot = p => db.depots.some(dp => hav(p, dp) < FIX_DEPOT_KM);
/* Retraça as rotas de hoje em diante com paradas abertas que passam no filtro (depósito mudou de lugar, de escolha...). */
function rerouteOpen(filter) {
  const t = today(), seen = new Set();
  for (const d of db.deliveries) {
    if (!d.vehicleId || d.date < t || !isOpen(d)) continue;
    const k = routeKey(d.vehicleId, d.date);
    if (seen.has(k)) continue;
    seen.add(k);
    if (filter(d.vehicleId, d.date)) scheduleRoute(d.vehicleId, d.date);
  }
}
/* Endereço ou ponto marcado no mapa de um depósito. */
async function depotPlace(b, required) {
  const address = str(b.address, 300);
  let lat = num(b.lat), lng = num(b.lng), label = str(b.label, 300);
  if (validLat(lat) && validLng(lng)) return { address: address || label || 'Ponto marcado no mapa', lat, lng, label: label || address || 'Ponto marcado no mapa' };
  if (!address) { if (required) throw new HttpError(400, 'Informe o endereço do depósito ou marque o ponto no mapa.'); return null; }
  let r; try { r = await geocodeAddress(address, true); } catch (e) { throw new HttpError(502, 'Serviço de busca de endereços indisponível.'); }
  if (!r) throw new HttpError(404, 'Não encontramos o endereço do depósito. Confira o endereço ou use "Marcar no mapa".');
  return { address, lat: r.lat, lng: r.lng, label: r.label };
}

function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}
function readBody(req, limit = 8e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Arquivo grande demais.')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new HttpError(400, 'Dados inválidos.')); }
    });
    req.on('error', reject);
  });
}

/* ---------------- usuários e acesso ---------------- */
async function setupUsers() {
  if (!db.users.length) for (const u of FIRST_USERS) {
    if (db.users.some(x => Users.loginKey(x.login) === Users.loginKey(u.login))) continue;
    db.users.push(await Users.newUser({ ...u, ...(Users.loginKey(u.plate) === 'consulta' ? { role: 'consulta', plate: '' } : { role: u.plate ? 'motorista' : 'admin' }) }, uid()));
    persist();
  }
  for (const r of RESET_USERS) {
    const u = db.users.find(x => Users.loginKey(x.login) === Users.loginKey(r.login));
    if (!u) { console.error('REDEFINIR_SENHA: não existe o login ' + r.login + '.'); continue; }
    if (await Users.checkPassword(u, r.password)) continue;
    Object.assign(u, await Users.hashPassword(r.password), { active: true });
    Users.closeSessions(db, u.id); persist();
    console.log('Senha de ' + u.login + ' redefinida. Apague a variável REDEFINIR_SENHA.');
  }
  if (!db.users.some(u => u.role === 'admin' && u.active)) console.error('ATENÇÃO: nenhum administrador cadastrado, ninguém consegue entrar. Defina USUARIOS_INICIAIS (veja o README) e reinicie.');
}
/* Veículo do motorista: o escolhido no cadastro do usuário ou o de mesma placa. */
function vehicleOf(u) {
  return db.vehicles.find(v => v.id === u.vehicleId) || (!u.vehicleId && u.plate && db.vehicles.find(v => A3.plateKey(v.plate) === A3.plateKey(u.plate))) || null;
}
/* Página inicial de cada um: o painel ou as entregas do próprio veículo. */
function homeOf(u) { if (u.role === 'admin' || u.role === 'consulta') return '/'; const v = vehicleOf(u); return v ? '/m/' + v.token : ''; }
const userView = u => ({ id: u.id, login: u.login, role: u.role, vehicleId: (vehicleOf(u) || {}).id || '', active: u.active, lastLogin: u.lastLogin, sessions: Object.values(db.sessions).filter(x => x.userId === u.id && x.exp > Date.now()).length });
const jsonCookie = (res, cookie, body) => { res.setHeader('Set-Cookie', cookie); return json(res, 200, body); };
async function login(req, res) {
  const b = await readBody(req, 4000), name = str(b.login, 60), password = typeof b.password === 'string' ? b.password.slice(0, 200) : '';
  if (!name || !password) throw new HttpError(400, 'Informe o login e a senha.');
  if (!db.users.length) throw new HttpError(503, 'Nenhum usuário foi criado ainda. Defina a variável USUARIOS_INICIAIS no servidor.');
  const wait = Users.waitFor(name);
  if (wait) throw new HttpError(429, 'Muitas tentativas erradas. Espere ' + Math.ceil(wait / 60000) + ' min e tente de novo.');
  const u = db.users.find(x => Users.loginKey(x.login) === Users.loginKey(name));
  /* Conta como erro antes de conferir, para pedidos ao mesmo tempo não furarem o limite. */
  Users.failed(name);
  if (!(await Users.checkPassword(u, password)) || !u.active) throw new HttpError(401, 'Login ou senha incorretos.');
  Users.succeeded(name);
  const home = homeOf(u);
  if (!home) throw new HttpError(403, 'Seu usuário ainda não está ligado a um veículo. Fale com o administrador.');
  Users.pruneSessions(db);
  const token = Users.openSession(db, u);
  u.lastLogin = Date.now(); persist();
  return jsonCookie(res, Users.setCookie(req, token, Users.SESSION_MS / 1000), { home });
}
/* Cadastro de usuários (só administrador). */
async function usersApi(req, res, p, ses) {
  const m = req.method;
  const others = u => db.users.some(x => x !== u && x.role === 'admin' && x.active);
  const goodPassword = v => { const s = typeof v === 'string' ? v : ''; if (s.length < Users.MIN_PASSWORD || s.length > 200) throw new HttpError(400, 'A senha precisa ter pelo menos ' + Users.MIN_PASSWORD + ' caracteres.'); return s; };
  const role = (b, old) => {
    const r = ['admin', 'motorista', 'consulta'].includes(b.role) ? b.role : old || 'motorista', vid = str(b.vehicleId, 40);
    if (r === 'motorista' && vid && !db.vehicles.some(v => v.id === vid)) throw new HttpError(400, 'Veículo não encontrado.');
    return { role: r, vehicleId: r === 'motorista' ? vid : '', plate: '' };
  };
  if (p === '/api/users' && m === 'GET') return json(res, 200, { me: ses.user.id, minPassword: Users.MIN_PASSWORD, users: db.users.map(userView) });
  if (p === '/api/users' && m === 'POST') {
    const b = await readBody(req, 4000), name = str(b.login, 60);
    if (!name) throw new HttpError(400, 'Informe o login.');
    const r = role(b); if (r.role === 'motorista' && !r.vehicleId) throw new HttpError(400, 'Escolha o veículo do motorista.');
    const u = await Users.newUser({ login: name, password: goodPassword(b.password), ...r }, uid());
    if (db.users.some(x => Users.loginKey(x.login) === Users.loginKey(name))) throw new HttpError(409, 'Já existe um usuário com esse login.');
    db.users.push(u); persist(); return json(res, 201, userView(u));
  }
  const mm = p.match(/^\/api\/users\/([a-f0-9]+)$/), u = mm && db.users.find(x => x.id === mm[1]);
  if (!u) throw new HttpError(404, 'Usuário não encontrado.');
  if (m === 'DELETE') {
    if (u.id === ses.user.id) throw new HttpError(400, 'Você não pode remover o próprio usuário.');
    db.users = db.users.filter(x => x !== u); Users.closeSessions(db, u.id); persist(); return json(res, 200, { ok: true });
  }
  if (m === 'PATCH') {
    const b = await readBody(req, 4000);
    const next = b.role !== undefined || b.vehicleId !== undefined ? role(b, u.role) : null, off = b.active === false;
    if ((off || (next && next.role !== 'admin')) && u.role === 'admin' && !others(u)) throw new HttpError(400, 'Este é o único administrador. Crie outro antes.');
    if (off && u.id === ses.user.id) throw new HttpError(400, 'Você não pode bloquear o próprio usuário.');
    const secret = b.password !== undefined ? await Users.hashPassword(goodPassword(b.password)) : null;
    if (next) Object.assign(u, next);
    if (typeof b.active === 'boolean') u.active = b.active;
    if (secret) { Object.assign(u, secret); Users.succeeded(u.login); }
    /* Senha nova, bloqueio ou troca de tipo: os aparelhos que estavam dentro saem (menos este, se for o próprio usuário). */
    if (secret || off || b.logout === true || (next && b.role !== undefined)) Users.closeSessions(db, u.id, u.id === ses.user.id ? ses.key : '');
    persist(); return json(res, 200, userView(u));
  }
  throw new HttpError(404, 'Não encontrado.');
}

/* ---------------- busca de endereços ---------------- */
const geoQueue = []; let geoBusy = false, lastGeo = 0;
function geoRequest(q, limit) {
  return new Promise((resolve, reject) => { geoQueue.push({ q, limit, resolve, reject }); pumpGeo(); });
}
async function pumpGeo() {
  if (geoBusy) return;
  geoBusy = true;
  while (geoQueue.length) {
    const job = geoQueue.shift();
    const wait = lastGeo + GEO_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastGeo = Date.now();
    try { job.resolve(await nominatimRetry(job.q, job.limit)); } catch (e) { job.reject(e); }
  }
  geoBusy = false;
}
/* Falha passageira (429 "devagar", 5xx, sem resposta): espera e tenta de novo, segurando a fila inteira
   para não insistir no serviço. 403 é bloqueio e não adianta repetir. */
async function nominatimRetry(q, limit) {
  for (let i = 0; ; i++) {
    try { return await nominatim(q, limit); }
    catch (e) {
      const st = e.status || 0, passageira = !st || st === 429 || st >= 500;
      if (st === 403) console.error('Busca de endereços recusada pelo OpenStreetMap (403, bloqueio). Confira se CONTACT_EMAIL está definida.');
      if (!passageira || i >= GEO_RETRIES) throw e;
      const ms = GEO_RETRY_MS * (i + 1) * (st === 429 ? 3 : 1);
      console.warn('Busca de endereços: ' + e.message + '. Nova tentativa em ' + Math.round(ms / 1000) + 's.');
      await sleep(ms); lastGeo = Date.now();
    }
  }
}
async function nominatim(q, limit) {
  const u = new URL(NOMINATIM_URL + '/search');
  if (typeof q === 'object') for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v); else u.searchParams.set('q', q);
  u.searchParams.set('format', 'jsonv2'); u.searchParams.set('addressdetails', '1'); u.searchParams.set('limit', String(limit));
  if (COUNTRY_CODES) u.searchParams.set('countrycodes', COUNTRY_CODES);
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) { const e = new Error('serviço respondeu ' + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  return j.map(x => { const a = x.address || {}; return { label: x.display_name, lat: Number(x.lat), lng: Number(x.lon), postcode: a.postcode || '', state: a.state || '', city: a.city || a.town || a.village || a.municipality || '' }; }).filter(x => validLat(x.lat) && validLng(x.lng));
}
function cacheSet(key, val) {
  const keys = Object.keys(db.geocache);
  if (keys.length > 5000) for (const k of keys.slice(0, 1000)) delete db.geocache[k];
  db.geocache[key] = val;
}
const UF = { AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal', ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais', PA: 'Pará', PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí', RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte', RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima', SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins' };
const NUM_ONLY = /^(?:n[º°o]?\.?\s*)?(\d{1,6}[A-Za-z]?)$/i;
function parseAddress(addr) {
  const parts = addr.split(',').map(s => s.trim()).filter(Boolean);
  let street = parts[0] || '', number = '', rest = parts.slice(1);
  const m = street.match(/^(.*\D)\s+(?:n[º°o]?\.?\s*)?(\d{1,6}[A-Za-z]?)$/i);
  if (m) { street = m[1].trim(); number = m[2]; }
  else if (rest.length && NUM_ONLY.test(rest[0])) { number = rest[0].match(NUM_ONLY)[1]; rest = rest.slice(1); }
  return { street, number, rest };
}
function cityState(pieces) {
  const parts = pieces.slice(); let state = '';
  if (parts.length && /^[A-Za-z]{2}$/.test(parts[parts.length - 1])) state = UF[parts.pop().toUpperCase()] || '';
  return { city: parts.pop() || '', state };
}
async function searchChain(addr, limit) {
  const p = parseAddress(addr);
  const suffix = cleanSuffix(db.settings.suffix || '').split(',').map(s => s.trim()).filter(Boolean);
  const loc = cityState([...p.rest, ...suffix]);
  const struct = (street, approx) => ({ q: { street, city: loc.city, ...(loc.state ? { state: loc.state } : {}) }, approx });
  const tries = [{ q: withSuffix(addr), approx: false }];
  if (p.number && loc.city) tries.push(struct(p.number + ' ' + p.street, false));
  if (p.number) tries.push({ q: withSuffix([p.street, ...p.rest].join(', ')), approx: true });
  if (loc.city && p.street) tries.push(struct(p.street, !!p.number));
  const seen = new Set();
  for (const t of tries) {
    const key = JSON.stringify(t.q); if (seen.has(key)) continue; seen.add(key);
    const res = await geoRequest(t.q, limit);
    if (res.length) return { results: res.map(r => ({ ...r, approx: t.approx })), approx: t.approx };
  }
  return { results: [], approx: false };
}
/* ----- busca manual (campo Endereço da entrega) ----- */
/* Photon: buscador gratuito sobre o mesmo mapa (OpenStreetMap), tolerante a pequenos erros de digitação
   e que prefere resultados perto do depósito. Consultado junto com a busca principal. */
async function photon(q, limit, near) {
  if (!PHOTON_URL) return [];
  const u = new URL(PHOTON_URL + '/api/');
  u.searchParams.set('q', q); u.searchParams.set('limit', String(limit));
  if (near) { u.searchParams.set('lat', String(near.lat)); u.searchParams.set('lon', String(near.lng)); }
  const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('photon respondeu ' + r.status);
  const j = await r.json(), cc = (COUNTRY_CODES || '').split(',')[0].toLowerCase();
  return (j.features || []).filter(f => !cc || String(f.properties.countrycode || '').toLowerCase() === cc).map(f => {
    const p = f.properties || {}, [lng, lat] = (f.geometry && f.geometry.coordinates) || [];
    const city = p.city || (p.osm_key === 'place' ? p.name : '') || '';
    const label = [p.street && p.name !== p.street ? p.name : '', p.street || p.name, p.housenumber, p.district || p.locality, city, p.state, p.postcode].filter(Boolean)
      .filter((x, i, a) => a.indexOf(x) === i).join(', ');
    return { label, lat: Number(lat), lng: Number(lng), city, state: p.state || '', postcode: p.postcode || '', street: p.street || p.name || '', housenumber: p.housenumber || '' };
  }).filter(x => validLat(x.lat) && validLng(x.lng));
}
const CEP_IN_TEXT = /(?:^|\D)(\d{2}\.?\d{3})-?(\d{3})(?!\d)/;
const wordsOf = s => ' ' + norm(s).replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
const hasWords = (hay, needle) => { const n = wordsOf(needle).trim(); return !!n && wordsOf(hay).includes(' ' + n + ' '); };
/* Nome da rua parecido o bastante: cada palavra importante digitada aparece no resultado, aceitando
   1 letra errada (2 em palavras longas) e número escrito por extenso ("7 de Setembro" = "Sete de Setembro"). */
const STREET_STOP = new Set(['rua', 'r', 'avenida', 'av', 'travessa', 'alameda', 'praca', 'estrada', 'rodovia', 'largo', 'via', 'de', 'da', 'do', 'das', 'dos', 'e']);
const DAY_WORDS = ['', 'Primeiro', 'Dois', 'Três', 'Quatro', 'Cinco', 'Seis', 'Sete', 'Oito', 'Nove', 'Dez', 'Onze', 'Doze', 'Treze', 'Quatorze', 'Quinze', 'Dezesseis', 'Dezessete', 'Dezoito', 'Dezenove', 'Vinte', 'Vinte e Um', 'Vinte e Dois', 'Vinte e Três', 'Vinte e Quatro', 'Vinte e Cinco', 'Vinte e Seis', 'Vinte e Sete', 'Vinte e Oito', 'Vinte e Nove', 'Trinta', 'Trinta e Um'];
/* "7 de Setembro" -> "Sete de Setembro": é assim que a maioria dessas ruas está escrita no mapa. */
const datesInWords = s => s.replace(/\b(\d{1,2})\s*[º°ºo]?\s+de\s+(janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/gi, (m, d, mo) => (DAY_WORDS[+d] || d) + ' de ' + mo);
const NUM_WORDS = { primeiro: 'um', 1: 'um', 2: 'dois', 3: 'tres', 4: 'quatro', 5: 'cinco', 6: 'seis', 7: 'sete', 8: 'oito', 9: 'nove', 10: 'dez', 11: 'onze', 12: 'doze', 13: 'treze', 14: 'quatorze', 15: 'quinze', 16: 'dezesseis', 17: 'dezessete', 18: 'dezoito', 19: 'dezenove', 20: 'vinte', 21: 'vinte', 25: 'vinte', 30: 'trinta', 31: 'trinta', xv: 'quinze', ix: 'nove', xii: 'doze', vii: 'sete' };
const streetWords = s => wordsOf(s).trim().split(' ').filter(w => w && !STREET_STOP.has(w)).map(w => NUM_WORDS[w] || w);
function editDist(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
}
const wordLike = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && editDist(a, b) <= (Math.max(a.length, b.length) >= 8 ? 2 : 1));
function streetLike(typed, found) {
  const want = streetWords(typed), have = streetWords(found);
  return want.length > 0 && want.every(w => have.some(h => wordLike(w, h)));
}
/* Separa o que foi digitado: CEP, rua (com abreviações expandidas), número, resto (bairro/cidade) e UF no final. */
function normalizeManual(q) {
  let text = String(q).replace(/\s+/g, ' ').trim(), cep = '';
  const m = text.match(CEP_IN_TEXT);
  if (m) { cep = m[1].replace(/\D/g, '') + m[2]; text = text.replace(m[1] + (text.includes(m[1] + '-') ? '-' : '') + m[2], ' '); }
  text = text.replace(/\bCEP\b:?/ig, ' ').replace(/\s+/g, ' ').replace(/(\s*[,;]\s*)+/g, ', ').replace(/^[\s,;-]+|[\s,;-]+$/g, '');
  let segs = text.split(/\s*,\s*|\s+-\s+/).map(s => s.trim()).filter(Boolean), uf = '';
  const last = segs.length ? segs[segs.length - 1] : '';
  if (segs.length > 1 && UF[last.toUpperCase()]) { uf = last.toUpperCase(); segs.pop(); }
  else if (segs.length) {
    const mm = last.match(/^(.*\S)\s+([A-Za-z]{2})$/);
    if (mm && UF[mm[2].toUpperCase()] && (segs.length > 1 || /\d/.test(mm[1]))) { uf = mm[2].toUpperCase(); segs[segs.length - 1] = mm[1]; }
  }
  const sp = segs.length ? Clean.cleanStreet(segs[0]) : { street: '', number: '', tail: '' };
  let number = sp.number;
  let rest = [sp.tail, ...segs.slice(1)].map(s => (s || '').trim()).filter(Boolean);
  if (!number && rest.length && NUM_ONLY.test(rest[0])) { number = rest[0].match(NUM_ONLY)[1]; rest = rest.slice(1); }
  return { cep, street: sp.street, number, rest, uf };
}
async function manualSearch(q) {
  const n = normalizeManual(q);
  const info = n.cep.length === 8 ? (await lookupCep(n.cep)) || null : null;
  const md = mainDepot(), near = md ? { lat: md.lat, lng: md.lng } : null;
  const ufCode = n.uf || (info && info.uf) || '', ufName = UF[ufCode] || '';
  const street = n.street || (info && info.street) || '';
  const rest = n.rest.slice();
  if (info && info.city && !hasWords(q, info.city)) rest.push(info.city);
  if (ufCode) rest.push(ufCode);
  const context = [q, info && info.city, db.settings.suffix].filter(Boolean).join(' ');
  const cepPoint = info && info.lat != null ? { label: 'Posição do CEP ' + Clean.fmtCep(n.cep) + ' · ' + [info.street, info.bairro, info.city + '/' + info.uf].filter(Boolean).join(', '), lat: info.lat, lng: info.lng, approx: true, city: info.city, state: UF[info.uf] || '' } : null;
  if (!street) return cepPoint ? [cepPoint] : [];

  const text = [street + (n.number ? ', ' + n.number : ''), ...rest].join(', ');
  let osmError = null;
  /* As duas fontes ao mesmo tempo. O Photon recebe a rua sem o número (ele confunde número com CEP). */
  const [fromOsm, fromPhoton] = await Promise.all([
    searchChain(text, 5).then(x => x.results).catch(e => { osmError = e; console.error('Busca manual (OpenStreetMap) falhou: ' + e.message); return []; }),
    photon([datesInWords(street), ...rest].join(', '), 8, near).catch(e => { console.error('Busca manual (Photon) falhou: ' + e.message); return []; })
  ]);
  /* O rótulo traz rua, bairro e cidade: assim "Av X Palmital" (sem vírgula) ainda confere com "Av X" em Palmital. */
  /* Só é "número exato" se o número digitado aparece no resultado; senão o mapa achou só a rua. */
  const all = fromOsm.filter(r => streetLike(street, r.label)).map(r => ({ ...r, approx: r.approx || (!!n.number && !hasWords(r.label, n.number)) }))
    .concat(fromPhoton.filter(r => streetLike(street, r.label)).map(r => ({ ...r, approx: !!n.number && r.housenumber !== n.number })));
  const inCity = r => !!r.city && hasWords(context, r.city);
  const stateOk = r => !ufName || !r.state || norm(r.state) === norm(ufName);
  let good = all.filter(stateOk);
  if (info && info.city) good = good.filter(r => !r.city || norm(r.city) === norm(info.city));   // com CEP, a cidade do CEP manda
  /* Se algum resultado está numa cidade que foi digitada, os de outras cidades são ruas de mesmo nome em outro lugar. */
  else if (good.some(inCity)) good = good.filter(inCity);
  if (!good.length && cepPoint) good = [cepPoint];
  if (!good.length && osmError && !fromPhoton.length) throw osmError;
  /* Mesma cidade primeiro; entre cidades de mesmo nome, a mais perto do depósito; dentro do mesmo lugar, o número exato. */
  const zone = r => (near ? Math.round(hav(near, r) / 25) : 0);
  good.sort((a, b) => (inCity(b) - inCity(a)) || (zone(a) - zone(b)) || (a.approx - b.approx));
  const out = [];
  for (const r of good) if (!out.some(o => o.label === r.label || (hav(o, r) < 0.03 && o.approx === r.approx))) out.push(r);
  /* Digitou algo além da rua (bairro/cidade) e nada caiu numa cidade digitada: pode ser rua de mesmo nome em outro lugar. */
  const typedPlace = rest.length > 0 || streetWords(street).length > 3;
  const check = typedPlace && !(info && info.city) && !out.some(inCity);
  return out.slice(0, 5).map(r => ({ label: r.label, lat: r.lat, lng: r.lng, approx: !!r.approx, ...(check && r !== cepPoint ? { check: true } : {}) }));
}
async function geocodeAddress(addr, force) {
  const key = 'g2:' + withSuffix(addr).toLowerCase();
  if (!force && db.geocache[key] !== undefined) return db.geocache[key];
  const { results, approx } = await searchChain(addr, 1);
  const out = results.length ? { lat: results[0].lat, lng: results[0].lng, label: results[0].label, approx } : null;
  cacheSet(key, out);
  return out;
}
async function runGeo(id, force) {
  const d = db.deliveries.find(x => x.id === id);
  if (!d || d.geoStatus !== 'pendente') return;
  try {
    const r = await geocodeAddress(d.address, force);
    if (r) { Object.assign(d, { lat: r.lat, lng: r.lng, label: r.label, approx: r.approx, geoStatus: 'ok', geoError: '' }); }
    else { Object.assign(d, { geoStatus: 'falhou', geoError: 'Endereço não encontrado' }); }
  } catch (e) {
    console.error('Busca de endereço da entrega falhou: ' + e.message);
    Object.assign(d, { geoStatus: 'falhou', geoError: 'Serviço de busca indisponível. Tente de novo.' });
  }
  if (d.vehicleId && isOpen(d)) scheduleRoute(d.vehicleId, d.date);
  changed();
}

function applyClientGeo(c) {
  for (const d of db.deliveries) {
    if (d.clientId !== c.id || !isOpen(d) || d.geoStatus === 'ok') continue;
    if (c.geoStatus === 'ok') Object.assign(d, { lat: c.lat, lng: c.lng, label: c.label, approx: c.approx, geoStatus: 'ok', geoError: '' });
    else if (c.geoStatus === 'falhou') Object.assign(d, { geoStatus: 'falhou', geoError: c.geoError });
    if (d.vehicleId && d.geoStatus === 'ok') scheduleRoute(d.vehicleId, d.date);
  }
}
/* ----- localização de clientes: CEP, Google (opcional) e OpenStreetMap ----- */
const cepHeaders = { 'User-Agent': UA };
async function lookupCep(cep) {
  if (db.cepcache[cep] !== undefined) return db.cepcache[cep];
  let out;
  try {
    const r = await fetch(CEP_URL + '/' + cep, { headers: cepHeaders, signal: AbortSignal.timeout(12000) });
    if (r.ok) {
      const j = await r.json(), co = (j.location && j.location.coordinates) || {};
      const lat = Number(co.latitude), lng = Number(co.longitude);
      out = { city: j.city || '', uf: j.state || '', street: j.street || '', bairro: j.neighborhood || '', lat: validLat(lat) && validLng(lng) && lat !== 0 ? lat : null, lng: validLat(lat) && validLng(lng) && lat !== 0 ? lng : null };
    }
  } catch (e) { /* tenta o segundo serviço */ }
  if (!out) {
    try {
      const r = await fetch(VIACEP_URL + '/' + cep + '/json/', { headers: cepHeaders, signal: AbortSignal.timeout(12000) });
      if (r.ok) { const j = await r.json(); out = j.erro ? null : { city: j.localidade || '', uf: j.uf || '', street: j.logradouro || '', bairro: j.bairro || '', lat: null, lng: null }; }
      else if (r.status === 400 || r.status === 404) out = null;
      else return undefined;
    } catch (e) { return undefined; }
  }
  const keys = Object.keys(db.cepcache);
  if (keys.length > 6000) for (const k of keys.slice(0, 1000)) delete db.cepcache[k];
  db.cepcache[cep] = out || null;
  return out || null;
}
function pickBest(res, ctx) {
  let best = null, bs = -1;
  for (const r of res) {
    if (ctx.stateName && r.state && norm(r.state) !== norm(ctx.stateName)) continue;
    const pc = String(r.postcode || '').replace(/\D/g, '');
    /* Busca pela rua: se o CEP da planilha aponta para outra região (3 primeiros dígitos), é uma rua de mesmo nome em outro lugar. */
    if (ctx.strict && ctx.prefix && pc.length >= 3 && pc.slice(0, 3) !== ctx.prefix.slice(0, 3)) continue;
    let s = 1;
    if (ctx.prefix && pc.startsWith(ctx.prefix)) s += 4;
    if (ctx.city && r.city && norm(r.city) === norm(ctx.city)) s += 2;
    if (ctx.bairro && norm(r.label).includes(norm(ctx.bairro))) s += 3;
    if (s > bs) { bs = s; best = r; }
  }
  return best;
}
async function googleGeocode(address, components) {
  const u = new URL(GOOGLE_URL);
  u.searchParams.set('address', address); u.searchParams.set('components', components);
  u.searchParams.set('region', 'br'); u.searchParams.set('language', 'pt-BR'); u.searchParams.set('key', GOOGLE_KEY);
  const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('google http ' + r.status);
  const j = await r.json();
  if (j.status === 'ZERO_RESULTS') return null;
  if (j.status !== 'OK' || !j.results || !j.results[0]) throw new Error('google ' + j.status);
  const x = j.results[0], loc = x.geometry.location, comp = t => (x.address_components || []).find(a => a.types.includes(t));
  const city = (comp('locality') || comp('administrative_area_level_2') || {}).long_name || '';
  return { lat: loc.lat, lng: loc.lng, label: x.formatted_address, city, uf: (comp('administrative_area_level_1') || {}).short_name || '',
    approx: !!x.partial_match || !['ROOFTOP', 'RANGE_INTERPOLATED'].includes(x.geometry.location_type) };
}
/* Contador diário de consultas aos serviços com cota gratuita (zera à meia-noite e quando o app reinicia). */
const usage = { day: '', tomtom: 0, ors: 0 };
function useQuota(svc, limit) {
  const d = today();
  if (usage.day !== d) Object.assign(usage, { day: d, tomtom: 0, ors: 0 });
  if (usage[svc] >= limit) return false;
  usage[svc]++; return true;
}
let lastTomtom = 0;
async function tomtomGeocode(query) {
  const gap = TOMTOM_GAP_MS - (Date.now() - lastTomtom);
  if (gap > 0) await sleep(gap);
  lastTomtom = Date.now();
  const u = new URL(TOMTOM_URL + '/search/2/geocode/' + encodeURIComponent(query) + '.json');
  u.searchParams.set('key', TOMTOM_KEY); u.searchParams.set('countrySet', 'BR'); u.searchParams.set('language', 'pt-BR'); u.searchParams.set('limit', '5');
  const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (r.status === 401 || r.status === 403) throw new Error('tomtom chave ' + r.status);
  if (!r.ok) throw new Error('tomtom http ' + r.status);
  const j = await r.json();
  return (j.results || []).map(x => {
    const a = x.address || {}, pos = x.position || {};
    return { lat: Number(pos.lat), lng: Number(pos.lon), label: a.freeformAddress || query, type: x.type || '', city: a.municipality || '',
      uf: String(a.countrySubdivisionCode || '').replace(/^BR-/, '').toUpperCase(), state: a.countrySubdivisionName || a.countrySubdivision || '',
      postcode: String(a.extendedPostalCode || a.postalCode || ''), number: String(a.streetNumber || ''), score: Number((x.matchConfidence && x.matchConfidence.score) || 0) };
  }).filter(x => validLat(x.lat) && validLng(x.lng));
}
/* Só aceita endereço (não bairro, cidade ou ponto comercial) no estado, na cidade e na região de CEP certos. */
const TOMTOM_TYPES = ['Point Address', 'Address Range', 'Street', 'Cross Street'];
function pickTomtom(res, ctx) {
  let best = null, bs = -Infinity;
  for (const r of res) {
    if (!TOMTOM_TYPES.includes(r.type)) continue;
    const sameUf = r.uf === ctx.uf || r.state.toUpperCase() === ctx.uf || (ctx.stateName && norm(r.state) === norm(ctx.stateName));
    if (ctx.uf && (r.uf || r.state) && !sameUf) continue;
    if (ctx.city && r.city && norm(r.city) !== norm(ctx.city)) continue;
    const pc = r.postcode.replace(/\D/g, '');
    if (ctx.prefix && pc.length >= 3 && pc.slice(0, 3) !== ctx.prefix.slice(0, 3)) continue;
    let s = r.score + (r.type === 'Point Address' ? 3 : r.type === 'Address Range' ? 2 : 0);
    if (ctx.number && r.number === ctx.number) s += 2;
    if (ctx.prefix && pc.startsWith(ctx.prefix)) s += 1;
    if (s > bs) { bs = s; best = r; }
  }
  return best;
}
async function geocodeClient(c, opt = {}) {
  const cep = c.cep || '';
  const info = cep.length === 8 ? await lookupCep(cep) : null;
  const uf = c.uf || (info && info.uf) || Clean.ufFromCep(cep) || '';
  let city = c.city || (info && info.city) || '', stateName = Clean.UF_NAMES[uf] || '';
  if (!city && !uf) { const s = cityState(cleanSuffix(db.settings.suffix || '').split(',').map(x => x.trim()).filter(Boolean)); city = s.city; stateName = s.state; }
  const street = c.street || (info && info.street) || '', bairro = c.bairro || (info && info.bairro) || '', number = c.street ? c.number : '';
  const out = (g, approx, source) => ({ lat: g.lat, lng: g.lng, label: g.label || '', approx: approx || !number, city: g.city || city, uf: g.uf || uf, source });
  if (GOOGLE_KEY && !opt.tomtomOnly) {
    const comp = 'country:BR' + (cep.length === 8 ? '|postal_code:' + Clean.fmtCep(cep) : '');
    const tries = [];
    if (street || cep.length === 8) tries.push({ a: [street && (number ? street + ', ' + number : street), bairro, city, uf].filter(Boolean).join(', ') + ', Brasil', approx: false });
    if (street && number) tries.push({ a: [street, bairro, city, uf].filter(Boolean).join(', ') + ', Brasil', approx: true });
    for (const t of tries) { const g = await googleGeocode(t.a, comp); if (g) return out(g, t.approx || g.approx, 'google'); }
    return null;
  }
  /* TomTom: só o número exato da casa ("Point Address") conta como posição certa; o resto fica "aproximado" para revisar. */
  /* Relocalizar com o TomTom: não cai para o OpenStreetMap; sem resultado, o cliente fica como está. */
  if (opt.tomtomOnly) {
    if (!(street || cep.length === 8)) return null;
    if (!useQuota('tomtom', TOMTOM_DAILY)) throw new Error('cota');
  }
  if (TOMTOM_KEY && (street || cep.length === 8) && (opt.tomtomOnly || useQuota('tomtom', TOMTOM_DAILY))) {
    const q = [street && (number ? street + ', ' + number : street), bairro, city && (city + (uf ? ' - ' + uf : '')), cep.length === 8 ? Clean.fmtCep(cep) : '', 'Brasil'].filter(Boolean).join(', ');
    try {
      const best = pickTomtom(await tomtomGeocode(q), { uf, stateName, city, number, prefix: cep.length >= 5 ? cep.slice(0, 5) : '' });
      if (best) return out({ lat: best.lat, lng: best.lng, label: best.label, city: best.city, uf: best.uf }, !(best.type === 'Point Address' && (!number || best.number === number)), 'tomtom');
    } catch (e) {
      if (opt.tomtomOnly || /tomtom chave/.test(e.message)) throw e;
      console.error('TomTom falhou, usando o OpenStreetMap: ' + e.message);
    }
  }
  if (opt.tomtomOnly) return null;
  if (street) {
    const ctx = { stateName, city, bairro, strict: true, prefix: cep.length >= 5 ? cep.slice(0, 5) : '' };
    const tries = [];
    if (number && city) tries.push({ q: { street: number + ' ' + street, city, ...(stateName ? { state: stateName } : {}) }, approx: false });
    tries.push({ q: [street + (number ? ', ' + number : ''), bairro, city, stateName].filter(Boolean).join(', '), approx: false });
    if (number) tries.push({ q: [street, bairro, city, stateName].filter(Boolean).join(', '), approx: true });
    for (const t of tries) {
      const best = pickBest(await geoRequest(t.q, 5), ctx);
      if (best) return out(best, t.approx, 'osm');
    }
  }
  if (info && info.lat != null) return out({ lat: info.lat, lng: info.lng, label: 'Posição do CEP ' + Clean.fmtCep(cep), city: info.city, uf: info.uf }, true, 'cep');
  /* Rua nova ou sem cadastro no OpenStreetMap: usa uma posição aproximada (CEP, bairro ou cidade) em vez de falhar */
  const ctx2 = { stateName, city, prefix: cep.length >= 5 ? cep.slice(0, 5) : '' };
  const rough = [];
  if (cep.length === 8) rough.push({ q: { postalcode: Clean.fmtCep(cep), country: 'Brasil' }, why: 'CEP ' + Clean.fmtCep(cep) });
  if (bairro && city) rough.push({ q: [bairro, city, stateName].filter(Boolean).join(', '), why: 'bairro ' + bairro });
  if (city) rough.push({ q: [city, stateName].filter(Boolean).join(', '), why: 'centro de ' + city });
  for (const t of rough) {
    const best = pickBest(await geoRequest(t.q, 5), ctx2);
    if (best) { const o = out({ lat: best.lat, lng: best.lng, label: 'Posição aproximada (' + t.why + ')', city: best.city, uf }, true, 'aprox'); o.approx = true; return o; }
  }
  c.address = Clean.fmtAddress({ ...c, city: c.city || city, uf: c.uf || uf, bairro: c.bairro || bairro });
  return null;
}
async function runGeoClient(id) {
  const c = db.clients.find(x => x.id === id);
  if (!c || c.geoStatus !== 'pendente') return;
  try {
    const r = await geocodeClient(c);
    if (r) { Object.assign(c, { lat: r.lat, lng: r.lng, label: r.label, approx: r.approx, geoStatus: 'ok', geoError: '', geoSource: r.source, city: r.city || c.city, uf: r.uf || c.uf }); c.address = Clean.fmtAddress(c); }
    else Object.assign(c, { geoStatus: 'falhou', geoError: 'Endereço não encontrado no mapa' });
    c.geoTries = 0;
  } catch (e) {
    const tomtomDenied = /tomtom chave/.test(e.message);
    const keyDenied = (GOOGLE_KEY && /REQUEST_DENIED|google http 4/.test(e.message)) || tomtomDenied;
    console.error('Busca do cliente ' + (c.code || c.name) + ' falhou: ' + e.message);
    c.geoTries = (c.geoTries || 0) + 1;
    if (!keyDenied && c.geoTries < GEO_REQUEUE_TRIES) {
      /* Problema no serviço, não no endereço: continua pendente e tenta de novo mais tarde, sozinho. */
      const ms = GEO_REQUEUE_MS * c.geoTries;
      c.geoError = '';
      setTimeout(() => enqueueClientGeo(c.id), ms).unref();
      changed(); return;
    }
    c.geoTries = 0;
    Object.assign(c, { geoStatus: 'falhou', geoError: tomtomDenied ? 'Chave do TomTom recusada. Confira a variável TOMTOM_API_KEY.' : keyDenied ? 'Chave do Google recusada. Confira a chave e se a Geocoding API está ativada.' : 'Serviço de busca indisponível. Tente de novo.' });
  }
  applyClientGeo(c); changed();
}
function resumePending() {
  /* Clientes que falharam por problema no serviço (não no endereço) voltam para a fila. */
  for (const c of db.clients) if (c.geoStatus === 'falhou' && /^Serviço de busca indisponível/.test(c.geoError || '')) Object.assign(c, { geoStatus: 'pendente', geoError: '', geoTries: 0 });
  db.clients.filter(c => c.geoStatus === 'pendente').forEach(c => enqueueClientGeo(c.id));
  db.deliveries.filter(d => d.geoStatus === 'pendente' && !d.clientId).forEach(d => runGeo(d.id));
}
const clientQ = []; let clientBusy = false;
function enqueueClientGeo(id) { if (!clientQ.includes(id)) clientQ.push(id); pumpClients(); }
async function pumpClients() {
  if (clientBusy) return;
  clientBusy = true;
  try { while (clientQ.length) await runGeoClient(clientQ.shift()); } finally { clientBusy = false; }
}
function clientFields(row) {
  const rawStreet = str(row.street !== undefined ? row.street : row.address, 200), sp = Clean.cleanStreet(rawStreet), uf = str(row.uf, 2).toUpperCase();
  return {
    code: str(row.code, 40), name: Clean.cleanName(str(row.client, 160)) || 'Sem nome', street: sp.street, number: sp.number,
    bairro: Clean.titleCase(str(row.bairro, 80) || sp.tail).slice(0, 80), cep: Clean.cleanCep(row.cep), city: Clean.titleCase(str(row.city, 80)),
    uf: Clean.UF_NAMES[uf] ? uf : '', notes: str(row.notes, 300), phone: str(row.phone, 60).replace(/[^\d()+\-\s/,;]/g, '').replace(/\s+/g, ' ').trim(), raw: rawStreet
  };
}
const clientSig = f => [f.street, f.number, f.bairro, f.cep, f.city, f.uf].join('|');
const clientUsable = f => !!f.street || f.cep.length === 8;
/* Entrega aberta do cliente num dia (um cliente não entra duas vezes no mesmo dia). */
const openForClient = (clientId, day) => db.deliveries.find(d => d.clientId === clientId && d.date === day && isOpen(d));
function addClientDelivery(c, now, day) {
  if (openForClient(c.id, day)) return null;
  const d = newDelivery({ client: c.name, address: c.address, notes: c.notes, date: day }, now + db.deliveries.length);
  Object.assign(d, { clientId: c.id, code: c.code || '' });
  if (c.geoStatus === 'ok') Object.assign(d, { lat: c.lat, lng: c.lng, label: c.label, approx: c.approx, geoStatus: 'ok', geoError: '' });
  else if (c.geoStatus === 'falhou') Object.assign(d, { geoStatus: 'falhou', geoError: c.geoError });
  else d.geoStatus = 'pendente';
  db.deliveries.push(d);
  return d;
}

/* ---------------- rotas pelas ruas ---------------- */
async function osrmRoute(points) {
  const coords = points.map(p => p.lng + ',' + p.lat).join(';');
  const r = await fetch(OSRM_URL + '/route/v1/driving/' + coords + '?overview=full&geometries=geojson&steps=false',
    { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('osrm ' + r.status);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new Error('rota indisponível');
  const rt = j.routes[0];
  return {
    distanceM: rt.distance, durationS: rt.duration,
    geometry: rt.geometry.coordinates.map(([lng, lat]) => [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5]),
    legs: rt.legs.map(l => ({ distanceM: l.distance, durationS: l.duration }))
  };
}

/* ---------------- trajeto encaixado nas ruas ----------------
   O rastreador manda um ponto a cada 30 s ou mais; ligar os pontos em linha reta corta curvas e passa fora da pista.
   O serviço "match" do OSRM encaixa cada ponto na rua e devolve o caminho pela rua entre um ponto e o seguinte.
   Resultado por ponto i (andando): [lat, lng] na rua e o caminho desde o ponto i-1. Guardado em memória por placa e dia. */
let matchMax = Math.max(3, Number(process.env.OSRM_MATCH_MAX) || 10);   // o servidor público do OSRM aceita no máximo uns 10 pontos por pedido
const snapCache = new Map();   // placa|dia -> { n: pontos já encaixados, snap: Map(índice -> { at, path }) }
const snapJobs = new Map();
function cleanTrack(points) {
  const out = [];
  for (const p of points) { const q = out[out.length - 1]; if (!q || p[0] > q[0] || (p[0] === q[0] && (p[1] !== q[1] || p[2] !== q[2]))) out.push(p); }
  return out;
}
async function osrmMatch(pts) {
  const coords = pts.map(p => p[2] + ',' + p[1]).join(';');
  const q = 'timestamps=' + pts.map(p => Math.floor(p[0] / 1000)).join(';') + '&radiuses=' + pts.map(() => 35).join(';') + '&geometries=geojson&overview=false&steps=true&gaps=ignore';
  const r = await fetch(OSRM_URL + '/match/v1/driving/' + coords + '?' + q, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  let j = null; try { j = await r.json(); } catch (e) { /* sem corpo */ }
  if (j && j.code === 'NoMatch') return null;          // o OSRM responde 400 quando não acha a rua
  if (j && j.code === 'TooBig') return 'grande';
  if (!r.ok || !j || j.code !== 'Ok') throw new Error('osrm match ' + r.status + (j && j.code ? ' ' + j.code : ''));
  return j;
}
/* Trechos em movimento: pontos seguidos com velocidade, até 10 min entre um e outro. */
function movingRuns(pts) {
  const runs = []; let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const moving = (a[3] > 0 || b[3] > 0) && b[0] - a[0] <= 600000 && hav({ lat: a[1], lng: a[2] }, { lat: b[1], lng: b[2] }) > 0.02;
    if (!moving) { cur = null; continue; }
    if (!cur) { cur = [i - 1]; runs.push(cur); }
    cur.push(i);
  }
  return runs;
}
function applyMatch(pts, win, j, snap) {
  const tp = j.tracepoints;
  win.forEach((i, k) => {
    const t = tp[k];
    if (!t) return;
    const e = snap.get(i) || {};
    e.at = [Math.round(t.location[1] * 1e6) / 1e6, Math.round(t.location[0] * 1e6) / 1e6];
    snap.set(i, e);
    const prev = k ? tp[k - 1] : null;
    if (!prev || prev.matchings_index !== t.matchings_index || t.waypoint_index !== prev.waypoint_index + 1) return;
    const leg = j.matchings[t.matchings_index].legs[prev.waypoint_index];
    if (!leg) return;
    const path = [];
    for (const st of leg.steps || []) for (const [lng, lat] of st.geometry.coordinates) {
      const ll = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6], l = path[path.length - 1];
      if (!l || l[0] !== ll[0] || l[1] !== ll[1]) path.push(ll);
    }
    /* Volta grande demais para o tempo entre os pontos: o encaixe errou, fica a linha reta. */
    const a = pts[win[k - 1]], b = pts[i], straight = hav({ lat: a[1], lng: a[2] }, { lat: b[1], lng: b[2] });
    const kmh = leg.distance / 1000 / Math.max(1 / 3600, (b[0] - a[0]) / 3600000);
    if (path.length >= 2 && leg.distance / 1000 <= straight * 2.5 + 0.3 && kmh < 160) e.path = path;
  });
}
/* Encaixa os pontos que faltam, em pedidos pequenos e um de cada vez. Continua mesmo depois que a página já recebeu a resposta. */
function snapJob(key, pts) {
  let st = snapCache.get(key);
  if (!st || st.n > pts.length) { st = { n: 0, snap: new Map() }; snapCache.set(key, st); if (snapCache.size > 40) snapCache.delete(snapCache.keys().next().value); }
  if (st.n >= pts.length) return Promise.resolve(st);
  if (snapJobs.has(key)) return snapJobs.get(key);
  const job = (async () => {
    const from = Math.max(0, st.n - 3), deadline = Date.now() + 180000;
    for (const run of movingRuns(pts)) {
      if (run[run.length - 1] < from) continue;
      const idx = run.filter(i => i >= from - 1)
        .filter((i, k, w) => !k || Math.floor(pts[i][0] / 1000) > Math.floor(pts[w[k - 1]][0] / 1000));   // horários sempre crescentes
      let s = 0, size = matchMax;
      while (s < idx.length - 1) {
        if (Date.now() > deadline) return st;
        const win = idx.slice(s, s + Math.min(size, matchMax));
        let j;
        try { j = await osrmMatch(win.map(i => pts[i])); } catch (e) { console.error('Trajeto nas ruas: ' + e.message); return st; }
        if (j === 'grande') { if (matchMax <= 3) { s += win.length - 1; continue; } matchMax = Math.max(3, Math.min(matchMax, win.length) - 2); continue; }
        /* Sem rua para o trecho todo: tenta em pedaços menores, para perder só o ponto ruim. */
        if (j === null && win.length > 2) { size = Math.max(2, Math.floor(win.length / 2)); continue; }
        if (j) applyMatch(pts, win, j, st.snap);
        st.n = Math.max(st.n, win[win.length - 1]);
        s += win.length - 1;
        if (j) size = matchMax;
      }
    }
    st.n = pts.length;
    return st;
  })().finally(() => snapJobs.delete(key));
  snapJobs.set(key, job);
  return job;
}

/* ---------------- roteirização ---------------- */
function hav(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(s));
}
const dist = (a, b) => hav(a, b) * DETOUR;
function pathKm(start, order, depot) { let km = 0, c = start; for (const s of order) { km += dist(c, s); c = s; } return km + dist(c, depot); }
function pathCost(start, order, depot) {
  let cost = pathKm(start, order, depot);
  order.forEach((s, i) => { if (s.priority === 'alta') cost += PRIO_PEN * i; });
  return cost;
}
function buildOrder(start, stops, depot) {
  const left = stops.slice(), order = []; let cur = start;
  while (left.length) {
    let bi = 0, bv = Infinity;
    left.forEach((s, i) => { const v = dist(cur, s) - (s.priority === 'alta' ? PRIO_BONUS : 0); if (v < bv) { bv = v; bi = i; } });
    const s = left.splice(bi, 1)[0]; order.push(s); cur = s;
  }
  if (order.length <= 150) {
    let improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (let i = 0; i < order.length - 1; i++) for (let j = i + 1; j < order.length; j++) {
        const cand = order.slice(0, i).concat(order.slice(i, j + 1).reverse(), order.slice(j + 1));
        if (pathCost(start, cand, depot) < pathCost(start, order, depot) - 1e-9) { order.splice(0, order.length, ...cand); improved = true; }
      }
    }
  }
  return order;
}
function plan(depot, vehs, stops, day) {
  const k = vehs.length, n = stops.length;
  const starts = vehs.map(v => (v.status === 'em_rota' && roadPos(v, day)) || depot);
  const cosLat = Math.cos(depot.lat * Math.PI / 180);
  const ang = s => Math.atan2(s.lat - depot.lat, (s.lng - depot.lng) * cosLat);
  const sorted = stops.slice().sort((a, b) => ang(a) - ang(b));
  const maxRot = Math.min(n, 60);
  let best = null;
  for (let r = 0; r < maxRot; r++) {
    const rot = sorted.slice(r).concat(sorted.slice(0, r)), groups = []; let idx = 0;
    for (let g = 0; g < k; g++) { const size = Math.floor(n / k) + (g < n % k ? 1 : 0); groups.push(rot.slice(idx, idx + size)); idx += size; }
    const free = vehs.map((_, i) => i), assign = new Array(k);
    const gs = groups.map(g => ({ g, c: g.length ? { lat: g.reduce((s, d) => s + d.lat, 0) / g.length, lng: g.reduce((s, d) => s + d.lng, 0) / g.length } : depot }));
    for (const o of gs.sort((a, b) => b.g.length - a.g.length)) {
      let bi = -1, bv = Infinity;
      for (const i of free) { const dv = hav(starts[i], o.c); if (dv < bv) { bv = dv; bi = i; } }
      free.splice(free.indexOf(bi), 1); assign[bi] = o.g;
    }
    let cost = 0, km = 0;
    const orders = assign.map((g, i) => { const o = buildOrder(starts[i], g, depot); if (o.length) { cost += pathCost(starts[i], o, depot); km += pathKm(starts[i], o, depot); } return o; });
    if (!best || cost < best.cost) best = { cost, km, orders, starts };
  }
  return best || { cost: 0, km: 0, orders: vehs.map(() => []), starts };
}
/* deps[i]: depósito de onde sai o veículo i. */
function baselineKm(deps, stops) {
  const groups = deps.map(() => []);
  stops.slice().sort((a, b) => a.createdAt - b.createdAt).forEach((s, i) => groups[i % deps.length].push(s));
  return groups.reduce((t, g, i) => t + (g.length ? pathKm(deps[i], g, deps[i]) : 0), 0);
}
/* Vários depósitos no mesmo dia: cada parada vai para o depósito mais perto, respeitando a parte de cada um
   (proporcional ao número de veículos que saem dele). Depois cada depósito é roteirizado como antes. */
function planMulti(deps, vehs, stops, day) {
  const ids = [...new Set(deps.map(d => d.id))];
  if (ids.length === 1) return plan(deps[0], vehs, stops, day);
  const n = stops.length, k = vehs.length;
  const groups = ids.map(id => { const idx = deps.map((d, i) => (d.id === id ? i : -1)).filter(i => i >= 0); return { depot: deps[idx[0]], idx, cap: Math.ceil(n * idx.length / k), stops: [] }; });
  /* Primeiro as paradas em que a escolha do depósito faz mais diferença. */
  const ranked = stops.map(s => {
    const ds = groups.map((g, gi) => ({ gi, km: hav(s, g.depot) })).sort((a, b) => a.km - b.km);
    return { s, ds, regret: ds[1].km - ds[0].km };
  }).sort((a, b) => b.regret - a.regret);
  for (const r of ranked) { const g = groups[r.ds.find(x => groups[x.gi].stops.length < groups[x.gi].cap).gi]; g.stops.push(r.s); }
  const out = { cost: 0, km: 0, orders: vehs.map(() => []), starts: new Array(k) };
  for (const g of groups) {
    const r = plan(g.depot, g.idx.map(i => vehs[i]), g.stops, day);
    g.idx.forEach((vi, j) => { out.orders[vi] = r.orders[j]; out.starts[vi] = r.starts[j]; });
    out.cost += r.cost; out.km += r.km;
  }
  return out;
}
/* OpenRouteService (VROOM): divide as entregas entre os veículos e ordena pelas ruas de verdade.
   Cada veículo leva no máximo a sua parte das entregas, para a divisão continuar equilibrada como no cálculo local. */
async function orsPlan(deps, vehs, stops, starts) {
  if (!useQuota('ors', ORS_DAILY)) throw new Error('limite diário de otimizações atingido');
  const cap = Math.ceil(stops.length / vehs.length);
  const body = {
    jobs: stops.map((s, i) => ({ id: i + 1, location: [s.lng, s.lat], service: SERVICE_MIN * 60, delivery: [1] })),
    vehicles: vehs.map((v, i) => ({ id: i + 1, profile: 'driving-car', start: [starts[i].lng, starts[i].lat], end: [deps[i].lng, deps[i].lat], capacity: [cap] }))
  };
  const r = await fetch(ORS_URL + '/optimization', { method: 'POST', headers: { Authorization: ORS_KEY, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  if (r.status === 401 || r.status === 403) throw new Error('chave recusada (' + r.status + '). Confira a variável ORS_API_KEY');
  if (!r.ok) throw new Error('http ' + r.status);
  const j = await r.json();
  if (j.code !== 0 || !Array.isArray(j.routes)) throw new Error('resposta ' + j.code);
  const orders = vehs.map(() => []), seen = new Set();
  for (const rt of j.routes) {
    const o = orders[rt.vehicle - 1]; if (!o) continue;
    for (const st of rt.steps || []) if (st.type === 'job' && stops[st.job - 1] && !seen.has(st.job)) { seen.add(st.job); o.push(stops[st.job - 1]); }
  }
  if (seen.size !== stops.length) throw new Error((stops.length - seen.size) + ' entregas ficaram sem veículo');
  /* O OpenRouteService não conhece a prioridade: o veículo com parada de prioridade alta é reordenado pelo cálculo local. */
  const final = orders.map((o, i) => (o.some(s => s.priority === 'alta') ? buildOrder(starts[i], o, deps[i]) : o));
  let cost = 0, km = 0;
  final.forEach((o, i) => { if (o.length) { cost += pathCost(starts[i], o, deps[i]); km += pathKm(starts[i], o, deps[i]); } });
  return { cost, km, orders: final, starts };
}
let optimizing = false;
/* Roteiriza as entregas de um dia. Entregas em andamento ficam com o veículo que já está nelas. */
async function optimize(day) {
  if (!db.depots.length) throw new HttpError(400, 'Cadastre o depósito na aba Frota.');
  /* Veículos cuja rota do dia foi montada pelo próprio motorista ficam de fora: a ordem dele é respeitada. */
  /* Os que têm cargas planejadas (aba Planejar) também. */
  const own = driverOwned(day);
  for (const d of db.deliveries) if (d.trip && d.date === day && isOpen(d) && d.vehicleId) own.add(d.vehicleId);
  const vs = db.vehicles.filter(v => v.active && !own.has(v.id));
  const movable = d => d.date === day && d.status === 'pendente' && !(d.vehicleId && own.has(d.vehicleId));
  const ps = db.deliveries.filter(d => movable(d) && d.geoStatus === 'ok');
  if (!vs.length) throw new HttpError(400, own.size ? 'Todos os veículos ativos estão com a rota montada pelo motorista ou com cargas planejadas, que já estão na melhor ordem.' : 'Cadastre e ative ao menos um veículo.');
  if (!ps.length) throw new HttpError(400, 'Não há entregas pendentes com endereço localizado em ' + fmtDay(day) + '.');
  if (optimizing) throw new HttpError(409, 'Já existe uma otimização em andamento.');
  optimizing = true;
  try {
    /* Cada veículo sai do depósito escolhido para a carga do dia (ou do padrão dele) e volta para lá. */
    const deps = vs.map(v => depotFor(v.id, day)), base = baselineKm(deps, ps);
    let best = planMulti(deps, vs, ps, day), engine = 'local', engineError = '';
    if (ORS_KEY) {
      try { best = await orsPlan(deps, vs, ps, best.starts); engine = 'ors'; }
      catch (e) { engineError = e.message; console.error('Otimização pelo OpenRouteService falhou, usando o cálculo local: ' + e.message); }
    }
    for (const d of db.deliveries) if (movable(d)) { d.vehicleId = null; d.order = 0; d.etaMin = null; d.legKm = null; d.byDriver = false; }
    for (const d of db.deliveries) if (d.date === day && d.status === 'em_andamento' && vs.some(v => v.id === d.vehicleId)) d.order = 0; // fica em primeiro
    for (const k of Object.keys(db.routes)) { const [vid, kd] = k.split('@'); if (kd === day && !own.has(vid)) delete db.routes[k]; }
    let roadKm = 0, roadFailed = 0;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i], order = best.orders[i], depot = deps[i];
      order.forEach((d, j) => { d.vehicleId = v.id; d.order = j + 1; });
      renumber(v.id, day);
      /* Com uma entrega em andamento, a rota é traçada a partir dela, na ordem nova. */
      if (db.deliveries.some(d => d.vehicleId === v.id && d.date === day && d.status === 'em_andamento')) { scheduleRoute(v.id, day); continue; }
      if (!order.length) continue;
      const start = best.starts[i];
      try {
        const rt = await osrmRoute([start, ...order, depot]);
        let cum = 0;
        order.forEach((d, j) => { cum += rt.legs[j].durationS / 60; d.etaMin = Math.round(cum); d.legKm = rt.legs[j].distanceM / 1000; cum += SERVICE_MIN; });
        db.routes[routeKey(v.id, day)] = { geometry: rt.geometry, distanceM: rt.distanceM, durationS: rt.durationS + order.length * SERVICE_MIN * 60 };
        roadKm += rt.distanceM / 1000;
      } catch (e) {
        roadFailed++;
        let cum = 0, cur = start;
        order.forEach(d => { const km = dist(cur, d); cum += km / SPEED_KMH * 60; d.etaMin = Math.round(cum); d.legKm = km; cum += SERVICE_MIN; cur = d; });
        db.routes[routeKey(v.id, day)] = { geometry: [[start.lat, start.lng], ...order.map(d => [d.lat, d.lng]), [depot.lat, depot.lng]], distanceM: pathKm(start, order, depot) * 1000, durationS: cum * 60, straight: true };
      }
    }
    db.summary = { date: day, baselineKm: base, optimizedKm: best.km, roadKm: roadFailed ? null : roadKm, roadFailed, stops: ps.length, vehicles: vs.length, depots: new Set(deps.map(d => d.id)).size, engine, engineError, at: Date.now() };
    changed();
    broadcast('routes', { at: Date.now(), date: day });
    return db.summary;
  } finally { optimizing = false; }
}

/* ---------------- rota montada pelo motorista ---------------- */
/* Veículos com paradas abertas do dia lançadas ou reordenadas pelo motorista: a otimização automática não mexe neles. */
function driverOwned(day) {
  const s = new Set();
  for (const d of db.deliveries) if (d.byDriver && d.date === day && isOpen(d) && d.vehicleId) s.add(d.vehicleId);
  return s;
}
/* Numera as paradas do veículo no dia: concluídas primeiro (na ordem em que estavam), depois as abertas. */
function renumber(vid, day) {
  db.deliveries.filter(d => d.vehicleId === vid && d.date === day)
    .sort((a, b) => (isOpen(a) === isOpen(b) ? 0 : isOpen(a) ? 1 : -1) || tripOf(a) - tripOf(b) || a.order - b.order)
    .forEach((d, i) => { d.order = i + 1; });
}
/* O painel inclui (ou move) uma entrega na rota de um veículo, no fim das paradas abertas do dia da entrega.
   Se a rota foi montada pelo motorista, a parada passa a fazer parte dela. */
function assignToVehicle(d, vid) {
  const old = d.vehicleId && db.vehicles.some(v => v.id === d.vehicleId) ? d.vehicleId : null;
  if (!vid) {
    Object.assign(d, { vehicleId: null, order: 0, etaMin: null, legKm: null, byDriver: false, trip: 0 });
    if (old) { renumber(old, d.date); scheduleRoute(old, d.date); }
    return;
  }
  if (!db.vehicles.some(v => v.id === vid)) throw new HttpError(400, 'Veículo não encontrado.');
  if (old === vid) return;
  if (!isOpen(d)) throw new HttpError(400, 'Esta entrega já foi concluída.');
  const last = db.deliveries.filter(x => x.vehicleId === vid && x.date === d.date && x !== d).reduce((t, x) => Math.max(t, x.order || 0), 0);
  const own = driverOwned(d.date).has(vid);
  Object.assign(d, { trip: lastTrip(vid, d.date), vehicleId: vid, order: last + 1, etaMin: null, legKm: null, byDriver: own });
  renumber(vid, d.date); scheduleRoute(vid, d.date);
  if (old) { renumber(old, d.date); scheduleRoute(old, d.date); }
}
/* A próxima parada é de uma viagem nova e o veículo ainda não passou no depósito depois da última entrega? */
function mustReload(v, next, day) {
  if (next.status === 'em_andamento') return false;
  const closed = db.deliveries.filter(d => d.vehicleId === v.id && d.date === day && !isOpen(d) && (d.deliveredAt || d.failedAt));
  if (!closed.length || closed.some(d => tripOf(d) >= tripOf(next))) return false;
  return !(v.depotAt && v.depotAt > Math.max(...closed.map(d => d.deliveredAt || d.failedAt)));
}
const routeTimers = new Map(), routeBusy = new Set();
function scheduleRoute(vid, day) {
  const k = routeKey(vid, day);
  clearTimeout(routeTimers.get(k));
  routeTimers.set(k, setTimeout(() => { routeTimers.delete(k); routeVehicle(vid, day).catch(e => console.error('Rota do veículo: ' + e.message)); }, 300));
}
/* Traça pelas ruas a rota do veículo no dia, na ordem atual das paradas abertas. */
async function routeVehicle(vid, day) {
  const k = routeKey(vid, day);
  if (routeBusy.has(k)) { scheduleRoute(vid, day); return; }
  const v = db.vehicles.find(x => x.id === vid);
  if (!v) return;
  routeBusy.add(k);
  try {
    const order = db.deliveries.filter(d => d.vehicleId === vid && d.date === day && isOpen(d) && d.geoStatus === 'ok').sort((a, b) => tripOf(a) - tripOf(b) || a.order - b.order);
    if (!order.length) { delete db.routes[k]; changed(); broadcast('routes', { at: Date.now(), date: day }); return; }
    /* O GPS só vale como ponto de partida na rota de hoje. */
    const dp = depotFor(vid, day);
    const start = roadPos(v, day) || dp || order[0];
    const end = dp || order[order.length - 1];
    /* Entre uma viagem e outra, o veículo volta ao depósito para carregar. */
    const seq = [];
    order.forEach((d, i) => { if (dp && (i ? tripOf(d) !== tripOf(order[i - 1]) : mustReload(v, d, day))) seq.push({ at: dp }); seq.push({ at: d, d }); });
    const pts = [start, ...seq.map(x => x.at), end], extraS = seq.reduce((t, x) => t + (x.d ? SERVICE_MIN : LOAD_MIN) * 60, 0);
    const walk = legs => { let cum = 0, km = 0; seq.forEach((x, j) => { cum += legs[j].min; km += legs[j].km; if (x.d) { x.d.etaMin = Math.round(cum); x.d.legKm = km; km = 0; cum += SERVICE_MIN; } else cum += LOAD_MIN; }); };
    try {
      const rt = await osrmRoute(pts);
      walk(rt.legs.map(l => ({ min: l.durationS / 60, km: l.distanceM / 1000 })));
      db.routes[k] = { geometry: rt.geometry, distanceM: rt.distanceM, durationS: rt.durationS + extraS, byDriver: true };
    } catch (e) {
      const legs = pts.slice(1).map((x, i) => { const km = dist(pts[i], x); return { km, min: km / SPEED_KMH * 60 }; });
      walk(legs);
      db.routes[k] = { geometry: pts.map(x => [x.lat, x.lng]), distanceM: legs.reduce((t, l) => t + l.km, 0) * 1000, durationS: legs.reduce((t, l) => t + l.min, 0) * 60 + extraS, straight: true, byDriver: true };
    }
    changed(); broadcast('routes', { at: Date.now(), date: day });
  } finally { routeBusy.delete(k); }
}

/* ---------------- posição dos veículos: rastreador A3 e celular ---------------- */
/* Cada veículo guarda a última posição de cada fonte (v.tracker e v.phone); v.lat/lng/updatedAt é a que vale.
   O rastreador manda enquanto estiver com sinal; o celular é a reserva. */
const trk = { on: !!A3_TOKEN, ok: false, error: '', at: 0 };
const parked = t => t.speed === 0 && t.ignition !== true;
const trackerGood = t => !!t && Date.now() - t.seen < TRK_MOVING_MS && Date.now() - t.at < (parked(t) ? TRK_PARKED_MS : TRK_MOVING_MS);
function pickPosition(v) {
  const t = v.tracker, p = v.phone;
  const useTracker = t && (trackerGood(t) || !p || t.at >= p.at), src = useTracker ? t : p;
  if (!src) { Object.assign(v, { lat: null, lng: null, acc: null, updatedAt: null, posSource: '' }); return; }
  Object.assign(v, { lat: src.lat, lng: src.lng, acc: src.acc == null ? null : src.acc, updatedAt: src.at, posSource: useTracker ? 'rastreador' : 'celular' });
}
/* Posição de onde a rota de hoje continua, ou null para sair do depósito.
   O rastreador informa a posição 24 h por dia (inclusive com o carro parado em casa antes de carregar), então ele só
   vale depois que o veículo saiu do depósito hoje ou que já há entrega iniciada ou registrada no dia. */
function roadPos(v, day) {
  if (day !== today() || !v.updatedAt || !validLat(num(v.lat)) || !validLng(num(v.lng))) return null;
  if (v.posSource === 'rastreador') {
    if (!trackerGood(v.tracker)) return null;
    if (v.outDay !== day && !db.deliveries.some(d => d.vehicleId === v.id && d.date === day && (d.status === 'em_andamento' || d.status === 'entregue' || (d.status === 'nao_entregue' && d.failReason !== RESCHEDULED)))) return null;
  } else if (Date.now() - v.updatedAt > 30 * 60000) return null;
  return { lat: v.lat, lng: v.lng };
}
/* Onde o motorista está ao tocar "Entreguei": o celular, se recente e preciso; senão o rastreador, com o veículo parado. */
function deliveryFix(v) {
  const now = Date.now(), p = v.phone, t = v.tracker;
  if (p && now - p.at <= FIX_MAX_AGE_MS && (p.acc == null || p.acc <= FIX_MAX_ACC_M)) return { lat: p.lat, lng: p.lng };
  if (t && now - t.at <= FIX_MAX_AGE_MS && t.speed === 0) return { lat: t.lat, lng: t.lng };
  return null;
}
let lastTrackers = null;
/* ---------------- alertas ---------------- */
const wppCfg = () => (db.whatsapp = Alerts.cleanConfig(null, db.whatsapp));
function dispatch(list, quiet) {
  if (!list.length) return;
  const cfg = wppCfg();
  for (const a of list) {
    let sent = 0;
    /* Cerca com "Só fora do horário" é justamente para a noite: passa pelo horário de silêncio. */
    const hush = quiet && !a.urgent;
    if (!hush) for (const r of cfg.recipients) if (wpp.send(r.phone, a.text)) sent++;
    const v = db.vehicles.find(x => x.id === a.vehicleId);
    (db.alertLog = db.alertLog || []).unshift({ at: a.at, kind: a.kind, vehicle: v ? v.name : '', detail: a.detail, status: hush ? 'silencio' : sent ? 'enviado' : 'sem_destino' });
  }
  db.alertLog.length = Math.min(db.alertLog.length, 100);
  persist();
}
function alertPosition(v, rec) {
  try {
    const cfg = wppCfg(), t = today(), now = Date.now(), quiet = Alerts.inQuiet(cfg, now);
    const dels = db.deliveries.filter(d => d.vehicleId === v.id && d.date === t);
    dispatch(alerts.onPosition(cfg, v, rec, { depots: db.depots, deliveries: dels, fences: db.fences }, now, quiet), quiet);
  } catch (e) { console.error('Alertas: ' + e.message); }
}
setInterval(() => {
  try {
    if (!A3_TOKEN) return;
    const t = today();
    const list = db.vehicles.filter(v => v.active !== false && A3.plateKey(v.plate) && v.tracker && Date.now() - v.tracker.at < 3 * 3600000)
      .map(v => ({ vehicle: v, departed: v.outDay === t, shift: shiftOf(v.id, t), deliveries: db.deliveries.filter(d => d.vehicleId === v.id && d.date === t && d.order > 0).length }));
    const cfg = wppCfg(), now = Date.now();
    if (!Alerts.inQuiet(cfg, now)) dispatch(alerts.onMinute(cfg, list, now), false);   // "não saiu" espera o silêncio acabar
  } catch (e) { console.error('Alertas: ' + e.message); }
}, 60000).unref();
async function whatsappApi(req, res, p, m) {
  if (p === '/api/whatsapp' && m === 'GET') {
    const st = wpp.status();
    let qr = '';
    if (st.qr) qr = await (await import('qrcode')).default.toDataURL(st.qr, { margin: 1, width: 320 });
    return json(res, 200, { status: st.status, me: st.me, since: st.since, error: st.error, pending: st.pending, qr, config: wppCfg(), log: (db.alertLog || []).slice(0, 30), vehicles: db.vehicles.filter(v => v.active !== false).map(v => ({ id: v.id, name: v.name, plate: v.plate, kind: v.kind || 'van' })) });
  }
  if (p === '/api/whatsapp/connect' && m === 'POST') { wpp.start().catch(e => console.error('WhatsApp: ' + e.message)); return json(res, 200, { ok: true }); }
  if (p === '/api/whatsapp/logout' && m === 'POST') { await wpp.logout(); return json(res, 200, { ok: true }); }
  if (p === '/api/whatsapp/config' && m === 'PUT') {
    const b = await readBody(req, 8000);
    if (b.recipients !== undefined) {
      if (!Array.isArray(b.recipients) || b.recipients.length > 10) throw new HttpError(400, 'Até 10 pessoas na lista.');
      b.recipients = b.recipients.map(r => ({ name: str(r && r.name, 40), phone: WhatsApp.normPhone(r && r.phone) }));
      if (b.recipients.some(r => !r.phone)) throw new HttpError(400, 'Número inválido. Use DDD e número, ex.: (18) 99999-9999.');
      if (new Set(b.recipients.map(r => r.phone)).size !== b.recipients.length) throw new HttpError(400, 'Esse número já está na lista.');
    }
    db.whatsapp = Alerts.cleanConfig(b, wppCfg());
    persist();
    return json(res, 200, db.whatsapp);
  }
  if (p === '/api/whatsapp/simulate' && m === 'POST') {
    const cfg = wppCfg();
    if (wpp.status().status !== 'conectado') throw new HttpError(400, 'Conecte o número antes de simular.');
    if (!cfg.recipients.length) throw new HttpError(400, 'Adicione pelo menos uma pessoa na lista.');
    const t = today();
    const list = db.vehicles.filter(v => v.active !== false && v.tracker)
      .map(v => ({ vehicle: v, rec: v.tracker, deliveries: db.deliveries.filter(d => d.vehicleId === v.id && d.date === t && d.order > 0).length }));
    const sim = Alerts.simulate(cfg, list, Date.now());
    if (!sim.length) throw new HttpError(400, 'Nenhum veículo com posição do rastreador agora.');
    /* Simulação é pedida na hora: vai mesmo no horário de silêncio. */
    for (const a of sim) {
      for (const r of cfg.recipients) wpp.send(r.phone, a.text);
      const v = db.vehicles.find(x => x.id === a.vehicleId);
      (db.alertLog = db.alertLog || []).unshift({ at: a.at, kind: a.kind, vehicle: v ? v.name : '', detail: a.detail, status: 'simulacao' });
    }
    db.alertLog.length = Math.min(db.alertLog.length, 100);
    persist();
    return json(res, 200, { ok: true, alerts: sim.length, recipients: cfg.recipients.length });
  }
  if (p === '/api/whatsapp/test' && m === 'POST') {
    const cfg = wppCfg();
    if (wpp.status().status !== 'conectado') throw new HttpError(400, 'Conecte o número antes de testar.');
    if (!cfg.recipients.length) throw new HttpError(400, 'Adicione pelo menos uma pessoa na lista.');
    for (const r of cfg.recipients) wpp.send(r.phone, '*Teste do Rastro*\nOs alertas estão chegando neste número.');
    return json(res, 200, { ok: true, count: cfg.recipients.length });
  }
  throw new HttpError(404, 'Não encontrado.');
}

/* ---------------- histórico: posições gravadas e o plano do dia (projetado x realizado) ---------------- */
const lastPoint = new Map();
function recordPoint(v, rec) {
  const plate = A3.plateKey(v.plate);
  const key = rec.at + '|' + rec.lat + '|' + rec.lng;
  if (!plate || lastPoint.get(plate) === key) return;
  lastPoint.set(plate, key);
  hist.add([{ plate, at: rec.at, lat: rec.lat, lng: rec.lng, speed: rec.speed, ignition: rec.ignition }]).catch(e => console.error('Histórico: não gravou a posição (' + e.message + ').'));
}
/* Paradas e rota planejadas do veículo no dia, como estão agora. start = saída do depósito (ou null). */
function planOf(v, day, start) {
  const r = db.routes[routeKey(v.id, day)];
  const stops = db.deliveries.filter(d => d.vehicleId === v.id && d.date === day && d.order > 0 && validLat(num(d.lat)) && validLng(num(d.lng)))
    .sort((a, b) => a.order - b.order)
    .map(d => ({ id: d.id, client: d.client, code: d.code || '', lat: d.lat, lng: d.lng, order: d.order, etaMin: d.etaMin == null ? null : d.etaMin }));
  if (!stops.length) return null;
  return { start, stops, geometry: r ? r.geometry : null, distanceM: r ? r.distanceM : null, durationS: r ? r.durationS : null, straight: !!(r && r.straight) };
}
/* Na primeira saída do depósito no dia, guarda o plano: é ele que vira o "projetado". */
function savePlan(v, day, at) {
  const plan = planOf(v, day, at);
  if (plan) hist.savePlan(routeKey(v.id, day), plan).catch(e => console.error('Histórico: não gravou o plano (' + e.message + ').'));
}
/* Período do histórico: de um instante a outro, no máximo 3 dias (o mapa e o celular ficam leves). */
const HIST_MAX_MS = 3 * 86400000;
const dayOfBR = t => new Date(t - 3 * 3600000).toISOString().slice(0, 10);
const dayStartBR = d => Date.parse(d + 'T00:00:00-03:00');
/* "2026-12-22T08:00" (hora de Brasília) ou só o dia. */
function parseWhen(v, endOfDay) {
  const s = String(v || '').trim();
  if (validDay(s)) return dayStartBR(s) + (endOfDay ? 86400000 - 1 : 0);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/);
  if (!m || !validDay(m[1]) || +m[2] > 23 || +m[3] > 59) return NaN;
  return Date.parse(m[1] + 'T' + m[2] + ':' + m[3] + ':00-03:00') + (endOfDay ? 59999 : 0);
}
function historyRangeOf(q) {
  if (!q.get('from') && !q.get('to')) { const d = dayParam(q.get('date')); return { from: dayStartBR(d), to: dayStartBR(d) + 86400000 - 1 }; }
  const from = parseWhen(q.get('from'), false), to = parseWhen(q.get('to'), true);
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new HttpError(400, 'Período inválido: use dia e hora no formato 2026-12-22T08:00.');
  if (to <= from) throw new HttpError(400, 'O fim do período precisa ser depois do início.');
  if (to - from > HIST_MAX_MS + 60000) throw new HttpError(400, 'O período pode ter no máximo 3 dias.');
  return { from, to };
}
async function historyOf(vid, from, to) {
  const v = db.vehicles.find(x => x.id === vid) || (!vid && (db.vehicles.find(x => x.active !== false && A3.plateKey(x.plate)) || db.vehicles[0]));
  if (!v) throw new HttpError(404, vid ? 'Veículo não encontrado.' : 'Nenhum veículo cadastrado.');
  const plate = A3.plateKey(v.plate);
  const days = [];
  for (let d = dayOfBR(from); d <= dayOfBR(to); d = addDays(d, 1)) days.push(d);
  const [raws, saveds, since] = await Promise.all([Promise.all(days.map(d => (plate ? hist.day(plate, d) : []))), Promise.all(days.map(d => hist.getPlan(routeKey(v.id, d)))), hist.since()]);
  /* Pontos andando vão encaixados na rua, com o caminho pela rua desde o ponto anterior (6º campo). */
  /* Espera o encaixe até 8 s; o que faltar continua sendo feito e aparece na próxima vez que abrir. */
  const tracks = days.map((d, i) => { const pts = cleanTrack(raws[i]); return { d, pts, job: snapJob(plate + '|' + d, pts) }; });
  const timeout = new Promise(r => setTimeout(r, 8000, null));
  const states = await Promise.all(tracks.map(k => Promise.race([k.job, timeout]).then(st => st || snapCache.get(plate + '|' + k.d))));
  const points = [];
  tracks.forEach((k, i) => {
    const snap = states[i] ? states[i].snap : new Map();
    k.pts.forEach((p, j) => {
      if (p[0] < from || p[0] > to) return;
      const e = snap.get(j);
      points.push(e && e.at && p[3] > 0 ? [p[0], e.at[0], e.at[1], p[3], p[4], e.path || null] : e && e.path ? [p[0], p[1], p[2], p[3], p[4], e.path] : p);
    });
  });
  /* Plano e entregas de cada dia. Sem plano guardado (ainda não saiu, ou saiu antes desta função existir): usa o plano atual. */
  const plans = days.map((d, i) => ({
    day: d, plan: saveds[i] || planOf(v, d, null), planSaved: !!saveds[i], shift: shiftOf(v.id, d),
    deliveries: db.deliveries.filter(x => x.vehicleId === v.id && x.date === d).map(x => ({ id: x.id, client: x.client, code: x.code || '', lat: x.lat, lng: x.lng, status: x.status, deliveredAt: x.deliveredAt || null, failedAt: x.failedAt || null }))
  }));
  const last = plans[plans.length - 1], depot = depotFor(v.id, last.day);
  return {
    day: last.day, from, to, days, plans, since, plan: last.plan, planSaved: last.planSaved, deliveries: last.deliveries,
    vehicle: { id: v.id, name: v.name, plate: v.plate, driver: v.driver || '', kind: v.kind || 'van' },
    vehicles: db.vehicles.map((x, i) => ({ id: x.id, name: x.name, plate: x.plate, index: i, active: x.active !== false })),
    depots: db.depots.map(d => ({ id: d.id, name: d.name, lat: d.lat, lng: d.lng })), depotId: depot ? depot.id : '',
    fences: db.fences.filter(f => f.on !== false && Alerts.fenceFor(f, v)).map(f => ({ id: f.id, name: f.name, color: f.color, pts: f.pts })),
    points
  };
}
setInterval(() => hist.prune().catch(e => console.error('Histórico: limpeza falhou (' + e.message + ').')), 6 * 3600000).unref();

/* ---------------- tela de TV ----------------
   Uma TV na parede mostra os indicadores do dia sem ninguém entrar com senha: o administrador
   gera um link com código (/tv/CÓDIGO) e pode cancelar quando quiser. A tela só lê um resumo:
   nada de telefones, links dos motoristas ou configurações. */
const Trajeto = require('./public/trajeto.js');
const TV_MAX = 10;
const tvLinks = () => (db.tvLinks = Array.isArray(db.tvLinks) ? db.tvLinks : []);
const tvByKey = k => tvLinks().find(x => x.key === k) || null;
const tvTrackCache = new Map();
/* Trajeto do dia do veículo (km, saída do depósito), recalculado no máximo a cada minuto. */
async function tvTrack(v, day) {
  const plate = A3.plateKey(v.plate), c = tvTrackCache.get(v.id);
  if (c && c.day === day && Date.now() - c.at < 60000) return c;
  let km = 0, departAt = null;
  if (plate) {
    try {
      const pts = cleanTrack(await hist.day(plate, day));
      const A = Trajeto.analyze({ points: pts, depots: db.depots, deliveries: [], plan: null });
      if (A.pts.length) km = Trajeto.stats(A.pts, A.pts[0].t, Infinity, 999).km;
      departAt = A.departAt;
    } catch (e) { if (c) return c; }
  }
  const out = { day, at: Date.now(), km, departAt };
  tvTrackCache.set(v.id, out);
  return out;
}
function tvState(v) {
  const t = v.posSource === 'rastreador' ? v.tracker : null;
  if (!v.updatedAt) return 'sem_sinal';
  const age = Date.now() - v.updatedAt;
  if (t) {
    const off = t.speed === 0 && t.ignition !== true;
    if (Date.now() - t.seen > 15 * 60000 || age > (off ? 24 * 3600000 : 30 * 60000)) return 'sem_sinal';
    if (t.speed > 0) return 'andando';
    if (nearDepot(t)) return 'deposito';
    return t.ignition === false ? 'desligado' : 'parado';
  }
  return age > 15 * 60000 ? 'sem_sinal' : 'celular';
}
async function tvData() {
  const day = today(), now = Date.now(), cfg = wppCfg();
  const vehs = db.vehicles.filter(v => v.active !== false);
  const dels = db.deliveries.filter(d => d.date === day && vehs.some(v => v.id === d.vehicleId));
  const tracks = await Promise.all(vehs.map(v => tvTrack(v, day)));
  const vehicles = vehs.map((v, i) => {
    const mine = dels.filter(d => d.vehicleId === v.id), t = v.posSource === 'rastreador' ? v.tracker : null;
    const next = mine.filter(isOpen).sort((a, b) => (a.order || 999) - (b.order || 999))[0];
    const r = db.routes[routeKey(v.id, day)];
    return {
      id: v.id, name: v.name, kind: v.kind || 'van', index: db.vehicles.indexOf(v), state: tvState(v),
      lat: validLat(num(v.lat)) ? v.lat : null, lng: validLng(num(v.lng)) ? v.lng : null,
      speed: t && typeof t.speed === 'number' ? t.speed : null, at: v.updatedAt || null, address: t && t.address ? String(t.address).slice(0, 120) : '',
      next: next ? next.client : '', total: mine.length, done: mine.filter(d => d.status === 'entregue').length, failed: mine.filter(d => d.status === 'nao_entregue').length,
      km: Math.round(tracks[i].km * 10) / 10, departAt: tracks[i].departAt || (shiftOf(v.id, day) || {}).startAt || null, started: !!shiftOf(v.id, day), plannedKm: r && r.distanceM ? Math.round(r.distanceM / 100) / 10 : null
    };
  });
  const alerts = (db.alertLog || []).filter(a => a.status !== 'simulacao' && dayOf(a.at) === day);
  const events = [];
  for (const a of alerts) events.push({ at: a.at, tone: a.kind === 'velocidade' ? 'bad' : 'warn', text: a.vehicle + ' · ' + ({ velocidade: 'a ', parada: '', nao_saiu: 'não saiu do depósito · ' }[a.kind] || '') + a.detail });
  for (const d of dels) {
    const v = vehs.find(x => x.id === d.vehicleId);
    if (d.status === 'entregue' && d.deliveredAt) events.push({ at: d.deliveredAt, tone: 'ok', text: v.name + ' entregou em ' + d.client });
    if (d.status === 'nao_entregue' && d.failedAt) events.push({ at: d.failedAt, tone: 'bad', text: v.name + ' não entregou em ' + d.client + (d.failReason ? ' · ' + d.failReason : '') });
  }
  for (const v of vehicles) if (v.departAt) events.push({ at: v.departAt, tone: 'ok', text: v.name + ' saiu do depósito' });
  events.sort((a, b) => b.at - a.at);
  const departs = vehicles.map(v => v.departAt).filter(Boolean);
  /* Ritmo do dia: entregas feitas em cada hora, das 6h às 19h. */
  const byHour = Array(14).fill(0);
  for (const d of dels) if (d.status === 'entregue' && d.deliveredAt) { const hr = Number(new Date(d.deliveredAt).toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: TIMEZONE })) % 24; if (hr >= 6 && hr < 20) byHour[hr - 6]++; }
  const planned = vehicles.reduce((s, v) => s + (v.plannedKm || 0), 0);
  return {
    now, day,
    kpis: {
      total: dels.length, done: dels.filter(d => d.status === 'entregue').length, failed: dels.filter(d => d.status === 'nao_entregue').length,
      onRoad: vehicles.filter(v => v.total > 0 && v.state !== 'deposito').length, active: vehicles.length,
      atDepot: vehicles.filter(v => v.state === 'deposito').length,
      km: Math.round(vehicles.reduce((s, v) => s + v.km, 0)), plannedKm: planned ? Math.round(planned) : null,
      firstDepart: departs.length ? Math.min(...departs) : null, departGoal: cfg.depart.on ? cfg.depart.time : null,
      byHour, alerts: alerts.length, alertsSpeed: alerts.filter(a => a.kind === 'velocidade').length, alertsStop: alerts.filter(a => a.kind === 'parada').length, alertsDepart: alerts.filter(a => a.kind === 'nao_saiu').length
    },
    vehicles,
    deliveries: dels.filter(d => validLat(num(d.lat)) && validLng(num(d.lng))).map(d => ({ lat: d.lat, lng: d.lng, status: d.status, v: db.vehicles.findIndex(x => x.id === d.vehicleId) })),
    depots: db.depots.map(d => ({ name: d.name, lat: d.lat, lng: d.lng })),
    events: events.slice(0, 14)
  };
}
async function tvApi(req, res, url, p, ses) {
  if (p === '/api/tv-links' && req.method === 'GET') return json(res, 200, tvLinks().map(({ key, ...x }) => ({ ...x, path: '/tv/' + key })));
  if (p === '/api/tv-links' && req.method === 'POST') {
    const b = await readBody(req, 2000);
    if (tvLinks().length >= TV_MAX) throw new HttpError(400, 'Já existem ' + TV_MAX + ' telas. Cancele uma antes de criar outra.');
    const x = { id: uid(), name: str(b.name, 40) || 'TV ' + (tvLinks().length + 1), key: crypto.randomBytes(24).toString('hex'), createdAt: Date.now(), createdBy: ses.user.login, lastSeen: null };
    tvLinks().push(x); persist();
    return json(res, 201, { id: x.id, name: x.name, createdAt: x.createdAt, createdBy: x.createdBy, lastSeen: null, path: '/tv/' + x.key });
  }
  const m = p.match(/^\/api\/tv-links\/([a-f0-9]{12})$/);
  if (m && req.method === 'DELETE') {
    const i = tvLinks().findIndex(x => x.id === m[1]);
    if (i < 0) throw new HttpError(404, 'Tela não encontrada.');
    tvLinks().splice(i, 1); persist();
    return json(res, 200, { ok: true });
  }
  throw new HttpError(404, 'Não encontrado.');
}

/* Liga cada registro ao veículo de mesma placa. */
function applyTrackers() {
  if (!lastTrackers) return;
  const t0 = today(); let persistNeeded = false;
  for (const v of db.vehicles) {
    const rec = lastTrackers.recs.get(A3.plateKey(v.plate));
    if (rec) {
      if (!v.tracker || v.tracker.at !== rec.at || v.tracker.lat !== rec.lat) alertPosition(v, rec);
      recordPoint(v, rec);
      v.tracker = { ...rec, seen: lastTrackers.at };
      /* Saída do depósito: visto no depósito hoje e depois fora dele. Voltou, zera. */
      if (dayOf(rec.at) === t0) {
        const before = v.outDay + '|' + v.depotDay;
        if (nearDepot(rec)) { v.depotDay = t0; v.outDay = ''; v.depotAt = rec.at; } else if (v.depotDay === t0) { if (v.outDay !== t0) savePlan(v, t0, rec.at); v.outDay = t0; }
        if (before !== v.outDay + '|' + v.depotDay) persistNeeded = true;
      }
    } else delete v.tracker;
    if (v.tracker || v.posSource === 'rastreador') pickPosition(v);
  }
  if (persistNeeded) persist();
}
let trkFails = 0;
async function pollTrackers() {
  try {
    const recs = await A3.fetchPositions(A3_URL, A3_TOKEN);
    lastTrackers = { recs, at: Date.now() };
    trkFails = 0;
    Object.assign(trk, { ok: true, error: '', at: lastTrackers.at });
    applyTrackers();
  } catch (e) {
    trkFails++;
    const msg = e.status === 401 || e.status === 403 ? 'Token recusado pela A3. Confira a variável A3_TOKEN.' : 'A API da A3 não respondeu (' + e.message + ').';
    if (msg !== trk.error) console.error('Rastreador: ' + msg);
    Object.assign(trk, { ok: false, error: msg });
    for (const v of db.vehicles) if (v.tracker) pickPosition(v);
  }
  /* Só as posições, em vez do estado inteiro; e sem gravar no banco a cada consulta. */
  broadcast('vehicles', { tracker: trk, vehicles: db.vehicles.map(v => ({ id: v.id, lat: v.lat, lng: v.lng, acc: v.acc, updatedAt: v.updatedAt, posSource: v.posSource || '', tracker: v.tracker || null })) });
  setTimeout(pollTrackers, Math.min(A3_EVERY_MS * 2 ** Math.min(trkFails, 4), Math.max(A3_EVERY_MS, 300000))).unref();
}

/* ---------------- fechamento do dia: enviar o que não foi entregue para o dia seguinte ---------------- */
/* A entrega do dia fica no histórico como "não entregue" (motivo "Reagendada" se ainda estava aberta)
   e uma cópia pendente é criada no dia seguinte, no mesmo veículo. vid limita a um veículo (link do motorista). */
const COPY_FIELDS = ['client', 'address', 'notes', 'priority', 'clientId', 'code', 'lat', 'lng', 'label', 'approx', 'geoStatus', 'geoError', 'addedByDriver', 'byDriver', 'boxes', 'orders'];
function carryOver(day, vid) {
  /* Dia seguinte; para um dia já passado, vai para hoje (não adianta reagendar para o passado). */
  const t = today(), next = addDays(day, 1) < t ? t : addDays(day, 1), now = Date.now(), vehs = new Set();
  const list = db.deliveries.filter(d => d.date === day && (!vid || d.vehicleId === vid) && (isOpen(d) || d.status === 'nao_entregue') && !d.rescheduledTo)
    .sort((a, b) => a.order - b.order);
  let created = 0;
  for (const d of list) {
    if (isOpen(d)) Object.assign(d, { status: 'nao_entregue', failReason: RESCHEDULED, failNote: '', failedAt: now, etaMin: null, legKm: null });
    let copy = d.clientId ? openForClient(d.clientId, next) : null;
    if (!copy) {
      copy = { id: uid(), status: 'pendente', date: next, deliveredAt: null, createdAt: now, rescheduledFrom: d.id, etaMin: null, legKm: null, order: 0, vehicleId: null };
      for (const f of COPY_FIELDS) if (d[f] !== undefined) copy[f] = d[f];
      if (d.vehicleId && db.vehicles.some(v => v.id === d.vehicleId)) {
        const last = db.deliveries.filter(x => x.vehicleId === d.vehicleId && x.date === next).reduce((t, x) => Math.max(t, x.order || 0), 0);
        Object.assign(copy, { vehicleId: d.vehicleId, order: last + 1, trip: lastTrip(d.vehicleId, next) });
        vehs.add(d.vehicleId);
      } else copy.byDriver = false;
      db.deliveries.push(copy); created++;
      if (copy.geoStatus === 'pendente' && !copy.clientId) runGeo(copy.id);
    }
    d.rescheduledTo = copy.id;
    if (d.vehicleId) vehs.add(d.vehicleId);
  }
  for (const v of vehs) { renumber(v, day); renumber(v, next); scheduleRoute(v, day); scheduleRoute(v, next); }
  refreshVehicleStatus();
  changed();
  return { sent: list.length, created, next };
}
/* "Em rota" se o veículo tem entregas abertas hoje. */
function refreshVehicleStatus() {
  const t = today();
  for (const v of db.vehicles) v.status = db.deliveries.some(d => d.vehicleId === v.id && d.date === t && isOpen(d)) ? 'em_rota' : 'livre';
}

/* ---------------- planejado x realizado ---------------- */
function report(from, to) {
  const blank = () => ({ planned: 0, delivered: 0, failed: 0, open: 0 });
  const days = new Map(), vehs = new Map(), reasons = new Map(), total = blank();
  for (const d of db.deliveries) {
    if (d.date < from || d.date > to) continue;
    const k = d.status === 'entregue' ? 'delivered' : d.status === 'nao_entregue' ? 'failed' : 'open';
    for (const [m, key] of [[days, d.date], [vehs, d.vehicleId || '']]) { if (!m.has(key)) m.set(key, blank()); const r = m.get(key); r.planned++; r[k]++; }
    total.planned++; total[k]++;
    if (k === 'failed') { const r = d.failReason || 'Sem motivo'; reasons.set(r, (reasons.get(r) || 0) + 1); }
  }
  const out = [];
  for (let x = from; x <= to; x = addDays(x, 1)) out.push({ date: x, ...(days.get(x) || blank()) });
  const vname = id => { const v = db.vehicles.find(x => x.id === id); return v ? v.name + (v.driver ? ' · ' + v.driver : '') : (id ? 'Veículo removido' : 'Sem veículo'); };
  return {
    from, to, today: today(), total, days: out,
    vehicles: [...vehs].map(([id, r]) => ({ id, name: vname(id), ...r })).sort((a, b) => b.planned - a.planned),
    reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count)
  };
}
/* Situação registrada pelo motorista. */
function setStatus(d, st, reason, note) {
  const t = today();
  if (!STATUSES.includes(st)) throw new HttpError(400, 'Situação inválida.');
  if (d.date > t) throw new HttpError(400, 'Esta entrega está planejada para ' + fmtDay(d.date) + '.');
  if (d.rescheduledTo) throw new HttpError(400, 'Esta entrega já foi enviada para outro dia.');
  const now = Date.now();
  if (st === 'nao_entregue') {
    if (!FAIL_REASONS.includes(reason)) throw new HttpError(400, 'Escolha o motivo da entrega não realizada.');
    if (reason === 'Outro' && !note) throw new HttpError(400, 'Descreva o motivo.');
  }
  if (st === 'em_andamento') {
    if (!isOpen(d)) throw new HttpError(400, 'Esta entrega já foi concluída. Desfaça antes de iniciar de novo.');
    for (const x of db.deliveries) if (x !== d && x.vehicleId === d.vehicleId && x.date === d.date && x.status === 'em_andamento') x.status = 'pendente';
    Object.assign(d, { status: st, startedAt: now });
  } else if (st === 'entregue') {
    Object.assign(d, { status: st, deliveredAt: d.status === 'entregue' ? d.deliveredAt : now, doneNote: note, failReason: '', failNote: '', failedAt: null, etaMin: null });
  } else if (st === 'nao_entregue') {
    Object.assign(d, { status: st, failReason: reason, failNote: note, failedAt: now, deliveredAt: null, doneNote: '', etaMin: null });
  } else Object.assign(d, { status: 'pendente', deliveredAt: null, failedAt: null, failReason: '', failNote: '', doneNote: '', startedAt: null });
}
/* Aprende a posição real do cliente com o GPS do motorista no "Entreguei".
   Só grava quando duas entregas em dias diferentes caem no mesmo ponto (até 40 m), longe do depósito.
   Ponto marcado à mão no painel nunca é trocado. */
function learnFromDelivery(d, v) {
  const c = d.clientId ? db.clients.find(x => x.id === d.clientId) : null;
  if (!c || c.geoSource === 'manual') return;
  const fix = deliveryFix(v);
  if (!fix) return;
  const { lat, lng } = fix;
  if (nearDepot(fix)) return;
  if (c.geoStatus === 'ok' && validLat(num(c.lat)) && validLng(num(c.lng)) && hav(fix, c) > FIX_MAX_JUMP_KM) return;
  c.fixes = (c.fixes || []).filter(f => f.day !== d.date).concat({ lat, lng, day: d.date, at: Date.now() }).slice(-5);
  const n = c.fixes.length;
  if (n < 2) return;
  const a = c.fixes[n - 1], b = c.fixes[n - 2];
  if (hav(a, b) > FIX_AGREE_KM) return;
  const p = { lat: Math.round((a.lat + b.lat) / 2 * 1e6) / 1e6, lng: Math.round((a.lng + b.lng) / 2 * 1e6) / 1e6 };
  if (c.geoSource === 'entrega' && hav(p, c) < 0.01) return;
  Object.assign(c, { lat: p.lat, lng: p.lng, label: 'Posição confirmada nas entregas', approx: false, geoStatus: 'ok', geoError: '', geoSource: 'entrega' });
  moveClientDeliveries(c);
}
/* Entregas abertas do cliente passam para a nova posição dele (e a rota do veículo é recalculada). */
function moveClientDeliveries(c) {
  for (const x of db.deliveries) {
    if (x.clientId !== c.id || !isOpen(x)) continue;
    Object.assign(x, { lat: c.lat, lng: c.lng, label: c.label, approx: !!c.approx, geoStatus: 'ok', geoError: '' });
    if (x.vehicleId) scheduleRoute(x.vehicleId, x.date);
  }
}
/* "Relocalizar com o TomTom": refaz a busca dos clientes que foram localizados pelo OpenStreetMap ou não foram achados.
   Ponto marcado à mão, confirmado nas entregas ou já buscado no TomTom/Google não é tocado.
   Só troca a posição quando o TomTom acha o número exato, ou quando a posição atual também era aproximada. */
const reloc = { running: false, total: 0, done: 0, improved: 0, exact: 0, stopped: '', finishedAt: 0 };
const relocEligible = c => !c.ttChecked && !['manual', 'entrega', 'tomtom', 'google'].includes(c.geoSource) && (c.geoStatus === 'ok' || c.geoStatus === 'falhou');
async function runReloc() {
  const ids = db.clients.filter(relocEligible).map(c => c.id);
  Object.assign(reloc, { running: true, total: ids.length, done: 0, improved: 0, exact: 0, stopped: '', finishedAt: 0 });
  changed();
  try {
    for (const id of ids) {
      const c = db.clients.find(x => x.id === id);
      if (!c || !relocEligible(c)) { reloc.done++; continue; }
      let r;
      try { r = await geocodeClient(c, { tomtomOnly: true }); }
      catch (e) {
        reloc.stopped = e.message === 'cota' ? 'Limite diário do TomTom atingido. Clique de novo amanhã para continuar de onde parou.'
          : /tomtom chave/.test(e.message) ? 'Chave do TomTom recusada. Confira a variável TOMTOM_API_KEY.'
          : 'TomTom indisponível agora. Clique de novo mais tarde para continuar de onde parou.';
        console.error('Relocalização parou: ' + e.message);
        break;
      }
      c.ttChecked = true; reloc.done++;
      if (r && (!r.approx || c.geoStatus !== 'ok' || c.approx)) {
        Object.assign(c, { lat: r.lat, lng: r.lng, label: r.label, approx: r.approx, geoStatus: 'ok', geoError: '', geoSource: 'tomtom', city: r.city || c.city, uf: r.uf || c.uf });
        c.address = Clean.fmtAddress(c);
        applyClientGeo(c); moveClientDeliveries(c);
        reloc.improved++; if (!r.approx) reloc.exact++;
      }
      if (reloc.done % 10 === 0) changed();
    }
  } finally { reloc.running = false; reloc.finishedAt = Date.now(); changed(); }
}
/* Cadastro feito à mão no painel: cria (c = null) ou altera um cliente. */
const streetText = c => c.raw || [c.street, c.number].filter(Boolean).join(', ');
const clientView = c => ({ id: c.id, code: c.code || '', name: c.name, street: streetText(c), bairro: c.bairro || '', cep: c.cep || '', city: c.city || '', uf: c.uf || '', phone: c.phone || '', notes: c.notes || '', address: c.address || '',
  lat: c.lat, lng: c.lng, approx: !!c.approx, geoStatus: c.geoStatus, geoError: c.geoError || '', geoSource: c.geoSource || '' });
function saveClient(b, c) {
  const name = str(b.name, 160), code = str(b.code, 40), cep = str(b.cep, 12), uf = str(b.uf, 2).toUpperCase(), lat = num(b.lat), lng = num(b.lng), pin = validLat(lat) && validLng(lng);
  if (!name) throw new HttpError(400, 'Informe o nome do cliente.');
  if (cep && cep.replace(/\D/g, '').length !== 8) throw new HttpError(400, 'O CEP precisa ter 8 números.');
  if (uf && !Clean.UF_NAMES[uf]) throw new HttpError(400, 'Estado inválido. Use a sigla, como SP.');
  const twin = code && db.clients.find(x => x !== c && norm(x.code) === norm(code));
  if (twin) throw new HttpError(409, 'O código ' + code + ' já é de ' + twin.name + '.');
  const f = clientFields({ code, client: name, street: b.street, bairro: b.bairro, cep, city: b.city, uf, notes: b.notes, phone: b.phone });
  f.name = name;
  if (!clientUsable(f) && !pin) throw new HttpError(400, 'Informe a rua e o número, um CEP completo ou marque o ponto no mapa.');
  f.address = Clean.fmtAddress(f) || 'Ponto marcado no mapa';
  const isNew = !c, old = c ? { ...c } : null;
  const moved = isNew || streetText(c) !== f.raw || ['bairro', 'cep', 'city', 'uf'].some(k => (c[k] || '') !== f[k]);
  if (isNew) { c = { id: uid(), createdAt: Date.now() }; db.clients.push(c); }
  /* A planilha só volta a valer se o endereço DELA mudar: reimportar não desfaz a correção feita aqui. */
  const importSig = isNew ? '' : c.importSig !== undefined ? c.importSig : c.sig || '';
  Object.assign(c, f, { sig: clientSig(f), importSig, edited: true });
  const relocate = !pin && moved && !(b.keepPoint === true && old && old.geoStatus === 'ok');
  if (pin) Object.assign(c, { lat, lng, label: 'Ponto marcado no mapa', approx: false, geoStatus: 'ok', geoError: '', geoSource: 'manual', geoTries: 0 });
  else if (relocate) Object.assign(c, { lat: null, lng: null, label: '', approx: false, geoStatus: 'pendente', geoError: '', geoSource: '', ttChecked: false, geoTries: 0, fixes: [] });
  /* Entregas ainda abertas acompanham o cadastro; as concluídas são histórico. */
  for (const d of db.deliveries) {
    if (d.clientId !== c.id || !isOpen(d)) continue;
    Object.assign(d, { client: c.name, code: c.code || '', address: c.address });
    if (old && (d.notes || '') === (old.notes || '')) d.notes = c.notes;
    if (relocate) { Object.assign(d, { lat: null, lng: null, label: '', approx: false, geoStatus: 'pendente', geoError: '' }); if (d.vehicleId) scheduleRoute(d.vehicleId, d.date); }
  }
  if (pin) moveClientDeliveries(c);
  if (relocate) enqueueClientGeo(c.id);
  changed();
  return c;
}
function searchClients(qRaw, limit = 8) {
  const q = norm(qRaw);
  if (!q) return [];
  const scored = [];
  for (const c of db.clients) {
    const code = norm(c.code), name = norm(c.name); let s = 9;
    if (code && code === q) s = 0;
    else if (code && code.startsWith(q)) s = 1;
    else if (name.startsWith(q)) s = 2;
    else if (name.split(/\s+/).some(w => w.startsWith(q))) s = 3;
    else if (name.includes(q)) s = 4;
    else if (q.length >= 3 && norm(c.address).includes(q)) s = 5;
    if (s < 9) scored.push([s, c]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, 'pt-BR'));
  return scored.slice(0, limit).map(([, c]) => c);
}

/* ---------------- planejamento da semana (relatório de pedidos do ERP) ---------------- */
const PLAN_TRAFFIC = 1.3;   // o tempo do mapa é sem trânsito: 30% a mais
const PLAN_BOX_MIN = 0.1;   // descarregar: 10 minutos a cada 100 caixas, além dos minutos por parada
/* Tempos (min, com trânsito) e distâncias (km) pelas ruas entre todos os pontos. Sem o serviço, estima em linha reta. */
let planMatrix = { key: '' };
async function travelMatrix(pts) {
  const key = pts.map(p => p.lat + ',' + p.lng).join(';');
  if (planMatrix.key === key) return planMatrix;
  if (pts.length <= 100) {
    try {
      const r = await fetch(OSRM_URL + '/table/v1/driving/' + pts.map(p => p.lng + ',' + p.lat).join(';') + '?annotations=duration,distance', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('http ' + r.status);
      const j = await r.json();
      if (j.code !== 'Ok' || !j.distances || [...j.durations, ...j.distances].some(row => row.some(x => x === null))) throw new Error('resposta incompleta');
      return (planMatrix = { key, min: j.durations.map(row => row.map(x => x / 60 * PLAN_TRAFFIC)), km: j.distances.map(row => row.map(x => x / 1000)), estimated: false });
    } catch (e) { console.error('Tempos entre clientes indisponíveis, usando linha reta: ' + e.message); }
  }
  const km = pts.map(a => pts.map(b => dist(a, b)));
  return { key: '', km, min: km.map(row => row.map(x => x / 45 * 60 * PLAN_TRAFFIC)), estimated: true };
}
/* Situação dos pedidos que já viraram entrega no painel. */
function knownOrders() {
  const m = new Map();
  for (const d of db.deliveries) for (const n of d.orders || []) {
    if (d.status === 'entregue') m.set(n, { state: 'entregue', date: d.date });
    else if (isOpen(d) && (m.get(n) || {}).state !== 'entregue') m.set(n, { state: d.status === 'pendente' ? 'painel' : 'andamento', date: d.date });
  }
  return m;
}
const nameWords = s => norm(s).split(/[^a-z0-9]+/).filter(w => w.length >= 4);
async function planWeek(b) {
  const n = (v, d, lo, hi) => { const x = num(v); return x === null ? d : Math.min(hi, Math.max(lo, x)); };
  const cap = Math.round(n(b.cap, 420, 1, 100000)), maxKm = n(b.maxKm, 200, 1, 5000);
  const o = { cap, tripsPerDay: Math.round(n(b.tripsPerDay, 2, 1, 6)), workMin: n(b.workH, 10, 1, 24) * 60, stopMin: n(b.stopMin, 10, 0, 240), boxMin: PLAN_BOX_MIN, loadMin: LOAD_MIN };
  const vans = (Array.isArray(b.vans) ? b.vans : []).map(id => db.vehicles.find(v => v.id === id)).filter(Boolean);
  const days = [...new Set((Array.isArray(b.days) ? b.days : []).filter(d => validDay(d) && d >= today()))].sort().slice(0, 31);
  if (!vans.length) throw new HttpError(400, 'Escolha ao menos uma van.');
  if (!days.length) throw new HttpError(400, 'Escolha ao menos um dia, de hoje em diante.');
  const depot = depotFor(vans[0].id, days[0]);
  if (!depot) throw new HttpError(400, 'Cadastre o depósito na aba Frota.');
  const rows = new Map();
  for (const r of (Array.isArray(b.orders) ? b.orders : []).slice(0, 2000)) {
    const number = str(r && r.number, 20), boxes = Math.ceil(num(r && r.boxes) || 0);
    if (number && !rows.has(number)) rows.set(number, { number, boxes, code: str(r.code, 40), client: str(r.client, 120) || 'Sem nome', date: validDay(r.date) ? r.date : today(), sale: num(r.sale), cmv: num(r.cmv) });
  }
  if (!rows.size) throw new HttpError(400, 'Nenhum pedido para planejar.');
  /* Junta os pedidos do mesmo cliente e separa o que não dá para planejar. */
  const known = knownOrders(), byCode = new Map(db.clients.filter(c => c.code).map(c => [norm(c.code), c])), groups = new Map(), pending = [], already = [], warnings = [];
  for (const r of rows.values()) {
    const k = known.get(r.number);
    if (k && !(k.state === 'painel' && b.replan === true)) { already.push({ number: r.number, client: r.client, boxes: r.boxes, state: k.state, date: k.date }); continue; }
    if (r.boxes <= 0) { pending.push({ code: r.code, client: r.client, boxes: 0, orders: [r.number], reason: 'Pedido sem caixas' }); continue; }
    const g = groups.get(r.code) || { code: r.code, client: r.client, boxes: 0, orders: [], date: r.date, sale: 0, cmv: 0 };
    for (const f of ['sale', 'cmv']) g[f] = g[f] === null || r[f] === null ? null : g[f] + r[f];
    g.boxes += r.boxes; g.orders.push(r.number); if (r.date < g.date) g.date = r.date;
    groups.set(r.code, g);
  }
  /* Venda e CMV da parte do pedido que vai em cada carga. */
  const partOf = (g, q) => ({ sale: g.sale === null ? null : g.sale * q / g.boxes, cmv: g.cmv === null ? null : g.cmv * q / g.boxes });
  const units = [];
  for (const g of groups.values()) {
    const c = byCode.get(norm(g.code)), out = { code: g.code, client: g.client, boxes: g.boxes, orders: g.orders };
    if (!c) { pending.push({ ...out, missing: true, reason: 'Cliente não está no cadastro do painel.' }); continue; }
    if (c.geoStatus !== 'ok' || !validLat(num(c.lat)) || !validLng(num(c.lng))) { pending.push({ ...out, clientId: c.id, address: c.address, reason: 'Endereço ainda não localizado no mapa.' }); continue; }
    const far = hav(depot, c);
    if (far > maxKm) { pending.push({ ...out, clientId: c.id, address: c.address, reason: 'Fora do alcance das vans: ' + Math.round(far) + ' km em linha reta do depósito. Confira o endereço.' }); continue; }
    const words = nameWords(c.name);
    if (words.length && nameWords(g.client).length && !nameWords(g.client).some(w => words.includes(w))) warnings.push('Código ' + g.code + ': no relatório é "' + g.client + '" e no cadastro do painel é "' + c.name + '". Confira se é o mesmo cliente.');
    /* Pedido maior que a van: divide em cargas cheias e o resto. */
    for (let left = g.boxes, part = 1; left > 0; left -= cap, part++) units.push({ key: c.id + (part > 1 ? '#' + part : ''), clientId: c.id, code: g.code, client: c.name, city: c.city || '', bairro: c.bairro || '', address: c.address, approx: !!c.approx, lat: c.lat, lng: c.lng, boxes: Math.min(left, cap), orders: g.orders, date: g.date, ...partOf(g, Math.min(left, cap)) });
  }
  const mx = await travelMatrix([depot, ...units]), min = mx.min, idx = new Map(units.map((u, i) => [u.key, i]));
  const serve = q => q.reduce((t, i) => t + o.stopMin + units[i].boxes * o.boxMin, 0);
  const along = (m, r) => r.reduce((t, i, j) => t + m[j ? r[j - 1] + 1 : 0][i + 1], 0) + (r.length ? m[r[r.length - 1] + 1][0] : 0);
  const loads = []; let left = [];
  if (Array.isArray(b.loads)) {
    /* Proposta ajustada à mão: mantém as cargas e só refaz a ordem e as contas. */
    const used = new Set();
    for (const l of b.loads.slice(0, 500)) {
      const r = (Array.isArray(l.keys) ? l.keys : []).filter(k => idx.has(k) && !used.has(k)).map(k => (used.add(k), idx.get(k)));
      if (r.length && vans.some(v => v.id === l.vehicleId) && days.includes(l.date)) loads.push({ vehicleId: l.vehicleId, date: l.date, trip: Math.max(1, Math.round(num(l.trip) || 1)), r: Plan.twoOpt(r.map(i => i + 1), min).map(i => i - 1) });
      else r.forEach(i => used.delete(units[i].key));
    }
    left = units.map((u, i) => i).filter(i => !used.has(units[i].key));
  } else if (units.length) {
    const dayNo = u => Date.parse(u.date) / 864e5;
    const trips = Plan.solve(units, min, o).map(r => ({ r, min: along(min, r) + serve(r), age: Math.min(...r.map(i => dayNo(units[i]))), avg: r.reduce((t, i) => t + dayNo(units[i]), 0) / r.length }));
    const s = Plan.schedule(trips, vans.length * days.length, o);
    s.bins.forEach((bin, i) => bin.forEach((t, j) => loads.push({ vehicleId: vans[i % vans.length].id, date: days[Math.floor(i / vans.length)], trip: j + 1, r: trips[t].r })));
    left = s.rest.flatMap(t => trips[t].r);
  }
  const vi = id => vans.findIndex(v => v.id === id);
  loads.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0) || vi(x.vehicleId) - vi(y.vehicleId) || x.trip - y.trip);
  /* Renumera as viagens (uma pode ter ficado vazia no ajuste) e avalia. */
  const count = new Map(), dayMin = new Map();
  for (const l of loads) {
    const k = routeKey(l.vehicleId, l.date); l.trip = (count.get(k) || 0) + 1; count.set(k, l.trip);
    l.minutes = along(min, l.r) + serve(l.r); l.km = along(mx.km, l.r); l.boxes = l.r.reduce((t, i) => t + units[i].boxes, 0);
    dayMin.set(k, (dayMin.get(k) || 0) + l.minutes + (l.trip > 1 ? LOAD_MIN : 0));
  }
  /* Quanto cada parada aumenta a rota (km). Se a soma passar do total, reduz na mesma proporção. */
  const withDetour = (r, km) => {
    const at = i => (i < 0 || i >= r.length ? 0 : r[i] + 1);
    const ds = r.map((x, i) => Math.max(0, mx.km[at(i - 1)][x + 1] + mx.km[x + 1][at(i + 1)] - mx.km[at(i - 1)][at(i + 1)]));
    const sum = ds.reduce((t, x) => t + x, 0), f = sum > km ? km / sum : 1;
    return r.map((x, i) => ({ ...pub(x), detour: ds[i] * f }));
  };
  const pub = i => { const { lat, lng, date, ...u } = units[i]; return { ...u, since: date }; };
  const out = loads.map(l => {
    const k = routeKey(l.vehicleId, l.date), pct = l.boxes / cap, total = dayMin.get(k), why = [];
    let level = 'ok';
    if (pct > 1) { level = 'bad'; why.push('passa da capacidade em ' + (l.boxes - cap) + ' caixas'); }
    else if (pct < 0.6) { level = 'bad'; why.push('ocupação muito baixa: espere mais pedidos ou junte com outra carga'); }
    else if (pct < Plan.LOW) { level = 'warn'; why.push('ocupação abaixo de 80%: sobra espaço para mais pedidos'); }
    if (l.trip > o.tripsPerDay) { level = 'bad'; why.push('mais de ' + o.tripsPerDay + ' viagens no dia'); }
    if (total > o.workMin + 1) { if (level === 'ok') level = 'warn'; why.push('o dia da van passa da jornada'); }
    return { vehicleId: l.vehicleId, date: l.date, trip: l.trip, boxes: l.boxes, pct: Math.round(pct * 1000) / 10, free: cap - l.boxes, km: Math.round(l.km), kmx: l.km, minutes: Math.round(l.minutes), dayMinutes: Math.round(total), level, why, items: withDetour(l.r, l.km) };
  });
  /* Cargas que poderiam ir juntas numa van só, com a rota refeita: a tela usa para sugerir quando uma saída não compensa. */
  const joins = [];
  if (loads.length <= 40) loads.forEach((a, i) => loads.forEach((z, j) => {
    if (i === j || a.boxes + z.boxes > cap) return;
    const r = Plan.twoOpt([...z.r, ...a.r].map(x => x + 1), min).map(x => x - 1), km = along(mx.km, r), kz = routeKey(z.vehicleId, z.date);
    const day = dayMin.get(kz) - z.minutes + along(min, r) + serve(r) - (kz === routeKey(a.vehicleId, a.date) ? a.minutes + LOAD_MIN : 0);
    if (day <= o.workMin + 1) joins.push({ from: i, to: j, kmx: km, items: withDetour(r, km) });
  }));
  const boxes = out.reduce((t, l) => t + l.boxes, 0);
  return { cap, depot: depot.name, loads: out, joins, left: left.map(pub), pending, already, warnings, estimated: mx.estimated, totals: { orders: rows.size, boxes, loads: out.length, pct: out.length ? Math.round(boxes / (cap * out.length) * 1000) / 10 : 0, days: new Set(out.map(l => l.date)).size, pendingBoxes: pending.reduce((t, x) => t + x.boxes, 0) } };
}
/* Custos da viagem, usados na viabilidade. Ficam fora do estado enviado às páginas: só o administrador lê e muda. */
const COST_FIELDS = { fuel: 100, wear: 100, toll: 1e5, tax: 100, meta: 100 };
const costNum = (v, max) => { const x = v === '' || v === null || v === undefined ? null : num(v); if (x === null) return null; if (x < 0 || x > max) throw new HttpError(400, 'Valor de custo inválido.'); return x; };
function planCosts() { const c = db.planCosts || {}; return { ...Object.fromEntries(Object.keys(COST_FIELDS).map(k => [k, c[k] === undefined ? null : c[k]])), kml: { ...(c.kml || {}) }, staff: db.staff }; }
function savePlanCosts(b) {
  const next = planCosts();
  for (const [k, max] of Object.entries(COST_FIELDS)) if (b[k] !== undefined) next[k] = costNum(b[k], max);
  if (b.kml && typeof b.kml === 'object') for (const v of db.vehicles) if (b.kml[v.id] !== undefined) next.kml[v.id] = costNum(b.kml[v.id], 100);
  for (const id of Object.keys(next.kml)) if (next.kml[id] === null || !db.vehicles.some(v => v.id === id)) delete next.kml[id];
  delete next.staff; db.planCosts = next; persist();
  return planCosts();
}
/* Funcionários das entregas: diária e salário por dia. Também só para o administrador. */
const STAFF_ROLES = ['motorista', 'auxiliar'];
function saveStaff(b, s) {
  const name = b.name === undefined && s ? s.name : str(b.name, 60).trim();
  if (!name) throw new HttpError(400, 'Informe o nome do funcionário.');
  if (b.vehicleId && !db.vehicles.some(v => v.id === b.vehicleId)) throw new HttpError(400, 'Veículo não encontrado.');
  const old = s || { id: uid(), role: 'motorista', vehicleId: '', daily: null, wage: null };
  const next = { ...old, name, role: STAFF_ROLES.includes(b.role) ? b.role : old.role, vehicleId: b.vehicleId === undefined ? old.vehicleId : str(b.vehicleId, 40),
    daily: b.daily === undefined ? old.daily : costNum(b.daily, 1e5), wage: b.wage === undefined ? old.wage : costNum(b.wage, 1e5) };
  if (s) Object.assign(s, next); else { if (db.staff.length >= 200) throw new HttpError(400, 'Limite de funcionários atingido.'); db.staff.push(next); }
  persist();
  return planCosts();
}
/* Transforma a proposta em entregas do painel, uma por cliente em cada viagem. */
function applyPlan(b) {
  const loads = (Array.isArray(b.loads) ? b.loads : []).slice(0, 500), known = knownOrders(), make = [], wanted = new Set(), t = today();
  for (const l of loads) {
    if (!db.vehicles.some(v => v.id === l.vehicleId)) throw new HttpError(400, 'Veículo não encontrado.');
    if (!validDay(l.date) || l.date < t) throw new HttpError(400, 'Dia inválido na proposta. Gere de novo.');
    for (const it of Array.isArray(l.items) ? l.items : []) {
      const c = db.clients.find(x => x.id === str(it.clientId, 40)), orders = (Array.isArray(it.orders) ? it.orders : []).map(x => str(x, 20)).filter(Boolean), boxes = Math.ceil(num(it.boxes) || 0);
      if (!c || c.geoStatus !== 'ok' || !orders.length || boxes <= 0) throw new HttpError(400, 'A proposta está desatualizada. Gere de novo.');
      for (const n of orders) { const k = known.get(n); if (k && !(k.state === 'painel' && b.replan === true)) throw new HttpError(409, 'O pedido ' + n + ' (' + c.name + ') já está no painel, em ' + fmtDay(k.date) + '. Gere a proposta de novo.'); wanted.add(n); }
      make.push({ l, c, orders, boxes });
    }
  }
  if (!make.length) throw new HttpError(400, 'Nenhuma carga para enviar.');
  const touched = new Set();
  /* Replanejando: as entregas pendentes destes pedidos saem de onde estavam. */
  const gone = new Set(db.deliveries.filter(d => d.status === 'pendente' && (d.orders || []).some(n => wanted.has(n))).map(d => d.id));
  for (const d of db.deliveries) { if (gone.has(d.id) && d.vehicleId) touched.add(routeKey(d.vehicleId, d.date)); if (d.rescheduledTo && gone.has(d.rescheduledTo)) d.rescheduledTo = null; }
  db.deliveries = db.deliveries.filter(d => !gone.has(d.id));
  const now = Date.now(), shift = new Map();
  make.forEach(({ l, c, orders, boxes }, i) => {
    const k = routeKey(l.vehicleId, l.date);
    /* Se o veículo já tinha cargas planejadas no dia, estas viram as viagens seguintes. */
    if (!shift.has(k)) shift.set(k, lastTrip(l.vehicleId, l.date));
    const d = newDelivery({ client: c.name, address: c.address, notes: c.notes, date: l.date }, now + i);
    Object.assign(d, { clientId: c.id, code: c.code || '', lat: c.lat, lng: c.lng, label: c.label, approx: !!c.approx, geoStatus: 'ok', geoError: '', vehicleId: l.vehicleId, order: 100000 + i, trip: shift.get(k) + Math.max(1, Math.round(num(l.trip) || 1)), boxes, orders });
    db.deliveries.push(d); touched.add(k);
  });
  for (const k of touched) { const [vid, day] = k.split('@'); renumber(vid, day); scheduleRoute(vid, day); }
  refreshVehicleStatus(); changed();
  return { created: make.length, replaced: gone.size, first: make.map(x => x.l.date).sort()[0] };
}

/* ---------------- API do despachante ---------------- */
/* Tipo do veículo: define o ícone no mapa. */
const KINDS = ['van', 'caminhao'];
function vehicleView(body, v) {
  const name = str(body.name, 40), plate = str(body.plate, 12).toUpperCase(), driver = str(body.driver, 60);
  const depotId = str(body.depotId, 40), kind = KINDS.includes(body.kind) ? body.kind : '';
  if (depotId && !depotById(depotId)) throw new HttpError(400, 'Depósito não encontrado.');
  if (v) { if (name) v.name = name; if (body.plate !== undefined) { if (A3.plateKey(v.plate) !== A3.plateKey(plate)) { delete v.tracker; v.outDay = ''; } v.plate = plate; } if (body.driver !== undefined) v.driver = driver; if (kind) v.kind = kind; if (typeof body.active === 'boolean') v.active = body.active; if (body.depotId !== undefined) v.depotId = depotId; return v; }
  if (!name) throw new HttpError(400, 'Informe o nome do veículo.');
  return { id: uid(), name, plate, driver, depotId, kind: kind || 'van', token: crypto.randomBytes(12).toString('hex'), active: true, lat: null, lng: null, status: 'livre', updatedAt: null };
}
/* Escolhe o depósito de saída da carga do veículo no dia e retraça a rota. */
function setLoadDepot(v, day, depotId) {
  if (depotId && !depotById(depotId)) throw new HttpError(400, 'Depósito não encontrado.');
  const k = routeKey(v.id, day);
  const def = depotById(v.depotId) || mainDepot();
  if (depotId && depotId !== (def && def.id)) db.loadDepots[k] = depotId; else delete db.loadDepots[k];
  if (db.deliveries.some(d => d.vehicleId === v.id && d.date === day && isOpen(d))) scheduleRoute(v.id, day);
  changed();
}
function newDelivery(row, now) {
  const address = str(row.address, 300);
  if (!address) return null;
  const d = {
    id: uid(), client: str(row.client, 120) || 'Sem nome', address, notes: str(row.notes, 300),
    priority: row.priority === 'alta' ? 'alta' : 'normal', clientId: '', code: '', lat: null, lng: null, label: '', approx: false,
    geoStatus: 'pendente', geoError: '', vehicleId: null, order: 0, etaMin: null, legKm: null, status: 'pendente', deliveredAt: null, createdAt: now,
    date: validDay(row.date) ? row.date : today()
  };
  const lat = num(row.lat), lng = num(row.lng);
  if (validLat(lat) && validLng(lng)) { d.lat = lat; d.lng = lng; d.geoStatus = 'ok'; d.label = str(row.label, 300); }
  else {
    const hit = db.geocache['g2:' + withSuffix(address).toLowerCase()];
    if (hit) { Object.assign(d, { lat: hit.lat, lng: hit.lng, label: hit.label, approx: hit.approx, geoStatus: 'ok' }); }
  }
  return d;
}
const VIEWER_READS = ['/api/history', '/api/events', '/api/state', '/api/routes', '/api/deliveries', '/api/report', '/api/clients/map', '/api/clients/search'];
async function adminApi(req, res, url, p, ses) {
  const m = req.method, viewer = ses.user.role === 'consulta';
  /* Consulta: só estas leituras. Qualquer outra coisa, inclusive o que for criado no futuro, é recusada. */
  if (viewer && !(m === 'GET' && VIEWER_READS.includes(p))) throw new HttpError(403, 'Seu acesso é só para consulta.');
  if (p === '/api/users' || p.startsWith('/api/users/')) return usersApi(req, res, p, ses);
  if (p === '/api/whatsapp' || p.startsWith('/api/whatsapp/')) return whatsappApi(req, res, p, m);
  if (p === '/api/tv-links' || p.startsWith('/api/tv-links/')) return tvApi(req, res, url, p, ses);
  let mm;
  if (p === '/api/events' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    res.sessionKey = ses.key;
    clients.add(res);
    res.readOnly = viewer;
    res.write(stateMsg(viewer ? viewState() : publicState()));
    req.on('close', () => clients.delete(res));
    return;
  }
  if (p === '/api/state' && m === 'GET') return json(res, 200, viewer ? viewState() : publicState());
  if (p === '/api/history' && m === 'GET') { const r = historyRangeOf(url.searchParams); return json(res, 200, await historyOf(url.searchParams.get('vehicle') || '', r.from, r.to)); }
  if (p === '/api/routes' && m === 'GET') {
    /* Rotas de um dia, por veículo. */
    const day = dayParam(url.searchParams.get('date')), out = {};
    for (const [k, r] of Object.entries(db.routes)) { const [vid, kd] = k.split('@'); if (kd === day) out[vid] = r; }
    return json(res, 200, out);
  }
  if (p === '/api/deliveries' && m === 'GET') {
    /* Entregas de um período (planejamento de semanas antigas, fora do que o painel recebe em tempo real). */
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!validDay(from) || !validDay(to) || to < from || addDays(from, 62) < to) throw new HttpError(400, 'Período inválido.');
    return json(res, 200, { deliveries: db.deliveries.filter(d => d.date >= from && d.date <= to) });
  }
  if (p === '/api/report' && m === 'GET') {
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!validDay(from) || !validDay(to) || to < from) throw new HttpError(400, 'Período inválido.');
    if (addDays(from, 92) < to) throw new HttpError(400, 'Escolha um período de até 3 meses.');
    return json(res, 200, report(from, to));
  }
  if (p === '/api/clients/map' && m === 'GET') {
    /* Clientes cadastrados com posição no mapa (e quantos ainda não têm). */
    const day = dayParam(url.searchParams.get('date'));
    const inDay = new Set(db.deliveries.filter(d => d.date === day && d.clientId).map(d => d.clientId));
    const located = db.clients.filter(c => c.geoStatus === 'ok' && validLat(num(c.lat)) && validLng(num(c.lng)));
    return json(res, 200, {
      total: db.clients.length, unlocated: db.clients.length - located.length,
      clients: located.map(c => ({ id: c.id, code: c.code, name: c.name, address: c.address, bairro: c.bairro, city: c.city, uf: c.uf, cep: c.cep, phone: c.phone || '', notes: c.notes, lat: c.lat, lng: c.lng, approx: !!c.approx, geoSource: c.geoSource || '', inDay: inDay.has(c.id) }))
    });
  }

  if (p === '/api/geocode' && m === 'GET') {
    const q = str(url.searchParams.get('q') || '', 200);
    if (q.length < 4) throw new HttpError(400, 'Digite o endereço completo para buscar.');
    try { return json(res, 200, { results: await manualSearch(q) }); }
    catch (e) { throw new HttpError(502, 'Serviço de busca de endereços indisponível.'); }
  }
  if (p === '/api/route' && m === 'GET') {
    const parse = s => { const [a, b] = String(s || '').split(',').map(Number); return { lat: a, lng: b }; };
    const from = parse(url.searchParams.get('from')), to = parse(url.searchParams.get('to'));
    if (![from, to].every(x => validLat(x.lat) && validLng(x.lng))) throw new HttpError(400, 'Coordenadas inválidas.');
    try { const rt = await osrmRoute([from, to]); return json(res, 200, { distanceM: rt.distanceM, durationS: rt.durationS, geometry: rt.geometry }); }
    catch (e) { throw new HttpError(502, 'Serviço de rotas indisponível.'); }
  }
  if (p === '/api/settings' && m === 'PUT') {
    const b = await readBody(req);
    if (b.suffix !== undefined) db.settings.suffix = str(b.suffix, 100);
    /* Compatível com a versão de um depósito só: altera (ou cria) o depósito principal. */
    const place = str(b.depotAddress, 300) ? await depotPlace({ address: b.depotAddress, lat: b.depotLat, lng: b.depotLng, label: b.depotLabel }, true) : null;
    if (place) {
      const md = mainDepot();
      if (md) { Object.assign(md, place); rerouteOpen((vid, day) => depotFor(vid, day) === md); }
      else db.depots.push({ id: uid(), name: 'Depósito principal', ...place });
    }
    changed();
    return json(res, 200, publicState());
  }
  /* Cercas virtuais: área desenhada no mapa que avisa no WhatsApp quando o veículo entra, sai ou fica muito tempo. */
  if (p === '/api/fences' && m === 'POST') {
    if (db.fences.length >= 50) throw new HttpError(400, 'Limite de 50 cercas.');
    const f = { id: uid(), ...fenceBody(await readBody(req, 20000), null) };
    db.fences.push(f); changed();
    return json(res, 201, f);
  }
  if ((mm = p.match(/^\/api\/fences\/([a-f0-9]{12})$/))) {
    const f = db.fences.find(x => x.id === mm[1]);
    if (!f) throw new HttpError(404, 'Cerca não encontrada.');
    if (m === 'PUT') { Object.assign(f, fenceBody(await readBody(req, 20000), f)); changed(); return json(res, 200, f); }
    if (m === 'DELETE') { db.fences = db.fences.filter(x => x !== f); changed(); return json(res, 200, { ok: true }); }
  }
  if (p === '/api/depots' && m === 'POST') {
    const b = await readBody(req);
    const place = await depotPlace(b, true);
    const dp = { id: uid(), name: str(b.name, 60) || (db.depots.length ? 'Depósito ' + (db.depots.length + 1) : 'Depósito principal'), ...place };
    db.depots.push(dp);
    changed();
    return json(res, 201, dp);
  }
  if ((mm = p.match(/^\/api\/depots\/([a-f0-9]+)$/))) {
    const dp = depotById(mm[1]);
    if (!dp) throw new HttpError(404, 'Depósito não encontrado.');
    if (m === 'PATCH') {
      const b = await readBody(req);
      const place = await depotPlace(b, false);
      if (b.name !== undefined) dp.name = str(b.name, 60) || dp.name;
      if (b.main === true && db.depots[0] !== dp) {
        /* Só as cargas sem depósito escolhido e de veículos sem depósito padrão mudam de saída. */
        const was = new Map(); rerouteOpen((vid, day) => { was.set(routeKey(vid, day), depotFor(vid, day)); return false; });
        db.depots = [dp, ...db.depots.filter(x => x !== dp)];
        rerouteOpen((vid, day) => was.get(routeKey(vid, day)) !== depotFor(vid, day));
      }
      if (place) { Object.assign(dp, place); rerouteOpen((vid, day) => depotFor(vid, day) === dp); }
      changed();
      return json(res, 200, dp);
    }
    if (m === 'DELETE') {
      /* Os veículos e as cargas que saíam dele passam para o padrão do veículo ou para o principal. */
      const using = new Set();
      rerouteOpen((vid, day) => { if (depotFor(vid, day) === dp) using.add(routeKey(vid, day)); return false; });
      db.depots = db.depots.filter(x => x !== dp);
      for (const v of db.vehicles) if (v.depotId === dp.id) v.depotId = '';
      for (const [k, id] of Object.entries(db.loadDepots)) if (id === dp.id) delete db.loadDepots[k];
      rerouteOpen((vid, day) => using.has(routeKey(vid, day)));
      changed();
      return json(res, 200, { ok: true });
    }
  }
  if (p === '/api/loads' && m === 'PUT') {
    /* Depósito de onde sai a carga de um veículo num dia ("" volta para o depósito padrão do veículo). */
    const b = await readBody(req, 2000);
    const v = db.vehicles.find(x => x.id === str(b.vehicleId, 40));
    if (!v) throw new HttpError(404, 'Veículo não encontrado.');
    if (!validDay(b.date)) throw new HttpError(400, 'Dia inválido.');
    if (b.date < today()) throw new HttpError(400, 'Esse dia já passou.');
    setLoadDepot(v, b.date, str(b.depotId, 40));
    return json(res, 200, { ok: true, depotId: (depotFor(v.id, b.date) || {}).id || '' });
  }
  if (p === '/api/vehicles' && m === 'POST') {
    const v = vehicleView(await readBody(req));
    db.vehicles.push(v); applyTrackers(); changed(); return json(res, 201, v);
  }
  if ((mm = p.match(/^\/api\/vehicles\/([a-f0-9]+)$/))) {
    const v = db.vehicles.find(x => x.id === mm[1]);
    if (!v) throw new HttpError(404, 'Veículo não encontrado.');
    if (m === 'PATCH') {
      const before = v.depotId || '';
      vehicleView(await readBody(req), v);
      if ((v.depotId || '') !== before) rerouteOpen((vid, day) => vid === v.id && !db.loadDepots[routeKey(vid, day)]);
      applyTrackers(); changed(); return json(res, 200, v);
    }
    if (m === 'DELETE') {
      db.vehicles = db.vehicles.filter(x => x.id !== v.id);
      for (const d of db.deliveries) if (d.vehicleId === v.id && isOpen(d)) { d.vehicleId = null; d.order = 0; d.etaMin = null; d.legKm = null; d.byDriver = false; }
      for (const k of Object.keys(db.routes)) if (k.startsWith(v.id + '@')) delete db.routes[k];
      for (const k of Object.keys(db.loadDepots)) if (k.startsWith(v.id + '@')) delete db.loadDepots[k];
      changed(); broadcast('routes', { at: Date.now() });
      return json(res, 200, { ok: true });
    }
  }
  if (p === '/api/deliveries' && m === 'POST') {
    const b = await readBody(req);
    const d = newDelivery(b, Date.now());
    if (!d) throw new HttpError(400, 'Informe o endereço da entrega.');
    const c = db.clients.find(x => x.id === str(b.clientId, 40));
    if (c) {
      if (openForClient(c.id, d.date)) throw new HttpError(409, c.name + ' já está nas entregas de ' + (d.date === today() ? 'hoje' : fmtDay(d.date)) + '.');
      d.clientId = c.id; d.code = c.code || '';
      if (d.geoStatus !== 'ok' && c.geoStatus === 'ok') Object.assign(d, { lat: c.lat, lng: c.lng, label: c.label, approx: c.approx, geoStatus: 'ok', geoError: '' });
    }
    const vid = str(b.vehicleId, 40);
    if (vid && !db.vehicles.some(v => v.id === vid)) throw new HttpError(400, 'Veículo não encontrado.');
    db.deliveries.push(d);
    if (vid) assignToVehicle(d, vid);
    changed();
    if (d.geoStatus === 'pendente') runGeo(d.id);
    return json(res, 201, d);
  }
  if (p === '/api/deliveries/import' && m === 'POST') {
    const b = await readBody(req, 12e6);
    if (!Array.isArray(b.rows)) throw new HttpError(400, 'Nenhuma linha para importar.');
    const now = Date.now(); let skipped = 0; const created = [];
    b.rows.slice(0, 3000).forEach((row, i) => { const d = newDelivery(row || {}, now + i); if (d) created.push(d); else skipped++; });
    db.deliveries.push(...created); changed();
    created.filter(d => d.geoStatus === 'pendente').forEach(d => runGeo(d.id));
    return json(res, 200, { created: created.length, skipped, truncated: b.rows.length > 3000 });
  }
  if ((mm = p.match(/^\/api\/deliveries\/([a-f0-9]+)$/))) {
    const d = db.deliveries.find(x => x.id === mm[1]);
    if (!d) throw new HttpError(404, 'Entrega não encontrada.');
    if (m === 'DELETE') {
      if (d.rescheduledFrom) { const o = db.deliveries.find(x => x.id === d.rescheduledFrom); if (o && o.rescheduledTo === d.id) o.rescheduledTo = null; }
      db.deliveries = db.deliveries.filter(x => x.id !== d.id);
      if (d.vehicleId && db.vehicles.some(v => v.id === d.vehicleId)) { renumber(d.vehicleId, d.date); scheduleRoute(d.vehicleId, d.date); }
      changed(); return json(res, 200, { ok: true });
    }
    if (m === 'PATCH') {
      const b = await readBody(req);
      /* Entrega concluída é histórico do realizado: só a observação pode mudar. */
      if (!isOpen(d) && (b.address !== undefined || b.vehicleId !== undefined || b.date !== undefined || b.client !== undefined || b.priority !== undefined))
        throw new HttpError(400, 'Esta entrega já foi concluída e faz parte do histórico. Não dá para mudar dia, veículo ou endereço.');
      if (b.date !== undefined && b.date !== d.date) {
        if (!validDay(b.date)) throw new HttpError(400, 'Data inválida.');
        if (d.clientId && openForClient(d.clientId, b.date)) throw new HttpError(409, d.client + ' já está nas entregas de ' + fmtDay(b.date) + '.');
        /* Muda de dia: sai da rota do dia antigo; se o veículo veio junto, entra no fim da rota dele no dia novo. */
        assignToVehicle(d, '');
        if (d.status === 'em_andamento') d.status = 'pendente';
        d.date = b.date;
      }
      if (b.client !== undefined) d.client = str(b.client, 120) || d.client;
      if (b.notes !== undefined) d.notes = str(b.notes, 300);
      if (b.priority !== undefined) d.priority = b.priority === 'alta' ? 'alta' : 'normal';
      const lat = num(b.lat), lng = num(b.lng);
      if (b.address !== undefined && str(b.address, 300)) {
        d.address = str(b.address, 300);
        /* Endereço novo: sai da rota, a menos que o painel tenha escolhido o veículo (ou a rota seja do motorista). */
        const own = d.vehicleId && driverOwned(d.date).has(d.vehicleId);
        if (b.vehicleId === undefined && !own) assignToVehicle(d, '');
        if (validLat(lat) && validLng(lng)) { Object.assign(d, { lat, lng, label: str(b.label, 300), approx: false, geoStatus: 'ok', geoError: '' }); }
        else { Object.assign(d, { lat: null, lng: null, geoStatus: 'pendente', geoError: '' }); runGeo(d.id, true); }
        if (d.vehicleId) scheduleRoute(d.vehicleId, d.date);
      } else if (b.retry === true && d.geoStatus === 'falhou') { d.geoStatus = 'pendente'; runGeo(d.id, true); }
      if (b.vehicleId !== undefined) assignToVehicle(d, str(b.vehicleId, 40));
      changed(); return json(res, 200, d);
    }
  }
  if (p === '/api/deliveries/move' && m === 'POST') {
    /* Planejamento: muda várias entregas abertas de dia de uma vez (saem da rota do dia antigo). */
    const b = await readBody(req, 200000);
    if (!validDay(b.date)) throw new HttpError(400, 'Escolha a data.');
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(x => str(x, 40)));
    let moved = 0; const skipped = [];
    for (const d of db.deliveries) {
      if (!ids.has(d.id) || d.date === b.date) continue;
      if (!isOpen(d)) { skipped.push(d.client + ' (já concluída)'); continue; }
      if (d.clientId && openForClient(d.clientId, b.date)) { skipped.push(d.client + ' (já está no dia)'); continue; }
      assignToVehicle(d, '');
      if (d.status === 'em_andamento') d.status = 'pendente';
      d.date = b.date; moved++;
    }
    changed(); return json(res, 200, { moved, skipped });
  }
  if (p === '/api/clients/search' && m === 'GET') {
    const day = dayParam(url.searchParams.get('date'));
    const inRoute = new Set(db.deliveries.filter(d => d.date === day && isOpen(d) && d.clientId).map(d => d.clientId));
    return json(res, 200, { results: searchClients(str(url.searchParams.get('q') || '', 80)).map(c => ({ id: c.id, code: c.code, name: c.name, address: c.address, notes: c.notes, lat: c.lat, lng: c.lng, label: c.label, approx: c.approx, geoStatus: c.geoStatus, geoSource: c.geoSource || '', inRoute: inRoute.has(c.id) })) });
  }
  if (p === '/api/clients/import' && m === 'POST') {
    const b = await readBody(req, 14e6);
    if (!Array.isArray(b.rows)) throw new HttpError(400, 'Nenhuma linha para importar.');
    const byCode = new Map(), byKey = new Map();
    for (const c of db.clients) { if (c.code) byCode.set(norm(c.code), c); byKey.set(norm(c.name) + '|' + (c.sig || norm(c.address)), c); }
    const now = Date.now(), touched = [], skippedNames = []; let created = 0, updated = 0, skipped = 0, delivered = 0;
    b.rows.slice(0, 20000).forEach((row, i) => {
      const f = clientFields(row || {});
      if (!clientUsable(f)) { skipped++; if (skippedNames.length < 10) skippedNames.push(f.name); return; }
      f.address = Clean.fmtAddress(f); f.sig = clientSig(f);
      let c = (f.code && byCode.get(norm(f.code))) || byKey.get(norm(f.name) + '|' + f.sig);
      if (c) {
        /* Cliente alterado ou criado no painel: mantém o que foi feito à mão enquanto o endereço da planilha for o mesmo. */
        if (c.edited && c.importSig === '') c.importSig = f.sig;
        const same = (c.edited ? c.importSig : c.sig) === f.sig;
        if (c.edited && same) Object.assign(c, { code: c.code || f.code, phone: c.phone || f.phone });
        else Object.assign(c, { code: f.code || c.code, name: f.name, notes: f.notes, phone: f.phone || c.phone || '' });
        if (!same) Object.assign(c, f, { edited: false, importSig: undefined, lat: null, lng: null, label: '', approx: false, geoStatus: 'pendente', geoError: '', geoSource: '', ttChecked: false });
        updated++;
      } else {
        c = { id: uid(), ...f, lat: null, lng: null, label: '', approx: false, geoStatus: 'pendente', geoError: '', geoSource: '', ttChecked: false, createdAt: now + i };
        db.clients.push(c); created++;
        if (f.code) byCode.set(norm(f.code), c);
        byKey.set(norm(f.name) + '|' + f.sig, c);
      }
      touched.push(c);
    });
    const day = validDay(b.date) ? b.date : today();
    if (b.alsoDeliver === true) for (const c of touched) if (addClientDelivery(c, now, day)) delivered++;
    changed();
    touched.filter(c => c.geoStatus === 'pendente').forEach(c => enqueueClientGeo(c.id));
    return json(res, 200, { created, updated, skipped, skippedNames, delivered, truncated: b.rows.length > 20000 });
  }
  if (p === '/api/clients/failed' && m === 'GET') {
    const list = db.clients.filter(c => c.geoStatus === 'falhou');
    return json(res, 200, { total: list.length, clients: list.slice(0, 100).map(c => ({ id: c.id, code: c.code, name: c.name, address: c.address, street: c.raw || '', bairro: c.bairro, cep: c.cep, error: c.geoError })) });
  }
  if (p === '/api/clients/list' && m === 'GET') {
    const q = str(url.searchParams.get('q') || '', 80), limit = Math.min(500, Math.max(1, num(url.searchParams.get('limit')) || 50));
    const all = q ? searchClients(q, Infinity) : db.clients.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return json(res, 200, { total: all.length, clients: all.slice(0, limit).map(clientView) });
  }
  if ((mm = p.match(/^\/api\/cep\/(\d{8})$/)) && m === 'GET') {
    const i = await lookupCep(mm[1]);
    if (!i) throw new HttpError(404, i === null ? 'CEP não encontrado.' : 'Serviço de CEP indisponível agora.');
    return json(res, 200, { street: i.street, bairro: i.bairro, city: i.city, uf: i.uf });
  }
  if (p === '/api/clients' && m === 'POST') return json(res, 201, clientView(saveClient(await readBody(req, 5000), null)));
  if ((mm = p.match(/^\/api\/clients\/([a-f0-9]+)$/))) {
    const c = db.clients.find(x => x.id === mm[1]);
    if (!c) throw new HttpError(404, 'Cliente não encontrado.');
    if (m === 'GET') return json(res, 200, clientView(c));
    if (m === 'PUT') return json(res, 200, clientView(saveClient(await readBody(req, 5000), c)));
    if (m === 'DELETE') { db.clients = db.clients.filter(x => x.id !== c.id); changed(); return json(res, 200, { ok: true }); }
    if (m === 'PATCH') {
      const b = await readBody(req, 5000), lat = num(b.lat), lng = num(b.lng);
      if (validLat(lat) && validLng(lng)) Object.assign(c, { lat, lng, label: 'Ponto marcado no mapa', approx: false, geoStatus: 'ok', geoError: '', geoSource: 'manual' });
      else if (b.street !== undefined || b.bairro !== undefined || b.cep !== undefined) {
        const f = clientFields({ code: c.code, client: c.name, street: b.street !== undefined ? b.street : c.raw, bairro: b.bairro !== undefined ? b.bairro : c.bairro, cep: b.cep !== undefined ? b.cep : c.cep, city: c.city, uf: c.uf, notes: c.notes, phone: c.phone });
        if (!clientUsable(f)) throw new HttpError(400, 'Informe a rua e o número ou um CEP completo.');
        const sheetSig = c.sig || '';
        f.address = Clean.fmtAddress(f); f.sig = clientSig(f);
        Object.assign(c, f, { edited: true, importSig: c.importSig !== undefined ? c.importSig : sheetSig, lat: null, lng: null, label: '', approx: false, geoStatus: 'pendente', geoError: '', geoSource: '', ttChecked: false });
        enqueueClientGeo(c.id);
      } else if (b.retry === true) { Object.assign(c, { geoStatus: 'pendente', geoError: '' }); enqueueClientGeo(c.id); }
      else throw new HttpError(400, 'Nada para alterar.');
      applyClientGeo(c); changed(); return json(res, 200, { ok: true });
    }
  }
  if (p === '/api/clients/relocate' && m === 'POST') {
    if (!TOMTOM_KEY) throw new HttpError(400, 'Cadastre a variável TOMTOM_API_KEY no servidor para usar o TomTom.');
    if (reloc.running) return json(res, 200, { running: true, total: reloc.total });
    const total = db.clients.filter(relocEligible).length;
    if (total) runReloc().catch(e => console.error('Relocalização falhou: ' + e.message));
    return json(res, 200, { running: total > 0, total });
  }
  if (p === '/api/clients/clear' && m === 'POST') { db.clients = []; changed(); return json(res, 200, { ok: true }); }
  if (p === '/api/plan' && m === 'POST') return json(res, 200, await planWeek(await readBody(req, 3e6)));
  if (p === '/api/plan/costs' && m === 'GET') return json(res, 200, planCosts());
  if (p === '/api/plan/costs' && m === 'PUT') return json(res, 200, savePlanCosts(await readBody(req)));
  if (p === '/api/plan/staff' && m === 'POST') return json(res, 200, saveStaff(await readBody(req)));
  if ((mm = p.match(/^\/api\/plan\/staff\/([\w-]+)$/)) && (m === 'PUT' || m === 'DELETE')) {
    const s = db.staff.find(x => x.id === mm[1]); if (!s) throw new HttpError(404, 'Funcionário não encontrado.');
    if (m === 'PUT') return json(res, 200, saveStaff(await readBody(req), s));
    db.staff = db.staff.filter(x => x !== s); persist(); return json(res, 200, planCosts());
  }
  if (p === '/api/plan/apply' && m === 'POST') return json(res, 200, applyPlan(await readBody(req, 3e6)));
  if (p === '/api/optimize' && m === 'POST') return json(res, 200, await optimize(dayParam((await readBody(req, 2000)).date)));
  if (p === '/api/day/delete-open' && m === 'POST') {
    /* Exclui só as entregas abertas do dia; entregues e não entregues ficam no histórico. */
    const day = dayParam((await readBody(req, 2000)).date);
    const gone = db.deliveries.filter(d => d.date === day && isOpen(d)), ids = new Set(gone.map(d => d.id));
    for (const d of db.deliveries) if (d.rescheduledTo && ids.has(d.rescheduledTo)) d.rescheduledTo = null;
    db.deliveries = db.deliveries.filter(d => !ids.has(d.id));
    for (const k of Object.keys(db.routes)) if (k.endsWith('@' + day)) delete db.routes[k];
    if (db.summary && db.summary.date === day) db.summary = null;
    for (const v of db.vehicles) renumber(v.id, day);
    refreshVehicleStatus();
    changed(); broadcast('routes', { at: Date.now(), date: day });
    return json(res, 200, { deleted: gone.length });
  }
  if (p === '/api/day/carry-over' && m === 'POST') {
    const day = dayParam((await readBody(req, 2000)).date);
    if (day > today()) throw new HttpError(400, 'Só dá para enviar para o dia seguinte as entregas de hoje ou de dias anteriores.');
    return json(res, 200, carryOver(day));
  }
  throw new HttpError(404, 'Não encontrado.');
}

/* ---------------- API do motorista (cada motorista só acessa o próprio veículo) ---------------- */
async function driverApi(req, res, token, action, url) {
  const v = db.vehicles.find(x => x.token === token);
  if (!v) throw new HttpError(404, 'Link inválido. Peça um novo link ao despachante.');
  const m = req.method;
  /* Paradas abertas do veículo num dia, na ordem da rota. */
  const openOn = day => db.deliveries.filter(d => d.vehicleId === v.id && d.date === day && isOpen(d)).sort((a, b) => a.order - b.order);
  const mineStop = id => {
    const d = db.deliveries.find(x => x.id === str(id, 40) && x.vehicleId === v.id);
    if (!d) throw new HttpError(404, 'Parada não encontrada neste veículo.');
    return d;
  };
  /* O motorista monta a rota de hoje ou de dias futuros, nunca do passado. */
  const planDay = s => { const d = dayParam(s); if (d < today()) throw new HttpError(400, 'Esse dia já passou.'); return d; };
  if (!action && m === 'GET') {
    const day = dayParam(url.searchParams.get('date'));
    const phoneOf = d => { const c = d.clientId ? db.clients.find(x => x.id === d.clientId) : null; return (c && c.phone) || ''; };
    const mine = db.deliveries.filter(d => d.vehicleId === v.id && d.date === day).sort((a, b) => a.order - b.order)
      .map(d => ({
        id: d.id, client: d.client, code: d.code, address: d.address, notes: d.notes, priority: d.priority, phone: phoneOf(d), lat: d.lat, lng: d.lng, order: d.order, etaMin: d.etaMin, legKm: d.legKm,
        status: d.status, deliveredAt: d.deliveredAt, startedAt: d.startedAt || null, failedAt: d.failedAt || null, failReason: d.failReason || '', failNote: d.failNote || '', doneNote: d.doneNote || '',
        rescheduled: !!d.rescheduledTo, canRemove: isOpen(d) && !!(d.addedByDriver || d.takenByDriver), geoStatus: d.geoStatus, approx: d.approx,
        trip: d.trip || 0, boxes: d.boxes || 0, orders: d.orders || []
      }));
    const dp = depotFor(v.id, day);
    return json(res, 200, { vehicle: { name: v.name, plate: v.plate, driver: v.driver, active: v.active, tracked: v.posSource === 'rastreador' && trackerGood(v.tracker) },
      depot: dp ? { id: dp.id, name: dp.name, address: dp.address, lat: dp.lat, lng: dp.lng } : null, depotChosen: !!db.loadDepots[routeKey(v.id, day)],
      depots: db.depots.map(x => ({ id: x.id, name: x.name, address: x.address })), date: day, today: today(), reasons: FAIL_REASONS, stops: mine, hasClients: db.clients.length > 0,
      shift: shiftOf(v.id, day), lastKm: lastKmBefore(v.id, day), checks: SHIFT_CHECKS, kind: v.kind || 'van',
      trackerKm: day === today() && v.posSource === 'rastreador' ? Math.round((await tvTrack(v, day)).km * 10) / 10 : null,
      plannedKm: (db.routes[routeKey(v.id, day)] || {}).distanceM ? Math.round(db.routes[routeKey(v.id, day)].distanceM / 100) / 10 : null });
  }
  if (action === 'position' && m === 'POST') {
    const b = await readBody(req, 2000), lat = num(b.lat), lng = num(b.lng);
    if (!(validLat(lat) && validLng(lng))) throw new HttpError(400, 'Posição inválida.');
    const acc = num(b.acc);
    v.phone = { lat, lng, acc: acc !== null && acc >= 0 ? Math.round(acc) : null, at: Date.now() };
    pickPosition(v);
    v.status = openOn(today()).length ? 'em_rota' : 'livre';
    changed(); return json(res, 200, { ok: true });
  }
  if ((action === 'deliver' || action === 'status') && m === 'POST') {
    const b = await readBody(req, 4000);
    const d = db.deliveries.find(x => x.id === str(b.id, 40) && x.vehicleId === v.id);
    if (!d) throw new HttpError(404, 'Entrega não encontrada neste veículo.');
    const st = action === 'deliver' ? 'entregue' : str(b.status, 20);
    const wasDelivered = d.status === 'entregue';
    if (!(action === 'deliver' && wasDelivered)) setStatus(d, st, str(b.reason, 60), str(b.note, 300));
    if (st === 'entregue' && !wasDelivered) learnFromDelivery(d, v);
    v.status = openOn(today()).length ? 'em_rota' : 'livre';
    renumber(v.id, d.date);
    if (d.byDriver || st === 'pendente') scheduleRoute(v.id, d.date);
    changed(); return json(res, 200, { ok: true });
  }
  if (action === 'depot' && m === 'POST') {
    const b = await readBody(req, 2000), day = planDay(b.date);
    setLoadDepot(v, day, str(b.depotId, 40));
    return json(res, 200, { ok: true });
  }
  /* Começar o dia: KM inicial obrigatório. Repetir antes de encerrar só corrige o KM. */
  if (action === 'shift-start' && m === 'POST') {
    const b = await readBody(req, 4000), day = today();
    if (b.date && dayParam(b.date) !== day) throw new HttpError(400, 'Só dá para iniciar o dia de hoje.');
    const km = Math.round(Number(b.km));
    if (!Number.isFinite(km) || km < 0 || km > 9999999) throw new HttpError(400, 'Informe o KM do painel.');
    const last = lastKmBefore(v.id, day);
    if (last && km < last.km) throw new HttpError(400, 'O KM ' + km.toLocaleString('pt-BR') + ' é menor que o último registrado (' + last.km.toLocaleString('pt-BR') + '). Confira o painel.');
    const k = routeKey(v.id, day), cur = db.shifts[k];
    if (cur && cur.endAt) throw new HttpError(400, 'O dia já foi encerrado.');
    const checks = Array.isArray(b.checks) ? b.checks.map(String).filter(x => SHIFT_CHECKS.includes(x)) : [];
    db.shifts[k] = cur ? { ...cur, kmStart: km, checks, kmFixedAt: Date.now() } : { startAt: Date.now(), kmStart: km, checks, endAt: null, kmEnd: null };
    changed(); return json(res, 200, { ok: true, shift: db.shifts[k] });
  }
  if (action === 'shift-end' && m === 'POST') {
    const b = await readBody(req, 2000), day = b.date ? dayParam(b.date) : today(), k = routeKey(v.id, day), cur = db.shifts[k];
    if (!cur) throw new HttpError(400, 'O dia ainda não foi iniciado.');
    const km = Math.round(Number(b.km));
    if (!Number.isFinite(km) || km < cur.kmStart) throw new HttpError(400, 'O KM final precisa ser maior que o inicial (' + cur.kmStart.toLocaleString('pt-BR') + ').');
    if (km - cur.kmStart > 3000) throw new HttpError(400, 'Mais de 3.000 km num dia? Confira o KM final.');
    cur.kmEnd = km; cur.endAt = cur.endAt || Date.now();
    changed(); return json(res, 200, { ok: true, shift: cur });
  }
  /* Encerrou sem querer: reabre (só no mesmo dia). */
  if (action === 'shift-reopen' && m === 'POST') {
    const k = routeKey(v.id, today()), cur = db.shifts[k];
    if (!cur || !cur.endAt) throw new HttpError(400, 'O dia não está encerrado.');
    cur.endAt = null; cur.kmEnd = null;
    changed(); return json(res, 200, { ok: true, shift: cur });
  }
  if (action === 'carry' && m === 'POST') {
    const day = dayParam((await readBody(req, 2000)).date);
    if (day > today()) throw new HttpError(400, 'Só dá para enviar para o dia seguinte as entregas de hoje ou de dias anteriores.');
    return json(res, 200, carryOver(day, v.id));
  }
  if (action === 'clients' && m === 'GET') {
    const day = dayParam(url.searchParams.get('date'));
    const taken = new Map(db.deliveries.filter(d => d.date === day && isOpen(d) && d.clientId).map(d => [d.clientId, d.vehicleId]));
    const known = new Set(db.vehicles.map(x => x.id));
    return json(res, 200, { results: searchClients(str(url.searchParams.get('q') || '', 80)).map(c => ({
      id: c.id, code: c.code, name: c.name, address: c.address, geoStatus: c.geoStatus,
      inMyRoute: taken.get(c.id) === v.id, inOtherRoute: taken.has(c.id) && taken.get(c.id) !== v.id && known.has(taken.get(c.id))
    })) });
  }
  if (action === 'stop' && m === 'POST') {
    const b = await readBody(req, 5000), day = planDay(b.date);
    const c = b.clientId ? db.clients.find(x => x.id === str(b.clientId, 40)) : null;
    if (b.clientId && !c) throw new HttpError(404, 'Cliente não encontrado.');
    let d;
    if (c) {
      const cur = openForClient(c.id, day);
      if (cur && cur.vehicleId === v.id) throw new HttpError(409, c.name + ' já está na sua rota.');
      if (cur && cur.vehicleId && db.vehicles.some(x => x.id === cur.vehicleId)) throw new HttpError(409, c.name + ' já está na rota de outro veículo. Fale com o despachante.');
      if (cur) { d = cur; d.takenByDriver = true; } // estava sem rota: o motorista assume
      else {
        d = newDelivery({ client: c.name, address: c.address, notes: c.notes, date: day }, Date.now());
        Object.assign(d, { clientId: c.id, code: c.code || '' });
        if (c.geoStatus === 'ok') Object.assign(d, { lat: c.lat, lng: c.lng, label: c.label, approx: c.approx, geoStatus: 'ok', geoError: '' });
        else if (c.geoStatus === 'falhou') Object.assign(d, { geoStatus: 'falhou', geoError: c.geoError });
        else d.geoStatus = 'pendente';
        d.addedByDriver = true; db.deliveries.push(d);
      }
    } else {
      if (!str(b.client, 120)) throw new HttpError(400, 'Informe o nome do cliente.');
      d = newDelivery({ client: b.client, address: b.address, notes: b.notes, date: day }, Date.now());
      if (!d) throw new HttpError(400, 'Informe o endereço do cliente.');
      d.addedByDriver = true; db.deliveries.push(d);
    }
    const last = db.deliveries.filter(x => x.vehicleId === v.id && x.date === day).reduce((mx, x) => Math.max(mx, x.order || 0), 0);
    Object.assign(d, { trip: lastTrip(v.id, day), vehicleId: v.id, order: last + 1, byDriver: true, etaMin: null, legKm: null });
    if (d.geoStatus === 'pendente' && !d.clientId) runGeo(d.id);
    renumber(v.id, day); scheduleRoute(v.id, day); changed();
    return json(res, 201, { id: d.id });
  }
  if (action === 'stop-remove' && m === 'POST') {
    const d = mineStop((await readBody(req, 2000)).id);
    if (!isOpen(d)) throw new HttpError(400, 'Esta parada já foi concluída.');
    if (d.addedByDriver) db.deliveries = db.deliveries.filter(x => x.id !== d.id);
    else if (d.takenByDriver) Object.assign(d, { vehicleId: null, order: 0, etaMin: null, legKm: null, byDriver: false, takenByDriver: false });
    else throw new HttpError(403, 'Esta parada foi definida pelo despachante. Fale com ele para retirar.');
    renumber(v.id, d.date); scheduleRoute(v.id, d.date); changed();
    return json(res, 200, { ok: true });
  }
  if (action === 'stop-move' && m === 'POST') {
    const b = await readBody(req, 2000), d = mineStop(b.id), dir = b.dir === -1 ? -1 : 1;
    const list = openOn(d.date), i = list.indexOf(d), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return json(res, 200, { ok: true });
    if (tripOf(list[i]) !== tripOf(list[j])) throw new HttpError(400, 'Esta parada é de outra viagem (outra carga da van). A ordem só muda dentro da mesma viagem.');
    [list[i].order, list[j].order] = [list[j].order, list[i].order];
    for (const x of list) x.byDriver = true; // o motorista assumiu a ordem desta rota
    renumber(v.id, d.date); scheduleRoute(v.id, d.date); changed();
    return json(res, 200, { ok: true });
  }
  if (action === 'optimize' && m === 'POST') {
    const day = planDay((await readBody(req, 2000)).date);
    const list = openOn(day), located = list.filter(d => d.geoStatus === 'ok'), rest = list.filter(d => d.geoStatus !== 'ok');
    if (located.length < 2) throw new HttpError(400, 'Você precisa de ao menos 2 paradas pendentes com endereço localizado para otimizar.');
    const recent = roadPos(v, day), dp = depotFor(v.id, day);
    const start = recent || dp || located[0];
    const end = dp || start;
    /* Cada viagem é ordenada separada: a carga dela já está definida. */
    const best = []; let before = 0, after = 0;
    for (const t of [...new Set(located.map(tripOf))].sort((a, b) => a - b)) {
      const from = best.length ? end : start, part = located.filter(d => tripOf(d) === t), o = buildOrder(from, part, end);
      before += pathKm(from, part, end); after += pathKm(from, o, end); best.push(...o);
    }
    const doneCount = db.deliveries.filter(d => d.vehicleId === v.id && d.date === day && !isOpen(d)).length;
    [...best, ...rest].forEach((d, i) => { d.order = doneCount + i + 1; d.byDriver = true; });
    renumber(v.id, day); scheduleRoute(v.id, day); changed();
    return json(res, 200, { stops: best.length, beforeKm: before, afterKm: after, fromGps: !!recent, unlocated: rest.length });
  }
  throw new HttpError(404, 'Não encontrado.');
}

/* ---------------- dados de versões anteriores ---------------- */
/* Entregas sem data ganham a data de hoje (ou a do dia em que foram entregues); rotas passam a ser por dia.
   Nada é apagado: só completa o que falta. */
function migrate() {
  const t = today();
  if (!Array.isArray(db.deliveries)) db.deliveries = [];
  for (const d of db.deliveries) if (!validDay(d.date)) d.date = d.status === 'entregue' && d.deliveredAt ? dayOf(d.deliveredAt) : t;
  for (const k of Object.keys(db.routes || {})) if (!k.includes('@')) { db.routes[routeKey(k, t)] = db.routes[k]; delete db.routes[k]; }
  if (db.summary && !db.summary.date) db.summary.date = t;
  /* Versão com um depósito só: ele vira o depósito principal. */
  if (!Array.isArray(db.depots)) db.depots = [];
  if (!Array.isArray(db.fences)) db.fences = [];
  /* Primeira vez com o cadastro de funcionários: entram os motoristas já informados na Frota, com os valores vazios. */
  if (!Array.isArray(db.staff)) db.staff = (db.vehicles || []).filter(v => v.driver).map(v => ({ id: uid(), name: v.driver.toLocaleLowerCase('pt-BR').replace(/(^|\s)\S/g, x => x.toLocaleUpperCase('pt-BR')), role: 'motorista', vehicleId: v.id, daily: null, wage: null }));
  if (!db.depots.length && db.depot && validLat(num(db.depot.lat)) && validLng(num(db.depot.lng))) db.depots.push({ id: uid(), name: 'Depósito principal', address: db.depot.address || '', lat: db.depot.lat, lng: db.depot.lng, label: db.depot.label || db.depot.address || '' });
  delete db.depot;
  if (!Array.isArray(db.users)) db.users = [];
  if (!db.sessions || typeof db.sessions !== 'object') db.sessions = {};
  if (!db.loadDepots || typeof db.loadDepots !== 'object') db.loadDepots = {};
  if (!db.shifts || typeof db.shifts !== 'object') db.shifts = {};
  /* Veículos cadastrados antes do campo Tipo: "van" no nome é van, o resto é caminhão (dá para trocar em Editar). */
  for (const v of db.vehicles) if (!KINDS.includes(v.kind)) v.kind = /\bvan\b/.test(norm(v.name)) ? 'van' : 'caminhao';
  /* Antes do rastreador, a posição do veículo era sempre a do celular. */
  for (const v of db.vehicles) if (!v.phone && !v.tracker && v.updatedAt && validLat(num(v.lat)) && validLng(num(v.lng))) Object.assign(v, { phone: { lat: v.lat, lng: v.lng, acc: v.acc == null ? null : v.acc, at: v.updatedAt }, posSource: 'celular' });
  pruneRoutes();
}
/* O traçado das rotas ocupa espaço: guarda só de anteontem em diante. */
function pruneRoutes() {
  const min = addDays(today(), -2); let n = 0;
  for (const k of Object.keys(db.routes)) if ((k.split('@')[1] || '') < min) { delete db.routes[k]; n++; }
  /* Escolhas de depósito das cargas: guarda 60 dias. */
  const minLoad = addDays(today(), -60);
  for (const k of Object.keys(db.loadDepots || {})) if ((k.split('@')[1] || '') < minLoad) { delete db.loadDepots[k]; n++; }
  return n;
}
let lastDay = null;
setInterval(() => {
  const t = today();
  if (t === lastDay) return;
  lastDay = t;
  if (pruneRoutes() + Users.pruneSessions(db)) persist();
  refreshVehicleStatus();
  sendState(); // o painel e os motoristas passam a ver o dia novo
}, 60000).unref();

/* ---------------- imagens de satélite ---------------- */
/* As imagens passam pelo servidor para a chave não aparecer no navegador.
   Padrão: TomTom, com a mesma TOMTOM_API_KEY. SATELITE_URL troca o fornecedor (modelo com {z}, {x} e {y}). */
const SAT_URL = process.env.SATELITE_URL || '';
/* Esri (ArcGIS Location Platform): foto mais nítida. Onde faltar imagem ou se a chave falhar, entra a TomTom. */
const ESRI_KEY = (process.env.ESRI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
const ESRI_URL = (process.env.ESRI_URL || 'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer').replace(/\/$/, '');
let esriOffUntil = 0;
const SAT_DAILY = envNum('SATELITE_LIMITE_DIA', 10000);
const satOn = () => (SAT_URL ? 'outro' : ESRI_KEY ? 'esri' : TOMTOM_KEY ? 'tomtom' : '');
const satUse = { day: '', n: 0 };
async function satTile(res, p) {
  const mm = p.match(/^\/tiles\/(sat|rotulos)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/);
  if (!mm || !satOn() || (mm[1] === 'rotulos' && !TOMTOM_KEY)) throw new HttpError(404, 'Não encontrado.');
  const [z, x, y] = mm.slice(2).map(Number);
  if (z > 19 || x >= 2 ** z || y >= 2 ** z) throw new HttpError(404, 'Não encontrado.');
  const day = today(); if (satUse.day !== day) Object.assign(satUse, { day, n: 0 });
  if (satUse.n >= SAT_DAILY) throw new HttpError(429, 'O limite de imagens de satélite de hoje acabou. Amanhã volta.');
  satUse.n++;
  if (mm[1] === 'sat' && !SAT_URL && ESRI_KEY && Date.now() > esriOffUntil) {
    let why = '';
    try {
      const e = await fetch(ESRI_URL + '/tile/' + z + '/' + y + '/' + x + '?blankTile=false&token=' + encodeURIComponent(ESRI_KEY), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
      const t = String(e.headers.get('content-type') || '').split(';')[0];
      if (e.ok && /^image\//.test(t)) { res.writeHead(200, { 'Content-Type': t, 'Cache-Control': 'private, max-age=86400' }); return res.end(Buffer.from(await e.arrayBuffer())); }
      if (e.status !== 404) why = e.ok ? 'chave recusada' : 'http ' + e.status; // 404: só não há foto neste ponto
    } catch (e) { why = e.message; }
    if (why) { esriOffUntil = Date.now() + 10 * 60000; console.error('Satélite da Esri falhou (' + why + ')' + (TOMTOM_KEY ? ', usando a TomTom por 10 minutos.' : '.')); }
    if (!TOMTOM_KEY) throw new HttpError(why ? 502 : 404, why ? 'O satélite da Esri não respondeu. Confira a variável ESRI_API_KEY.' : 'Sem imagem de satélite neste ponto.');
  }
  const src = SAT_URL && mm[1] === 'sat' ? SAT_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y)
    : TOMTOM_URL + '/map/1/tile/' + (mm[1] === 'sat' ? 'sat/main/' : 'labels/main/') + z + '/' + x + '/' + y + (mm[1] === 'sat' ? '.jpg' : '.png') + '?key=' + encodeURIComponent(TOMTOM_KEY);
  let r;
  try { r = await fetch(src, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) }); } catch (e) { throw new HttpError(502, 'O serviço de satélite não respondeu.'); }
  if (r.status === 401 || r.status === 403) throw new HttpError(502, SAT_URL ? 'O serviço de satélite recusou a chave.' : 'A chave do TomTom não libera imagens de satélite. Ative o "Map Display API" na chave, no site do TomTom.');
  if (r.status === 429) throw new HttpError(429, 'O serviço de satélite atingiu o limite de uso. Tente mais tarde.');
  const type = String(r.headers.get('content-type') || '').split(';')[0];
  if (!r.ok || !/^image\/(jpeg|jpg|png|webp)$/.test(type)) throw new HttpError(r.status === 404 ? 404 : 502, 'Imagem de satélite indisponível neste ponto.');
  const buf = Buffer.from(await r.arrayBuffer());
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' });
  res.end(buf);
}

/* ---------------- arquivos estáticos ---------------- */
const BRAND_FILES = new Set(['/favicon.svg', '/favicon.png', '/favicon.ico', '/apple-touch-icon.png', '/manifest.webmanifest', '/marca/icone.svg', '/marca/icone-192.png', '/marca/icone-512.png', '/sw.js', '/pwa.js', '/offline.html']);
const MIME = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function sendFile(res, rel) {
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Não encontrado.');
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { throw new HttpError(404, 'Não encontrado.'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(buf);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost'), p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (p === '/healthz') return json(res, 200, { ok: true });
    res.setHeader('X-Frame-Options', 'DENY');
    const m = p.match(/^\/m\/([a-f0-9]{16,64})$/), d = p.match(/^\/api\/driver\/([a-f0-9]{16,64})(?:\/(position|deliver|clients|stop|stop-remove|stop-move|optimize|status|carry|depot|shift-start|shift-end|shift-reopen))?$/);
    const ses = Users.sessionOf(db, req), go = to => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
    if (p === '/api/login' && req.method === 'POST') return await login(req, res);
    if (p === '/api/logout' && req.method === 'POST') { if (ses) { delete db.sessions[ses.key]; persist(); } return jsonCookie(res, Users.setCookie(req, '', 0), { ok: true }); }
    const home = ses ? homeOf(ses.user) : '';
    if (p === '/login' && req.method === 'GET') return home ? go(home) : sendFile(res, 'login.html');
    /* Marca (ícones da aba e do celular): aberta, porque a tela de login e o navegador pedem antes de entrar. */
    if (req.method === 'GET' && BRAND_FILES.has(p)) return sendFile(res, p === '/favicon.ico' ? 'favicon.png' : p.slice(1));
    /* Tela de TV: abre só com o código do link (sem login), e só para ler o resumo do dia. */
    const tv = p.match(/^\/(tv|api\/tv)\/([a-f0-9]{48})$/);
    if (tv && req.method === 'GET') {
      const link = tvByKey(tv[2]);
      if (!link) { if (tv[1] === 'tv') { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('<!doctype html><meta charset="utf-8"><title>Rastro</title><body style="background:#08182a;color:#eaf6f8;font:24px system-ui;display:grid;place-items:center;height:100vh;margin:0">Este link da TV foi cancelado. Gere outro no painel.</body>'); } throw new HttpError(404, 'Link da TV cancelado.'); }
      if (tv[1] === 'tv') return sendFile(res, 'tv.html');
      if (!link.lastSeen || Date.now() - link.lastSeen > 10 * 60000) { link.lastSeen = Date.now(); persist(); }
      res.setHeader('Cache-Control', 'no-store');
      return json(res, 200, await tvData());
    }
    if ((p === '/tv.js' || p === '/tv.css') && req.method === 'GET') return sendFile(res, p.slice(1));
    /* Sem login não abre nada: nem o painel, nem o link do motorista, nem os arquivos. */
    if (!ses) {
      if (p.startsWith('/api/')) return json(res, 401, { error: 'Seu acesso terminou. Entre de novo.', login: true });
      return go(p === '/' ? '/login' : '/login?expirou');
    }
    if (p === '/api/me' && req.method === 'GET') return json(res, 200, { login: ses.user.login, role: ses.user.role, exp: ses.exp });
    if (ses.user.role === 'consulta') {
      if (d) throw new HttpError(403, 'Seu acesso é só para consulta.');
      if (m) return go('/');
    } else if (ses.user.role !== 'admin') {
      const v = vehicleOf(ses.user);
      if (d && v && d[1] === v.token) return await driverApi(req, res, d[1], d[2], url);
      if (p.startsWith('/api/')) throw new HttpError(403, 'Seu usuário não tem acesso a isto.');
      if (!v) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Seu usuário não está ligado a um veículo. Fale com o administrador.'); }
      return m && m[1] === v.token && req.method === 'GET' ? sendFile(res, 'motorista.html') : go(home);
    }
    if (m && req.method === 'GET') return sendFile(res, 'motorista.html');
    if (d) return await driverApi(req, res, d[1], d[2], url);
    if (p.startsWith('/tiles/') && req.method === 'GET') return await satTile(res, p);
    if (p.startsWith('/api/')) return await adminApi(req, res, url, p, ses);
    if (req.method !== 'GET') throw new HttpError(405, 'Método não permitido.');
    return sendFile(res, p === '/' ? 'index.html' : p.slice(1));
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return json(res, e.code, { error: e.message });
    console.error(e);
    return json(res, 500, { error: 'Erro interno do servidor.' });
  }
});

// No plano gratuito do Render o serviço "dorme" após 15 min sem acessos externos.
// O próprio servidor chama o seu endereço público a cada 10 min para continuar acordado.
// O Render preenche RENDER_EXTERNAL_URL sozinho; MANTER_ACORDADO=0 desliga.
function keepAwake() {
  const base = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (!base || process.env.MANTER_ACORDADO === '0') return;
  const every = Math.max(60000, Number(process.env.MANTER_ACORDADO_MS) || 10 * 60 * 1000);
  const ping = async () => {
    try {
      const r = await fetch(base + '/healthz', { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'painel-rotas-keepalive' } });
      if (!r.ok) console.error('Manter acordado: /healthz respondeu ' + r.status);
    } catch (e) {
      console.error('Manter acordado: ' + e.message);
    }
  };
  setInterval(ping, every).unref();
  setTimeout(ping, 60000).unref();
  console.log('Manter acordado: chamando ' + base + '/healthz a cada ' + Math.round(every / 60000) + ' min');
}

(async () => {
  try {
    const saved = await store.load();
    if (saved) db = { ...db, ...saved };
    migrate();
    await setupUsers();
  } catch (e) {
    console.error('Não foi possível carregar os dados (' + store.kind + '): ' + e.message);
    process.exit(1);
  }
  server.listen(PORT, () => {
    console.log('Painel de Rotas em http://localhost:' + PORT + ' (dados: ' + store.kind + ')');
    if (store.temporary) console.error('ATENÇÃO: sem DATABASE_URL, os dados ficam num arquivo temporário e serão apagados quando o servidor reiniciar.');
    resumePending();
    if (A3_TOKEN) pollTrackers();
    keepAwake();
    wpp.resume().catch(e => console.error('WhatsApp: não reconectou (' + e.message + ').'));
  });
})();
