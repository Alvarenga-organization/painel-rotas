'use strict';
/*
 * Alertas pelo WhatsApp com um número próprio, conectado como "WhatsApp Web" (biblioteca Baileys, não oficial).
 * - A conexão é feita lendo um QR code na página de alertas do painel (só administrador).
 * - A sessão fica guardada no Postgres (tabela painel_whatsapp) ou, sem banco, em DATA_DIR/whatsapp.json,
 *   para não precisar ler o QR de novo a cada reinício do servidor.
 * - Envio em fila, um de cada vez, com intervalo e limite por hora, para não parecer disparo em massa.
 * O WhatsApp não permite esse uso e pode bloquear o número: use um número só para os alertas.
 */
const fs = require('fs');
const path = require('path');

const GAP_MS = 4000;          // intervalo entre mensagens
const MAX_PER_HOUR = 40;

/* ---------------- onde a sessão fica guardada ---------------- */
function pgStore(pool) {
  let ready = null;
  const setup = () => ready || (ready = pool.query('create table if not exists painel_whatsapp (chave text primary key, valor text not null)').catch(e => { ready = null; throw e; }));
  return {
    async load() { await setup(); const r = await pool.query('select chave, valor from painel_whatsapp'); return new Map(r.rows.map(x => [x.chave, x.valor])); },
    async write(sets, dels) {
      await setup();
      if (sets.length) await pool.query('insert into painel_whatsapp (chave, valor) select * from unnest($1::text[], $2::text[]) on conflict (chave) do update set valor = excluded.valor', [sets.map(s => s[0]), sets.map(s => s[1])]);
      if (dels.length) await pool.query('delete from painel_whatsapp where chave = any($1::text[])', [dels]);
    },
    async clear() { await setup(); await pool.query('delete from painel_whatsapp'); }
  };
}
function fileStore(file) {
  let mem = null;
  const read = () => { if (!mem) { try { mem = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch (e) { mem = new Map(); } } return mem; };
  const flush = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(read()))); fs.renameSync(file + '.tmp', file); };
  return {
    async load() { return new Map(read()); },
    async write(sets, dels) { const m = read(); for (const [k, v] of sets) m.set(k, v); for (const k of dels) m.delete(k); flush(); },
    async clear() { mem = new Map(); flush(); }
  };
}

/* Estado de autenticação do Baileys guardado num mapa chave -> JSON, gravado aos poucos no armazenamento. */
async function makeAuth(B, store) {
  const map = await store.load();
  const enc = v => JSON.stringify(v, B.BufferJSON.replacer);
  const dec = s => JSON.parse(s, B.BufferJSON.reviver);
  let sets = new Map(), dels = new Set(), timer = null, writing = Promise.resolve();
  const flush = () => {
    timer = null;
    const s = [...sets], d = [...dels]; sets = new Map(); dels = new Set();
    writing = writing.then(() => store.write(s, d)).catch(e => console.error('WhatsApp: não gravou a sessão (' + e.message + ').'));
    return writing;
  };
  const put = (k, v) => { if (v == null) { map.delete(k); sets.delete(k); dels.add(k); } else { const s = enc(v); map.set(k, s); dels.delete(k); sets.set(k, s); } if (!timer) timer = setTimeout(flush, 500); };
  const creds = map.has('creds') ? dec(map.get('creds')) : B.initAuthCreds();
  const value = (type, s) => { let v = dec(s); if (type === 'app-state-sync-key' && v) v = B.proto.Message.AppStateSyncKeyData.fromObject(v); return v; };
  const keys = {
    async get(type, ids) { const out = {}; for (const id of ids) { const s = map.get(type + '|' + id); if (s != null) out[id] = value(type, s); } return out; },
    async set(data) { for (const type in data) for (const id in data[type]) put(type + '|' + id, data[type][id]); },
    async clear() { for (const k of [...map.keys()]) if (k !== 'creds') put(k, null); },
    async *list(type) { for (const [k, s] of map) if (k.startsWith(type + '|')) yield [k.slice(type.length + 1), value(type, s)]; },
    async *listIds(type) { for (const k of map.keys()) if (k.startsWith(type + '|')) yield k.slice(type.length + 1); }
  };
  return { state: { creds, keys }, saveCreds: () => put('creds', creds), flush, registered: () => !!(creds.me && creds.registered !== false && map.has('creds')) };
}

/* Número brasileiro digitado de qualquer jeito -> só dígitos com 55 na frente. */
function normPhone(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length >= 12 && d.length <= 15 ? d : '';
}

function createWhatsApp({ pool, dataDir, onChange }) {
  const store = pool ? pgStore(pool) : fileStore(path.join(dataDir, 'whatsapp.json'));
  const st = { status: 'desligado', qr: '', me: '', error: '', since: 0 };
  let B = null, sock = null, auth = null, starting = null, stopping = false, retries = 0;
  const queue = []; let sending = false; const sentAt = [];
  const set = (o) => { Object.assign(st, o); if (onChange) onChange({ ...st }); };

  async function lib() {
    if (!B) {
      const m = await import('baileys');
      B = { ...m, makeWASocket: m.makeWASocket || m.default };
      B.pino = (await import('pino')).default;
    }
    return B;
  }
  async function start() {
    if (starting) return starting;
    starting = (async () => {
      stopping = false;
      const L = await lib();
      auth = await makeAuth(L, store);
      let sawQr = false;
      set({ status: 'conectando', qr: '', error: '' });
      let version;
      try { version = (await L.fetchLatestBaileysVersion()).version; } catch (e) { /* usa a da biblioteca */ }
      const logger = L.pino({ level: 'silent' });
      sock = L.makeWASocket({
        ...(version ? { version } : {}),
        auth: { creds: auth.state.creds, keys: L.makeCacheableSignalKeyStore ? L.makeCacheableSignalKeyStore(auth.state.keys, logger) : auth.state.keys },
        logger, browser: L.Browsers.ubuntu('Painel de Rotas'), printQRInTerminal: false,
        markOnlineOnConnect: false, syncFullHistory: false, shouldSyncHistoryMessage: () => false, generateHighQualityLinkPreview: false
      });
      sock.ev.on('creds.update', auth.saveCreds);
      sock.ev.on('connection.update', u => {
        if (u.qr) { sawQr = true; set({ status: 'aguardando_qr', qr: u.qr }); }
        if (u.connection === 'open') { retries = 0; set({ status: 'conectado', qr: '', error: '', me: (sock.user && sock.user.id || '').split(':')[0].split('@')[0], since: Date.now() }); pump(); }
        if (u.connection === 'close') {
          const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output ? u.lastDisconnect.error.output.statusCode : 0;
          sock = null; starting = null;
          if (stopping) return;
          if (code === L.DisconnectReason.loggedOut) {
            store.clear().catch(() => {});
            return set({ status: 'desligado', qr: '', me: '', error: 'O WhatsApp desconectou este aparelho. Leia o QR code de novo.' });
          }
          /* Logo depois de ler o código o WhatsApp pede para reconectar (515): reconecta na hora. */
          if (code === L.DisconnectReason.restartRequired) { start().catch(e => set({ status: 'erro', error: e.message })); return; }
          /* Ninguém leu o código a tempo: para, em vez de gerar códigos para sempre. */
          if (!auth.state.creds.me) return set({ status: 'desligado', qr: '', error: sawQr ? 'O código expirou. Toque em Conectar número de novo.' : 'Não consegui falar com o WhatsApp. Tente de novo em alguns minutos.' });
          retries++;
          set({ status: 'conectando', qr: '', error: retries > 3 ? 'Conexão caiu, tentando de novo.' : '' });
          setTimeout(() => { if (!stopping && !sock) start().catch(e => set({ status: 'erro', error: e.message })); }, Math.min(60000, 2000 * 2 ** Math.min(retries, 5))).unref();
        }
      });
    })().catch(e => { starting = null; set({ status: 'erro', error: e.message }); throw e; });
    return starting;
  }
  async function logout() {
    stopping = true;
    const s = sock; sock = null; starting = null;
    try { if (s) await s.logout(); } catch (e) { /* já estava fora */ }
    try { if (s) s.end(undefined); } catch (e) { /* idem */ }
    await store.clear();
    queue.length = 0;
    set({ status: 'desligado', qr: '', me: '', error: '' });
  }
  /* Na subida do servidor: se já existe sessão guardada, reconecta sozinho. */
  async function resume() {
    const map = await store.load();
    if (map.has('creds')) await start();
  }

  function send(phone, text) {
    const to = normPhone(phone);
    if (!to) return false;
    if (queue.length > 200) queue.shift();
    queue.push({ to, text, at: Date.now() });
    pump();
    return true;
  }
  async function pump() {
    if (sending || st.status !== 'conectado' || !sock) return;
    sending = true;
    try {
      while (queue.length && st.status === 'conectado' && sock) {
        while (sentAt.length && sentAt[0] < Date.now() - 3600000) sentAt.shift();
        if (sentAt.length >= MAX_PER_HOUR) { setTimeout(pump, 60000).unref(); break; }
        const m = queue[0];
        if (Date.now() - m.at > 6 * 3600000) { queue.shift(); continue; }   // alerta velho demais: descarta
        let jid = m.to + '@s.whatsapp.net';
        try { const r = await sock.onWhatsApp(m.to); if (r && r[0] && r[0].exists) jid = r[0].jid; else if (r && r[0] && r[0].exists === false) { queue.shift(); console.error('WhatsApp: o número ' + m.to + ' não tem WhatsApp.'); continue; } } catch (e) { /* tenta mesmo assim */ }
        await sock.sendMessage(jid, { text: m.text });
        queue.shift(); sentAt.push(Date.now());
        await new Promise(r => setTimeout(r, GAP_MS + Math.floor(Math.random() * 2000)));
      }
    } catch (e) {
      console.error('WhatsApp: não enviou (' + e.message + ').');
      setTimeout(pump, 30000).unref();
    } finally { sending = false; }
  }
  return { status: () => ({ ...st, pending: queue.length }), start, logout, resume, send };
}

module.exports = { createWhatsApp, normPhone };
